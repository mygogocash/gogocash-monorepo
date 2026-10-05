// The reverse mirror's service against a real mongod 8.0.28 replica set
// (#3016): runReverse() with the production composition
// (connectReversePorts: a MongoClient connected at start-up, the writer
// acknowledged with w:'majority', j:true, and reverse-clear-halt's read-only
// checks) and PGlite as Postgres, with V1's synthetic accounts tables and
// their capture triggers. The intents go to a
// second PGlite, as PGlite has one session per database and the batch holds
// it. Each test has its own Mongo database and PGlite; values are synthetic,
// and nothing here prints one.

import assert from "node:assert/strict";

import { PGlite } from "@electric-sql/pglite";
import { MongoClient, type Db, type Document } from "mongodb";

import { EXIT } from "../../src/main.ts";
import type { Alert } from "../../src/ops/types.ts";
import type { MirrorSpec } from "../../src/reverse/enqueue-trigger.ts";
import type { MongoOp } from "../../src/reverse/project.ts";
import {
  connectReversePorts,
  createMongoChecks,
  docKeyOf,
  runReverse,
  type ReverseDeps,
  type ReverseTuning,
} from "../../src/reverse/service.ts";
import { loadReverseState, markReverseHalted } from "../../src/reverse/state.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import { pgliteSqlClient } from "../support/pglite.ts";
import {
  accountsNamespace,
  ID_A,
  ID_B,
  ID_C,
  insertAccount,
  ledgerRows,
  oid,
  outboxSeqs,
  pgliteLedger,
  prepareAccounts,
  setOwners,
  updateAccount,
  type IntentLedger,
} from "../support/reverse-consumer-suite.ts";
import { ACCOUNTS_SPEC } from "../support/reverse-enqueue-suite.ts";
import { rs0Test, type Rs0 } from "./harness.ts";

const PASSWORD = "Sentinel-Pa55word";
const KEY = new Uint8Array(32).fill(0x3c);
const VALUE_RE = /Synthetic value|example\.invalid/;
const ID_HOLDER = "65d0000000000000000000f6";

interface Fixture {
  readonly db: Db;
  readonly ns: string;
  readonly sql: SqlClient;
  readonly ledger: IntentLedger;
  readonly pages: Alert[];
  readonly log: string[];
  /** For each ping, how many writes mongod had acknowledged by then (command monitoring). */
  readonly beats: number[];
  readonly controller: AbortController;
  /** The client the composition created: whether it was closed. */
  readonly clients: { closed: boolean }[];
  output(): string;
  /** Called after every runner sleep; a test aborts the controller here. */
  onSleep: () => Promise<void> | void;
  deps(options?: { tuning?: ReverseTuning; uri?: string; serverSelectionTimeoutMS?: number }): ReverseDeps;
  /** Runs reverse-clear-halt with these flags (operator kunanon, preview by default); the output is kept. */
  clear(flags: Record<string, string>): Promise<number>;
  /** The stdout so far. */
  stdout(): string;
}

/** The replica set's own URI for a fresh client, built from the shared client's host. */
function uriOf(rs: Rs0): string {
  const host = rs.client.options.hosts[0]!;
  return `mongodb://${host.host}:${host.port}/?directConnection=true`;
}

