import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  main,
  readDeploymentState,
  readDeploymentStatus,
  readVersion,
  validateDeploymentIdentity,
} from "./cloudflare-deployment-identity.mjs";
import {
  REPO_ROOT,
  createWranglerRunner,
  readWranglerPin,
} from "./cloudflare-workers.mjs";

// Every value is synthetic. The version fixture carries a binding value that
// must never reach stdout or stderr.
const WORKER = "gogocash-test-preview";
const GOOD = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);
const ACCOUNT = "0".repeat(32);
const BINDING = "synthetic-binding-value";
const REGISTRY = {
  schema: 1,
  workers: [
    {
      name: WORKER,
      config: "apps/test/wrangler.preview.jsonc",
      lane: "preview",
      secrets: [],
      uploadVars: [],
      routes: [],
      telemetry: { secretUrls: true, observability: { enabled: false }, logpush: false, tailConsumers: [] },
      knownGood: [],
    },
  ],
};

const deploymentFor = (versionId, percentage = 100) => ({
  id: "deployment-test",
  versions: [{ version_id: versionId, percentage }],
});

const versionFor = (id, tag = SHA) => ({
  id,
  annotations: { "workers/tag": tag },
  bindings: [{ type: "plain_text", name: "SYNTHETIC", text: BINDING }],
});

