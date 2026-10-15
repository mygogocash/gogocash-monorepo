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

const project = () => ({
  id: RAILWAY_PREVIEW.project,
  name: RAILWAY_PREVIEW.projectName,
  environments: {
    edges: [
      {
        node: {
          id: RAILWAY_PREVIEW.environment,
          name: RAILWAY_PREVIEW.environmentName,
          serviceInstances: { edges: [{ node: { serviceId: RAILWAY_PREVIEW.service } }] },
        },
      },
    ],
  },
  services: { edges: [{ node: { id: RAILWAY_PREVIEW.service, name: RAILWAY_PREVIEW.serviceName } }] },
});

/** Recording runners. `failOn` names a child ("railway redeploy") that exits 1, and `echo` makes it echo its stdin. */
function fakes({ failOn = null, echo = false, statusCode = 0, statusProject = project(), versions = [{ id: BASE, annotations: { "workers/tag": SHA } }], percentage = 100, bulkStdout = `Created version ${NEW} with 1 secrets.\n`, answers = ["gogocash-admin-api-preview", "deployed"] } = {}) {
  const calls = { exec: [], wrangler: [], prompts: [], keychain: [] };
  const remaining = [...answers];
  const exec = (file, args, options) => {
    calls.exec.push({ file, args: [...args], env: { ...(options.env ?? {}) }, input: options.input ?? "" });
    const verb = ["status", "redeploy"].includes(args[0]) ? args[0] : args.slice(0, 2).join(" ");
    const key = `${file.endsWith("railway") ? "railway" : "wrangler"} ${verb}`;
    const reply = (status, stdout) => ({ status, signal: null, timedOut: false, stdout: echo ? `${stdout}${options.input ?? ""}` : stdout, stderr: echo ? options.input ?? "" : "" });
    if (key === failOn) return reply(1, "");
    if (key === "railway status") return reply(statusCode, JSON.stringify(statusProject));
    if (key === "wrangler versions secret") return reply(0, bulkStdout);
    return reply(0, "");
  };
  const wrangler = (args) => {
    calls.wrangler.push([...args]);
    if (args[0] === "versions" && args[1] === "list") return JSON.stringify(versions);
    if (args[0] === "deployments") return JSON.stringify({ versions: [{ version_id: NEW, percentage }] });
    if (args[0] === "versions" && args[1] === "view") return JSON.stringify({ id: NEW, annotations: { "workers/tag": SHA } });
    throw new Error(`unexpected wrangler read ${args.join(" ")}`);
  };
  const runners = {
    exec,
    wrangler,
    keychain: (item) => {
      calls.keychain.push(item);
      return `${TOKEN}\n`;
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
  for (const token of ["JWT_ADMIN_SECRET", "gogocash-admin-api-preview", "gogocash-api-preview", "--railway-auth login", "--railway-auth keychain"]) {
    assert.ok(text.includes(token), token);
  }
});

test("A2: the login path runs its children in order; the secret goes only to stdin; each env is scoped", async () => {
  const f = fakes();
  assert.equal(await apply(f), 0);
  const order = f.calls.exec.map((call) => `${call.file.endsWith("railway") ? "railway" : "wrangler"} ${["status", "redeploy"].includes(call.args[0]) ? call.args[0] : call.args.slice(0, 2).join(" ")}`);
  assert.deepEqual(order, ["railway status", "wrangler versions secret", "railway variable set", "railway redeploy"]);
  assert.deepEqual(f.calls.wrangler.map((args) => args.slice(0, 2).join(" ")), ["versions list", "deployments status", "deployments status", "versions view"]);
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
  const noRailwayWrite = (f) => f.calls.exec.every((call) => !(call.file.endsWith("railway") && ["variable", "redeploy"].includes(call.args[0])));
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

test("the wrangler env and the railway env carry exactly the scoping the kit promises", () => {
  const parent = { PATH: "/bin", WRANGLER_LOG: "debug", RAILWAY_TOKEN: "t", CLOUDFLARE_API_TOKEN: "c" };
  const env = wranglerEnv(parent, ACCOUNT);
  assert.equal(env.RAILWAY_TOKEN, undefined);
  assert.equal(env.WRANGLER_LOG, "log");
  assert.equal(env.CLOUDFLARE_ACCOUNT_ID, ACCOUNT);
  assert.equal(env.PATH, "/bin");
});
