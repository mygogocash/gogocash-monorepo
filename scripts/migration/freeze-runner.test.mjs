import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import net from "node:net";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  PINNED_MONGOD_SHA256,
  buildPathFor,
  ensureMongod,
  startReplicaSet,
  stopReplicaSet,
  waitForExit,
} from "../mongo-test-replset.mjs";
import {
  DEFAULT_HOLD_SECONDS,
  READ_PREFERENCE,
  apiReadUri,
  classify,
  confirmMatches,
  freezeLost,
  holdSeconds,
  memberCounts,
  parseArgs,
  renewalPlan,
  restarted,
  refusedByStepDown,
  STEP_DOWN_MAX_TIME_MS,
  stepDownCommand,
  stepDownSeconds,
  userCanFreeze,
} from "./freeze-runner.mjs";

// The replica-set tests start the same one-member set as
// scripts/mongo-test-replset.mjs (no authentication, loopback only). They skip,
// with a stated reason, when this host has no pinned mongod or the binary
// cannot be fetched. The URI is handed over in a file, never as an argument.
const RUNNER = fileURLToPath(new URL("./freeze-runner.mjs", import.meta.url));
const REPO_ROOT = path.resolve(path.dirname(RUNNER), "../..");
const RUNNER_SOURCE = readFileSync(RUNNER, "utf8");
const { MongoClient } = createRequire(path.join(REPO_ROOT, "apps/api/package.json"))(
  "mongodb",
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function scrub(text) {
  return String(text).replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "[redacted]");
}

function assertClean(text) {
  assert.equal(text.includes("mongodb:"), false, scrub(text));
  assert.equal(text.includes("127.0.0.1"), false, scrub(text));
}

function hostSkipReason() {
  const osRelease = existsSync("/etc/os-release")
    ? readFileSync("/etc/os-release", "utf8")
    : "";
  const buildPath = buildPathFor({
    platform: process.platform,
    arch: process.arch,
    osRelease,
  });
  if (!buildPath) return "no pinned mongod for this host; the replica-set tests are skipped";
  return "";
}

function isMissingBinary(error) {
  const text = String(error?.message ?? error);
  return /no SHA-256 is pinned|ENOTFOUND|EAI_AGAIN|fetch failed|getaddrinfo|the published SHA-256/i.test(
    text,
  );
}

function replicaTest(name, fn, timeout = 180_000) {
  test(name, { timeout }, async (t) => {
    const reason = hostSkipReason();
    if (reason) {
      t.skip(reason);
      return;
    }
    try {
      await fn();
    } catch (error) {
      if (isMissingBinary(error)) {
        t.skip("pinned mongod is not available; the replica-set test is skipped");
        return;
      }
      throw error;
    }
  });
}

function runnerEnv(handle, hold) {
  const env = { ...process.env, FREEZE_HOLD_SECONDS: String(hold) };
  delete env.FREEZE_MONGO_URI;
  env.FREEZE_MONGO_URI_FILE = handle.uriFile;
  return env;
}

function startRunner(handle, args, hold, { confirm = true, defaultHold = false } = {}) {
  const full = [...args];
  if (
    confirm &&
    !full.some((arg) => arg === "--confirm-target" || String(arg).startsWith("--confirm-target="))
  ) {
    full.push(`--confirm-target=${handle.host}`);
  }
  const env = runnerEnv(handle, hold);
  if (defaultHold) delete env.FREEZE_HOLD_SECONDS;
  const child = spawn(process.execPath, [RUNNER, ...full], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  handle.track(child);
  let text = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    text += chunk;
  });
  child.stderr.on("data", (chunk) => {
    text += chunk;
  });
  return {
    child,
    text: () => text,
    exited() {
      return new Promise((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve(child.exitCode ?? 1);
          return;
        }
        child.once("exit", (code) => resolve(code ?? 1));
      });
    },
  };
}