const validEnv = () => ({
  CLOUDFLARE_WORKER_NAME: WORKER,
  CLOUDFLARE_EXPECTED_SHA: SHA,
  CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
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

test("identity > passes when one version serves 100% under the expected tag", () => {
  assert.deepEqual(
    validateDeploymentIdentity(
      { deployment: deploymentFor(GOOD), version: versionFor(GOOD) },
      { worker: WORKER, lane: "preview", expectedSha: SHA },
    ),
    { worker: WORKER, lane: "preview", versionId: GOOD, sha: SHA },
  );
});

test("identity > fails closed", () => {
  const options = { worker: WORKER, lane: "preview", expectedSha: SHA };
  const rows = [
    [
      "a malformed expected SHA",
      { deployment: deploymentFor(GOOD), version: versionFor(GOOD) },
      { ...options, expectedSha: SHA.toUpperCase() },
      "the expected SHA must be 40 lowercase hex characters",
    ],
    [
      "a deployment without versions",
      { deployment: {}, version: null },
      options,
      "deployment status is missing its versions",
    ],
    [
      "no active deployment",
      { deployment: { versions: [] }, version: null },
      options,
      `${WORKER} has no active deployment`,
    ],
    [
      "a split deployment",
      {
        deployment: {
          versions: [
            { version_id: GOOD, percentage: 50 },
            { version_id: OTHER, percentage: 50 },
          ],
        },
        version: null,
      },
      options,
      `${WORKER} splits traffic across 2 versions; identity needs one version at 100%`,
    ],
    [
      "a malformed active version id",
      { deployment: { versions: [{ version_id: "not-a-uuid", percentage: 100 }] }, version: null },
      options,
      "the active version id is malformed",
    ],
    [
      "a partial percentage",
      { deployment: deploymentFor(GOOD, 99), version: versionFor(GOOD) },
      options,
      "the active version carries 99% of traffic; identity needs 100%",
    ],
    [
      "a version other than the expected one",
      { deployment: deploymentFor(GOOD), version: versionFor(GOOD) },
      { ...options, expectedVersionId: OTHER },
      `${WORKER} serves ${GOOD}, not the expected ${OTHER}`,
    ],
    [
      "a version view for another id",
      { deployment: deploymentFor(GOOD), version: versionFor(OTHER) },
      options,
      `versions view did not return the active version ${GOOD}`,
    ],
    [
      "an untagged active version",
      { deployment: deploymentFor(GOOD), version: { id: GOOD, annotations: {} } },
      options,
      `the active version ${GOOD} has no tag (uploaded without --tag, or created by a secret change)`,
    ],
    [
      "a different tag",
      { deployment: deploymentFor(GOOD), version: versionFor(GOOD, OTHER_SHA) },
      options,
      `the active version ${GOOD} is tagged ${OTHER_SHA}, not ${SHA}`,
    ],
  ];
  assert.equal(rows.length, 10);
  for (const [label, state, opts, message] of rows) {
    assert.throws(() => validateDeploymentIdentity(state, opts), { message }, label);
  }
});

test("read > asks wrangler for the deployment, then for its one version", () => {
  const fake = fakeRun([JSON.stringify(deploymentFor(GOOD)), JSON.stringify(versionFor(GOOD))]);
  const state = readDeploymentState({ worker: WORKER, run: fake.run });
  assert.deepEqual(fake.calls, [
    ["deployments", "status", "--name", WORKER, "--json"],
    ["versions", "view", GOOD, "--name", WORKER, "--json"],
  ]);
  assert.equal(state.version.id, GOOD);

  const statusOnly = fakeRun([JSON.stringify(deploymentFor(GOOD))]);
  assert.deepEqual(readDeploymentStatus({ worker: WORKER, run: statusOnly.run }), deploymentFor(GOOD));
  assert.deepEqual(statusOnly.calls, [["deployments", "status", "--name", WORKER, "--json"]]);

  const viewOnly = fakeRun([JSON.stringify(versionFor(GOOD))]);
  assert.equal(readVersion({ worker: WORKER, versionId: GOOD, run: viewOnly.run }).id, GOOD);
  assert.deepEqual(viewOnly.calls, [["versions", "view", GOOD, "--name", WORKER, "--json"]]);
});

test("read > skips the version read for a split deployment", () => {
  const fake = fakeRun([
    JSON.stringify({
      versions: [
        { version_id: GOOD, percentage: 50 },
        { version_id: OTHER, percentage: 50 },
      ],
    }),
  ]);
  const state = readDeploymentState({ worker: WORKER, run: fake.run });
  assert.equal(fake.calls.length, 1);
  assert.equal(state.version, null);
});

test("read > fails closed on output that is not JSON and passes a runner error through unchanged", () => {
  assert.throws(
    () => readDeploymentStatus({ worker: WORKER, run: fakeRun(["not json"]).run }),
    { message: "wrangler deployments status --json did not print JSON" },
  );
  assert.throws(
    () => readVersion({ worker: WORKER, versionId: GOOD, run: fakeRun(["{"]).run }),
    { message: "wrangler versions view --json did not print JSON" },
  );
  const failure = new Error("runner refused");
  assert.throws(
    () => readDeploymentState({ worker: WORKER, run: fakeRun([failure]).run }),
    (error) => error === failure,
  );
});

test("main > needs an injected runner factory", () => {
  const out = [];
  const err = [];
  assert.throws(
    () =>
      main({
        env: validEnv(),
        stdout: writer(out),
        stderr: writer(err),
        registry: REGISTRY,
        installedVersion: readWranglerPin(),
      }),
    {
      name: "TypeError",
      message: "main needs makeRunner (the CLI passes createWranglerRunner)",
    },
  );
  assert.deepEqual(out, []);
  assert.deepEqual(err, []);
});

test("main > prints one PASS line and exits 0", () => {
  const out = [];
  const err = [];
  const calls = [];
  const fake = fakeRun([
    JSON.stringify(deploymentFor(GOOD)),
    JSON.stringify(versionFor(GOOD)),
  ]);
  const code = main({
    env: validEnv(),
    stdout: writer(out),
    stderr: writer(err),
    makeRunner: (options) => {
      calls.push(options);
      return fake.run;
    },
    registry: REGISTRY,
    installedVersion: readWranglerPin(),
  });
  assert.equal(code, 0);
  assert.deepEqual(out, [
    `[cloudflare-deployment] PASS ${WORKER} (preview) serves version ${GOOD} tagged ${SHA} at 100%\n`,
  ]);
  assert.deepEqual(err, []);
  assert.deepEqual(calls, [{ accountId: ACCOUNT }]);
});

test("main > exits 1 with a FAIL line and never echoes wrangler's JSON", () => {
  const out = [];
  const err = [];
  const fake = fakeRun([
    JSON.stringify(deploymentFor(GOOD)),
    JSON.stringify(versionFor(GOOD, OTHER_SHA)),
  ]);
  const code = main({
    env: validEnv(),
    stdout: writer(out),
    stderr: writer(err),
    makeRunner: () => fake.run,
    registry: REGISTRY,
    installedVersion: readWranglerPin(),
  });
  assert.equal(code, 1);
  assert.deepEqual(out, []);
  assert.deepEqual(err, [
    `[cloudflare-deployment] FAIL the active version ${GOOD} is tagged ${OTHER_SHA}, not ${SHA}\n`,
  ]);
  assert.ok(!out.join("").includes(BINDING));
  assert.ok(!err.join("").includes(BINDING));
});

test("main > refuses before any Cloudflare call", () => {
  const pin = readWranglerPin();
  const env = validEnv();
  const rows = [
    [
      "an invalid registry",
      { registry: { schema: 2, workers: REGISTRY.workers } },
      "infra/cloudflare/workers.json is invalid: schema must be 1",
    ],
    [
      "no Worker name",
      { env: { ...env, CLOUDFLARE_WORKER_NAME: "" } },
      "CLOUDFLARE_WORKER_NAME is required",
    ],
    [
      "an unregistered Worker",
      { env: { ...env, CLOUDFLARE_WORKER_NAME: "gogocash-unknown" } },
      "gogocash-unknown is not a registered Worker (infra/cloudflare/workers.json)",
    ],
    [
      "a malformed expected SHA",
      { env: { ...env, CLOUDFLARE_EXPECTED_SHA: "main" } },
      "CLOUDFLARE_EXPECTED_SHA must be a 40-hex lowercase commit SHA",
    ],
    [
      "a malformed account id",
      { env: { ...env, CLOUDFLARE_ACCOUNT_ID: "not-an-account" } },
      "CLOUDFLARE_ACCOUNT_ID must be the 32-hex GoGoCash account id (the same login reaches another account)",
    ],
    [
      "a wrangler that differs from the pin",
      { installedVersion: "0.0.0" },
      `wrangler 0.0.0 is installed, but infra/cloudflare/package.json pins ${pin}; run npm ci`,
    ],
  ];
  for (const [label, override, reason] of rows) {
    const out = [];
    const err = [];
    const calls = [];
    const code = main({
      env,
      stdout: writer(out),
      stderr: writer(err),
      makeRunner: (options) => {
        calls.push(options);
        return () => {
          throw new Error("no wrangler call may run");
        };
      },
      registry: REGISTRY,
      installedVersion: pin,
      ...override,
    });
    assert.equal(code, 2, label);
    assert.deepEqual(out, [], label);
    assert.deepEqual(err, [`[cloudflare-deployment] ${reason}\n`], label);
    assert.deepEqual(calls, [], label);
  }
});

test("runner > runs the pinned wrangler from an empty temp directory with metrics off and the pinned account", () => {
  const seen = {};
  const run = createWranglerRunner({
    accountId: ACCOUNT,
    baseEnv: { PATH: "/usr/bin" },
    execFile: (file, args, options) => {
      Object.assign(seen, { file, args, options, existedDuringCall: existsSync(options.cwd) });
      return "fake stdout";
    },
  });
  assert.equal(run(["versions", "view", GOOD, "--name", WORKER, "--json"]), "fake stdout");
  assert.equal(seen.file, join(REPO_ROOT, "node_modules/.bin/wrangler"));
  assert.deepEqual(seen.args, ["versions", "view", GOOD, "--name", WORKER, "--json"]);
  assert.deepEqual(Object.keys(seen.options).sort(), [
    "cwd",
    "encoding",
    "env",
    "maxBuffer",
    "stdio",
    "timeout",
  ]);
  assert.equal(seen.options.encoding, "utf8");
  assert.deepEqual(seen.options.stdio, ["ignore", "pipe", "pipe"]);
  assert.equal(seen.options.timeout, 120000);
  assert.equal(seen.options.maxBuffer, 16777216);
  assert.deepEqual(seen.options.env, {
    PATH: "/usr/bin",
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    WRANGLER_SEND_METRICS: "false",
  });
  assert.equal(seen.existedDuringCall, true);
  assert.ok(seen.options.cwd.startsWith(join(tmpdir(), "gogocash-wrangler-")));
  assert.ok(!seen.options.cwd.startsWith(REPO_ROOT));
  assert.equal(existsSync(seen.options.cwd), false);
});

test("runner > reports a failed call by exit code or timeout with one redacted stderr line", () => {
  const seen = [];
  const failing = (error) =>
    createWranglerRunner({
      accountId: ACCOUNT,
      baseEnv: { PATH: "/usr/bin" },
      execFile: (file, args, options) => {
        seen.push(options.cwd);
        throw error;
      },
    });

  const exitRun = failing(
    Object.assign(new Error("x"), {
      status: 1,
      stderr:
        "✘ [ERROR] A request to the Cloudflare API (/accounts/" +
        "ab".repeat(16) +
        "/workers/scripts/w/versions/v) failed.\nsecond line",
    }),
  );
  assert.throws(
    () => exitRun(["versions", "view", "v", "--name", "w", "--json"]),
    (error) =>
      error.message ===
        "wrangler versions view failed (exit 1): [ERROR] A request to the Cloudflare API (/accounts/<account>/workers/scripts/w/versions/v) failed." &&
      error.status === 1,
  );

  const timedOut = failing(Object.assign(new Error("spawnSync"), { code: "ETIMEDOUT", stderr: "" }));
  assert.throws(
    () => timedOut(["deployments", "status", "--name", "w", "--json"]),
    { message: "wrangler deployments status failed (timed out)" },
  );

  assert.equal(seen.length, 2);
  for (const cwd of seen) assert.equal(existsSync(cwd), false);
});

test("runner > refuses the real wrangler under node --test", {
  skip: process.env.NODE_TEST_CONTEXT ? false : "runs only under node --test",
}, () => {
  assert.throws(() => createWranglerRunner({ accountId: ACCOUNT }), /inject execFile/);
});

test("cli > still runs through a symlinked path", () => {
  const dir = mkdtempSync(join(tmpdir(), "gogocash-cf-identity-"));
  try {
    symlinkSync(REPO_ROOT, join(dir, "repo"), "dir");
    const result = spawnSync(
      process.execPath,
      [join(dir, "repo", "scripts", "cloudflare-deployment-identity.mjs")],
      { cwd: dir, env: { PATH: process.env.PATH }, encoding: "utf8" },
    );
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /CLOUDFLARE_WORKER_NAME is required/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli > still runs through a symlinked path with --preserve-symlinks-main", () => {
  const dir = mkdtempSync(join(tmpdir(), "gogocash-cf-identity-"));
  try {
    symlinkSync(REPO_ROOT, join(dir, "repo"), "dir");
    const result = spawnSync(
      process.execPath,
      [
        "--preserve-symlinks-main",
        join(dir, "repo", "scripts", "cloudflare-deployment-identity.mjs"),
      ],
      { cwd: dir, env: { PATH: process.env.PATH }, encoding: "utf8" },
    );
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /CLOUDFLARE_WORKER_NAME is required/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli > refuses without CLOUDFLARE_WORKER_NAME", () => {
  const result = spawnSync(process.execPath, ["scripts/cloudflare-deployment-identity.mjs"], {
    cwd: REPO_ROOT,
    env: { PATH: process.env.PATH },
    encoding: "utf8",
  });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /CLOUDFLARE_WORKER_NAME is required/);
});
