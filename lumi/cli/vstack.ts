#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { statusDirectory, type SessionStatus } from '../hooks/status.ts';
import { createGitHubClient, type InspectedPullRequest, type PullRequest, type PullRequestInspection } from './github.ts';
import { runInstallCommand } from './install.ts';
import { sendMessage, startRun, stopRun } from './runs.ts';
import { readTranscript, type Transcript } from './transcript.ts';

const day = 86_400_000;
const groups = ['Needs you', 'In progress', 'New'] as const;
const usage = [
  'vstack list | status <session-id> [--last <n>] | inbox',
  'vstack start <claude|codex> <repo-dir> "<task>" [--name "<name>"]',
  'vstack send <session-id> "<message>"',
  'vstack stop <run-id>',
  'vstack setup | lumi [--always-on] | update | uninstall',
  'Options are --json and --all.',
].join('\n');

type GitHub = ReturnType<typeof createGitHubClient>;
type Session = SessionStatus & { transcript_updated_at?: string };
type SessionItem = Session & { kind: 'session' };
type PullRequestItem = PullRequest & Omit<PullRequestInspection, 'ready'> & {
  kind: 'pr';
  review_requested: boolean;
  ready_to_merge: boolean;
};
export type Inbox = Record<(typeof groups)[number], (SessionItem | PullRequestItem)[]> & {
  github_errors: string[];
};

function sessionKey(session: SessionStatus): string {
  return `${session.tool}-${session.session_id}`;
}

function readSession(filename: string, directory: string): Session | null {
  try {
    const session: Partial<SessionStatus> = JSON.parse(readFileSync(join(directory, filename), 'utf8'));
    if ((session.tool !== 'claude' && session.tool !== 'codex') ||
        typeof session.session_id !== 'string' || filename !== `${session.tool}-${session.session_id}.json` ||
        typeof session.cwd !== 'string' || typeof session.last_line !== 'string' ||
        (session.repo !== null && typeof session.repo !== 'string') ||
        (session.branch !== null && typeof session.branch !== 'string') ||
        (session.state !== 'working' && session.state !== 'idle' && session.state !== 'needs_input') ||
        typeof session.updated_at !== 'string' || !Number.isFinite(Date.parse(session.updated_at))) return null;
    const status = session as Session;
    if (typeof status.transcript_path === 'string' && status.transcript_path) {
      try {
        const transcript = statSync(status.transcript_path, { throwIfNoEntry: false });
        if (transcript?.isFile()) {
          status.transcript_updated_at = transcript.mtime.toISOString();
          if (status.state === 'needs_input' && transcript.mtimeMs > Date.parse(status.updated_at)) {
            status.state = 'working';
          }
        }
      } catch {
        // The transcript can be unavailable.
      }
    }
    return status;
  } catch {
    return null;
  }
}

function readSessions(all: boolean, now: number): Session[] {
  const directory = statusDirectory();
  let files;
  try {
    files = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('Cannot read the session status folder.');
  }

  return files
    .filter(file => file.isFile() && /^(claude|codex)-[\w-]+\.json$/.test(file.name))
    .map(file => readSession(file.name, directory))
    .filter((session): session is Session =>
      session !== null && (all || Date.parse(session.updated_at) > now - 7 * day))
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at) ||
      sessionKey(a).localeCompare(sessionKey(b)));
}

function findSession(sessions: Session[], id: string): Session {
  const exact = sessions.filter(session => sessionKey(session) === id || session.session_id === id);
  const matches = exact.length ? exact : sessions.filter(session =>
    sessionKey(session).startsWith(id) || session.session_id.startsWith(id));
  if (!matches.length) throw new Error('Session not found. Use list --all to see older sessions.');
  if (matches.length > 1) throw new Error('More than one session matches. Use the full ID with the tool name.');
  return matches[0];
}

// A turn that ends by asking the user: a question in one of the last two sentences, as in
// "Should I merge? I would.", or a last sentence that tells the user to reply, as in "Reply A or B."
export function asksUser(line: string): boolean {
  // A link becomes one word. Its query string is no question, and the period after it still ends the sentence.
  const sentences = line.replace(/\bhttps?:\/\/[^\s)\]]*[^\s.,;:!?)\]]/giu, 'link')
    .split(/(?<=[.!?？。])\s+|\n/u).map(sentence => sentence.trim()).filter(Boolean);
  return sentences.slice(-2).some(sentence => /[?？]/u.test(sentence)) ||
    /^\W*(reply|answer|choose|pick|confirm|approve|say)\b/iu.test(sentences.at(-1) ?? '');
}

