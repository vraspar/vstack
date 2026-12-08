import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync,
  realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vstackHome } from '../hooks/status.ts';

const repo = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const home = homedir();
const bin = join(home, '.local/bin');
const backups = join(home, '.local/state/vstack/backups');
const claudeRules = join(home, '.claude/CLAUDE.md');
const codexRules = join(home, '.codex/AGENTS.md');
const rules = join(repo, 'instructions/working-style.md');
const hookScript = join(repo, 'lumi/hooks/status.ts');
const links = [
  [join(home, '.claude/skills/vstack'), repo],
  ...['review', 'learn', 'lumi'].map(skill => [join(home, '.agents/skills', skill), join(repo, 'skills', skill)]),
  [join(bin, 'vstack'), join(repo, 'lumi/cli/command.sh')],
];
const hookFiles = [
  { tool: 'claude', path: join(home, '.claude/settings.json'), events: ['UserPromptSubmit', 'Stop', 'Notification'] },
  { tool: 'codex', path: join(home, '.codex/hooks.json'), events: ['UserPromptSubmit', 'Stop', 'PermissionRequest', 'Interrupt'] },
];
const lumiLabel = 'com.github.vraspar.vstack.lumi';
const lumiAgent = join(home, 'Library/LaunchAgents', `${lumiLabel}.plist`);
const lumiSettings = ['PATH', 'VSTACK_HOME', 'VSTACK_CODEX', 'LUMI_CHANNELS', 'LUMI_IMESSAGE_TO'];
const lumiSessions = ['lumi', 'lumi-watcher'];
const imessageChannel = 'plugin:imessage@claude-plugins-official';
const lumiConfig = () => join(resolve(vstackHome()), 'lumi.json');
const shell = basename(process.env.SHELL ?? 'sh');
const configDir = (path: string | undefined, fallback: string) => path && isAbsolute(path) ? path : fallback;
const bashLogin = ['.bash_profile', '.bash_login', '.profile'].map(path => join(home, path));
const bashRc = join(home, '.bashrc');
const zshRc = join(configDir(process.env.ZDOTDIR, home), '.zshrc');
const fishRc = join(configDir(process.env.XDG_CONFIG_HOME, join(home, '.config')), 'fish/conf.d/vstack.fish');
const profiles = [bashRc, ...bashLogin, zshRc, fishRc];
const present = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const quote = (path: string) => "'" + path.replaceAll("'", "'\\''") + "'";
const real = (path: string) => existsSync(path) ? realpathSync(path) : undefined;

function linkTarget(path: string): string | undefined {
  if (present(path)?.isSymbolicLink()) return real(path) ?? resolve(dirname(path), readlinkSync(path));
}

function link(path: string, target: string): void {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path);
}

function read(path: string): string | undefined {
  return present(path) ? readFileSync(path, 'utf8') : undefined;
}

function edit(path: string, before: string | undefined, after: string): void {
  if (before === after) return;
  if (before !== undefined) {
    const fromHome = relative(home, path);
    const backup = fromHome.startsWith('../') ? join(backups, '_outside_home', path) : join(backups, fromHome);
    if (!existsSync(backup)) {
      mkdirSync(dirname(backup), { recursive: true, mode: 0o700 });
      copyFileSync(path, backup);
    }
  }
  const target = real(path) ?? path;
  const temp = join(dirname(target), `.vstack-${randomUUID()}.tmp`);
  mkdirSync(dirname(target), { recursive: true });
  try {
    writeFileSync(temp, after, { mode: statSync(target, { throwIfNoEntry: false })?.mode ?? 0o600 });
    renameSync(temp, target);
  } finally {
    rmSync(temp, { force: true });
  }
}

function editBlock(path: string, label: string, body?: string, refresh = false): void {
  const source = read(path);
  const markdown = label === 'working style';
  const mark = (line: string) => markdown ? `<!-- ${line} -->` : line;
  const start = mark(`# >>> vstack ${label} >>>`);
  const end = mark(`# <<< vstack ${label} <<<`);
  const pattern = new RegExp(`^${start}\\r?\\n[\\s\\S]*?^${end}(?:\\r?\\n|$)`, 'gm');
  const block = body === undefined ? '' : `${start}\n${body.trimEnd()}\n${end}\n`;
  if (source && pattern.test(source)) edit(path, source, source.replace(pattern, () => block));
  else if (body !== undefined && !refresh) {
    const separator = source && !source.endsWith('\n') ? '\n' : '';
    edit(path, source, (source ?? '') + separator + block);
  }
}

