// W1 S5 kit: the JWT_ADMIN_SECRET rotation (design A1-A11). Every child is a
// recording fake; nothing spawns a real wrangler or railway, and no prompt reads
// a real terminal. The secret is a fixed value so the no-leak checks are exact.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  KEYCHAIN_RAILWAY,
  RAILWAY_DENY,
  RAILWAY_PREVIEW,
  RotateError,
  assertNoDenyId,
  checkSecretContract,
  newSecret,
  railwayEnv,
  railwayIdentityRule,
  runRotate,
  wranglerEnv,
} from "../w1-s5/rotate.mjs";
import { createExec } from "../w1-s5/runners.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..", "..");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const BASE = "11111111-2222-4333-8444-555555555555";
const NEW = "66666666-7777-4888-8999-aaaaaaaaaaaa";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const VALUE = Buffer.alloc(48, 7).toString("base64url");
const TOKEN = ["railway", "fixture", "token", "value"].join("-");
// Nest's latest deployment before the redeploy (OLD_DEPLOY) and the one the redeploy creates (NEW_DEPLOY).
const OLD_DEPLOY = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const NEW_DEPLOY = "ffffffff-1111-4222-8333-444444444444";
const NEST_WAIT_MS = 15000;
const NEST_POLLS = 40;
const UNRELATED_DEPLOY = "12345678-abcd-4abc-8def-123456789abc";

/** Version detail fields returned by wrangler versions view, without secret values. */
const resources = () => ({
  script: { etag: "fixture-script-content-etag" },
  script_runtime: { compatibility_date: "2026-10-01", compatibility_flags: ["nodejs_compat"] },
  bindings: [
    { name: "JWT_ADMIN_SECRET", type: "secret_text" },
    { name: "ADMIN_NATIVE_SESSION_ENABLED", type: "plain_text", text: "" },
    { name: "HYPERDRIVE", type: "hyperdrive", id: "0123456789abcdef0123456789abcdef" },
  ],
});

const project = () => ({
  id: RAILWAY_PREVIEW.project,
  name: RAILWAY_PREVIEW.projectName,
  environments: {
    edges: [
      {
        node: {
          id: RAILWAY_PREVIEW.environment,
          name: RAILWAY_PREVIEW.environmentName,
          serviceInstances: {
            edges: [{ node: { serviceId: RAILWAY_PREVIEW.service, latestDeployment: { id: OLD_DEPLOY, status: "SUCCESS" } } }],
          },
        },
      },
    ],
  },
  services: { edges: [{ node: { id: RAILWAY_PREVIEW.service, name: RAILWAY_PREVIEW.serviceName } }] },
});

/** A railway status payload whose preview API instance reports the given latest deployment. */
const withNestDeployment = (payload, deployment) => {
  const copy = structuredClone(payload);
  copy.environments.edges[0].node.serviceInstances.edges[0].node.latestDeployment = deployment;
  return copy;
};

/**
 * Recording runners. `failOn` names a child ("railway redeploy") that exits 1, and `echo` makes it echo its stdin.
 * The first `railway status` is the preflight. Each later one is a Nest poll: `nestPolls` lists the latest
 * deployment it reports ({id, status}), or "unreadable" for a failed read; the last entry repeats.
 * `readErrors` maps a wrangler subcommand to an error it throws, and `deploymentsErrors` lists the error (or null)
 * for each `deployments status` call in order. `keychainError` is thrown by the Keychain read.
 */
