// The reverse consumer against a real mongod 8.0.28 replica set through the
// production writer (src/reverse/mongo-writer.ts), with PGlite as Postgres
// (#3016 V2). It proves what the in-memory double cannot: the server's sparse
// unique index semantics for $unset against an explicit null, byte fidelity
// of what the server stores, the write concern on the wire, that Mongo-owned
// fields survive a partial write, and which unique moves between documents
// the E11000 retry, and V3's batch growth, write and which they still refuse.
//
// Each test has its own Mongo database (dropped with the suite) and its own
// PGlite. Values are synthetic; nothing here prints one.

import assert from "node:assert/strict";

import { PGlite } from "@electric-sql/pglite";
import {
  BSON,
  Decimal128,
  MongoClient,
  type CommandStartedEvent,
  type Db,
  type Document,
  type ObjectId,
} from "mongodb";

import { createReverseConsumer, ReverseError, type ReverseConsumer } from "../../src/reverse/consumer.ts";
import type { MirrorSpec } from "../../src/reverse/enqueue-trigger.ts";
import { createMongoReverseTarget } from "../../src/reverse/mongo-writer.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import { pgliteSqlClient } from "../support/pglite.ts";
import {
  accountsCodec,
  accountsNamespace,
  ID_A,
  ID_B,
  insertAccount,
  insertOutbox,
  oid,
  outboxKeys,
  prepareAccounts,
  RAW_READ,
  setOwners,
  updateAccount,
} from "../support/reverse-consumer-suite.ts";
import { ACCOUNTS_SPEC } from "../support/reverse-enqueue-suite.ts";
import { rs0Test, type Rs0 } from "./harness.ts";

const TIMEOUT_MS = 30_000;

interface Fixture {
  readonly db: Db;
  readonly ns: string;
  readonly spec: MirrorSpec;
  readonly sql: SqlClient;
  consumer(client?: MongoClient, batchSize?: number, maxBatchSize?: number): ReverseConsumer;
  /** The codec's bytes for `id`, read in a fresh transaction. */
  codecBytes(id: string): Promise<Uint8Array>;
  /** The stored document's raw bytes. */
  stored(id: string): Promise<Uint8Array | null>;
}

/** A fresh Mongo database and PGlite with V1's tables and capture, the spec's ns set to the database. */
async function withFixture(rs: Rs0, prefix: string, fn: (f: Fixture) => Promise<void>): Promise<void> {
  const db = rs.database(prefix);
  await rs.createCollection(db, "accounts", { images: false });
  const ns = `${db.databaseName}.accounts`;
  const spec: MirrorSpec = { ...ACCOUNTS_SPEC, ns };
  const pg = new PGlite();
  const sql = pgliteSqlClient(pg);
  try {
    await prepareAccounts(sql, spec);
    await fn({
      db,
      ns,
      spec,
      sql,
      consumer: (client = rs.client, batchSize, maxBatchSize) =>
        createReverseConsumer({
          sql,
          target: createMongoReverseTarget(client, { timeoutMS: TIMEOUT_MS }),
          namespaces: [accountsNamespace(spec)],
          batchSize,
          maxBatchSize,
        }),
      async codecBytes(id) {
        const bytes = await sql.transaction((tx) => accountsCodec(spec).read(tx, id));
        assert.ok(bytes !== null);
        return bytes;
      },
      async stored(id) {
        const [doc] = (await db
          .collection("accounts")
          .find({ _id: oid(id) } as Document, { raw: true })
          .toArray()) as unknown as Uint8Array[];
        return doc === undefined ? null : new Uint8Array(doc);
      },
    });
  } finally {
    await pg.close();
  }
}

/** Each named top-level field's value bytes, or null when the field is absent. */
function fieldBytes(bytes: Uint8Array, names: readonly string[]): Record<string, string | null> {
  const doc = BSON.deserialize(bytes, RAW_READ);
  return Object.fromEntries(
    names.map((name) => [
      name,
      Object.hasOwn(doc, name) ? Buffer.from(BSON.serialize({ v: doc[name] })).toString("hex") : null,
    ]),
  );
}

