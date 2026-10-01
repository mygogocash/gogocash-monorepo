// Contract for check-branch-protection.mjs (#2785, G2 evidence).
//
// The verifier reads GitHub's repository settings, classic branch protection,
// active ruleset rules and ruleset bypass actors for main, preview and
// production, and fails with one code per gap. Every response below is a
// fixture shaped like GitHub's REST API; no test touches the network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { REPOSITORY, main } from "./check-branch-protection.mjs";

const script = fileURLToPath(new URL("./check-branch-protection.mjs", import.meta.url));
const TOKEN = "fixture-token-not-a-secret";
const API = `https://api.github.com/repos/${REPOSITORY}`;

const ok = (body) => ({ status: 200, body });
const rule = (type, rulesetId) => ({
  type,
  ruleset_source_type: "Repository",
  ruleset_source: REPOSITORY,
  ruleset_id: rulesetId,
});
const ruleset = (id, bypassActors, extra = {}) => ({
  id,
  name: `lane ruleset ${id}`,
  target: "branch",
  enforcement: "active",
  bypass_actors: bypassActors,
  ...extra,
});
const APP = {
  actor_id: 4242,
  actor_type: "Integration",
  bypass_mode: "always",
};

/** Classic protection that satisfies every lane rule, pull requests included. */
const classic = (overrides = {}) => ({
  required_pull_request_reviews: { required_approving_review_count: 0 },
  required_signatures: { enabled: true },
  enforce_admins: { enabled: true },
  restrictions: null,
  allow_force_pushes: { enabled: false },
  allow_deletions: { enabled: false },
  ...overrides,
});
const without = (object, key) => {
  const copy = { ...object };
  delete copy[key];
  return copy;
};

/**
 * A configuration that passes: squash-only merges, and the lane layout of
 * #2785 action 4. main uses classic protection with pull requests required.
 * preview uses rulesets only: 7 blocks force pushes and deletion with no
 * bypass, 8 restricts updates to the automation app. production uses classic
 * protection with pushes restricted to the automation user and no PR rule.
 */
function passing() {
  return {
    "": ok({
      allow_squash_merge: true,
      allow_merge_commit: false,
      allow_rebase_merge: false,
    }),
    "branches/main/protection": ok(classic()),
    "rules/branches/main?per_page=100": ok([]),
    "branches/preview/protection": {
      status: 404,
      body: { message: "Branch not protected" },
    },
    "rules/branches/preview?per_page=100": ok([
      rule("non_fast_forward", 7),
      rule("deletion", 7),
      rule("required_signatures", 7),
      rule("update", 8),
    ]),
    "rulesets/7": ok(ruleset(7, [])),
    "rulesets/8": ok(ruleset(8, [APP])),
    "branches/production/protection": ok(
      classic({
        required_pull_request_reviews: undefined,
        restrictions: {
          users: [{ login: "gogocash-automation" }],
          teams: [],
          apps: [],
        },
      }),
    ),
    "rules/branches/production?per_page=100": ok([]),
  };
}

/** fetch over the fixture map; an unexpected URL fails the test loudly. */
function fakeFetch(responses, calls) {
  return async (url, init) => {
    calls.push({ url, init });
    assert.ok(url === API || url.startsWith(`${API}/`), `unexpected host or repository: ${url}`);
    const path = url.slice(API.length).replace(/^\//, "");
    assert.ok(Object.hasOwn(responses, path), `unexpected request: GET ${path}`);
    const { status, body } = responses[path];
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => JSON.parse(JSON.stringify(body)),
    };
  };
}

async function verify(responses, { argv = [], env = { GH_TOKEN: TOKEN } } = {}) {
  const calls = [];
  let stdout = "";
  let stderr = "";
  const code = await main({
    argv,
    env,
    fetchImpl: fakeFetch(responses, calls),
    out: (line) => (stdout += `${line}\n`),
    err: (line) => (stderr += `${line}\n`),
  });
  const report = stdout ? JSON.parse(stdout) : null;
  const codes = (report?.failures ?? []).map((failure) => failure.code);
  const lane = (name) => report?.lanes.find((entry) => entry.lane === name);
  return { code, report, codes, lane, stdout, stderr, calls };
}