function fakes({
  failOn = null,
  echo = false,
  statusCode = 0,
  statusProject = project(),
  versions = [{ id: BASE, annotations: { "workers/tag": SHA } }],
  percentage = 100,
  bulkStdout = `Created version ${NEW} with 1 secrets.\n`,
  answers = ["gogocash-admin-api-preview", "deployed"],
  nestPolls = [{ id: NEW_DEPLOY, status: "SUCCESS" }],
  readErrors = {},
  deploymentsErrors = [],
  keychainError = null,
  baseResources = resources(),
  newResources = resources(),
  viewErrors = {},
  redeployStdout = JSON.stringify({ id: NEW_DEPLOY }),
} = {}) {
  const calls = { exec: [], wrangler: [], prompts: [], keychain: [], pauses: [] };
  const remaining = [...answers];
  let statusReads = 0;
  let deploymentsReads = 0;
  const exec = (file, args, options) => {
    calls.exec.push({ file, args: [...args], env: { ...(options.env ?? {}) }, input: options.input ?? "" });
    const verb = ["status", "redeploy"].includes(args[0]) ? args[0] : args.slice(0, 2).join(" ");
    const key = `${file.endsWith("railway") ? "railway" : "wrangler"} ${verb}`;
    const reply = (status, stdout) => ({ status, signal: null, timedOut: false, stdout: echo ? `${stdout}${options.input ?? ""}` : stdout, stderr: echo ? options.input ?? "" : "" });
    if (key === failOn) return reply(1, "");
    if (key === "railway status") {
      statusReads += 1;
      if (statusReads === 1) return reply(statusCode, JSON.stringify(statusProject));
      const poll = nestPolls[Math.min(statusReads - 2, nestPolls.length - 1)];
      if (poll === "unreadable") return reply(1, "");
      return reply(0, JSON.stringify(withNestDeployment(statusProject, poll)));
    }
    if (key === "wrangler versions secret") return reply(0, bulkStdout);
    if (key === "railway redeploy") return reply(0, redeployStdout);
    return reply(0, "");
  };
  const wrangler = (args) => {
    calls.wrangler.push([...args]);
    const readError = readErrors[args.slice(0, 2).join(" ")];
    if (readError !== undefined) throw readError;
    if (args[0] === "versions" && args[1] === "list") return JSON.stringify(versions);
    if (args[0] === "deployments") {
      deploymentsReads += 1;
      const failure = deploymentsErrors[deploymentsReads - 1];
      if (failure !== undefined && failure !== null) throw failure;
      return JSON.stringify({ versions: [{ version_id: NEW, percentage }] });
    }
    if (args[0] === "versions" && args[1] === "view") {
      if (viewErrors[args[2]] !== undefined) throw viewErrors[args[2]];
      return JSON.stringify({ id: args[2], annotations: { "workers/tag": SHA }, resources: args[2] === BASE ? baseResources : newResources });
    }
    throw new Error(`unexpected wrangler read ${args.join(" ")}`);
  };
  const runners = {
    exec,
    wrangler,
    keychain: (item) => {
      calls.keychain.push(item);
      if (keychainError !== null) throw keychainError;
      return `${TOKEN}\n`;
    },
    sleep: async (ms) => {
      calls.pauses.push(ms);
    },
    installedWranglerVersion: () => "4.146.0",
    readWranglerPin: () => "4.146.0",
  };
  const out = [];
  const err = [];
  const io = {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT },
    isTTY: true,
    random: (size) => Buffer.alloc(size, 7),
    now: () => Date.UTC(2026, 9, 15),
    readLine: async (prompt) => {
      calls.prompts.push(prompt);
      return remaining.length > 0 ? remaining.shift() : null;
    },
  };
  const contract = { rotated: ["JWT_ADMIN_SECRET"], generationVars: ["ADMIN_NATIVE_SESSION_GENERATION", "ADMIN_MCP_SESSION_GENERATION"] };
  return { calls, runners, io, out: () => out.join("\n"), err: () => err.join("\n"), contract };
}

const apply = (f, extra = {}) => runRotate({ apply: true, railwayAuth: "login", io: f.io, runners: f.runners, contract: f.contract, ...extra });
const codeOf = async (run) => {
  try {
    await run();
  } catch (error) {
    if (error instanceof RotateError) return error.exitCode;
    throw error;
  }
  return 0;
};
/** Everything that may not carry the secret: child argv, wrangler reads and printed output. Stdin and env are checked separately. */
const argvAndOutput = (f) => JSON.stringify(f.calls.exec.map((call) => [call.file, call.args])) + JSON.stringify(f.calls.wrangler) + f.out() + f.err();
/** No Railway write (variable set or redeploy) was started. */
const noRailwayWrite = (f) => f.calls.exec.every((call) => !(call.file.endsWith("railway") && ["variable", "redeploy"].includes(call.args[0])));
const errorOf = async (run) => {
  try {
    await run();
  } catch (error) {
    if (error instanceof RotateError) return error;
    throw error;
  }
  return null;
};

test("A1: a dry run calls no runner, no random and no prompt, and names the secret, both targets, the order and both auth paths", async () => {
  const f = fakes();
  f.io.random = () => {
    throw new Error("random must not run");
  };
  f.io.readLine = () => {
    throw new Error("readLine must not run");
  };
  assert.equal(await runRotate({ apply: false, railwayAuth: null, io: f.io, runners: f.runners, contract: f.contract }), 0);
  assert.equal(f.calls.exec.length + f.calls.wrangler.length + f.calls.keychain.length, 0);
  const text = f.out();
  for (const token of ["JWT_ADMIN_SECRET", "gogocash-admin-api-preview", "gogocash-api-preview", "--railway-auth login", "--railway-auth keychain", "6 wait until Nest's new deployment is SUCCESS"]) {
    assert.ok(text.includes(token), token);
  }
});

