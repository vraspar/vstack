import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { loadInbox, type Inbox } from './vstack.ts';

// Each alert starts with this mark. The Tofu skill does not answer a message that starts with it.
export const alertMark = '[Tofu watcher]';

// Sends one alert when Needs you changed since the last check. The first check is silent.
// A GitHub read error keeps the last complete PR view. A failed send keeps the old state, so the next
// check sends the alert again. The text has IDs and states only, because a PR title or a session
// reply can hold instructions, and in a self-chat the alert also reaches Tofu.
export function watchNeedsYou(send: (text: string) => void) {
  let lastSessions: string | undefined;
  let lastPulls: { keys: string; lines: string[] } | undefined;

  return (inbox: Inbox): void => {
    const sessions: string[] = [];
    const sessionLines: string[] = [];
    const pulls: string[] = [];
    const pullLines: string[] = [];
    for (const item of inbox['Needs you']) {
      if (item.kind === 'session') {
        const { tool, session_id, state, last_line, repo, branch } = item;
        sessions.push(JSON.stringify([tool, session_id, state, last_line, repo, branch]));
        const reason = state === 'needs_input' ? 'needs input' : 'asked a question';
        sessionLines.push(`${tool}-${session_id.slice(0, 8)} ${reason}${repo ? ` in ${repo}` : ''}`);
      } else {
        const { url, title, review_requested, ready_to_merge, ci, reviewState, reason } = item;
        pulls.push(JSON.stringify([url, title, review_requested, ready_to_merge, ci, reviewState, reason]));
        pullLines.push(`${item.repo}#${item.number} ${review_requested ? 'needs your review' : 'is ready to merge'}`);
      }
    }

    const nextSessions = JSON.stringify(sessions.sort());
    const nextPulls = inbox.github_errors.length ? lastPulls : { keys: JSON.stringify(pulls.sort()), lines: pullLines };
    const changed = (lastSessions !== undefined && lastSessions !== nextSessions) ||
      (lastPulls !== undefined && lastPulls.keys !== nextPulls?.keys);
    if (changed) {
      const lines = [...sessionLines, ...(nextPulls?.lines ?? []), ...inbox.github_errors];
      send([`${alertMark} Needs you changed.`, ...(lines.length ? lines : ['Nothing needs you now.'])].join('\n'));
    }
    lastSessions = nextSessions;
    lastPulls = nextPulls;
  };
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
  const result = spawnSync('osascript', ['-', text, to], { input: sendScript, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || 'osascript could not send the alert.');
}

if (import.meta.main) {
  const to = process.env.TOFU_IMESSAGE_TO;
  if (!to) {
    console.error('Set TOFU_IMESSAGE_TO to the iMessage address for Tofu alerts.');
    process.exit(1);
  }
  const check = watchNeedsYou(text => sendIMessage(to, text));
  for (;;) {
    try {
      check(await loadInbox());
    } catch (error) {
      console.error(`The Tofu watcher failed: ${error instanceof Error ? error.message : error}`);
    }
    await delay(60_000);
  }
}