function installRules(refresh = false): void {
  const label = 'working style';
  const importsRules = read(claudeRules)?.split(/\r?\n/).some(line => {
    const entry = line.trim();
    return entry.startsWith('@') &&
      real(resolve(dirname(claudeRules), entry.slice(1).replace(/^~\//, home + '/'))) === rules;
  });
  if (!importsRules) editBlock(claudeRules, label, '@' + rules, refresh);

  if (linkTarget(codexRules) === rules) return;
  if (!present(codexRules)) {
    if (!refresh) link(codexRules, rules);
    return;
  }
  const body = readFileSync(rules, 'utf8');
  if (read(codexRules)?.trim() !== body.trim()) editBlock(codexRules, label, body, refresh);
}

// Before Tofu became Lumi, install linked the vstack command to tofu/cli/command.sh and the Codex
// skill tofu to skills/tofu. Install and uninstall remove such a link of this checkout.
const oldLinks = [[join(bin, 'vstack'), 'tofu/cli/command.sh'], [join(home, '.agents/skills/tofu'), 'skills/tofu']];

function removeOldLinks(): void {
  for (const [path, old] of oldLinks) {
    const target = linkTarget(path);
    if (target?.endsWith(`/${old}`) && real(target.slice(0, -old.length - 1)) === repo) unlinkSync(path);
  }
}

function install(): void {
  removeOldLinks();
  for (const [path, target] of links) {
    if (present(path) && linkTarget(path) !== target) {
      throw new Error(`vstack cannot add ${path} because that path is already in use.`);
    }
  }
  for (const [path, target] of links) if (!present(path)) link(path, target);
  installRules(true);

  if (!(process.env.PATH ?? '').split(':').includes(bin)) {
    const selected = shell === 'bash' ? [bashRc, bashLogin.find(present) ?? bashLogin[0]] :
      [shell === 'zsh' ? zshRc : shell === 'fish' ? fishRc : bashLogin[2]];
    const command = shell === 'fish' ? 'fish_add_path --path "$HOME/.local/bin"' :
      'case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH";; esac';
    for (const path of selected) editBlock(path, 'PATH', command);
    console.log(`Open a new terminal to use vstack, or run ${quote(join(bin, 'vstack'))} now.`);
  }
  console.log('vstack is installed.');
}

function nodePath(): string {
  const stable = process.execPath.replace(/\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/, '/opt/$1/bin/node');
  return real(stable) === process.execPath ? stable : process.execPath;
}

type Hook = { type?: string; command?: string; timeout?: number };
type Group = { hooks?: Hook[] };
type Settings = { hooks?: Record<string, Group[]> };
const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value);

// Before Tofu became Lumi, the hook ran tofu/hooks/status.ts. Setup points such a hook of this
// checkout at the new script, and uninstall removes it.
const oldHookScript = 'tofu/hooks/status.ts';

function statusScript(hook: Hook): 'current' | 'old' | undefined {
  if (hook?.type !== 'command' || typeof hook.command !== 'string') return;
  const [node, script] = hook.command.match(/'(?:[^']|'\\'')*'|"[^"]*"|\S+/g) ?? [];
  if (!node || !script) return;
  const unquote = (word: string) => word.startsWith("'") ? word.slice(1, -1).replaceAll("'\\''", "'") :
    word.startsWith('"') ? word.slice(1, -1) : word;
  const path = unquote(script);
  if (basename(unquote(node)) !== 'node') return;
  if (path === hookScript || real(path) === hookScript) return 'current';
  if (path.endsWith(`/${oldHookScript}`) && real(resolve(path, '../../..')) === repo) return 'old';
}

const runsStatus = (hook: Hook) => statusScript(hook) !== undefined;

function editHooks(path: string, change: (config: Settings) => void): void {
  const source = read(path);
  let config: Settings;
  try {
    config = JSON.parse(source ?? '{}');
    if (!object(config) || (config.hooks !== undefined && !object(config.hooks))) throw new Error();
  } catch {
    throw new Error(`Cannot edit ${path} because it is not a valid hook configuration.`);
  }
  const before = JSON.stringify(config, null, 2) + '\n';
  change(config);
  const after = JSON.stringify(config, null, 2) + '\n';
  if (before !== after) edit(path, source, after);
}

function installHooks(): void {
  const command = `${quote(nodePath())} ${quote(hookScript)}`;
  for (const { path, tool, events } of hookFiles) {
    editHooks(path, config => {
      const hooks = config.hooks ??= {};
      for (const event of events) {
        if (hooks[event] === undefined) hooks[event] = [];
        const groups = hooks[event];
        if (!Array.isArray(groups)) throw new Error(`Cannot merge ${event} hooks into ${path}.`);
        for (const hook of groups.flatMap(group => Array.isArray(group?.hooks) ? group.hooks : [])) {
          if (statusScript(hook) === 'old') hook.command = `${command} ${tool}`;
        }
        if (groups.some(group => Array.isArray(group?.hooks) && group.hooks.some(runsStatus))) continue;
        groups.push({ hooks: [{ type: 'command', command: `${command} ${tool}`, timeout: event === 'Interrupt' ? 3 : 5 }] });
      }
    });
  }
}

function removeHooks(config: Settings): void {
  if (!config.hooks || Object.keys(config.hooks).length === 0) return;
  for (const [event, groups] of Object.entries(config.hooks)) {
    if (!Array.isArray(groups) || groups.length === 0) continue;
    const remaining = groups.filter(group => {
      if (!Array.isArray(group?.hooks)) return true;
      const hooks = group.hooks.filter(hook => !runsStatus(hook));
      if (hooks.length === group.hooks.length) return true;
      group.hooks = hooks;
      return hooks.length > 0;
    });
    if (remaining.length) config.hooks[event] = remaining;
    else delete config.hooks[event];
  }
  if (Object.keys(config.hooks).length === 0) delete config.hooks;
}

function canRemoveCheckout(): boolean {
  const git = (args: string[]) => execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  try {
    return !git(['status', '--porcelain']) && !git(['rev-list', 'HEAD', '--not', '--remotes=origin']);
  } catch {
    return false;
  }
}

function tmux(...args: string[]) {
  const result = spawnSync('tmux', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    throw new Error('Lumi needs tmux. Install it with: brew install tmux');
  }
  if (result.error) throw result.error;
  return result;
}

// Lumi runs in a tmux session named lumi, so it needs no open terminal and no prompt at launch.
// The watcher has its own session, so session lumi ends when Claude Code ends.
// VSTACK_LUMI tells the status hook that a session is Lumi, so Lumi never shows in its own inbox.
function startLumi(): void {
  // The settings in the environment win. Without them, Lumi uses the address that `vstack setup` saved,
  // with the iMessage channel.
  const saved = savedAddress();
  const channels = process.env.LUMI_CHANNELS?.trim() ? process.env.LUMI_CHANNELS.split(/\s+/).filter(Boolean) :
    saved ? [imessageChannel] : [];
  // Lumi texts only through the iMessage channel, so the address counts only when that channel is on.
  // An address set in the shell still lets the watcher text sign-in warnings.
  const imessage = channels.some(channel => channel.startsWith('plugin:imessage@'));
  const textTo = process.env.LUMI_IMESSAGE_TO?.trim() || (imessage ? saved : undefined);
  const address = imessage ? textTo : undefined;
  // An unset Lumi setting is passed as empty, so a running tmux server cannot hand Lumi an old value.
  const values: Record<string, string | undefined> = {
    ...Object.fromEntries(lumiSettings.map(name => [name, process.env[name]])),
    LUMI_CHANNELS: channels.join(' '), LUMI_IMESSAGE_TO: textTo ?? '',
  };
  const env = [...lumiSettings.flatMap(name => values[name] || name.startsWith('LUMI_') ?
    ['-e', `${name}=${values[name] ?? ''}`] : []), '-e', 'VSTACK_LUMI=1'];
  // The prompt is the skill without its front matter, so it does not start with a dash, plus one line
  // with the user's own iMessage address. Lumi texts briefs only to that address. tmux refuses a
  // command of about 16 KB or more, so keep the skill short.
  const skill = readFileSync(join(repo, 'skills/lumi/SKILL.md'), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '').trim();
  const prompt = `${skill}\n\n${address ? `The user's iMessage address: ${address}` : "The user's iMessage address is not set."}\n`;
  const allowed = [
    ...['inbox', 'list', 'status', 'start', 'send', 'stop'].map(command => `Bash(node lumi/cli/vstack.ts ${command} *)`),
    // Sessions on the user's other machines: list them and pass the user's words to them.
    'ListAgents', 'SendMessage',
    ...(address ? ['mcp__plugin_imessage_imessage__reply'] : []),
  ];
  const sessions = [
    // dontAsk denies each tool call that would otherwise ask for approval, so no permission dialog waits
    // for the user, and no watcher line can answer one.
    ['lumi', 'claude', '--model', 'sonnet', '--remote-control', 'lumi', '--permission-mode', 'dontAsk',
      '--append-system-prompt', prompt, '--allowedTools', ...allowed,
      ...(channels.length ? ['--channels', ...channels] : [])],
    // The watcher checks the inbox without a model and wakes Lumi when something new needs the user.
    ['lumi-watcher', nodePath(), join(repo, 'lumi/cli/watcher.ts')],
  ];
  let running = false;
  for (const [name, ...command] of sessions) {
    if (tmux('has-session', '-t', `=${name}`).status === 0) {
      running ||= name === 'lumi';
      continue;
    }
    const result = tmux('new-session', '-d', '-s', name, '-c', repo, ...env, ...command);
    if (result.status !== 0) throw new Error(`Cannot start Lumi. ${result.stderr.trim()}`);
  }
  console.log(`Lumi ${running ? 'is running' : 'started'}. To open it, run: tmux attach -t =lumi`);
  // Claude Code asks once whether the user trusts the folder, and Lumi waits until the user answers.
  if (!running) console.log(`The first time, Claude Code asks whether you trust ${repo}. Open Lumi, choose "Yes, I trust this folder", then press Ctrl-b d.`);
}

const xml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// The LaunchAgent starts Lumi at login and restarts it at 04:00, so each day starts a new conversation.
// It keeps the PATH and Lumi settings of the shell that turned it on.
function alwaysOn(): void {
  tmux('-V');
  const log = join(resolve(vstackHome()), 'lumi.log');
  const kill = 'tmux kill-session -t =lumi 2>/dev/null; tmux kill-session -t =lumi-watcher 2>/dev/null';
  const restart = ['/bin/sh', '-c', `${kill}; exec "$0" "$1" lumi`,
    nodePath(), join(repo, 'lumi/cli/vstack.ts')];
  const env = lumiSettings.filter(name => process.env[name])
    .map(name => `<key>${name}</key><string>${xml(process.env[name]!)}</string>`);
  const plist = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    `<key>Label</key><string>${lumiLabel}</string>`,
    `<key>ProgramArguments</key><array>${restart.map(arg => `<string>${xml(arg)}</string>`).join('')}</array>`,
    `<key>EnvironmentVariables</key><dict>${env.join('')}</dict>`,
    '<key>RunAtLoad</key><true/>',
    '<key>StartCalendarInterval</key><dict><key>Hour</key><integer>4</integer><key>Minute</key><integer>0</integer></dict>',
    '<key>AbandonProcessGroup</key><true/>',
    `<key>StandardOutPath</key><string>${xml(log)}</string>`,
    `<key>StandardErrorPath</key><string>${xml(log)}</string>`,
    '</dict></plist>',
    '',
  ].join('\n');
  mkdirSync(dirname(log), { recursive: true, mode: 0o700 });
  mkdirSync(dirname(lumiAgent), { recursive: true });
  writeFileSync(lumiAgent, plist, { mode: 0o644 });
  const domain = `gui/${process.getuid!()}`;
  spawnSync('launchctl', ['bootout', `${domain}/${lumiLabel}`], { stdio: 'ignore' });
  const result = spawnSync('launchctl', ['bootstrap', domain, lumiAgent], { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    throw new Error(`Cannot load ${lumiAgent}. ${result.stderr?.trim() || result.error?.message || ''}`.trim());
  }
  console.log('Lumi restarts now. It also starts at login and restarts at 04:00 every day.');
}

function uninstall(): void {
  if (present(lumiAgent)) {
    spawnSync('launchctl', ['bootout', `gui/${process.getuid!()}/${lumiLabel}`], { stdio: 'ignore' });
    rmSync(lumiAgent, { force: true });
  }
  for (const name of lumiSessions) spawnSync('tmux', ['kill-session', '-t', `=${name}`], { stdio: 'ignore' });
  for (const { path } of hookFiles) editHooks(path, removeHooks);
  for (const path of [claudeRules, codexRules]) {
    if (linkTarget(path) !== rules) editBlock(path, 'working style');
  }
  for (const path of profiles) editBlock(path, 'PATH');
  removeOldLinks();
  for (const path of [...links.map(([path]) => path), codexRules]) {
    const target = linkTarget(path);
    if (target === repo || target?.startsWith(repo + '/')) unlinkSync(path);
  }
  if (repo === join(real(home) ?? home, '.local/share/vstack')) {
    if (canRemoveCheckout()) rmSync(repo, { recursive: true });
    else console.log(`Kept the checkout at ${repo} because it has local changes or Git could not confirm it was safe to remove.`);
  }
  if (existsSync(backups)) console.log(`Backups are in ${backups}.`);
  console.log('vstack is uninstalled.');
}

// `vstack setup` saves the user's own iMessage address here, so Lumi needs no shell setting.
function savedAddress(): string | undefined {
  try {
    const value = JSON.parse(readFileSync(lumiConfig(), 'utf8')).imessage_to;
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  } catch {
    return undefined;
  }
}

function saveAddress(address: string): void {
  const path = lumiConfig();
  if (address.toLowerCase() === 'off') {
    rmSync(path, { force: true });
    console.log('Removed the saved iMessage address. Restart Lumi to apply it. An address in your shell still wins.');
    return;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify({ imessage_to: address }) + '\n', { mode: 0o600 });
  console.log(`Lumi will text its briefs to ${address}. If you have not yet, install the iMessage plugin with ` +
    `/plugin install ${imessageChannel.slice('plugin:'.length)} in Claude Code, and give your terminal Full Disk Access. ` +
    'Restart Lumi to apply the address.');
}

// Asks only in a terminal. A script or an agent gets no question.
function askAddress(): void {
  if (!process.stdin.isTTY) {
    console.log('To have Lumi text you its briefs, run vstack setup in a terminal.');
    return;
  }
  const current = savedAddress();
  const question = current ?
    `Lumi texts its briefs to ${current}. Type a new iMessage address, off to remove it, or press Enter to keep it: ` :
    'Lumi can text you its briefs by iMessage. Type your own iMessage address (phone or email), or press Enter to skip: ';
  const result = spawnSync('/bin/bash', ['-c', 'read -r -p "$0" line && printf %s "$line"', question],
    { encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] });
  const answer = result.stdout?.trim();
  if (answer) saveAddress(answer);
}

