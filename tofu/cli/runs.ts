import { execFile, fork, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { vstackHome, type SessionStatus } from '../hooks/status.ts';

type Tool = SessionStatus['tool'];
type Run = {
  id: string;
  pid: number;
  tool: Tool;
  worktree: string;
  log: string;
  command: string[];
  finished?: true;
};

const exec = promisify(execFile);
const runPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function withPrompt(args: string[], prompt: string): string[] {
  return prompt.startsWith('-') ? [...args, '--', prompt] : [...args, prompt];
}

// The Codex app does not put `codex` on PATH. VSTACK_CODEX can point to another binary.
const codexApp = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
function binary(tool: Tool): string {
  if (tool === 'claude') return 'claude';
  if (process.env.VSTACK_CODEX) return process.env.VSTACK_CODEX;
  const onPath = (process.env.PATH ?? '').split(delimiter).some(dir => dir && existsSync(join(dir, 'codex')));
  return onPath || !existsSync(codexApp) ? 'codex' : codexApp;
}

// A run can edit files in its folder: Claude Code uses auto mode, Codex uses the workspace-write sandbox.
function runArgs(tool: Tool, prompt: string, resume?: string): string[] {
  const args = tool === 'claude'
    ? ['-p', '--permission-mode', 'auto', ...(resume ? ['--resume', resume] : [])]
    : ['exec', '-c', 'sandbox_mode="workspace-write"', ...(resume ? ['resume', resume] : [])];
  return withPrompt(args, prompt);
}

async function git(repo: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec('git', ['-C', repo, ...args]);
  return stdout.trim();
}

async function defaultRef(repo: string): Promise<string> {
  const read = (...args: string[]) => git(repo, ...args).catch(() => '');
  const cached = await read('symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD');
  if (cached && await read('rev-parse', '--verify', cached)) return cached;

  let refs: string[];
  if (await read('remote', 'get-url', 'origin')) {
    const head = await read('ls-remote', '--symref', 'origin', 'HEAD');
    const branch = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(head)?.[1];
    refs = branch ? [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`] : [];
  } else {
    const configured = await read('config', '--get', 'init.defaultBranch');
    refs = [configured, 'main', 'master'].filter(Boolean).map(name => `refs/heads/${name}`);
  }
  for (const ref of refs) {
    if (await read('rev-parse', '--verify', ref)) return ref;
  }
  throw new Error('Cannot find the default branch.');
}

function writeAtomic(path: string, content: string): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function read(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return '';
  }
}

export async function startRun(tool: Tool, repo: string, task: string): Promise<string> {
  const id = randomUUID();
  const worktree = join(resolve(vstackHome()), 'worktrees', id);
  const ref = await defaultRef(repo);
  mkdirSync(dirname(worktree), { recursive: true, mode: 0o700 });
  await git(repo, 'worktree', 'add', '-b', `vstack/${id}`, worktree, ref);
  return launch(id, tool, worktree, runArgs(tool, task));
}

// A message runs in the background like a start, so the caller does not wait for the whole turn.
export async function sendMessage(session: SessionStatus, message: string): Promise<string> {
  return launch(randomUUID(), session.tool, session.cwd, runArgs(session.tool, message, session.session_id));
}

async function launch(id: string, tool: Tool, cwd: string, args: string[]): Promise<string> {
  const home = resolve(vstackHome());
  const log = join(home, 'runs', `${id}.log`);
  mkdirSync(dirname(log), { recursive: true, mode: 0o700 });
  const fd = openSync(log, 'wx', 0o600);
  let worker;
  try {
    worker = fork(fileURLToPath(import.meta.url), [id, tool, cwd, log, JSON.stringify(args)], {
      cwd,
      detached: true,
      env: { ...process.env, VSTACK_HOME: home },
      execArgv: [],
      stdio: ['ignore', fd, fd, 'ipc'],
    });
  } finally {
    closeSync(fd);
  }

  try {
    const started = await Promise.race([
      once(worker, 'message').then(([message]) => message === 'started'),
      once(worker, 'exit').then(() => false),
    ]);
    if (!started) throw new Error(`Cannot start ${tool}. See ${log}`);
    return id;
  } finally {
    if (worker.connected) worker.disconnect();
    worker.unref();
  }
}

export async function stopRun(id: string): Promise<void> {
  if (!runPattern.test(id)) throw new Error('Run not found.');
  const path = join(vstackHome(), 'runs', `${id}.json`);
  const request = join(dirname(path), `${id}.stop`);
  const content = read(path);
  const run: Run | null = content ? JSON.parse(content) : null;
  if (run?.id !== id || !Number.isSafeInteger(run.pid) || run.pid < 2) throw new Error('Run not found.');
  if (run.finished) throw new Error('The run has ended.');

  writeAtomic(request, content);
  try {
    for (let i = 0; i < 80; i++) {
      const current: Run = JSON.parse(read(path));
      if (current.id === id && current.pid === run.pid && current.finished) return;
      await delay(100);
    }
    throw new Error('The run did not stop.');
  } finally {
    rmSync(request, { force: true });
  }
}

async function supervise(id: string, tool: Tool, worktree: string, log: string, args: string[]): Promise<void> {
  const path = join(dirname(log), `${id}.json`);
  const request = join(dirname(log), `${id}.stop`);
  const command = [binary(tool), ...args];
  const child = spawn(command[0], args, { cwd: worktree, stdio: 'inherit' });
  const closed = new Promise<void>(done => child.once('close', () => done()));
  const isLive = () => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
  let poll: NodeJS.Timeout | undefined;
  let forceStop: NodeJS.Timeout | undefined;
  try {
    await once(child, 'spawn');
    const run: Run = { id, pid: child.pid!, tool, worktree, log, command: command.slice(0, -1) };
    const content = JSON.stringify(run);
    writeAtomic(path, content);
    poll = setInterval(() => {
      if (forceStop || !isLive() || child.pid !== run.pid ||
        child.spawnargs.some((arg, i) => arg !== command[i]) ||
        read(request) !== content || read(path) !== content) return;

      // The supervisor can signal only its own child.
      child.kill();
      forceStop = setTimeout(() => {
        if (isLive()) child.kill('SIGKILL');
      }, 5_000);
    }, 250);
    process.send?.('started', () => {});
    await closed;
    writeAtomic(path, JSON.stringify({ ...run, finished: true }));
  } catch (error) {
    if (isLive()) child.kill('SIGKILL');
    throw error;
  } finally {
    clearTimeout(forceStop);
    clearInterval(poll);
    rmSync(request, { force: true });
  }
}

if (import.meta.main && process.send) {
  const [id, tool, worktree, log, args] = process.argv.slice(2);
  try {
    await supervise(id, tool as Tool, worktree, log, JSON.parse(args));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
