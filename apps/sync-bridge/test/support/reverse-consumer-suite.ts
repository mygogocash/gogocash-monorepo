// The reverse consumer (#3016 V2; plan section 8.1, ADR-0002), written once
// and run on two engines against memoryTarget(), an in-memory Mongo double:
// PGlite in `npm test` (test/reverse-consumer.test.ts) and a real postgres:17
// in the pg tier (test/pg/reverse-consumer.pg.test.ts). The pg tier also
// passes a second-connection factory, which the concurrency and session
// timeout cases need; without one they skip and say why. The rs0 tier
// (test/rs0/reverse-writer.rs0.test.ts) reuses the set-up and the codec with
// a real replica set.
//
// The tables are V1's synthetic app.accounts and app.accounts__links, with
// V1's capture triggers. accountsCodec() rebuilds a document from them the
// way the D2 toMongo does for a contracted table: a NULL column whose field
// is not listed in _null_present is absent, and an explicit null stays null.
// Every value is synthetic.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { BSON, Decimal128, Double, ObjectId, type Document } from "mongodb";

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import { objectIdKey, type ReverseCodec } from "../../src/reverse/codec.ts";
import {
  createReverseConsumer,
  ReverseError,
  type ReverseConsumer,
  type ReverseConsumerOptions,
  type ReverseNamespace,
} from "../../src/reverse/consumer.ts";
import { installEnqueueTriggers, type MirrorSpec } from "../../src/reverse/enqueue-trigger.ts";
import type { ReverseTarget, WriteResult } from "../../src/reverse/mongo-writer.ts";
import type { MongoOp } from "../../src/reverse/project.ts";
import { applyReverseSchema } from "../../src/reverse/schema.ts";
import { SqlError, type SqlClient, type SqlQueryable } from "../../src/sql/client.ts";
import { ACCOUNTS_DDL, ACCOUNTS_NS, ACCOUNTS_SPEC } from "./reverse-enqueue-suite.ts";

export interface ConsumerHarness {
  readonly sql: SqlClient;
  /**
   * The consumer role a test may create. Roles are cluster-wide, so the pg
   * tier makes the name unique and drops it in `close`.
   */
  readonly roles: { readonly reverse: string };
  /** The pg tier's per-test database, for a second connection; absent on PGlite. */
  readonly database?: string;
  close(): Promise<void>;
}
export type MakeConsumerSql = () => Promise<ConsumerHarness>;
/** A second, independent connection to the harness's database. */
export type SecondClient = (h: ConsumerHarness) => SqlClient & { end(): Promise<void> };

export const ID_A = "65d0000000000000000000a1";
export const ID_B = "65d0000000000000000000b2";
export const ID_C = "65d0000000000000000000c3";
const ID_D = "65d0000000000000000000d4";
const ID_E = "65d0000000000000000000e5";

/** The top-level Mongo paths each ACCOUNTS_SPEC group's columns hold. */
export const ACCOUNTS_PATHS: Readonly<Record<string, readonly string[]>> = {
  core: ["tier", "balance", "score"],
  profile: ["displayName", "email", "prefs", "tags"],
  links: ["links"],
};

/** The raw read the consumer's roundtrip check uses: every value as its BSON wrapper. */
export const RAW_READ = {
  promoteValues: false,
  promoteBuffers: false,
  promoteLongs: false,
  bsonRegExp: true,
} as const;

export const oid = (hex: string) => ObjectId.createFromHexString(hex);

// ------------------------------------------------------------------ codec

interface AccountRow extends Record<string, unknown> {
  readonly id: string;
  readonly tier: string | null;
  readonly balance: string | null;
  readonly score: number | null;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly email_state: string | null;
  readonly prefs: string | null;
  readonly tags: readonly (string | null)[] | null;
  readonly links_state: string | null;
  readonly _null_present: readonly string[];
  readonly extra: string | null;
}

/**
 * A synthetic codec over app.accounts and its links: one document per row,
 * read in the caller's transaction, so in the consumer's snapshot.
 *
 * - A NULL column is absent unless _null_present lists its field (then null).
 * - email follows email_state: NULL with 'missing' (and no _null_present
 *   entry) is absent; NULL with 'null' is an explicit null.
 * - links is the child rows' urls in ordinal order, null for 'null', absent
 *   for 'missing' or for no state and no rows.
 * - _extra's keys follow, as the D1 extras do.
 *
 * The SQL quotes the spec's identifiers; no identifier comes from data.
 */
export function accountsCodec(spec: MirrorSpec = ACCOUNTS_SPEC): ReverseCodec {
  const parent = `${quoteIdent(spec.schema)}.${quoteIdent(spec.table)}`;
  const child = `${quoteIdent(spec.schema)}.${quoteIdent(spec.children![0]!.table)}`;
  return {
    key: objectIdKey,
    async read(tx, docId) {
      const { rows } = await tx.query<AccountRow>(
        `SELECT id, tier, balance::text AS balance, score, "displayName", email, email_state,
                prefs::text AS prefs, tags, links_state, _null_present, _extra::text AS extra
         FROM ${parent} WHERE id = $1::text`,
        [docId],
      );
      const row = rows[0];
      if (row === undefined) return null;
      const links = await tx.query<{ url: string | null }>(
        `SELECT url FROM ${child} WHERE parent_id = $1::text ORDER BY ordinal`,
        [docId],
      );
      const listed = new Set(row._null_present);
      const doc = new Map<string, unknown>([["_id", oid(row.id)]]);
      const put = (name: string, value: unknown) => {
        if (value !== null) doc.set(name, value);
        else if (listed.has(name)) doc.set(name, null);
      };
      put("tier", row.tier);
      put("balance", row.balance === null ? null : Decimal128.fromString(row.balance));
      put("score", row.score === null ? null : new Double(row.score));
      put("displayName", row.displayName);
      if (row.email !== null) doc.set("email", row.email);
      else if (row.email_state === "null" || listed.has("email")) doc.set("email", null);
      put("prefs", row.prefs === null ? null : JSON.parse(row.prefs));
      put("tags", row.tags);
      const urls = links.rows.map((link) => link.url);
      if (row.links_state === "null") doc.set("links", null);
      else if (row.links_state === "empty" || row.links_state === "value") doc.set("links", urls);
      else if (row.links_state === null && urls.length > 0) doc.set("links", urls);
      if (row.extra !== null) {
        for (const [name, value] of Object.entries(JSON.parse(row.extra) as Document)) doc.set(name, value);
      }
      return new Uint8Array(BSON.serialize(doc));
    },
  };
}

