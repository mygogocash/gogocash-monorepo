// Contract for check-commit-provenance.mjs (#2785).
//
// Four times between June and September 2026 the release lanes were rewritten
// by force-push: GitHub's signed merge commit on main was replaced by an
// unsigned local copy carrying an obfuscated build-config payload, and preview
// and production followed within seconds. Branch protection is unavailable on
// the org's Free plan, so this check is the tripwire. The fixtures below mirror
// the real incident's shapes (SHAs shortened for readability).
//
// Every test injects a fake GitHub API; the CLI tests at the end cover the
// fail-closed paths that need no network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  evaluateLanes,
  evaluatePush,
  githubApi,
  GITHUB_API_MAX_RETRY_DELAY_MS,
  GITHUB_API_RETRY_BUDGET_MS,
  isRateLimitStatus,
  parseRetryAfterMs,
} from "./check-commit-provenance.mjs";

/** Tiny Response-like stand-in for githubApi's fetchImpl. */
function fakeResponse(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
        return key === undefined ? null : String(headers[key]);
      },
    },
    async json() {
      return typeof body === "function" ? body() : body;
    },
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body ?? {});
    },
  };
}

const verifiedCommitPayload = (sha = "abc123def0") => ({
  sha,
  commit: {
    verification: { verified: true, reason: "valid" },
    committer: { name: "GitHub", email: "noreply@github.com" },
  },
  parents: [],
});

const unverifiedCommitPayload = (sha = "deadbeef01") => ({
  sha,
  commit: {
    verification: { verified: false, reason: "unsigned" },
    committer: { name: "forger", email: "forger@example.invalid" },
  },
  parents: [],
});

const script = fileURLToPath(new URL("./check-commit-provenance.mjs", import.meta.url));

const GITHUB = { committerName: "GitHub", committerEmail: "noreply@github.com" };
const merge = (sha) => ({ sha, verified: true, reason: "valid", ...GITHUB });
const forged = (sha) => ({
  sha,
  verified: false,
  reason: "unsigned",
  committerName: "ladykirsah",
  committerEmail: "forger@example.invalid",
});

/**
 * A fake API over a tiny history. `mainHistory` lists the commits reachable
 * from main; `compares` maps "base...head" to a compare result.
 */
function fakeApi({ commits, mainHistory = [], compares = {}, lanes = {}, forcePushes = [] }) {
  return {
    async commit(ref) {
      const sha = lanes[ref] ?? ref;
      const found = commits[sha];
      if (!found) throw new Error(`GET commits/${ref} → HTTP 404`);
      return found;
    },
    async compare(base, head) {
      const key = `${base}...${head}`;
      if (compares[key]) return compares[key];
      if (head === "main") {
        return { status: mainHistory.includes(base) ? "ahead" : "diverged", totalCommits: 0, commits: [] };
      }
      throw new Error(`GET compare/${key} → HTTP 404`);
    },
    async forcePushes() {
      if (forcePushes instanceof Error) throw forcePushes;
      return forcePushes;
    },
  };
}

test("check-commit-provenance > given a GitHub merge fast-forwarding main > then it is clean", async () => {
  const api = fakeApi({
    commits: { d715bfe8: merge("d715bfe8") },
    compares: { "22765626...d715bfe8": { status: "ahead", totalCommits: 1, commits: [merge("d715bfe8")] } },
  });

  const result = await evaluatePush(
    { ref: "refs/heads/main", before: "22765626", after: "d715bfe8", forced: false },
    api,
  );

  assert.deepEqual(result.violations, []);
});

