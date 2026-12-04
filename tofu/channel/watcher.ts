import type { Inbox } from '../cli/vstack.ts';

export function watchNeedsYou() {
  let lastSessions: string | undefined;
  let lastPulls: string | undefined;

  return (inbox: Inbox): boolean => {
    const sessions: string[] = [];
    const pulls: string[] = [];
    for (const item of inbox['Needs you']) {
      if (item.kind === 'session') {
        const { tool, session_id, state, last_line, repo, branch } = item;
        sessions.push(JSON.stringify([tool, session_id, state, last_line, repo, branch]));
      } else {
        const { url, title, review_requested, ready_to_merge, ci, reviewState, reason } = item;
        pulls.push(JSON.stringify([url, title, review_requested, ready_to_merge, ci, reviewState, reason]));
      }
    }

    const nextSessions = JSON.stringify(sessions.sort());
    const nextPulls = inbox.github_errors.length ? lastPulls : JSON.stringify(pulls.sort());
    const changed = (lastSessions !== undefined && lastSessions !== nextSessions) ||
      (lastPulls !== undefined && lastPulls !== nextPulls);
    lastSessions = nextSessions;
    lastPulls = nextPulls;
    return changed;
  };
}
