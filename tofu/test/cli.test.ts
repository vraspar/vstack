import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { runCli } from '../cli/vstack.ts';
import type { InspectedPullRequest, PullRequestInspection } from '../cli/github.ts';
import type { SessionStatus } from '../hooks/status.ts';

const now = Date.parse('2026-12-04T12:00:00.000Z');
const previousHome = process.env.VSTACK_HOME;
let home: string;

const sessionFixtures: Pick<SessionStatus, 'tool' | 'session_id' | 'state' | 'last_line' | 'updated_at'>[] = [
  { tool: 'claude', session_id: 'complete', state: 'idle', last_line: 'The patch is ready.', updated_at: '2026-12-04T10:20:00.000Z' },
  { tool: 'claude', session_id: 'permission', state: 'needs_input', last_line: '', updated_at: '2026-12-04T11:59:00.000Z' },
  { tool: 'codex', session_id: 'question', state: 'idle', last_line: 'The patch is ready. Do you want a PR?', updated_at: '2026-12-04T11:00:00.000Z' },
  { tool: 'codex', session_id: 'working', state: 'working', last_line: 'Do you want a PR?', updated_at: '2026-12-04T11:55:00.000Z' },
  { tool: 'codex', session_id: 'old', state: 'needs_input', last_line: '', updated_at: '2026-11-27T12:00:00.000Z' },
];
const sessions: SessionStatus[] = sessionFixtures.map(session => ({
  cwd: '/sample/demo', repo: 'sample/demo', branch: 'main', ...session,
}));

const inspections: PullRequestInspection[] = [
  { ready: true, ci: 'green', reviewState: 'clear' },
  { ready: false, ci: 'pending', reviewState: 'unchecked' },
  { ready: false, ci: 'pending', reviewState: 'unchecked' },
  { ready: false, ci: 'green', reviewState: 'unresolved', reason: 'Resolve review threads.' },
];
const [ready, pending, requested, blocked] = inspections.map((inspection, index) => {
  const number = index + 1;
  return {
    repo: 'sample/demo', number, title: `Patch ${number}`, updatedAt: '2026-12-04T11:30:00Z',
    url: `https://github.com/sample/demo/pull/${number}`, ...inspection,
  };
});
const github = {
  async listOwnOpenPullRequests() { return [ready, pending, requested, blocked]; },
  async listReviewRequests() { return [requested]; },
};

before(() => {
  home = mkdtempSync(fileURLToPath(new URL('./.vstack-cli-', import.meta.url)));
  process.env.VSTACK_HOME = home;
  const directory = join(home, 'status');
  mkdirSync(directory);
  for (const session of sessions) {
    writeFileSync(join(directory, `${session.tool}-${session.session_id}.json`), JSON.stringify(session));
  }
  writeFileSync(join(directory, 'codex-bad.json'), '{');
});

after(() => {
  if (previousHome === undefined) delete process.env.VSTACK_HOME;
  else process.env.VSTACK_HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
});

test('list sorts sessions and hides sessions at least seven days old', async () => {
  const visible = await runCli(['list', '--json'], { now });
  assert.equal(visible.code, 0);
  assert.deepEqual(JSON.parse(visible.output).map((session: SessionStatus) => session.session_id),
    ['permission', 'working', 'question', 'complete']);
  const all = await runCli(['--all', 'list'], { now });
  assert.equal(all.output.split('\n').length, 5);
  assert.match(all.output, /^claude needs_input sample\/demo main 1m claude-permissi/m);
  assert.match(all.output, /codex needs_input sample\/demo main 7d codex-old/);
});

test('status accepts the printed ID and applies the age limit', async () => {
  const detail = await runCli(['status', 'claude-permissi', '--json'], { now });
  assert.equal(detail.code, 0);
  assert.deepEqual(JSON.parse(detail.output), sessions[1]);
  assert.equal((await runCli(['status', 'old'], { now })).code, 1);
  assert.match((await runCli(['status', 'old', '--all'], { now })).output, /^Session codex-old/);
});

test('inbox puts sessions and pull requests in the three groups', async () => {
  const result = await runCli(['inbox', '--json'], { now, github });
  assert.equal(result.code, 0);
  const inbox = JSON.parse(result.output);
  const ids = (group: string) => inbox[group].map((item: { kind: string; session_id: string; number: number }) =>
    item.kind === 'session' ? item.session_id : item.number);
  assert.deepEqual(ids('Needs you'), ['permission', 'question', 1, 3]);
  assert.deepEqual(ids('In progress'), ['working', 2]);
  assert.deepEqual(ids('New'), ['complete', 4]);
  assert.equal(inbox['Needs you'][2].ready_to_merge, true);
  assert.equal(inbox['Needs you'][3].review_requested, true);
  const plain = (await runCli(['inbox'], { now, github })).output;
  assert.match(plain, /sample\/demo#1 Patch 1 \| ready to merge\? yes/);
  assert.match(plain, /Review sample\/demo#3 Patch 3 \| ready to merge\? no/);
});

test('inbox keeps local sessions and other GitHub results when a read fails', async () => {
  const failingGitHub = {
    ...github,
    async listOwnOpenPullRequests(): Promise<InspectedPullRequest[]> { throw new Error('No connection'); },
  };
  const result = await runCli(['inbox', '--json'], { now, github: failingGitHub });
  assert.equal(result.code, 0);
  const inbox = JSON.parse(result.output);
  assert.deepEqual(inbox.github_errors, ['Cannot read your open PRs.']);
  assert.equal(inbox['Needs you'][0].session_id, 'permission');
  assert.equal(inbox['Needs you'][2].review_requested, true);
  assert.equal(inbox['Needs you'][2].ready_to_merge, false);
});

test('list and inbox show transcript age and count a permission request as working after a new write', async (t) => {
  for (const [id, state, writtenAt] of [
    ['approved', 'needs_input', '2026-12-04T11:59:30.000Z'],
    ['quiet', 'working', '2026-12-04T09:00:00.000Z'],
  ] as const) {
    const transcript = join(home, `${id}.jsonl`);
    const status = join(home, 'status', `claude-${id}.json`);
    t.after(() => [status, transcript].forEach(file => rmSync(file, { force: true })));
    writeFileSync(transcript, 'A transcript entry\n');
    utimesSync(transcript, new Date(writtenAt), new Date(writtenAt));
    writeFileSync(status, JSON.stringify({
      ...sessions[1], session_id: id, state, transcript_path: transcript,
    }));
  }

  for (const command of ['list', 'inbox']) {
    const result = await runCli([command], { now, github });
    assert.match(result.output, /^claude working .*claude-approved \| transcript 30s ago$/m);
    assert.match(result.output, /^claude working .*claude-quiet \| transcript 3h ago$/m);
  }
  const inbox = JSON.parse((await runCli(['inbox', '--json'], { now, github })).output);
  assert.equal(inbox['Needs you'].some((item: SessionStatus) => item.session_id === 'approved'), false);
  const approved = inbox['In progress'].find((item: SessionStatus) => item.session_id === 'approved');
  assert.equal(approved.transcript_updated_at, '2026-12-04T11:59:30.000Z');
});
