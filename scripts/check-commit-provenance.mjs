#!/usr/bin/env node
/**
 * check-commit-provenance — fail when a release lane moves in a way no merge
 * or promotion can produce.
 *
 * WHY. In #2785 the lanes were rewritten by force-push four times (2026-06-21,
 * 09-09, 09-10, 09-20). Each time GitHub's real, signed merge commit on `main`
 * was replaced by a locally made, UNSIGNED copy that differed from it only in
 * one build config file carrying an obfuscated payload; `preview` and
 * `production` were rewritten within seconds. Branch protection would have
 * refused those pushes, but it is unavailable to a private repository on the
 * org's Free plan, so this check is the tripwire instead: it cannot stop a
 * push, but it turns the lane's `Release readiness · DevSecOps` check red on
 * the forged commit, which blocks promotion and makes the rewrite visible.
 *
 * INVARIANTS.
 *   main                 moves forward only (never force-pushed), and every
 *                        commit that lands on it is verified by GitHub —
 *                        GitHub's own merge/squash commits always are.
 *   preview, production  only ever point at a commit that is on main (they
 *                        are fast-forward promotions of it). A lane reset to
 *                        an older main commit is allowed; anything else —
 *                        including a commit rewritten to look like one — is not.
 *
 * MODES (environment, so workflow expressions never reach a shell):
 *   PROVENANCE_EVENT=push     PROVENANCE_REF, PROVENANCE_BEFORE,
 *                             PROVENANCE_AFTER, PROVENANCE_FORCED
 *   PROVENANCE_EVENT=schedule|workflow_dispatch
 *                             check every lane tip, plus the last week of
 *                             force pushes GitHub recorded against the lanes
 *   anything else (e.g. pull_request) — nothing to check; exits 0 and says so.
 * Needs GITHUB_REPOSITORY and GH_TOKEN (contents: read is enough).
 *
 * Exit 0 clean, 1 violation, 2 could not verify (fails closed).
 */
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const LANES = ["main", "preview", "production"];
const ZERO_SHA = /^0+$/;
/** GitHub's compare API returns at most this many commits. */
const COMPARE_LIMIT = 250;

const short = (sha) => String(sha).slice(0, 10);
const who = (c) => `${c.committerName ?? "?"} <${c.committerEmail ?? "?"}>`;

/** Is `sha` on main? (compare base=sha head=main: main is ahead of or equal to it) */
async function onMain(api, sha) {
  const { status } = await api.compare(sha, "main");
  return status === "ahead" || status === "identical";
}

/**
 * The commits that became main's tip, newest first: follow first parents from
 * `after` through the pushed range. A merge-commit merge brings the PR's own
 * (usually unsigned) commits in through its second parent; those were never
 * main's tip and GitHub vouches for them by signing the merge itself.
 */
function firstParentChain(after, commits) {
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const chain = [];
  for (let sha = after; bySha.has(sha); sha = bySha.get(sha).parents?.[0]) {
    chain.push(bySha.get(sha));
    if (chain.length > commits.length) break; // malformed history: never loop
  }
  return chain;
}

function unverified(commit) {
  return (
    `unverified commit ${short(commit.sha)} (committer ${who(commit)}, ` +
    `verification: ${commit.reason ?? "unknown"}). Commits on the release ` +
    "lanes are GitHub merge commits, which GitHub always signs; an unsigned " +
    "one was made on a machine, not by a merge."
  );
}