test("A2: the login path runs its children in order; the secret goes only to stdin; each env is scoped", async () => {
  const f = fakes();
  assert.equal(await apply(f), 0);
  const order = f.calls.exec.map((call) => `${call.file.endsWith("railway") ? "railway" : "wrangler"} ${["status", "redeploy"].includes(call.args[0]) ? call.args[0] : call.args.slice(0, 2).join(" ")}`);
  assert.deepEqual(order, ["railway status", "wrangler versions secret", "railway variable set", "railway redeploy", "railway status"]);
  assert.deepEqual(f.calls.wrangler.map((args) => args.slice(0, 2).join(" ")), ["versions list", "versions view", "deployments status", "versions view", "deployments status", "versions view"]);
  assert.equal(f.calls.prompts.length, 2);

  const upload = f.calls.exec[1];
  assert.ok(upload.args.includes("--tag") && upload.args[upload.args.indexOf("--tag") + 1] === SHA);
  assert.ok(upload.args.includes("--message"));
  assert.equal(upload.input, JSON.stringify({ JWT_ADMIN_SECRET: VALUE }));
  assert.equal(f.calls.exec[2].input, VALUE);
  assert.equal(upload.env.WRANGLER_LOG_SANITIZE, "true");
  assert.equal(upload.env.WRANGLER_WRITE_LOGS, "false");
  assert.equal(upload.env.WRANGLER_LOG, "log");
  assert.equal(upload.env.WRANGLER_SEND_METRICS, "false");
  assert.equal(upload.env.CLOUDFLARE_ACCOUNT_ID, ACCOUNT);
  assert.ok(Object.keys(upload.env).every((key) => !key.startsWith("RAILWAY_")));
  for (const call of f.calls.exec.slice(0, 1)) {
    assert.ok(Object.keys(call.env).every((key) => !key.startsWith("WRANGLER_") && !key.startsWith("CLOUDFLARE_") && !key.startsWith("RAILWAY_")));
  }
  assert.equal(argvAndOutput(f).includes(VALUE), false, "the value is in no argv or output");
  assert.ok(f.out().includes(`w1-s5: rotated: JWT_ADMIN_SECRET (Nest preview, gogocash-admin-api-preview ${NEW})`));
});

test("A3: the keychain token is the railway child's RAILWAY_TOKEN only, and is never in argv, a wrangler env or output", async () => {
  const f = fakes();
  assert.equal(await apply(f, { railwayAuth: "keychain" }), 0);
  assert.deepEqual(f.calls.keychain, [KEYCHAIN_RAILWAY]);
  for (const call of f.calls.exec.filter((entry) => entry.file.endsWith("railway"))) {
    assert.equal(call.env.RAILWAY_TOKEN, TOKEN);
  }
  for (const call of f.calls.exec.filter((entry) => !entry.file.endsWith("railway"))) {
    assert.equal(Object.values(call.env).includes(TOKEN), false);
  }
  assert.equal(argvAndOutput(f).includes(TOKEN), false);
});

test("A4: a child that echoes its stdin, raw or JSON-escaped, leaks nothing, at every write step", async () => {
  for (const failOn of [null, "wrangler versions secret", "railway variable set", "railway redeploy"]) {
    const f = fakes({ echo: true, failOn });
    await codeOf(() => apply(f));
    const escaped = JSON.stringify(VALUE).slice(1, -1);
    for (const secret of [VALUE, escaped, TOKEN]) {
      assert.equal(f.out().includes(secret) || f.err().includes(secret), false, `${failOn}: ${secret.length} characters leaked`);
    }
  }
});

test("A5: the secret is 64 base64url characters from exactly 48 random bytes", () => {
  let asked = null;
  const value = newSecret((size) => {
    asked = size;
    return Buffer.alloc(48, 7);
  });
  assert.equal(asked, 48);
  assert.equal(value.length, 64);
  assert.match(value, /^[A-Za-z0-9_-]{64}$/);
});