test("check-commit-provenance > given the 2026-09-20 rewrite of main > then it reports the force-push and the unsigned commit", async () => {
  const api = fakeApi({
    commits: { "623eb524": forged("623eb524") },
    compares: {
      "561bda5c...623eb524": { status: "diverged", totalCommits: 1, commits: [forged("623eb524")] },
    },
  });

  const result = await evaluatePush(
    { ref: "refs/heads/main", before: "561bda5c", after: "623eb524", forced: true },
    api,
  );

  assert.equal(result.violations.length, 2, result.violations.join("\n"));
  assert.match(result.violations[0], /main was force-pushed 561bda5c → 623eb524/);
  assert.match(result.violations[1], /unverified commit 623eb524 \(committer ladykirsah/);
});

test("check-commit-provenance > given a rewrite of main whose event omits `forced` > then compare still exposes it as non-fast-forward", async () => {
  const api = fakeApi({
    commits: { "623eb524": forged("623eb524") },
    compares: {
      "561bda5c...623eb524": { status: "diverged", totalCommits: 1, commits: [forged("623eb524")] },
    },
  });

  const result = await evaluatePush(
    { ref: "refs/heads/main", before: "561bda5c", after: "623eb524", forced: false },
    api,
  );

  assert.match(result.violations.join("\n"), /force-pushed/);
});

test("check-commit-provenance > given main reset backwards > then it is a violation", async () => {
  const api = fakeApi({
    commits: { aaaa: merge("aaaa") },
    compares: { "bbbb...aaaa": { status: "behind", totalCommits: 0, commits: [] } },
  });

  const result = await evaluatePush(
    { ref: "refs/heads/main", before: "bbbb", after: "aaaa", forced: true },
    api,
  );

  assert.match(result.violations.join("\n"), /main was force-pushed/);
});

test("check-commit-provenance > given an unsigned direct push that fast-forwards main > then it is still a violation", async () => {
  const direct = { ...forged("169c9c53"), committerName: "Kunanon Jarat" };
  const api = fakeApi({
    commits: { "169c9c53": direct },
    compares: { "0fafb952...169c9c53": { status: "ahead", totalCommits: 1, commits: [direct] } },
  });

  const result = await evaluatePush(
    { ref: "refs/heads/main", before: "0fafb952", after: "169c9c53", forced: false },
    api,
  );

  assert.equal(result.violations.length, 1);
  assert.match(result.violations[0], /unverified commit 169c9c53 \(committer Kunanon Jarat/);
});

test("check-commit-provenance > given a merge-commit merge that carries unsigned PR commits > then only main's own first-parent commits are judged", async () => {
  // 14 of the last 30 main commits are unsigned PR commits brought in by
  // GitHub's (signed) merge commit. They were never main's tip.
  const pr1 = { ...forged("pr1"), committerName: "Kunanon Jarat", parents: ["base"] };
  const pr2 = { ...forged("pr2"), committerName: "Kunanon Jarat", parents: ["pr1"] };
  const mergeCommit = { ...merge("m1"), parents: ["base", "pr2"] };
  const api = fakeApi({
    commits: { m1: mergeCommit },
    compares: { "base...m1": { status: "ahead", totalCommits: 3, commits: [pr1, pr2, mergeCommit] } },
  });

  const result = await evaluatePush(
    { ref: "refs/heads/main", before: "base", after: "m1", forced: false },
    api,
  );

  assert.deepEqual(result.violations, []);
});

test("check-commit-provenance > given two unsigned commits pushed straight onto main > then both are violations", async () => {
  const a = { ...forged("a1"), parents: ["base"] };
  const b = { ...forged("b1"), parents: ["a1"] };
  const api = fakeApi({
    commits: { b1: b },
    compares: { "base...b1": { status: "ahead", totalCommits: 2, commits: [a, b] } },
  });

  const result = await evaluatePush(
    { ref: "refs/heads/main", before: "base", after: "b1", forced: false },
    api,
  );

  assert.equal(result.violations.length, 2, result.violations.join("\n"));
});

test("check-commit-provenance > given more commits than GitHub can list in one push to main > then it fails closed", async () => {
  const many = Array.from({ length: 250 }, (_, i) => merge(`c${i}`));
  const api = fakeApi({
    commits: { c249: merge("c249") },
    compares: { "base...c249": { status: "ahead", totalCommits: 400, commits: many } },
  });

  const result = await evaluatePush(
    { ref: "refs/heads/main", before: "base", after: "c249", forced: false },
    api,
  );

  assert.match(result.violations.join("\n"), /cannot all be verified/);
});

test("check-commit-provenance > given preview promoted to a verified main commit > then it is clean", async () => {
  const api = fakeApi({
    commits: { "6c39d2c5": merge("6c39d2c5") },
    mainHistory: ["6c39d2c5"],
    compares: { "31f365e0...6c39d2c5": { status: "ahead", totalCommits: 3, commits: [merge("6c39d2c5")] } },
  });

  const result = await evaluatePush(
    { ref: "refs/heads/preview", before: "31f365e0", after: "6c39d2c5", forced: false },
    api,
  );

  assert.deepEqual(result.violations, []);
});

test("check-commit-provenance > given production reset to an older verified main commit > then it is allowed and noted", async () => {
  const api = fakeApi({
    commits: { old1: merge("old1") },
    mainHistory: ["old1"],
  });
  api.compare = async (base, head) =>
    head === "main"
      ? { status: "ahead", totalCommits: 0, commits: [] }
      : { status: "behind", totalCommits: 0, commits: [] };

  const result = await evaluatePush(
    { ref: "refs/heads/production", before: "new1", after: "old1", forced: true },
    api,
  );

  assert.deepEqual(result.violations, []);
  assert.match(result.notes.join("\n"), /reset to old1, a verified commit on main/);
});

test("check-commit-provenance > given production force-pushed to an unsigned rewrite that later landed in main's history > then it is still a violation", async () => {
  // f67b798385 became an ancestor of main through the #2788 lane-reconcile
  // merge, so ancestry alone would have vouched for it.
  const api = fakeApi({
    commits: { f67b7983: forged("f67b7983") },
    mainHistory: ["f67b7983"],
    compares: {
      "4e559450...f67b7983": { status: "diverged", totalCommits: 1, commits: [forged("f67b7983")] },
    },
  });

  const result = await evaluatePush(
    { ref: "refs/heads/production", before: "4e559450", after: "f67b7983", forced: true },
    api,
  );

  assert.equal(result.violations.length, 1);
  assert.match(result.violations[0], /unverified commit f67b7983/);
  assert.doesNotMatch(result.notes.join("\n"), /allowed/);
});

test("check-commit-provenance > given a lane pointed at a verified commit that is not on main > then it is a violation", async () => {
  const api = fakeApi({
    commits: { side: merge("side") },
    mainHistory: [],
    compares: { "tip...side": { status: "diverged", totalCommits: 1, commits: [merge("side")] } },
  });

  const result = await evaluatePush(
    { ref: "refs/heads/preview", before: "tip", after: "side", forced: true },
    api,
  );

  assert.match(result.violations.join("\n"), /preview now points at side, which is not a commit on main/);
});

test("check-commit-provenance > given a lane deleted > then it is a violation", async () => {
  const result = await evaluatePush(
    { ref: "refs/heads/production", before: "tip", after: "0000000000000000000000000000000000000000", forced: false },
    fakeApi({ commits: {} }),
  );

  assert.match(result.violations.join("\n"), /production was deleted/);
});

test("check-commit-provenance > given a push to a feature branch > then there is nothing to check", async () => {
  const result = await evaluatePush(
    { ref: "refs/heads/feat/x", before: "a", after: "b", forced: true },
    fakeApi({ commits: {} }),
  );

  assert.deepEqual(result.violations, []);
  assert.match(result.notes[0], /not a release lane/);
});

test("check-commit-provenance > given an API failure > then evaluation throws instead of passing", async () => {
  await assert.rejects(
    evaluatePush(
      { ref: "refs/heads/main", before: "a", after: "b", forced: false },
      fakeApi({ commits: {} }),
    ),
    /HTTP 404/,
  );
});

test("check-commit-provenance > lane audit > given verified lane tips and no force pushes > then it is clean", async () => {
  const api = fakeApi({
    commits: { m: merge("m"), p: merge("p") },
    lanes: { main: "m", preview: "p", production: "p" },
    mainHistory: ["m", "p"],
  });

  const result = await evaluateLanes(api);

  assert.deepEqual(result.violations, []);
});

test("check-commit-provenance > lane audit > given an unsigned production tip and a recorded force push to main > then it reports both", async () => {
  const api = fakeApi({
    commits: { m: merge("m"), p: merge("p"), f: forged("f") },
    lanes: { main: "m", preview: "p", production: "f" },
    mainHistory: ["m", "p"],
    forcePushes: [
      { ref: "refs/heads/main", before: "561bda5c", after: "623eb524", actor: "KunanonJ", timestamp: "2026-09-20T10:05:50Z" },
      { ref: "refs/heads/feat/x", before: "1", after: "2", actor: "someone", timestamp: "2026-09-20T10:06:00Z" },
    ],
  });

  const result = await evaluateLanes(api);
  const text = result.violations.join("\n");

  assert.match(text, /production tip: unverified commit f/);
  assert.match(text, /main was force-pushed by KunanonJ at 2026-09-20T10:05:50Z/);
  assert.doesNotMatch(text, /feat\/x/);
});

test("check-commit-provenance > lane audit > given the activity log is unreadable > then lane tips are still checked and the gap is a warning", async () => {
  const api = fakeApi({
    commits: { m: merge("m"), p: merge("p") },
    lanes: { main: "m", preview: "p", production: "p" },
    mainHistory: ["m", "p"],
    forcePushes: new Error("GET activity → HTTP 403"),
  });

  const result = await evaluateLanes(api);

  assert.deepEqual(result.violations, []);
  assert.equal(result.warn, true);
  assert.match(result.notes.join("\n"), /could not read the repository activity log \(GET activity → HTTP 403\)/);
});

test("check-commit-provenance > CLI > given a pull_request event > then it exits 0 and says there is nothing to check", () => {
  const result = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, PROVENANCE_EVENT: "pull_request" },
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /nothing to check/);
});

