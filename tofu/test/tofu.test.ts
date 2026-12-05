import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const vstack = join(repo, 'tofu/cli/vstack.ts');
const label = 'com.github.vraspar.vstack.tofu';

// tmux keeps one file per session. launchctl only records its arguments.
function fixture(t: TestContext) {
  const root = mkdtempSync(fileURLToPath(new URL('.tofu-test-', import.meta.url)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const sessions = join(root, 'tmux-sessions');
  const calls = join(root, 'calls.jsonl');
  mkdirSync(home);
  mkdirSync(bin);
  mkdirSync(sessions);
  const fake = (name: string, body: string) => writeFileSync(join(bin, name), `#!${process.execPath}
const { appendFileSync, existsSync, rmSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, JSON.stringify([${JSON.stringify(name)}, ...args]) + '\\n');
${body}
`, { mode: 0o700 });
  fake('tmux', `
const session = name => require('node:path').join(${JSON.stringify(sessions)}, name.replace(/^=/, ''));
const target = args[args.indexOf(args[0] === 'new-session' ? '-s' : '-t') + 1];
if (args[0] === 'has-session') process.exit(existsSync(session(target)) ? 0 : 1);
if (args[0] === 'kill-session') { if (!existsSync(session(target))) process.exit(1); rmSync(session(target)); }
if (args[0] === 'new-session') writeFileSync(session(target), '');`);
  fake('launchctl', '');
  for (const name of ['claude', 'osascript']) fake(name, 'process.exit(1);');

  const env = (settings: Record<string, string> = {}): NodeJS.ProcessEnv => {
    const values: NodeJS.ProcessEnv = {
      ...process.env, HOME: home, VSTACK_HOME: join(root, 'vstack'), PATH: `${bin}:/usr/bin:/bin`, ...settings,
    };
    for (const name of ['TOFU_CHANNELS', 'TOFU_IMESSAGE_TO', 'VSTACK_CODEX']) if (!settings[name]) delete values[name];
    return values;
  };
  const run = (args: string[], settings?: Record<string, string>) =>
    spawnSync(process.execPath, [vstack, ...args], { env: env(settings), encoding: 'utf8', timeout: 20_000 });
  const called = () => existsSync(calls) ?
    readFileSync(calls, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]) : [];
  const tmux = () => called().filter(([name]) => name === 'tmux').map(([, ...args]) => args);
  const isRunning = (name: string) => existsSync(join(sessions, name));
  return { root, home, sessions, run, called, tmux, isRunning };
}

test('vstack tofu starts Sonnet with Remote Control in session tofu, and the watcher only with an iMessage address', (t) => {
  const { sessions, run, tmux, isRunning } = fixture(t);
  const channels = 'plugin:imessage@claude-plugins-official plugin:discord@claude-plugins-official';
  const first = run(['tofu'], { TOFU_CHANNELS: channels });
  assert.equal(first.status, 0, first.stderr);
  const [check, start, ...others] = tmux();
  assert.deepEqual(check, ['has-session', '-t', '=tofu']);
  assert.deepEqual(others, []);
  assert.deepEqual(start.slice(0, 6), ['new-session', '-d', '-s', 'tofu', '-c', repo]);
  assert.deepEqual(start.slice(start.indexOf('claude')), [
    'claude', '--model', 'sonnet', '--remote-control', 'tofu',
    '--append-system-prompt-file', join(repo, 'skills/tofu/SKILL.md'),
    '--allowedTools', ...['inbox', 'list', 'status', 'start', 'send', 'stop'].map(command => `Bash(node tofu/cli/vstack.ts ${command} *)`),
    '--channels', ...channels.split(' '),
  ]);
  assert.ok(start.includes(`TOFU_CHANNELS=${channels}`));
  assert.equal(isRunning('tofu-watcher'), false);

  const again = run(['tofu']);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(tmux().filter(([command]) => command === 'new-session').length, 1);

  // Claude Code ended, but the watcher runs on. vstack tofu starts only the missing Claude session.
  rmSync(join(sessions, 'tofu'));
  writeFileSync(join(sessions, 'tofu-watcher'), '');
  const address = { TOFU_IMESSAGE_TO: 'owner@example.com' };
  assert.equal(run(['tofu'], address).status, 0);
  assert.deepEqual(tmux().filter(([command]) => command === 'new-session').slice(1).map(args => args[3]), ['tofu']);

  rmSync(join(sessions, 'tofu-watcher'));
  assert.equal(run(['tofu'], address).status, 0);
  const watcher = tmux().at(-1);
  assert.deepEqual(watcher.slice(0, 6), ['new-session', '-d', '-s', 'tofu-watcher', '-c', repo]);
  assert.ok(watcher.includes('TOFU_IMESSAGE_TO=owner@example.com'));
  assert.equal(watcher.at(-1), join(repo, 'tofu/cli/watcher.ts'));
});

test('vstack tofu fails with one line when tmux is missing', (t) => {
  const { root, run } = fixture(t);
  const empty = join(root, 'empty');
  mkdirSync(empty);
  const result = run(['tofu'], { PATH: empty });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim().split('\n').length, 1);
  assert.match(result.stderr, /tmux/);
});

