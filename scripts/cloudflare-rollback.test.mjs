import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  main,
  parseRollbackArgs,
  planRollback,
  rollbackArgv,
} from "./cloudflare-rollback.mjs";
import { REPO_ROOT, readWranglerPin } from "./cloudflare-workers.mjs";

// Every value is synthetic. The injected registry holds two preview Workers,
// and each one allowlists only its own known-good version.
const GOOD = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const SHA = "a".repeat(40);
const OTHER_SHA = "c".repeat(40);
const TAG_MISMATCH = "d".repeat(40);
const ACCOUNT = "0".repeat(32);
const TEST_WORKER = "gogocash-test-preview";
const OTHER_WORKER = "gogocash-other-preview";
const UNKNOWN_VERSION = "00000000-0000-4000-8000-000000000000";
const BINDING = "synthetic-binding-value";
const EVIDENCE = "docs/migration/ledger/entries/2026-10-14-example.md";
const REGISTRY = {
  schema: 1,
  workers: [
    {
      name: TEST_WORKER,
      config: "apps/test/wrangler.preview.jsonc",
      lane: "preview",
      secrets: [],
      uploadVars: [],
      routes: [],
      telemetry: { secretUrls: true, observability: { enabled: false }, logpush: false, tailConsumers: [] },
      knownGood: [
        { versionId: GOOD, sha: SHA, recordedBy: "founder", recordedOn: "2026-10-14", evidence: EVIDENCE },
      ],
    },
    {
      name: OTHER_WORKER,
      config: "apps/other/wrangler.preview.jsonc",
      lane: "preview",
      secrets: [],
      uploadVars: [],
      routes: [],
      telemetry: { secretUrls: true, observability: { enabled: false }, logpush: false, tailConsumers: [] },
      knownGood: [
        { versionId: OTHER, sha: OTHER_SHA, recordedBy: "founder", recordedOn: "2026-10-14", evidence: EVIDENCE },
      ],
    },
  ],
};
const DEPLOY_ARGV = [
  "versions",
  "deploy",
  `${GOOD}@100%`,
  "--name",
  TEST_WORKER,
  "--message",
  `rollback to known-good ${SHA}`,
  "--yes",
];
const LIVE_ARGV = ["--worker", TEST_WORKER, "--version", GOOD];

const deploymentFor = (versionId, percentage = 100) => ({
  id: "deployment-test",
  versions: [{ version_id: versionId, percentage }],
});

const versionFor = (id, tag = SHA) => ({
  id,
  annotations: { "workers/tag": tag },
  bindings: [{ type: "plain_text", name: "SYNTHETIC", text: BINDING }],
});

const writer = (lines) => ({ write: (text) => lines.push(text) });