async function withFixture(rs: Rs0, prefix: string, fn: (f: Fixture) => Promise<void>): Promise<void> {
  const db = rs.database(prefix);
  await db.createCollection("accounts");
  const ns = `${db.databaseName}.accounts`;
  const spec: MirrorSpec = { ...ACCOUNTS_SPEC, ns };
  const pg = new PGlite();
  const sql = pgliteSqlClient(pg);
  const ledger = await pgliteLedger();
  let stdout = "";
  let stderr = "";
  let writes = 0;
  try {
    await prepareAccounts(sql, spec);
    const controller = new AbortController();
    const f: Fixture = {
      db,
      ns,
      sql,
      ledger,
      pages: [],
      log: [],
      beats: [],
      controller,
      clients: [],
      output: () => stdout + stderr,
      stdout: () => stdout,
      onSleep: () => undefined,
      clear(flags) {
        const argv = ["reverse-clear-halt", ...Object.entries({ operator: "kunanon", environment: "preview", ...flags }).flatMap(([k, v]) => [`--${k}`, v])];
        return runReverse(argv, f.deps());
      },
      deps(options = {}) {
        return {
          // The composition below connects to the replica set; these values are synthetic and only parsed.
          env: {
            SYNC_BRIDGE_REVERSE_MONGO_URI: `mongodb://bridge_reverse:${PASSWORD}@127.0.0.1:1/${db.databaseName}`,
            SYNC_BRIDGE_REVERSE_PG_URL: `postgresql://bridge_reverse:${PASSWORD}@127.0.0.1:1/gogocash?sslmode=verify-full`,
            SYNC_BRIDGE_ECHO_KEY_FILE: "/synthetic/echo.key",
          },
          stdout: { write: (chunk: string) => (stdout += chunk) },
          stderr: { write: (chunk: string) => (stderr += chunk) },
          clock: () => performance.now(),
          sleep: async () => {
            await f.onSleep();
          },
          random: () => 1,
          readEchoKey: () => KEY,
          namespaces: () => [accountsNamespace(spec)],
          connect: (config) =>
            connectReversePorts(config, {
              targets: () => {
                const client = new MongoClient(options.uri ?? uriOf(rs), {
                  appName: "sync-bridge-reverse-test",
                  serverSelectionTimeoutMS: options.serverSelectionTimeoutMS ?? 30_000,
                  monitorCommands: true,
                });
                client.on("commandSucceeded", (event) => {
                  if (event.commandName === "update" || event.commandName === "delete") writes += 1;
                });
                const state = { closed: false };
                f.clients.push(state);
                const close = client.close.bind(client);
                client.close = async (force?: boolean) => {
                  state.closed = true;
                  return close(force);
                };
                return { mongo: client, sql: { ...sql, end: async () => undefined }, intents: ledger.sql };
              },
              writeTimeoutMS: 30_000,
            }),
          alerts: {
            async send(alert: Alert) {
              f.pages.push(alert);
              f.log.push(`page ${alert.code}`);
            },
          },
          heartbeat: {
            beat: () => {
              f.log.push("beat");
              f.beats.push(writes);
            },
            stop: () => void f.log.push("stop"),
          },
          signal: controller.signal,
          tuning: { checkMs: 0, idleMs: 50, ...options.tuning },
        };
      },
    };
    await fn(f);
  } finally {
    await ledger.end();
    await pg.close();
  }
}

/** Aborts the run (as SIGTERM does) at the first sleep once the outbox is empty. */
function abortWhenDrained(f: Fixture): void {
  f.onSleep = async () => {
    if ((await outboxSeqs(f.sql)).length === 0) f.controller.abort();
  };
}

const accounts = (f: Fixture) => f.db.collection("accounts");

