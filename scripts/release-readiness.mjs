#!/usr/bin/env node

import { spawnSync } from 'node:child_process';

const REQUIRED_CHECKS = ['CI gate', 'Release readiness · DevSecOps'];
const CANONICAL_REPOSITORY = 'mygogocash/gogocash-monorepo';
const DEPENDABOT_LOGIN = 'dependabot[bot]';

function usage() {
  console.log(`Usage: node scripts/release-readiness.mjs [options]

Required:
  --commit <sha>                 exact source commit being promoted

Optional:
  --repository <owner/name>      GitHub repository (normally derived from origin)
  --remote <name>                git remote used for repository discovery (default: origin)
  -h, --help                     show this message

GitHub checks and admin PR approval are resolved from GitHub for the
exact commit. Trusted approval is an APPROVED review on the PR final head
from a collaborator with admin/maintain permission (author allowed).
If none exists and the PR author is admin/maintain, author attestation
passes (GitHub blocks self-approve). A PR authored by dependabot[bot]
(that login only) is trusted when the recorded merger is admin/maintain
(trust kind admin-merged-dependabot); other bots never inherit that path.
Failed/missing CI gate or DevSecOps checks are waived the same way for
an admin/maintain PR author (logged as WAIVED). --strict disables the
check waiver. Non-admin authors still fail closed on check or approval gaps.`);
}

function parseArgs(argv) {
  const options = { remote: 'origin' };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '-h' || argument === '--help') {
      usage();
      process.exit(0);
    }
    if (argument === '--strict') {
      options.strict = true;
      continue;
    }
    const key = {
      '--commit': 'commit',
      '--repository': 'repository',
      '--remote': 'remote',
    }[argument];
    if (!key) throw new Error(`unknown argument '${argument}'`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`${argument} requires a value`);
    }
    options[key] = value;
    index += 1;
  }

  if (!options.commit) throw new Error('--commit is required');
  if (!/^[0-9a-f]{40}$/i.test(options.commit)) {
    throw new Error('--commit must be a full 40-character git SHA');
  }
  return options;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function repositoryFromRemote(remote) {
  const result = spawnSync('git', ['remote', 'get-url', remote], {
    encoding: 'utf8',
  });
  if (result.error || result.status !== 0) return undefined;
  const url = result.stdout.trim();
  const match = url.match(
    /(?:github\.com[/:])(?<owner>[^/\s:]+)\/(?<repo>[^/\s]+?)(?:\.git)?$/,
  );
  return match ? `${match.groups.owner}/${match.groups.repo}` : undefined;
}

function resolveRepository(options) {
  const suppliedRepository =
    options.repository ||
    process.env.PROMOTE_GITHUB_REPOSITORY ||
    process.env.GITHUB_REPOSITORY;
  if (
    suppliedRepository &&
    suppliedRepository.toLowerCase() !== CANONICAL_REPOSITORY.toLowerCase()
  ) {
    throw new Error(
      `GitHub repository must be ${CANONICAL_REPOSITORY}`,
    );
  }
  const remoteRepository = repositoryFromRemote(options.remote);
  if (
    remoteRepository &&
    remoteRepository.toLowerCase() !== CANONICAL_REPOSITORY.toLowerCase()
  ) {
    throw new Error(
      `git remote '${options.remote}' must resolve to ${CANONICAL_REPOSITORY}`,
    );
  }
  return CANONICAL_REPOSITORY;
}