async function readInbox(sessions: Session[], github: GitHub): Promise<Inbox> {
  const inbox: Inbox = { 'Needs you': [], 'In progress': [], 'New': [], github_errors: [] };
  for (const session of sessions) {
    const asksQuestion = session.state === 'idle' && !session.interrupted && asksUser(session.last_line);
    const group = session.state === 'needs_input' || asksQuestion ? 'Needs you' :
      session.state === 'working' ? 'In progress' : 'New';
    inbox[group].push({ kind: 'session', ...session });
  }

  const [owned, requests] = await Promise.allSettled([
    github.listOwnOpenPullRequests(), github.listReviewRequests(),
  ]);
  const pulls = new Map<string, { pr: InspectedPullRequest; review_requested: boolean }>();
  if (owned.status === 'rejected') inbox.github_errors.push('Cannot read your open PRs.');
  else for (const pr of owned.value) pulls.set(pr.url, { pr, review_requested: false });
  if (requests.status === 'rejected') inbox.github_errors.push('Cannot read your review requests.');
  else for (const pr of requests.value) pulls.set(pr.url, { pr, review_requested: true });

  const sorted = [...pulls.values()].sort((a, b) => b.pr.updatedAt.localeCompare(a.pr.updatedAt));
  for (const { pr, review_requested } of sorted) {
    const { ready, ...details } = pr;
    const group = review_requested || ready ? 'Needs you' : pr.ci === 'pending' ? 'In progress' : 'New';
    inbox[group].push({ kind: 'pr', review_requested, ready_to_merge: ready, ...details });
  }
  return inbox;
}

export function loadInbox({ all = false, now = Date.now(), github = createGitHubClient() }: {
  all?: boolean; now?: number; github?: GitHub;
} = {}): Promise<Inbox> {
  return readInbox(readSessions(all, now), github);
}

function elapsed(updatedAt: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(updatedAt)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

export function oneLine(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu, ' ').trim();
}

function sessionLine(session: Session, now: number, id: string): string {
  const summary = oneLine(session.last_line);
  const transcript = session.transcript_updated_at ?
    ` | transcript ${elapsed(session.transcript_updated_at, now)} ago` : '';
  return oneLine(`${session.tool} ${session.state} ${session.repo ?? 'no repo'} ${session.branch ?? 'no branch'} ` +
    `${elapsed(session.updated_at, now)} ${id}${transcript}${summary ? ` | ${summary}` : ''}`);
}

function sessionDetails(session: SessionStatus, transcript?: Transcript | null): string {
  const lines = [
    `Session ${sessionKey(session)}`, `State ${session.state}`, `Folder ${session.cwd}`,
    `Repo ${session.repo ?? 'none'}`, `Branch ${session.branch ?? 'none'}`,
    `Updated ${session.updated_at}`, `Last line ${session.last_line || 'none'}`,
  ];
  if (session.interrupted) lines.push('The user stopped the last turn. The last line is from an earlier turn.');
  if (transcript === null) lines.push('Transcript not found.');
  else if (transcript) {
    lines.push(`Task ${transcript.task ?? 'none'}`,
      ...transcript.messages.map(({ role, text }) => `${role === 'user' ? 'User' : 'Assistant'} ${text}`));
  }
  return lines.map(oneLine).join('\n');
}

function inboxText(inbox: Inbox, now: number, sessionId: (session: SessionStatus) => string): string {
  const sections = groups.map(group => {
    const lines = inbox[group].map(item => {
      if (item.kind === 'session') return sessionLine(item, now, sessionId(item));
      const label = item.review_requested ? 'Review ' : '';
      const ready = item.ready_to_merge ? 'yes' : 'no';
      const reason = item.reason ? ` (${item.reason})` : '';
      return oneLine(`${label}${item.repo}#${item.number} ${item.title} | ready to merge? ${ready}${reason}`);
    });
    return [group, ...lines].join('\n');
  });
  return [...sections, ...inbox.github_errors].join('\n\n');
}

