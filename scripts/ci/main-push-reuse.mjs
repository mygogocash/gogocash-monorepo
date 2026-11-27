#!/usr/bin/env node
// Identical-tree main push reuse (#7020 cut 2, commit B).
//
// On a push to main, ci.yml's `Detect changed areas` job runs this before any
// other job. It answers reuse=true only when the pull request that GitHub says
// introduced the pushed commit had its last ci.yml run pass CI gate on a merge
// commit with this commit's tree and first parent, and that run started at
// most 24 hours before this lookup. That run then tested exactly this tree on
// exactly this base, after the clean install every ci.yml pull request run
// makes (commit A). So every other ci.yml job but the cache writer skips, and
// CI gate passes, naming the reused run. Any other answer (no pull request or
// several, no run, a failed, cancelled or unfinished run, a run that did not
// record a clean install, a run that started more than 24 hours before, another
// tree, a moved main, an API error, a timeout, an unreadable reply) is
// reuse=false: every job runs, as before this change.
//
// Where each fact comes from:
// - the pull request: GET commits/<sha>/pulls, GitHub's own association. Never
//   the commit subject: a pull request's title is its author's text.
// - its last CI run: the check runs that one of the accepted apps in
//   .depot/check-run-apps.json (Depot's Depot Checks apps) posted on the pull
//   request's head commit, all of them (filter=all). Depot posts a pull
//   request run's check runs there, not on the merge commit the run tested
//   (measured on #7029: none on its merge commit 476a35055a). Another app's
//   check run, Depot Code Access (219785) included, whose token every job
//   holds, or one from a second Depot workflow that calls itself CI (a depot
//   ci run trial does), is never read as this run. Every CI gate run on the
//   head must have passed, not only the newest.
// - the merge commit that run tested: the line CI gate writes into its job
//   summary on a pull request run, which Depot copies into that check run's
//   output. The line names github.sha, the merge commit, and says the jobs
//   installed from a clean tree; a run from before this change has no line.
// - when that run started: the earliest started_at of its CI check runs, which
//   Depot sets on each one, a skipped job's included. Whoever posts a check
//   run sets it, so it bounds the age of an honest run, nothing more.
// - that merge commit's tree and parents: GET git/commits/<merge commit>.
//   refs/pull/<n>/merge is gone once a pull request merges; the commit stays.
// - the pushed commit's tree and parents: the local checkout (fetch-depth 2).
//
// Dependency-free: Node built-ins and the job's own token only. It never prints
// the token, and it exits 0 whatever happens; the workflow step also has
// continue-on-error, so a crash leaves reuse unset and every job runs.
import { appendFileSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { scrubGitEnv } from '../lib/scrub-git-env.mjs';
import { CHECK_RUN_APPS_FILE, CheckRunAppsError, isAcceptedApp, loadCheckRunApps, otherApps } from './check-run-apps.mjs';

const CI_CHECK_PREFIX = 'CI / ';
const CI_GATE_CHECK = 'CI / CI gate';
const SHA = /^[0-9a-f]{40}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DEPOT_WORKFLOW_URL = /^\/orgs\/[a-z0-9]+\/workflows\/([a-z0-9]+)$/;
const MAX_CHECK_RUN_PAGES = 10;
// A reused run started at most this long before the lookup (#7020 cut 4's rule
// 4), so a quiet spell on main never reuses a day-old result.
const MAX_RUN_AGE_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 20_000;
const LOOKUP_TIMEOUT_MS = 90_000;

/** The line CI gate writes on a pull request run, for the merge commit it tested. */
export const testedCommitLine = (sha) => `Tested commit ${sha}, installed from a clean tree.`;
const TESTED_LINE = /^Tested commit ([0-9a-f]{40}), installed from a clean tree\.$/gm;

/** The merge commit a CI gate summary names, or null unless it names exactly one. */
export function parseTestedCommit(summary) {
  if (typeof summary !== 'string') return null;
  const found = [...summary.matchAll(TESTED_LINE)].map((match) => match[1]);
  return found.length === 1 ? found[0] : null;
}

// A value from an API reply, made safe to quote in a log line or a summary.
const quote = (value) => JSON.stringify(String(value).replace(/[^\w .:/#()·+-]/g, '?').slice(0, 80));

/** Why this run may not reuse anything, from the event and the checkout alone; null when it may. */
function checkPush({ event, ref, repo, sha, before, local }) {
  if (event !== 'push') return `the event is ${quote(event)}, not a push`;
  if (ref !== 'refs/heads/main') return `the ref is ${quote(ref)}, not main`;
  if (!REPO.test(repo ?? '')) return 'no readable repository name';
  if (!SHA.test(sha ?? '')) return 'no readable pushed commit';
  if (local?.head !== sha) return 'the checkout is not the pushed commit';
  if (!SHA.test(local?.tree ?? '')) return "no readable tree for the pushed commit";
  if (!Array.isArray(local?.parents) || local.parents.length === 0 || !local.parents.every((p) => SHA.test(p))) {
    return 'no readable parent for the pushed commit';
  }
  // The paths filter of this run diffs the push's before..after. Only a push
  // of one commit on top of main diffs exactly the commit's first parent.
  if (before !== local.parents[0]) return 'the push did not add exactly one commit on top of main';
  return null;
}

/** The one merged pull request GitHub says introduced `sha`, or why there is none. */
function pickPullRequest(pulls, { repo, sha }) {
  if (!Array.isArray(pulls)) return { reason: 'GitHub sent no pull request list' };
  if (pulls.length === 0) return { reason: 'no pull request introduced this commit' };
  if (pulls.length > 1) return { reason: `${pulls.length} pull requests are associated with this commit` };
  const [pr] = pulls;
  if (!Number.isSafeInteger(pr?.number) || pr.number <= 0) return { reason: 'the pull request has no number' };
  if (pr.state !== 'closed' || typeof pr.merged_at !== 'string' || pr.merged_at === '') {
    return { reason: `pull request #${pr.number} is not merged` };
  }
  if (pr.merge_commit_sha !== sha) return { reason: `pull request #${pr.number} did not merge as this commit` };
  if (pr.base?.ref !== 'main' || pr.base?.repo?.full_name !== repo) {
    return { reason: `pull request #${pr.number} was not merged into this repository's main` };
  }
  if (!SHA.test(pr.head?.sha ?? '')) return { reason: `pull request #${pr.number} has no readable head commit` };
  return { pr: { number: pr.number, head: pr.head.sha } };
}

const depotWorkflowOf = (checkRun) => {
  try {
    const url = new URL(checkRun.details_url);
    if (url.protocol !== 'https:' || url.hostname !== 'depot.dev') return null;
    return DEPOT_WORKFLOW_URL.exec(url.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
};

/**
 * The CI gate of the last ci.yml run on the pull request's head, and the merge
 * commit it names, or why there is none. `checkRuns` is every check run on
 * that head commit; `now` is when the lookup runs, in milliseconds; `apps` is
 * the accepted app list.
 */
function pickCiGate(checkRuns, { headSha, now, apps }) {
  if (!Array.isArray(checkRuns)) return { reason: 'GitHub sent no check run list' };
  const named = checkRuns.filter((run) => typeof run?.name === 'string' && run.name.startsWith(CI_CHECK_PREFIX));
  const ci = named.filter((run) => isAcceptedApp(run, apps));
  if (ci.length === 0) {
    const others = named.length > 0 ? ` (${otherApps(named)})` : '';
    return { reason: `no CI check run from an accepted app on the pull request head${others}` };
  }
  if (!ci.every((run) => Number.isSafeInteger(run.id) && run.id > 0)) return { reason: 'a CI check run has no readable id' };
  if (!ci.every((run) => run.head_sha === headSha)) return { reason: 'a CI check run is for another commit' };
  // One Depot workflow: the pull request's own ci.yml run. Two mean a second
  // run on this head, or a second workflow that calls itself CI.
  const workflows = new Set(ci.map(depotWorkflowOf));
  if (workflows.has(null)) return { reason: 'a CI check run names no Depot workflow' };
  if (workflows.size !== 1) return { reason: `${workflows.size} Depot workflows posted CI check runs on the pull request head` };
  // GitHub numbers check runs in the order they are made, and Depot makes CI
  // gate's after every job it needs. So the newest CI check run is CI gate,
  // unless a job started after the last CI gate.
  const last = ci.reduce((newest, run) => (run.id > newest.id ? run : newest));
  if (last.name !== CI_GATE_CHECK) return { reason: `the newest CI check run is ${quote(last.name)}, not CI gate` };
  if (last.status !== 'completed') return { reason: `CI gate is ${quote(last.status)}, not completed` };
  if (last.conclusion !== 'success') return { reason: `CI gate concluded ${quote(last.conclusion)}, not success` };
  // A re-run does not hide an earlier CI gate that failed or never finished.
  const earlier = ci.find((run) => run.name === CI_GATE_CHECK && (run.status !== 'completed' || run.conclusion !== 'success'));
  if (earlier) {
    const state = earlier.status === 'completed' ? earlier.conclusion : earlier.status;
    return { reason: `an earlier CI gate on the pull request head is ${quote(state)}, not success` };
  }
  const mergeCommit = parseTestedCommit(last.output?.summary);
  if (!mergeCommit) return { reason: 'CI gate names no merge commit tested after a clean install' };
  if (typeof last.html_url !== 'string' || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/runs\/\d+$/.test(last.html_url)) {
    return { reason: 'CI gate has no readable check run link' };
  }
  // The run is recent: it started, when its first CI check run did, at most 24
  // hours before the lookup. A start that cannot be read is not recent, and
  // the comparison is written so that a time that is not a number fails it.
  const starts = ci.map((run) => Date.parse(run.started_at));
  if (!starts.every(Number.isFinite)) return { reason: 'a CI check run has no readable start time' };
  const startedAt = Math.min(...starts);
  if (!(now - startedAt <= MAX_RUN_AGE_MS)) {
    return { reason: `the CI run started at ${new Date(startedAt).toISOString()}, more than 24 hours before the lookup` };
  }
  return { gate: { id: last.id, url: last.html_url }, mergeCommit };
}

/** Why the merge commit is not this push's tree on this push's base, or null when it is. */
function checkMergeCommit(commit, { mergeCommit, tree, parent, headSha }) {
  if (commit?.sha !== mergeCommit) return 'GitHub sent another commit for the merge commit';
  const parents = Array.isArray(commit.parents) ? commit.parents.map((p) => p?.sha) : [];
  if (parents.length !== 2) return 'the tested commit is not a merge of two commits';
  if (parents[1] !== headSha) return "the tested merge commit does not merge the pull request's head";
  if (parents[0] !== parent) return 'main moved: the tested merge commit has another first parent';
  if (commit.tree?.sha !== tree) return 'the tested merge commit has another tree';
  return null;
}

/**
 * The whole lookup. `git(args)` returns a git command's output; `getJson(path)`
 * returns GitHub's parsed reply for an API path, or throws; `now` is when the
 * lookup runs, in milliseconds; `apps` is the accepted app list
 * (loadCheckRunApps). Without a list nothing is reused.
 */
export async function lookup({ env, git, getJson, now = Date.now(), apps }) {
  const fail = (reason) => ({ reuse: false, reason });
  if (!Array.isArray(apps) || apps.length === 0) return fail('no accepted check-run app list');
  try {
    let local;
    try {
      const [head, ...parents] = git(['rev-list', '--parents', '-n', '1', 'HEAD']).split(/\s+/).filter(Boolean);
      local = { head, parents, tree: git(['rev-parse', 'HEAD^{tree}']) };
    } catch {
      return fail('git could not read the checkout');
    }
    const repo = env.REPO;
    const sha = env.SHA;
    const pushed = checkPush({ event: env.EVENT, ref: env.REF, repo, sha, before: env.BEFORE, local });
    if (pushed) return fail(pushed);

    const { pr, reason: noPr } = pickPullRequest(await getJson(`repos/${repo}/commits/${sha}/pulls?per_page=100`), {
      repo,
      sha,
    });
    if (noPr) return fail(noPr);

    const checkRuns = [];
    let total;
    for (let page = 1; total === undefined || checkRuns.length < total; page += 1) {
      if (page > MAX_CHECK_RUN_PAGES) return fail('the pull request head has more check runs than the lookup reads');
      const reply = await getJson(`repos/${repo}/commits/${pr.head}/check-runs?filter=all&per_page=100&page=${page}`);
      if (!Number.isSafeInteger(reply?.total_count) || !Array.isArray(reply?.check_runs)) {
        return fail('GitHub sent an unreadable check run page');
      }
      if (total !== undefined && reply.total_count !== total) return fail('the check runs changed while they were read');
      total = reply.total_count;
      if (reply.check_runs.length === 0 && checkRuns.length < total) return fail('GitHub sent fewer check runs than it counted');
      checkRuns.push(...reply.check_runs);
    }
    const { gate, mergeCommit, reason: noGate } = pickCiGate(checkRuns, { headSha: pr.head, now, apps });
    if (noGate) return fail(`pull request #${pr.number}: ${noGate}`);

    const merge = await getJson(`repos/${repo}/git/commits/${mergeCommit}`);
    const differs = checkMergeCommit(merge, {
      mergeCommit,
      tree: local.tree,
      parent: local.parents[0],
      headSha: pr.head,
    });
    if (differs) return fail(`pull request #${pr.number}: ${differs}`);

    return {
      reuse: true,
      pr: pr.number,
      checkRun: gate.url,
      mergeCommit,
      tree: local.tree,
      parent: local.parents[0],
    };
  } catch (error) {
    return fail(`the lookup failed: ${error instanceof LookupError ? error.message : 'an unexpected error'}`);
  }
}

/** An error whose message is safe to print: it names a path and a status, never a token. */
export class LookupError extends Error {}

/** GitHub's REST API with the job's token, a per-request timeout and an overall deadline. */
export function githubGetJson({ token, apiUrl = 'https://api.github.com', fetchImpl = fetch, deadline }) {
  const base = new URL(apiUrl);
  if (base.protocol !== 'https:') throw new LookupError('the GitHub API address is not https');
  if (typeof token !== 'string' || token === '') throw new LookupError('no GitHub token');
  return async (path) => {
    const label = path.replace(/\?.*$/, '');
    let response;
    try {
      response = await fetchImpl(`${base.origin}/${path}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'gogocash-ci-main-push-reuse',
        },
        signal: AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...(deadline ? [deadline] : [])]),
        redirect: 'error',
      });
    } catch {
      throw new LookupError(`no answer from GitHub for ${label} (network error or timeout)`);
    }
    if (!response.ok) throw new LookupError(`GitHub answered ${response.status} for ${label}`);
    try {
      return JSON.parse(await response.text());
    } catch {
      throw new LookupError(`GitHub sent unreadable JSON for ${label}`);
    }
  };
}

// git with no inherited GIT_* variable, as every git spawn in this repository
// (scripts/scrub-git-env.test.mjs).
const runGit = (args) => {
  const result = spawnSync('git', args, { encoding: 'utf8', env: scrubGitEnv() });
  if (result.status !== 0) throw new LookupError(`git ${args[0]} failed`);
  return result.stdout.trim();
};

/** The job summary and step outputs for a lookup result. Only reuse=true carries details. */
function report(result) {
  if (result.reuse) {
    const summary = [
      `### Reused pull request #${result.pr}'s CI result`,
      '',
      `Its last CI run passed CI gate on merge commit ${result.mergeCommit} (${result.checkRun}), after a clean install.`,
      `That merge commit has this commit's tree ${result.tree} and first parent ${result.parent}, so the run tested exactly this tree on exactly this base.`,
      "Every other ci.yml job but the cache writer skips, and CI gate names the reused run.",
    ].join('\n');
    // reuse=true is the last line written: nothing else is read without it.
    const outputs = [
      `pr=${result.pr}`,
      `check-run=${result.checkRun}`,
      `merge-commit=${result.mergeCommit}`,
      `tree=${result.tree}`,
      `parent=${result.parent}`,
      'reuse=true',
    ];
    return { summary, outputs, log: `reuse: pull request #${result.pr}, merge commit ${result.mergeCommit}` };
  }
  const reason = String(result.reason).replace(/[\r\n]+/g, ' ');
  return {
    summary: ['### Every ci.yml job runs', '', `No reuse: ${reason}.`].join('\n'),
    outputs: ['reuse=false'],
    log: `no reuse: ${reason}`,
  };
}

/**
 * The ci.yml step. `deps` stands in for fetch, git, the log, the clock and the
 * list file in tests; the step reads the list from its checkout of the pushed
 * commit.
 */
export async function main(
  env = process.env,
  { fetchImpl = fetch, git = runGit, log = console.log, now = Date.now(), appsFile = CHECK_RUN_APPS_FILE } = {},
) {
  let result;
  try {
    const apps = loadCheckRunApps(appsFile);
    const deadline = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
    const getJson = githubGetJson({ token: env.GH_TOKEN, apiUrl: env.GITHUB_API_URL || undefined, fetchImpl, deadline });
    result = await lookup({ env, git, getJson, now, apps });
  } catch (error) {
    const known = error instanceof LookupError || error instanceof CheckRunAppsError;
    result = { reuse: false, reason: `the lookup failed: ${known ? error.message : 'an unexpected error'}` };
  }
  const { summary, outputs, log: line } = report(result);
  log(line);
  try {
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  } catch {
    log('could not write the job summary');
  }
  try {
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${outputs.join('\n')}\n`);
  } catch {
    log('could not write the step outputs, so nothing is reused');
  }
  return result;
}

// Run directly (the ci.yml step), not when a test imports it. realpath, so a
// checkout reached through a symbolic link still runs the lookup.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await main();
}