/** The synthetic namespace: V1's spec (or a copy with another ns), its paths and codec. */
export function accountsNamespace(spec: MirrorSpec = ACCOUNTS_SPEC): ReverseNamespace {
  return { mirror: spec, paths: ACCOUNTS_PATHS, codec: accountsCodec(spec) };
}

// ------------------------------------------------------------ Mongo double

export interface MemoryTarget extends ReverseTarget {
  /** Every op `write` was given, in order, failed ones included. */
  readonly log: MongoOp[];
  /** Throws `error` from every write `when` matches; null clears it. */
  failWhen(when: ((op: MongoOp) => boolean) | null, error?: unknown): void;
  seed(ns: string, doc: Document): void;
  /** The stored document, every value as its BSON wrapper; null when absent. */
  get(ns: string, key: unknown): Document | null;
  bytes(ns: string, key: unknown): Uint8Array | null;
  /** Every stored document as `ns|_id|bytes` hex, sorted, for whole-state comparisons. */
  snapshot(): string[];
  count(ns: string): number;
}

const keyHex = (key: unknown) => Buffer.from(BSON.serialize({ _id: key })).toString("hex");

/** The hex id of `op`'s document, for asserting write order. */
export const opDoc = (op: MongoOp) => (op.key as ObjectId).toHexString();

/** What the driver throws for a unique index violation: code 11000, its message quoting the value. */
const duplicateKey = () =>
  Object.assign(new Error('E11000 duplicate key error dup key: { email: "synthetic@example.invalid" }'), {
    code: 11000,
  });

/**
 * A failWhen predicate for unique values moving between documents: the write
 * of each key of `needs` fails until the document it names has been written,
 * as a unique index refuses a value until its holder lets go of it.
 */
export function uniqueChain(needs: ReadonlyMap<string, string>): (op: MongoOp) => boolean {
  const written = new Set<string>();
  return (op) => {
    const holder = needs.get(opDoc(op));
    if (holder !== undefined && !written.has(holder)) return true;
    written.add(opDoc(op));
    return false;
  };
}

/**
 * An in-memory Mongo with the semantics the consumer relies on, over
 * BSON-serialized documents: $set replaces an existing field in place and
 * appends new ones in lexicographic order (MongoDB 5.0+), $unset removes,
 * upsert starts from { _id }, replace keeps _id first, delete reports 0 for
 * an absent document.
 */
export function memoryTarget(): MemoryTarget {
  const stores = new Map<string, Map<string, Uint8Array>>();
  const log: MongoOp[] = [];
  let failure: { readonly when: (op: MongoOp) => boolean; readonly error: unknown } | null = null;
  const store = (ns: string) => {
    let docs = stores.get(ns);
    if (docs === undefined) {
      docs = new Map();
      stores.set(ns, docs);
    }
    return docs;
  };
  const save = (docs: Map<string, Uint8Array>, id: string, doc: Map<string, unknown>) => {
    docs.set(id, new Uint8Array(BSON.serialize(doc)));
  };

  return {
    log,
    failWhen(when, error) {
      failure = when === null ? null : { when, error };
    },
    seed(ns, doc) {
      store(ns).set(keyHex(doc._id), new Uint8Array(BSON.serialize(doc)));
    },
    get(ns, key) {
      const bytes = store(ns).get(keyHex(key));
      return bytes === undefined ? null : BSON.deserialize(bytes, RAW_READ);
    },
    bytes: (ns, key) => store(ns).get(keyHex(key)) ?? null,
    snapshot: () =>
      [...stores]
        .flatMap(([ns, docs]) => [...docs].map(([id, bytes]) => `${ns}|${id}|${Buffer.from(bytes).toString("hex")}`))
        .sort(),
    count: (ns) => store(ns).size,

    async write(op): Promise<WriteResult> {
      log.push(op);
      if (failure !== null && failure.when(op)) throw failure.error;
      const docs = store(op.ns);
      const id = keyHex(op.key);
      const existing = docs.get(id);
      if (op.kind === "delete") {
        docs.delete(id);
        return { kind: "delete", deleted: existing === undefined ? 0 : 1 };
      }
      if (op.kind === "replace") {
        const fields = Object.entries(op.document).filter(([name]) => name !== "_id");
        save(docs, id, new Map<string, unknown>([["_id", op.key], ...fields]));
        return { kind: "replace", matched: existing === undefined ? 0 : 1, upserted: existing === undefined };
      }
      const doc = new Map<string, unknown>(
        existing === undefined ? [["_id", op.key]] : Object.entries(BSON.deserialize(existing, RAW_READ)),
      );
      const set = op.update.$set ?? {};
      const added: string[] = [];
      for (const [name, value] of Object.entries(set)) {
        if (doc.has(name)) doc.set(name, value);
        else added.push(name);
      }
      for (const name of added.sort()) doc.set(name, set[name]);
      for (const name of Object.keys(op.update.$unset ?? {})) doc.delete(name);
      save(docs, id, doc);
      return { kind: "update", matched: existing === undefined ? 0 : 1, upserted: existing === undefined };
    },
  };
}

// ---------------------------------------------------------------- set-up

