#!/usr/bin/env node

import { spawnSync } from 'node:child_process';

import { isAcceptedApp, loadCheckRunApps, otherApps } from './ci/check-run-apps.mjs';
import { scrubGitEnv } from './lib/scrub-git-env.mjs';

const REQUIRED_CHECKS = ['CI gate', 'Release readiness · DevSecOps'];
const CANONICAL_REPOSITORY = 'mygogocash/gogocash-monorepo';

function usage() {
  console.log(`Usage: node scripts/release-readiness.mjs [options]

Required:
  --commit <sha>                 exact source commit being promoted

Optional:
  --repository <owner/name>      GitHub repository (normally derived from origin)
  --remote <name>                git remote used for repository discovery (default: origin)
  -h, --help                     show this message

GitHub checks and admin PR approval are resolved from GitHub for the
exact commit. Only check runs from the apps in .depot/check-run-apps.json
count, and every one of a required name must have passed; a list that is
missing, empty or unreadable is not ready. Trusted approval is an APPROVED review on the PR final head
from a collaborator with admin/maintain permission (author allowed).
If none exists and the PR author is admin/maintain, author attestation
passes (GitHub blocks self-approve). Failed/missing CI gate or DevSecOps
checks are waived the same way for an admin/maintain PR author (logged as
WAIVED). Non-admin authors still fail closed on check or approval gaps.`);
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
    env: scrubGitEnv(),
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

// filter=all and every page: a newer run of a name cannot hide an older one.
function loadGithubChecks(repository, commit) {
  const endpoint = `repos/${repository}/commits/${commit}/check-runs?filter=all&per_page=100`;
  const pages = loadGitHubJson(endpoint, 'GitHub check evidence', { paginate: true });
  if (
    !Array.isArray(pages) ||
    pages.length === 0 ||
    !pages.every((page) => Array.isArray(page?.check_runs) && Number.isSafeInteger(page?.total_count))
  ) {
    throw new Error('GitHub check evidence did not contain check_runs');
  }
  const checkRuns = pages.flatMap((page) => page.check_runs);
  if (checkRuns.length !== pages[0].total_count) {
    throw new Error(
      `GitHub check evidence held ${checkRuns.length} of the ${pages[0].total_count} check runs it counted`,
    );
  }
  return checkRuns;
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

// Only runs from `apps` count: a run from any other app reads as missing. Of
// those, the newest that did not pass is reported, else the newest.
function evaluateChecks(checkRuns, apps) {
  const failures = [];
  const selected = [];
  for (const requiredName of REQUIRED_CHECKS) {
    const named = checkRuns.filter(({ name }) =>
      checkMatchesRequired(name, requiredName),
    );
    const matchingChecks = named.filter((run) => isAcceptedApp(run, apps));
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
    const check =
      matchingChecks.find((run) => run.status !== 'completed' || run.conclusion !== 'success') ??
      matchingChecks[0];
    if (!check) {
      const others = named.length > 0 ? ` (${otherApps(named)})` : '';
      failures.push(`${requiredName}: missing${others}`);
      continue;
    }
    const state =
      check.status === 'completed' ? check.conclusion || 'no conclusion' : check.status;
    selected.push({ name: requiredName, state });
    if (check.status !== 'completed' || check.conclusion !== 'success') {
      failures.push(`${requiredName}: ${state}`);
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

  // This checkout's list; one that cannot be read or used is not ready.
  const apps = loadCheckRunApps();
  const checkRuns = loadGithubChecks(repository, options.commit);
  const checkResult = evaluateChecks(checkRuns, apps);
  for (const check of checkResult.selected) {
    console.log(`required check: ${check.name} -> ${check.state}`);
  }
  if (checkResult.failures.length > 0) {
    // Admin/maintain PR authors may waive red/missing CI + DevSecOps (same
    // class of unlock as admin-author approval attestation). The waiver is a
    // HUMAN override: it assumes someone read this output and chose to
    // proceed. --strict disables it for unattended callers — the automated
    // promote observed the waiver "readying" a commit whose required checks
    // were still QUEUED (2026-08-12), which would have promoted unproven
    // code. Unattended callers must poll until the checks genuinely pass.
    const pullRequest = options.strict
      ? null
      : loadPullRequest(repository, options.commit);
    const authorIsAdmin =
      pullRequest != null &&
      isElevatedRepoRole(
        loadCollaboratorPermission(repository, pullRequest.user.login),
      );
    if (authorIsAdmin) {
      for (const failure of checkResult.failures) {
        console.warn(`WAIVED required check: ${failure} (admin-author)`);
      }
    } else {
      for (const failure of checkResult.failures) {
        console.error(`BLOCKED required check: ${failure}`);
      }
      throw new Error(
        `${checkResult.failures.length} required check(s) did not pass`,
      );
    }
  }

  const trustedReview = validateTrustedReview(repository, options.commit);
  const trustSuffix =
    trustedReview.trustKind === 'admin-author' ? ' (admin-author)' : '';
  console.log(
    `trusted review: PR #${trustedReview.pullRequest}, ${trustedReview.authorId} -> ${trustedReview.reviewerId}${trustSuffix}`,
  );
  console.log(`reviewed PR head: ${trustedReview.reviewedHeadSha}`);
  if (isNonEmptyString(trustedReview.reviewUrl)) {
    console.log(`review provenance: ${trustedReview.reviewUrl}`);
  } else {
    console.log(`review provenance: ${trustedReview.pullRequestUrl}`);
  }
  console.log('RELEASE READY');
}

try {
  main();
} catch (error) {
  console.error(`NOT RELEASE READY: ${error.message}`);
  console.error('See release-readiness.mjs --help for the evidence contract.');
  process.exitCode = 1;
}