function loadGitHubJson(endpoint, label, { paginate = false } = {}) {
  const args = [
    'api',
    '-H',
    'Accept: application/vnd.github+json',
    '-H',
    'X-GitHub-Api-Version: 2022-11-28',
  ];
  if (paginate) args.push('--paginate', '--slurp');
  args.push(endpoint);
  const result = spawnSync(
    'gh',
    args,
    { encoding: 'utf8' },
  );
  if (result.error) {
    throw new Error(`${label} could not be resolved: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = result.stderr.trim() || `gh exited ${result.status}`;
    throw new Error(`${label} could not be resolved: ${detail}`);
  }
  try {
    const payload = JSON.parse(result.stdout);
    if (
      paginate &&
      Array.isArray(payload) &&
      payload.every((page) => Array.isArray(page))
    ) {
      return payload.flat();
    }
    return payload;
  } catch (error) {
    throw new Error(`${label} was not valid JSON: ${error.message}`);
  }
}

function loadGithubChecks(repository, commit) {
  const endpoint = `repos/${repository}/commits/${commit}/check-runs?filter=latest&per_page=100`;
  const payload = loadGitHubJson(endpoint, 'GitHub check evidence');
  if (!Array.isArray(payload.check_runs)) {
    throw new Error('GitHub check evidence did not contain check_runs');
  }
  return payload.check_runs;
}

function loadPullRequest(repository, commit) {
  const endpoint = `repos/${repository}/commits/${commit}/pulls?per_page=100`;
  const payload = loadGitHubJson(endpoint, 'GitHub pull-request provenance');
  if (!Array.isArray(payload)) {
    throw new Error('GitHub pull-request provenance was not an array');
  }
  const matches = payload.filter(
    (candidate) =>
      candidate?.state === 'closed' &&
      isNonEmptyString(candidate?.merged_at) &&
      candidate?.merge_commit_sha === commit,
  );
  if (matches.length !== 1) {
    throw new Error(
      `GitHub pull-request provenance expected one merged PR for ${commit}, found ${matches.length}`,
    );
  }
  const [pullRequest] = matches;
  if (!isNonEmptyString(pullRequest?.user?.login)) {
    throw new Error(`GitHub pull-request provenance for #${pullRequest.number} has no author`);
  }
  if (!/^[0-9a-f]{40}$/i.test(pullRequest?.head?.sha ?? '')) {
    throw new Error(`GitHub pull-request provenance for #${pullRequest.number} has no final head SHA`);
  }
  return pullRequest;
}

function loadApprovedReviewers(repository, pullRequestNumber, expectedHeadSha) {
  const endpoint = `repos/${repository}/pulls/${pullRequestNumber}/reviews?per_page=100`;
  const payload = loadGitHubJson(endpoint, 'GitHub review provenance', {
    paginate: true,
  });
  if (!Array.isArray(payload)) {
    throw new Error('GitHub review provenance was not an array');
  }

  const approvalDecisionStates = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);
  const latestByReviewer = new Map();
  for (const review of payload) {
    const login = review?.user?.login;
    if (
      !isNonEmptyString(login) ||
      !isNonEmptyString(review?.state) ||
      !approvalDecisionStates.has(review.state)
    ) {
      continue;
    }
    const key = login.toLowerCase();
    const current = latestByReviewer.get(key);
    const reviewTime = Date.parse(review.submitted_at || '') || 0;
    const currentTime = Date.parse(current?.submitted_at || '') || 0;
    const reviewId = Number.isSafeInteger(review.id) ? review.id : 0;
    const currentId = Number.isSafeInteger(current?.id) ? current.id : 0;
    if (!current || reviewTime > currentTime || (reviewTime === currentTime && reviewId > currentId)) {
      latestByReviewer.set(key, review);
    }
  }

  return [...latestByReviewer.values()]
    .filter(
      (review) =>
        review.state === 'APPROVED' &&
        review.commit_id === expectedHeadSha,
    )
    .map((review) => ({
      login: review.user.login,
      commitId: review.commit_id,
      url: review.html_url,
    }));
}

function loadCollaboratorPermission(repository, login) {
  const endpoint = `repos/${repository}/collaborators/${encodeURIComponent(login)}/permission`;
  const payload = loadGitHubJson(
    endpoint,
    `GitHub collaborator permission for ${login}`,
  );
  if (!isNonEmptyString(payload?.permission)) {
    throw new Error(
      `GitHub collaborator permission for ${login} did not include permission`,
    );
  }
  return payload.permission;
}

function isElevatedRepoRole(permission) {
  return permission === 'admin' || permission === 'maintain';
}

const RETRYABLE_CHECK_STATES = new Set([
  'queued',
  'in_progress',
  'pending',
  'waiting',
  'requested',
  'expected',
  'missing',
]);

class ReadinessError extends Error {
  constructor(message, { retryable = false } = {}) {
    super(message);
    this.name = 'ReadinessError';
    this.retryable = retryable;
  }
}

function isRetryableCheckFailure(state) {
  return RETRYABLE_CHECK_STATES.has(state);
}