test("passes a squash-only repository whose lanes are protected", async () => {
  const { code, report, codes, lane } = await verify(passing());
  assert.deepEqual(codes, []);
  assert.equal(report.result, "PASS");
  assert.equal(code, 0);
  assert.equal(lane("main").pr_required, true);
  assert.equal(lane("preview").force_push_blocked, true);
  assert.deepEqual(lane("preview").rulesets, [7, 8]);
  assert.deepEqual(lane("preview").push_actors, ["integration:4242 (always)"]);
  assert.deepEqual(lane("preview").bypass_actors, []);
  assert.equal(lane("production").deletion_blocked, true);
  assert.equal(lane("production").pr_required, false);
});

test("fails main:force-push-allowed when classic protection allows force pushes", async () => {
  const responses = passing();
  responses["branches/main/protection"] = ok(classic({ allow_force_pushes: { enabled: true } }));
  const { code, codes, report } = await verify(responses);
  assert.deepEqual(codes, ["main:force-push-allowed"]);
  assert.equal(report.result, "FAIL");
  assert.equal(code, 1);
});

test("fails <lane>:unprotected with no classic protection and no active ruleset", async () => {
  const responses = passing();
  responses["rules/branches/preview?per_page=100"] = ok([]);
  const { code, codes } = await verify(responses);
  // One code for the lane; nothing else can be judged on an unprotected branch.
  assert.deepEqual(codes, ["preview:unprotected"]);
  assert.equal(code, 1);
});

test("fails production:deletion-allowed when classic protection allows deletion", async () => {
  const responses = passing();
  const body = responses["branches/production/protection"].body;
  responses["branches/production/protection"] = ok({
    ...body,
    allow_deletions: { enabled: true },
  });
  const { codes } = await verify(responses);
  assert.deepEqual(codes, ["production:deletion-allowed"]);
});

test("a ruleset that blocks force pushes and deletion covers a lane without classic protection", async () => {
  const responses = passing();
  const { codes, lane } = await verify(responses);
  assert.deepEqual(codes, []);
  assert.equal(lane("preview").classic_protection, false);
  assert.equal(lane("preview").deletion_blocked, true);
  responses["rules/branches/preview?per_page=100"] = ok([rule("deletion", 7), rule("update", 8)]);
  assert.deepEqual((await verify(responses)).codes, ["preview:force-push-allowed"]);
});

test("fails main:admins-can-bypass when classic protection does not enforce admins", async () => {
  const responses = passing();
  responses["branches/main/protection"] = ok(classic({ enforce_admins: { enabled: false } }));
  const { codes } = await verify(responses);
  assert.deepEqual(codes, ["main:admins-can-bypass"]);
});