rs0Test("reverse-run drains a synthetic outbox into mongod (an upsert, an update and a delete), then stops on SIGTERM: exit 0, the client closed", async (rs) => {
  await withFixture(rs, "rev_svc_drain", async (f) => {
    await setOwners(f.sql, { profile: "pg" }, f.ns);
    // B and C exist in Mongo already; B's profile is about to change, and C's row to go.
    await accounts(f).insertMany([{ _id: oid(ID_B), tier: "silver" }, { _id: oid(ID_C), tier: "bronze" }] as Document[]);
    await insertAccount(f.sql, ID_A, { displayName: "Synthetic value A" });
    await insertAccount(f.sql, ID_B, { tier: "silver", displayName: "Synthetic value B" });
    await insertAccount(f.sql, ID_C, { displayName: "Synthetic value C" });
    await updateAccount(f.sql, ID_B, `"displayName" = 'Synthetic value B2'`);
    await f.sql.query("DELETE FROM app.accounts WHERE id = $1::text", [ID_C]);
    abortWhenDrained(f);

    assert.equal(await runReverse(["reverse-run"], f.deps()), EXIT.OK, f.output());
    assert.deepEqual(await outboxSeqs(f.sql), []);
    const a = await accounts(f).findOne({ _id: oid(ID_A) } as Document);
    const b = await accounts(f).findOne({ _id: oid(ID_B) } as Document);
    assert.equal(a?.displayName, "Synthetic value A", "upserted with the owned paths only");
    assert.equal(a?.tier, undefined, "a Mongo-owned path is not written");
    assert.equal(b?.displayName, "Synthetic value B2");
    assert.equal(b?.tier, "silver", "the Mongo-owned field is kept");
    assert.equal(await accounts(f).countDocuments({ _id: oid(ID_C) } as Document), 0, "the row's delete reached Mongo");
    assert.ok((await ledgerRows(f.ledger.peer)).length > 0, "every write recorded its intent");
    assert.deepEqual(f.pages, []);
    assert.ok(f.beats.length > 0);
    assert.deepEqual(f.clients, [{ closed: true }]);
    assert.equal(f.log.at(-1), "stop");
    assert.doesNotMatch(f.output(), VALUE_RE);
    assert.ok(!f.output().includes(PASSWORD));
  });
});

rs0Test("a real E11000 marks HALTED, keeps every row and pages once; the next start finds HALTED and stops without a page", async (rs) => {
  await withFixture(rs, "rev_svc_dup", async (f) => {
    await accounts(f).createIndex({ email: 1 }, { unique: true, sparse: true });
    await accounts(f).insertOne({ _id: oid(ID_HOLDER), email: "held@example.invalid" } as Document);
    await setOwners(f.sql, { profile: "pg" }, f.ns);
    await insertAccount(f.sql, ID_A, { displayName: "Synthetic value A" });
    await updateAccount(f.sql, ID_A, "email = 'held@example.invalid', email_state = 'value'");
    const seqs = await outboxSeqs(f.sql);

    assert.equal(await runReverse(["reverse-run"], f.deps()), EXIT.HALTED, f.output());
    const row = await loadReverseState(f.sql);
    assert.deepEqual([row.state, row.haltCode, row.haltKind, row.haltNs, row.haltDetail], [
      "HALTED",
      "mongo-write-failed",
      "rejection",
      f.ns,
      "11000",
    ]);
    assert.deepEqual(f.pages, [{ kind: "halt", code: "reverse.mongo-write-failed.11000", ns: f.ns }]);
    assert.deepEqual(await outboxSeqs(f.sql), seqs);
    assert.equal(await accounts(f).countDocuments({ _id: oid(ID_A) } as Document), 0);
    assert.equal(f.log.includes("beat"), false);

    // A restart (Railway's ON_FAILURE policy) sees the mark and does nothing.
    f.pages.length = 0;
    assert.equal(await runReverse(["reverse-run"], f.deps()), EXIT.HALTED);
    assert.deepEqual(f.pages, []);
    assert.deepEqual(await outboxSeqs(f.sql), seqs);
    assert.deepEqual(f.clients, [{ closed: true }, { closed: true }]);
    assert.doesNotMatch(f.output(), VALUE_RE);
  });
});

rs0Test("a HALTED row at start stops reverse-run before any write or page", async (rs) => {
  await withFixture(rs, "rev_svc_halted", async (f) => {
    await setOwners(f.sql, { profile: "pg" }, f.ns);
    await insertAccount(f.sql, ID_A, { displayName: "Synthetic value A" });
    await markReverseHalted(f.sql, { code: "mongo-write-failed", kind: "rejection", ns: f.ns, detail: 121 });
    assert.equal(await runReverse(["reverse-run"], f.deps()), EXIT.HALTED);
    assert.equal(await accounts(f).countDocuments(), 0);
    assert.deepEqual(f.pages, []);
    assert.equal(f.log.includes("beat"), false);
  });
});