/** V1's capture tables (with V2's consumer lock), the synthetic tables and their triggers. */
export async function prepareAccounts(sql: SqlClient, spec: MirrorSpec = ACCOUNTS_SPEC): Promise<void> {
  await applyReverseSchema(sql);
  for (const statement of ACCOUNTS_DDL) await sql.query(statement);
  await installEnqueueTriggers(sql, spec);
}

export async function setOwners(
  sql: SqlQueryable,
  owners: Readonly<Record<string, "mongo" | "pg">>,
  ns = ACCOUNTS_NS,
): Promise<void> {
  for (const [group, owner] of Object.entries(owners)) {
    await sql.query(
      `INSERT INTO sync.ownership (ns, field_group, owner) VALUES ($1::text, $2::text, $3::text)
       ON CONFLICT (ns, field_group) DO UPDATE SET owner = EXCLUDED.owner`,
      [ns, group, owner],
    );
  }
}

export const insertAccount = (
  sql: SqlQueryable,
  id: string,
  cells: Readonly<Record<string, string | null>> = {},
) => {
  const names = ["id", ...Object.keys(cells)];
  const values = [id, ...Object.values(cells)];
  return sql.query(
    `INSERT INTO app.accounts (${names.map(quoteIdent).join(", ")})
     VALUES (${values.map((_, i) => `$${i + 1}`).join(", ")})`,
    values,
  );
};

export const updateAccount = (sql: SqlQueryable, id: string, assignments: string) =>
  sql.query(`UPDATE app.accounts SET ${assignments} WHERE id = $1::text`, [id]);

const insertLink = (sql: SqlQueryable, parent: string, ordinal: number, url: string) =>
  sql.query("INSERT INTO app.accounts__links (parent_id, ordinal, url) VALUES ($1::text, $2::integer, $3::text)", [
    parent,
    ordinal,
    url,
  ]);

/** An outbox row written directly, as a trigger would, in its own transaction. */
export const insertOutbox = (sql: SqlQueryable, docId: string, group: string, ns = ACCOUNTS_NS) =>
  sql.query(
    "INSERT INTO sync.mirror_outbox (ns, doc_id, field_group, xid) VALUES ($1::text, $2::text, $3::text, pg_current_xact_id())",
    [ns, docId, group],
  );

/** The outbox as `doc_id/field_group`, in the consumer's (xid, seq) order. */
export async function outboxKeys(sql: SqlQueryable): Promise<string[]> {
  const { rows } = await sql.query<{ doc_id: string; field_group: string }>(
    "SELECT doc_id, field_group FROM sync.mirror_outbox ORDER BY xid, seq",
  );
  return rows.map((row) => `${row.doc_id}/${row.field_group}`);
}

/** Every outbox seq, as text, in seq order. */
export async function outboxSeqs(sql: SqlQueryable): Promise<string[]> {
  const { rows } = await sql.query<{ seq: string }>("SELECT seq::text AS seq FROM sync.mirror_outbox ORDER BY seq");
  return rows.map((row) => row.seq);
}

const clearOutbox = (sql: SqlQueryable) => sql.query("DELETE FROM sync.mirror_outbox");

function consumerFor(
  sql: SqlClient,
  target: ReverseTarget,
  options: Partial<Omit<ReverseConsumerOptions, "sql" | "target">> = {},
): ReverseConsumer {
  return createReverseConsumer({ sql, target, namespaces: [accountsNamespace()], ...options });
}

async function rejectsReverse(
  promise: Promise<unknown>,
  code: string,
  check: (error: ReverseError) => void = () => {},
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ReverseError, `expected a ReverseError ${code}, got ${String(error)}`);
    assert.equal(error.code, code);
    check(error);
    return true;
  });
}

/** Runs `fn` with session_user and current_user set to `role`, then restores the caller. */
export async function asRole<T>(sql: SqlClient, role: string, fn: () => Promise<T>): Promise<T> {
  const { rows } = await sql.query<{ home: string }>("SELECT session_user::text AS home");
  const home = rows[0]!.home;
  await sql.query(`SET SESSION AUTHORIZATION ${quoteIdent(role)}`);
  try {
    return await fn();
  } finally {
    // RESET and SET LOCAL do not restore the user on every engine; this does.
    await sql.query(`SET SESSION AUTHORIZATION ${quoteIdent(home)}`);
  }
}

/** A SqlClient whose transactions call `after` once each statement has returned. */
function afterEach(inner: SqlClient, after: (text: string) => Promise<void>): SqlClient {
  return {
    query: (text, params) => inner.query(text, params),
    transaction: (fn) =>
      inner.transaction((tx) =>
        fn({
          async query<Row extends Record<string, unknown>>(text: string, params?: Parameters<SqlQueryable["query"]>[1]) {
            const result = await tx.query<Row>(text, params);
            await after(text);
            return result;
          },
        }),
      ),
  };
}

