// The reverse mirror's rejections against a real mongod 8.0.28 through the
// production writer (src/reverse/mongo-writer.ts), with PGlite as Postgres
// (#3016 V3; plan section 8.1 "Rejections", ADR-0002 "Rejections and the
// HALTED state"). Each case gets the server's own error and proves that the
// runner halts with the right kind, keeps every outbox row, pages once and
// stores nothing but codes:
//
// - E11000: a document only Mongo holds owns the sparse-unique email;
// - 121: a $jsonSchema validator with validationAction 'error';
// - 17420 and 10334: an upserted image over 16 MiB, and an update that grows
//   a stored document past 16 MiB;
// - 13: an auth-enabled standalone this file spawns from
//   SYNC_BRIDGE_TEST_MONGOD, with a role scoped to another collection. It
//   skips in URI mode (CI), which has no binary to spawn;
// - transient: a connected client whose server becomes unreachable (a TCP
//   proxy that closes and refuses new connections) retries, then halts as
//   transient once the budget runs out; repointed and cleared, the rows
//   drain. (A client that never connected is no use here: the driver closes
//   it after the first failed auto-connect, and every later write fails with
//   MongoTopologyClosedError, which halts as a rejection.)
//
// Each test has its own Mongo database and PGlite. Values are synthetic, and
// nothing here prints one or a password.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { MongoClient, type Db, type Document } from "mongodb";

import type { Alert } from "../../src/ops/types.ts";
import { createReverseConsumer, type ReverseConsumer } from "../../src/reverse/consumer.ts";
import type { MirrorSpec } from "../../src/reverse/enqueue-trigger.ts";
import { createMongoReverseTarget, type ReverseTarget } from "../../src/reverse/mongo-writer.ts";
import { createReverseRunner, type ReverseRunner, type ReverseStep } from "../../src/reverse/runner.ts";
import { clearReverseHalt, loadReverseState, type ReverseStateRow } from "../../src/reverse/state.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import { pgliteSqlClient } from "../support/pglite.ts";
import {
  accountsNamespace,
  ID_A,
  ID_B,
  insertAccount,
  oid,
  outboxKeys,
  outboxSeqs,
  prepareAccounts,
  setOwners,
  updateAccount,
} from "../support/reverse-consumer-suite.ts";
import { ACCOUNTS_SPEC } from "../support/reverse-enqueue-suite.ts";
import { rs0Test, type Rs0 } from "./harness.ts";

const TIMEOUT_MS = 30_000;
const MiB = 1024 * 1024;
/** Every synthetic value in this file contains one of these, so a leak is easy to find. */
const VALUE_RE = /example\.invalid|Synthetic value|xxxxxxxx|yyyyyyyy/;
const ID_HOLDER = "65d0000000000000000000f6";

interface Fixture {
  readonly db: Db;
  readonly ns: string;
  readonly sql: SqlClient;
  /** A consumer through the production writer on `client`, and its runner (random 1, a fake clock). */
  rig(client: MongoClient | ReverseTarget): Rig;
}

interface Rig {
  readonly consumer: ReverseConsumer;
  readonly runner: ReverseRunner;
  readonly pages: Alert[];
  readonly reports: string[];
}

function targetOf(client: MongoClient | ReverseTarget): ReverseTarget {
  return client instanceof MongoClient ? createMongoReverseTarget(client, { timeoutMS: TIMEOUT_MS }) : client;
}

/** A fresh database on `client` with an accounts collection (optionally validated) and a PGlite with V1's capture. */
async function withFixture(
  db: Db,
  options: { readonly validator?: Document },
  fn: (f: Fixture) => Promise<void>,
): Promise<void> {
  await db.createCollection(
    "accounts",
    options.validator === undefined ? {} : { validator: options.validator, validationAction: "error", validationLevel: "strict" },
  );
  const ns = `${db.databaseName}.accounts`;
  const spec: MirrorSpec = { ...ACCOUNTS_SPEC, ns };
  const pg = new PGlite();
  const sql = pgliteSqlClient(pg);
  try {
    await prepareAccounts(sql, spec);
    await fn({
      db,
      ns,
      sql,
      rig(target) {
        const consumer = createReverseConsumer({ sql, target: targetOf(target), namespaces: [accountsNamespace(spec)] });
        const pages: Alert[] = [];
        const reports: string[] = [];
        let clock = 0;
        const runner = createReverseRunner({
          consumer,
          sql,
          alerts: {
            async send(alert) {
              pages.push(alert);
            },
          },
          report: (line) => reports.push(line),
          sleep: async (ms) => {
            clock += ms;
          },
          now: () => clock,
          random: () => 1,
        });
        return { consumer, runner, pages, reports };
      },
    });
  } finally {
    await pg.close();
  }
}