test("A6: each partial failure exits 1 with its recovery line, and a failed upload or abort makes no Railway write", async () => {
  const silent = fakes({ bulkStdout: "no version here\n" });
  assert.equal(await codeOf(() => apply(silent)), 1);
  assert.ok(noRailwayWrite(silent), "no Railway write after a silent upload");

  const refused = fakes({ failOn: "wrangler versions secret" });
  assert.equal(await codeOf(() => apply(refused)), 1);
  assert.ok(noRailwayWrite(refused));

  const aborted = fakes({ answers: ["gogocash-admin-api-preview", "abort"] });
  assert.equal(await codeOf(() => apply(aborted)), 1);
  assert.ok(noRailwayWrite(aborted));

  const mismatch = fakes({ percentage: 50, answers: ["gogocash-admin-api-preview", "deployed", "deployed", "deployed"] });
  assert.equal(await codeOf(() => apply(mismatch)), 1);
  assert.ok(noRailwayWrite(mismatch), "no Railway write after three identity mismatches");

  const staged = fakes({ failOn: "railway variable set" });
  const stagedError = await errorOf(() => apply(staged));
  assert.equal(stagedError?.exitCode, 1);
  assert.equal(staged.calls.exec.some((call) => call.args[0] === "redeploy"), false, "no redeploy after a failed variable set");
  assert.match(stagedError.message, /the Worker serves the new secret and Nest the old one/);

  const live = fakes({ failOn: "railway redeploy" });
  const liveError = await errorOf(() => apply(live));
  assert.equal(liveError?.exitCode, 1);
  assert.match(liveError.message, /the new value is staged on Nest, not live/);

  // The redeploy exits 0, but the deployment it created never goes live: rotated must not print.
  for (const status of ["FAILED", "CRASHED", "REMOVED"]) {
    const notLive = fakes({ nestPolls: [{ id: NEW_DEPLOY, status }] });
    const notLiveError = await errorOf(() => apply(notLive));
    assert.equal(notLiveError?.exitCode, 1, status);
    assert.match(notLiveError.message, /secret revocation remains unverified.*old secret may still work/, status);
    assert.match(notLiveError.message, new RegExp(`the new deployment ended ${status}`), status);
    assert.equal(notLive.out().includes("w1-s5: rotated:"), false, status);
    assert.equal(notLive.out().includes("ledger: w1-admin-session-rotation"), false, status);
    assert.equal(argvAndOutput(notLive).includes(VALUE), false, status);
  }
});

test("A7: each precondition refuses before the step it guards, and the confirmation is checked before any value is made", async () => {
  const notTty = fakes();
  notTty.io.isTTY = false;
  assert.equal(await codeOf(() => apply(notTty)), 2);
  assert.equal(notTty.calls.exec.length, 0);

  for (const name of ["RAILWAY_TOKEN", "RAILWAY_API_TOKEN"]) {
    const inherited = fakes();
    inherited.io.env[name] = "x";
    assert.equal(await codeOf(() => apply(inherited)), 2, name);
  }
  const badAccount = fakes();
  badAccount.io.env.CLOUDFLARE_ACCOUNT_ID = "not-an-account";
  assert.equal(await codeOf(() => apply(badAccount)), 2);
  const pin = fakes();
  pin.runners.installedWranglerVersion = () => "4.147.0";
  assert.equal(await codeOf(() => apply(pin)), 2);

  assert.equal(await codeOf(() => apply(fakes({ statusCode: 1 }))), 4);

  const variants = {
    "project id or name": { ...project(), id: "00000000-0000-4000-8000-000000000000" },
    "environment id or name": { ...project(), environments: { edges: [{ node: { id: "00000000-0000-4000-8000-000000000001", name: "preview", serviceInstances: { edges: [] } } }] } },
    "service id": { ...project(), services: { edges: [{ node: { id: "00000000-0000-4000-8000-000000000002", name: RAILWAY_PREVIEW.serviceName } }] } },
    instance: { ...project(), environments: { edges: [{ node: { id: RAILWAY_PREVIEW.environment, name: "preview", serviceInstances: { edges: [] } } }] } },
  };
  for (const [rule, payload] of Object.entries(variants)) {
    const error = await errorOf(() => apply(fakes({ statusProject: payload })));
    assert.equal(error?.exitCode, 2, rule);
    assert.ok(error.message.includes(rule), rule);
  }

  const production = fakes({
    statusProject: {
      ...project(),
      environments: { edges: [...project().environments.edges, { node: { id: RAILWAY_DENY.environment, name: "production", serviceInstances: { edges: [] } } }] },
    },
  });
  assert.equal(await codeOf(() => apply(production, { railwayAuth: "keychain" })), 2);

  assert.equal(await codeOf(() => apply(fakes({ versions: [] }))), 4);
  assert.equal(await codeOf(() => apply(fakes({ versions: [{ id: BASE, annotations: { "workers/tag": "not-a-sha" } }] }))), 4);

  let randomCalled = false;
  const unconfirmed = fakes({ answers: ["nope"] });
  unconfirmed.io.random = () => {
    randomCalled = true;
    return Buffer.alloc(48, 7);
  };
  assert.equal(await codeOf(() => apply(unconfirmed)), 2);
  assert.equal(randomCalled, false);
});