rs0Test("an outbox whose oldest row is over 60 s old keeps the dead-man silent until mongod holds every document", async (rs) => {
  await withFixture(rs, "rev_svc_aged", async (f) => {
    await setOwners(f.sql, { core: "pg", profile: "pg", links: "pg" }, f.ns);
    for (const id of [ID_A, ID_B, ID_C]) await insertAccount(f.sql, id, { tier: "gold" });
    await f.sql.query("UPDATE sync.mirror_outbox SET enqueued_at = now() - interval '61 seconds'");
    abortWhenDrained(f);
    assert.equal(await runReverse(["reverse-run"], f.deps({ tuning: { batchSize: 1 } })), EXIT.OK, f.output());
    assert.equal(await accounts(f).countDocuments(), 3);
    assert.ok(f.beats.length > 0);
    assert.ok(f.beats.every((acknowledged) => acknowledged === 3), `pings after ${f.beats.join(", ")} acknowledged writes`);
  });
});

rs0Test("a mongod that cannot be reached is a failed start (exit 4), not a closed client whose writes halt as rejections", async (rs) => {
  await withFixture(rs, "rev_svc_unreachable", async (f) => {
    await setOwners(f.sql, { profile: "pg" }, f.ns);
    await insertAccount(f.sql, ID_A, { displayName: "Synthetic value A" });
    const deps = f.deps({ uri: "mongodb://127.0.0.1:1/?directConnection=true", serverSelectionTimeoutMS: 500 });
    assert.equal(await runReverse(["reverse-run"], deps), EXIT.HALTED);
    assert.match(f.output(), /could not connect or prepare the targets \(MongoServerSelectionError\); nothing was read or written/);
    assert.equal((await loadReverseState(f.sql)).state, "RUNNING", "nothing was marked");
    assert.deepEqual(f.pages, []);
    assert.deepEqual(f.clients, [{ closed: true }]);
    assert.ok(!f.output().includes("127.0.0.1"));
  });
});

// ------------------------------------------------------ reverse-clear-halt

const digestIn = (text: string) => [...text.matchAll(/^sync-bridge: plan_digest: ([0-9a-f]{16})$/gm)].at(-1)?.[1];

rs0Test("reverse-clear-halt on mongod: a holder outside the kept rows is cause-persists; released, production clears with the founder's digest and the rows drain", async (rs) => {
  await withFixture(rs, "rev_clear_dup", async (f) => {
    await accounts(f).createIndex({ email: 1 }, { unique: true, sparse: true });
    await accounts(f).insertOne({ _id: oid(ID_HOLDER), email: "held@example.invalid" } as Document);
    await setOwners(f.sql, { profile: "pg" }, f.ns);
    await insertAccount(f.sql, ID_A, { displayName: "Synthetic value A" });
    await updateAccount(f.sql, ID_A, "email = 'held@example.invalid', email_state = 'value'");
    assert.equal(await runReverse(["reverse-run"], f.deps()), EXIT.HALTED);
    const seqs = await outboxSeqs(f.sql);

    assert.equal(await f.clear({ reason: "mongo-write-failed.11000", environment: "production" }), EXIT.HALTED);
    assert.match(f.output(), /cause-persists \(unique-value-held\) in the read-only Mongo check/);
    assert.equal((await loadReverseState(f.sql)).state, "HALTED");
    assert.deepEqual(await outboxSeqs(f.sql), seqs);

    // The fix: the stray holder lets go of the value in Mongo.
    await accounts(f).updateOne({ _id: oid(ID_HOLDER) } as Document, { $unset: { email: "" } });
    const before = f.stdout().length;
    assert.equal(await f.clear({ reason: "mongo-write-failed.11000", environment: "production" }), EXIT.USAGE);
    const planned = f.stdout().slice(before);
    assert.match(planned, /re-plan planned \(2 kept rows, 1 document\); Mongo checks: reachable, write-privileges \(no authenticated user\), unique-holders$/m);
    const digest = digestIn(planned);
    assert.ok(digest !== undefined);
    assert.equal(await f.clear({ reason: "mongo-write-failed.11000", environment: "production", "confirm-plan-digest": digest }), EXIT.OK, f.output());
    assert.deepEqual(f.pages.at(-1), { kind: "halt-cleared", code: "reverse.mongo-write-failed.11000", ns: f.ns });
    assert.equal(await accounts(f).countDocuments({ _id: oid(ID_A) } as Document), 0, "the clear itself writes nothing to Mongo");

    abortWhenDrained(f);
    assert.equal(await runReverse(["reverse-run"], f.deps()), EXIT.OK, f.output());
    assert.equal((await accounts(f).findOne({ _id: oid(ID_A) } as Document))?.email, "held@example.invalid");
    assert.doesNotMatch(f.output(), VALUE_RE);
    assert.ok(!f.output().includes(PASSWORD));
  });
});