export async function withDb(makeSql: MakeConsumerSql, fn: (h: ConsumerHarness) => Promise<void>): Promise<void> {
  const h = await makeSql();
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

const ZERO = { rows: 0, documents: 0, updated: 0, replaced: 0, upserted: 0, deleted: 0, deletedAbsent: 0 };

// ------------------------------------------------------------------ suite

export function reverseConsumerSuite(makeSql: MakeConsumerSql, label: string, secondClient?: SecondClient): void {
  test(`${label}: a PG-owned profile UPDATE is one updateOne of the profile paths; Mongo-owned fields stay; the outbox empties`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      await insertAccount(sql, ID_A, { tier: "gold", displayName: "Synthetic A" });
      await setOwners(sql, { core: "mongo", profile: "pg", links: "mongo" });
      const target = memoryTarget();
      target.seed(ACCOUNTS_NS, { _id: oid(ID_A), tier: "mongo-gold", balance: Decimal128.fromString("1.50"), displayName: "Before" });

      await updateAccount(
        sql,
        ID_A,
        `"displayName" = 'Synthetic A2', email = 'a@example.invalid', email_state = 'value', prefs = '{"theme": "dark"}', tags = '{x,y}'`,
      );
      const counts = await consumerFor(sql, target).consumeBatch();

      assert.deepEqual(counts, { ...ZERO, rows: 1, documents: 1, updated: 1 });
      assert.equal(target.log.length, 1);
      const op = target.log[0]!;
      assert.ok(op.kind === "update", op.kind);
      assert.equal(opDoc(op), ID_A);
      assert.deepEqual(op.update, {
        $set: { displayName: "Synthetic A2", email: "a@example.invalid", prefs: { theme: "dark" }, tags: ["x", "y"] },
      });
      const doc = target.get(ACCOUNTS_NS, oid(ID_A))!;
      assert.equal(doc.tier, "mongo-gold");
      assert.equal(String(doc.balance), "1.50");
      assert.equal(doc.displayName, "Synthetic A2");
      assert.deepEqual(await outboxKeys(sql), []);
    });
  });

  test(`${label}: a NULL email not listed in _null_present is $unset; an explicit null is $set null`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      await insertAccount(sql, ID_A, { displayName: "Synthetic A", email: "a@example.invalid", email_state: "value" });
      await setOwners(sql, { profile: "pg" });
      const target = memoryTarget();
      const consumer = consumerFor(sql, target);

      await updateAccount(sql, ID_A, "email = NULL, email_state = 'missing'");
      await consumer.consumeBatch();
      const missing = target.log.at(-1)!;
      assert.ok(missing.kind === "update");
      assert.deepEqual(missing.update, {
        $set: { displayName: "Synthetic A" },
        $unset: { email: "", prefs: "", tags: "" },
      });
      assert.equal(Object.hasOwn(target.get(ACCOUNTS_NS, oid(ID_A))!, "email"), false);

      await updateAccount(sql, ID_A, "email_state = 'null'");
      await consumer.consumeBatch();
      const explicit = target.log.at(-1)!;
      assert.ok(explicit.kind === "update");
      assert.deepEqual(explicit.update, {
        $set: { displayName: "Synthetic A", email: null },
        $unset: { prefs: "", tags: "" },
      });
      assert.equal(target.get(ACCOUNTS_NS, oid(ID_A))!.email, null);

      // A _null_present entry is an explicit null too.
      await updateAccount(sql, ID_A, "_null_present = '{prefs}'");
      await consumer.consumeBatch();
      const listed = target.log.at(-1)!;
      assert.ok(listed.kind === "update");
      assert.deepEqual(listed.update, {
        $set: { displayName: "Synthetic A", email: null, prefs: null },
        $unset: { tags: "" },
      });
      assert.deepEqual(await outboxKeys(sql), []);
    });
  });

  test(`${label}: a DELETE is deleteOne, and a replayed delete of an absent document succeeds`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      await insertAccount(sql, ID_A, { displayName: "Synthetic A" });
      await setOwners(sql, { core: "mongo", profile: "pg", links: "pg" });
      const target = memoryTarget();
      target.seed(ACCOUNTS_NS, { _id: oid(ID_A), tier: "mongo", displayName: "Synthetic A" });
      const consumer = consumerFor(sql, target);

      await sql.query("DELETE FROM app.accounts WHERE id = $1::text", [ID_A]);
      assert.deepEqual(await consumer.consumeBatch(), { ...ZERO, rows: 2, documents: 1, deleted: 1 });
      assert.deepEqual(
        target.log.map((op) => [op.kind, opDoc(op)]),
        [["delete", ID_A]],
      );
      assert.equal(target.get(ACCOUNTS_NS, oid(ID_A)), null);

      await insertOutbox(sql, ID_A, "profile");
      assert.deepEqual(await consumer.consumeBatch(), { ...ZERO, rows: 1, documents: 1, deletedAbsent: 1 });
      assert.deepEqual(await outboxKeys(sql), []);
    });
  });

  test(`${label}: a PG-native INSERT is an upsert that holds the owned paths only`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      await setOwners(sql, { core: "mongo", profile: "pg", links: "mongo" });
      const target = memoryTarget();

      await insertAccount(sql, ID_A, {
        tier: "gold",
        displayName: "Synthetic A",
        email: "a@example.invalid",
        email_state: "value",
      });
      assert.deepEqual(await consumerFor(sql, target).consumeBatch(), {
        ...ZERO,
        rows: 1,
        documents: 1,
        updated: 1,
        upserted: 1,
      });
      const op = target.log[0]!;
      assert.ok(op.kind === "update");
      assert.deepEqual(op.update, {
        $set: { displayName: "Synthetic A", email: "a@example.invalid" },
        $unset: { prefs: "", tags: "" },
      });
      assert.deepEqual(Object.keys(target.get(ACCOUNTS_NS, oid(ID_A))!), ["_id", "displayName", "email"]);
    });
  });

  test(`${label}: with every group PG-owned, replaceOne stores exactly the codec's bytes`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      await setOwners(sql, { core: "pg", profile: "pg", links: "pg" });
      const target = memoryTarget();

      await insertAccount(sql, ID_A, {
        tier: "gold",
        balance: "1.10",
        score: "-0",
        displayName: "Synthetic A",
        prefs: '{"n": 1, "d": 1.5, "nested": {"k": [1, "x"]}}',
        tags: "{x,NULL}",
        links_state: "value",
        _null_present: "{email}",
        _extra: '{"legacyFlag": true}',
      });
      await insertLink(sql, ID_A, 0, "https://example.invalid/a");
      const counts = await consumerFor(sql, target).consumeBatch();

      assert.equal(counts.documents, 1);
      assert.equal(counts.replaced, 1);
      assert.equal(counts.upserted, 1);
      assert.deepEqual(
        target.log.map((op) => op.kind),
        ["replace"],
      );
      const expected = await sql.transaction((tx) => accountsCodec().read(tx, ID_A));
      assert.ok(expected !== null);
      assert.ok(Buffer.from(target.bytes(ACCOUNTS_NS, oid(ID_A))!).equals(Buffer.from(expected)), "stored bytes equal the codec's");
      assert.deepEqual(await outboxKeys(sql), []);
    });
  });

  test(`${label}: a failing target rejects value-free, keeps every row, and fails at the same document again`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      await insertAccount(sql, ID_A, { displayName: "Synthetic A" });
      await insertAccount(sql, ID_B, { displayName: "Synthetic B" });
      await setOwners(sql, { profile: "pg" });
      await updateAccount(sql, ID_A, `"displayName" = 'Synthetic A2'`);
      await updateAccount(sql, ID_B, `"displayName" = 'Synthetic B2'`);
      const before = await outboxSeqs(sql);
      const planted = "synthetic-value-in-the-driver-message";
      const target = memoryTarget();
      target.failWhen(
        (op) => opDoc(op) === ID_B,
        Object.assign(new Error(`E11000 duplicate key error dup key: { displayName: "${planted}" }`), { code: 11000 }),
      );
      const consumer = consumerFor(sql, target);

      for (let attempt = 0; attempt < 2; attempt += 1) {
        await rejectsReverse(consumer.consumeBatch(), "mongo-write-failed", (error) => {
          assert.equal(error.ns, ACCOUNTS_NS);
          assert.equal(error.detail, 11000);
          assert.equal(error.message, `mongo-write-failed ${ACCOUNTS_NS} 11000`);
          assert.doesNotMatch(error.message, new RegExp(planted));
        });
        assert.deepEqual(await outboxSeqs(sql), before);
      }
      // Each batch writes A, gets E11000 for B, retries B once after A, and stops.
      assert.deepEqual(target.log.map(opDoc), [ID_A, ID_B, ID_B, ID_A, ID_B, ID_B]);

      target.failWhen(null);
      assert.equal((await consumer.consumeBatch()).documents, 2);
      assert.deepEqual(await outboxKeys(sql), []);
    });
  });

  test(`${label}: a crash after the Mongo write or before COMMIT keeps the rows, and the rerun converges`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      await insertAccount(sql, ID_A, { displayName: "Synthetic A" });
      await insertAccount(sql, ID_B, { displayName: "Synthetic B" });
      await setOwners(sql, { profile: "pg" });
      await updateAccount(sql, ID_A, `"displayName" = 'Synthetic A2'`);
      await updateAccount(sql, ID_B, `"displayName" = 'Synthetic B2', tags = '{t}'`);
      const before = await outboxSeqs(sql);

      // A clean pass whose COMMIT never happens: the reference state.
      const reference = memoryTarget();
      await rejectsReverse(
        consumerFor(sql, reference, {
          hooks: {
            beforeCommit: () => {
              throw new Error("synthetic crash before COMMIT");
            },
          },
        }).consumeBatch(),
        "consumer-failed",
      );
      assert.deepEqual(await outboxSeqs(sql), before);
      assert.equal(reference.log.length, 2);

      // A crash right after the first acknowledged write.
      const target = memoryTarget();
      let armed = true;
      await rejectsReverse(
        consumerFor(sql, target, {
          hooks: {
            afterMongoWrite: () => {
              if (!armed) return;
              armed = false;
              throw new Error("synthetic crash after the write");
            },
          },
        }).consumeBatch(),
        "consumer-failed",
      );
      assert.deepEqual(await outboxSeqs(sql), before);
      assert.deepEqual(target.log.map(opDoc), [ID_A]);

      // The restarted consumer rewrites A and finishes B.
      assert.equal((await consumerFor(sql, target).consumeBatch()).documents, 2);
      assert.deepEqual(await outboxKeys(sql), []);
      assert.deepEqual(target.snapshot(), reference.snapshot());
    });
  });

  test(`${label}: no watermark: a row with a lower seq and xid that appears after a batch is still consumed`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      await insertAccount(sql, ID_A, { displayName: "Synthetic A" });
      await insertAccount(sql, ID_B, { displayName: "Synthetic B" });
      await setOwners(sql, { profile: "pg" });
      const target = memoryTarget();
      const consumer = consumerFor(sql, target);
      const direct = (seq: number, docId: string, xid: number) =>
        sql.query(
          `INSERT INTO sync.mirror_outbox (seq, ns, doc_id, field_group, xid) OVERRIDING SYSTEM VALUE
           VALUES ($1::bigint, $2::text, $3::text, 'profile', $4::text::xid8)`,
          [seq, ACCOUNTS_NS, docId, String(xid)],
        );

      await direct(50, ID_A, 200);
      assert.equal((await consumer.consumeBatch()).rows, 1);
      // A transaction that drew its seq earlier and committed later.
      await direct(10, ID_B, 100);
      assert.equal((await consumer.consumeBatch()).rows, 1);

      assert.deepEqual(target.log.map(opDoc), [ID_A, ID_B]);
      assert.deepEqual(await outboxKeys(sql), []);
    });
  });

  test(`${label}: documents are written in (xid, seq) order: a link moving from A to B writes A first`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      await insertAccount(sql, ID_A);
      await insertAccount(sql, ID_B);
      await setOwners(sql, { core: "mongo", profile: "mongo", links: "pg" });
      const target = memoryTarget();
      const consumer = consumerFor(sql, target);
      await insertLink(sql, ID_A, 0, "https://example.invalid/moving");
      await consumer.consumeBatch();

      await sql.query("UPDATE app.accounts__links SET parent_id = $1::text WHERE parent_id = $2::text", [ID_B, ID_A]);
      assert.deepEqual(await outboxKeys(sql), [`${ID_A}/links`, `${ID_B}/links`]);
      await consumer.consumeBatch();

      const [, fromA, toB] = target.log;
      assert.equal(target.log.length, 3);
      assert.ok(fromA?.kind === "update" && toB?.kind === "update");
      assert.deepEqual([opDoc(fromA), opDoc(toB)], [ID_A, ID_B]);
      assert.deepEqual(fromA.update, { $unset: { links: "" } });
      assert.deepEqual(toB.update, { $set: { links: ["https://example.invalid/moving"] } });
    });
  });

  test(`${label}: three transactions on one document and group are one write; two groups are one combined updateOne`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      await insertAccount(sql, ID_A, { displayName: "Synthetic A" });
      await insertAccount(sql, ID_B, { displayName: "Synthetic B" });
      await setOwners(sql, { core: "mongo", profile: "pg", links: "pg" });
      const target = memoryTarget();
      const consumer = consumerFor(sql, target);

      for (const name of ["one", "two", "three"]) await updateAccount(sql, ID_A, `"displayName" = '${name}'`);
      assert.deepEqual(await consumer.consumeBatch(), { ...ZERO, rows: 3, documents: 1, updated: 1, upserted: 1 });
      const coalesced = target.log[0]!;
      assert.ok(coalesced.kind === "update");
      assert.equal(coalesced.update.$set?.displayName, "three");

      await sql.transaction(async (tx) => {
        await updateAccount(tx, ID_B, `"displayName" = 'Synthetic B2'`);
        await insertLink(tx, ID_B, 0, "https://example.invalid/b");
      });
      await updateAccount(sql, ID_B, "links_state = 'value'");
      assert.deepEqual(await outboxKeys(sql), [`${ID_B}/profile`, `${ID_B}/links`, `${ID_B}/links`]);
      assert.deepEqual(await consumer.consumeBatch(), { ...ZERO, rows: 3, documents: 1, updated: 1, upserted: 1 });
      const combined = target.log[1]!;
      assert.ok(combined.kind === "update");
      assert.deepEqual(combined.update, {
        $set: { displayName: "Synthetic B2", links: ["https://example.invalid/b"] },
        $unset: { email: "", prefs: "", tags: "" },
      });
    });
  });

  test(`${label}: rows the consumer must not mirror fail closed, write nothing and stay`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      await insertAccount(sql, ID_A, { displayName: "Synthetic A" });
      await insertAccount(sql, ID_B, { displayName: "Synthetic B" });
      // core has no ownership row (Mongo by default); links is Mongo-owned.
      await setOwners(sql, { profile: "pg", links: "mongo" });
      const target = memoryTarget();
      const consumer = consumerFor(sql, target);

      const refused: Array<[string, string, string, string, string | null]> = [
        // [doc_id, group, ns, code, detail]
        [ID_A, "core", ACCOUNTS_NS, "group-not-pg-owned", "core"],
        [ID_A, "links", ACCOUNTS_NS, "group-not-pg-owned", "links"],
        [ID_A, "profile", "gogocash.unconfigured", "ns-unconfigured", null],
        [ID_A, "wallets", ACCOUNTS_NS, "group-unknown", null],
        ["not-an-object-id", "profile", ACCOUNTS_NS, "key-invalid", null],
      ];
      for (const [docId, group, ns, code, detail] of refused) {
        await clearOutbox(sql);
        // A valid row first: the refusal still writes nothing for it.
        await updateAccount(sql, ID_B, `"displayName" = '${code}'`);
        await insertOutbox(sql, docId, group, ns);
        const before = await outboxSeqs(sql);
        await rejectsReverse(consumer.consumeBatch(), code, (error) => {
          assert.equal(error.ns, ns);
          assert.equal(error.detail, detail);
        });
        assert.deepEqual(target.log, [], code);
        assert.deepEqual(await outboxSeqs(sql), before, code);
      }
    });
  });

  test(`${label}: a PG-owned extras group under partial ownership is refused; whole ownership replaces`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      await insertAccount(sql, ID_A, { tier: "gold", displayName: "Synthetic A" });
      await setOwners(sql, { core: "pg", profile: "mongo", links: "mongo" });
      const target = memoryTarget();
      const consumer = consumerFor(sql, target);

      await updateAccount(sql, ID_A, "tier = 'platinum'");
      const before = await outboxSeqs(sql);
      await rejectsReverse(consumer.consumeBatch(), "extras-group-partial", (error) => {
        assert.equal(error.ns, ACCOUNTS_NS);
        assert.equal(error.detail, "core");
      });
      assert.deepEqual(target.log, []);
      assert.deepEqual(await outboxSeqs(sql), before);

      await setOwners(sql, { profile: "pg", links: "pg" });
      assert.deepEqual(await consumer.consumeBatch(), { ...ZERO, rows: 1, documents: 1, replaced: 1, upserted: 1 });
    });
  });

  test(`${label}: an E11000 write is retried after the batch's other writes, in rounds while a round writes one`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      for (const id of [ID_A, ID_B, ID_C]) await insertAccount(sql, id, { displayName: "Synthetic" });
      await setOwners(sql, { profile: "pg" });
      for (const id of [ID_B, ID_A, ID_C]) await updateAccount(sql, id, `"displayName" = 'Synthetic 2'`);
      // A chain of unique moves against the write order: B takes the value A
      // releases, and A takes the value C releases.
      const target = memoryTarget();
      target.failWhen(uniqueChain(new Map([[ID_B, ID_A], [ID_A, ID_C]])), duplicateKey());

      assert.deepEqual(await consumerFor(sql, target).consumeBatch(), {
        ...ZERO,
        rows: 3,
        documents: 3,
        updated: 3,
        upserted: 3,
      });
      assert.deepEqual(target.log.map(opDoc), [ID_B, ID_A, ID_C, ID_B, ID_A, ID_B]);
      assert.deepEqual(await outboxKeys(sql), []);
    });
  });

  test(`${label}: a round where every write gets E11000 rejects, rows kept; other write errors are never retried`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      for (const id of [ID_A, ID_B, ID_C]) await insertAccount(sql, id, { displayName: "Synthetic" });
      await setOwners(sql, { profile: "pg" });
      for (const id of [ID_A, ID_B, ID_C]) await updateAccount(sql, id, `"displayName" = 'Synthetic 2'`);
      const before = await outboxSeqs(sql);

      // A swap: A and B each need the other's write to land first; C does not.
      const swap = memoryTarget();
      swap.failWhen(uniqueChain(new Map([[ID_A, ID_B], [ID_B, ID_A]])), duplicateKey());
      await rejectsReverse(consumerFor(sql, swap).consumeBatch(), "mongo-write-failed", (error) => {
        assert.equal(error.message, `mongo-write-failed ${ACCOUNTS_NS} 11000`);
      });
      assert.deepEqual(swap.log.map(opDoc), [ID_A, ID_B, ID_C, ID_A, ID_B]);
      assert.deepEqual(await outboxSeqs(sql), before);

      // A write conflict is not a duplicate: the batch stops at it.
      const conflict = memoryTarget();
      conflict.failWhen(
        (op) => opDoc(op) === ID_A,
        Object.assign(new Error("synthetic write conflict"), { code: 112 }),
      );
      await rejectsReverse(consumerFor(sql, conflict).consumeBatch(), "mongo-write-failed", (error) => {
        assert.equal(error.detail, 112);
      });
      assert.deepEqual(conflict.log.map(opDoc), [ID_A]);
      assert.deepEqual(await outboxSeqs(sql), before);
    });
  });

  test(`${label}: drain runs batches until one is empty; batchSize 2 over 5 documents`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await prepareAccounts(sql);
      await setOwners(sql, { profile: "pg" });
      const ids = [ID_A, ID_B, ID_C, ID_D, ID_E];
      for (const id of ids) await insertAccount(sql, id, { displayName: `Synthetic ${id.slice(-2)}` });
      const target = memoryTarget();

      const result = await consumerFor(sql, target, { batchSize: 2 }).drain({ maxBatches: 10 });

      assert.deepEqual(result, { ...ZERO, rows: 5, documents: 5, updated: 5, upserted: 5, batches: 4, drained: true });
      assert.deepEqual(target.log.map(opDoc), ids);
      assert.equal(target.count(ACCOUNTS_NS), 5);
      assert.deepEqual(await outboxKeys(sql), []);

      // maxBatches bounds the work and says the outbox was not drained.
      for (const id of ids) await updateAccount(sql, id, `"displayName" = 'again'`);
      const bounded = await consumerFor(sql, target, { batchSize: 2 }).drain({ maxBatches: 1 });
      assert.equal(bounded.batches, 1);
      assert.equal(bounded.rows, 2);
      assert.equal(bounded.drained, false);
    });
  });

  test(`${label}: a consumer role with only the documented grants consumes, and cannot write app tables`, async () => {
    await withDb(makeSql, async ({ sql, roles }) => {
      await prepareAccounts(sql);
      const role = quoteIdent(roles.reverse);
      await sql.query(`CREATE ROLE ${role} NOLOGIN`);
      await sql.query(`GRANT USAGE ON SCHEMA sync, app TO ${role}`);
      await sql.query(`GRANT SELECT ON app.accounts, app.accounts__links TO ${role}`);
      await sql.query(`GRANT SELECT ON sync.ownership TO ${role}`);
      await sql.query(`GRANT SELECT, DELETE ON sync.mirror_outbox TO ${role}`);
      // UPDATE for the lock; SELECT for the state check (V3).
      await sql.query(`GRANT SELECT, UPDATE ON sync.mirror_consumer TO ${role}`);
      await insertAccount(sql, ID_A, { displayName: "Synthetic A" });
      await setOwners(sql, { profile: "pg" });
      await updateAccount(sql, ID_A, `"displayName" = 'Synthetic A2'`);
      const target = memoryTarget();

      const counts = await asRole(sql, roles.reverse, () => consumerFor(sql, target).consumeBatch());
      assert.equal(counts.documents, 1);
      assert.deepEqual(await outboxKeys(sql), []);

      // One refusal per role switch: a failed statement makes node-postgres
      // discard its pooled connection, and the next statement would run on a
      // fresh one as the harness user.
      await asRole(sql, roles.reverse, () =>
        assert.rejects(
          sql.query("UPDATE app.accounts SET tier = 'x'"),
          (error: unknown) => error instanceof SqlError && error.sqlState === "42501",
        ),
      );

      // Without UPDATE on sync.mirror_consumer the lock, and so the batch, is refused.
      await sql.query(`REVOKE UPDATE ON sync.mirror_consumer FROM ${role}`);
      await updateAccount(sql, ID_A, `"displayName" = 'Synthetic A3'`);
      await asRole(sql, roles.reverse, () =>
        rejectsReverse(consumerFor(sql, target).consumeBatch(), "sql-failed", (error) => {
          assert.equal(error.detail, "42501");
        }),
      );
      assert.deepEqual(await outboxKeys(sql), [`${ID_A}/profile`]);
    });
  });

  // ------------------------------------------------- a real server (pg)

  /** A case that needs a second connection or session timeouts, which PGlite does not have. */
  const onServer = (
    name: string,
    body: (h: ConsumerHarness, second: SqlClient & { end(): Promise<void> }) => Promise<void>,
  ) => {
    if (secondClient === undefined) {
      test(`${label}: ${name}`, { skip: "needs a real server (a second connection, session timeouts); the pg tier runs it" }, () => {});
      return;
    }
    test(`${label}: ${name}`, async () => {
      await withDb(makeSql, async (h) => {
        const second = secondClient(h);
        try {
          await body(h, second);
        } finally {
          await second.end();
        }
      });
    });
  };

  onServer("out-of-order commits: a lower xid that commits after a batch is consumed by the next", async ({ sql }, second) => {
    await prepareAccounts(sql);
    await insertAccount(sql, ID_A, { displayName: "Synthetic A" });
    await insertAccount(sql, ID_B, { displayName: "Synthetic B" });
    await setOwners(sql, { profile: "pg" });
    const target = memoryTarget();
    const consumer = consumerFor(sql, target);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let updated!: () => void;
    const written = new Promise<void>((resolve) => (updated = resolve));
    const t1 = second.transaction(async (tx) => {
      await updateAccount(tx, ID_A, `"displayName" = 'from T1'`);
      updated();
      await gate;
    });
    try {
      await written;
      await updateAccount(sql, ID_B, `"displayName" = 'from T2'`);
      assert.equal((await consumer.consumeBatch()).documents, 1);
      assert.deepEqual(target.log.map(opDoc), [ID_B]);
    } finally {
      release();
      await t1;
    }
    assert.equal((await consumer.consumeBatch()).documents, 1);
    assert.deepEqual(target.log.map(opDoc), [ID_B, ID_A]);
    assert.equal(target.get(ACCOUNTS_NS, oid(ID_A))!.displayName, "from T1");
    assert.equal(target.get(ACCOUNTS_NS, oid(ID_B))!.displayName, "from T2");
    assert.deepEqual(await outboxKeys(sql), []);
  });

  onServer("a second consumer during a batch is refused as consumer-busy and writes nothing", async ({ sql }, second) => {
    await prepareAccounts(sql);
    await insertAccount(sql, ID_A, { displayName: "Synthetic A" });
    await setOwners(sql, { profile: "pg" });
    await updateAccount(sql, ID_A, `"displayName" = 'Synthetic A2'`);
    const target = memoryTarget();
    const other = memoryTarget();
    let refusal: unknown = null;

    await consumerFor(sql, target, {
      hooks: {
        afterMongoWrite: async () => {
          refusal = await consumerFor(second, other).consumeBatch().then(
            () => null,
            (error: unknown) => error,
          );
        },
      },
    }).consumeBatch();

    assert.ok(refusal instanceof ReverseError, "the second consumer was refused");
    assert.equal(refusal.code, "consumer-busy");
    assert.deepEqual(other.log, []);
    assert.equal(target.log.length, 1);
    assert.deepEqual(await outboxKeys(sql), []);
  });

  onServer("LOCK takes no snapshot: a row committed after the lock and before the first SELECT is in the batch", async ({ sql }, second) => {
    await prepareAccounts(sql);
    await insertAccount(sql, ID_A, { displayName: "Synthetic A" });
    await insertAccount(sql, ID_B, { displayName: "Synthetic B" });
    await setOwners(sql, { profile: "pg" });
    await updateAccount(sql, ID_A, `"displayName" = 'Synthetic A2'`);
    const target = memoryTarget();
    let locked = false;
    const intercepted = afterEach(sql, async (text) => {
      if (!/^LOCK TABLE sync\.mirror_consumer\b/.test(text)) return;
      locked = true;
      await updateAccount(second, ID_B, `"displayName" = 'after the lock'`);
    });

    const counts = await consumerFor(intercepted, target).consumeBatch();

    assert.ok(locked, "the consumer took the lock");
    assert.equal(counts.documents, 2);
    assert.equal(target.get(ACCOUNTS_NS, oid(ID_B))!.displayName, "after the lock");
    assert.deepEqual(await outboxKeys(sql), []);
  });

  onServer("a session killed for idling writes nothing more: the next write is refused and every row stays", async ({ sql }) => {
    await prepareAccounts(sql);
    await insertAccount(sql, ID_A, { displayName: "Synthetic A" });
    await insertAccount(sql, ID_B, { displayName: "Synthetic B" });
    await setOwners(sql, { profile: "pg" });
    await updateAccount(sql, ID_A, `"displayName" = 'Synthetic A2'`);
    await updateAccount(sql, ID_B, `"displayName" = 'Synthetic B2'`);
    const before = await outboxSeqs(sql);
    const target = memoryTarget();
    let armed = true;

    // The first write's hook idles past the timeout, so the server ends the
    // session and releases the lock; another consumer could now run.
    await rejectsReverse(
      consumerFor(sql, target, {
        idleInTransactionTimeoutMs: 1_000,
        hooks: {
          afterMongoWrite: async () => {
            if (!armed) return;
            armed = false;
            await sleep(2_500);
          },
        },
      }).consumeBatch(),
      "sql-failed",
    );

    assert.deepEqual(target.log.map(opDoc), [ID_A], "no write after the session ended");
    assert.deepEqual(await outboxSeqs(sql), before);
  });

  onServer("a row enqueued during the batch's Mongo write survives the delete and is consumed next", async ({ sql }, second) => {
    await prepareAccounts(sql);
    await insertAccount(sql, ID_A, { displayName: "Synthetic A" });
    await setOwners(sql, { profile: "pg" });
    await updateAccount(sql, ID_A, `"displayName" = 'first'`);
    const target = memoryTarget();
    let armed = true;
    const consumer = consumerFor(sql, target, {
      hooks: {
        afterMongoWrite: async () => {
          if (!armed) return;
          armed = false;
          await updateAccount(second, ID_A, `"displayName" = 'during the write'`);
        },
      },
    });

    assert.equal((await consumer.consumeBatch()).rows, 1);
    assert.equal(target.get(ACCOUNTS_NS, oid(ID_A))!.displayName, "first");
    assert.deepEqual(await outboxKeys(sql), [`${ID_A}/profile`]);

    assert.equal((await consumer.consumeBatch()).rows, 1);
    assert.equal(target.get(ACCOUNTS_NS, oid(ID_A))!.displayName, "during the write");
    assert.deepEqual(await outboxKeys(sql), []);
  });
}
