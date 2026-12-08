import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const vstack = join(repo, 'lumi/cli/vstack.ts');
const label = 'com.github.vraspar.vstack.lumi';

// tmux keeps one file per session. launchctl only records its arguments.
function fixture(t: TestContext) {
  const root = mkdtempSync(fileURLToPath(new URL('.lumi-test-', import.meta.url)));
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
  fake('claude', 'process.exit(1);');

  const env = (settings: Record<string, string> = {}): NodeJS.ProcessEnv => {
    const values: NodeJS.ProcessEnv = {
      ...process.env, HOME: home, VSTACK_HOME: join(root, 'vstack'), PATH: `${bin}:/usr/bin:/bin`, ...settings,
    };
    for (const name of ['LUMI_CHANNELS', 'LUMI_IMESSAGE_TO', 'VSTACK_CODEX', 'VSTACK_LUMI']) if (!settings[name]) delete values[name];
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

const commands = [
  ...['inbox', 'list', 'status', 'start', 'send', 'stop'].map(command => `Bash(node lumi/cli/vstack.ts ${command} *)`),
  'ListAgents', 'SendMessage',
];

test('vstack lumi starts Sonnet with Remote Control in session lumi, and the watcher with it', (t) => {
  const { sessions, run, tmux } = fixture(t);
  const channels = 'plugin:imessage@claude-plugins-official plugin:discord@claude-plugins-official';
  const address = 'owner@example.com';
  const first = run(['lumi'], { LUMI_CHANNELS: channels, LUMI_IMESSAGE_TO: ` ${address}\n` });
  assert.equal(first.status, 0, first.stderr);
  const [check, start, checkWatcher, watcher, ...others] = tmux();
  assert.deepEqual(check, ['has-session', '-t', '=lumi']);
  assert.deepEqual(checkWatcher, ['has-session', '-t', '=lumi-watcher']);
  assert.deepEqual(others, []);
  assert.deepEqual(start.slice(0, 6), ['new-session', '-d', '-s', 'lumi', '-c', repo]);
  const prompt = start[start.indexOf('--append-system-prompt') + 1];
  assert.deepEqual(start.slice(start.indexOf('claude')), [
    'claude', '--model', 'sonnet', '--remote-control', 'lumi', '--permission-mode', 'dontAsk', '--append-system-prompt', prompt,
    '--allowedTools', ...commands, 'mcp__plugin_imessage_imessage__reply',
    '--channels', ...channels.split(' '),
  ]);
  // The prompt is the skill without its front matter, and its last line is the user's address.
  assert.ok(prompt.startsWith('# Lumi\n'));
  assert.ok(prompt.includes('## Where to send briefs'));
  assert.equal(prompt.trimEnd().split('\n').at(-1), `The user's iMessage address: ${address}`);
  assert.ok(start.includes(`LUMI_CHANNELS=${channels}`));
  assert.ok(start.includes('VSTACK_LUMI=1'));
  assert.deepEqual(watcher.slice(0, 6), ['new-session', '-d', '-s', 'lumi-watcher', '-c', repo]);
  assert.equal(watcher.at(-1), join(repo, 'lumi/cli/watcher.ts'));

  const again = run(['lumi']);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(tmux().filter(([command]) => command === 'new-session').length, 2);

  // When one session ended and the other runs on, vstack lumi starts only the missing one.
  for (const ended of ['lumi', 'lumi-watcher']) {
    rmSync(join(sessions, ended));
    const before = tmux().length;
    assert.equal(run(['lumi']).status, 0);
    assert.deepEqual(tmux().slice(before).filter(([command]) => command === 'new-session').map(args => args[3]), [ended]);
  }
});

test('without LUMI_IMESSAGE_TO, Lumi learns that no address is set and cannot text without a prompt', (t) => {
  const { run, tmux } = fixture(t);
  assert.equal(run(['lumi']).status, 0);
  const start = tmux().find(([command, , , name]) => command === 'new-session' && name === 'lumi')!;
  const prompt = start[start.indexOf('--append-system-prompt') + 1];
  assert.equal(prompt.trimEnd().split('\n').at(-1), "The user's iMessage address is not set.");
  assert.deepEqual(start.slice(start.indexOf('--allowedTools') + 1), commands);
  // Unset settings go in empty, so the tmux server cannot hand either session an old address.
  const watcher = tmux().find(([command, , , name]) => command === 'new-session' && name === 'lumi-watcher')!;
  for (const session of [start, watcher]) {
    assert.ok(session.includes('LUMI_IMESSAGE_TO='));
    assert.ok(session.includes('LUMI_CHANNELS='));
  }
});

test('an address that setup saved turns on iMessage texts without shell settings, and shell settings win', (t) => {
  const { root, sessions, run, tmux } = fixture(t);
  const setup = (...args: string[]) => spawnSync(process.execPath, [join(repo, 'lumi/cli/install.ts'), 'setup', ...args],
    { env: { ...process.env, HOME: join(root, 'home'), VSTACK_HOME: join(root, 'vstack') }, encoding: 'utf8' });
  const lumi = (settings?: Record<string, string>) => {
    for (const name of ['lumi', 'lumi-watcher']) rmSync(join(sessions, name), { force: true });
    const before = tmux().length;
    assert.equal(run(['lumi'], settings).status, 0);
    const started = tmux().slice(before).filter(([command]) => command === 'new-session');
    const start = started.find(([, , , name]) => name === 'lumi')!;
    return { start, watcher: started.find(([, , , name]) => name === 'lumi-watcher')!,
      address: start[start.indexOf('--append-system-prompt') + 1].trimEnd().split('\n').at(-1) };
  };
  // A script or an agent gets no question.
  assert.match(run(['setup']).stdout, /run vstack setup in a terminal/);
  assert.match(setup('--imessage', 'owner@example.com').stdout, /text its briefs to owner@example\.com/);

  const saved = lumi();
  assert.equal(saved.address, "The user's iMessage address: owner@example.com");
  assert.deepEqual(saved.start.slice(saved.start.indexOf('--allowedTools') + 1),
    [...commands, 'mcp__plugin_imessage_imessage__reply', '--channels', 'plugin:imessage@claude-plugins-official']);
  assert.ok(saved.watcher.includes('LUMI_IMESSAGE_TO=owner@example.com'));

  const shell = lumi({ LUMI_IMESSAGE_TO: 'other@example.com' });
  assert.equal(shell.address, "The user's iMessage address: other@example.com");
  assert.ok(shell.watcher.includes('LUMI_IMESSAGE_TO=other@example.com'));

  // Discord alone turns the saved address off, also for the watcher's texts.
  const discord = lumi({ LUMI_CHANNELS: 'plugin:discord@claude-plugins-official' });
  assert.equal(discord.address, "The user's iMessage address is not set.");
  assert.ok(discord.watcher.includes('LUMI_IMESSAGE_TO='));

  setup('--imessage', 'off');
  assert.equal(lumi().address, "The user's iMessage address is not set.");
});

test('with LUMI_IMESSAGE_TO but no iMessage channel, Lumi cannot text', (t) => {
  const { run, tmux } = fixture(t);
  const discord = 'plugin:discord@claude-plugins-official';
  assert.equal(run(['lumi'], { LUMI_CHANNELS: discord, LUMI_IMESSAGE_TO: 'owner@example.com' }).status, 0);
  const start = tmux().find(([command, , , name]) => command === 'new-session' && name === 'lumi')!;
  const prompt = start[start.indexOf('--append-system-prompt') + 1];
  assert.equal(prompt.trimEnd().split('\n').at(-1), "The user's iMessage address is not set.");
  assert.deepEqual(start.slice(start.indexOf('--allowedTools') + 1), [...commands, '--channels', discord]);
});

test('vstack lumi fails with one line when tmux is missing', (t) => {
  const { root, run } = fixture(t);
  const empty = join(root, 'empty');
  mkdirSync(empty);
  const result = run(['lumi'], { PATH: empty });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim().split('\n').length, 1);
  assert.match(result.stderr, /tmux/);
});

test('--always-on loads a LaunchAgent that restarts Lumi, and uninstall removes it and stops Lumi', (t) => {
  const { root, home, sessions, run, called, tmux, isRunning } = fixture(t);
  const settings = { LUMI_CHANNELS: 'plugin:imessage@claude-plugins-official', LUMI_IMESSAGE_TO: 'owner@example.com' };
  const result = run(['lumi', '--always-on'], settings);
  assert.equal(result.status, 0, result.stderr);
  const plist = join(home, 'Library/LaunchAgents', `${label}.plist`);
  const agent = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }));
  assert.equal(agent.Label, label);
  assert.equal(agent.RunAtLoad, true);
  assert.deepEqual(agent.StartCalendarInterval, { Hour: 4, Minute: 0 });
  assert.equal(agent.EnvironmentVariables.LUMI_CHANNELS, settings.LUMI_CHANNELS);
  assert.equal(agent.EnvironmentVariables.LUMI_IMESSAGE_TO, settings.LUMI_IMESSAGE_TO);
  assert.equal(agent.StandardOutPath, join(root, 'vstack/lumi.log'));
  const uid = process.getuid!();
  assert.deepEqual(called().filter(([name]) => name === 'launchctl'), [
    ['launchctl', 'bootout', `gui/${uid}/${label}`], ['launchctl', 'bootstrap', `gui/${uid}`, plist],
  ]);

  // Run the agent's program as launchd would: at 04:00 with Lumi running, and at login.
  for (const name of ['lumi', 'lumi-watcher']) writeFileSync(join(sessions, name), '');
  for (const running of [true, false]) {
    if (!running) for (const name of ['lumi', 'lumi-watcher']) rmSync(join(sessions, name));
    const before = tmux().length;
    const [program, ...args] = agent.ProgramArguments;
    const restart = spawnSync(program, args, {
      env: { HOME: home, ...agent.EnvironmentVariables }, encoding: 'utf8', timeout: 20_000,
    });
    assert.equal(restart.status, 0, restart.stderr);
    assert.deepEqual(tmux().slice(before).map(([command, ...rest]) => `${command} ${rest.at(command === 'new-session' ? 2 : 1)}`), [
      'kill-session =lumi', 'kill-session =lumi-watcher',
      'has-session =lumi', 'new-session lumi', 'has-session =lumi-watcher', 'new-session lumi-watcher',
    ]);
  }

  const removed = run(['uninstall']);
  assert.equal(removed.status, 0, removed.stderr);
  assert.equal(existsSync(plist), false);
  assert.ok(called().some(call => call.join(' ') === `launchctl bootout gui/${uid}/${label}`));
  assert.equal(isRunning('lumi') || isRunning('lumi-watcher'), false);
  assert.equal(existsSync(join(root, 'vstack')), true);
});
