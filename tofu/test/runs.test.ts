import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startRun, stopRun } from '../cli/runs.ts';
import { runCli } from '../cli/vstack.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(fileURLToPath(new URL('.runs-test-', import.meta.url)));
  const home = join(root, 'vstack');
  const repo = join(root, 'repo');
  const bin = join(root, 'bin');
  const oldHome = process.env.VSTACK_HOME;
  const oldPath = process.env.PATH;
  const started: string[] = [];
  process.env.VSTACK_HOME = home;
  process.env.PATH = `${bin}:${oldPath}`;
  mkdirSync(repo);
  mkdirSync(bin);
  const tool = `#!${process.execPath}
const args = process.argv.slice(2);
console.log(JSON.stringify({ cwd: process.cwd(), pid: process.pid, args }));
if (args[0] === '-p' && !args.includes('--resume')) setInterval(() => {}, 1000);
`;
  for (const name of ['claude', 'codex']) writeFileSync(join(bin, name), tool, { mode: 0o700 });

  t.after(async () => {
    try {
      for (const id of started) {
        if (!record(id).finished) await stopRun(id);
      }
    } finally {
      if (oldHome === undefined) delete process.env.VSTACK_HOME;
      else process.env.VSTACK_HOME = oldHome;
      process.env.PATH = oldPath;
      rmSync(root, { recursive: true, force: true });
    }
  });

  function record(id: string) {
    return JSON.parse(readFileSync(join(home, 'runs', `${id}.json`), 'utf8'));
  }
  function git(...args: string[]) {
    return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  }
  return { home, repo, started, record, git };
}

test('start uses the default branch and stop waits for its child to exit', async (t) => {
  const { home, repo, started, record, git } = fixture(t);
  git('clone', '--quiet', '--shared', fileURLToPath(new URL('../../', import.meta.url)), '.');
  const base = git('rev-parse', 'HEAD^');
  git('update-ref', 'refs/remotes/origin/release', base);
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/release');

  const task = '--literal $(false)\nnext line';
  const launch = await runCli(['start', 'claude', repo, task]);
  assert.equal(launch.code, 0, launch.output);
  const id = launch.output;
  started.push(id);
  const run = record(id);
  assert.equal(run.worktree, join(home, 'worktrees', id));
  assert.equal(run.log, join(home, 'runs', `${id}.log`));
  assert.equal(run.tool, 'claude');
  assert.equal(git('rev-parse', `vstack/${id}`), base);
  let log = '';
  for (let i = 0; i < 40; i++) {
    log = readFileSync(run.log, 'utf8');
    if (log.endsWith('\n')) break;
    await delay(25);
  }
  assert.deepEqual(JSON.parse(log), { cwd: run.worktree, pid: run.pid, args: ['-p', '--permission-mode', 'auto', '--', task] });

  writeFileSync(join(home, 'runs', `${id}.stop`), JSON.stringify({ ...run, pid: process.pid }));
  await delay(500);
  assert.equal(record(id).finished, undefined);
  const stop = await runCli(['stop', id]);
  assert.equal(stop.code, 0, stop.output);
  assert.equal(record(id).finished, true);
  await assert.rejects(stopRun(id), /has ended/);

  const quick = await startRun('codex', repo, task);
  started.push(quick);
  for (let i = 0; i < 40 && !record(quick).finished; i++) await delay(25);
  assert.equal(record(quick).finished, true);
  assert.deepEqual(JSON.parse(readFileSync(record(quick).log, 'utf8')).args, ['exec', '-c', 'sandbox_mode="workspace-write"', '--', task]);
});

test('send passes the saved session ID, message and folder to each tool', async (t) => {
  const { home, repo } = fixture(t);
  const status = join(home, 'status');
  mkdirSync(status, { recursive: true });
  for (const tool of ['claude', 'codex'] as const) {
    writeFileSync(join(status, `${tool}-saved.json`), JSON.stringify({
      tool, session_id: 'saved', cwd: repo, repo: null, branch: null, state: 'idle',
      transcript_path: null, updated_at: new Date().toISOString(), last_line: '',
    }));
    const message = tool === 'claude' ? 'Continue? $(false)' : '--all';
    const result = await runCli(['send', `${tool}-saved`, message]);
    assert.equal(result.code, 0, result.output);
    const log = join(home, 'runs', `${result.output}.log`);
    let line = '';
    for (let i = 0; i < 40 && !line.endsWith('\n'); i++) {
      line = readFileSync(log, 'utf8');
      await delay(25);
    }
    const { cwd, args } = JSON.parse(line);
    assert.equal(cwd, repo);
    assert.deepEqual(args, tool === 'claude' ? ['-p', '--permission-mode', 'auto', '--resume', 'saved', message] :
      ['exec', '-c', 'sandbox_mode="workspace-write"', 'resume', 'saved', '--', message]);
  }
});
