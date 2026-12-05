import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHubClient } from '../cli/github.ts';

const pr = {
  repo: 'example/project',
  number: 12,
  title: 'Show upload progress',
  url: 'https://github.com/example/project/pull/12',
  updatedAt: '2026-12-04T12:00:00Z',
};

const passingCheck = { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' };
const skippedCheck = { ...passingCheck, conclusion: 'SKIPPED' };
const pendingCheck = { __typename: 'CheckRun', status: 'IN_PROGRESS' };

function connection<T>(nodes: T[], totalCount = nodes.length) {
  return { nodes, totalCount };
}

function commits(checks: unknown[] | null, totalCount?: number) {
  const statusCheckRollup = checks && { contexts: connection(checks, totalCount) };
  return { nodes: [{ commit: { statusCheckRollup } }] };
}

const { repo, ...fields } = pr;
const prView = {
  ...fields,
  repository: { nameWithOwner: repo },
  isDraft: false,
  latestReviews: connection([]),
  mergeStateStatus: 'CLEAN',
  reviewDecision: 'APPROVED',
  reviewThreads: connection([{ isResolved: true }]),
  state: 'OPEN',
  commits: commits([passingCheck, skippedCheck, { __typename: 'StatusContext', state: 'SUCCESS' }]),
};

function page(...nodes: unknown[]) {
  return { data: { search: { nodes } } };
}

function fakeClient(...responses: unknown[]) {
  const calls: string[][] = [];
  const client = createGitHubClient(async (args) => {
    calls.push(args);
    assert.ok(responses.length, `Unexpected gh call: ${args.slice(0, 2).join(' ')}`);
    return JSON.stringify(responses.shift());
  });
  return { client, calls };
}

test('finds both lists with one GraphQL call per list and returns all search pages', async () => {
  const url = 'https://github.com/example/project/pull/13';
  const second = { ...prView, number: 13, url };
  const ready = { ready: true, ci: 'green', reviewState: 'clear' };
  const { client, calls } = fakeClient([page(prView), page(second)], [page(second)]);

  assert.deepEqual(await client.listOwnOpenPullRequests(), [
    { ...pr, ...ready }, { ...pr, number: 13, url, ...ready },
  ]);
  assert.deepEqual(await client.listReviewRequests(), [{ ...pr, number: 13, url, ...ready }]);
  assert.deepEqual(calls.map((args) => args.slice(0, 2)), [['api', 'graphql'], ['api', 'graphql']]);
  assert.deepEqual(calls.map((args) => args.at(-1)), [
    'filter=author:@me is:open is:pr sort:updated-desc',
    'filter=review-requested:@me is:open is:pr sort:updated-desc',
  ]);
});

test('an unresolved thread blocks readiness', async () => {
  const { client } = fakeClient([page({ ...prView, reviewThreads: connection([{ isResolved: false }]) })]);
  const [result] = await client.listOwnOpenPullRequests();
  assert.deepEqual(result, {
    ...pr, ready: false, ci: 'green', reviewState: 'unresolved', reason: 'Unresolved review threads',
  });
});

test('more than 100 threads keep a PR from being ready', async () => {
  const threads = Array.from({ length: 100 }, () => ({ isResolved: true }));
  const { client } = fakeClient([page(
    { ...prView, reviewThreads: connection(threads) },
    { ...prView, reviewThreads: connection(threads, 101), commits: commits([pendingCheck]) },
    { ...prView, reviewThreads: null },
  )]);
  const [complete, tooMany, missing] = await client.listOwnOpenPullRequests();
  assert.equal(complete.ready, true);
  assert.deepEqual(tooMany, {
    ...pr, ready: false, ci: 'pending', reviewState: 'unchecked', reason: 'Review threads unavailable',
  });
  assert.equal(missing.ready, false);
  assert.equal(missing.reason, 'Review threads unavailable');
});

test('failed, pending, skipped-only, and missing CI block readiness', async () => {
  const cases = [
    { checks: [passingCheck, { ...passingCheck, conclusion: 'FAILURE' }], state: 'failed' },
    { checks: [passingCheck, pendingCheck], state: 'pending' },
    { checks: [passingCheck, { __typename: 'StatusContext', state: 'PENDING' }], state: 'pending' },
    { checks: [skippedCheck], state: 'missing' },
    { checks: null, state: 'missing' },
  ];
  const unapproved = { ...prView, reviewDecision: null };
  const { client } = fakeClient([page(...cases.map(({ checks }) => ({ ...unapproved, commits: commits(checks) })))]);
  const results = await client.listOwnOpenPullRequests();
  assert.deepEqual(results.map((result) => result.ci), cases.map(({ state }) => state));
  assert.ok(results.every((result) => !result.ready));
});

test('with no CI, an approval makes a PR ready unless GitHub blocks the merge', async () => {
  const noCi = { ...prView, reviewDecision: null, commits: commits(null) };
  const { client } = fakeClient([page(
    { ...noCi, latestReviews: connection([{ state: 'APPROVED' }]) },
    { ...noCi, reviewDecision: 'APPROVED', mergeStateStatus: 'BLOCKED' },
    noCi,
  )]);
  const [approved, blocked, unreviewed] = await client.listOwnOpenPullRequests();
  assert.equal(approved.ready, true);
  assert.equal(blocked.ready, false);
  assert.equal(blocked.reason, 'Approved, but GitHub blocks the merge. No checks have run');
  assert.equal(unreviewed.reason, 'No CI and no approval');
});

test('required reviews and current requests for changes block readiness', async () => {
  const { client } = fakeClient([page(
    { ...prView, reviewDecision: 'REVIEW_REQUIRED' },
    { ...prView, reviewDecision: 'CHANGES_REQUESTED' },
    { ...prView, reviewDecision: null, latestReviews: connection([{ state: 'CHANGES_REQUESTED' }]) },
  )]);
  const results = await client.listOwnOpenPullRequests();
  assert.deepEqual(results.map((result) => result.reviewState), ['required', 'changes-requested', 'changes-requested']);
  assert.ok(results.every((result) => !result.ready));
});

test('drafts, closed PRs, and GitHub merge blockers cannot be ready', async () => {
  const { client } = fakeClient([page(
    { ...prView, isDraft: true },
    { ...prView, state: 'CLOSED' },
    { ...prView, mergeStateStatus: 'BLOCKED' },
  )]);
  const results = await client.listOwnOpenPullRequests();
  assert.equal(results.length, 3);
  assert.ok(results.every((result) => !result.ready));
});

test('a passing first page of checks or reviews cannot make a PR ready', async () => {
  const { client } = fakeClient([page(
    { ...prView, commits: commits([passingCheck], 101) },
    { ...prView, latestReviews: connection([{ state: 'APPROVED' }], 101) },
  )]);
  const results = await client.listOwnOpenPullRequests();
  assert.deepEqual(results.map((result) => result.reason), ['CI checks unavailable', 'Review status unavailable']);
  assert.ok(results.every((result) => !result.ready));
});

test('propagates GitHub command failures separately from an empty result', async () => {
  const client = createGitHubClient(async () => { throw new Error('gh unavailable'); });
  await assert.rejects(client.listReviewRequests(), /gh unavailable/);
  const { client: empty } = fakeClient([page()]);
  assert.deepEqual(await empty.listReviewRequests(), []);
});
