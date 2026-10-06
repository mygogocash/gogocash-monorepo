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
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { LANES, evaluateLanes, evaluatePush, githubApi } from "./check-commit-provenance.mjs";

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

// #3192 asked whether DevSecOps could run on main pushes only, since promotion
// evidence is read by exact SHA from the main run. It cannot: the lane branch
// of evaluatePush above only ever runs when a preview or production push
// triggers the workflow, so dropping a lane from the trigger silently turns
// this tripwire off for that lane.
test("devsecops push trigger covers every release lane: lane-mode provenance only runs on a lane push (#3192)", () => {
  const workflow = readFileSync(
    fileURLToPath(new URL("../.depot/workflows/devsecops.yml", import.meta.url)),
    "utf8",
  );
  const trigger = workflow.match(/^ {2}push:\s*\n\s+branches:\s*\[([^\]]*)\]/m);
  assert.ok(trigger, "devsecops.yml must declare a push trigger with an inline branches list");
  const branches = trigger[1].split(",").map((branch) => branch.trim());

  for (const lane of LANES) {
    assert.ok(
      branches.includes(lane),
      `devsecops.yml push trigger must include "${lane}". The lane mode of ` +
        "check-commit-provenance.mjs evaluatePush (tip verified and on main) runs only " +
        "when a preview or production push triggers DevSecOps, and it is the only push-time " +
        "check of a lane tip (#2785) that does not depend on which paths changed. Without it, " +
        "images.yml's lane-equality guard fires only when image paths change, release-readiness " +
        "and promote.yml fail closed only at the next promote, and the weekly scheduled audit " +
        "(evaluateLanes) is the backstop. Promotion evidence already binds by SHA to the main " +
        "run, but this tripwire does not. See #3192.",
    );
  }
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

test("check-commit-provenance > CLI > given a fail-closed API error > then it emits a GitHub ::error annotation", () => {
  const source = readFileSync(script, "utf8");
  assert.match(
    source,
    /console\.log\(`::error title=Commit provenance::\$\{message\}`\)/,
    "exit 2 must still be a GitHub annotation; Depot check-run output is often empty",
  );
});

/*
 * GitHub answers "diff temporarily unavailable due to heavy server load"
 * (HTTP 500) on compare intermittently. A single transient answer must not
 * fail the lane check, but a persistent one still has to fail closed.
 */
function scriptedFetch(statuses, body = { status: "identical", total_commits: 0, commits: [] }) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const status = statuses[Math.min(calls.length - 1, statuses.length - 1)];
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { fetchImpl, calls };
}

test("githubApi > given a transient HTTP 500 then 200 > then it retries once and returns the compare", async () => {
  const { fetchImpl, calls } = scriptedFetch([500, 200]);
  const slept = [];
  const api = githubApi({ repository: "o/r", token: "t", fetchImpl, sleep: async (ms) => slept.push(ms), retryDelaysMs: [1, 2, 3] });
  const result = await api.compare("a", "main");
  assert.equal(result.status, "identical");
  assert.equal(calls.length, 2);
  assert.deepEqual(slept, [1]);
});

test("githubApi > given HTTP 500 on every attempt > then it fails closed after the retries", async () => {
  const { fetchImpl, calls } = scriptedFetch([500]);
  const slept = [];
  const api = githubApi({ repository: "o/r", token: "t", fetchImpl, sleep: async (ms) => slept.push(ms), retryDelaysMs: [1, 2, 3] });
  await assert.rejects(api.compare("a", "main"), /HTTP 500/);
  assert.equal(calls.length, 4);
  assert.deepEqual(slept, [1, 2, 3]);
});

test("githubApi > given HTTP 429 then 200 > then it retries", async () => {
  const { fetchImpl, calls } = scriptedFetch([429, 200]);
  const api = githubApi({ repository: "o/r", token: "t", fetchImpl, sleep: async () => {}, retryDelaysMs: [1, 2, 3] });
  await api.compare("a", "main");
  assert.equal(calls.length, 2);
});

test("githubApi > given HTTP 404 > then it throws at once without retrying", async () => {
  const { fetchImpl, calls } = scriptedFetch([404]);
  const slept = [];
  const api = githubApi({ repository: "o/r", token: "t", fetchImpl, sleep: async (ms) => slept.push(ms), retryDelaysMs: [1, 2, 3] });
  await assert.rejects(api.commit("deadbeef"), /HTTP 404/);
  assert.equal(calls.length, 1);
  assert.deepEqual(slept, []);
});