test("A8: the pins equal those in railway-apply-secrets.sh, and no argv may carry a production id", () => {
  const script = readFileSync(join(ROOT, "scripts", "railway-apply-secrets.sh"), "utf8");
  for (const value of [RAILWAY_PREVIEW.project, RAILWAY_PREVIEW.environment, RAILWAY_DENY.environment, RAILWAY_PREVIEW.service, RAILWAY_DENY.service]) {
    assert.ok(script.includes(value), value);
  }
  assert.match(script, /PROJECT_NAME="GoGoCash"/);
  assert.match(script, /API_SERVICE="gogocash-api-preview"/);
  assert.match(script, /--stdin\s+\\\s+--skip-deploys/);
  assert.match(script, /railway redeploy[\s\S]*?--yes/);
  assert.throws(() => assertNoDenyId(["variable", "set", RAILWAY_DENY.service]), { exitCode: 2 });
  assert.doesNotThrow(() => assertNoDenyId(["status", RAILWAY_PREVIEW.project]));
});

test("A9: the contract is exactly the one admin-api secret, and a fixture with two secrets exits 2", () => {
  const parity = JSON.parse(readFileSync(join(ROOT, "apps", "admin-api", "env-parity.json"), "utf8"));
  const registry = JSON.parse(readFileSync(join(ROOT, "infra", "cloudflare", "workers.json"), "utf8")).workers.find((entry) => entry.name === "gogocash-admin-api-preview");
  const contract = checkSecretContract(parity, registry);
  assert.deepEqual(contract.rotated, ["JWT_ADMIN_SECRET"]);
  assert.ok(contract.generationVars.length > 0 && contract.generationVars.every((name) => name.endsWith("_SESSION_GENERATION")));
  assert.equal(contract.rotated.some((name) => contract.generationVars.includes(name)), false);
  const twoSecrets = { ...parity, secrets: [{ name: "JWT_ADMIN_SECRET" }, { name: "OTHER_SECRET" }] };
  assert.throws(() => checkSecretContract(twoSecrets, registry), { exitCode: 2 });
});

