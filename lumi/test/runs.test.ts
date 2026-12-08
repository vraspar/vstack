import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startedSessions, startRun, stopRun } from '../cli/runs.ts';
import { runCli } from '../cli/vstack.ts';

// `claude --bg` leaves a background process that keeps the output open until `claude stop`.
// Resuming a running session starts a copy, and the output names the original first.
const fakeClaude = (calls: string, agents: string) => `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const args = process.argv.slice(2);
const lumi = process.env.VSTACK_LUMI ? { lumi: process.env.VSTACK_LUMI } : {};
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ cwd: process.cwd(), args, ...lumi }) + '\\n');
const agents = existsSync(${JSON.stringify(agents)}) ? JSON.parse(readFileSync(${JSON.stringify(agents)}, 'utf8')) : [];
const save = () => writeFileSync(${JSON.stringify(agents)}, JSON.stringify(agents));
if (args[0] === 'agents' && process.env.FAKE_AGENTS_FAIL) {
  console.error('agents failed');
  process.exit(1);
} else if (args[0] === 'agents') {
  // Without --all, \`claude agents --json\` lists only the sessions that run.
  console.log(JSON.stringify(args.includes('--all') ? agents : agents.filter(agent => agent.state !== 'stopped')));
} else if (args[0] === 'stop') {
  const agent = agents.find(agent => agent.id === args[1]);
  if (!agent) { console.error('No background session ' + args[1]); process.exit(1); }
  if (agent.pid) process.kill(agent.pid);
  agent.state = 'stopped';
  save();
} else if (process.env.FAKE_UNTRUSTED) {
  if (process.env.FAKE_HOOK_FILE) writeFileSync('hook-output.txt', 'made by a checkout hook');
  console.error('Workspace not trusted. Run \`claude\` in ' + process.cwd() + ' once and accept the trust prompt');
  process.exit(1);
} else {
  const resume = args.indexOf('--resume');
  const running = resume >= 0 && agents.some(agent => agent.sessionId === args[resume + 1] && agent.state === 'working');
  if (running) console.log(args[resume + 1].slice(0, 8) + ' is running, so this starts a copy.');
  const sessionId = resume >= 0 && !running ? args[resume + 1] : randomUUID();
  const name = args.includes('--name') ? args[args.indexOf('--name') + 1] : 'Saved session';
  const daemon = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
  daemon.unref();
  agents.push({ id: sessionId.slice(0, 8), cwd: process.cwd(), kind: 'background', sessionId, name, state: 'working', pid: daemon.pid });
  save();
  const shown = process.env.FAKE_COLOR ? '\\x1b[1m' + sessionId.slice(0, 8) + '\\x1b[22m' : sessionId.slice(0, 8);
  console.log('backgrounded · ' + shown + ' · ' + name);
}
`;

// A Codex app-server that answers the steps of one turn. A task with "wait" runs until turn/interrupt.
const fakeCodex = (calls: string) => `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
if (process.argv[2] !== 'app-server') process.exit(2);
const send = message => process.stdout.write(JSON.stringify(message) + '\\n');
let turn;
const finish = status => {
  send({ method: 'item/completed', params: { threadId: turn.threadId, turnId: turn.id, item: { type: 'agentMessage', id: 'm1', text: 'Reply: ' + turn.text } } });
  send({ method: 'turn/completed', params: { threadId: turn.threadId, turn: { id: turn.id, status } } });
};
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  const lumi = process.env.VSTACK_LUMI ? { lumi: process.env.VSTACK_LUMI } : {};
  appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ pid: process.pid, cwd: process.cwd(), message, ...lumi }) + '\\n');
  const { id, method, params } = message;
  if (method === 'initialize') send({ id, result: { userAgent: 'fake' } });
  else if (method === 'thread/start') send({ id, result: { thread: { id: 'thread-new', name: null } } });
  else if (method === 'thread/resume' && params.threadId === 'thread-busy') {
    send({ id, error: { code: -32600, message: 'thread thread-busy is in use by another process' } });
  } else if (method === 'thread/resume') send({ id, result: { thread: { id: params.threadId, name: 'Saved thread' } } });
  else if (method === 'thread/name/set') send({ id, result: {} });
  else if (method === 'turn/start') {
    turn = { threadId: params.threadId, id: 'turn-1', text: params.input[0].text };
    send({ id, result: { turn: { id: turn.id, status: 'inProgress' } } });
    send({ id: 'question', method: 'item/tool/requestUserInput', params: { threadId: turn.threadId } });
  } else if (id === 'question' && !method) {
    if (!turn.text.includes('wait')) finish('completed');
  } else if (method === 'turn/interrupt') {
    send({ id, result: {} });
    finish('interrupted');
  }
});
process.stdin.on('end', () => process.exit(0));
`;

