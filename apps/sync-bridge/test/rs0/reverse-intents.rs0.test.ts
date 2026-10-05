// The reverse consumer's write intents (#3016 V4) against a real mongod
// 8.0.28 replica set, through the production writer and the production
// change stream (fullDocument: whenAvailable) and decoder. Each change event
// of a consumer write is matched (matchEcho) as the forward side will match
// it, so every intent a batch records must be echoed, across E11000 rounds
// and batch growth; a write that mongod refuses writes no oplog entry, so its
// intent stays unechoed and is reported lost after 60 s. Postgres is PGlite,
// and the ledger a second PGlite: PGlite has one session per database, which
// the batch holds.
//
// Profile is the only PG-owned group, and every consumer write here changes
// it, so each event is matched for profile alone, except in the last test,
// where every group becomes PG-owned and each replace event is matched for
// every group, as the forward side matches one. Each test has its own
// Mongo database (dropped with the suite) and its own PGlites. The key and
// every value are synthetic; nothing here prints one.

import assert from "node:assert/strict";

import { PGlite } from "@electric-sql/pglite";
import { BSON, type Db, type ObjectId } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { decodeEvent, type DecodedEvent } from "../../src/capture/decode.ts";
import { openChangeStream } from "../../src/capture/stream.ts";
import { createReverseConsumer, ReverseError, type ReverseConsumer } from "../../src/reverse/consumer.ts";
import { findLost } from "../../src/reverse/echo/ledger.ts";
import type { EchoSource } from "../../src/reverse/echo/paths-hash.ts";
import type { MirrorSpec } from "../../src/reverse/enqueue-trigger.ts";
import { createMongoReverseTarget } from "../../src/reverse/mongo-writer.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import { pgliteSqlClient } from "../support/pglite.ts";
import {
  ACCOUNTS_PATHS,
  accountsNamespace,
  ageLedger,
  betweenAttempts,
  ID_A,
  ID_B,
  ID_C,
  ID_D,
  insertAccount,
  intentHasher,
  ledgerRows,
  lostRefs,
  matchEvent,
  outboxKeys,
  pgliteLedger,
  prepareAccounts,
  setOwners,
  updateAccount,
  type IntentLedger,
} from "../support/reverse-consumer-suite.ts";
import { ACCOUNTS_SPEC } from "../support/reverse-enqueue-suite.ts";
import { keyIs, marker, rs0Test, type Rs0 } from "./harness.ts";

const TIMEOUT_MS = 30_000;

interface Fixture {
  readonly db: Db;
  readonly ns: string;
  readonly sql: SqlClient;
  readonly ledger: IntentLedger;
  /** A consumer over the fixture's PGlite, or over `sql` when given (a wrapper of it). */
  consumer(batchSize?: number, sql?: SqlClient): ReverseConsumer;
}

/** A fresh Mongo database with images on, a PGlite with V1's tables and capture, and a ledger PGlite. */
async function withFixture(rs: Rs0, prefix: string, fn: (f: Fixture) => Promise<void>): Promise<void> {
  const db = rs.database(prefix);
  await rs.createCollection(db, "accounts");
  const ns = `${db.databaseName}.accounts`;
  const spec: MirrorSpec = { ...ACCOUNTS_SPEC, ns };
  const pg = new PGlite();
  const sql = pgliteSqlClient(pg);
  const ledger = await pgliteLedger();
  try {
    await prepareAccounts(sql, spec);
    await fn({
      db,
      ns,
      sql,
      ledger,
      consumer: (batchSize, batchSql = sql) =>
        createReverseConsumer({
          sql: batchSql,
          target: createMongoReverseTarget(rs.client, { timeoutMS: TIMEOUT_MS }),
          namespaces: [accountsNamespace(spec)],
          batchSize,
          intents: { sql: ledger.sql, hasher: intentHasher },
        }),
    });
  } finally {
    await ledger.end();
    await pg.close();
  }
}

/** The writes the forward side matches; the stream also carries DDL events such as createIndexes. */
const WRITES: ReadonlySet<string | null> = new Set(["insert", "update", "replace", "delete"]);

/** Every write event on `ns` from `start` until the marker `endId`, in stream order. */
async function eventsOf(db: Db, start: OplogTs, ns: string, endId: string): Promise<DecodedEvent[]> {
  const events: DecodedEvent[] = [];
  const markers = `${db.databaseName}._markers`;
  const deadline = Date.now() + 60_000;
  for await (const batch of openChangeStream(db, { kind: "archive", startAt: start }, { batchSize: 100, maxAwaitTimeMS: 200 })) {
    for (const raw of batch.events) {
      const event = decodeEvent(raw);
      if (event.ns === ns && WRITES.has(event.operationType)) events.push(event);
      // Returning ends the stream, which kills its cursor.
      if (event.ns === markers && event.documentKey !== null && keyIs(event.documentKey, endId)) return events;
    }
    assert.ok(Date.now() < deadline, "the end marker did not arrive in time");
  }
  assert.fail("the stream ended before the end marker");
}