const rs0Fixture = (rs: Rs0, prefix: string, options: { readonly validator?: Document }, fn: (f: Fixture) => Promise<void>) =>
  withFixture(rs.database(prefix), options, fn);

/** Steps until the runner stops; at most `max` steps. */
async function untilStopped(runner: ReverseRunner, max = 50): Promise<ReverseStep> {
  let step = await runner.step();
  for (let i = 1; i < max && step.kind !== "halted" && step.kind !== "halted-elsewhere"; i += 1) step = await runner.step();
  return step;
}

/** The runner halted with `kind` and `detail`, marked the row, paged once, and kept every row; nothing holds a value. */
async function assertHalted(
  f: Fixture,
  r: Rig,
  step: ReverseStep,
  expected: { readonly kind: string; readonly detail: string; readonly seqs: readonly string[] },
): Promise<ReverseStateRow> {
  assert.ok(step.kind === "halted", step.kind);
  assert.equal(step.haltKind, expected.kind);
  assert.equal(step.marked, true);
  const row = await loadReverseState(f.sql);
  assert.equal(row.state, "HALTED");
  assert.equal(row.haltCode, "mongo-write-failed");
  assert.equal(row.haltKind, expected.kind);
  assert.equal(row.haltNs, f.ns);
  assert.equal(row.haltDetail, expected.detail);
  assert.deepEqual(r.pages, [{ kind: "halt", code: `reverse.mongo-write-failed.${expected.detail}`, ns: f.ns }]);
  assert.deepEqual(await outboxSeqs(f.sql), expected.seqs, "every row kept");
  assert.doesNotMatch(JSON.stringify({ row, pages: r.pages, reports: r.reports, step }), VALUE_RE);
  return row;
}

rs0Test("a real E11000 against a document only Mongo holds halts as rejection, keeps the rows and pages once", async (rs) => {
  await rs0Fixture(rs, "rev_halt_dup", {}, async (f) => {
    const accounts = f.db.collection("accounts");
    await accounts.createIndex({ email: 1 }, { unique: true, sparse: true });
    await accounts.insertOne({ _id: oid(ID_HOLDER), email: "held@example.invalid" } as Document);
    await setOwners(f.sql, { profile: "pg" }, f.ns);
    await insertAccount(f.sql, ID_A, { displayName: "Synthetic value A" });
    await updateAccount(f.sql, ID_A, "email = 'held@example.invalid', email_state = 'value'");
    const seqs = await outboxSeqs(f.sql);
    const r = f.rig(rs.client);

    await assertHalted(f, r, await r.runner.step(), { kind: "rejection", detail: "11000", seqs });
    assert.equal(await accounts.countDocuments({ _id: oid(ID_A) } as Document), 0);
  });
});

rs0Test("a real DocumentValidationFailure (121) from a $jsonSchema validator halts as rejection; errInfo is not kept", async (rs) => {
  const validator = {
    $jsonSchema: { bsonType: "object", properties: { displayName: { bsonType: "string", maxLength: 12 } } },
  };
  await rs0Fixture(rs, "rev_halt_121", { validator }, async (f) => {
    await setOwners(f.sql, { profile: "pg" }, f.ns);
    await insertAccount(f.sql, ID_A, { displayName: "Synthetic value too long for the validator" });
    const seqs = await outboxSeqs(f.sql);
    const r = f.rig(rs.client);

    await assertHalted(f, r, await r.runner.step(), { kind: "rejection", detail: "121", seqs });
  });
});

