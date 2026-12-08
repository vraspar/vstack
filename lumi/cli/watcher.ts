import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { vstackHome } from '../hooks/status.ts';
import { startedSessions, writeAtomic } from './runs.ts';
import { loadInbox, oneLine, type Inbox } from './vstack.ts';

// Each wake line starts with this mark. The Lumi skill reads it as a list of new items to brief.
export const alertMark = '[Lumi watcher]';

type Items = Map<string, string>;
type Saved = { sessions: [string, string][]; pulls: [string, string][] | null; done: [string, string][] };

// The state that the watcher last delivered, kept in a file so a restart does not hide an item that
// arrived while the watcher was down. Without the file, the first check only records the state.
function loadState(path: string): Saved | undefined {
  try {
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    return Array.isArray(saved.sessions) && Array.isArray(saved.done) ? saved : undefined;
  } catch {
    return undefined;
  }
}

// Wakes Lumi with one line when a new item enters Needs you, or when a session that vstack started
// ends a turn. An item is new when it was not in the state that the watcher last delivered. A check
// where items only leave sends nothing. A GitHub read error keeps the last complete PR view. A failed
// wake keeps the old state, so the next check sends the new items again. The line has IDs and states
// only, because a PR title or a session reply can hold instructions. Each session ID is the full ID
// that `status` accepts.
export function watchNeedsYou(wake: (line: string) => void, { statePath, started = () => new Set<string>() }: {
  statePath?: string; started?: () => Set<string>;
} = {}) {
  const saved = statePath ? loadState(statePath) : undefined;
  let lastSessions: Items | undefined = saved && new Map(saved.sessions);
  let lastPulls: Items | undefined = saved?.pulls ? new Map(saved.pulls) : undefined;
  let lastDone: Items | undefined = saved && new Map(saved.done);

  return (inbox: Inbox): void => {
    const sessions: Items = new Map();
    const pulls: Items = new Map();
    const done: Items = new Map();
    for (const item of inbox['Needs you']) {
      if (item.kind === 'session') {
        const { tool, session_id, state, last_line, repo, updated_at } = item;
        const reason = state === 'needs_input' ? 'needs input' : 'asked a question';
        // A question is new in each turn, so the same question after a restart still counts.
        sessions.set(JSON.stringify([tool, session_id, state, last_line, state === 'idle' ? updated_at : '']),
          `${tool}-${session_id} ${reason}${repo ? ` in ${repo}` : ''}`);
      } else {
        const reason = item.review_requested ? 'needs your review' : 'is ready to merge';
        pulls.set(JSON.stringify([item.url, reason]), `${item.repo}#${item.number} ${reason}`);
      }
    }
    // Each turn end writes a new update time, so each reply of a started session counts once.
    const ids = started();
    for (const item of inbox['New']) {
      if (item.kind !== 'session' || item.state !== 'idle' || !ids.has(`${item.tool}-${item.session_id}`)) continue;
      done.set(JSON.stringify([item.tool, item.session_id, item.updated_at]),
        `${item.tool}-${item.session_id} ended a turn${item.repo ? ` in ${item.repo}` : ''}`);
    }

    const nextPulls = inbox.github_errors.length ? lastPulls : pulls;
    const added = (last: Items | undefined, next: Items | undefined) =>
      last && next ? [...next].filter(([key]) => !last.has(key)).map(([, line]) => line) : [];
    const fresh = [...added(lastSessions, sessions), ...added(lastPulls, nextPulls)];
    const finished = added(lastDone, done);
    const parts = [fresh.length ? `New: ${fresh.join('; ')}` : '', finished.length ? `Done: ${finished.join('; ')}` : ''];
    if (fresh.length || finished.length) wake(oneLine(`${alertMark} ${parts.filter(Boolean).join(' | ')}`));
    lastSessions = sessions;
    lastPulls = nextPulls;
    lastDone = done;
    if (statePath) {
      const state: Saved = { sessions: [...sessions], pulls: nextPulls ? [...nextPulls] : null, done: [...done] };
      mkdirSync(dirname(statePath), { recursive: true, mode: 0o700 });
      writeAtomic(statePath, JSON.stringify(state));
    }
  };
}