/** The hex _id of the event's document: the outbox doc_id. */
function docIdOf(event: DecodedEvent): string {
  assert.ok(event.documentKey !== null);
  return (BSON.deserialize(event.documentKey)._id as ObjectId).toHexString();
}

/** A, B, C or D, for the document `docId` names. */
const label = (docId: string) => ({ [ID_A]: "A", [ID_B]: "B", [ID_C]: "C", [ID_D]: "D" })[docId] ?? "?";

/** Matches each event for `groupsOf` it (profile), as the forward side will; resolves with the strays and the events' types. */
async function matchAll(
  f: Fixture,
  events: readonly DecodedEvent[],
  groupsOf: (event: DecodedEvent) => readonly string[] = () => ["profile"],
): Promise<{ strays: string[]; types: string[] }> {
  const strays: string[] = [];
  for (const event of events) {
    let source: EchoSource;
    if (event.operationType === "delete") source = { kind: "delete" };
    else {
      assert.ok(event.fullDocument !== null, `a ${event.operationType} event carries its post-image`);
      source = { kind: "post-image", bytes: event.fullDocument };
    }
    strays.push(...(await matchEvent(f.ledger.peer, docIdOf(event), groupsOf(event), source, f.ns)));
  }
  return { strays, types: events.map((event) => `${event.operationType} ${label(docIdOf(event))}`) };
}

/** Seeds A and B through the consumer: profile is PG-owned, both hold a unique email. */
async function seedTwoEmails(f: Fixture): Promise<void> {
  await f.db.collection("accounts").createIndex({ email: 1 }, { unique: true, sparse: true });
  await setOwners(f.sql, { profile: "pg" }, f.ns);
  await insertAccount(f.sql, ID_A, { displayName: "Synthetic A", email: "a@example.invalid", email_state: "value" });
  await insertAccount(f.sql, ID_B, { displayName: "Synthetic B", email: "b@example.invalid", email_state: "value" });
  assert.equal((await f.consumer().consumeBatch()).upserted, 2);
}

/**
 * B renames itself, A clears its email, then B takes A's old email, each in
 * its own transaction: B's first row precedes A's, and B's image already
 * holds A's old email, so B's first write gets E11000.
 */
async function moveEmailFromAToB(f: Fixture): Promise<void> {
  await updateAccount(f.sql, ID_B, `"displayName" = 'Synthetic B2'`);
  await updateAccount(f.sql, ID_A, "email = NULL, email_state = 'missing'");
  await updateAccount(f.sql, ID_B, "email = 'a@example.invalid'");
  assert.deepEqual(await outboxKeys(f.sql), [`${ID_B}/profile`, `${ID_A}/profile`, `${ID_B}/profile`]);
}

const keys = async (f: Fixture) => (await ledgerRows(f.ledger.peer)).map((row) => `${row.key.startsWith(ID_A) ? "A" : "B"} ${row.echoed}`);

rs0Test("rs0: an E11000 round re-sends B under its intent, and every intent is matched by its write's change event", async (rs) => {
  await withFixture(rs, "int_move", async (f) => {
    const start = (await marker(f.db)).at;
    await seedTwoEmails(f);
    await moveEmailFromAToB(f);

    const counts = await f.consumer().consumeBatch();
    assert.equal(counts.documents, 2);
    assert.equal(counts.rows, 3);

    const end = await marker(f.db);
    const { strays, types } = await matchAll(f, await eventsOf(f.db, start, f.ns, end.id));
    // B's refused write left no event; its retry's event matches the one row B's move recorded.
    assert.deepEqual(types, ["insert A", "insert B", "update A", "update B"]);
    assert.deepEqual(strays, []);
    assert.deepEqual(await keys(f), ["A true", "B true", "B true", "A true"]);
  });
});

rs0Test("rs0: at batchSize 1 the grown batch re-sends B under its intent; four intents, four events, all matched", async (rs) => {
  await withFixture(rs, "int_grow", async (f) => {
    const start = (await marker(f.db)).at;
    await seedTwoEmails(f);
    await moveEmailFromAToB(f);

    // Limit 1 refuses B; limit 2 refuses B again, writes A, then B.
    assert.equal((await f.consumer(1).consumeBatch()).rows, 2);

    const end = await marker(f.db);
    const { strays, types } = await matchAll(f, await eventsOf(f.db, start, f.ns, end.id));
    assert.deepEqual(types, ["insert A", "insert B", "update A", "update B"]);
    assert.deepEqual(strays, []);
    assert.deepEqual(await keys(f), ["A true", "B true", "B true", "A true"]);
    // B's third row lies past the grown batch, for the next one.
    assert.deepEqual(await outboxKeys(f.sql), [`${ID_B}/profile`]);
  });
});