async function untilText(run, pattern, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (pattern.test(run.text())) return;
    if (run.child.exitCode !== null) break;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${pattern}: ${scrub(run.text())}`);
}

async function finished(run, ms = 30_000) {
  const code = await Promise.race([
    run.exited(),
    sleep(ms).then(() => {
      throw new Error(`runner did not exit: ${scrub(run.text())}`);
    }),
  ]);
  return { code, text: run.text() };
}

async function connect(uri) {
  const client = new MongoClient(uri, {
    directConnection: true,
    serverSelectionTimeoutMS: 8_000,
    readPreference: "secondaryPreferred",
  });
  await client.connect();
  return client;
}

async function seed(uri) {
  const client = await connect(uri);
  try {
    await client
      .db("gogocash")
      .collection("items")
      .insertMany([{ n: 1 }, { n: 2 }, { n: 3 }]);
  } finally {
    await client.close();
  }
}

function serverCode(error) {
  let current = error;
  for (let depth = 0; current && depth < 4; depth += 1) {
    const codeName = typeof current.codeName === "string" ? current.codeName : "";
    if (/^[A-Za-z][A-Za-z0-9]+$/.test(codeName)) return codeName;
    if (current.code === 10107) return "NotWritablePrimary";
    current = current.cause;
  }
  return null;
}

async function probeWrite(uri) {
  const client = await connect(uri);
  try {
    await client
      .db("freeze_probe")
      .collection("proof")
      .insertOne({ n: 1 }, { maxTimeMS: 3_000 });
    return { ok: true, codeName: null };
  } catch (error) {
    return { ok: false, codeName: serverCode(error) };
  } finally {
    await client.close();
  }
}

async function expectRefused(uri) {
  const deadline = Date.now() + 8_000;
  let last = { ok: true, codeName: null };
  while (Date.now() < deadline) {
    last = await probeWrite(uri);
    if (last.ok || last.codeName === "NotWritablePrimary") return last;
    await sleep(200);
  }
  return last;
}

async function shopCount(uri) {
  const client = await connect(uri);
  try {
    return await client.db("gogocash").collection("items").countDocuments();
  } finally {
    await client.close();
  }
}

async function assertNoProbeLeft(uri) {
  const client = await connect(uri);
  try {
    const listed = await client.db("admin").command({
      listDatabases: 1,
      nameOnly: true,
    });
    const present = (listed.databases ?? []).some((db) => db.name === "freeze_probe");
    if (!present) return;
    const documents = await client.db("freeze_probe").collection("proof").countDocuments();
    assert.equal(documents, 0);
  } finally {
    await client.close();
  }
}

async function isPrimary(uri) {
  const client = await connect(uri);
  try {
    const hello = await client.db("admin").command({ hello: 1 });
    return hello.isWritablePrimary === true;
  } finally {
    await client.close();
  }
}

async function totalCreated(uri) {
  const client = await connect(uri);
  try {
    const status = await client.db("admin").command({ serverStatus: 1 });
    return status.connections.totalCreated;
  } finally {
    await client.close();
  }
}

function processHex(hello) {
  const id = hello?.topologyVersion?.processId;
  if (id && typeof id.toHexString === "function") return id.toHexString();
  return "";
}

async function memberSample(uri) {
  const client = await connect(uri);
  try {
    const [status, hello] = await Promise.all([
      client.db("admin").command({ serverStatus: 1 }),
      client.db("admin").command({ hello: 1 }),
    ]);
    return { pid: status.pid, uptime: status.uptime, processId: processHex(hello) };
  } finally {
    await client.close();
  }
}

async function restartMember(handle, extraArgs = []) {
  const current = handle.server();
  if (current.child.exitCode === null && current.child.signalCode === null) {
    current.child.kill("SIGTERM");
    const stopped = await Promise.race([
      current.exited.then(() => true),
      sleep(15_000).then(() => false),
    ]);
    if (!stopped) {
      current.child.kill("SIGKILL");
      await current.exited;
    }
  }
  const child = spawn(
    path.join(handle.dataDir, "mongod"),
    [
      "--replSet",
      "rs0",
      "--bind_ip",
      "127.0.0.1",
      "--port",
      String(current.port),
      "--dbpath",
      path.join(handle.dataDir, "db"),
      "--logpath",
      path.join(handle.dataDir, "mongod-restart.log"),
      "--nounixsocket",
      "--wiredTigerCacheSizeGB",
      "0.25",
      "--setParameter",
      "diagnosticDataCollectionEnabled=false",
      ...extraArgs,
    ],
    { stdio: ["ignore", "ignore", "ignore"] },
  );
  const next = { child, exited: waitForExit(child), port: current.port };
  handle.replaceServer(next);
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      const client = await connect(handle.uri);
      try {
        await client.db("admin").command({ ping: 1 });
        return;
      } finally {
        await client.close();
      }
    } catch {
      if (Date.now() > deadline) throw new Error("member did not come back");
      await sleep(200);
    }
  }
}

async function waitUntilPrimary(uri) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await isPrimary(uri)) return;
    await sleep(100);
  }
  throw new Error("member did not become primary");
}

async function commandStepDown(client, seconds) {
  try {
    await client.db("admin").command({
      replSetStepDown: seconds,
      secondaryCatchUpPeriodSecs: 0,
      force: true,
    });
  } catch (error) {
    const kind = classify(error);
    if (!kind.transient && !kind.refusal && kind.codeName !== "MaxTimeMSExpired") throw error;
  }
}

async function withServer(fn) {
  const osRelease = existsSync("/etc/os-release")
    ? readFileSync("/etc/os-release", "utf8")
    : "";
  const buildPath = buildPathFor({
    platform: process.platform,
    arch: process.arch,
    osRelease,
  });
  if (!buildPath) throw new Error("no pinned mongod for this host");
  const mongodPath = await ensureMongod(buildPath, { report: () => {} });
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "freeze-runner-"));
  let server = await startReplicaSet(mongodPath, dataDir, {
    mongodPin: PINNED_MONGOD_SHA256[buildPath],
  });
  const host = `127.0.0.1:${server.port}`;
  const uri = `mongodb://${host}/?directConnection=true`;
  const uriFile = path.join(dataDir, "uri");
  writeFileSync(uriFile, `${uri}\n`, { mode: 0o600 });
  const children = new Set();
  const handle = {
    uri,
    host,
    uriFile,
    dataDir,
    server: () => server,
    replaceServer: (next) => {
      server = next;
    },
    track(child) {
      children.add(child);
      return child;
    },
  };
  try {
    await fn(handle);
  } finally {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }
    await stopReplicaSet(server, { report: () => {} }).catch(() => {});
    rmSync(dataDir, { recursive: true, force: true });
  }
}

