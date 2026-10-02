// Guards for harness.mjs (#3045). The probes rewrite collections and read the
// oplog, so the harness must refuse anything but a throwaway loopback replica
// set, and reduce every change event to metadata before anything is kept.
// Nothing here needs Mongo or Docker: a fake `docker` on PATH records its
// arguments, and the signal test points the driver at a closed loopback port.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Binary, Long, MongoClient, ObjectId, Timestamp } from "mongodb";

import {
  assertInitiateAllowed,
  assertLoopback,
  containerName,
  createHasher,
  ensureReplicaSet,
  errorCode,
  eventMeta,
  parseArgs,
  parseProbeList,
  startContainer,
  targetLabel,
} from "./harness.mjs";

const IMAGE =
  "mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd";

const script = fileURLToPath(new URL("./harness.mjs", import.meta.url));

test("probe lists accept ranges and lists within 1-6 only", () => {
  assert.deepEqual(parseProbeList("1-5"), [1, 2, 3, 4, 5]);
  assert.deepEqual(parseProbeList("4,1,2-3"), [1, 2, 3, 4]);
  assert.deepEqual(parseProbeList("6"), [6]);
  for (const bad of ["0", "7", "1-9", "5-2", "a", "1,,2"]) assert.equal(parseProbeList(bad), null, bad);
  assert.equal(parseArgs(["--probes", "9"]), null);
  assert.equal(parseArgs(["--unknown"]), null);
  assert.deepEqual(parseArgs(["--fresh-container", "--out", "r.json"]), {
    probes: [1, 2, 3, 4, 5],
    freshContainer: true,
    initiate: false,
    out: "r.json",
  });
});

test("only loopback seed lists pass the guard", () => {
  for (const uri of [
    "mongodb://127.0.0.1:27017/?replicaSet=rs0",
    "mongodb://localhost:40001/?directConnection=true",
  ]) {
    assert.doesNotThrow(() => assertLoopback(new MongoClient(uri)), uri);
  }
  for (const uri of [
    "mongodb://db.example.invalid:27017/?replicaSet=rs0",
    "mongodb://127.0.0.1:27017,10.0.0.5:27017/?replicaSet=rs0",
    "mongodb://192.0.2.10:27017/",
  ]) {
    assert.throws(() => assertLoopback(new MongoClient(uri)), /loopback/, uri);
  }
});

test("a fresh container needs an image pinned by digest, checked before docker runs", () => {
  for (const image of [undefined, "mongo:8.0.28", "mongo:latest", "mongo@sha256:abc"]) {
    assert.throws(() => startContainer(image, containerName("run-1")), /PROBE_IMAGE/);
  }
  assert.match(containerName("Depot-123-1"), /^capture-probe-depot-123-1-[0-9a-f]{8}$/);
  assert.notEqual(containerName("r"), containerName("r"));
});