test('--always-on loads a LaunchAgent that restarts Tofu, and uninstall removes it and stops Tofu', (t) => {
  const { root, home, sessions, run, called, tmux, isRunning } = fixture(t);
  const settings = { TOFU_IMESSAGE_TO: 'owner@example.com', TOFU_CHANNELS: 'plugin:imessage@claude-plugins-official' };
  const result = run(['tofu', '--always-on'], settings);
  assert.equal(result.status, 0, result.stderr);
  const plist = join(home, 'Library/LaunchAgents', `${label}.plist`);
  const agent = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }));
  assert.equal(agent.Label, label);
  assert.equal(agent.RunAtLoad, true);
  assert.deepEqual(agent.StartCalendarInterval, { Hour: 4, Minute: 0 });
  assert.equal(agent.EnvironmentVariables.TOFU_IMESSAGE_TO, 'owner@example.com');
  const uid = process.getuid!();
  assert.deepEqual(called().filter(([name]) => name === 'launchctl'), [
    ['launchctl', 'bootout', `gui/${uid}/${label}`], ['launchctl', 'bootstrap', `gui/${uid}`, plist],
  ]);

  // Run the agent's program as launchd would: at 04:00 with Tofu running, and at login.
  for (const name of ['tofu', 'tofu-watcher']) writeFileSync(join(sessions, name), '');
  for (const running of [true, false]) {
    if (!running) for (const name of ['tofu', 'tofu-watcher']) rmSync(join(sessions, name));
    const before = tmux().length;
    const [program, ...args] = agent.ProgramArguments;
    const restart = spawnSync(program, args, {
      env: { HOME: home, ...agent.EnvironmentVariables }, encoding: 'utf8', timeout: 20_000,
    });
    assert.equal(restart.status, 0, restart.stderr);
    assert.deepEqual(tmux().slice(before).map(([command, ...rest]) => `${command} ${rest.at(command === 'new-session' ? 2 : 1)}`), [
      'kill-session =tofu', 'kill-session =tofu-watcher',
      'has-session =tofu', 'new-session tofu', 'has-session =tofu-watcher', 'new-session tofu-watcher',
    ]);
  }

  const removed = run(['uninstall']);
  assert.equal(removed.status, 0, removed.stderr);
  assert.equal(existsSync(plist), false);
  assert.ok(called().some(call => call.join(' ') === `launchctl bootout gui/${uid}/${label}`));
  assert.equal(isRunning('tofu') || isRunning('tofu-watcher'), false);
  assert.equal(existsSync(join(root, 'vstack')), true);
});