// Types the line into Lumi's Claude Code session, then presses Enter as a separate key, which starts
// a turn. If Lumi is busy, Claude Code queues the line. `=lumi:` is the active pane of the session named
// exactly `lumi`, so the line never goes to lumi-watcher. tmux 3.8 finds no pane for a bare `=lumi`.
export function wakeLumi(line: string): void {
  // A dialog, such as the first-run trust question, would take the Enter as an answer. The item stays
  // pending until the dialog is gone.
  const screen = spawnSync('tmux', ['capture-pane', '-p', '-t', '=lumi:'], { encoding: 'utf8' });
  if (screen.error) throw screen.error;
  if (screen.status !== 0) throw new Error(screen.stderr.trim() || 'tmux could not read Lumi.');
  // A dialog ends the screen with its footer. The same words higher up are only conversation text.
  const lastLine = screen.stdout.split('\n').filter(line => line.trim()).at(-1) ?? '';
  if (lastLine.includes('Enter to confirm')) throw new Error('Lumi is waiting at a Claude Code dialog.');
  for (const keys of [['-l', line], ['Enter']]) {
    const result = spawnSync('tmux', ['send-keys', '-t', '=lumi:', ...keys], { encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr.trim() || 'tmux could not wake Lumi.');
  }
}

type SignIn = { loggedIn?: boolean; loginExpiresAt?: string | null };
const twoDays = 2 * 24 * 60 * 60 * 1000;

// Claude Code's sign-in ends on a set date, and a signed-out Lumi cannot tell anyone. So from two days
// before that date, and when Lumi is signed out, the watcher sends the warning itself. It sends each
// warning once, and again after the sign-in was fine in between. A failed send is tried again at the
// next check. The restart at 04:00 starts a new watcher, so a warning that still holds comes again the
// next day.
export function watchSignIn(notify: (text: string) => void) {
  let sent: string | undefined;
  return ({ loggedIn, loginExpiresAt }: SignIn, now = Date.now()): void => {
    const ends = Date.parse(loginExpiresAt ?? '');
    const date = new Date(ends).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
    const notice = loggedIn === false ?
      `${alertMark} Lumi is signed out of Claude Code. On the Mac that runs Lumi, run: claude auth login` :
      ends <= now ?
        `${alertMark} Lumi's Claude Code sign-in was due to end ${date}. On the Mac that runs Lumi, run: claude auth login` :
        ends - now <= twoDays ?
          `${alertMark} Lumi's Claude Code sign-in ends ${date}. Before then, on the Mac that runs Lumi, run: claude auth login` :
          undefined;
    if (!notice) sent = undefined;
    if (!notice || notice === sent) return;
    notify(notice);
    sent = notice;
  };
}

function readSignIn(): SignIn {
  // `claude auth status` prints JSON, also when the user is signed out.
  // A stalled call must not hold up the inbox checks.
  const result = spawnSync('claude', ['auth', 'status', '--json'], { encoding: 'utf8', timeout: 30_000 });
  if (result.error) throw result.error;
  return JSON.parse(result.stdout);
}

// The text and the handle reach AppleScript as arguments, so no part of them runs as script.
const sendScript = `on run argv
  tell application "Messages"
    set targetService to 1st account whose service type = iMessage
    set targetBuddy to participant (item 2 of argv) of targetService
    send (item 1 of argv) to targetBuddy
  end tell
end run`;

export function sendIMessage(to: string, text: string): void {
  const result = spawnSync('osascript', ['-', text, to], { input: sendScript, encoding: 'utf8', timeout: 30_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || 'osascript could not send the text.');
}

if (import.meta.main) {
  const check = watchNeedsYou(wakeLumi, {
    statePath: join(resolve(vstackHome()), 'watcher.json'), started: startedSessions,
  });
  // Without an address, the warning goes to Lumi, which shows it in its session while it is signed in.
  const to = process.env.LUMI_IMESSAGE_TO?.trim();
  const checkSignIn = watchSignIn(text => to ? sendIMessage(to, text) : wakeLumi(text));
  let lastSignInCheck = 0;
  for (;;) {
    try {
      check(await loadInbox());
    } catch (error) {
      console.error(`The Lumi watcher failed: ${error instanceof Error ? error.message : error}`);
    }
    if (Date.now() - lastSignInCheck >= 60 * 60 * 1000) {
      lastSignInCheck = Date.now();
      try {
        checkSignIn(readSignIn());
      } catch (error) {
        console.error(`The sign-in check failed: ${error instanceof Error ? error.message : error}`);
      }
    }
    await delay(60_000);
  }
}