rs0Test("rs0: refused writes send no change event; a swap's two intents stay unechoed and are reported lost after 60 s", async (rs) => {
  await withFixture(rs, "int_swap", async (f) => {
    const start = (await marker(f.db)).at;
    await seedTwoEmails(f);
    await f.sql.transaction(async (tx) => {
      await updateAccount(tx, ID_A, "email = 'b@example.invalid'");
      await updateAccount(tx, ID_B, "email = 'a@example.invalid'");
    });

    await assert.rejects(f.consumer().consumeBatch(), (error: unknown) => {
      assert.ok(error instanceof ReverseError);
      assert.equal(error.code, "mongo-write-failed");
      assert.equal(error.detail, 11000);
      return true;
    });

    const end = await marker(f.db);
    const { strays, types } = await matchAll(f, await eventsOf(f.db, start, f.ns, end.id));
    assert.deepEqual(types, ["insert A", "insert B"]);
    assert.deepEqual(strays, []);
    // One intent per refused write, not per attempt; neither can be echoed.
    assert.deepEqual(await keys(f), ["A true", "B true", "A false", "B false"]);
    await ageLedger(f.ledger.peer, 61);
    assert.deepEqual(
      (await findLost(f.ledger.peer, lostRefs)).map((row) => [row.ns, row.docRef, row.group]),
      [
        [f.ns, lostRefs.ref(f.ns, ID_A), "profile"],
        [f.ns, lostRefs.ref(f.ns, ID_B), "profile"],
      ],
    );
  });
});

rs0Test("rs0: a grown batch re-sends replaces: an identical one records nothing, a changed landed one every group, a changed refused one its changed group", async (rs) => {
  await withFixture(rs, "int_regrow", async (f) => {
    const start = (await marker(f.db)).at;
    await seedTwoEmails(f);
    await insertAccount(f.sql, ID_C, { displayName: "Synthetic C" });
    await insertAccount(f.sql, ID_D, { displayName: "Synthetic D" });
    assert.equal((await f.consumer().consumeBatch()).upserted, 2);
    // Every group PG-owned from here, so each write is a whole-document replace.
    await setOwners(f.sql, { core: "pg", links: "pg" }, f.ns);
    // D and C first, then B's move onto A's email: D and C land at limit 3
    // and B is refused, so the batch grows to 6 and reaches A.
    await updateAccount(f.sql, ID_D, `"displayName" = 'Synthetic D2'`);
    await updateAccount(f.sql, ID_C, `"displayName" = 'Synthetic C2'`);
    await updateAccount(f.sql, ID_B, `"displayName" = 'Synthetic B2'`);
    await updateAccount(f.sql, ID_A, "email = NULL, email_state = 'missing'");
    await updateAccount(f.sql, ID_B, "email = 'a@example.invalid'");
    // Between the attempts D stays as it was, C gains only an undeclared
    // key, which no group hashes, and B changes its core group.
    const batchSql = betweenAttempts(f.sql, async () => {
      await updateAccount(f.sql, ID_C, `_extra = '{"note": "synthetic"}'::jsonb`);
      await updateAccount(f.sql, ID_B, "tier = 'silver'");
    });

    const counts = await f.consumer(3, batchSql).consumeBatch();
    assert.equal(counts.documents, 4);
    assert.equal(counts.rows, 6);

    const end = await marker(f.db);
    const events = await eventsOf(f.db, start, f.ns, end.id);
    const all = Object.keys(ACCOUNTS_PATHS);
    const { strays, types } = await matchAll(f, events, (event) => (event.operationType === "replace" ? all : ["profile"]));
    // mongod logs no entry for D's identical replace or B's refused ones,
    // and one for C's second replace, which changed the document.
    assert.deepEqual(types, ["insert A", "insert B", "insert C", "insert D", "replace D", "replace C", "replace C", "replace A", "replace B"]);
    assert.deepEqual(strays, []);
    const rows = (await ledgerRows(f.ledger.peer)).map((row) => {
      const [docId, group] = row.key.split("/");
      return `${label(docId!)}/${group} ${row.echoed}`;
    });
    const every = (doc: string) => all.map((group) => `${doc}/${group} true`);
    assert.deepEqual(rows, [
      "A/profile true",
      "B/profile true",
      "C/profile true",
      "D/profile true",
      ...every("D"),
      ...every("C"),
      ...every("B"),
      // The grown attempt: nothing for D, C's three rows again, B's changed core only, then A.
      ...every("C"),
      "B/core true",
      ...every("A"),
    ]);
    // B's row from the commit between the attempts lies past the grown batch.
    assert.deepEqual(await outboxKeys(f.sql), [`${ID_B}/core`]);
  });
});