test("check-commit-provenance > CLI > given a lane push with no token > then it fails closed with exit 2", () => {
  const result = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      PROVENANCE_EVENT: "push",
      PROVENANCE_REF: "refs/heads/main",
      GITHUB_REPOSITORY: "mygogocash/gogocash-monorepo",
    },
  });

  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /refusing to report a pass/);
});

// --- Transient GitHub API retries (G2 / GOG-30) --------------------------------
// githubApi used to throw on the first non-2xx. A 5xx/429 flake then made the
// whole provenance check exit 2 and block preview promotion. Retries cover
// transient transport failures only; verification results are never retried.

test("githubApi > retry-then-success > given 503 then 200 > then it returns the commit", async () => {
  const sleeps = [];
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return fakeResponse(503, { message: "unavailable" });
    return fakeResponse(200, verifiedCommitPayload("oksha00001"));
  };

  const api = githubApi({
    repository: "mygogocash/gogocash-monorepo",
    token: "test-token",
    fetchImpl,
    sleepImpl: async (ms) => {
      sleeps.push(ms);
    },
  });

  const commit = await api.commit("oksha00001");

  assert.equal(calls, 2);
  assert.equal(sleeps.length, 1);
  assert.ok(sleeps[0] >= 0);
  assert.equal(commit.sha, "oksha00001");
  assert.equal(commit.verified, true);
});