function listen() {
  return new Promise((resolve, reject) => {
    let hits = 0;
    const server = net.createServer((socket) => {
      hits += 1;
      socket.destroy();
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        port,
        hits: () => hits,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function spawnRunner(args, env, script = RUNNER) {
  const child = spawn(process.execPath, [script, ...args], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let text = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    text += chunk;
  });
  child.stderr.on("data", (chunk) => {
    text += chunk;
  });
  const exited = new Promise((resolve) => {
    child.once("exit", (code) => resolve(code ?? 1));
  });
  return {
    text: () => text,
    async done(ms = 5_000) {
      const code = await Promise.race([
        exited,
        sleep(ms).then(() => {
          child.kill("SIGKILL");
          throw new Error(`runner did not exit: ${scrub(text)}`);
        }),
      ]);
      return { code, text };
    },
  };
}

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.FREEZE_MONGO_URI;
  if (!Object.prototype.hasOwnProperty.call(extra, "FREEZE_MONGO_URI_FILE")) {
    delete env.FREEZE_MONGO_URI_FILE;
  }
  return env;
}

describe("freeze runner rules", () => {
  test("classify returns the server codeName and the runner's own name", () => {
    const server = Object.assign(new Error("not secondary"), {
      name: "MongoServerError",
      codeName: "NotSecondary",
    });
    assert.equal(classify(server).codeName, "NotSecondary");
    const wrapped = Object.assign(new Error("outer"), {
      name: "MongoServerError",
      cause: server,
    });
    assert.equal(classify(wrapped).codeName, "NotSecondary");
    assert.equal(
      classify(Object.assign(new Error("UriMissing"), { codeName: "UriMissing" })).codeName,
      "UriMissing",
    );
    assert.equal(classify(new Error("plain")).codeName, "Error");
    const timedOut = Object.assign(new Error("socket"), { name: "MongoNetworkTimeoutError" });
    assert.equal(classify(timedOut).transient, true);
    assert.equal(classify(timedOut).codeName, "MongoNetworkTimeoutError");
  });

  test("only a step-down refusal proves the freeze", () => {
    for (const codeName of [
      "NotWritablePrimary",
      "NotPrimaryNoSecondaryOk",
      "NotPrimaryOrSecondary",
      "PrimarySteppedDown",
      "InterruptedDueToReplStateChange",
    ]) {
      assert.equal(refusedByStepDown(codeName), true, codeName);
    }
    for (const codeName of [
      "Unauthorized",
      "NoSuchTransaction",
      "MaxTimeMSExpired",
      "NotSecondary",
      "MongoServerSelectionError",
      "ok",
    ]) {
      assert.equal(refusedByStepDown(codeName), false, codeName);
    }
  });

  test("a restart is a new processId or an uptime that went backwards, and a new pid alone is not", () => {
    const before = { pid: 1, uptime: 100, processId: "a".repeat(24) };
    assert.equal(
      restarted(before, { pid: 1, uptime: 105, processId: "b".repeat(24) }),
      true,
    );
    assert.equal(
      restarted(before, { pid: 1, uptime: 10, processId: before.processId }),
      true,
    );
    assert.equal(
      restarted(before, { pid: 2, uptime: 105, processId: before.processId }),
      false,
    );
    assert.equal(
      restarted(before, { pid: 1, uptime: 101, processId: before.processId }),
      false,
    );
  });

  test("confirm-target matches the URI host", () => {
    const uri = "mongodb://root:secret@db.example:27017/gogocash?replicaSet=rs0&authSource=admin";
    assert.equal(confirmMatches(uri, "db.example:27017"), true);
    assert.equal(confirmMatches(uri, "DB.example:27017"), true);
    assert.equal(confirmMatches(uri, "rs0"), false);
    assert.equal(confirmMatches(uri, "rs1"), false);
    assert.equal(confirmMatches(uri, "db.example"), false);
    assert.equal(confirmMatches(uri, "root:secret@db.example:27017"), false);
    assert.equal(confirmMatches(uri, ""), false);
    assert.deepEqual(parseArgs(["--abort", "--confirm-target", "rs0"]), {
      dry: false,
      abort: true,
      confirm: "rs0",
    });
    assert.deepEqual(parseArgs(["--confirm-target=db.example:27017"]), {
      dry: false,
      abort: false,
      confirm: "db.example:27017",
    });
    assert.throws(() => parseArgs(["--nope"]), /UnknownArgument/);
    assert.throws(() => parseArgs(["--dry-run", "--abort"]), /UnknownArgument/);
  });

  test("confirm-target refuses the replica set name for mongo-staging.railway.internal", () => {
    const uri =
      "mongodb://root:secret@mongo-staging.railway.internal:27017/gogocash?replicaSet=rs0&authSource=admin";
    assert.equal(confirmMatches(uri, "rs0"), false);
    assert.equal(confirmMatches(uri, "mongo-staging.railway.internal:27017"), true);
  });

  test("confirm-target refuses the replica set name for mongodb.railway.internal", () => {
    const uri =
      "mongodb://root:secret@mongodb.railway.internal:27017/gogocash?replicaSet=rs0&authSource=admin";
    assert.equal(confirmMatches(uri, "rs0"), false);
    assert.equal(confirmMatches(uri, "mongodb.railway.internal:27017"), true);
  });

  test("confirm-target refuses the replica set name for a multi-host URI", () => {
    const uri =
      "mongodb://root:secret@mongo-a.internal:27017,mongo-b.internal:27017/gogocash?replicaSet=rs0";
    assert.equal(confirmMatches(uri, "rs0"), false);
    assert.equal(
      confirmMatches(uri, "mongo-a.internal:27017,mongo-b.internal:27017"),
      true,
    );
  });

  test("the copy reads through a replica set with secondaryPreferred", () => {
    assert.equal(READ_PREFERENCE, "secondaryPreferred");
    const uri = apiReadUri("mongodb://127.0.0.1:9/gogocash?directConnection=true", "rs0");
    assert.match(uri, /replicaSet=rs0/);
    assert.match(uri, /readPreference=secondaryPreferred/);
    assert.doesNotMatch(uri, /directConnection/);
    assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:9\/gogocash\?/);
  });

  test("one member means one host and no passive or arbiter", () => {
    assert.equal(memberCounts({ hosts: ["a:1"] }).one, true);
    assert.equal(memberCounts({ hosts: ["a:1"], passives: undefined, arbiters: undefined }).one, true);
    assert.equal(memberCounts({ hosts: ["a:1", "b:1"] }).one, false);
    assert.equal(memberCounts({ hosts: ["a:1"], passives: ["c:1"] }).one, false);
    assert.equal(memberCounts({ hosts: ["a:1"], arbiters: ["d:1"] }).one, false);
  });

  test("freezeLost reports a primary and a second member on their own", () => {
    const one = { hosts: ["a:1"], isWritablePrimary: false, primary: null };
    assert.equal(freezeLost(one), "");
    assert.match(
      freezeLost({ ...one, isWritablePrimary: true, primary: null }),
      /NOT FROZEN: a member is primary/,
    );
    assert.match(
      freezeLost({ ...one, isWritablePrimary: false, primary: "a:1" }),
      /NOT FROZEN: a member is primary/,
    );
    assert.match(
      freezeLost({ hosts: ["a:1", "b:1"], isWritablePrimary: false, primary: null }),
      /2 electable/,
    );
    assert.match(
      freezeLost({ hosts: ["a:1"], passives: ["c:1"], isWritablePrimary: false, primary: null }),
      /1 passive/,
    );
  });

  test("the URI user must be allowed to run the freeze", () => {
    assert.equal(userCanFreeze({ authInfo: { authenticatedUsers: [] } }).ok, true);
    assert.equal(
      userCanFreeze({
        authInfo: {
          authenticatedUsers: [{ user: "root", db: "admin" }],
          authenticatedUserRoles: [{ role: "root", db: "admin" }],
        },
      }).ok,
      true,
    );
    const readOnly = userCanFreeze({
      authInfo: {
        authenticatedUsers: [{ user: "app", db: "admin" }],
        authenticatedUserRoles: [{ role: "read", db: "gogocash" }],
        authenticatedUserPrivileges: [
          { resource: { db: "gogocash", collection: "" }, actions: ["find"] },
        ],
      },
    });
    assert.equal(readOnly.ok, false);
    assert.equal(readOnly.missing.includes("remove"), true);
    assert.equal(readOnly.missing.includes("replSetStateChange"), true);
    assert.equal(userCanFreeze({}).ok, false);
  });

  test("the hold is at least 15s and the step-down lasts that long", () => {
    assert.equal(DEFAULT_HOLD_SECONDS, 3600);
    assert.equal(holdSeconds({}), 3600);
    assert.ok(renewalPlan(DEFAULT_HOLD_SECONDS).alarmAfterMs > 70_000);
    assert.equal(stepDownSeconds(DEFAULT_HOLD_SECONDS), DEFAULT_HOLD_SECONDS);
    assert.equal(holdSeconds({ FREEZE_HOLD_SECONDS: "15" }), 15);
    assert.throws(() => holdSeconds({ FREEZE_HOLD_SECONDS: "14" }), /BadHold/);
    assert.throws(() => holdSeconds({ FREEZE_HOLD_SECONDS: "1" }), /BadHold/);
    assert.throws(() => holdSeconds({ FREEZE_HOLD_SECONDS: "3601" }), /BadHold/);
    const plan = renewalPlan(15);
    assert.equal(plan.renewMs, 2_000);
    assert.equal(plan.marginMs, 13_000);
    assert.equal(plan.alarmAfterMs, 11_000);
    assert.ok(plan.renewMs * 3 <= 15_000);
    assert.equal(stepDownSeconds(15), 15);
    assert.equal(stepDownCommand(40).replSetStepDown, 40);
    assert.equal(stepDownCommand(40).maxTimeMS, STEP_DOWN_MAX_TIME_MS);
    assert.equal(STEP_DOWN_MAX_TIME_MS, 10_000);
    assert.ok(STEP_DOWN_MAX_TIME_MS < 20_000);
    assert.match(RUNNER_SOURCE, /command\(stepDownCommand\(hold\)\)/);
    assert.doesNotMatch(RUNNER_SOURCE, /replSetStepDown:\s*1\b/);
  });

  test("dry-run opens no connection and needs no confirmation", async () => {
    const server = await listen();
    const dir = mkdtempSync(path.join(os.tmpdir(), "freeze-dry-"));
    const uriFile = path.join(dir, "uri");
    writeFileSync(uriFile, `mongodb://127.0.0.1:${server.port}/?directConnection=true\n`, {
      mode: 0o600,
    });
    try {
      const dry = spawnRunner(["--dry-run"], cleanEnv({ FREEZE_MONGO_URI_FILE: uriFile }));
      const dryResult = await dry.done();
      assert.equal(dryResult.code, 0);
      assert.match(dryResult.text, /dry-run: no change/);
      assert.doesNotMatch(dryResult.text, /step: frozen/);
      assertClean(dryResult.text);
      assert.equal(server.hits(), 0);
      const missing = spawnRunner([], cleanEnv({ FREEZE_MONGO_URI_FILE: uriFile }));
      const missingResult = await missing.done();
      assert.equal(missingResult.code, 1);
      assert.match(missingResult.text, /failed: ConfirmTarget/);
      assert.match(
        missingResult.text,
        /--confirm-target must match the URI host\n/,
      );
      assert.equal(server.hits(), 0);
      const badHold = spawnRunner(
        ["--dry-run"],
        cleanEnv({ FREEZE_MONGO_URI_FILE: uriFile, FREEZE_HOLD_SECONDS: "1" }),
      );
      const badHoldResult = await badHold.done();
      assert.equal(badHoldResult.code, 1);
      assert.match(badHoldResult.text, /failed: BadHold/);
      assert.equal(server.hits(), 0);
      const noUri = spawnRunner(["--dry-run"], cleanEnv());
      const noUriResult = await noUri.done();
      assert.equal(noUriResult.code, 1);
      assert.match(noUriResult.text, /failed: UriMissing/);
      assert.doesNotMatch(noUriResult.text, /failed: Error\b/);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("confirm-target equal to the replica set name opens no connection", async () => {
    const server = await listen();
    const dir = mkdtempSync(path.join(os.tmpdir(), "freeze-confirm-"));
    const uriFile = path.join(dir, "uri");
    writeFileSync(
      uriFile,
      `mongodb://127.0.0.1:${server.port}/gogocash?replicaSet=rs0\n`,
      { mode: 0o600 },
    );
    try {
      const run = spawnRunner(
        ["--confirm-target=rs0"],
        cleanEnv({ FREEZE_MONGO_URI_FILE: uriFile }),
      );
      const result = await run.done(12_000);
      assert.equal(result.code, 1, scrub(result.text));
      assert.match(result.text, /failed: ConfirmTarget/);
      assert.equal(server.hits(), 0);
      assertClean(result.text);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a symlinked start path runs the runner", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "freeze-link-"));
    const link = path.join(dir, "freeze-runner.mjs");
    symlinkSync(RUNNER, link);
    const server = await listen();
    const uriFile = path.join(dir, "uri");
    writeFileSync(uriFile, `mongodb://127.0.0.1:${server.port}/?directConnection=true\n`, {
      mode: 0o600,
    });
    try {
      const dry = spawnRunner(
        ["--dry-run"],
        cleanEnv({ FREEZE_MONGO_URI_FILE: uriFile }),
        link,
      );
      const dryResult = await dry.done();
      assert.equal(dryResult.code, 0, scrub(dryResult.text));
      assert.match(dryResult.text, /dry-run: no change/);
      assert.equal(server.hits(), 0);
      const abort = spawnRunner(
        ["--abort", `--confirm-target=127.0.0.1:${server.port}`],
        cleanEnv({ FREEZE_MONGO_URI_FILE: uriFile }),
        link,
      );
      const abortResult = await abort.done(12_000);
      assert.notEqual(abortResult.code, 0, scrub(abortResult.text));
      assert.match(abortResult.text, /freeze-runner: failed: /);
      assert.notEqual(abortResult.text.trim(), "");
      assert.equal(server.hits() > 0, true);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("freeze runner on one member", { concurrency: 1 }, () => {
  replicaTest("after the runner a write is refused and a full secondaryPreferred read works", async () => {
    await withServer(async (handle) => {
      await seed(handle.uri);
      const run = startRunner(handle, [], 15);
      await untilText(run, /step: frozen/, 30_000);
      const text = run.text();
      const holdAt = text.indexOf("step: hold: ok");
      const writeAt = text.indexOf("step: prove write: refused (NotWritablePrimary)");
      const readAt = text.indexOf("step: prove read: ok (collections: 1, documents: 1)");
      const frozenAt = text.indexOf("step: frozen");
      assert.ok(holdAt >= 0 && holdAt < writeAt && writeAt < readAt && readAt < frozenAt, scrub(text));
      assert.match(text, /step: hold: ok \(15s, renew every 2s, margin 13s\)/);
      assert.match(text, /step: auth: ok/);
      assert.match(text, /step: members: 1/);
      const refused = await expectRefused(handle.uri);
      assert.equal(refused.ok, false);
      assert.equal(refused.codeName, "NotWritablePrimary");
      assert.equal(await shopCount(handle.uri), 3);
      assertClean(text);
      await sleep(18_000);
      assert.equal(run.child.exitCode, null, scrub(run.text()));
      const still = await expectRefused(handle.uri);
      assert.equal(still.ok, false);
      assert.equal(still.codeName, "NotWritablePrimary");
      assert.equal(await shopCount(handle.uri), 3);
    });
  });

  replicaTest("the abort restores a primary and writes", async () => {
    await withServer(async (handle) => {
      await seed(handle.uri);
      const run = startRunner(handle, [], 40);
      await untilText(run, /step: frozen/, 30_000);
      const refused = await expectRefused(handle.uri);
      assert.equal(refused.ok, false);
      assert.equal(refused.codeName, "NotWritablePrimary");
      run.child.kill("SIGTERM");
      const stopped = await finished(run, 15_000);
      assert.equal(stopped.code, 143);
      assert.match(stopped.text, /step: SIGTERM: the hold will lapse and writes will return/);
      assertClean(stopped.text);
      const abort = startRunner(handle, ["--abort"], 40);
      const result = await finished(abort, 15_000);
      assert.equal(result.code, 0, scrub(result.text));
      const ready = /step: primary: ready in (\d+) ms/.exec(result.text);
      assert.ok(ready, scrub(result.text));
      assert.ok(Number(ready[1]) < 5_000, scrub(result.text));
      const primaryAt = result.text.indexOf("step: primary: ready in ");
      const writeAt = result.text.indexOf("step: prove write: ok");
      assert.ok(writeAt > primaryAt, scrub(result.text));
      assert.match(result.text, /step: writes restored/);
      assertClean(result.text);
      assert.equal(await isPrimary(handle.uri), true);
      await assertNoProbeLeft(handle.uri);
      assert.equal((await probeWrite(handle.uri)).ok, true);
    });
  });

  replicaTest("abort on a member that is already primary proves a write", async () => {
    await withServer(async (handle) => {
      assert.equal(await isPrimary(handle.uri), true);
      const abort = startRunner(handle, ["--abort"], 15);
      const result = await finished(abort, 20_000);
      assert.equal(result.code, 0, scrub(result.text));
      assert.match(result.text, /step: primary: ready in \d+ ms/);
      assert.match(result.text, /step: prove write: ok/);
      assert.match(result.text, /step: writes restored/);
      assert.doesNotMatch(result.text, /failed: Error/);
      assert.doesNotMatch(result.text, /failed: MongoServerError/);
      assertClean(result.text);
      await assertNoProbeLeft(handle.uri);
      assert.equal((await probeWrite(handle.uri)).ok, true);
    });
  });

  replicaTest("a release and an abort leave no freeze_probe data", async () => {
    await withServer(async (handle) => {
      const run = startRunner(handle, [], 15);
      const released = await finished(run, 30_000);
      assert.equal(released.code, 1, scrub(released.text));
      assert.match(released.text, /step: prove write: refused \(NotWritablePrimary\)/);
      assert.match(released.text, /step: release hold: ok/);
      await assertNoProbeLeft(handle.uri);
      const abort = startRunner(handle, ["--abort"], 15);
      const aborted = await finished(abort, 20_000);
      assert.equal(aborted.code, 0, scrub(aborted.text));
      assert.match(aborted.text, /step: prove write: ok/);
      await assertNoProbeLeft(handle.uri);
    });
  });

  replicaTest("an abort whose write fails does not claim the write worked", async () => {
    await withServer(async (handle) => {
      const client = await connect(handle.uri);
      try {
        await client.db("admin").command({ fsync: 1, lock: true });
        const abort = startRunner(handle, ["--abort"], 15);
        const result = await finished(abort, 20_000);
        assert.equal(result.code, 1, scrub(result.text));
        assert.match(result.text, /step: prove write: error \(MaxTimeMSExpired\)/);
        assert.doesNotMatch(result.text, /step: prove write: ok/);
        assert.doesNotMatch(result.text, /step: writes restored/);
        assertClean(result.text);
      } finally {
        await client.db("admin").command({ fsyncUnlock: 1 }).catch(() => {});
        await client.close();
      }
    });
  });

  replicaTest("a restart of the member during the freeze is detected and reported", async () => {
    await withServer(async (handle) => {
      await seed(handle.uri);
      const before = await memberSample(handle.uri);
      const run = startRunner(handle, [], 40);
      await untilText(run, /step: frozen/, 30_000);
      await restartMember(handle);
      await untilText(run, /RESTART: the member restarted and the freeze is lost/, 20_000);
      const code = await finished(run, 15_000);
      assert.notEqual(code.code, 0);
      const last = code.text.trim().split("\n").at(-1);
      assert.equal(last, "RESTART: the member restarted and the freeze is lost");
      assertClean(code.text);
      const after = await memberSample(handle.uri);
      assert.notEqual(before.processId, after.processId);
      // This host has no pid namespace, so the new mongod gets a new pid.
      // Production's start command execs mongod and the pid stays 1. The
      // simulation keeps that pid and moves uptime forward, so only the new
      // processId can explain the restart.
      assert.equal(
        restarted(
          { pid: before.pid, uptime: before.uptime, processId: before.processId },
          { pid: before.pid, uptime: before.uptime + 5, processId: after.processId },
        ),
        true,
      );
    });
  });

  replicaTest("dry-run changes nothing", async () => {
    await withServer(async (handle) => {
      await seed(handle.uri);
      assert.equal(await isPrimary(handle.uri), true);
      assert.equal((await probeWrite(handle.uri)).ok, true);
      const first = await totalCreated(handle.uri);
      const second = await totalCreated(handle.uri);
      const own = second - first;
      assert.ok(own > 0);
      const run = startRunner(handle, ["--dry-run"], 30, { confirm: false });
      const result = await finished(run, 10_000);
      assert.equal(result.code, 0, scrub(result.text));
      for (const line of [
        "dry-run: step-down: not run",
        "dry-run: hold: not run",
        "dry-run: renew hold: not run",
        "dry-run: prove write: not run",
        "dry-run: prove read: not run",
        "dry-run: release hold: not run",
        "dry-run: no change",
      ]) {
        assert.ok(result.text.includes(line), scrub(result.text));
      }
      assert.doesNotMatch(result.text, /step: frozen/);
      assertClean(result.text);
      const third = await totalCreated(handle.uri);
      assert.equal(third - second, own, scrub(result.text));
      assert.equal(await isPrimary(handle.uri), true);
      assert.equal((await probeWrite(handle.uri)).ok, true);
    });
  });

  replicaTest("an empty database is not reported as a successful read", async () => {
    await withServer(async (handle) => {
      const run = startRunner(handle, [], 15);
      const result = await finished(run, 30_000);
      assert.equal(result.code, 1, scrub(result.text));
      const holdAt = result.text.indexOf("step: hold: ok");
      const writeAt = result.text.indexOf("step: prove write: refused (NotWritablePrimary)");
      const readAt = result.text.indexOf("step: prove read: no collections");
      assert.ok(holdAt >= 0 && holdAt < writeAt && writeAt < readAt, scrub(result.text));
      assert.doesNotMatch(result.text, /step: prove read: ok/);
      assert.doesNotMatch(result.text, /step: frozen/);
      assert.match(result.text, /step: release hold: ok/);
      assertClean(result.text);
      assert.equal(await isPrimary(handle.uri), true);
      assert.equal((await probeWrite(handle.uri)).ok, true);
    });
  });

  replicaTest("a set with a passive member is refused before any step-down", async () => {
    await withServer(async (handle) => {
      const client = await connect(handle.uri);
      try {
        const cfg = await client.db("admin").command({ replSetGetConfig: 1 });
        cfg.config.version += 1;
        cfg.config.members.push({ _id: 1, host: "127.0.0.1:1", priority: 0, votes: 0 });
        await client.db("admin").command({ replSetReconfig: cfg.config });
      } finally {
        await client.close();
      }
      const run = startRunner(handle, [], 15);
      const result = await finished(run, 20_000);
      assert.equal(result.code, 1, scrub(result.text));
      assert.match(result.text, /1 passive/);
      assert.match(result.text, /one-member set/);
      assert.doesNotMatch(result.text, /step: step-down/);
      assert.doesNotMatch(result.text, /step: frozen/);
      assertClean(result.text);
      assert.equal(await isPrimary(handle.uri), true);
      assert.equal((await probeWrite(handle.uri)).ok, true);
    });
  });

  replicaTest("an Unauthorized write is not a freeze", async () => {
    await withServer(async (handle) => {
      await seed(handle.uri);
      await restartMember(handle, ["--setParameter", "enableTestCommands=1"]);
      await waitUntilPrimary(handle.uri);
      const client = await connect(handle.uri);
      try {
        await client.db("admin").command({
          configureFailPoint: "failCommand",
          mode: "alwaysOn",
          data: {
            failCommands: ["delete"],
            errorCode: 13,
            namespace: "freeze_probe.proof",
          },
        });
        const run = startRunner(handle, [], 15);
        const result = await finished(run, 30_000);
        assert.equal(result.code, 1, scrub(result.text));
        assert.match(result.text, /step: prove write: error \(Unauthorized\)/);
        assert.doesNotMatch(result.text, /refused \(Unauthorized\)/);
        assert.doesNotMatch(result.text, /step: frozen/);
        assert.match(result.text, /step: release hold: ok/);
        assertClean(result.text);
      } finally {
        await client
          .db("admin")
          .command({ configureFailPoint: "failCommand", mode: "off" })
          .catch(() => {});
        await client.close();
      }
      await waitUntilPrimary(handle.uri);
      assert.equal((await probeWrite(handle.uri)).ok, true);
    });
  });

  replicaTest("the watch exits when the member becomes primary", async () => {
    await withServer(async (handle) => {
      await seed(handle.uri);
      const run = startRunner(handle, [], 40);
      await untilText(run, /step: frozen/, 30_000);
      const client = await connect(handle.uri);
      try {
        const deadline = Date.now() + 8_000;
        while (Date.now() < deadline && run.child.exitCode === null) {
          await client.db("admin").command({ replSetFreeze: 0 }).catch(() => {});
          await client.db("admin").command({ replSetStepUp: 1 }).catch(() => {});
          if (/NOT FROZEN: a member is primary/.test(run.text())) break;
          await sleep(100);
        }
      } finally {
        await client.close();
      }
      await untilText(run, /NOT FROZEN: a member is primary/, 5_000);
      const result = await finished(run, 15_000);
      assert.equal(result.code, 2, scrub(result.text));
      assertClean(result.text);
    });
  });

  replicaTest("SIGHUP, SIGINT and SIGTERM say the hold will lapse", async () => {
    await withServer(async (handle) => {
      await seed(handle.uri);
      const signals = [
        ["SIGHUP", 129],
        ["SIGINT", 130],
        ["SIGTERM", 143],
      ];
      for (const [name, code] of signals) {
        const run = startRunner(handle, [], 15);
        await untilText(run, /step: frozen/, 30_000);
        run.child.kill(name);
        const result = await finished(run, 15_000);
        assert.equal(result.code, code, scrub(result.text));
        assert.match(
          result.text,
          new RegExp(`step: ${name}: the hold will lapse and writes will return`),
        );
        assertClean(result.text);
      }
      const deadline = Date.now() + 25_000;
      let restored = false;
      while (Date.now() < deadline) {
        const write = await probeWrite(handle.uri);
        if (write.ok) {
          restored = true;
          break;
        }
        await sleep(500);
      }
      assert.equal(restored, true);
    });
  });

  replicaTest("a missed renewal alarms before the hold is treated as fine", async () => {
    await withServer(async (handle) => {
      await seed(handle.uri);
      const run = startRunner(handle, [], 15);
      await untilText(run, /step: frozen/, 30_000);
      run.child.kill("SIGSTOP");
      await sleep(17_000);
      run.child.kill("SIGCONT");
      await untilText(run, /LAPSED: the hold was not renewed within its margin/, 10_000);
      const result = await finished(run, 10_000);
      assert.notEqual(result.code, 0);
      assert.match(result.text, /LAPSED: the hold was not renewed within its margin; writes can return/);
      assertClean(result.text);
    });
  });

  replicaTest("a one second step-down leaves a window and the runner's step-down does not", async () => {
    await withServer(async (handle) => {
      const client = await connect(handle.uri);
      try {
        await commandStepDown(client, 1);
        await sleep(2_000);
        const late = await client
          .db("admin")
          .command({ replSetFreeze: 20 })
          .then(() => "ok", (error) => error.codeName);
        assert.equal(late, "NotSecondary");
        await client.db("admin").command({ replSetFreeze: 0 }).catch(() => {});
        await client.db("admin").command({ replSetStepUp: 1 }).catch(() => {});
        await waitUntilPrimary(handle.uri);
        const seconds = stepDownSeconds(30);
        assert.equal(seconds, 30);
        await commandStepDown(client, stepDownCommand(30).replSetStepDown);
        await sleep(2_000);
        await client.db("admin").command({ replSetFreeze: 30 });
        const hello = await client.db("admin").command({ hello: 1 });
        assert.equal(hello.isWritablePrimary, false);
        assert.equal(hello.primary ?? null, null);
      } finally {
        await client.db("admin").command({ replSetFreeze: 0 }).catch(() => {});
        await client.db("admin").command({ replSetStepUp: 1 }).catch(() => {});
        await client.close();
      }
    });
  });

  replicaTest("a 70s stall does not lapse the default hold", async () => {
    await withServer(async (handle) => {
      await seed(handle.uri);
      const run = startRunner(handle, [], 0, { defaultHold: true });
      await untilText(run, /step: frozen/, 45_000);
      assert.match(run.text(), new RegExp(`step: hold: ok \\(${DEFAULT_HOLD_SECONDS}s`));
      run.child.kill("SIGSTOP");
      try {
        await sleep(70_000);
        const during = await expectRefused(handle.uri);
        assert.equal(during.ok, false, scrub(run.text()));
        assert.equal(during.codeName, "NotWritablePrimary");
      } finally {
        if (run.child.exitCode === null && run.child.signalCode === null) {
          run.child.kill("SIGCONT");
        }
      }
      await sleep(3_000);
      assert.doesNotMatch(run.text(), /LAPSED/);
      assert.equal(run.child.exitCode, null, scrub(run.text()));
      const still = await expectRefused(handle.uri);
      assert.equal(still.ok, false);
      assert.equal(still.codeName, "NotWritablePrimary");
      assertClean(run.text());
    });
  }, 210_000);

  replicaTest("a slow read does not report frozen after the hold lapsed", async () => {
    await withServer(async (handle) => {
      const client = await connect(handle.uri);
      try {
        for (const name of ["items", "more", "third", "fourth", "fifth"]) {
          await client.db("gogocash").collection(name).insertOne({ n: 1 });
        }
      } finally {
        await client.close();
      }
      await restartMember(handle, ["--setParameter", "enableTestCommands=1"]);
      await waitUntilPrimary(handle.uri);
      const admin = await connect(handle.uri);
      try {
        await admin.db("admin").command({
          configureFailPoint: "failCommand",
          mode: { times: 10 },
          data: {
            failCommands: ["find"],
            blockConnection: true,
            blockTimeMS: 1_500,
          },
        });
        const run = startRunner(handle, [], 15);
        await untilText(run, /step: frozen/, 60_000);
        assert.doesNotMatch(run.text(), /LAPSED/);
        const refused = await expectRefused(handle.uri);
        assert.equal(refused.ok, false, scrub(run.text()));
        assert.equal(refused.codeName, "NotWritablePrimary");
        assertClean(run.text());
      } finally {
        await admin
          .db("admin")
          .command({ configureFailPoint: "failCommand", mode: "off" })
          .catch(() => {});
        await admin.close();
      }
    });
  });

  replicaTest("a lost step-down reply does not leave the member read-only", async () => {
    await withServer(async (handle) => {
      await restartMember(handle, ["--setParameter", "enableTestCommands=1"]);
      await waitUntilPrimary(handle.uri);
      const admin = await connect(handle.uri);
      try {
        await admin.db("admin").command({
          configureFailPoint: "failCommand",
          mode: { times: 1 },
          data: {
            failCommands: ["replSetStepDown"],
            blockConnection: true,
            blockTimeMS: 23_000,
          },
        });
        const run = startRunner(handle, [], 40);
        const deadline = Date.now() + 45_000;
        let frozen = false;
        while (Date.now() < deadline) {
          if (/step: frozen/.test(run.text())) {
            frozen = true;
            break;
          }
          if (run.child.exitCode !== null) break;
          await sleep(200);
        }
        if (frozen) {
          const refused = await expectRefused(handle.uri);
          assert.equal(refused.ok, false, scrub(run.text()));
          assert.equal(refused.codeName, "NotWritablePrimary");
          assert.doesNotMatch(run.text(), /failed: MongoNetworkTimeoutError/);
          assert.doesNotMatch(run.text(), /StillPrimary/);
          run.child.kill("SIGTERM");
          await finished(run, 15_000);
        } else {
          const result = await finished(run, 10_000);
          assert.equal(result.code, 1, scrub(result.text));
          // The block is longer than the step-down maxTimeMS, so the command
          // expires. The client can lose that reply and then see the member
          // still primary. Either failure is honest, and the member must
          // take a write again.
          assert.match(
            result.text,
            /freeze-runner: failed: (StillPrimary|MaxTimeMSExpired)/,
            scrub(result.text),
          );
          assert.match(result.text, /step: release hold: ok/, scrub(result.text));
          assert.doesNotMatch(result.text, /failed: MongoNetworkTimeoutError/);
          const writeDeadline = Date.now() + 8_000;
          let restored = false;
          while (Date.now() < writeDeadline) {
            const write = await probeWrite(handle.uri);
            if (write.ok) {
              restored = true;
              break;
            }
            await sleep(300);
          }
          assert.equal(restored, true, scrub(result.text));
        }
      } finally {
        await admin
          .db("admin")
          .command({ configureFailPoint: "failCommand", mode: "off" })
          .catch(() => {});
        await admin.close();
      }
    });
  });

  replicaTest("the read proof uses the replica-set connection", async () => {
    await withServer(async (handle) => {
      await seed(handle.uri);
      await restartMember(handle, ["--setParameter", "enableTestCommands=1"]);
      await waitUntilPrimary(handle.uri);
      const admin = await connect(handle.uri);
      try {
        await admin.db("admin").command({
          configureFailPoint: "failCommand",
          mode: { times: 5 },
          data: {
            failCommands: ["find"],
            appName: "freeze-runner-api-read",
            errorCode: 13,
            namespace: "gogocash.items",
          },
        });
        const run = startRunner(handle, [], 15);
        const result = await finished(run, 30_000);
        assert.equal(result.code, 1, scrub(result.text));
        assert.match(result.text, /step: prove read: error \(Unauthorized\)/);
        assert.doesNotMatch(result.text, /step: frozen/);
        assert.match(result.text, /step: release hold: ok/);
        assertClean(result.text);
        assert.equal(await shopCount(handle.uri), 3);
      } finally {
        await admin
          .db("admin")
          .command({ configureFailPoint: "failCommand", mode: "off" })
          .catch(() => {});
        await admin.close();
      }
    });
  });

  replicaTest("a step-down behind fsyncLock gives up and withholds release hold: ok", async () => {
    await withServer(async (handle) => {
      const before = await memberSample(handle.uri);
      const locker = await connect(handle.uri);
      const started = Date.now();
      try {
        await locker.db("admin").command({ fsync: 1, lock: true });
        const run = startRunner(handle, [], 0, { defaultHold: true });
        const result = await finished(run, 40_000);
        const elapsed = Date.now() - started;
        assert.equal(result.code, 1, scrub(result.text));
        assert.match(result.text, /freeze-runner: failed: MaxTimeMSExpired/, scrub(result.text));
        assert.match(result.text, /step: release hold: not writable/, scrub(result.text));
        assert.doesNotMatch(result.text, /step: release hold: ok/);
        assert.ok(
          elapsed >= 8_000 && elapsed < 30_000,
          `elapsed ${elapsed}: ${scrub(result.text)}`,
        );
        assert.equal(handle.server().child.exitCode, null);
        assert.equal(handle.server().child.signalCode, null);
        await locker.db("admin").command({ fsyncUnlock: 1 });
        await waitUntilPrimary(handle.uri);
        const write = await probeWrite(handle.uri);
        assert.equal(write.ok, true, write.codeName ?? scrub(result.text));
        assert.equal(await isPrimary(handle.uri), true);
        const after = await memberSample(handle.uri);
        assert.equal(after.pid, before.pid);
        assert.equal(after.processId, before.processId);
        assert.equal(handle.server().child.exitCode, null);
        assert.doesNotMatch(result.text, /step: release hold: ok/);
        assertClean(result.text);
      } finally {
        await locker.db("admin").command({ fsyncUnlock: 1 }).catch(() => {});
        await locker.close();
      }
    });
  }, 90_000);
});