/** Seeds A and B through the consumer: profile is PG-owned, both hold a unique email. */
async function seedTwoEmails(f: Fixture): Promise<void> {
  await f.db.collection("accounts").createIndex({ email: 1 }, { unique: true, sparse: true });
  await setOwners(f.sql, { profile: "pg" }, f.ns);
  await insertAccount(f.sql, ID_A, { displayName: "Synthetic A", email: "a@example.invalid", email_state: "value" });
  await insertAccount(f.sql, ID_B, { displayName: "Synthetic B", email: "b@example.invalid", email_state: "value" });
  assert.equal((await f.consumer().consumeBatch()).upserted, 2);
}

/** A third id, for a document only Mongo holds: the outbox never names it. */
const ID_HOLDER = "65d0000000000000000000f6";

/** Runs `fn` with a client on the set that records every command it sends. */
async function withMonitoredClient(
  rs: Rs0,
  fn: (client: MongoClient, started: readonly CommandStartedEvent[]) => Promise<void>,
): Promise<void> {
  const hosts = rs.client.options.hosts.map((host) => host.toString()).join(",");
  const client = new MongoClient(`mongodb://${hosts}/?directConnection=true`, { monitorCommands: true });
  const started: CommandStartedEvent[] = [];
  client.on("commandStarted", (event) => started.push(event));
  try {
    await fn(client, started);
  } finally {
    await client.close();
  }
}

/** The _id, as hex, of each update the client sent to `db`, in order. */
function updatedIds(started: readonly CommandStartedEvent[], db: Db): string[] {
  return started
    .filter((event) => event.commandName === "update" && event.databaseName === db.databaseName)
    .map((event) => ((event.command.updates as Document[])[0]!.q as { _id: ObjectId })._id.toHexString());
}

/** The batch is refused for a duplicate key with the code alone: an E11000 message quotes the value. */
async function rejectsDuplicate(promise: Promise<unknown>, ns: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ReverseError);
    assert.equal(error.code, "mongo-write-failed");
    assert.equal(error.ns, ns);
    assert.equal(error.detail, 11000);
    assert.equal(error.message, `mongo-write-failed ${ns} 11000`);
    assert.doesNotMatch(error.message, /example\.invalid|dup key|email/);
    assert.equal(error.cause, undefined);
    return true;
  });
}

const emailOf = async (f: Fixture, id: string): Promise<unknown> => BSON.deserialize((await f.stored(id))!).email;

/**
 * B renames itself, A clears its email, then B takes A's old email, each in
 * its own transaction. B's first row precedes A's, and B's image in the
 * batch's snapshot already holds A's old email.
 */
async function moveEmailFromAToB(f: Fixture): Promise<void> {
  await updateAccount(f.sql, ID_B, `"displayName" = 'Synthetic B2'`);
  await updateAccount(f.sql, ID_A, "email = NULL, email_state = 'missing'");
  await updateAccount(f.sql, ID_B, "email = 'a@example.invalid'");
  assert.deepEqual(await outboxKeys(f.sql), [`${ID_B}/profile`, `${ID_A}/profile`, `${ID_B}/profile`]);
}

rs0Test("two users clearing email under a sparse unique index are both $unset, with no E11000", async (rs) => {
  await withFixture(rs, "rev_unset", async (f) => {
    await seedTwoEmails(f);

    await updateAccount(f.sql, ID_A, "email = NULL, email_state = 'missing'");
    await updateAccount(f.sql, ID_B, "email = NULL, email_state = 'missing'");
    assert.equal((await f.consumer().consumeBatch()).updated, 2);

    for (const id of [ID_A, ID_B]) {
      const doc = BSON.deserialize((await f.stored(id))!);
      assert.equal(Object.hasOwn(doc, "email"), false, id);
    }
    assert.deepEqual(await outboxKeys(f.sql), []);
  });
});

