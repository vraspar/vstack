import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { asksUser, runCli } from '../cli/vstack.ts';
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

// The fixtures follow the line shapes of a Claude Code transcript and a Codex rollout.
const claudeBase = { parentUuid: null, isSidechain: false, userType: 'external', entrypoint: 'cli', cwd: '/sample/demo', sessionId: 'transcript-claude', version: '2.1.331', gitBranch: 'main' };
const claudeUser = (content: unknown, extra = {}) => ({ ...claudeBase, type: 'user', origin: { kind: 'human' }, promptId: 'p1', message: { role: 'user', content }, ...extra });
const claudeReply = (block: object, extra = {}) => ({ ...claudeBase, type: 'assistant', message: { id: 'm1', type: 'message', role: 'assistant', model: 'claude', content: [block] }, ...extra });
const longReply = `Start of the plan.\n\n${'Detail. '.repeat(100)}Open the PR?`;
const claudeTranscript = [
  { type: 'custom-title', customTitle: 'Login fix', sessionId: 'transcript-claude' },
  // A system reminder and the typed prompt can share one block.
  claudeUser('<system-reminder>\nReminder\n</system-reminder>\nFix the login bug\nin the sample app.'),
  { ...claudeBase, type: 'attachment', attachment: { type: 'output_style', style: 'default' } },
  { type: 'api-request-blob', sessionId: 'transcript-claude', hash: 'h1', message: { role: 'user', content: [{ type: 'text', text: 'Request copy' }] } },
  claudeReply({ type: 'thinking', thinking: 'Private reasoning', signature: 's' }),
  claudeReply({ type: 'text', text: 'I will read the login code.' }),
  claudeReply({ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'login.ts' } }),
  { ...claudeUser([{ type: 'tool_result', tool_use_id: 't1', content: 'Tool output' }]), origin: undefined, toolUseResult: { stdout: 'Tool output' } },
  claudeUser('Caveat from Claude Code', { isMeta: true, origin: undefined }),
  claudeUser('<task-notification>Done</task-notification>', { origin: { kind: 'task-notification' } }),
  claudeReply({ type: 'text', text: 'Subagent reply' }, { isSidechain: true }),
  claudeReply({ type: 'text', text: 'Found two fixes. Option A or option B?' }),
  'not JSON',
  claudeUser([{ type: 'text', text: '<system-reminder>\nReminder\n</system-reminder>' }, { type: 'text', text: 'Use option B.' }]),
  claudeUser('Summary of the conversation', { isCompactSummary: true }),
  claudeReply({ type: 'text', text: longReply }),
  // The output of a local command such as /model.
  claudeUser('<local-command-stdout>Set model to Sonnet</local-command-stdout>', { origin: undefined }),
];
const codexItem = (item: object) => ({ timestamp: '2026-12-04T11:00:00Z', type: 'event_msg', payload: { type: 'item_completed', thread_id: 'transcript-codex', turn_id: 'turn-1', item } });
const codexTranscript = [
  { timestamp: '2026-12-04T11:00:00Z', type: 'session_meta', payload: { id: 'transcript-codex', cwd: '/sample/demo', cli_version: '0.169.0', source: 'vscode', originator: 'vstack' } },
  { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'Developer rules' }] } },
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Rules file' }, { type: 'input_text', text: '<environment_context>cwd</environment_context>' }] } },
  { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-1' } },
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add a dark mode toggle.' }] } },
  codexItem({ type: 'UserMessage', id: 'i1', content: [{ type: 'text', text: 'Add a dark mode toggle.', text_elements: [] }] }),
  codexItem({ type: 'Reasoning', id: 'i2', summary: [], content: [] }),
  codexItem({ type: 'CommandExecution', id: 'i3', command: 'ls' }),
  codexItem({ type: 'AgentMessage', id: 'i4', content: [{ type: 'Text', text: 'I am reading the theme code.' }], phase: 'commentary' }),
  { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'I am reading the theme code.' }], phase: 'commentary' } },
  codexItem({ type: 'AgentMessage', id: 'i5', content: [{ type: 'Text', text: 'The toggle works. Should I open a PR?' }], phase: 'final_answer' }),
  { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'The toggle works. Should I open a PR?' } },
  codexItem({ type: 'UserMessage', id: 'i6', content: [{ type: 'text', text: 'Yes, open it.', text_elements: [] }] }),
];