function fixture(t: TestContext) {
  const root = mkdtempSync(fileURLToPath(new URL('.runs-test-', import.meta.url)));
  const home = join(root, 'vstack');
  const repo = join(root, 'repo');
  const bin = join(root, 'bin');
  const claudeCalls = join(root, 'claude.jsonl');
  const codexCalls = join(root, 'codex.jsonl');
  const agents = join(root, 'agents.json');
  const oldHome = process.env.VSTACK_HOME;
  const oldUserHome = process.env.HOME;
  const oldPath = process.env.PATH;
  const oldCodex = process.env.VSTACK_CODEX;
  process.env.VSTACK_HOME = home;
  process.env.HOME = join(root, 'home');
  process.env.PATH = `${bin}:${oldPath}`;
  mkdirSync(process.env.HOME);
  delete process.env.VSTACK_CODEX;
  mkdirSync(repo);
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), fakeClaude(claudeCalls, agents), { mode: 0o700 });
  writeFileSync(join(bin, 'codex'), fakeCodex(codexCalls), { mode: 0o700 });

  const lines = (path: string) => existsSync(path) ?
    readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  t.after(() => {
    const agentPids = existsSync(agents) ? JSON.parse(readFileSync(agents, 'utf8')).map(({ pid }: { pid: number }) => pid) : [];
    // Ending a fake app-server also ends the run process that waits on it.
    for (const pid of new Set([...agentPids, ...lines(codexCalls).map(({ pid }) => pid)])) {
      if (!Number.isInteger(pid) || pid < 2) continue;
      try { process.kill(pid); } catch { /* The process has ended. */ }
    }
    if (oldHome === undefined) delete process.env.VSTACK_HOME;
    else process.env.VSTACK_HOME = oldHome;
    process.env.HOME = oldUserHome;
    if (oldCodex !== undefined) process.env.VSTACK_CODEX = oldCodex;
    process.env.PATH = oldPath;
    rmSync(root, { recursive: true, force: true });
  });

  const record = (id: string) => JSON.parse(readFileSync(join(home, 'runs', `${id}.json`), 'utf8'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const finished = async (id: string) => {
    for (let i = 0; i < 80 && !record(id).finished; i++) await delay(50);
    return record(id).finished === true;
  };
  const clone = () => {
    git('clone', '--quiet', '--shared', fileURLToPath(new URL('../../', import.meta.url)), '.');
    const base = git('rev-parse', 'HEAD^');
    git('update-ref', 'refs/remotes/origin/release', base);
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/release');
    return base;
  };
  const isLive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  return {
    home, repo, record, git, clone, finished, isLive,
    claudeCalls: () => lines(claudeCalls),
    codexCalls: () => lines(codexCalls),
    agents: () => JSON.parse(readFileSync(agents, 'utf8')),
    addAgent: (agent: object) => writeFileSync(agents, JSON.stringify([agent])),
  };
}

test('Claude start runs a named background session from the default branch, and stop uses claude stop', async (t) => {
  const { home, repo, record, git, clone, isLive, claudeCalls, agents } = fixture(t);
  const base = clone();
  const task = '--literal $(false)\nnext line';

  const launch = await runCli(['start', 'claude', repo, task]);
  assert.equal(launch.code, 0, launch.output);
  const id = launch.output;
  const run = record(id);
  const [agent] = agents();
  assert.equal(run.worktree, join(home, 'worktrees', id));
  assert.equal(git('rev-parse', `vstack/${id}`), base);
  assert.deepEqual(claudeCalls()[0], {
    cwd: run.worktree, args: ['--bg', '--name', 'literal $(false)', '--permission-mode', 'auto', '--', task],
  });
  assert.deepEqual([run.tool, run.background_id, run.session_id, run.name],
    ['claude', agent.id, agent.sessionId, 'literal $(false)']);
  assert.equal(isLive(agent.pid), true);

  const stop = await runCli(['stop', id]);
  assert.equal(stop.code, 0, stop.output);
  assert.deepEqual(claudeCalls().at(-1).args, ['stop', agent.id]);
  assert.equal(record(id).finished, true);
  for (let i = 0; i < 40 && isLive(agent.pid); i++) await delay(25);
  assert.equal(isLive(agent.pid), false);
  await assert.rejects(stopRun(id), /has ended/);

  const named = JSON.parse((await runCli(['start', 'claude', repo, 'Fix the login page', '--name', 'Login fix', '--json'])).output);
  assert.equal(named.name, 'Login fix');
  assert.equal(claudeCalls().at(-2).args[2], 'Login fix');
});

test('Claude start names the folder to trust and removes the new worktree when Claude Code does not trust it', async (t) => {
  const { home, repo, clone, git } = fixture(t);
  clone();
  process.env.FAKE_UNTRUSTED = '1';
  t.after(() => { delete process.env.FAKE_UNTRUSTED; });
  const result = await runCli(['start', 'claude', repo, 'Fix the build']);
  assert.equal(result.code, 1);
  assert.match(result.output, new RegExp(`Run \`claude\` in ${repo} once`));
  assert.deepEqual(readdirSync(join(home, 'worktrees')), []);
  assert.equal(git('branch', '--list', 'vstack/*'), '');
  assert.equal(git('worktree', 'list').split('\n').length, 1);
});

test('A failed Claude start keeps a worktree that something changed before Claude refused', async (t) => {
  const { home, repo, clone, git } = fixture(t);
  clone();
  process.env.FAKE_UNTRUSTED = '1';
  process.env.FAKE_HOOK_FILE = '1';
  t.after(() => { delete process.env.FAKE_UNTRUSTED; delete process.env.FAKE_HOOK_FILE; });
  assert.equal((await runCli(['start', 'claude', repo, 'Fix the build'])).code, 1);
  const [id] = readdirSync(join(home, 'worktrees'));
  assert.ok(existsSync(join(home, 'worktrees', id, 'hook-output.txt')));
  assert.notEqual(git('branch', '--list', `vstack/${id}`), '');
});

test('Claude start reads a colored background ID', async (t) => {
  const { repo, record, clone, agents } = fixture(t);
  clone();
  process.env.FAKE_COLOR = '1';
  t.after(() => { delete process.env.FAKE_COLOR; });
  const launch = await runCli(['start', 'claude', repo, 'Fix the build']);
  assert.equal(launch.code, 0, launch.output);
  assert.equal(record(launch.output).background_id, agents()[0].id);
  await runCli(['stop', launch.output]);
});

test('Codex start names a new app-server thread, logs the reply, and ends the app-server after the turn', async (t) => {
  const { home, repo, record, clone, finished, isLive, codexCalls } = fixture(t);
  clone();
  const run = await startRun('codex', repo, 'Write the docs', 'Docs');
  assert.ok(await finished(run.id));
  const worktree = join(home, 'worktrees', run.id);
  assert.deepEqual(record(run.id), {
    id: run.id, tool: 'codex', session_id: 'thread-new', name: 'Docs', worktree, log: join(home, 'runs', `${run.id}.log`), finished: true,
  });
  const calls = codexCalls();
  assert.deepEqual(calls.map(({ message }) => message.method ?? message.id), [
    'initialize', 'initialized', 'thread/start', 'thread/name/set', 'turn/start', 'question',
  ]);
  const [, , start, name, turn, answer] = calls.map(({ message }) => message);
  assert.deepEqual(start.params, { cwd: worktree, sandbox: 'workspace-write', approvalPolicy: 'never' });
  assert.deepEqual(name.params, { threadId: 'thread-new', name: 'Docs' });
  assert.deepEqual(turn.params, { threadId: 'thread-new', input: [{ type: 'text', text: 'Write the docs', text_elements: [] }] });
  assert.ok(answer.error);
  assert.equal(calls[0].cwd, worktree);
  assert.equal(readFileSync(run.log, 'utf8'), 'Reply: Write the docs\n');
  assert.equal(isLive(calls[0].pid), false);
});

test('the sessions that Lumi starts do not inherit VSTACK_LUMI', async (t) => {
  const { repo, clone, finished, claudeCalls, codexCalls } = fixture(t);
  clone();
  process.env.VSTACK_LUMI = '1';
  t.after(() => { delete process.env.VSTACK_LUMI; });
  await startRun('claude', repo, 'Fix the build');
  const codex = await startRun('codex', repo, 'Write the docs');
  assert.ok(await finished(codex.id));
  const launches = [...claudeCalls().filter(({ args }) => args[0] !== 'agents'), ...codexCalls()];
  assert.ok(launches.length > 1);
  assert.deepEqual(launches.filter(call => 'lumi' in call), []);
});

test('stop interrupts a running Codex turn', async (t) => {
  const { repo, record, clone, isLive, codexCalls } = fixture(t);
  clone();
  const run = await startRun('codex', repo, 'wait for the stop');
  assert.equal(run.name, 'wait for the stop');
  await delay(300);
  assert.equal(record(run.id).finished, undefined);
  await stopRun(run.id);
  assert.equal(record(run.id).finished, true);
  const interrupt = codexCalls().find(({ message }) => message.method === 'turn/interrupt');
  assert.deepEqual(interrupt?.message.params, { threadId: 'thread-new', turnId: 'turn-1' });
  for (let i = 0; i < 40 && isLive(interrupt.pid); i++) await delay(25);
  assert.equal(isLive(interrupt.pid), false);
});

test('send resumes the saved session of each tool in its folder', async (t) => {
  const { home, repo, record, finished, claudeCalls, codexCalls } = fixture(t);
  const status = join(home, 'status');
  mkdirSync(status, { recursive: true });
  const sessions = { claude: '1234abcd-0000-4000-8000-000000000000', codex: 'thread-saved' };
  for (const [tool, session_id] of Object.entries(sessions)) {
    writeFileSync(join(status, `${tool}-${session_id}.json`), JSON.stringify({
      tool, session_id, cwd: repo, repo: null, branch: null, state: 'idle',
      transcript_path: null, updated_at: new Date().toISOString(), last_line: '',
    }));
  }

  const claude = JSON.parse((await runCli(['send', `claude-${sessions.claude}`, '--all', '--json'])).output);
  assert.equal(claude.error, undefined, claude.error);
  // The session does not run, so vstack checks that, then resumes it.
  assert.deepEqual(claudeCalls().map(({ args }) => args[0]), ['agents', '--bg', 'agents']);
  assert.deepEqual(claudeCalls()[1], { cwd: repo, args: ['--bg', '--resume', sessions.claude, '--', '--all'] });
  assert.deepEqual(claude, { run_id: claude.run_id, session_id: sessions.claude, name: 'Saved session' });
  assert.equal(record(claude.run_id).background_id, '1234abcd');

  const codex = JSON.parse((await runCli(['send', 'codex-thread-saved', 'Continue? $(false)', '--json'])).output);
  assert.ok(await finished(codex.run_id));
  const calls = codexCalls().map(({ message }) => message);
  assert.equal(calls.some(message => message.method === 'thread/name/set'), false);
  assert.deepEqual(calls.find(message => message.method === 'thread/resume').params,
    { threadId: 'thread-saved', sandbox: 'workspace-write', approvalPolicy: 'never' });
  assert.equal(calls.find(message => message.method === 'turn/start').params.input[0].text, 'Continue? $(false)');
  assert.deepEqual(codex, { run_id: codex.run_id, session_id: 'thread-saved', name: 'Saved thread' });
  // The watcher tells Lumi when one of these sessions ends a turn.
  assert.deepEqual([...startedSessions()].sort(), [`claude-${sessions.claude}`, 'codex-thread-saved']);
});

test('a Claude follow-up to a running session starts no copy and names the session for SendMessage', async (t) => {
  const { home, repo, claudeCalls, agents, addAgent } = fixture(t);
  const original = 'abcdef12-0000-4000-8000-000000000000';
  mkdirSync(join(home, 'status'), { recursive: true });
  writeFileSync(join(home, 'status', `claude-${original}.json`), JSON.stringify({
    tool: 'claude', session_id: original, cwd: repo, repo: null, branch: null, state: 'idle',
    transcript_path: null, updated_at: new Date().toISOString(), last_line: '',
  }));
  addAgent({ id: 'abcdef12', cwd: repo, kind: 'background', sessionId: original, name: 'Original', state: 'working' });

  const sent = await runCli(['send', `claude-${original}`, 'Keep the fix in the CLI', '--json']);
  assert.equal(sent.code, 1);
  assert.match(JSON.parse(sent.output).error, /"Original" is running.*SendMessage to "Original"/);
  assert.deepEqual(claudeCalls().map(({ args }) => args[0]), ['agents']);
  assert.equal(agents().length, 1);
  assert.equal(existsSync(join(home, 'runs')), false);

  // When vstack cannot read the list, it cannot tell, so it starts nothing.
  process.env.FAKE_AGENTS_FAIL = '1';
  t.after(() => { delete process.env.FAKE_AGENTS_FAIL; });
  agents().splice(0);
  const unknown = await runCli(['send', `claude-${original}`, 'Keep the fix in the CLI', '--json']);
  assert.match(JSON.parse(unknown.output).error, /cannot tell whether the session is running/);
  assert.equal(claudeCalls().some(({ args }) => args[0] === '--bg'), false);
  assert.equal(existsSync(join(home, 'runs')), false);
});

test('a Codex follow-up on a thread in use elsewhere returns the reason from Codex', async (t) => {
  const { home, repo } = fixture(t);
  mkdirSync(join(home, 'status'), { recursive: true });
  writeFileSync(join(home, 'status', 'codex-thread-busy.json'), JSON.stringify({
    tool: 'codex', session_id: 'thread-busy', cwd: repo, repo: null, branch: null, state: 'idle',
    transcript_path: null, updated_at: new Date().toISOString(), last_line: '',
  }));
  const result = await runCli(['send', 'codex-thread-busy', 'Continue']);
  assert.equal(result.code, 1);
  assert.match(result.output, /^Cannot start codex\. Codex: thread thread-busy is in use by another process\. See /);
});