rs0Test("two explicit null emails under the same index: E11000, value-free, and the rows stay", async (rs) => {
  await withFixture(rs, "rev_null", async (f) => {
    await seedTwoEmails(f);

    await updateAccount(f.sql, ID_A, "email = NULL, email_state = 'null'");
    await updateAccount(f.sql, ID_B, "email = NULL, email_state = 'null'");
    await rejectsDuplicate(f.consumer().consumeBatch(), f.ns);

    // B's write was refused, and again on its retry; the batch rolled back, so B's row (and A's) remain.
    assert.deepEqual(await outboxKeys(f.sql), [`${ID_A}/profile`, `${ID_B}/profile`]);
    assert.equal(await emailOf(f, ID_B), "b@example.invalid");
  });
});

rs0Test("an email A releases and B takes in later transactions lands: B's E11000 is retried after A's write", async (rs) => {
  await withMonitoredClient(rs, async (client, started) => {
    await withFixture(rs, "rev_move", async (f) => {
      await seedTwoEmails(f);
      await moveEmailFromAToB(f);

      assert.deepEqual(await f.consumer(client).consumeBatch(), {
        rows: 3,
        documents: 2,
        updated: 2,
        replaced: 0,
        upserted: 0,
        deleted: 0,
        deletedAbsent: 0,
      });
      assert.deepEqual(updatedIds(started, f.db), [ID_B, ID_A, ID_B]);
      assert.equal(Object.hasOwn(BSON.deserialize((await f.stored(ID_A))!), "email"), false);
      const b = BSON.deserialize((await f.stored(ID_B))!);
      assert.equal(b.email, "a@example.invalid");
      assert.equal(b.displayName, "Synthetic B2");
      assert.deepEqual(await outboxKeys(f.sql), []);
    });
  });
});

rs0Test("a duplicate nothing in the batch releases is retried once after the others, then refused value-free", async (rs) => {
  await withMonitoredClient(rs, async (client, started) => {
    await withFixture(rs, "rev_dup", async (f) => {
      await seedTwoEmails(f);
      // A document the outbox never names holds the value: a genuine duplicate.
      await f.db.collection("accounts").insertOne({ _id: oid(ID_HOLDER), email: "held@example.invalid" } as Document);
      await updateAccount(f.sql, ID_B, "email = 'held@example.invalid'");
      await updateAccount(f.sql, ID_A, `"displayName" = 'Synthetic A2'`);
      const before = await outboxKeys(f.sql);
      assert.deepEqual(before, [`${ID_B}/profile`, `${ID_A}/profile`]);

      for (let attempt = 0; attempt < 2; attempt += 1) {
        await rejectsDuplicate(f.consumer(client).consumeBatch(), f.ns);
        assert.deepEqual(await outboxKeys(f.sql), before);
      }
      // Each batch tried B, wrote A, retried B once and stopped.
      assert.deepEqual(updatedIds(started, f.db), [ID_B, ID_A, ID_B, ID_B, ID_A, ID_B]);
      assert.equal(await emailOf(f, ID_B), "b@example.invalid");
      assert.equal(await emailOf(f, ID_HOLDER), "held@example.invalid");
      // A's write was acknowledged before the refusal; the kept rows rewrite it.
      assert.equal(BSON.deserialize((await f.stored(ID_A))!).displayName, "Synthetic A2");
    });
  });
});

