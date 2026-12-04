import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export type GhRunner = (args: string[]) => Promise<string>;

export type PullRequest = {
  repo: string;
  number: number;
  title: string;
  url: string;
  updatedAt: string;
};

export type PullRequestInspection = {
  ready: boolean;
  reason?: string;
  ci: 'green' | 'pending' | 'failed' | 'missing';
  reviewState: 'clear' | 'required' | 'changes-requested' | 'unresolved' | 'unchecked';
};

export type InspectedPullRequest = PullRequest & PullRequestInspection;

type StatusCheck = {
  __typename: string;
  state?: string;
  status?: string;
  conclusion?: string;
};

type Connection<T> = { nodes: T[]; totalCount: number };

type SearchResult = Omit<PullRequest, 'repo'> & {
  repository: { nameWithOwner: string };
  isDraft: boolean;
  latestReviews: Connection<{ state: string }> | null;
  mergeStateStatus: string;
  reviewDecision: string | null;
  reviewThreads: Connection<{ isResolved: boolean }> | null;
  state: string;
  commits: { nodes: { commit: { statusCheckRollup: { contexts: Connection<StatusCheck> } | null } }[] };
};

type SearchPage = {
  data: { search: { nodes: SearchResult[] } };
};

const runProcess = promisify(execFile);
const runGitHubCli: GhRunner = async (args) => {
  const { stdout } = await runProcess('gh', args, {
    encoding: 'utf8',
    env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    timeout: 20_000,
  });
  return stdout;
};

const searchQuery = `query($filter: String!, $endCursor: String) {
  search(query: $filter, type: ISSUE, first: 100, after: $endCursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number title url updatedAt repository { nameWithOwner }
        state isDraft mergeStateStatus reviewDecision
        latestReviews(first: 100) { totalCount nodes { state } }
        reviewThreads(first: 100) { totalCount nodes { isResolved } }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup {
                contexts(first: 100) {
                  totalCount
                  nodes {
                    __typename
                    ... on StatusContext { state }
                    ... on CheckRun { status conclusion }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}`;

function ciState(checks: StatusCheck[] | undefined): PullRequestInspection['ci'] {
  if (!checks?.length) return 'missing';

  const pending = new Set(['EXPECTED', 'PENDING', 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED']);
  const results = checks.map((check) => {
    if (check.__typename === 'StatusContext') return check.state ?? '';
    if (check.__typename !== 'CheckRun') return '';
    if (check.status === 'COMPLETED') return check.conclusion ?? '';
    return pending.has(check.status ?? '') ? 'PENDING' : '';
  });
  const nonBlocking = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
  if (results.some((result) => !nonBlocking.has(result) && !pending.has(result))) {
    return 'failed';
  }
  if (results.some((result) => pending.has(result))) return 'pending';
  return results.includes('SUCCESS') ? 'green' : 'missing';
}

function inspectPullRequest(view: SearchResult): PullRequestInspection {
  const contexts = view.commits.nodes[0]?.commit.statusCheckRollup?.contexts;
  const ci = ciState(contexts?.nodes);
  const unchecked = { ready: false, ci, reviewState: 'unchecked' } as const;
  const threads = view.reviewThreads;
  if (!threads?.nodes || threads.totalCount !== threads.nodes.length) {
    return { ...unchecked, reason: 'Review threads unavailable' };
  }
  if (view.state !== 'OPEN') return { ...unchecked, reason: 'PR is closed' };
  if (view.isDraft !== false) return { ...unchecked, reason: 'Draft PR' };

  const reviews = view.latestReviews;
  if (view.reviewDecision === 'CHANGES_REQUESTED' ||
      reviews?.nodes.some((review) => review.state === 'CHANGES_REQUESTED')) {
    return { ...unchecked, reviewState: 'changes-requested', reason: 'Changes requested' };
  }
  if (view.reviewDecision === 'REVIEW_REQUIRED') {
    return { ...unchecked, reviewState: 'required', reason: 'Review required' };
  }
  const approved = view.reviewDecision === 'APPROVED' ||
    Boolean(reviews?.nodes.some((review) => review.state === 'APPROVED'));
  // With no checks, an approval stands in for CI. A repo that requires checks still blocks the merge below.
  if (ci === 'missing' && !approved) return { ...unchecked, reason: 'No CI and no approval' };
  if (ci === 'pending') return { ...unchecked, reason: 'CI is pending' };
  if (ci === 'failed') return { ...unchecked, reason: 'CI checks failed' };
  if (contexts?.totalCount !== contexts?.nodes.length) {
    return { ...unchecked, ci: 'missing', reason: 'CI checks unavailable' };
  }
  if (!reviews || reviews.totalCount !== reviews.nodes.length ||
      (view.reviewDecision !== null && view.reviewDecision !== '' && view.reviewDecision !== 'APPROVED')) {
    return { ...unchecked, reason: 'Review status unavailable' };
  }
  if (threads.nodes.some((thread) => thread.isResolved !== true)) {
    return { ...unchecked, reviewState: 'unresolved', reason: 'Unresolved review threads' };
  }

  if (view.mergeStateStatus !== 'CLEAN' && view.mergeStateStatus !== 'HAS_HOOKS') {
    const reason = ci === 'missing' ? 'Approved, but GitHub blocks the merge. No checks have run' :
      'GitHub reports the merge is blocked or pending';
    return { ...unchecked, reviewState: 'clear', reason };
  }
  return { ready: true, ci, reviewState: 'clear' };
}

export function createGitHubClient(runGh: GhRunner = runGitHubCli) {
  async function search(filter: string): Promise<InspectedPullRequest[]> {
    const pages: SearchPage[] = JSON.parse(await runGh([
      'api', 'graphql', '--hostname', 'github.com', '--paginate', '--slurp',
      '--raw-field', `query=${searchQuery}`,
      '--raw-field', `filter=${filter} is:open is:pr sort:updated-desc`,
    ]));
    return pages.flatMap((page) => page.data.search.nodes.map((view) => ({
      repo: view.repository.nameWithOwner, number: view.number, title: view.title,
      url: view.url, updatedAt: view.updatedAt, ...inspectPullRequest(view),
    })));
  }

  return {
    listOwnOpenPullRequests: (user = '@me') => search(`author:${user}`),
    listReviewRequests: (user = '@me') => search(`review-requested:${user}`),
  };
}
