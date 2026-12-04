import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { watchNeedsYou } from '../channel/watcher.ts';
import type { Inbox } from '../cli/vstack.ts';

const previousHome = process.env.VSTACK_HOME;
let home: string;

before(() => {
  home = mkdtempSync(fileURLToPath(new URL('./.vstack-channel-', import.meta.url)));
  process.env.VSTACK_HOME = home;
});

after(() => {
  if (previousHome === undefined) delete process.env.VSTACK_HOME;
  else process.env.VSTACK_HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
});

const session = {
  kind: 'session', tool: 'claude', session_id: 'waiting', state: 'needs_input',
  cwd: '/sample/project', repo: 'sample/project', branch: 'main', last_line: '',
  updated_at: '2026-12-04T10:00:00Z', transcript_path: null,
} as const;
const pr = {
  kind: 'pr', repo: 'sample/project', number: 1, title: 'Add a setting',
  url: 'https://github.com/sample/project/pull/1', updatedAt: '2026-12-04T10:00:00Z',
  review_requested: true, ready_to_merge: false, ci: 'pending', reviewState: 'unchecked',
} as const;

function inbox(needs: Inbox['Needs you'], github_errors: string[] = []): Inbox {
  return { 'Needs you': needs, 'In progress': [], 'New': [], github_errors };
}

test('the watcher reports changes after the first read', () => {
  const check = watchNeedsYou();
  const later = '2026-12-04T10:01:00Z';
  const otherSession = { ...session, session_id: 'also-waiting' };
  const baseline = inbox([session, otherSession, pr]);
  assert.equal(check(baseline), false);
  assert.equal(check({
    ...inbox([{ ...pr, updatedAt: later }, otherSession, { ...session, updated_at: later }]),
    'In progress': [{ ...session, session_id: 'working', state: 'working' }],
  }), false);
  const changed = inbox([{ ...session, last_line: 'Run the checks?' }, otherSession, pr]);
  assert.equal(check(changed), true);
  assert.equal(check(changed), false);
  assert.equal(check(inbox([])), true);
});

test('GitHub errors do not hide a session change or report a missing PR', () => {
  const check = watchNeedsYou();
  const errors = ['Cannot read your review requests.'];
  assert.equal(check(inbox([session, pr])), false);
  assert.equal(check(inbox([session], errors)), false);
  assert.equal(check(inbox([], errors)), true);
  assert.equal(check(inbox([pr])), false);
  assert.equal(check(inbox([])), true);

  const startedOffline = watchNeedsYou();
  assert.equal(startedOffline(inbox([], errors)), false);
  assert.equal(startedOffline(inbox([pr])), false);
});

test('the launcher passes Remote Control and the watcher, and chat channels only when set', () => {
  const tofu = join(home, 'tofu');
  const sdk = join(tofu, 'channel/node_modules/@modelcontextprotocol/sdk');
  const bin = join(home, 'bin');
  mkdirSync(sdk, { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(sdk, 'package.json'), '{}');
  symlinkSync(process.execPath, join(bin, 'node'));
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 });
  const launcher = join(tofu, 'start-tofu.sh');
  copyFileSync(new URL('../start-tofu.sh', import.meta.url), launcher);

  const launch = (channels?: string) => execFileSync('/bin/sh', [launcher], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, TOFU_CHANNELS: channels ?? '' },
  }).trimEnd().split('\n');
  const plain = launch();
  assert.deepEqual(plain.slice(0, 3), ['--remote-control', 'tofu', '--mcp-config']);
  assert.deepEqual(JSON.parse(plain[3]).mcpServers['tofu-watcher'].args, [join(tofu, 'channel/server.ts')]);
  assert.ok(!plain.includes('--channels'));
  assert.deepEqual(plain.slice(-2), ['--dangerously-load-development-channels', 'server:tofu-watcher']);

  const chats = launch('plugin:imessage@claude-plugins-official plugin:discord@claude-plugins-official');
  const at = chats.indexOf('--channels');
  assert.deepEqual(chats.slice(at, at + 3),
    ['--channels', 'plugin:imessage@claude-plugins-official', 'plugin:discord@claude-plugins-official']);
});