rs0Test("two emails swapped in one transaction are still refused value-free, and the rows stay", async (rs) => {
  await withFixture(rs, "rev_swap", async (f) => {
    await seedTwoEmails(f);
    await f.sql.transaction(async (tx) => {
      await updateAccount(tx, ID_A, "email = 'b@example.invalid'");
      await updateAccount(tx, ID_B, "email = 'a@example.invalid'");
    });

    await rejectsDuplicate(f.consumer().consumeBatch(), f.ns);

    // Each write needs the other to land first, so neither does.
    assert.deepEqual(await outboxKeys(f.sql), [`${ID_A}/profile`, `${ID_B}/profile`]);
    assert.equal(await emailOf(f, ID_A), "a@example.invalid");
    assert.equal(await emailOf(f, ID_B), "b@example.invalid");
  });
});

rs0Test("at batchSize 1 the move lands through growth: limit 1 refuses B, the batch grows to 2 and writes A, then B (V3)", async (rs) => {
  await withMonitoredClient(rs, async (client, started) => {
    await withFixture(rs, "rev_grow", async (f) => {
      await seedTwoEmails(f);
      await moveEmailFromAToB(f);

      assert.equal((await f.consumer(client, 1).consumeBatch()).rows, 2);

      assert.deepEqual(updatedIds(started, f.db), [ID_B, ID_B, ID_A, ID_B]);
      assert.equal(Object.hasOwn(BSON.deserialize((await f.stored(ID_A))!), "email"), false);
      assert.equal(await emailOf(f, ID_B), "a@example.invalid");
      // B's third row was past the grown batch; the next batch reads it.
      assert.deepEqual(await outboxKeys(f.sql), [`${ID_B}/profile`]);
    });
  });
});

rs0Test("at maxBatchSize 1 the move stays refused while A has no row in the batch; a batch holding both writes it", async (rs) => {
  await withFixture(rs, "rev_window", async (f) => {
    await seedTwoEmails(f);
    await moveEmailFromAToB(f);

    // No growth: every refused batch keeps its rows, so the next one reads the same row.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await rejectsDuplicate(f.consumer(rs.client, 1, 1).consumeBatch(), f.ns);
      assert.equal((await outboxKeys(f.sql)).length, 3);
    }
    assert.equal(await emailOf(f, ID_A), "a@example.invalid");

    assert.equal((await f.consumer(rs.client, 2).consumeBatch()).rows, 2);
    assert.equal(await emailOf(f, ID_B), "a@example.invalid");
    assert.deepEqual(await outboxKeys(f.sql), [`${ID_B}/profile`]);
  });
});

rs0Test("replaceOne stores the codec's exact bytes; updateOne stores each owned field's exact bytes", async (rs) => {
  await withFixture(rs, "rev_bytes", async (f) => {
    const cells = {
      tier: "gold",
      balance: "1.10",
      score: "-0",
      displayName: "Synthetic A",
      prefs: '{"n": 1, "d": 1.5, "big": 9007199254740993, "nested": {"k": [1, "x", null]}}',
      tags: "{x,NULL}",
      links_state: "empty",
      _null_present: "{email}",
    };

    await setOwners(f.sql, { core: "pg", profile: "pg", links: "pg" }, f.ns);
    await insertAccount(f.sql, ID_A, cells);
    assert.equal((await f.consumer().consumeBatch()).replaced, 1);
    const replaced = await f.stored(ID_A);
    assert.ok(replaced !== null);
    assert.ok(Buffer.from(replaced).equals(Buffer.from(await f.codecBytes(ID_A))), "replaceOne bytes equal the codec's");

    await setOwners(f.sql, { core: "mongo", profile: "pg", links: "mongo" }, f.ns);
    await insertAccount(f.sql, ID_B, { tier: "silver" });
    await updateAccount(f.sql, ID_B, `"displayName" = 'Synthetic B', prefs = '{"d": -0.0, "n": 2147483648}', tags = '{}', _null_present = '{email}'`);
    assert.equal((await f.consumer().consumeBatch()).upserted, 1);
    const profile = ["displayName", "email", "prefs", "tags"];
    assert.deepEqual(fieldBytes((await f.stored(ID_B))!, profile), fieldBytes(await f.codecBytes(ID_B), profile));
  });
});