test('status --last adds the task and the last messages from a Claude or Codex transcript', async (t) => {
  for (const [tool, lines] of [['claude', claudeTranscript], ['codex', codexTranscript]] as const) {
    const transcript = join(home, `${tool}-transcript.jsonl`);
    const status = join(home, 'status', `${tool}-transcript-${tool}.json`);
    t.after(() => [status, transcript].forEach(file => rmSync(file, { force: true })));
    writeFileSync(transcript, lines.map(line => typeof line === 'string' ? line : JSON.stringify(line)).join('\n') + '\n');
    writeFileSync(status, JSON.stringify({ ...sessions[0], tool, session_id: `transcript-${tool}`, transcript_path: transcript }));
  }

  const claude = await runCli(['status', 'claude-transcript', '--last', '3'], { now });
  assert.equal(claude.code, 0, claude.output);
  const [task, ...messages] = claude.output.split('\n').slice(7);
  assert.equal(task, 'Task Fix the login bug in the sample app.');
  assert.deepEqual(messages.slice(0, 2), ['Assistant Found two fixes. Option A or option B?', 'User Use option B.']);
  assert.equal(messages.length, 3);
  assert.ok(messages[2].startsWith('Assistant Start of the plan. Detail.'));
  assert.ok(messages[2].endsWith('Detail. Open the PR?'));
  assert.ok(messages[2].length < 520);
  const claudeAll = JSON.parse((await runCli(['status', 'claude-transcript', '--last', '9', '--json'], { now })).output);
  assert.deepEqual(claudeAll.transcript.messages.slice(0, 3), [
    { role: 'assistant', text: 'I will read the login code.' },
    { role: 'assistant', text: 'Found two fixes. Option A or option B?' },
    { role: 'user', text: 'Use option B.' },
  ]);
  assert.equal(claudeAll.transcript.messages.length, 4);

  const codex = JSON.parse((await runCli(['status', 'codex-transcript', '--last', '2', '--json'], { now })).output);
  assert.equal(codex.session_id, 'transcript-codex');
  assert.deepEqual(codex.transcript, {
    task: 'Add a dark mode toggle.',
    messages: [
      { role: 'assistant', text: 'The toggle works. Should I open a PR?' },
      { role: 'user', text: 'Yes, open it.' },
    ],
  });
  const all = JSON.parse((await runCli(['status', 'codex-transcript', '--json', '--last', '9'], { now })).output);
  assert.deepEqual(all.transcript.messages.map((message: { text: string }) => message.text),
    ['I am reading the theme code.', 'The toggle works. Should I open a PR?', 'Yes, open it.']);
});

test('status --last says in one line when the transcript is missing, and needs a count', async () => {
  const lines = (await runCli(['status', 'claude-permissi', '--last', '3'], { now })).output.split('\n');
  assert.equal(lines.length, 8);
  assert.equal(lines.at(-1), 'Transcript not found.');
  assert.equal(JSON.parse((await runCli(['status', 'claude-permissi', '--last', '3', '--json'], { now })).output).transcript, null);
  for (const count of [[], ['0'], ['two']]) {
    assert.equal((await runCli(['status', 'claude-permissi', '--last', ...count], { now })).code, 1);
  }
});

test('a turn that asks the user counts as a question, and a plain report does not', () => {
  for (const line of ['Do you want a PR?', 'Should I merge? I would.', 'Reply A or B.', '**Choose:** keep or drop.']) {
    assert.equal(asksUser(line), true, line);
  }
  for (const line of ['The patch is ready.', 'Done. Let me know if you need anything else.', 'Is it fixed? Yes. I pushed it. CI passed.',
    'The log is at https://example.com/log?run=2']) {
    assert.equal(asksUser(line), false, line);
  }
  for (const line of ['The patch is at https://example.com/patch. Reply A or B.', 'See [the patch](https://example.com/p). Reply A or B.',
    '**Decision needed**\nReply A or B.']) {
    assert.equal(asksUser(line), true, line);
  }
});

test('a stopped Codex turn that kept an earlier question is not a question', async (t) => {
  const previous = process.env.VSTACK_HOME;
  const other = mkdtempSync(fileURLToPath(new URL('./.vstack-cli-', import.meta.url)));
  t.after(() => {
    process.env.VSTACK_HOME = previous;
    rmSync(other, { recursive: true, force: true });
  });
  process.env.VSTACK_HOME = other;
  mkdirSync(join(other, 'status'));
  for (const interrupted of [true, false]) {
    const session_id = interrupted ? 'stopped' : 'asking';
    writeFileSync(join(other, 'status', `codex-${session_id}.json`), JSON.stringify({
      tool: 'codex', session_id, cwd: '/sample/demo', repo: 'sample/demo', branch: 'main', state: 'idle',
      last_line: 'Do you want a PR?', updated_at: '2026-12-04T11:00:00.000Z', interrupted,
    }));
  }
  const empty = { async listOwnOpenPullRequests() { return []; }, async listReviewRequests() { return []; } };
  const inbox = JSON.parse((await runCli(['inbox', '--json'], { now, github: empty })).output);
  assert.deepEqual(inbox['Needs you'].map((item: { session_id: string }) => item.session_id), ['asking']);
  assert.deepEqual(inbox['New'].map((item: { session_id: string }) => item.session_id), ['stopped']);
  // The receipt reads status, which says the user stopped the turn.
  assert.match((await runCli(['status', 'codex-stopped'], { now })).output, /The user stopped the last turn/);
  assert.doesNotMatch((await runCli(['status', 'codex-asking'], { now })).output, /stopped/);
});