// Queued replies: a string is returned, an Error is thrown. Extra calls fail.
function fakeRun(replies) {
  const calls = [];
  const queue = [...replies];
  const run = (args) => {
    calls.push(args);
    if (queue.length === 0) {
      throw new Error(`unexpected wrangler call: ${args.join(" ")}`);
    }
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { run, calls };
}

// A clock that returns its values in order and fails when read too often.
function clock(...values) {
  const queue = [...values];
  return () => {
    if (queue.length === 0) throw new Error("unexpected clock read");
    return queue.shift();
  };
}

// git answers as the merged origin/main: merge-base succeeds, show returns the
// registry the test injects.
function mergedGit(registry) {
  return (args) => {
    if (args[0] === "merge-base") return "";
    if (args[0] === "show") return JSON.stringify(registry);
    throw new Error(`unexpected git call: ${args.join(" ")}`);
  };
}

function liveRun({
  replies = [],
  argv = LIVE_ARGV,
  env = { CLOUDFLARE_ACCOUNT_ID: ACCOUNT },
  git = mergedGit(REGISTRY),
  registry = REGISTRY,
  installedVersion = readWranglerPin(),
  now = clock(1000, 3500),
}) {
  const out = [];
  const err = [];
  const makeCalls = [];
  const fake = fakeRun(replies);
  const code = main({
    argv,
    env,
    stdout: writer(out),
    stderr: writer(err),
    makeRunner: (options) => {
      makeCalls.push(options);
      return fake.run;
    },
    git,
    registry,
    installedVersion,
    now,
  });
  return { code, out, err, calls: fake.calls, makeCalls };
}

test("args > accepts --worker, --version and --dry-run", () => {
  assert.deepEqual(parseRollbackArgs(LIVE_ARGV), {
    worker: TEST_WORKER,
    versionId: GOOD,
    dryRun: false,
  });
  assert.deepEqual(parseRollbackArgs([...LIVE_ARGV, "--dry-run"]), {
    worker: TEST_WORKER,
    versionId: GOOD,
    dryRun: true,
  });
});

test("args > refuses unknown options, positionals, missing or repeated values", () => {
  const rows = [
    [["--force"], "unknown or malformed option"],
    [["--allow-production"], "unknown or malformed option"],
    [["--worker", "w"], "--worker and --version are each required exactly once"],
    [["--version", GOOD], "--worker and --version are each required exactly once"],
    [
      ["--worker", "a", "--worker", "b", "--version", GOOD],
      "--worker and --version are each required exactly once",
    ],
    [["extra"], "unknown or malformed option"],
    [["--worker"], "unknown or malformed option"],
  ];
  for (const [argv, message] of rows) {
    assert.throws(() => parseRollbackArgs(argv), { message }, JSON.stringify(argv));
  }
});

test("plan > refuses a malformed id, an unknown Worker and a version allowlisted only for another Worker", () => {
  assert.throws(
    () => planRollback(REGISTRY, { worker: TEST_WORKER, versionId: "not-a-uuid" }),
    { message: "--version must be a Worker version id (a lowercase UUID)" },
  );
  assert.throws(
    () => planRollback(REGISTRY, { worker: "gogocash-unknown", versionId: GOOD }),
    { message: "gogocash-unknown is not a registered Worker (infra/cloudflare/workers.json)" },
  );
  assert.throws(
    () => planRollback(REGISTRY, { worker: TEST_WORKER, versionId: OTHER }),
    {
      message: `${OTHER} is not in ${TEST_WORKER}'s known-good allowlist (infra/cloudflare/workers.json)`,
    },
  );
});

test("argv > deploys exactly the allowlisted version at 100% without force", () => {
  const plan = planRollback(REGISTRY, { worker: TEST_WORKER, versionId: GOOD });
  assert.deepEqual(plan, { worker: TEST_WORKER, lane: "preview", versionId: GOOD, sha: SHA });
  assert.deepEqual(rollbackArgv(plan), DEPLOY_ARGV);
  assert.ok(!rollbackArgv(plan).includes("--force"));
});

test("main > needs an injected runner factory and git reader", () => {
  const out = [];
  const err = [];
  const stdout = writer(out);
  const stderr = writer(err);
  assert.throws(
    () =>
      main({
        argv: LIVE_ARGV,
        env: {},
        stdout,
        stderr,
        git: mergedGit(REGISTRY),
        registry: REGISTRY,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      main({
        argv: LIVE_ARGV,
        env: {},
        stdout,
        stderr,
        makeRunner: () => {
          throw new Error("no runner may be built");
        },
        registry: REGISTRY,
      }),
    TypeError,
  );
  assert.deepEqual(out, []);
  assert.deepEqual(err, []);
});

test("main > dry run prints the command and calls nothing", () => {
  const out = [];
  const err = [];
  const code = main({
    argv: [...LIVE_ARGV, "--dry-run"],
    env: {},
    stdout: writer(out),
    stderr: writer(err),
    makeRunner: () => {
      throw new Error("a dry run must not build a runner");
    },
    git: () => {
      throw new Error("a dry run must not read git");
    },
    registry: REGISTRY,
    now: clock(),
  });
  assert.equal(code, 0);
  assert.deepEqual(err, []);
  assert.deepEqual(out, [
    `[cloudflare-rollback] dry run, nothing executed: node_modules/.bin/wrangler versions deploy ${GOOD}@100% --name ${TEST_WORKER} --message 'rollback to known-good ${SHA}' --yes\n`,
    "[cloudflare-rollback] to deploy, rerun this script without --dry-run; do not paste the command\n",
  ]);
});

test("main > live run checks the tag, reports what serves, deploys, then proves identity", () => {
  const result = liveRun({
    replies: [
      JSON.stringify(versionFor(GOOD)),
      JSON.stringify(deploymentFor(OTHER)),
      "",
      JSON.stringify(deploymentFor(GOOD)),
      JSON.stringify(versionFor(GOOD)),
    ],
  });
  assert.equal(result.code, 0);
  assert.deepEqual(result.makeCalls, [{ accountId: ACCOUNT }]);
  assert.deepEqual(result.calls, [
    ["versions", "view", GOOD, "--name", TEST_WORKER, "--json"],
    ["deployments", "status", "--name", TEST_WORKER, "--json"],
    DEPLOY_ARGV,
    ["deployments", "status", "--name", TEST_WORKER, "--json"],
    ["versions", "view", GOOD, "--name", TEST_WORKER, "--json"],
  ]);
  assert.deepEqual(result.out, [
    `[cloudflare-rollback] before: ${TEST_WORKER} serves ${OTHER}@100%\n`,
    `[cloudflare-rollback] PASS ${TEST_WORKER} serves known-good ${GOOD} (tag ${SHA}) at 100% after 2.5s\n`,
  ]);
  assert.deepEqual(result.err, []);
});

test("main > does nothing when the known-good version already serves 100%", () => {
  const result = liveRun({
    replies: [
      JSON.stringify(versionFor(GOOD)),
      JSON.stringify(deploymentFor(GOOD)),
    ],
  });
  assert.equal(result.code, 0);
  assert.equal(result.calls.length, 2);
  assert.deepEqual(result.out, [
    `[cloudflare-rollback] ${TEST_WORKER} already serves known-good ${GOOD} at 100%; nothing deployed\n`,
  ]);
  assert.deepEqual(result.err, []);
});

test("main > refuses to deploy when Cloudflare's tag differs from the allowlist", () => {
  const mismatch = liveRun({
    replies: [JSON.stringify(versionFor(GOOD, TAG_MISMATCH))],
  });
  assert.equal(mismatch.code, 1);
  assert.equal(mismatch.calls.length, 1);
  assert.deepEqual(mismatch.err, [
    `[cloudflare-rollback] FAIL refusing to deploy: Cloudflare reports ${GOOD} tagged ${TAG_MISMATCH}, the allowlist says ${SHA}\n`,
  ]);

  const untagged = liveRun({
    replies: [JSON.stringify({ id: GOOD, annotations: {} })],
  });
  assert.equal(untagged.code, 1);
  assert.equal(untagged.calls.length, 1);
  assert.deepEqual(untagged.err, [
    `[cloudflare-rollback] FAIL refusing to deploy: Cloudflare reports ${GOOD} tagged nothing, the allowlist says ${SHA}\n`,
  ]);
});

test("main > reports a failed read before deploying", () => {
  const viewFails = liveRun({
    replies: [new Error("wrangler versions view failed (exit 1): boom")],
  });
  assert.equal(viewFails.code, 1);
  assert.equal(viewFails.calls.length, 1);
  assert.deepEqual(viewFails.err, [
    "[cloudflare-rollback] FAIL wrangler versions view failed (exit 1): boom; nothing was deployed\n",
  ]);

  const statusFails = liveRun({
    replies: [
      JSON.stringify(versionFor(GOOD)),
      new Error("wrangler deployments status failed (timed out)"),
    ],
  });
  assert.equal(statusFails.code, 1);
  assert.equal(statusFails.calls.length, 2);
  assert.deepEqual(statusFails.err, [
    "[cloudflare-rollback] FAIL wrangler deployments status failed (timed out); nothing was deployed\n",
  ]);
});

test("main > reports a failed deploy", () => {
  const result = liveRun({
    replies: [
      JSON.stringify(versionFor(GOOD)),
      JSON.stringify(deploymentFor(OTHER)),
      new Error("wrangler versions deploy failed (exit 1)"),
    ],
  });
  assert.equal(result.code, 1);
  assert.equal(result.calls.length, 3);
  assert.deepEqual(result.err, [
    `[cloudflare-rollback] FAIL wrangler versions deploy failed (exit 1); check node_modules/.bin/wrangler deployments status --name ${TEST_WORKER}\n`,
  ]);
});

test("main > fails when the post-deploy identity does not hold", () => {
  const servesOther = liveRun({
    replies: [
      JSON.stringify(versionFor(GOOD)),
      JSON.stringify(deploymentFor(OTHER)),
      "",
      JSON.stringify(deploymentFor(OTHER)),
      JSON.stringify(versionFor(OTHER)),
    ],
  });
  assert.equal(servesOther.code, 1);
  assert.equal(servesOther.calls.length, 5);
  assert.deepEqual(servesOther.err, [
    `[cloudflare-rollback] FAIL deployed, but the identity check failed: ${TEST_WORKER} serves ${OTHER}, not the expected ${GOOD}\n`,
  ]);

  const statusThrows = liveRun({
    replies: [
      JSON.stringify(versionFor(GOOD)),
      JSON.stringify(deploymentFor(OTHER)),
      "",
      new Error("wrangler deployments status failed (exit 1)"),
    ],
  });
  assert.equal(statusThrows.code, 1);
  assert.equal(statusThrows.calls.length, 4);
  assert.deepEqual(statusThrows.err, [
    "[cloudflare-rollback] FAIL deployed, but the identity check failed: wrangler deployments status failed (exit 1)\n",
  ]);
});

test("main > refuses a live run before any Cloudflare call", () => {
  const reachable = (overrides) => ({ env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, ...overrides });
  const pin = readWranglerPin();
  const accountMessage =
    "CLOUDFLARE_ACCOUNT_ID must be the 32-hex GoGoCash account id (the same login reaches another account)";
  const headMessage =
    "HEAD is not on origin/main; run a live rollback from a checkout of origin/main";
  const registryMessage =
    "infra/cloudflare/workers.json must equal its copy on origin/main; a live rollback uses only the merged allowlist";
  const extraAllowance = {
    ...REGISTRY,
    workers: [
      {
        ...REGISTRY.workers[0],
        knownGood: [
          ...REGISTRY.workers[0].knownGood,
          {
            versionId: "33333333-3333-4333-8333-333333333333",
            sha: "e".repeat(40),
            recordedBy: "founder",
            recordedOn: "2026-10-14",
            evidence: EVIDENCE,
          },
        ],
      },
      REGISTRY.workers[1],
    ],
  };
  const rows = [
    ["no account", reachable({ env: {} }), accountMessage],
    ["a malformed account", reachable({ env: { CLOUDFLARE_ACCOUNT_ID: "xyz" } }), accountMessage],
    [
      "a wrangler that differs from the pin",
      reachable({ installedVersion: "0.0.0" }),
      `wrangler 0.0.0 is installed, but infra/cloudflare/package.json pins ${pin}; run npm ci`,
    ],
    [
      "a failed merge-base",
      reachable({
        git: (args) => {
          if (args[0] === "merge-base") throw new Error("not an ancestor");
          return JSON.stringify(REGISTRY);
        },
      }),
      headMessage,
    ],
    ["a registry that differs from origin/main", reachable({ git: mergedGit(extraAllowance) }), registryMessage],
    [
      "a failed git show",
      reachable({
        git: (args) => {
          if (args[0] === "merge-base") return "";
          throw new Error("fatal: path not in tree");
        },
      }),
      registryMessage,
    ],
  ];
  for (const [label, overrides, reason] of rows) {
    const result = liveRun(overrides);
    assert.equal(result.code, 2, label);
    assert.deepEqual(result.err, [`[cloudflare-rollback] ${reason}\n`], label);
    assert.deepEqual(result.makeCalls, [], label);
    assert.deepEqual(result.calls, [], label);
  }
});

test("cli > still runs through a symlinked path", () => {
  const dir = mkdtempSync(join(tmpdir(), "gogocash-cf-rollback-"));
  try {
    symlinkSync(REPO_ROOT, join(dir, "repo"), "dir");
    const result = spawnSync(
      process.execPath,
      [join(dir, "repo", "scripts", "cloudflare-rollback.mjs")],
      { cwd: dir, env: { PATH: process.env.PATH }, encoding: "utf8" },
    );
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /--worker and --version are each required exactly once/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli > refuses an unregistered Worker and a non-allowlisted version without running wrangler", () => {
  const cli = (...args) =>
    spawnSync(process.execPath, ["scripts/cloudflare-rollback.mjs", ...args], {
      cwd: REPO_ROOT,
      env: { PATH: process.env.PATH },
      encoding: "utf8",
    });

  const unregistered = cli("--worker", "gogocash-unknown", "--version", UNKNOWN_VERSION, "--dry-run");
  assert.equal(unregistered.status, 2);
  assert.equal(unregistered.stdout, "");
  assert.equal(
    unregistered.stderr,
    "[cloudflare-rollback] gogocash-unknown is not a registered Worker (infra/cloudflare/workers.json)\n",
  );

  const notAllowlisted = cli("--worker", "gogocash-admin-mcp", "--version", UNKNOWN_VERSION, "--dry-run");
  assert.equal(notAllowlisted.status, 2);
  assert.equal(notAllowlisted.stdout, "");
  assert.equal(
    notAllowlisted.stderr,
    `[cloudflare-rollback] ${UNKNOWN_VERSION} is not in gogocash-admin-mcp's known-good allowlist (infra/cloudflare/workers.json)\n`,
  );
});