rs0Test("an upserted image over 16 MiB (17420) and an update that grows a stored document past 16 MiB (10334) halt as rejection", async (rs) => {
  // { _id, displayName }: 40 bytes around the string, so this is 16 MiB + 100,
  // inside the 16 KiB wire allowance, so the server itself refuses it.
  await rs0Fixture(rs, "rev_halt_17420", {}, async (f) => {
    await setOwners(f.sql, { profile: "pg" }, f.ns);
    await insertAccount(f.sql, ID_A, { displayName: "x".repeat(16 * MiB + 60) });
    const seqs = await outboxSeqs(f.sql);
    const r = f.rig(rs.client);

    await assertHalted(f, r, await r.runner.step(), { kind: "rejection", detail: "17420", seqs });
  });

  await rs0Fixture(rs, "rev_halt_10334", {}, async (f) => {
    // A Mongo-owned field already holds 10 MiB; the PG-owned profile adds 7.
    await f.db.collection("accounts").insertOne({ _id: oid(ID_B), blob: "y".repeat(10 * MiB) } as Document);
    await setOwners(f.sql, { profile: "pg" }, f.ns);
    await insertAccount(f.sql, ID_B, { displayName: "x".repeat(7 * MiB) });
    const seqs = await outboxSeqs(f.sql);
    const r = f.rig(rs.client);

    await assertHalted(f, r, await r.runner.step(), { kind: "rejection", detail: "10334", seqs });
    const stored = await f.db.collection("accounts").findOne({ _id: oid(ID_B) } as Document, { projection: { displayName: 1 } });
    assert.equal(Object.hasOwn(stored ?? {}, "displayName"), false, "the refused update changed nothing");
  });
});

/** A TCP proxy to `target` on a free loopback port; close() refuses new connections and drops the open ones. */
async function tcpProxy(target: { readonly host: string; readonly port: number }): Promise<{ readonly port: number; close(): Promise<void> }> {
  const sockets = new Set<Socket>();
  const server = createServer((inbound) => {
    const outbound = connect(target.port, target.host);
    for (const socket of [inbound, outbound]) {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        sockets.delete(socket);
        inbound.destroy();
        outbound.destroy();
      });
    }
    inbound.pipe(outbound);
    outbound.pipe(inbound);
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port));
  });
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }),
  };
}

const TRANSIENT_CLASSES = new Set(["MongoNetworkError", "MongoNetworkTimeoutError", "MongoServerSelectionError", "MongoOperationTimeoutError"]);

rs0Test("a connected client that loses the server retries, then halts as transient; repointed and cleared, the rows drain", async (rs, t) => {
  await rs0Fixture(rs, "rev_halt_transient", {}, async (f) => {
    const host = rs.client.options.hosts[0]!;
    const proxy = await tcpProxy({ host: host.host ?? "127.0.0.1", port: host.port ?? 27017 });
    // Small timeouts, so each attempt fails fast once the proxy is gone.
    const client = new MongoClient(`mongodb://127.0.0.1:${proxy.port}/?directConnection=true`, {
      serverSelectionTimeoutMS: 200,
      connectTimeoutMS: 200,
    });
    try {
      let current = createMongoReverseTarget(client, { timeoutMS: 2_000 });
      const switchable: ReverseTarget = { write: (op) => current.write(op) };
      const r = f.rig(switchable);
      await setOwners(f.sql, { profile: "pg" }, f.ns);

      // Connected: the first batch goes through the proxy.
      await insertAccount(f.sql, ID_A, { displayName: "Synthetic value A" });
      const through = await r.runner.step();
      assert.ok(through.kind === "batch");

      // The server becomes unreachable: the client's connections drop and new ones are refused.
      await proxy.close();
      await updateAccount(f.sql, ID_A, `"displayName" = 'Synthetic value A2'`);
      await insertAccount(f.sql, ID_B, { displayName: "Synthetic value B" });
      const seqs = await outboxSeqs(f.sql);

      assert.equal((await r.runner.step()).kind, "retry");
      const step = await untilStopped(r.runner);
      const detail = (await loadReverseState(f.sql)).haltDetail;
      assert.ok(detail !== null && TRANSIENT_CLASSES.has(detail), `a transient driver class, got ${String(detail)}`);
      t.diagnostic(`halted as transient with ${detail}`);
      await assertHalted(f, r, step, { kind: "transient", detail, seqs });
      assert.ok(r.reports.filter((line) => /retry \d+ in \d+ ms/.test(line)).length >= 5);

      // Repoint the target at the server, clear the halt, and the kept rows drain.
      current = createMongoReverseTarget(rs.client, { timeoutMS: TIMEOUT_MS });
      await clearReverseHalt(f.sql, { reason: `mongo-write-failed.${detail}`, ns: f.ns, operator: "synthetic.operator" });
      const next = f.rig(switchable);
      const drained = await next.runner.step();
      assert.ok(drained.kind === "batch");
      assert.equal(drained.rows, 2);
      assert.deepEqual(await outboxKeys(f.sql), []);
      const stored = await f.db.collection("accounts").find({}, { projection: { displayName: 1 } }).sort({ _id: 1 }).toArray();
      assert.deepEqual(
        stored.map((doc) => doc.displayName),
        ["Synthetic value A2", "Synthetic value B"],
      );
      assert.deepEqual(next.pages, []);
    } finally {
      await client.close();
      await proxy.close();
    }
  });
});