rs0Test("reverse-clear-halt on mongod: a swap whose holders are both kept rows is planned-unchecked, never a false clear or a false persist", async (rs) => {
  await withFixture(rs, "rev_clear_swap", async (f) => {
    await accounts(f).createIndex({ email: 1 }, { unique: true, sparse: true });
    await setOwners(f.sql, { profile: "pg" }, f.ns);
    await insertAccount(f.sql, ID_A, { email: "a@example.invalid", email_state: "value" });
    await insertAccount(f.sql, ID_B, { email: "b@example.invalid", email_state: "value" });
    abortWhenDrained(f);
    assert.equal(await runReverse(["reverse-run"], f.deps()), EXIT.OK, f.output());
    // Swap the two values in one Postgres transaction: neither write can land first.
    await f.sql.transaction(async (tx) => {
      await tx.query("UPDATE app.accounts SET email = 'swap@example.invalid' WHERE id = $1::text", [ID_A]);
      await tx.query("UPDATE app.accounts SET email = 'a@example.invalid' WHERE id = $1::text", [ID_B]);
      await tx.query("UPDATE app.accounts SET email = 'b@example.invalid' WHERE id = $1::text", [ID_A]);
    });
    const halted = new AbortController();
    const deps = { ...f.deps(), signal: halted.signal };
    assert.equal(await runReverse(["reverse-run"], deps), EXIT.HALTED, f.output());
    assert.equal((await loadReverseState(f.sql)).haltDetail, "11000");
    const before = f.stdout().length;
    assert.equal(await f.clear({ reason: "mongo-write-failed.11000", environment: "production" }), EXIT.USAGE);
    assert.match(f.stdout().slice(before), /re-plan planned-unchecked \(\d+ kept rows, 2 documents\); Mongo checks: .*unique-holders unchecked$/m);
  });
});

rs0Test("reverse-clear-halt on mongod: a 17420 image still over 16 MiB is cause-persists; trimmed in Postgres, it clears", async (rs) => {
  await withFixture(rs, "rev_clear_size", async (f) => {
    await setOwners(f.sql, { profile: "pg" }, f.ns);
    await insertAccount(f.sql, ID_A, { displayName: "x".repeat(16 * 1024 * 1024 + 60) });
    assert.equal(await runReverse(["reverse-run"], f.deps()), EXIT.HALTED, f.output());
    const row = await loadReverseState(f.sql);
    const reason = `mongo-write-failed.${row.haltDetail}`;
    assert.match(reason, /^mongo-write-failed\.(17420|10334)$/);
    assert.equal(await f.clear({ reason }), EXIT.HALTED);
    assert.match(f.output(), /cause-persists \(image-too-large\) in the read-only Mongo check: a planned image is over 16 MiB/);
    await updateAccount(f.sql, ID_A, `"displayName" = 'Synthetic value A'`);
    assert.equal(await f.clear({ reason }), EXIT.OK, f.output());
    assert.match(f.stdout(), /re-plan planned \(\d+ kept rows?, 1 document\); Mongo checks: reachable, write-privileges \(no authenticated user\), image-size$/m);
  });
});

