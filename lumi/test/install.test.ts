import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const claudeRules = '.claude/CLAUDE.md';
const codexRules = '.codex/AGENTS.md';
const claudeConfig = '.claude/settings.json';
const codexConfig = '.codex/hooks.json';
const rules = 'instructions/working-style.md';
const skills = ['review', 'learn', 'lumi'];
const skillLinks = ['.claude/skills/vstack', ...skills.map(skill => `.agents/skills/${skill}`)];
const commandLink = '.local/bin/vstack';
const claudeEvents = ['UserPromptSubmit', 'Stop', 'Notification'];
const codexEvents = ['UserPromptSubmit', 'Stop', 'PermissionRequest', 'Interrupt'];
type Group = { matcher?: string; hooks: { type: string; command: string; timeout?: number }[] };
type Config = { hooks: Record<string, Group[]>; [key: string]: unknown };
const userHook = { type: 'command', command: 'echo user hook' };

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'vstack-install-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const source = join(root, 'source');
  const checkout = join(home, '.local/share/vstack');
  const command = join(home, commandLink);
  // Uninstall stops the Lumi tmux sessions. A fake tmux keeps it away from a real Lumi.
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'tmux'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const env: NodeJS.ProcessEnv = {
    ...process.env, HOME: home, SHELL: '/bin/bash', VSTACK_REPO_URL: source,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', PATH: `${bin}:${process.env.PATH}`,
  };
  delete env.VSTACK_HOME;
  const run = (program: string, args: string[], input?: string, cwd = home) => {
    const result = spawnSync(program, args, { cwd, env, input, encoding: 'utf8', timeout: 30_000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${program} ${args.join(' ')}\n${result.stdout}${result.stderr}`);
    return result.stdout;
  };
  const git = (cwd: string, ...args: string[]) => run('git', args, undefined, cwd);
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), content);
  };
  const read = (path: string) => readFileSync(join(home, path), 'utf8');
  const readConfig = (path: string): Config => JSON.parse(read(path));
  const writeConfig = (path: string, value: Config) => write(path, JSON.stringify(value, null, 2) + '\n');
  const link = (path: string, target: string) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    symlinkSync(target, join(home, path));
  };

  mkdirSync(home);
  mkdirSync(source);
  const files = git(repo, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
    'install.sh', '.claude-plugin', 'instructions', 'skills', 'lumi/cli', 'lumi/hooks');
  for (const path of files.split('\0').filter(Boolean)) {
    const target = join(source, path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(repo, path), target);
  }
  git(source, 'init', '-q', '-b', 'main');
  git(source, 'add', '.');
  git(source, '-c', 'user.name=Installer Test', '-c', 'user.email=installer@example.test', 'commit', '-qm', 'Create fixture');
  return {
    home, source, checkout, command, git, run, read, write, readConfig, writeConfig, link,
    install: () => run('/bin/bash', [], readFileSync(join(repo, 'install.sh'), 'utf8')),
    vstack: (...args: string[]) => run(command, args),
  };
}

function assertSkills(home: string, checkout: string): void {
  for (const skill of skills) {
    const source = join(realpathSync(checkout), `skills/${skill}/SKILL.md`);
    assert.equal(realpathSync(join(home, `.claude/skills/vstack/skills/${skill}/SKILL.md`)), source);
    assert.equal(realpathSync(join(home, `.agents/skills/${skill}/SKILL.md`)), source);
  }
}

test('piped install clones, links both skill sets, and defers optional setup', (t) => {
  const { home, source, checkout, command, git, run, install, vstack } = fixture(t);
  assert.match(install(), /\bvstack setup\b/);
  assert.equal(git(checkout, 'remote', 'get-url', 'origin').trim(), source);
  assertSkills(home, checkout);
  assert.equal(run('/bin/bash', ['--noprofile', '--norc', '-c',
    '. "$HOME/.bashrc"; command -v vstack']).trim(), command);
  assert.deepEqual(JSON.parse(vstack('list', '--json')), []);
  for (const path of [claudeRules, codexRules, claudeConfig, codexConfig]) {
    assert.equal(existsSync(join(home, path)), false, path);
  }
});

test('install and setup leave a working setup unchanged on a second run', (t) => {
  const { home, checkout, read, readConfig, run, install, vstack } = fixture(t);
  install();
  vstack('setup');
  const paths = [commandLink, ...skillLinks, '.bashrc', '.bash_profile', claudeRules, codexRules, claudeConfig, codexConfig];
  const snapshot = () => paths.map(path => {
    const target = join(home, path);
    const status = lstatSync(target, { throwIfNoEntry: false });
    return status && [status.mtimeMs, status.isSymbolicLink() ? readlinkSync(target) : read(path)];
  });
  const imported = read(claudeRules).split('\n').find(line => line.startsWith('@'))?.slice(1);
  assert.ok(imported);
  assert.equal(realpathSync(imported.replace(/^~\//, home + '/')), join(realpathSync(checkout), rules));
  const before = snapshot();
  install();
  vstack('setup');
  assert.deepEqual(snapshot(), before);
  run('/bin/sh', ['-c', readConfig(codexConfig).hooks.Stop[0].hooks[0].command], JSON.stringify({
    cwd: home, hook_event_name: 'Stop', session_id: 'installed-hook', last_assistant_message: 'The hook ran.',
  }));
  assert.equal(JSON.parse(vstack('status', 'codex-installed-hook', '--json')).last_line, 'The hook ran.');
});

test('an existing checkout adopts a hand installation without adding duplicates', (t) => {
  const { home, source, checkout, git, run, read, write, readConfig, writeConfig, link, vstack } = fixture(t);
  const existing = join(home, 'code/vstack');
  mkdirSync(dirname(existing), { recursive: true });
  git(home, 'clone', '-q', source, existing);
  link(skillLinks[0], existing);
  for (const skill of skills) link(`.agents/skills/${skill}`, join(existing, 'skills', skill));
  link(codexRules, join(existing, rules));
  const handRules = `# User rules\n\n@~/code/vstack/${rules}\n`;
  write(claudeRules, handRules);

  const legacy = (tool: string, events: string[]): Config => ({
    hooks: Object.fromEntries(events.map(event => [event, [{
      hooks: [{ type: 'command', command: `'/opt/homebrew/opt/node@24/bin/node' '${join(realpathSync(existing), 'lumi/hooks/status.ts')}' ${tool}`, timeout: 5 }],
    }]])),
  });
  const claude = legacy('claude', claudeEvents);
  const codex = legacy('codex', codexEvents.slice(0, -1));
  writeConfig(claudeConfig, claude);
  writeConfig(codexConfig, codex);
  run('./install.sh', [], undefined, existing);
  vstack('setup');
  assert.equal(existsSync(checkout), false);
  assertSkills(home, existing);
  assert.equal(read(claudeRules), handRules);
  assert.equal(realpathSync(join(home, codexRules)), join(realpathSync(existing), rules));
  assert.deepEqual(readConfig(claudeConfig), claude);
  const { Interrupt, ...adopted } = readConfig(codexConfig).hooks;
  assert.equal(Interrupt.length, 1);
  assert.deepEqual(adopted, codex.hooks);

  vstack('uninstall');
  assert.equal(existsSync(existing), true);
  assert.equal(read(claudeRules), handRules);
  for (const path of [...skillLinks, codexRules]) assert.equal(lstatSync(join(home, path), { throwIfNoEntry: false }), undefined);
  assert.deepEqual(readConfig(claudeConfig), {});
  assert.deepEqual(readConfig(codexConfig), {});
});

test('uninstall removes installed entries and keeps user lines and settings', (t) => {
  const { home, checkout, read, write, readConfig, writeConfig, install, vstack } = fixture(t);
  const path = '.bashrc';
  const original = 'export MY_SETTING=true\n';
  const laterRule = '# Later user rule\n';
  write(path, original);
  write(claudeRules, '# My Claude rules\n');
  write(codexRules, '# My Codex rules\n');
  const originalGroup = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo original hook' }] };
  const config = { permissions: { deny: ['Read(secret)'] }, hooks: { Stop: [originalGroup] } };
  const originalConfig = JSON.stringify(config) + '\n';
  write(claudeConfig, originalConfig);
  install();
  vstack('setup');
  assert.equal(read(`.local/state/vstack/backups/${path}`), original);
  assert.equal(read(`.local/state/vstack/backups/${claudeConfig}`), originalConfig);
  assert.ok(read(codexRules).includes(readFileSync(join(checkout, rules), 'utf8').trim()));
  appendFileSync(join(home, path), 'export OTHER_SETTING=true\n');
  appendFileSync(join(home, claudeRules), laterRule);
  appendFileSync(join(home, codexRules), laterRule);
  const withHooks = readConfig(claudeConfig);
  assert.equal(withHooks.hooks.Stop.length, 2);
  withHooks.hooks.Stop[1].hooks.push(userHook);
  writeConfig(claudeConfig, withHooks);

  vstack('uninstall');
  for (const link of [commandLink, ...skillLinks]) assert.equal(lstatSync(join(home, link), { throwIfNoEntry: false }), undefined);
  assert.equal(existsSync(checkout), false);
  const lines = (file: string) => read(file).split('\n').filter(Boolean);
  assert.deepEqual(lines(path), ['export MY_SETTING=true', 'export OTHER_SETTING=true']);
  assert.deepEqual(lines(claudeRules), ['# My Claude rules', laterRule.trim()]);
  assert.deepEqual(lines(codexRules), ['# My Codex rules', laterRule.trim()]);
  assert.deepEqual(readConfig(claudeConfig), { ...config, hooks: { Stop: [originalGroup, { hooks: [userHook] }] } });
  assert.deepEqual(readConfig(codexConfig), {});
});

test('setup moves hooks from the old tofu path to the Lumi hook, and uninstall removes them', (t) => {
  const { home, checkout, run, readConfig, writeConfig, install, vstack } = fixture(t);
  install();
  // Hooks from before the rename run tofu/hooks/status.ts, which is gone. A hook of another checkout stays.
  const other = join(home, 'other/vstack');
  mkdirSync(other, { recursive: true });
  const oldHook = (root: string, tool: string) => ({
    type: 'command', command: `'/opt/homebrew/opt/node@24/bin/node' '${join(root, 'tofu/hooks/status.ts')}' ${tool}`, timeout: 5,
  });
  const files = [[claudeConfig, 'claude', claudeEvents], [codexConfig, 'codex', codexEvents]] as const;
  const writeOld = () => {
    for (const [path, tool, events] of files) {
      writeConfig(path, { hooks: Object.fromEntries(events.map(event => [event, [
        { hooks: [oldHook(checkout, tool)] }, { matcher: 'Bash', hooks: [userHook, oldHook(other, tool)] },
      ]])) });
    }
  };

  writeOld();
  vstack('setup');
  for (const [path, tool, events] of files) {
    const { hooks } = readConfig(path);
    assert.deepEqual(Object.keys(hooks), events);
    for (const event of events) {
      const [moved, kept, ...added] = hooks[event];
      assert.deepEqual(added, []);
      assert.deepEqual(kept, { matcher: 'Bash', hooks: [userHook, oldHook(other, tool)] });
      assert.equal(moved.hooks.length, 1);
      assert.equal(moved.hooks[0].timeout, 5);
      assert.doesNotMatch(moved.hooks[0].command, /tofu/);
    }
    run('/bin/sh', ['-c', hooks.Stop[0].hooks[0].command], JSON.stringify({
      cwd: home, hook_event_name: 'Stop', session_id: `moved-${tool}`, last_assistant_message: 'The moved hook ran.',
    }));
    assert.equal(JSON.parse(vstack('status', `${tool}-moved-${tool}`, '--json')).last_line, 'The moved hook ran.');
  }

  writeOld();
  vstack('uninstall');
  for (const [path, tool, events] of files) {
    assert.deepEqual(readConfig(path), { hooks: Object.fromEntries(events.map(event => [event, [
      { matcher: 'Bash', hooks: [userHook, oldHook(other, tool)] },
    ]])) });
  }
});

test('install replaces the tofu links of this checkout and keeps the links of another checkout', (t) => {
  const { home, checkout, link, install, vstack } = fixture(t);
  install();
  // An install from before the rename linked the command to tofu/cli/command.sh and the Codex skill
  // tofu to skills/tofu. After the update, both targets are gone.
  const relink = (path: string, target: string) => {
    rmSync(join(home, path), { force: true });
    link(path, target);
  };
  const other = join(home, 'other/vstack/skills/tofu');
  mkdirSync(other, { recursive: true });
  rmSync(join(home, '.agents/skills/lumi'));
  relink(commandLink, join(checkout, 'tofu/cli/command.sh'));
  relink('.agents/skills/tofu', other);
  install();
  assertSkills(home, checkout);
  assert.deepEqual(JSON.parse(vstack('list', '--json')), []);
  assert.equal(readlinkSync(join(home, '.agents/skills/tofu')), other);

  relink('.agents/skills/tofu', join(checkout, 'skills/tofu'));
  install();
  assert.equal(lstatSync(join(home, '.agents/skills/tofu'), { throwIfNoEntry: false }), undefined);

  relink('.agents/skills/tofu', join(checkout, 'skills/tofu'));
  vstack('uninstall');
  assert.equal(lstatSync(join(home, '.agents/skills/tofu'), { throwIfNoEntry: false }), undefined);
});