function isDependabotAuthor(login) {
  return typeof login === 'string' && login.toLowerCase() === DEPENDABOT_LOGIN;
}

function loadPullRequestByNumber(repository, number) {
  const endpoint = `repos/${repository}/pulls/${number}`;
  const payload = loadGitHubJson(endpoint, `GitHub pull request #${number}`);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`GitHub pull request #${number} was not an object`);
  }
  return payload;
}

function mergerLogin(pullRequest) {
  return isNonEmptyString(pullRequest?.merged_by?.login)
    ? pullRequest.merged_by.login
    : undefined;
}

function resolveDependabotMerger(repository, pullRequest) {
  let login = mergerLogin(pullRequest);
  if (isNonEmptyString(login)) return login;
  const detailed = loadPullRequestByNumber(repository, pullRequest.number);
  login = mergerLogin(detailed);
  if (!isNonEmptyString(login)) {
    throw new Error(`GitHub PR #${pullRequest.number} has no merger`);
  }
  return login;
}

function validateTrustedReview(repository, commit) {
  const pullRequest = loadPullRequest(repository, commit);
  const canonicalUrl = `https://github.com/${repository}/pull/${pullRequest.number}`;
  const authorId = pullRequest.user.login;
  const headSha = pullRequest.head.sha;

  const approvedOnHead = loadApprovedReviewers(
    repository,
    pullRequest.number,
    headSha,
  );

  /** @type {Array<{ login: string, commitId: string, url: string, permission: string }>} */
  const adminApprovals = [];
  for (const reviewer of approvedOnHead) {
    const permission = loadCollaboratorPermission(repository, reviewer.login);
    if (isElevatedRepoRole(permission)) {
      adminApprovals.push({ ...reviewer, permission });
    }
  }

  if (adminApprovals.length > 0) {
    adminApprovals.sort((left, right) => {
      const leftIsAuthor =
        left.login.toLowerCase() === authorId.toLowerCase() ? 1 : 0;
      const rightIsAuthor =
        right.login.toLowerCase() === authorId.toLowerCase() ? 1 : 0;
      if (leftIsAuthor !== rightIsAuthor) return leftIsAuthor - rightIsAuthor;
      return left.login.localeCompare(right.login, 'en', { sensitivity: 'base' });
    });
    const [trustedReviewer] = adminApprovals;
    return {
      pullRequest: pullRequest.number,
      pullRequestUrl: canonicalUrl,
      authorId,
      reviewerId: trustedReviewer.login,
      reviewedHeadSha: trustedReviewer.commitId,
      reviewUrl: trustedReviewer.url,
      trustKind: 'admin-approval',
    };
  }

  // dependabot[bot] is not a collaborator; GitHub records the human who
  // merged. Only that exact bot login may use merger trust — other bots
  // still need an admin/maintain review or an elevated author.
  if (isDependabotAuthor(authorId)) {
    const mergerId = resolveDependabotMerger(repository, pullRequest);
    const mergerPermission = loadCollaboratorPermission(repository, mergerId);
    if (isElevatedRepoRole(mergerPermission)) {
      return {
        pullRequest: pullRequest.number,
        pullRequestUrl: canonicalUrl,
        authorId,
        reviewerId: mergerId,
        reviewedHeadSha: headSha,
        reviewUrl: canonicalUrl,
        trustKind: 'admin-merged-dependabot',
      };
    }
    throw new Error(
      `GitHub PR #${pullRequest.number} has no current admin approval`,
    );
  }

  // GitHub refuses self-approve; an admin author may attest when CI is green.
  const authorPermission = loadCollaboratorPermission(repository, authorId);
  if (isElevatedRepoRole(authorPermission)) {
    return {
      pullRequest: pullRequest.number,
      pullRequestUrl: canonicalUrl,
      authorId,
      reviewerId: authorId,
      reviewedHeadSha: headSha,
      reviewUrl: canonicalUrl,
      trustKind: 'admin-author',
    };
  }

  throw new Error(
    `GitHub PR #${pullRequest.number} has no current admin approval`,
  );
}

function checkMatchesRequired(checkName, requiredName) {
  if (checkName === requiredName) return true;
  // Depot posts check-run names as "<workflow> / <job>" (e.g. "CI / CI gate").
  // Match the job suffix so promote does not treat a green gate as missing.
  return (
    typeof checkName === 'string' && checkName.endsWith(` / ${requiredName}`)
  );
}