/** An update op of the accounts collection setting `set`, as projectOp builds one. */
const updateOp = (ns: string, id: string, set: Document): MongoOp => ({ kind: "update", ns, key: oid(id), update: { $set: set } });

rs0Test("createMongoChecks reads Mongo's own rules: collation, sparse and absent fields, partial indexes, nulls and arrays, and a holder inside the window", async (rs) => {
  await withFixture(rs, "rev_checks", async (f) => {
    const checks = createMongoChecks(rs.client);
    const collection = accounts(f);
    await collection.insertOne({ _id: oid(ID_HOLDER), email: "Held@Example.Invalid", tag: "t1", code: "c1" } as Document);
    // A case-insensitive unique index: "held@example.invalid" collides with the holder's value.
    await collection.createIndex({ email: 1 }, { unique: true, collation: { locale: "en", strength: 2 } });
    const empty = new Set<string>();
    assert.equal(await checks.uniqueHolders([updateOp(f.ns, ID_A, { email: "held@example.invalid" })], empty), "persists");
    assert.equal(await checks.uniqueHolders([updateOp(f.ns, ID_A, { email: "free@example.invalid" })], empty), "clear");
    // The holder is a kept row of its own: the batch may move it first.
    assert.equal(await checks.uniqueHolders([updateOp(f.ns, ID_A, { email: "held@example.invalid" })], new Set([docKeyOf(f.ns, oid(ID_HOLDER))])), "unchecked");
    // The document itself is never its own holder.
    assert.equal(await checks.uniqueHolders([updateOp(f.ns, ID_HOLDER, { email: "Held@Example.Invalid" })], empty), "clear");
    // A null or an array is not decided here.
    assert.equal(await checks.uniqueHolders([updateOp(f.ns, ID_A, { email: null })], empty), "unchecked");
    assert.equal(await checks.uniqueHolders([updateOp(f.ns, ID_A, { email: ["held@example.invalid"] })], empty), "unchecked");

    await collection.dropIndexes();
    await collection.createIndex({ tag: 1 }, { unique: true, sparse: true });
    // An image without the field is not in a sparse index.
    assert.equal(await checks.uniqueHolders([updateOp(f.ns, ID_A, { other: "x" })], empty), "clear");
    assert.equal(await checks.uniqueHolders([updateOp(f.ns, ID_A, { tag: "t1" })], empty), "persists");

    await collection.dropIndexes();
    await collection.createIndex({ code: 1 }, { unique: true, partialFilterExpression: { code: { $type: "string" } } });
    assert.equal(await checks.uniqueHolders([updateOp(f.ns, ID_A, { code: "c1" })], empty), "unchecked", "a partial index is not decided here");

    // A delete has no image; a collection that does not exist has no index.
    assert.equal(await checks.uniqueHolders([{ kind: "delete", ns: f.ns, key: oid(ID_A) }], empty), "clear");
    assert.equal(await checks.uniqueHolders([updateOp(`${f.db.databaseName}.absent`, ID_A, { email: "x" })], empty), "clear");

    // The image of an update is the stored document with the update applied.
    await collection.insertOne({ _id: oid(ID_A), big: "y".repeat(10 * 1024 * 1024) } as Document);
    assert.equal(await checks.imageSizes([updateOp(f.ns, ID_A, { more: "z".repeat(7 * 1024 * 1024) })]), "persists");
    assert.equal(await checks.imageSizes([updateOp(f.ns, ID_A, { more: "z" })]), "clear");

    // No access control on this set: no authenticated user to check.
    assert.equal(await checks.missingWrites(new Map([[f.ns, ["insert", "update"]]])), null);
  });
});