export async function runCli(
  input: string[], { now = Date.now(), github }: { now?: number; github?: GitHub } = {},
): Promise<{ code: number; output: string }> {
  const flags = ['--json', '--all'];
  // --name comes after the three start arguments, so a task or message can be "--name".
  const start = input.findIndex(arg => !flags.includes(arg));
  const nameAt = input[start] === 'start' ? input.indexOf('--name', start + 4) : -1;
  const lastAt = input[start] === 'status' ? input.indexOf('--last', start + 1) : -1;
  const name = nameAt < 0 ? undefined : input[nameAt + 1]?.trim();
  const last = lastAt < 0 ? undefined : input[lastAt + 1];
  const optionAt = Math.max(nameAt, lastAt);
  const args = optionAt < 0 ? input : input.toSpliced(optionAt, 2);
  const commandIndex = args.findIndex(arg => !flags.includes(arg));
  const command = args[commandIndex];
  const actionArity = command === 'start' ? 3 : command === 'send' ? 2 : command === 'stop' ? 1 : 0;
  const action = args.slice(commandIndex + 1, commandIndex + 1 + actionArity);
  const options = args.filter((_, index) => index <= commandIndex || index > commandIndex + actionArity);
  const json = options.includes('--json');
  const all = options.includes('--all');
  const [, argument, ...rest] = options.filter(arg => !flags.includes(arg));
  const output = (value: unknown, plain: () => string) => ({
    code: 0, output: json ? JSON.stringify(value, null, 2) : plain(),
  });
  try {
    if (rest.length || argument?.startsWith('-')) throw new Error(usage);
    if (nameAt >= 0 && (!name || name.startsWith('-'))) throw new Error(usage);
    if (lastAt >= 0 && !/^[1-9][0-9]*$/.test(last ?? '')) throw new Error(usage);
    if (actionArity) {
      if (argument || action.length !== actionArity || !action[0]) throw new Error(usage);
      const [first, second, third] = action;
      if (command === 'start') {
        if ((first !== 'claude' && first !== 'codex') || !second) throw new Error(usage);
        const run = await startRun(first, second, third, name);
        return output({ run_id: run.id, session_id: run.session_id, name: run.name }, () => run.id);
      }
      if (command === 'send') {
        const session = findSession(readSessions(true, now), first);
        const run = await sendMessage(session, second);
        return output({ run_id: run.id, session_id: run.session_id, name: run.name }, () => run.id);
      }
      await stopRun(first);
      return output({ run_id: first }, () => `Stopped ${first}`);
    }
    const isSessionLookup = command === 'status' && Boolean(argument);
    const isOverview = (command === 'list' || command === 'inbox') && !argument;
    if (!isSessionLookup && !isOverview) throw new Error(usage);
    const sessions = readSessions(all, now);
    const ids = new Map<string, number>();
    for (const session of sessions) {
      const id = sessionKey(session).slice(0, session.tool.length + 9);
      ids.set(id, (ids.get(id) ?? 0) + 1);
    }
    const sessionId = (session: SessionStatus) => {
      const full = sessionKey(session);
      const id = full.slice(0, session.tool.length + 9);
      return ids.get(id) === 1 ? id : full;
    };

    if (command === 'list') {
      return output(sessions, () => sessions.map(session => sessionLine(session, now, sessionId(session))).join('\n'));
    }
    if (command === 'status') {
      const session = findSession(sessions, argument);
      if (lastAt < 0) return output(session, () => sessionDetails(session));
      const transcript = readTranscript(session, Number(last)) ?? null;
      return output({ ...session, transcript }, () => sessionDetails(session, transcript));
    }
    const inbox = await readInbox(sessions, github ?? createGitHubClient());
    return output(inbox, () => inboxText(inbox, now, sessionId));
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Cannot run vstack.';
    return { code: 1, output: json ? JSON.stringify({ error: message }) : message };
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const installCode = runInstallCommand(args);
  if (installCode !== undefined) process.exitCode = installCode;
  else {
    const { code, output } = await runCli(args);
    if (output) (code && !args.includes('--json') ? console.error : console.log)(output);
    process.exitCode = code;
  }
}