function setup(choices: string[], address?: string): void {
  if (choices.includes('rules')) installRules();
  if (choices.includes('hooks')) installHooks();
  if (address) saveAddress(address);
  console.log('vstack setup is complete.');
}

export function runInstallCommand(args: string[]): number | undefined {
  const [command, ...rest] = args;
  if (!['setup', 'update', 'uninstall', 'lumi'].includes(command)) return undefined;
  const always = command === 'lumi' && rest.length === 1 && rest[0] === '--always-on';
  if (rest.length && !always) {
    console.error(`Usage: vstack ${command}${command === 'lumi' ? ' [--always-on]' : ''}`);
    return 1;
  }
  try {
    if (command === 'lumi') {
      if (always) alwaysOn();
      else startLumi();
      return 0;
    }
    if (command === 'update') {
      const result = spawnSync('git', ['-C', repo, 'pull', '--ff-only'], { stdio: 'inherit' });
      if (result.error?.code === 'ENOENT') throw new Error('vstack requires Git.');
      if (result.status !== 0) throw new Error('vstack could not update the checkout.');
      installRules(true);
    }
    if (command === 'setup') {
      setup(['rules', 'hooks']);
      askAddress();
    }
    if (command === 'uninstall') uninstall();
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Cannot run vstack.');
    return 1;
  }
}

if (import.meta.main) {
  const [, , command, ...args] = process.argv;
  try {
    if (command === 'install') install();
    else if (command === 'setup') {
      const at = args.indexOf('--imessage');
      setup(at < 0 ? args : args.slice(0, at), at < 0 ? undefined : args[at + 1]?.trim());
    }
    else throw new Error('Run install.sh to install vstack.');
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Cannot install vstack.');
    process.exitCode = 1;
  }
}