// --------------------------------------------- Unauthorized (code 13)

const MONGOD = process.env.SYNC_BRIDGE_TEST_MONGOD;
const URI = process.env.SYNC_BRIDGE_TEST_MONGO_URI;
const AUTH_NAME = "an Unauthorized write (13) to a collection outside the role's scope halts as rejection";

/** A free loopback port: bound, then released. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address !== null && typeof address === "object") resolve(address.port);
        else reject(new Error("no port"));
      });
    });
  });
}

/** Runs `fn` against an auth-enabled standalone mongod on a fresh directory and port, then removes both. */
async function withAuthMongod(binary: string, fn: (uri: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-auth-"));
  const port = await freePort();
  const child = spawn(
    binary,
    ["--auth", "--dbpath", dir, "--port", String(port), "--bind_ip", "127.0.0.1", "--logpath", join(dir, "mongod.log"), "--wiredTigerCacheSizeGB", "0.25"],
    { stdio: "ignore" },
  );
  const kill = () => child.kill("SIGKILL");
  process.once("exit", kill);
  try {
    await fn(`mongodb://127.0.0.1:${port}/?directConnection=true`);
  } finally {
    process.removeListener("exit", kill);
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill("SIGTERM");
      const timer = setTimeout(kill, 20_000);
      await exited;
      clearTimeout(timer);
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

async function authCase(binary: string): Promise<void> {
  await withAuthMongod(binary, async (uri) => {
    // Random synthetic credentials, never printed. The first user is created
    // through the localhost exception, which closes once it exists.
    const rootPassword = randomBytes(24).toString("base64url");
    const writerPassword = randomBytes(24).toString("base64url");
    const bootstrap = new MongoClient(uri, { serverSelectionTimeoutMS: 30_000 });
    try {
      await bootstrap.db("admin").command({ createUser: "synthetic_root", pwd: rootPassword, roles: [{ role: "root", db: "admin" }] });
    } finally {
      await bootstrap.close();
    }
    const root = new MongoClient(uri, { auth: { username: "synthetic_root", password: rootPassword }, authSource: "admin" });
    const writer = new MongoClient(uri, { auth: { username: "synthetic_writer", password: writerPassword }, authSource: "admin" });
    try {
      const admin = root.db("admin");
      await admin.command({
        createRole: "synthetic_one_collection",
        privileges: [{ resource: { db: "sb_auth", collection: "allowed" }, actions: ["find", "insert", "update", "remove"] }],
        roles: [],
      });
      await admin.command({
        createUser: "synthetic_writer",
        pwd: writerPassword,
        roles: [{ role: "synthetic_one_collection", db: "admin" }],
      });
      // The role can write its own collection, so the refusal below is about scope.
      await writer.db("sb_auth").collection("allowed").insertOne({ probe: 1 }, { writeConcern: { w: "majority", j: true } });

      await withFixture(root.db("sb_auth"), {}, async (f) => {
        await setOwners(f.sql, { profile: "pg" }, f.ns);
        await insertAccount(f.sql, ID_A, { displayName: "Synthetic value A" });
        const seqs = await outboxSeqs(f.sql);
        const r = f.rig(writer);

        await assertHalted(f, r, await r.runner.step(), { kind: "rejection", detail: "13", seqs });
        assert.equal(await f.db.collection("accounts").countDocuments(), 0);
        const reportText = r.reports.join("\n");
        assert.ok(!reportText.includes(rootPassword) && !reportText.includes(writerPassword));
      });
    } finally {
      await writer.close();
      await root.close();
    }
  });
}

if (MONGOD) {
  test(AUTH_NAME, { timeout: 120_000 }, () => authCase(MONGOD));
} else if (URI) {
  test(AUTH_NAME, { skip: "needs SYNC_BRIDGE_TEST_MONGOD to spawn an auth-enabled standalone; URI mode (CI) has no binary" }, () => {});
} else {
  // Neither: skipped, or failed under SYNC_BRIDGE_REQUIRE_MONGO=1, as every rs0 test.
  rs0Test(AUTH_NAME, async () => {});
}