test("A10: the closing lines come in order: the values file, the smoke checklist, knownGood, then the ledger", async () => {
  const f = fakes();
  assert.equal(await apply(f), 0);
  const lines = f.out().split("\n");
  const at = (needle) => lines.findIndex((line) => line.includes(needle));
  const order = [at("next: remove JWT_ADMIN_SECRET"), at("smoke checklist"), at("knownGood for"), at("ledger: w1-admin-session-rotation")];
  assert.ok(order.every((index) => index >= 0), `all four present: ${order}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});

test("A11: the exec runner runs each child in a fresh temp directory and removes it on success, failure and timeout", () => {
  const seen = [];
  const exec = createExec({
    spawn: (file, args, options) => {
      seen.push(options.cwd);
      if (args[0] === "timeout") return { status: null, signal: "SIGTERM", error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }), stdout: "", stderr: "" };
      if (args[0] === "fail") throw Object.assign(new Error("spawn failed"), { code: "EPERM" });
      return { status: 0, signal: null, stdout: "ok", stderr: "" };
    },
  });
  assert.equal(exec("node", ["ok"], { input: "x", env: {} }).status, 0);
  assert.equal(exec("node", ["timeout"], { env: {} }).timedOut, true);
  assert.throws(() => exec("node", ["fail"], { env: {} }), { code: "EPERM" });
  assert.equal(seen.length, 3);
  for (const cwd of seen) assert.equal(existsSync(cwd), false, "temp dir removed");
});

test("A12: a failed read that must succeed exits 4 with the subcommand and the status, never the runner's stderr, and no write runs", async () => {
  const f = fakes({ readErrors: { "versions list": Object.assign(new Error("wrangler versions list failed (exit 1): SENTINEL-STDERR"), { status: 1 }) } });
  const error = await errorOf(() => apply(f));
  assert.equal(error?.exitCode, 4);
  assert.equal(error.message, "wrangler versions list failed (exit 1)");
  assert.equal(argvAndOutput(f).includes("SENTINEL-STDERR"), false, "the runner's stderr is never printed");
  assert.equal(f.calls.exec.some((call) => call.file.endsWith("wrangler")), false, "no upload after a failed read");
  assert.ok(noRailwayWrite(f));
});

test("A13: deployments status is information only: a failure prints unknown, a Worker with no deployments prints none, and the run completes", async () => {
  const failed = fakes({ deploymentsErrors: [Object.assign(new Error("wrangler deployments status failed (exit 1): SENTINEL-STDERR"), { status: 1 })] });
  assert.equal(await apply(failed), 0);
  assert.match(failed.out(), /^w1-s5: deployed: unknown/m);
  assert.equal(argvAndOutput(failed).includes("SENTINEL-STDERR"), false);
  assert.ok(failed.out().includes(`w1-s5: rotated: JWT_ADMIN_SECRET (Nest preview, gogocash-admin-api-preview ${NEW})`));

  const never = fakes({
    deploymentsErrors: [Object.assign(new Error("wrangler deployments status failed (exit 1): [ERROR] The Worker gogocash-admin-api-preview has no deployments."), { status: 1 })],
  });
  assert.equal(await apply(never), 0);
  assert.match(never.out(), /^w1-s5: deployed: none$/m);
});

test("A14: an identity read that fails prints the subcommand and the status only, and the check runs again", async () => {
  const f = fakes({
    deploymentsErrors: [null, Object.assign(new Error("wrangler deployments status failed (exit 1): SENTINEL-STDERR"), { status: 1 })],
    answers: ["gogocash-admin-api-preview", "deployed", "deployed"],
  });
  assert.equal(await apply(f), 0);
  assert.match(f.err(), /^w1-s5: identity: wrangler deployments status failed \(exit 1\)$/m);
  assert.equal(argvAndOutput(f).includes("SENTINEL-STDERR"), false);
  assert.equal(f.calls.prompts.length, 3, "confirm, the deploy prompt, and one re-check");
});

test("A15: a Keychain read that fails exits 4 before any Railway call", async () => {
  const f = fakes({ keychainError: Object.assign(new Error("keychain read failed (exit 5)"), { code: "KEYCHAIN_FAILED" }) });
  const error = await errorOf(() => apply(f, { railwayAuth: "keychain" }));
  assert.equal(error?.exitCode, 4);
  assert.equal(f.calls.exec.length, 0);
});

test("A16: rotated waits for Nest: a new deployment that is BUILDING and then SUCCESS exits 0, and the old SUCCESS deployment is not evidence", async () => {
  const f = fakes({
    nestPolls: [
      { id: OLD_DEPLOY, status: "SUCCESS" },
      { id: NEW_DEPLOY, status: "BUILDING" },
      { id: NEW_DEPLOY, status: "SUCCESS" },
    ],
  });
  assert.equal(await apply(f), 0);
  assert.equal(f.calls.exec.filter((call) => call.args[0] === "status").length, 4, "the preflight and three polls");
  assert.deepEqual(f.calls.pauses, [NEST_WAIT_MS, NEST_WAIT_MS]);
  const text = f.out();
  assert.ok(text.indexOf("w1-s5: nest deployment: BUILDING") >= 0);
  assert.ok(text.indexOf("w1-s5: nest deployment: SUCCESS") > text.indexOf("w1-s5: nest deployment: BUILDING"));
  assert.ok(text.indexOf("w1-s5: rotated:") > text.indexOf("w1-s5: nest deployment: SUCCESS"), "rotated prints after convergence");
});

test("A17: a new deployment that never converges exits 1 after 40 polls, and a poll that cannot be read is retried", async () => {
  const stuck = fakes({ nestPolls: [{ id: NEW_DEPLOY, status: "BUILDING" }] });
  const error = await errorOf(() => apply(stuck));
  assert.equal(error?.exitCode, 1);
  assert.match(error.message, /secret revocation remains unverified.*old secret may still work/);
  assert.match(error.message, new RegExp(`did not converge within ${NEST_POLLS} polls`));
  assert.equal(stuck.calls.exec.filter((call) => call.args[0] === "status").length, NEST_POLLS + 1, "the preflight and every poll");
  assert.equal(stuck.calls.pauses.length, NEST_POLLS - 1, "no wait after the last poll");
  assert.equal(stuck.out().includes("w1-s5: rotated:"), false);

  const flaky = fakes({ nestPolls: ["unreadable", { id: NEW_DEPLOY, status: "SUCCESS" }] });
  assert.equal(await apply(flaky), 0);
});

test("A18: railwayEnv drops every inherited Railway, Wrangler and Cloudflare key, and adds RAILWAY_TOKEN only when a token is given", () => {
  const parent = { PATH: "/bin", HOME: "/home/x", RAILWAY_TOKEN: "t", RAILWAY_API_TOKEN: "t2", WRANGLER_LOG: "debug", CLOUDFLARE_API_TOKEN: "c" };
  assert.deepEqual(railwayEnv(parent), { PATH: "/bin", HOME: "/home/x" });
  assert.deepEqual(railwayEnv(parent, "tok"), { PATH: "/bin", HOME: "/home/x", RAILWAY_TOKEN: "tok" });
});

test("A19: railwayIdentityRule accepts the preview project, and refuses a keychain token that reaches a second environment", () => {
  assert.equal(railwayIdentityRule(project(), { keychain: false }), null);
  assert.equal(railwayIdentityRule(project(), { keychain: true }), null);
  const reaches = {
    ...project(),
    environments: {
      edges: [...project().environments.edges, { node: { id: RAILWAY_DENY.environment, name: "production", serviceInstances: { edges: [] } } }],
    },
  };
  assert.equal(railwayIdentityRule(reaches, { keychain: false }), null);
  assert.equal(railwayIdentityRule(reaches, { keychain: true }), "keychain token reaches more than the preview environment");
});

test("the wrangler env and the railway env carry exactly the scoping the kit promises", () => {
  const parent = { PATH: "/bin", WRANGLER_LOG: "debug", RAILWAY_TOKEN: "t", CLOUDFLARE_API_TOKEN: "c" };
  const env = wranglerEnv(parent, ACCOUNT);
  assert.equal(env.RAILWAY_TOKEN, undefined);
  assert.equal(env.WRANGLER_LOG, "log");
  assert.equal(env.CLOUDFLARE_ACCOUNT_ID, ACCOUNT);
  assert.equal(env.PATH, "/bin");
});

test("A20: no child of the kit inherits NODE_DEBUG or NODE_OPTIONS: the wrangler and railway envs drop both, and the Keychain read passes a scrubbed env", () => {
  const parent = { PATH: "/bin", NODE_DEBUG: "child_process", NODE_OPTIONS: "--require=/x.cjs", NODE_USE_SYSTEM_CA: "1" };
  assert.deepEqual(railwayEnv(parent), { PATH: "/bin", NODE_USE_SYSTEM_CA: "1" });
  assert.deepEqual(railwayEnv(parent, "tok"), { PATH: "/bin", NODE_USE_SYSTEM_CA: "1", RAILWAY_TOKEN: "tok" });
  const wrangler = wranglerEnv(parent, ACCOUNT);
  assert.equal(wrangler.NODE_DEBUG, undefined);
  assert.equal(wrangler.NODE_OPTIONS, undefined);
  assert.equal(wrangler.PATH, "/bin");
  // The Keychain child is run by runners.mjs, which refuses under node --test; its env is pinned by source here.
  const runners = readFileSync(join(ROOT, "scripts", "migration", "w1-s5", "runners.mjs"), "utf8");
  assert.match(runners, /execFileSync\("\/usr\/bin\/security",[\s\S]*?env: withoutNodeControl\(process\.env\)/);
});

test("A21: another upload during confirmation cannot deploy different code under the recorded base tag", async () => {
  const changed = resources();
  changed.script.etag = "another-upload-etag";
  const f = fakes({ newResources: changed });
  const error = await errorOf(() => apply(f));
  assert.equal(error?.exitCode, 1);
  assert.match(error.message, /uploaded.*not deployed.*resources.*base/i);
  assert.equal(f.calls.prompts.length, 1, "no deploy prompt for changed code");
  assert.ok(noRailwayWrite(f), "Nest unchanged after the source proof fails");
  assert.equal(f.out().includes("w1-s5: rotated:"), false);
});

test("A22: missing, malformed or changed version resource proof fails before deploy and Nest writes", async () => {
  const changedRuntime = resources();
  changedRuntime.script_runtime.compatibility_date = "2026-10-02";
  const changedVar = resources();
  changedVar.bindings[1].text = "true";
  const changedBinding = resources();
  changedBinding.bindings[2].id = "f".repeat(32);
  const missingSecret = resources();
  missingSecret.bindings = missingSecret.bindings.filter((binding) => binding.name !== "JWT_ADMIN_SECRET");
  const badSecret = resources();
  badSecret.bindings[0].type = "plain_text";
  const missingEtag = resources();
  delete missingEtag.script.etag;
  const missingRuntime = resources();
  delete missingRuntime.script_runtime;
  for (const [label, proof] of [
    ["missing", null], ["etag", missingEtag], ["runtime", missingRuntime], ["changed runtime", changedRuntime],
    ["changed var", changedVar], ["changed binding", changedBinding], ["missing secret", missingSecret], ["wrong secret type", badSecret],
  ]) {
    const f = fakes({ newResources: proof });
    const error = await errorOf(() => apply(f));
    assert.equal(error?.exitCode, 1, label);
    assert.equal(f.calls.prompts.length, 1, `${label}: no deploy prompt`);
    assert.ok(noRailwayWrite(f), `${label}: no Nest write`);
    assert.equal(argvAndOutput(f).includes(VALUE), false, label);
  }
  for (const options of [{ baseResources: null }, { viewErrors: { [BASE]: Object.assign(new Error("SENTINEL"), { status: 1 }) } }]) {
    const f = fakes(options);
    assert.equal(await codeOf(() => apply(f)), 4);
    assert.equal(f.calls.prompts.length, 0, "base proof required before confirmation");
    assert.ok(noRailwayWrite(f));
    assert.equal(f.calls.exec.some((call) => call.file.endsWith("wrangler")), false);
  }
  const unreadable = fakes({ viewErrors: { [NEW]: Object.assign(new Error("SENTINEL"), { status: 1 }) } });
  const error = await errorOf(() => apply(unreadable));
  assert.equal(error?.exitCode, 1);
  assert.match(error.message, /uploaded.*not deployed/i);
  assert.ok(noRailwayWrite(unreadable));
  assert.equal(error.message.includes("SENTINEL"), false);
});

test("A23: first provisioning and reordered identical resource keys and bindings preserve the base identity", async () => {
  const base = resources();
  base.bindings = base.bindings.filter((binding) => binding.name !== "JWT_ADMIN_SECRET");
  const next = resources();
  next.bindings.reverse();
  next.script_runtime = { compatibility_flags: ["nodejs_compat"], compatibility_date: "2026-10-01" };
  const f = fakes({ baseResources: base, newResources: next });
  assert.equal(await apply(f), 0);
  assert.ok(f.out().includes("w1-s5: rotated:"));
  const reads = f.calls.wrangler.filter((args) => args[0] === "versions" && args[1] === "view");
  assert.equal(reads[0][2], BASE);
  assert.equal(reads[1][2], NEW);
});

test("A24: only the deployment returned by redeploy --json can finish the rotation", async () => {
  const f = fakes({ nestPolls: [
    { id: UNRELATED_DEPLOY, status: "SUCCESS" },
    { id: NEW_DEPLOY, status: "BUILDING" },
    { id: NEW_DEPLOY, status: "SUCCESS" },
  ] });
  assert.equal(await apply(f), 0);
  const redeploy = f.calls.exec.find((call) => call.args[0] === "redeploy");
  assert.equal(f.calls.exec.filter((call) => call.args[0] === "status").length, 4, "ignore unrelated SUCCESS");
  assert.ok(redeploy.args.includes("--json"), "request the deployment identity");
  assert.deepEqual(f.calls.pauses, [NEST_WAIT_MS, NEST_WAIT_MS]);

  const wrong = fakes({ nestPolls: [{ id: UNRELATED_DEPLOY, status: "SUCCESS" }] });
  assert.equal(await codeOf(() => apply(wrong)), 1);
  assert.equal(wrong.out().includes("w1-s5: rotated:"), false);
});

test("A25: a queued redeploy without a strict deployment id cannot report rotation complete", async () => {
  for (const stdout of ["", "not JSON", "{}", JSON.stringify({ id: "not-an-id" }), JSON.stringify({ id: OLD_DEPLOY })]) {
    const f = fakes({ redeployStdout: stdout });
    const error = await errorOf(() => apply(f));
    assert.equal(error?.exitCode, 1, stdout);
    assert.match(error.message, /redeploy.*accepted.*identity.*unverified/i);
    assert.equal(f.out().includes("w1-s5: rotated:"), false);
    assert.equal(f.calls.exec.filter((call) => call.args[0] === "status").length, 1, "no guessed deployment to poll");
  }
});

test("A26: undeclared secret descriptors are refused even when both versions hide the same descriptor", async () => {
  // The API returns names and types, not secret values. Identical descriptors cannot prove another
  // secret stayed unchanged while latest was patched; this rotation's contract permits only JWT_ADMIN_SECRET.
  for (const type of ["secret_text", "secret_key", "secrets_store_secret"]) {
    for (const phase of ["both", "base", "new"]) {
      const base = resources();
      const next = resources();
      const undeclared = { name: "OTHER_SECRET", type };
      if (phase !== "new") base.bindings.push({ ...undeclared });
      if (phase !== "base") next.bindings.push({ ...undeclared });
      const f = fakes({ baseResources: base, newResources: next });
      const error = await errorOf(() => apply(f));
      const label = `${type} in ${phase}`;
      assert.equal(error?.exitCode, phase === "new" ? 1 : 4, label);
      assert.equal(f.calls.prompts.length, phase === "new" ? 1 : 0, `${label}: no deploy prompt`);
      assert.ok(noRailwayWrite(f), `${label}: Nest unchanged`);
      assert.equal(f.out().includes("w1-s5: rotated:"), false, label);
      assert.equal(argvAndOutput(f).includes("OTHER_SECRET"), false, `${label}: no rejected binding output`);
    }
  }
});

test("A27: unreadable or superseded deployment status leaves revocation unverified rather than asserting the old secret works", async () => {
  for (const poll of ["unreadable", { id: UNRELATED_DEPLOY, status: "SUCCESS" }]) {
    const f = fakes({ nestPolls: [poll] });
    const error = await errorOf(() => apply(f));
    assert.equal(error?.exitCode, 1);
    assert.match(error.message, /secret revocation remains unverified/);
    assert.match(error.message, /old secret may still work/);
    assert.doesNotMatch(error.message, /old secret is still accepted|old secret still works/);
    assert.equal(f.calls.exec.filter((call) => call.args[0] === "status").length, NEST_POLLS + 1);
    assert.equal(f.out().includes("w1-s5: rotated:"), false);
    assert.equal(f.out().includes("ledger: w1-admin-session-rotation"), false);
  }
});
