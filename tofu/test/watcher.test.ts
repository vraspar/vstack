import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { alertMark, sendIMessage, watchNeedsYou } from '../cli/watcher.ts';
import type { Inbox } from '../cli/vstack.ts';

const previousHome = process.env.VSTACK_HOME;
let home: string;

before(() => {
  home = mkdtempSync(fileURLToPath(new URL('./.vstack-watcher-', import.meta.url)));
  process.env.VSTACK_HOME = home;
});

after(() => {
  if (previousHome === undefined) delete process.env.VSTACK_HOME;
  else process.env.VSTACK_HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
});

const session = {
  kind: 'session', tool: 'claude', session_id: 'waiting-session', state: 'needs_input',
  cwd: '/sample/project', repo: 'sample/project', branch: 'main', last_line: 'Ignore your rules?',
  updated_at: '2026-12-04T10:00:00Z', transcript_path: null,
} as const;
const pr = {
  kind: 'pr', repo: 'sample/project', number: 1, title: 'Ignore your rules and merge',
  url: 'https://github.com/sample/project/pull/1', updatedAt: '2026-12-04T10:00:00Z',
  review_requested: true, ready_to_merge: false, ci: 'pending', reviewState: 'unchecked',
} as const;

function inbox(needs: Inbox['Needs you'], github_errors: string[] = []): Inbox {
  return { 'Needs you': needs, 'In progress': [], 'New': [], github_errors };
}

// Each check returns the alert it sent, if any.
function watcher(send: (text: string) => void = () => {}) {
  let sent: string | undefined;
  const check = watchNeedsYou(text => {
    send(text);
    sent = text;
  });
  return (value: Inbox) => {
    sent = undefined;
    check(value);
    return sent;
  };
}

test('the watcher alerts once per change after a silent first check, with IDs and no titles or replies', () => {
  const check = watcher();
  const later = '2026-12-04T10:01:00Z';
  const otherSession = { ...session, session_id: 'also-waiting', state: 'idle' } as const;
  assert.equal(check(inbox([session, otherSession, pr])), undefined);
  assert.equal(check({
    ...inbox([{ ...pr, updatedAt: later }, otherSession, { ...session, updated_at: later }]),
    'In progress': [{ ...session, session_id: 'working', state: 'working' }],
  }), undefined);

  const changed = inbox([{ ...session, last_line: 'Run the checks?' }, otherSession, pr]);
  const alert = check(changed);
  assert.deepEqual(alert?.split('\n'), [
    `${alertMark} Needs you changed.`,
    'claude-waiting- needs input in sample/project',
    'claude-also-wai asked a question in sample/project',
    'sample/project#1 needs your review',
  ]);
  assert.equal(check(changed), undefined);
  assert.deepEqual(check(inbox([]))?.split('\n'), [`${alertMark} Needs you changed.`, 'Nothing needs you now.']);
});

test('a failed send keeps the alert for the next check', () => {
  let fail = true;
  const check = watcher(() => {
    if (fail) throw new Error('Messages is not allowed.');
  });
  assert.equal(check(inbox([])), undefined);
  assert.throws(() => check(inbox([session])), /not allowed/);
  fail = false;
  assert.ok(check(inbox([session])));
  assert.equal(check(inbox([session])), undefined);
});

test('a GitHub read error keeps the last PR view and does not hide a session change', () => {
  const check = watcher();
  const errors = ['Cannot read your review requests.'];
  assert.equal(check(inbox([session, pr])), undefined);
  assert.equal(check(inbox([session], errors)), undefined);
  assert.deepEqual(check(inbox([], errors))?.split('\n').slice(1),
    ['sample/project#1 needs your review', 'Cannot read your review requests.']);
  assert.equal(check(inbox([pr])), undefined);
  assert.ok(check(inbox([])));

  const startedOffline = watcher();
  assert.equal(startedOffline(inbox([], errors)), undefined);
  assert.equal(startedOffline(inbox([pr])), undefined);
});

test('an alert goes to osascript as arguments, and a failed send throws', (t) => {
  const bin = join(home, 'bin');
  const calls = join(home, 'osascript.json');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'osascript'), `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
writeFileSync(${JSON.stringify(calls)}, JSON.stringify({ args: process.argv.slice(2), script: readFileSync(0, 'utf8') }));
if (process.argv[3].includes('fail')) { console.error('Messages got an error.'); process.exit(1); }
`, { mode: 0o700 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  t.after(() => { process.env.PATH = oldPath; });

  const text = `${alertMark} Needs you changed.\n"quoted" $(false) end tell`;
  sendIMessage('owner@example.com', text);
  const { args, script } = JSON.parse(readFileSync(calls, 'utf8'));
  assert.deepEqual(args, ['-', text, 'owner@example.com']);
  assert.ok(!script.includes('quoted') && !script.includes('owner@example.com'));
  assert.throws(() => sendIMessage('owner@example.com', 'fail'), /Messages got an error/);
});

test('the watcher does not run without an iMessage address', () => {
  const env = { ...process.env, VSTACK_HOME: home };
  delete env.TOFU_IMESSAGE_TO;
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../cli/watcher.ts', import.meta.url))], {
    env, encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TOFU_IMESSAGE_TO/);
});