/** A fake `docker` that appends its arguments to $FAKE_DOCKER_LOG. */
function fakeDocker() {
  const dir = mkdtempSync(join(tmpdir(), "capture-probes-docker-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const log = join(dir, "docker.log");
  writeFileSync(
    join(bin, "docker"),
    [
      "#!/bin/sh",
      'echo "$*" >> "$FAKE_DOCKER_LOG"',
      'case "$1" in',
      '  run) [ "$FAKE_DOCKER_RUN_FAIL" = 1 ] && exit 125; echo fake-container-id ;;',
      '  port) echo "127.0.0.1:$FAKE_DOCKER_PORT" ;;',
      "esac",
      "exit 0",
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "docker"), 0o755);
  const calls = () => {
    try {
      return readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  return { dir, bin, log, calls, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a failed docker run removes the named container before it reports", () => {
  const docker = fakeDocker();
  const saved = { ...process.env };
  try {
    process.env.PATH = `${docker.bin}:${saved.PATH}`;
    process.env.FAKE_DOCKER_LOG = docker.log;
    process.env.FAKE_DOCKER_RUN_FAIL = "1";
    const name = containerName("run-1");
    assert.throws(() => startContainer(IMAGE, name), /docker run failed/);
    const calls = docker.calls();
    assert.equal(calls.length, 2, calls.join(" | "));
    assert.match(calls[0], new RegExp(`^run .*--name ${name} `));
    assert.equal(calls[1], `rm --force ${name}`);
  } finally {
    for (const key of ["PATH", "FAKE_DOCKER_LOG", "FAKE_DOCKER_RUN_FAIL"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    docker.cleanup();
  }
});

async function closedLoopbackPort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

for (const [signal, code] of [
  ["SIGTERM", 143],
  ["SIGINT", 130],
]) {
  test(`${signal} while probing removes the container and exits ${code}`, async () => {
    const docker = fakeDocker();
    try {
      const child = spawn(process.execPath, [script, "--fresh-container", "--probes", "1"], {
        env: {
          PATH: `${docker.bin}:${process.env.PATH}`,
          FAKE_DOCKER_LOG: docker.log,
          FAKE_DOCKER_PORT: String(await closedLoopbackPort()),
          PROBE_IMAGE: IMAGE,
          PROBE_RUN_ID: "signal-test",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const exited = new Promise((resolve) => child.on("exit", (status, sig) => resolve({ status, sig })));
      // The container is "up" once its port was read; the driver then waits
      // on the closed port, which is when an operator would press Ctrl-C.
      const deadline = Date.now() + 20_000;
      while (!docker.calls().some((call) => call.startsWith("port ")) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      child.kill(signal);
      const { status, sig } = await exited;
      assert.equal(sig, null, "the handler exits; the signal does not kill the process");
      assert.equal(status, code);
      const calls = docker.calls();
      const name = /--name (capture-probe-signal-test-[0-9a-f]{8}) /.exec(calls[0])?.[1];
      assert.ok(name, calls.join(" | "));
      assert.ok(calls.includes(`rm --force ${name}`), calls.join(" | "));
    } finally {
      docker.cleanup();
    }
  });
}

test("a local-binary label must agree with the server's buildInfo", () => {
  assert.equal(targetLabel(undefined, "macos-arm64"), "existing-replica-set");
  assert.equal(targetLabel("", "macos-arm64"), "existing-replica-set");
  assert.equal(targetLabel("local-binary-macos-arm64", "macos-arm64"), "local-binary-macos-arm64");
  assert.equal(targetLabel("local-binary-linux-x86_64", "linux-x86_64"), "local-binary-linux-x86_64");
  // A label claiming another platform build is refused, not recorded.
  assert.throws(() => targetLabel("local-binary-macos-arm64", "linux-x86_64"), (error) => {
    assert.equal(error.exitCode, 4);
    assert.match(error.message, /buildInfo/);
    return true;
  });
  assert.throws(() => targetLabel("local-binary-macos-arm64", "unknown-unknown"), /buildInfo/);
  // A label of the wrong shape is a usage error, not a silent fallback.
  assert.throws(() => targetLabel("prod-cluster", "macos-arm64"), (error) => error.exitCode === 2);
});

test("--initiate is allowed only for a dbPath under the temp dir, or an explicit port opt-in", () => {
  const root = mkdtempSync(join(tmpdir(), "capture-probes-initiate-"));
  try {
    const real = join(root, "real");
    const db = join(real, "db");
    mkdirSync(db, { recursive: true });
    symlinkSync(real, join(root, "link"));
    const ok = (opts) => assert.doesNotThrow(() => assertInitiateAllowed(opts));
    const refused = (opts) =>
      assert.throws(
        () => assertInitiateAllowed(opts),
        (error) => error.exitCode === 4 && /initiate/.test(error.message),
      );
    ok({ dbPath: db, port: 40001, tmpDir: real });
    // macOS /tmp is a symlink to /private/tmp: both sides resolve first.
    ok({ dbPath: join(root, "link", "db"), port: 40001, tmpDir: real });
    ok({ dbPath: db, port: 40001, tmpDir: join(root, "link") });
    refused({ dbPath: real, port: 40001, tmpDir: real });
    refused({ dbPath: "/data/db", port: 40001, tmpDir: real });
    refused({ dbPath: join(real, "..", "..", "etc"), port: 40001, tmpDir: real });
    refused({ dbPath: undefined, port: 40001, tmpDir: real });
    // PROBE_ALLOW_INITIATE=<port> opts one node in, by its exact port.
    ok({ dbPath: "/data/db", port: 40001, tmpDir: real, allowPort: "40001" });
    refused({ dbPath: "/data/db", port: 40001, tmpDir: real, allowPort: "40002" });
    refused({ dbPath: "/data/db", port: 40001, tmpDir: real, allowPort: "1" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** A client double: admin commands answered by `reply`, every command recorded. */
function fakeClient(reply) {
  const commands = [];
  return {
    commands,
    db: () => ({
      command: async (body) => {
        const name = Object.keys(body)[0];
        commands.push(name);
        return reply(name, body);
      },
    }),
  };
}

test("an uninitiated node outside the temp dir is refused before replSetInitiate", async () => {
  const notInitiated = Object.assign(new Error("no replset config"), { code: 94, codeName: "NotYetInitialized" });
  const client = fakeClient((name) => {
    if (name === "replSetGetStatus") throw notInitiated;
    if (name === "getCmdLineOpts") return { parsed: { storage: { dbPath: "/data/db" } } };
    if (name === "hello") return { isWritablePrimary: true };
    return {};
  });
  await assert.rejects(
    ensureReplicaSet(client, { initiate: true, memberHost: "127.0.0.1:40001", port: 40001, tmpDir: tmpdir() }),
    (error) => error.exitCode === 4,
  );
  assert.deepEqual(client.commands, ["replSetGetStatus", "getCmdLineOpts"]);

  const tmpNode = fakeClient((name) => {
    if (name === "replSetGetStatus") throw notInitiated;
    if (name === "getCmdLineOpts") return { parsed: { storage: { dbPath: join(tmpdir(), "capture-probes-db") } } };
    if (name === "hello") return { isWritablePrimary: true };
    return {};
  });
  await ensureReplicaSet(tmpNode, { initiate: true, memberHost: "127.0.0.1:40001", port: 40001, tmpDir: tmpdir() });
  assert.deepEqual(tmpNode.commands, ["replSetGetStatus", "getCmdLineOpts", "replSetInitiate", "hello"]);

  // The harness's own fresh container needs no dbPath check.
  const own = fakeClient((name) => {
    if (name === "replSetGetStatus") throw notInitiated;
    if (name === "hello") return { isWritablePrimary: true };
    return {};
  });
  await ensureReplicaSet(own, { initiate: true, memberHost: "127.0.0.1:27017", ownContainer: true });
  assert.deepEqual(own.commands, ["replSetGetStatus", "replSetInitiate", "hello"]);
});

test("event metadata keeps hashes and shape, never values", () => {
  const canaryId = new ObjectId("650f1c2e9b1e8a0012345678");
  const lsid = new Binary(Buffer.from("00112233445566778899aabbccddeeff", "hex"), 4);
  const raw = {
    _id: { _data: "8266F0C0DE000000012B0429296E1404" },
    operationType: "update",
    clusterTime: new Timestamp({ t: 1790000000, i: 7 }),
    lsid: { id: lsid, uid: new Binary(Buffer.alloc(32, 9)) },
    txnNumber: Long.fromNumber(42),
    ns: { db: "capture_probes_x", coll: "p1_a" },
    documentKey: { _id: canaryId },
    fullDocument: { _id: canaryId, email: "canary@example.invalid", payload: new Binary(Buffer.from("secret-canary")) },
    updateDescription: { updatedFields: { email: "canary@example.invalid" }, removedFields: [] },
  };
  const hash = createHasher(Buffer.alloc(16, 1));
  const meta = eventMeta(raw, 3, hash, 11);
  assert.deepEqual(
    { ...meta, lsid: typeof meta.lsid, docKey: typeof meta.docKey },
    {
      seq: 11,
      batch: 3,
      op: "update",
      coll: "p1_a",
      ct: { t: 1790000000, i: 7 },
      lsid: "string",
      txn: "42",
      txnOpIndex: false,
      docKey: "string",
      split: null,
      hasFullDocument: true,
      hasUpdateDescription: true,
      hasOperationDescription: false,
      fields: Object.keys(raw),
    },
  );
  const text = JSON.stringify(meta);
  for (const canary of ["650f1c2e9b1e8a0012345678", "canary@example.invalid", "secret-canary", "00112233445566778899"]) {
    assert.ok(!text.includes(canary), `metadata must not carry ${canary}`);
  }
  // Salted per run: the same lsid hashes differently under another salt.
  assert.notEqual(createHasher(Buffer.alloc(16, 2))(lsid.buffer), meta.lsid);
  assert.equal(hash(lsid.buffer), meta.lsid);
});

test("errors are reduced to a code name, never a server message", () => {
  const server = Object.assign(new Error("E11000 duplicate key { email: \"canary@example.invalid\" }"), {
    code: 11000,
    codeName: "DuplicateKey",
  });
  assert.equal(errorCode(server), "DuplicateKey(11000)");
  assert.equal(errorCode(Object.assign(new Error("x canary"), { code: 10334 })), "code(10334)");
  assert.equal(errorCode(new TypeError("canary")), "TypeError");
  assert.equal(errorCode({ codeName: "has spaces canary" }), "unknown");
});

test("the CLI skips without a target, fails when one is required, and refuses non-loopback", () => {
  const env = { PATH: process.env.PATH };
  const skipped = spawnSync(process.execPath, [script], { encoding: "utf8", env });
  assert.equal(skipped.status, 0);
  assert.match(skipped.stderr, /SKIPPED/);

  const required = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: { ...env, PROBE_REQUIRE_MONGO: "1" },
  });
  assert.equal(required.status, 3);

  const remote = spawnSync(process.execPath, [script, "--probes", "1"], {
    encoding: "utf8",
    env: { ...env, PROBE_MONGO_URI: "mongodb://user:hunter2-canary@db.example.invalid:27017/?replicaSet=rs0" },
    timeout: 30_000,
  });
  assert.equal(remote.status, 4);
  const output = `${remote.stdout}${remote.stderr}`;
  assert.ok(!output.includes("example.invalid") && !output.includes("hunter2-canary"));

  const usage = spawnSync(process.execPath, [script, "--probes", "0"], { encoding: "utf8", env });
  assert.equal(usage.status, 2);

  // A malformed label is a usage error before any connection is made.
  const label = spawnSync(process.execPath, [script, "--probes", "1"], {
    encoding: "utf8",
    env: { ...env, PROBE_MONGO_URI: "mongodb://127.0.0.1:1/?directConnection=true", PROBE_TARGET_LABEL: "prod-cluster" },
    timeout: 30_000,
  });
  assert.equal(label.status, 2);
  assert.ok(!`${label.stdout}${label.stderr}`.includes("prod-cluster"));
});