test("fails <lane>:admins-can-bypass when an admin role or a human can bypass a ruleset", async () => {
  for (const actor of [
    { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" },
    { actor_id: 1, actor_type: "OrganizationAdmin", bypass_mode: "always" },
    { actor_id: 11, actor_type: "Team", bypass_mode: "pull_request" },
    { actor_id: 21, actor_type: "User", bypass_mode: "exempt" },
    { actor_id: null, actor_type: "DeployKey", bypass_mode: "always" },
  ]) {
    const responses = passing();
    responses["rulesets/7"] = ok(ruleset(7, [actor]));
    const { codes, report } = await verify(responses);
    assert.deepEqual(codes, ["preview:admins-can-bypass"], actor.actor_type);
    assert.match(report.failures[0].detail, /ruleset 7/, actor.actor_type);
  }
});

test("fails <lane>:admins-can-bypass when an admin role or org admin may push past a push restriction", async () => {
  // An update-only ruleset that lets every admin push is the ruleset form of enforce_admins off.
  for (const actor of [
    { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" },
    { actor_id: 1, actor_type: "OrganizationAdmin", bypass_mode: "always" },
  ]) {
    const responses = passing();
    responses["rulesets/8"] = ok(ruleset(8, [APP, actor]));
    const { codes, report, lane } = await verify(responses);
    assert.deepEqual(codes, ["preview:admins-can-bypass"], actor.actor_type);
    assert.match(report.failures[0].detail, /ruleset 8/, actor.actor_type);
    assert.equal(lane("preview").push_actors.length, 2, actor.actor_type);
  }
});

test("fails main:admins-can-bypass when a user or team may skip the classic pull-request rule", async () => {
  const allowances = (users, teams, apps) => ({
    required_pull_request_reviews: {
      required_approving_review_count: 1,
      bypass_pull_request_allowances: { users, teams, apps },
    },
  });
  for (const [users, teams, named] of [
    [[{ login: "KunanonJ" }], [], "user:KunanonJ"],
    [[], [{ slug: "maintainers" }], "team:maintainers"],
  ]) {
    const responses = passing();
    responses["branches/main/protection"] = ok(classic(allowances(users, teams, [])));
    const { codes, report, lane } = await verify(responses);
    assert.deepEqual(codes, ["main:admins-can-bypass"], named);
    assert.match(report.failures[0].detail, new RegExp(named), named);
    assert.deepEqual(lane("main").bypass_actors, [named]);
  }
  // A GitHub App may skip it, as it may bypass a ruleset: reported, not failed.
  const app = passing();
  app["branches/main/protection"] = ok(
    classic(allowances([], [], [{ slug: "gogocash-automation" }])),
  );
  const appRun = await verify(app);
  assert.deepEqual(appRun.codes, []);
  assert.deepEqual(appRun.lane("main").bypass_actors, ["app:gogocash-automation"]);
  // preview and production need no pull requests, so an allowance there is only reported.
  const lanes = passing();
  const production = lanes["branches/production/protection"].body;
  lanes["branches/production/protection"] = ok({
    ...production,
    ...allowances([{ login: "KunanonJ" }], [], []),
  });
  const laneRun = await verify(lanes);
  assert.deepEqual(laneRun.codes, []);
  assert.deepEqual(laneRun.lane("production").bypass_actors, ["user:KunanonJ"]);
  // An allowance GitHub returned in an unexpected shape cannot be judged: exit 2.
  for (const shape of [
    allowances("KunanonJ", [], []),
    {
      required_pull_request_reviews: {
        bypass_pull_request_allowances: "KunanonJ",
      },
    },
  ]) {
    const odd = passing();
    odd["branches/main/protection"] = ok(classic(shape));
    const unreadable = await verify(odd);
    assert.equal(unreadable.code, 2);
    assert.equal(unreadable.report, null);
    assert.match(unreadable.stderr, /bypass_pull_request_allowances/);
  }
});

test("a GitHub App may bypass a ruleset; it is reported, not failed", async () => {
  const responses = passing();
  responses["rulesets/7"] = ok(ruleset(7, [APP]));
  const { codes, lane } = await verify(responses);
  assert.deepEqual(codes, []);
  assert.ok(lane("preview").bypass_actors.some((actor) => actor.startsWith("integration:4242")));
});

test("fails <lane>:ruleset-bypass-unreadable when the token cannot see bypass actors", async () => {
  const responses = passing();
  responses["rulesets/7"] = ok(without(ruleset(7, []), "bypass_actors"));
  const { codes, code } = await verify(responses);
  assert.deepEqual(codes, ["preview:ruleset-bypass-unreadable"]);
  assert.equal(code, 1);
});

test("ignores the rules of a ruleset that is not enforced", async () => {
  const responses = passing();
  responses["rulesets/7"] = ok(ruleset(7, [], { enforcement: "evaluate" }));
  const { codes } = await verify(responses);
  assert.deepEqual(codes, ["preview:force-push-allowed", "preview:deletion-allowed"]);
});

test("fails main:pr-not-required, and asks no pull requests of preview or production", async () => {
  const responses = passing();
  responses["branches/main/protection"] = ok(without(classic(), "required_pull_request_reviews"));
  const { codes, lane } = await verify(responses);
  assert.deepEqual(codes, ["main:pr-not-required"]);
  assert.equal(lane("preview").pr_required, false);
  assert.equal(lane("production").pr_required, false);
  // A ruleset pull_request rule counts too.
  responses["rules/branches/main?per_page=100"] = ok([rule("pull_request", 9)]);
  responses["rulesets/9"] = ok(ruleset(9, []));
  assert.deepEqual((await verify(responses)).codes, []);
});

test("fails preview and production when their pushes are not restricted", async () => {
  const responses = passing();
  responses["rules/branches/preview?per_page=100"] = ok([
    rule("non_fast_forward", 7),
    rule("deletion", 7),
  ]);
  responses["branches/production/protection"] = ok(
    without(classic(), "required_pull_request_reviews"),
  );
  const { codes } = await verify(responses);
  assert.deepEqual(codes, ["preview:push-not-restricted", "production:push-not-restricted"]);
});

test("reports the actors allowed to push to preview and production without judging them", async () => {
  const responses = passing();
  // A team (humans) behind an update-only ruleset is a push restriction, not a bypass.
  responses["rulesets/8"] = ok(
    ruleset(8, [{ actor_id: 11, actor_type: "Team", bypass_mode: "always" }]),
  );
  const { codes, lane } = await verify(responses);
  assert.deepEqual(codes, []);
  assert.equal(lane("preview").push_restricted, true);
  assert.deepEqual(lane("preview").push_actors, ["team:11 (always)"]);
  assert.deepEqual(lane("production").push_actors, ["user:gogocash-automation"]);
  // One ruleset holding both the push restriction and the force-push rule: the
  // app is an allowed pusher and a bypass actor, and still passes.
  responses["rules/branches/preview?per_page=100"] = ok([
    rule("non_fast_forward", 7),
    rule("deletion", 7),
    rule("update", 7),
  ]);
  responses["rulesets/7"] = ok(ruleset(7, [APP]));
  const combined = await verify(responses);
  assert.deepEqual(combined.codes, []);
  assert.deepEqual(combined.lane("preview").push_actors, ["integration:4242 (always)"]);
  assert.deepEqual(combined.lane("preview").bypass_actors, ["integration:4242 (always)"]);
});

test("fails a repository that is not squash-only", async () => {
  const responses = passing();
  responses[""] = ok({
    allow_squash_merge: true,
    allow_merge_commit: true,
    allow_rebase_merge: true,
  });
  assert.deepEqual((await verify(responses)).codes, [
    "repo:merge-commits-allowed",
    "repo:rebase-merge-allowed",
  ]);
  responses[""] = ok({
    allow_squash_merge: false,
    allow_merge_commit: false,
    allow_rebase_merge: true,
  });
  assert.deepEqual((await verify(responses)).codes, [
    "repo:rebase-merge-allowed",
    "repo:squash-merge-disabled",
  ]);
  // A token without push access gets no merge settings back: unreadable is a failure, not a pass.
  responses[""] = ok({ name: "gogocash-monorepo" });
  assert.deepEqual((await verify(responses)).codes, ["repo:merge-settings-unreadable"]);
});

test("reads with GET only, and the token travels only in the authorization header", async () => {
  const responses = passing();
  // Ruleset 7 also protects production, so a second lane needs the same ruleset.
  responses["rules/branches/production?per_page=100"] = ok([
    rule("non_fast_forward", 7),
    rule("deletion", 7),
  ]);
  const { calls, codes, lane, stdout, stderr } = await verify(responses);
  assert.deepEqual(codes, []);
  assert.deepEqual(lane("production").rulesets, [7]);
  assert.equal(
    calls.length,
    9,
    "expected the repository, 3 protections, 3 rule lists and 2 rulesets",
  );
  for (const { url, init } of calls) {
    assert.equal(init.method, "GET", url);
    assert.equal(init.headers.authorization, `Bearer ${TOKEN}`);
    assert.ok(!url.includes(TOKEN), "the token must never be in a URL");
  }
  assert.ok(!stdout.includes(TOKEN) && !stderr.includes(TOKEN), "the token must never be printed");
  // Each ruleset is fetched once, even when it applies to several lanes.
  const rulesetCalls = calls.filter(({ url }) => url.includes("/rulesets/"));
  assert.equal(rulesetCalls.filter(({ url }) => url.endsWith("/rulesets/7")).length, 1);
  assert.equal(rulesetCalls.length, new Set(rulesetCalls.map(({ url }) => url)).size);
});

test("trims whitespace around GH_TOKEN and redacts every occurrence in an error", async () => {
  // `GH_TOKEN="$(cat token-file)"` or a pasted value can carry a newline or spaces.
  for (const padded of [`${TOKEN}\n`, `  ${TOKEN}\t\n`]) {
    const run = await verify(passing(), { env: { GH_TOKEN: padded } });
    assert.equal(run.code, 0, JSON.stringify(padded));
    for (const { init } of run.calls) {
      assert.equal(init.headers.authorization, `Bearer ${TOKEN}`, JSON.stringify(padded));
    }

    let stderr = "";
    const code = await main({
      argv: [],
      env: { GH_TOKEN: padded },
      // An error that quotes the header it was given, then the token again.
      fetchImpl: async (url, init) => {
        throw new TypeError(`invalid header "${init.headers.authorization}"; token ${TOKEN}`);
      },
      out: () => assert.fail("no report when GitHub cannot be read"),
      err: (line) => (stderr += line),
    });
    assert.equal(code, 2, JSON.stringify(padded));
    assert.match(stderr, /could not verify/);
    assert.ok(!stderr.includes(TOKEN), `token printed for ${JSON.stringify(padded)}: ${stderr}`);
    assert.equal(stderr.match(/\[redacted\]/g)?.length, 2, stderr);
  }
});

test("refuses a GH_TOKEN with whitespace or other characters inside, before any request", async () => {
  // fetch rejects a header value with a newline and quotes the value back in
  // its error; a quote or backslash could be echoed escaped, past redaction.
  for (const bad of ["ghp_FAKEVALUE\nX\n", "ghp_FAKE VALUE", 'ghp_FAKE"VALUE', "ghp_FAKE\\VALUE"]) {
    const calls = [];
    const inner = fakeFetch(passing(), calls);
    let stdout = "";
    let stderr = "";
    const code = await main({
      argv: [],
      env: { GH_TOKEN: bad },
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        new Request(url, init); // validates headers the way the real fetch does
        return inner(url, init);
      },
      out: (line) => (stdout += line),
      err: (line) => (stderr += line),
    });
    assert.equal(code, 2, JSON.stringify(bad));
    assert.equal(calls.length, 0, `a request was made for ${JSON.stringify(bad)}`);
    assert.equal(stdout, "", JSON.stringify(bad));
    assert.match(stderr, /GH_TOKEN/, JSON.stringify(bad));
    assert.ok(!stderr.includes("FAKE"), `token echoed for ${JSON.stringify(bad)}: ${stderr}`);
  }
});

test("exits 2 and prints no report when GitHub cannot be read", async () => {
  const responses = passing();
  responses["branches/main/protection"] = {
    status: 403,
    body: { message: "Upgrade to GitHub Pro" },
  };
  const denied = await verify(responses);
  assert.equal(denied.code, 2);
  assert.equal(denied.report, null);
  assert.match(denied.stderr, /branches\/main\/protection.*403/);
  assert.ok(!denied.stderr.includes(TOKEN));

  // A rule GitHub did not tie to a ruleset cannot be traced to its bypass actors.
  const untraced = passing();
  untraced["rules/branches/main?per_page=100"] = ok([{ type: "deletion" }]);
  const unmapped = await verify(untraced);
  assert.equal(unmapped.code, 2);
  assert.match(unmapped.stderr, /no numeric ruleset_id/);

  let stderr = "";
  const code = await main({
    argv: [],
    env: { GH_TOKEN: TOKEN },
    fetchImpl: async () => {
      throw new TypeError("fetch failed");
    },
    out: () => assert.fail("no report on a network error"),
    err: (line) => (stderr += line),
  });
  assert.equal(code, 2);
  assert.match(stderr, /could not verify/);
});

test("exits 2 without GH_TOKEN, before any request", async () => {
  for (const env of [{}, { GH_TOKEN: "" }, { GH_TOKEN: " \n" }]) {
    const { code, calls, stderr } = await verify(passing(), { env });
    assert.equal(code, 2, JSON.stringify(env));
    assert.equal(calls.length, 0, JSON.stringify(env));
    assert.match(stderr, /GH_TOKEN is required/, JSON.stringify(env));
  }
});

const pasted = "ghp_pastedvalue";
const REFUSED_ARGV = [
  [`--token=${pasted}`],
  ["--token", pasted],
  [pasted],
  ["--fix"],
  ["--delete"],
  ["--apply"],
  ["--nope"],
];
const REFUSAL = /refusing --token|refusing --(fix|delete|apply)|unknown argument|positional/;

test("refuses a token, a write flag or any other argument on argv before any request", async () => {
  for (const args of REFUSED_ARGV) {
    // GH_TOKEN is set, so only the argv refusal can stop the requests.
    const { code, calls, stdout, stderr } = await verify(passing(), {
      argv: args,
    });
    assert.equal(code, 2, args.join(" "));
    assert.equal(calls.length, 0, `a request was made for ${args.join(" ")}`);
    assert.equal(stdout, "", args.join(" "));
    assert.match(stderr, REFUSAL, args.join(" "));
    assert.ok(!stderr.includes(pasted), `argv value echoed for ${args.join(" ")}`);
  }
});

test("the CLI refuses the same arguments, without echoing them", () => {
  for (const args of REFUSED_ARGV) {
    // No GH_TOKEN in the child's environment, so it cannot reach GitHub either way.
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });
    assert.equal(result.status, 2, args.join(" "));
    assert.equal(result.stdout, "", args.join(" "));
    assert.match(result.stderr, REFUSAL, args.join(" "));
    assert.doesNotMatch(result.stderr, /GH_TOKEN is required/, args.join(" "));
    assert.ok(!result.stderr.includes(pasted), `argv value echoed for ${args.join(" ")}`);
  }
});

test("the CLI runs the check when started through a symlink or a relative path", (t) => {
  // Node resolves symlinks in import.meta.url but not in argv[1]. An entry
  // guard that compares them as strings skips main() and exits 0, the PASS code.
  const dir = mkdtempSync(join(tmpdir(), "check-branch-protection-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const linkedFile = join(dir, basename(script));
  symlinkSync(script, linkedFile);
  const linkedDir = join(dir, "security");
  symlinkSync(dirname(script), linkedDir, "dir");
  for (const [entry, cwd] of [
    [linkedFile, undefined],
    [join(linkedDir, basename(script)), undefined],
    [`./${basename(script)}`, linkedDir],
    [`./${basename(script)}`, dirname(script)],
  ]) {
    // No GH_TOKEN: a run that really starts refuses with exit 2.
    const result = spawnSync(process.execPath, [entry], {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });
    assert.equal(result.status, 2, `${entry} from ${cwd ?? "the test cwd"}`);
    assert.match(result.stderr, /GH_TOKEN is required/, entry);
  }
});