test("githubApi > retry-exhausted-fails > given persistent 503 > then it fails closed after retries", async () => {
  const sleeps = [];
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return fakeResponse(503, { message: "unavailable" });
  };

  const api = githubApi({
    repository: "mygogocash/gogocash-monorepo",
    token: "test-token",
    fetchImpl,
    sleepImpl: async (ms) => {
      sleeps.push(ms);
    },
  });

  await assert.rejects(() => api.commit("tip"), /GET commits\/tip → HTTP 503/);
  assert.equal(calls, 4, "bounded retry: 4 attempts");
  assert.equal(sleeps.length, 3, "sleep between attempts only");
});

test("githubApi > genuine mismatch-fails > given a verified API body with unsigned commit > then evaluatePush still reports the mismatch", async () => {
  // A successful HTTP response that says the commit is unsigned is a real
  // provenance finding, not a transport flake — never retry the verification.
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    if (String(url).includes("/compare/")) {
      return fakeResponse(200, {
        status: "ahead",
        total_commits: 1,
        commits: [unverifiedCommitPayload("deadbeef01")],
      });
    }
    return fakeResponse(200, unverifiedCommitPayload("deadbeef01"));
  };

  const api = githubApi({
    repository: "mygogocash/gogocash-monorepo",
    token: "test-token",
    fetchImpl,
    sleepImpl: async () => {
      assert.fail("genuine verification mismatch must not sleep/retry");
    },
  });

  const result = await evaluatePush(
    { ref: "refs/heads/main", before: "base000001", after: "deadbeef01", forced: false },
    api,
  );

  assert.equal(calls, 2, "compare + tip commit only; no retries");
  assert.equal(result.violations.length, 1);
  assert.match(result.violations[0], /unverified commit deadbeef01/);
});

