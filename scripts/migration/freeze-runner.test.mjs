import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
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

// These tests start the same one-member set as scripts/mongo-test-replset.mjs
// (no authentication, loopback only) and run the freeze runner against it.
// The URI is handed over in a file, never as an argument.
const RUNNER = fileURLToPath(new URL("./freeze-runner.mjs", import.meta.url));
const REPO_ROOT = path.resolve(path.dirname(RUNNER), "../..");
const { MongoClient } = createRequire(path.join(REPO_ROOT, "apps/api/package.json"))(
  "mongodb",
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function scrub(text) {
  return String(text).replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "[redacted]");
}

function runnerEnv(handle, hold) {
  const env = { ...process.env, FREEZE_HOLD_SECONDS: String(hold) };
  delete env.FREEZE_MONGO_URI;
  env.FREEZE_MONGO_URI_FILE = handle.uriFile;
  return env;
}

function startRunner(handle, args, hold) {
  const child = spawn(process.execPath, [RUNNER, ...args], {
    env: runnerEnv(handle, hold),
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
      .db("freeze_probe")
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

/** A refusal the server has settled on. A selection error is tried again. */
async function expectRefused(uri) {
  const deadline = Date.now() + 8_000;
  let last = { ok: true, codeName: null, name: "none" };
  while (Date.now() < deadline) {
    last = await probeWrite(uri);
    if (last.ok || last.codeName === "NotWritablePrimary") return last;
    await sleep(200);
  }
  return last;
}

async function fullRead(uri) {
  const client = await connect(uri);
  try {
    const db = client.db("freeze_probe");
    const cols = await db.listCollections({}, { nameOnly: true }).toArray();
    let documents = 0;
    for (const col of cols) {
      if (col.name.startsWith("system.")) continue;
      const rows = await db
        .collection(col.name)
        .find({}, { readPreference: "secondaryPreferred" })
        .toArray();
      documents += rows.length;
    }
    return documents;
  } finally {
    await client.close();
  }
}

async function primary(uri) {
  const client = await connect(uri);
  try {
    const hello = await client.db("admin").command({ hello: 1 });
    return hello.isWritablePrimary === true;
  } finally {
    await client.close();
  }
}

async function restartMember(handle) {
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

async function withServer(fn) {
  const osRelease = existsSync("/etc/os-release")
    ? readFileSync("/etc/os-release", "utf8")
    : "";
  const buildPath = buildPathFor({
    platform: process.platform,
    arch: process.arch,
    osRelease,
  });
  assert.ok(buildPath, "no pinned mongod for this host");
  const mongodPath = await ensureMongod(buildPath, { report: () => {} });
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "freeze-runner-"));
  let server = await startReplicaSet(mongodPath, dataDir, {
    mongodPin: PINNED_MONGOD_SHA256[buildPath],
  });
  const uri = `mongodb://127.0.0.1:${server.port}/?directConnection=true`;
  const uriFile = path.join(dataDir, "uri");
  writeFileSync(uriFile, `${uri}\n`, { mode: 0o600 });
  const children = new Set();
  const handle = {
    uri,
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
        child.kill("SIGTERM");
      }
    }
    await stopReplicaSet(server, { report: () => {} }).catch(() => {});
    rmSync(dataDir, { recursive: true, force: true });
  }
}

describe("freeze runner", { concurrency: 1, timeout: 120_000 }, () => {
  test("after the runner a write is refused and a full secondaryPreferred read works", async () => {
    await withServer(async (handle) => {
      await seed(handle.uri);
      // The hold is shorter than this wait. On one member it ends unless renewed.
      const run = startRunner(handle, [], 10);
      await untilText(run, /step: frozen/, 30_000);
      const refused = await expectRefused(handle.uri);
      assert.equal(refused.ok, false);
      assert.equal(refused.codeName, "NotWritablePrimary");
      assert.equal(await fullRead(handle.uri), 3);
      assert.match(run.text(), /step: prove write: refused \(NotWritablePrimary\)/);
      assert.match(
        run.text(),
        /step: prove read: ok \(collections: 1, documents: 3\)/,
      );
      assert.equal(run.text().includes("mongodb:"), false);
      await sleep(12_000);
      assert.equal(run.child.exitCode, null);
      const still = await expectRefused(handle.uri);
      assert.equal(still.ok, false);
      assert.equal(still.codeName, "NotWritablePrimary");
      assert.equal(await fullRead(handle.uri), 3);
    });
  });

  test("the abort restores a primary and writes", async () => {
    await withServer(async (handle) => {
      await seed(handle.uri);
      const run = startRunner(handle, [], 30);
      await untilText(run, /step: frozen/, 30_000);
      const refused = await expectRefused(handle.uri);
      assert.equal(refused.ok, false);
      assert.equal(refused.codeName, "NotWritablePrimary");
      run.child.kill("SIGTERM");
      await finished(run);
      const abort = startRunner(handle, ["--abort"], 30);
      const result = await finished(abort);
      assert.equal(result.code, 0);
      const primaryAt = result.text.indexOf("step: primary: ready in ");
      const writeAt = result.text.indexOf("step: prove write: ok");
      assert.ok(primaryAt >= 0, scrub(result.text));
      assert.ok(writeAt > primaryAt, scrub(result.text));
      assert.match(result.text, /step: primary: ready in \d+ ms/);
      assert.match(result.text, /step: writes restored/);
      assert.equal(result.text.includes("mongodb:"), false);
      assert.equal(await primary(handle.uri), true);
      const restored = await probeWrite(handle.uri);
      assert.equal(restored.ok, true);
    });
  });

  test("a restart of the member during the freeze is detected and reported", async () => {
    await withServer(async (handle) => {
      await seed(handle.uri);
      const run = startRunner(handle, [], 30);
      await untilText(run, /step: frozen/, 30_000);
      await restartMember(handle);
      await untilText(
        run,
        /RESTART: the member restarted and the freeze is lost/,
        20_000,
      );
      const code = await finished(run);
      assert.notEqual(code.code, 0);
      const last = code.text.trim().split("\n").at(-1);
      assert.equal(last, "RESTART: the member restarted and the freeze is lost");
      assert.equal(code.text.includes("mongodb:"), false);
    });
  });

  test("dry-run changes nothing", async () => {
    await withServer(async (handle) => {
      await seed(handle.uri);
      assert.equal(await primary(handle.uri), true);
      assert.equal((await probeWrite(handle.uri)).ok, true);
      const run = startRunner(handle, ["--dry-run"], 30);
      const result = await finished(run);
      assert.equal(result.code, 0);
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
      assert.equal(result.text.includes("mongodb:"), false);
      assert.equal(await primary(handle.uri), true);
      assert.equal((await probeWrite(handle.uri)).ok, true);
    });
  });
});