rs0Test("deleteOne removes the document, and a replayed delete is fine", async (rs) => {
  await withFixture(rs, "rev_delete", async (f) => {
    await setOwners(f.sql, { profile: "pg" }, f.ns);
    await insertAccount(f.sql, ID_A, { displayName: "Synthetic A" });
    await f.consumer().consumeBatch();
    assert.ok((await f.stored(ID_A)) !== null);

    await f.sql.query("DELETE FROM app.accounts WHERE id = $1::text", [ID_A]);
    const first = await f.consumer().consumeBatch();
    assert.equal(first.deleted, 1);
    assert.equal(await f.stored(ID_A), null);

    await insertOutbox(f.sql, ID_A, "profile", f.ns);
    const replay = await f.consumer().consumeBatch();
    assert.equal(replay.deletedAbsent, 1);
    assert.deepEqual(await outboxKeys(f.sql), []);
  });
});

rs0Test("every reverse write goes out with writeConcern { w: 'majority', j: true }", async (rs) => {
  await withMonitoredClient(rs, async (client, started) => {
    await withFixture(rs, "rev_concern", async (f) => {
      await setOwners(f.sql, { profile: "pg" }, f.ns);
      await insertAccount(f.sql, ID_A, { displayName: "Synthetic A" });
      await f.consumer(client).consumeBatch();
      await setOwners(f.sql, { core: "pg", links: "pg" }, f.ns);
      await updateAccount(f.sql, ID_A, "tier = 'gold'");
      await f.consumer(client).consumeBatch();
      await f.sql.query("DELETE FROM app.accounts WHERE id = $1::text", [ID_A]);
      await f.consumer(client).consumeBatch();

      const writes = started.filter((event) => event.commandName === "update" || event.commandName === "delete");
      assert.deepEqual(
        writes.map((event) => event.commandName),
        ["update", "update", "delete"],
      );
      for (const event of writes) {
        assert.equal(event.databaseName, f.db.databaseName);
        assert.deepEqual(event.command.writeConcern, { w: "majority", j: true });
      }
      // The second update is the replace: its u is a document, not an operator.
      const [upsert, replace] = writes.slice(0, 2).map((event) => (event.command.updates as Document[])[0]);
      assert.equal(upsert!.upsert, true);
      assert.ok(Object.keys(upsert!.u as Document).every((name) => name.startsWith("$")));
      assert.equal(replace!.upsert, true);
      assert.ok(Object.keys(replace!.u as Document).every((name) => !name.startsWith("$")));
    });
  });
});

rs0Test("a partial write leaves Mongo-owned fields and unknown fields exactly as they were", async (rs) => {
  await withFixture(rs, "rev_partial", async (f) => {
    const before = {
      _id: oid(ID_A),
      tier: "mongo-tier",
      balance: Decimal128.fromString("7.70"),
      displayName: "Before",
      email: "before@example.invalid",
      mongoOnly: { nested: [1, 2] },
    };
    await f.db.collection("accounts").insertOne(before as Document);
    await insertAccount(f.sql, ID_A, { tier: "pg-tier", displayName: "Synthetic A" });
    await setOwners(f.sql, { core: "mongo", profile: "pg", links: "mongo" }, f.ns);
    await updateAccount(f.sql, ID_A, `"displayName" = 'Synthetic A2'`);

    assert.equal((await f.consumer().consumeBatch()).updated, 1);

    const stored = (await f.stored(ID_A))!;
    const kept = ["_id", "tier", "balance", "mongoOnly"];
    assert.deepEqual(fieldBytes(stored, kept), fieldBytes(new Uint8Array(BSON.serialize(before)), kept));
    const doc = BSON.deserialize(stored);
    assert.equal(doc.displayName, "Synthetic A2");
    assert.equal(Object.hasOwn(doc, "email"), false, "a PG-owned field the row lacks is $unset");
  });
});