test("parseRetryAfterMs > given 503 with x-ratelimit-reset an hour away > then it uses short backoff, not the hour window", () => {
  // Regression for the 2026-11-01 main timeouts: GitHub puts x-ratelimit-reset
  // on almost every response. Honouring it on 503 slept until the job's
  // 5-minute timeout cancelled the check.
  const nowMs = 1_700_000_000_000;
  const hourFromNowSec = Math.floor(nowMs / 1000) + 3600;
  const response = fakeResponse(503, { message: "unavailable" }, {
    "x-ratelimit-reset": String(hourFromNowSec),
  });

  const delay = parseRetryAfterMs(response, 1, { status: 503, bodyText: "unavailable", nowMs });

  assert.ok(delay < 1_000, `expected short backoff, got ${delay}ms`);
  assert.ok(delay <= GITHUB_API_MAX_RETRY_DELAY_MS);
});

test("parseRetryAfterMs > given 429 with huge Retry-After > then the delay is capped", () => {
  const response = fakeResponse(429, { message: "rate limited" }, { "retry-after": "3600" });
  const delay = parseRetryAfterMs(response, 1, {
    status: 429,
    bodyText: "rate limited",
    nowMs: Date.now(),
  });
  assert.equal(delay, GITHUB_API_MAX_RETRY_DELAY_MS);
  assert.equal(isRateLimitStatus(429), true);
});

test("githubApi > non-retryable-404-fails-fast > given HTTP 404 > then it throws without sleeping", async () => {
  let calls = 0;
  const api = githubApi({
    repository: "mygogocash/gogocash-monorepo",
    token: "test-token",
    fetchImpl: async () => {
      calls += 1;
      return fakeResponse(404, { message: "Not Found" });
    },
    sleepImpl: async () => {
      assert.fail("404 must not retry");
    },
  });

  await assert.rejects(() => api.commit("missing"), /HTTP 404/);
  assert.equal(calls, 1);
});

test("githubApi > retry-budget-exhausted > given persistent 503 past budget > then it fails closed without waiting out the job timeout", async () => {
  const sleeps = [];
  let calls = 0;
  let now = 1_000;
  const api = githubApi({
    repository: "mygogocash/gogocash-monorepo",
    token: "test-token",
    fetchImpl: async () => {
      calls += 1;
      return fakeResponse(503, { message: "unavailable" }, {
        // Would previously sleep ~1h — must not.
        "x-ratelimit-reset": String(Math.floor(now / 1000) + 3600),
      });
    },
    sleepImpl: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    nowImpl: () => now,
    retryBudgetMs: 8_000,
    fetchTimeoutMs: 0,
  });

  await assert.rejects(() => api.commit("tip"), /HTTP 503/);
  assert.ok(calls >= 2, `expected multiple attempts within budget, got ${calls}`);
  assert.ok(
    sleeps.every((ms) => ms <= GITHUB_API_MAX_RETRY_DELAY_MS),
    `uncapped sleep(s): ${sleeps.join(",")}`,
  );
  assert.ok(
    now - 1_000 <= GITHUB_API_RETRY_BUDGET_MS,
    `spent ${now - 1_000}ms — must stay under the provenance job timeout`,
  );
});