/** Evaluate one push to a branch. `api` is injected so tests need no network. */
export async function evaluatePush({ ref, before, after, forced }, api) {
  const violations = [];
  const notes = [];
  const lane = String(ref ?? "").replace(/^refs\/heads\//, "");

  if (!LANES.includes(lane)) {
    notes.push(`${ref || "(no ref)"} is not a release lane — nothing to check.`);
    return { violations, notes };
  }
  if (!after || ZERO_SHA.test(after)) {
    violations.push(`${lane} was deleted (after=${after || "empty"}).`);
    return { violations, notes };
  }

  // New commits this push introduced, and whether it was a fast-forward.
  let fastForward = forced !== true;
  let introduced = [];
  let truncated = false;
  if (before && !ZERO_SHA.test(before)) {
    const cmp = await api.compare(before, after);
    if (cmp.status === "diverged" || cmp.status === "behind") fastForward = false;
    if (cmp.status === "ahead" || cmp.status === "diverged") {
      introduced = firstParentChain(after, cmp.commits);
      truncated = cmp.totalCommits > cmp.commits.length;
    }
  } else {
    notes.push(`no previous tip for ${lane} (new branch, or the event omitted it); checking the tip only.`);
  }

  const tip = await api.commit(after);
  if (!introduced.some((c) => c.sha === tip.sha)) introduced = [...introduced, tip];

  if (lane === "main") {
    if (!fastForward) {
      violations.push(
        `main was force-pushed ${short(before)} → ${short(after)}. main only ` +
          "ever moves forward by merge; a rewrite of main is how #2785's " +
          "payload replaced GitHub's real merge commits.",
      );
    }
    for (const commit of introduced) {
      if (!commit.verified) violations.push(unverified(commit));
    }
    if (truncated) {
      violations.push(
        `main moved by more commits in one push than GitHub's compare API ` +
          `lists (${COMPARE_LIMIT}), so they cannot all be verified.`,
      );
    }
  } else {
    // A lane only ever points at a main commit, whose own push was checked
    // on main; the tip is what matters here, however far the lane moved.
    // Verified first: #2785's forged tips later became ancestors of main
    // through a lane-reconcile merge, so "on main" alone cannot vouch for one.
    if (!tip.verified) {
      violations.push(unverified(tip));
    } else if (!(await onMain(api, after))) {
      violations.push(
        `${lane} now points at ${short(after)}, which is not a commit on main ` +
          `(committer ${who(tip)}). Lanes only ever hold promoted main commits.`,
      );
    } else if (!fastForward) {
      notes.push(`${lane} was reset to ${short(after)}, a verified commit on main — allowed (lane reconcile).`);
    }
  }
  return { violations, notes };
}

/** Evaluate every lane tip and the last week of recorded force pushes. */
export async function evaluateLanes(api) {
  const violations = [];
  const notes = [];

  for (const lane of LANES) {
    const tip = await api.commit(lane);
    if (!tip.verified) violations.push(`${lane} tip: ${unverified(tip)}`);
    if (lane !== "main" && !(await onMain(api, tip.sha))) {
      violations.push(`${lane} tip ${short(tip.sha)} is not a commit on main.`);
    }
  }

  let pushes;
  try {
    pushes = await api.forcePushes();
  } catch (error) {
    notes.push(`could not read the repository activity log (${error.message}); lane tips were still checked.`);
    return { violations, notes, warn: true };
  }
  for (const push of pushes) {
    const lane = String(push.ref).replace(/^refs\/heads\//, "");
    if (!LANES.includes(lane)) continue;
    if (lane === "main") {
      violations.push(
        `main was force-pushed by ${push.actor} at ${push.timestamp} ` +
          `(${short(push.before)} → ${short(push.after)}).`,
      );
    } else {
      const target = await api.commit(push.after);
      if (!target.verified || !(await onMain(api, push.after))) {
        violations.push(
          `${lane} was force-pushed by ${push.actor} at ${push.timestamp} to ` +
            `${short(push.after)}, which is not a verified commit on main.`,
        );
      }
    }
  }
  return { violations, notes };
}

/** Bounded attempts for transient GitHub API failures (G2). */
export const GITHUB_API_MAX_ATTEMPTS = 4;
/** Hard ceiling for a single backoff sleep — never honour multi-minute Retry-After. */
export const GITHUB_API_MAX_RETRY_DELAY_MS = 5_000;
/**
 * Wall-clock budget for one `get()` including sleeps. Provenance runs under a
 * 5-minute job timeout; this keeps a flake from eating the whole job.
 */
export const GITHUB_API_RETRY_BUDGET_MS = 30_000;
/** Per-request fetch abort — hung sockets must not sit until the job times out. */
export const GITHUB_API_FETCH_TIMEOUT_MS = 10_000;

/**
 * Retry only transport / rate-limit failures. Never retry 404/422 or a
 * successful verification payload — those are real answers.
 */
export function isRetryableGithubStatus(status, bodyText = "") {
  if (status === 429) return true;
  if (status >= 500 && status <= 599) return true;
  if (status === 403) {
    const lower = String(bodyText).toLowerCase();
    return lower.includes("rate limit") || lower.includes("secondary rate");
  }
  return false;
}

export function isRateLimitStatus(status, bodyText = "") {
  if (status === 429) return true;
  if (status === 403) {
    const lower = String(bodyText).toLowerCase();
    return lower.includes("rate limit") || lower.includes("secondary rate");
  }
  return false;
}

/**
 * Delay before the next attempt. Rate-limit headers are only consulted for
 * 429 / rate-limit 403 — GitHub attaches `x-ratelimit-reset` to nearly every
 * response (including 5xx), and treating that hour-window timestamp as a sleep
 * made provenance sit until the 5-minute job timeout cancelled it (main SHAs
 * 633b97a / fe8ef74 / ef1b432 / 2c0c605 on 2026-11-01).
 *
 * Every computed delay is capped at GITHUB_API_MAX_RETRY_DELAY_MS.
 */
export function parseRetryAfterMs(response, attempt, { status = 0, bodyText = "", nowMs = Date.now() } = {}) {
  let delay = null;
  const rateLimited = isRateLimitStatus(status, bodyText);

  if (rateLimited) {
    const retryAfter = response?.headers?.get?.("retry-after");
    if (retryAfter) {
      const asInt = Number(retryAfter);
      if (Number.isFinite(asInt) && asInt >= 0) delay = asInt * 1000;
      else {
        const asDate = Date.parse(retryAfter);
        if (!Number.isNaN(asDate)) delay = Math.max(0, asDate - nowMs);
      }
    }
    if (delay === null) {
      const reset = response?.headers?.get?.("x-ratelimit-reset");
      if (reset) {
        const resetSec = Number(reset);
        if (Number.isFinite(resetSec) && resetSec > 0) {
          delay = Math.max(0, resetSec * 1000 - nowMs);
        }
      }
    }
  }

  if (delay === null) {
    // Exponential backoff with light jitter: ~250ms, ~500ms, ~1s, …
    const base = 250 * 2 ** (attempt - 1);
    const jitter = Math.floor(Math.random() * 50);
    delay = base + jitter;
  }

  return Math.min(delay, GITHUB_API_MAX_RETRY_DELAY_MS);
}

export class GithubApiError extends Error {
  constructor(message, { method, path, status } = {}) {
    super(message);
    this.name = "GithubApiError";
    this.method = method;
    this.path = path;
    this.status = status;
  }
}

/**
 * Minimal GitHub REST client over fetch.
 * Retries network errors, 5xx, 429, and rate-limit 403 with backoff.
 * Still throws (fail closed) when verification cannot complete.
 *
 * Sleeps and attempts share a wall-clock budget so a transient flake cannot
 * outlast the provenance job's timeout. Non-retryable statuses fail immediately.
 */
export function githubApi({
  repository,
  token,
  fetchImpl = fetch,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  maxAttempts = GITHUB_API_MAX_ATTEMPTS,
  retryBudgetMs = GITHUB_API_RETRY_BUDGET_MS,
  fetchTimeoutMs = GITHUB_API_FETCH_TIMEOUT_MS,
  nowImpl = () => Date.now(),
}) {
  const get = async (path) => {
    const method = "GET";
    let lastError;
    const startedAt = nowImpl();
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const elapsed = nowImpl() - startedAt;
      if (elapsed >= retryBudgetMs) {
        throw (
          lastError ??
          new GithubApiError(`GET ${path} → retry budget exhausted (${retryBudgetMs}ms)`, {
            method,
            path,
            status: 0,
          })
        );
      }

      let response;
      let timeoutId;
      try {
        const headers = {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "x-github-api-version": "2022-11-28",
          "user-agent": "gogocash-commit-provenance",
        };
        const init = { headers };
        if (fetchTimeoutMs > 0 && typeof AbortController === "function") {
          const controller = new AbortController();
          timeoutId = setTimeout(() => controller.abort(), fetchTimeoutMs);
          init.signal = controller.signal;
        }
        response = await fetchImpl(`https://api.github.com/repos/${repository}/${path}`, init);
      } catch (error) {
        const aborted = error?.name === "AbortError";
        lastError = new GithubApiError(
          aborted
            ? `GET ${path} → fetch timeout after ${fetchTimeoutMs}ms`
            : `GET ${path} → network error (${error?.message ?? error})`,
          { method, path, status: 0 },
        );
        if (attempt >= maxAttempts) throw lastError;
        const delay = parseRetryAfterMs(null, attempt, { status: 0, nowMs: nowImpl() });
        const remaining = retryBudgetMs - (nowImpl() - startedAt);
        if (remaining <= 0) throw lastError;
        console.error(
          `check-commit-provenance: retry ${attempt}/${maxAttempts} after ${lastError.message}; sleeping ${Math.min(delay, remaining)}ms`,
        );
        await sleepImpl(Math.min(delay, remaining));
        continue;
      } finally {
        if (timeoutId !== undefined) clearTimeout(timeoutId);
      }

      if (response.ok) return response.json();

      const status = response.status;
      let bodyText = "";
      try {
        bodyText = await response.text();
      } catch {
        bodyText = "";
      }

      lastError = new GithubApiError(`GET ${path} → HTTP ${status}`, {
        method,
        path,
        status,
      });

      const retryable = isRetryableGithubStatus(status, bodyText);
      // Fail fast on real client / auth answers — never burn the retry budget.
      if (!retryable || attempt >= maxAttempts) throw lastError;

      const delay = parseRetryAfterMs(response, attempt, {
        status,
        bodyText,
        nowMs: nowImpl(),
      });
      const remaining = retryBudgetMs - (nowImpl() - startedAt);
      if (remaining <= 0) throw lastError;
      console.error(
        `check-commit-provenance: retry ${attempt}/${maxAttempts} after HTTP ${status}; sleeping ${Math.min(delay, remaining)}ms`,
      );
      await sleepImpl(Math.min(delay, remaining));
    }
    throw lastError ?? new GithubApiError(`GET ${path} → HTTP unknown`, { method, path });
  };
  const toCommit = (c) => ({
    sha: c.sha,
    verified: c.commit?.verification?.verified === true,
    reason: c.commit?.verification?.reason,
    committerName: c.commit?.committer?.name,
    committerEmail: c.commit?.committer?.email,
    parents: (c.parents ?? []).map((p) => p.sha),
  });
  return {
    async commit(ref) {
      return toCommit(await get(`commits/${encodeURIComponent(ref)}`));
    },
    async compare(base, head) {
      const body = await get(
        `compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?per_page=${COMPARE_LIMIT}`,
      );
      return {
        status: body.status,
        totalCommits: body.total_commits,
        commits: (body.commits ?? []).map(toCommit),
      };
    },
    async forcePushes() {
      const body = await get("activity?activity_type=force_push&time_period=week&per_page=100");
      return body.map((a) => ({
        ref: a.ref,
        before: a.before,
        after: a.after,
        actor: a.actor?.login ?? "unknown",
        timestamp: a.timestamp,
      }));
    },
  };
}

function summarize(title, { violations, notes }) {
  const lines = [`### ${title}`, ""];
  if (violations.length === 0) lines.push("No provenance violations.");
  for (const v of violations) lines.push(`- ❌ ${v}`);
  for (const n of notes) lines.push(`- ${n}`);
  return `${lines.join("\n")}\n`;
}

async function main(env = process.env) {
  const event = env.PROVENANCE_EVENT ?? "";
  if (!["push", "schedule", "workflow_dispatch"].includes(event)) {
    console.log(`check-commit-provenance: ${event || "(no event)"} is not a lane push or scheduled audit — nothing to check.`);
    return 0;
  }
  if (!env.GITHUB_REPOSITORY || !env.GH_TOKEN) {
    console.error("check-commit-provenance: GITHUB_REPOSITORY and GH_TOKEN are required; refusing to report a pass it could not check.");
    return 2;
  }

  const api = githubApi({ repository: env.GITHUB_REPOSITORY, token: env.GH_TOKEN });
  let result;
  let title;
  try {
    if (event === "push") {
      title = `Commit provenance · ${env.PROVENANCE_REF}`;
      result = await evaluatePush(
        {
          ref: env.PROVENANCE_REF,
          before: env.PROVENANCE_BEFORE,
          after: env.PROVENANCE_AFTER,
          forced: env.PROVENANCE_FORCED === "true",
        },
        api,
      );
    } else {
      title = "Commit provenance · lane audit";
      result = await evaluateLanes(api);
    }
  } catch (error) {
    const method = error?.method ?? "GET";
    const path = error?.path ?? "(unknown path)";
    const status = error?.status ?? "unknown";
    console.error(
      `::error title=Commit provenance::could not verify (${method} ${path} → HTTP ${status}): ${error.message}`,
    );
    console.error(`check-commit-provenance: could not verify provenance: ${error.message}`);
    return 2;
  }

  for (const v of result.violations) console.log(`::error title=Commit provenance::${v}`);
  for (const n of result.notes) console.log(`${result.warn ? "::warning::" : ""}${n}`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summarize(title, result));

  if (result.violations.length > 0) {
    console.log(
      `\ncheck-commit-provenance: ${result.violations.length} violation(s). ` +
        "Treat a rewritten lane as a compromise (#2785): do not build or " +
        "promote this commit, and find the machine or token that pushed it.",
    );
    return 1;
  }
  console.log("check-commit-provenance: clean.");
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main();
}
