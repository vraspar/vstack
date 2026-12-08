import { execFile, fork, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { vstackHome, type SessionStatus } from '../hooks/status.ts';

type Tool = SessionStatus['tool'];
// Each run has a record in ~/.vstack/runs. A Claude run also keeps the ID that `claude --bg` prints.
export type Run = {
  id: string;
  tool: Tool;
  session_id: string | null;
  name: string | null;
  worktree: string;
  log: string;
  background_id?: string;
  finished?: true;
};
type Turn = { text: string; name?: string; threadId?: string };
type Agent = { id?: string; kind?: string; sessionId?: string; name?: string };
type Message = {
  id?: number | string;
  method?: string;
  params?: Record<string, any>;
  result?: unknown;
  error?: { code?: number; message?: string };
};

const exec = promisify(execFile);
const runPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
// `claude --bg` prints `backgrounded · <id> · <name>`. A resumed copy can also print the ID of the original.
const backgroundPattern = /\bbackgrounded\W+([0-9a-f]{8})\b/;

function withPrompt(args: string[], prompt: string): string[] {
  return prompt.startsWith('-') ? [...args, '--', prompt] : [...args, prompt];
}

// A short readable name from the first line of the task. It never starts with "-", so no tool reads it as an option.
function taskName(task: string): string {
  const line = task.split(/\r?\n/)
    .map(part => part.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').replace(/^[\s-]+/, '').trim()).find(Boolean);
  if (!line) return 'vstack task';
  if (line.length <= 40) return line;
  const space = line.lastIndexOf(' ', 40);
  return line.slice(0, space > 10 ? space : 40);
}

// The Codex app does not put `codex` on PATH. VSTACK_CODEX can point to another binary.
const codexApp = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
function codexBinary(): string {
  if (process.env.VSTACK_CODEX) return process.env.VSTACK_CODEX;
  const onPath = (process.env.PATH ?? '').split(delimiter).some(dir => dir && existsSync(join(dir, 'codex')));
  return onPath || !existsSync(codexApp) ? 'codex' : codexApp;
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

export function writeAtomic(path: string, content: string): void {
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

function recordPath(id: string): string {
  return join(resolve(vstackHome()), 'runs', `${id}.json`);
}

function openLog(id: string): { log: string; fd: number } {
  const log = join(resolve(vstackHome()), 'runs', `${id}.log`);
  mkdirSync(dirname(log), { recursive: true, mode: 0o700 });
  return { log, fd: openSync(log, 'wx', 0o600) };
}

// The sessions that vstack started or sent a message to, as `<tool>-<session ID>`. The watcher tells
// Lumi when one of them ends a turn.
export function startedSessions(): Set<string> {
  const directory = join(resolve(vstackHome()), 'runs');
  const ids = new Set<string>();
  let files: string[];
  try {
    files = readdirSync(directory).filter(file => file.endsWith('.json'));
  } catch {
    return ids;
  }
  for (const file of files) {
    try {
      const run: Partial<Run> = JSON.parse(read(join(directory, file)));
      if ((run.tool === 'claude' || run.tool === 'codex') && typeof run.session_id === 'string') {
        ids.add(`${run.tool}-${run.session_id}`);
      }
    } catch {
      // A record can be partly written or damaged.
    }
  }
  return ids;
}

export async function startRun(tool: Tool, repo: string, task: string, name = taskName(task)): Promise<Run> {
  const id = randomUUID();
  const worktree = join(resolve(vstackHome()), 'worktrees', id);
  const ref = await defaultRef(repo);
  mkdirSync(dirname(worktree), { recursive: true, mode: 0o700 });
  const branch = `vstack/${id}`;
  await git(repo, 'worktree', 'add', '-b', branch, worktree, ref);
  if (tool === 'codex') return launchCodex(id, worktree, { text: task, name });
  // Claude Code runs in auto mode, so the run can edit files in its worktree.
  const args = withPrompt(['--bg', '--name', name, '--permission-mode', 'auto'], task);
  // A Git hook can change the new worktree before Claude starts. Git keeps a changed worktree
  // without --force, and the branch goes only if it has no new commits.
  const start = await git(repo, 'rev-parse', ref);
  const removeWorktree = async () => {
    await git(repo, 'worktree', 'remove', worktree);
    if (await git(repo, 'rev-parse', branch) === start) await git(repo, 'branch', '-D', branch);
  };
  return launchClaude(id, worktree, args, resolve(repo), name, removeWorktree);
}

export async function sendMessage(session: SessionStatus, message: string): Promise<Run> {
  const id = randomUUID();
  if (session.tool === 'codex') return launchCodex(id, session.cwd, { text: message, threadId: session.session_id });
  // `claude --bg --resume` on a running session starts a copy that edits the same files. A running
  // session takes a message from another session, which Lumi sends with SendMessage.
  // Without the list, vstack cannot tell, so it starts nothing.
  const agents = await listClaudeAgents().catch(() => {
    throw new Error('Cannot read `claude agents --json`, so vstack cannot tell whether the session is running. Try again.');
  });
  const live = agents.find(agent => agent.sessionId === session.session_id);
  if (live) {
    const name = live.name ? ` "${live.name}"` : '';
    throw new Error(`The session${name} is running, so vstack does not start a copy. Send the message with SendMessage to${name || ' it'}.`);
  }
  return launchClaude(id, session.cwd, withPrompt(['--bg', '--resume', session.session_id], message), session.cwd, null);
}

async function listClaudeAgents(): Promise<Agent[]> {
  const agents = JSON.parse((await exec('claude', ['agents', '--json'])).stdout);
  if (!Array.isArray(agents)) throw new Error('claude agents returned no list.');
  return agents;
}

async function claudeAgents(): Promise<Agent[]> {
  return listClaudeAgents().catch(() => []);
}

// Lumi runs with VSTACK_LUMI set, so its own status hook writes nothing. A session that Lumi starts
// must not inherit it, or that session would never show in the inbox.
function sessionEnv(): NodeJS.ProcessEnv {
  const { VSTACK_LUMI, ...env } = process.env;
  return env;
}

// `claude --bg` returns when the session runs in the background. Its output goes to the run log,
// so a background process that keeps the output open does not hold up the caller.
async function launchClaude(
  id: string, cwd: string, args: string[], trusted: string, name: string | null, refused?: () => Promise<void>,
): Promise<Run> {
  const { log, fd } = openLog(id);
  let code: number | null;
  try {
    [code] = await once(spawn('claude', args, { cwd, env: sessionEnv(), stdio: ['ignore', fd, fd] }), 'exit');
  } finally {
    closeSync(fd);
  }
  const output = read(log);
  if (code !== 0) {
    // Claude did not start, so the new worktree and branch are unused.
    await refused?.().catch(() => {});
    if (output.includes('Workspace not trusted')) {
      throw new Error(`Claude Code does not trust ${trusted}. Run \`claude\` in ${trusted} once, accept the trust prompt, then try again.`);
    }
    throw new Error(`Cannot start claude. See ${log}`);
  }
  // FORCE_COLOR can put color codes around the ID.
  const background_id = backgroundPattern.exec(output.replace(/\x1b\[[0-9;]*m/g, ''))?.[1];
  if (!background_id) throw new Error(`Cannot read the background session ID. See ${log}`);
  const agent = (await claudeAgents()).find(agent => agent.kind === 'background' && agent.id === background_id);
  const run: Run = {
    id, tool: 'claude', session_id: agent?.sessionId ?? null, name: agent?.name ?? name, worktree: cwd, log, background_id,
  };
  writeAtomic(recordPath(id), JSON.stringify(run));
  return run;
}

// A Codex run is one turn through `codex app-server` in a detached process that writes the run log.
async function launchCodex(id: string, cwd: string, turn: Turn): Promise<Run> {
  const { log, fd } = openLog(id);
  let worker;
  try {
    worker = fork(fileURLToPath(import.meta.url), [id, cwd, log, JSON.stringify(turn)], {
      cwd,
      detached: true,
      env: { ...sessionEnv(), VSTACK_HOME: resolve(vstackHome()) },
      execArgv: [],
      stdio: ['ignore', fd, fd, 'ipc'],
    });
  } finally {
    closeSync(fd);
  }

  try {
    const message = await Promise.race([
      once(worker, 'message').then(([message]) => message),
      // `close` comes after the message channel closes, so an error message sent before exit is not lost.
      once(worker, 'close').then(() => undefined),
    ]);
    if (message !== 'started') {
      const reason = typeof message?.error === 'string' ? ` ${message.error}.` : '';
      throw new Error(`Cannot start codex.${reason} See ${log}`);
    }
    return JSON.parse(read(recordPath(id)));
  } finally {
    if (worker.connected) worker.disconnect();
    worker.unref();
  }
}

export async function stopRun(id: string): Promise<void> {
  if (!runPattern.test(id)) throw new Error('Run not found.');
  const path = recordPath(id);
  const content = read(path);
  const run: Run | null = content ? JSON.parse(content) : null;
  if (run?.id !== id) throw new Error('Run not found.');
  if (run.finished) throw new Error('The run has ended.');

  if (run.background_id) {
    if (!/^[0-9a-f]{8}$/.test(run.background_id)) throw new Error('Run not found.');
    try {
      await exec('claude', ['stop', run.background_id]);
    } catch (error) {
      throw new Error((error as { stderr?: string }).stderr?.trim() || `Cannot stop Claude session ${run.background_id}.`);
    }
    writeAtomic(path, JSON.stringify({ ...run, finished: true }));
    return;
  }

  // A Codex run stops itself: the process that runs the turn watches for this request.
  const request = join(dirname(path), `${id}.stop`);
  writeAtomic(request, content);
  try {
    for (let i = 0; i < 80; i++) {
      const current: Run = JSON.parse(read(path));
      if (current.id === id && current.finished) return;
      await delay(100);
    }
    throw new Error('The run did not stop.');
  } finally {
    rmSync(request, { force: true });
  }
}

// JSON-RPC over stdio, one message per line, without the "jsonrpc" field.
function connect(server: ChildProcess) {
  let next = 1;
  const pending = new Map<number | string, { done: (result: any) => void; fail: (error: Error) => void }>();
  const handlers = new Map<string, (params: Record<string, any>) => void>();
  const send = (message: Message) => { server.stdin!.write(JSON.stringify(message) + '\n'); };
  server.stdin!.on('error', () => {});
  createInterface({ input: server.stdout! }).on('line', line => {
    let message: Message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.method && message.id !== undefined) {
      // A run uses approval policy "never", so it answers no request from Codex.
      send({ id: message.id, error: { code: -32601, message: 'vstack cannot answer this request.' } });
    } else if (message.method) {
      handlers.get(message.method)?.(message.params ?? {});
    } else if (message.id !== undefined) {
      const call = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) call?.fail(new Error(`Codex: ${message.error.message}`));
      else call?.done(message.result);
    }
  });
  server.once('exit', () => {
    for (const call of pending.values()) call.fail(new Error('codex app-server stopped.'));
    pending.clear();
  });
  return {
    request: (method: string, params: object) => new Promise<any>((done, fail) => {
      const id = next++;
      pending.set(id, { done, fail });
      send({ id, method, params: params as Message['params'] });
    }),
    notify: (method: string) => send({ method }),
    on: (method: string, handler: (params: Record<string, any>) => void) => { handlers.set(method, handler); },
  };
}

// Threads made through `codex app-server` show up in the Codex app. Each run exits the app-server
// after its turn, because separate processes do not coordinate writes to one thread.
async function runTurn(id: string, cwd: string, log: string, turn: Turn): Promise<void> {
  const path = join(dirname(log), `${id}.json`);
  const request = join(dirname(log), `${id}.stop`);
  const server = spawn(codexBinary(), ['app-server'], { cwd, stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = new Promise<void>(done => server.once('exit', () => done()));
  const isLive = () => server.pid !== undefined && server.exitCode === null && server.signalCode === null;
  const rpc = connect(server);
  let content: string | undefined;
  let poll: NodeJS.Timeout | undefined;
  let forceStop: NodeJS.Timeout | undefined;
  try {
    await once(server, 'spawn');
    await rpc.request('initialize', { clientInfo: { name: 'vstack', title: 'vstack', version: '0.1.0' } });
    rpc.notify('initialized');
    // Codex can edit files in the folder and asks for no approval, like `codex exec`.
    const policy = { sandbox: 'workspace-write', approvalPolicy: 'never' };
    const { thread } = turn.threadId
      ? await rpc.request('thread/resume', { threadId: turn.threadId, ...policy })
      : await rpc.request('thread/start', { cwd, ...policy });
    if (turn.name) await rpc.request('thread/name/set', { threadId: thread.id, name: turn.name });

    rpc.on('item/completed', ({ item }) => {
      if (item?.type === 'agentMessage' && typeof item.text === 'string') console.log(item.text);
    });
    rpc.on('error', ({ error }) => console.error(error?.message ?? 'Codex reported an error.'));
    const completed = new Promise<void>((done, fail) => {
      rpc.on('turn/completed', params => {
        if (params.threadId !== thread.id) return;
        if (params.turn?.status === 'failed') console.error(params.turn.error?.message ?? 'The turn failed.');
        done();
      });
      void exited.then(() => fail(new Error('codex app-server stopped before the turn ended.')));
    });
    completed.catch(() => {});
    const { turn: started } = await rpc.request('turn/start', {
      threadId: thread.id, input: [{ type: 'text', text: turn.text, text_elements: [] }],
    });

    const run: Run = { id, tool: 'codex', session_id: thread.id, name: turn.name ?? thread.name ?? null, worktree: cwd, log };
    content = JSON.stringify(run);
    writeAtomic(path, content);
    poll = setInterval(() => {
      if (forceStop || read(request) !== content || read(path) !== content) return;
      rpc.request('turn/interrupt', { threadId: thread.id, turnId: started.id }).catch(() => {});
      forceStop = setTimeout(() => server.kill(), 5_000);
    }, 250);
    process.send?.('started', () => {});
    await completed;
  } finally {
    clearInterval(poll);
    clearTimeout(forceStop);
    rmSync(request, { force: true });
    if (isLive()) {
      server.stdin!.end();
      const timer = setTimeout(() => server.kill('SIGKILL'), 5_000);
      await exited;
      clearTimeout(timer);
    }
    if (content) writeAtomic(path, JSON.stringify({ ...JSON.parse(content), finished: true }));
  }
}

if (import.meta.main && process.send) {
  const [id, cwd, log, turn] = process.argv.slice(2);
  try {
    await runTurn(id, cwd, log, JSON.parse(turn));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    // Before the turn starts, the caller still waits and can show the reason, for example a thread in use elsewhere.
    if (process.connected) process.send?.({ error: message });
    process.exitCode = 1;
  }
}