function evaluateChecks(checkRuns) {
  const failures = [];
  const selected = [];
  for (const requiredName of REQUIRED_CHECKS) {
    const matchingChecks = checkRuns.filter(({ name }) =>
      checkMatchesRequired(name, requiredName),
    );
    matchingChecks.sort((left, right) => {
      const leftTime = Date.parse(left.completed_at || left.started_at || '') || 0;
      const rightTime = Date.parse(right.completed_at || right.started_at || '') || 0;
      if (leftTime !== rightTime) return rightTime - leftTime;
      try {
        const leftId = BigInt(left.id);
        const rightId = BigInt(right.id);
        if (rightId > leftId) return 1;
        if (rightId < leftId) return -1;
        return 0;
      } catch {
        return 0;
      }
    });
    const [check] = matchingChecks;
    if (!check) {
      failures.push({ detail: `${requiredName}: missing`, state: 'missing' });
      continue;
    }
    const state =
      check.status === 'completed' ? check.conclusion || 'no conclusion' : check.status;
    selected.push({ name: requiredName, state });
    if (check.status !== 'completed' || check.conclusion !== 'success') {
      failures.push({ detail: `${requiredName}: ${state}`, state });
    }
  }
  return { failures, selected };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const repository = resolveRepository(options);

  console.log('== GoGoCash release readiness ==');
  console.log(`commit: ${options.commit}`);
  console.log(`repository: ${repository}`);

  const checkRuns = loadGithubChecks(repository, options.commit);
  const checkResult = evaluateChecks(checkRuns);
  for (const check of checkResult.selected) {
    console.log(`required check: ${check.name} -> ${check.state}`);
  }

  const authorMayWaive = (() => {
    if (options.strict || checkResult.failures.length === 0) return false;
    const pullRequest = loadPullRequest(repository, options.commit);
    return isElevatedRepoRole(
      loadCollaboratorPermission(repository, pullRequest.user.login),
    );
  })();

  if (authorMayWaive) {
    for (const failure of checkResult.failures) {
      console.warn(`WAIVED required check: ${failure.detail} (admin-author)`);
    }
  } else {
    const terminalCheckFailures = checkResult.failures.filter(
      (failure) => !isRetryableCheckFailure(failure.state),
    );
    if (terminalCheckFailures.length > 0) {
      for (const failure of checkResult.failures) {
        console.error(`BLOCKED required check: ${failure.detail}`);
      }
      throw new ReadinessError(
        `${checkResult.failures.length} required check(s) did not pass`,
      );
    }
  }

  const trustedReview = validateTrustedReview(repository, options.commit);
  const trustSuffix =
    trustedReview.trustKind && trustedReview.trustKind !== 'admin-approval'
      ? ` (${trustedReview.trustKind})`
      : '';
  console.log(
    `trusted review: PR #${trustedReview.pullRequest}, ${trustedReview.authorId} -> ${trustedReview.reviewerId}${trustSuffix}`,
  );
  console.log(`reviewed PR head: ${trustedReview.reviewedHeadSha}`);
  if (isNonEmptyString(trustedReview.reviewUrl)) {
    console.log(`review provenance: ${trustedReview.reviewUrl}`);
  } else {
    console.log(`review provenance: ${trustedReview.pullRequestUrl}`);
  }

  if (!authorMayWaive) {
    const pendingCheckFailures = checkResult.failures.filter((failure) =>
      isRetryableCheckFailure(failure.state),
    );
    if (pendingCheckFailures.length > 0) {
      for (const failure of pendingCheckFailures) {
        console.error(`BLOCKED required check: ${failure.detail}`);
      }
      throw new ReadinessError(
        `${pendingCheckFailures.length} required check(s) did not pass`,
        { retryable: true },
      );
    }
  }

  console.log('RELEASE READY');
}

try {
  main();
} catch (error) {
  console.error(`NOT RELEASE READY: ${error.message}`);
  console.error('See release-readiness.mjs --help for the evidence contract.');
  process.exitCode =
    error instanceof ReadinessError && error.retryable === true ? 2 : 1;
}
