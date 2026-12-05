import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { loadInbox, oneLine, type Inbox } from './vstack.ts';

// Each wake line starts with this mark. The Lumi skill reads it as a list of new items to brief.
export const alertMark = '[Lumi watcher]';

type Items = Map<string, string>;

// Wakes Lumi with one line when a new item enters Needs you. An item is new when it was not in the
// state that the watcher last delivered. The first check is silent, and so is a check where items
// only leave. A GitHub read error keeps the last complete PR view. A failed wake keeps the old state,
// so the next check sends the new items again. The line has IDs and states only, because a PR title
// or a session reply can hold instructions. Each session ID is the full ID that `status` accepts.
export function watchNeedsYou(wake: (line: string) => void) {
  let lastSessions: Items | undefined;
  let lastPulls: Items | undefined;

  return (inbox: Inbox): void => {
    const sessions: Items = new Map();
    const pulls: Items = new Map();
    for (const item of inbox['Needs you']) {
      if (item.kind === 'session') {
        const { tool, session_id, state, last_line, repo } = item;
        const reason = state === 'needs_input' ? 'needs input' : 'asked a question';
        sessions.set(JSON.stringify([tool, session_id, state, last_line]),
          `${tool}-${session_id} ${reason}${repo ? ` in ${repo}` : ''}`);
      } else {
        const reason = item.review_requested ? 'needs your review' : 'is ready to merge';
        pulls.set(JSON.stringify([item.url, reason]), `${item.repo}#${item.number} ${reason}`);
      }
    }

    const nextPulls = inbox.github_errors.length ? lastPulls : pulls;
    const added = (last: Items | undefined, next: Items | undefined) =>
      last && next ? [...next].filter(([key]) => !last.has(key)).map(([, line]) => line) : [];
    const lines = [...added(lastSessions, sessions), ...added(lastPulls, nextPulls)];
    if (lines.length) wake(oneLine(`${alertMark} New: ${lines.join('; ')}`));
    lastSessions = sessions;
    lastPulls = nextPulls;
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

if (import.meta.main) {
  const check = watchNeedsYou(wakeLumi);
  for (;;) {
    try {
      check(await loadInbox());
    } catch (error) {
      console.error(`The Lumi watcher failed: ${error instanceof Error ? error.message : error}`);
    }
    await delay(60_000);
  }
}
