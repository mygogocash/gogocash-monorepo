// The reverse mirror's write ledger (#3016 V4a; plan section 8.1 "Echoes",
// §11.2): sync.mirror_writes, recordIntent, matchEcho, findLost and purge,
// written once and run on two engines: PGlite in `npm test`
// (test/reverse-echo.test.ts) and a real postgres:18 in the pg tier
// (test/pg/reverse-echo.pg.test.ts). The rs0 tier
// (test/rs0/reverse-echo.rs0.test.ts) proves the keyed paths hash against
// real change events.
//
// Every window is the database's own clock: a test moves a row back in time
// with an UPDATE of written_at as the harness user, so nothing here sleeps.
// Hashes are synthetic 32-byte values except in the planted-value case,
// which hashes a write through the real hasher. Every value is synthetic.

import assert from "node:assert/strict";
import { test } from "node:test";

import { BSON, ObjectId } from "mongodb";

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import {
  applyMirrorWritesSchema,
  createDocRefHasher,
  findLost,
  matchEcho,
  purge,
  recordIntent,
  type DocRefHasher,
  type WriteIntent,
} from "../../src/reverse/echo/ledger.ts";
import { createPathsHasher, EchoError, type EchoTarget } from "../../src/reverse/echo/paths-hash.ts";
import { projectOp } from "../../src/reverse/project.ts";
import { SqlError, type SqlClient, type SqlQueryable } from "../../src/sql/client.ts";
import { ACCOUNTS_PATHS, asRole, ID_A, ID_B, ID_C } from "./reverse-consumer-suite.ts";
import { ACCOUNTS_NS } from "./reverse-enqueue-suite.ts";

export interface EchoHarness {
  readonly sql: SqlClient;
  /**
   * The two roles a test may create: the consumer's (bridge_reverse) and the
   * forward bridge's (bridge_rw). Roles are cluster-wide, so the pg tier
   * makes the names unique and drops them in `close`.
   */
  readonly roles: { readonly reverse: string; readonly forward: string };
  close(): Promise<void>;
}
export type MakeEchoSql = () => Promise<EchoHarness>;

export const PLANTED = "synthetic-planted-value@example.invalid";
/** A synthetic HMAC key: 32 bytes, never a real one. */
export const SYNTHETIC_KEY = new Uint8Array(32).fill(0x5a);
/** Lost-write reports name their documents through it. */
const refs = createDocRefHasher(SYNTHETIC_KEY);

const ID_D = "65d0000000000000000000d4";
const MINUTE = 60;

/** A synthetic 32-byte hash, distinct per label. */
const h = (label: number) => new Uint8Array(32).fill(label);

const intent = (docId: string, hash: Uint8Array, group = "profile"): WriteIntent => ({ ns: ACCOUNTS_NS, docId, group, hash });

interface LedgerRow extends Record<string, unknown> {
  readonly write_seq: bigint;
  readonly doc_id: string;
  readonly field_group: string;
  readonly echoed: boolean;
  readonly lost: boolean;
}

/** Every ledger row, in write order. */
async function ledger(sql: SqlQueryable): Promise<LedgerRow[]> {
  const { rows } = await sql.query<LedgerRow>(
    `SELECT write_seq, doc_id, field_group, echoed_at IS NOT NULL AS echoed, lost_at IS NOT NULL AS lost
     FROM sync.mirror_writes ORDER BY write_seq`,
  );
  return [...rows];
}

/** `[doc_id, echoed]` per row, in write order. */
async function echoed(sql: SqlQueryable): Promise<[string, boolean][]> {
  return (await ledger(sql)).map((row) => [row.doc_id, row.echoed]);
}

/** The newest row's write_seq. */
async function lastSeq(sql: SqlQueryable): Promise<bigint> {
  const { rows } = await sql.query<{ seq: bigint }>("SELECT max(write_seq) AS seq FROM sync.mirror_writes");
  return rows[0]!.seq;
}

/** Moves one row's written_at `seconds` into the past, as the harness user. */
async function age(sql: SqlQueryable, writeSeq: bigint, seconds: number): Promise<void> {
  await sql.query("UPDATE sync.mirror_writes SET written_at = now() - make_interval(secs => $1::int) WHERE write_seq = $2::int8", [
    seconds,
    writeSeq,
  ]);
}

/** Records one intent and returns its write_seq. */
async function record(sql: SqlClient, docId: string, hash: Uint8Array, group = "profile"): Promise<bigint> {
  await recordIntent(sql, [intent(docId, hash, group)]);
  return lastSeq(sql);
}

function rejectsSql(promise: Promise<unknown>, sqlState: string): Promise<void> {
  return assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof SqlError, `expected a SqlError ${sqlState}, got ${String(error)}`);
    assert.equal(error.sqlState, sqlState);
    return true;
  });
}

function rejectsEcho(promise: Promise<unknown>, code: string): Promise<void> {
  return assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof EchoError, `expected an EchoError ${code}, got ${String(error)}`);
    assert.equal(error.code, code);
    assertValueFree(error);
    return true;
  });
}

/** The planted value, as text, hex or base64, appears nowhere in `text`. */
export function assertNoPlanted(text: string, where: string): void {
  const bytes = Buffer.from(PLANTED, "utf8");
  for (const form of [PLANTED, "planted", "example.invalid", bytes.toString("hex"), bytes.toString("base64")]) {
    assert.ok(!text.includes(form), `${where} holds the planted value`);
  }
}

/** An error's message, stack and own fields carry no planted value. */
export function assertValueFree(error: unknown): void {
  assert.ok(error instanceof Error);
  assertNoPlanted(String(error), "message");
  assertNoPlanted(error.stack ?? "", "stack");
  assertNoPlanted(JSON.stringify({ ...error }), "fields");
}

async function withDb(makeSql: MakeEchoSql, fn: (h: EchoHarness) => Promise<void>): Promise<void> {
  const harness = await makeSql();
  try {
    await applyMirrorWritesSchema(harness.sql);
    await fn(harness);
  } finally {
    await harness.close();
  }
}

// ------------------------------------------------------------------ suite

export function reverseEchoSuite(makeSql: MakeEchoSql, label: string): void {
  test(`${label}: the schema applies twice; its columns, shape CHECKs and functions; PUBLIC gets nothing`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await applyMirrorWritesSchema(sql);
      const { rows: columns } = await sql.query<{ name: string }>(
        `SELECT attname::text AS name FROM pg_catalog.pg_attribute
         WHERE attrelid = 'sync.mirror_writes'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`,
      );
      assert.deepEqual(
        columns.map((column) => column.name),
        ["write_seq", "ns", "doc_id", "field_group", "paths_hash", "written_at", "echoed_at", "lost_at"],
      );
      const { rows: grants } = await sql.query<Record<string, boolean>>(
        `SELECT has_table_privilege('public', 'sync.mirror_writes', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') AS tbl,
                has_function_privilege('public', 'sync.mirror_writes_take_lost(integer)', 'EXECUTE') AS take_lost,
                has_function_privilege('public', 'sync.mirror_writes_purge()', 'EXECUTE') AS purge`,
      );
      assert.deepEqual({ ...grants[0] }, { tbl: false, take_lost: false, purge: false });
      const { rows: functions } = await sql.query<{ name: string; definer: boolean; config: string[] | null }>(
        `SELECT proname::text AS name, prosecdef AS definer, proconfig AS config FROM pg_catalog.pg_proc
         WHERE pronamespace = 'sync'::regnamespace AND proname IN ('mirror_writes_take_lost', 'mirror_writes_purge')
         ORDER BY proname`,
      );
      assert.deepEqual(
        functions.map((fn) => [fn.name, fn.definer, fn.config]),
        [
          ["mirror_writes_purge", true, ["search_path=pg_catalog, pg_temp"]],
          ["mirror_writes_take_lost", true, ["search_path=pg_catalog, pg_temp"]],
        ],
      );

      // Each text column holds a code-like shape, so free text cannot be
      // stored even by a direct INSERT; the hash is exactly 32 bytes.
      const insert = (ns: string, docId: string, group: string, hashHex: string) =>
        sql.query("INSERT INTO sync.mirror_writes (ns, doc_id, field_group, paths_hash) VALUES ($1, $2, $3, decode($4, 'hex'))", [
          ns,
          docId,
          group,
          hashHex,
        ]);
      const good = Buffer.from(h(1)).toString("hex");
      await insert(ACCOUNTS_NS, ID_A, "profile", good);
      await rejectsSql(insert("not a namespace", ID_A, "profile", good), "23514");
      await rejectsSql(insert(ACCOUNTS_NS, PLANTED, "profile", good), "23514");
      await rejectsSql(insert(ACCOUNTS_NS, "has space", "profile", good), "23514");
      await rejectsSql(insert(ACCOUNTS_NS, ID_A, "Profile Group", good), "23514");
      await rejectsSql(insert(ACCOUNTS_NS, ID_A, "profile", good.slice(2)), "23514");
      assert.equal((await ledger(sql)).length, 1);
    });
  });

  test(`${label}: the echo race: V1 then V2 before V1's echo; V1's echo marks only V1, V2's marks V2, nothing is left`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      const v1 = await record(sql, ID_A, h(1));
      await record(sql, ID_A, h(2));

      assert.deepEqual(await matchEcho(sql, intent(ID_A, h(1))), { matched: true, marked: 1 });
      assert.deepEqual(await echoed(sql), [
        [ID_A, true],
        [ID_A, false],
      ]);
      assert.deepEqual(await matchEcho(sql, intent(ID_A, h(2))), { matched: true, marked: 1 });
      assert.deepEqual(await echoed(sql), [
        [ID_A, true],
        [ID_A, true],
      ]);

      // Nothing unmatched: well past 60 s, the scan finds no lost write.
      await age(sql, v1, 2 * MINUTE);
      await age(sql, v1 + 1n, 2 * MINUTE);
      assert.deepEqual(await findLost(sql, refs), []);
    });
  });

  test(`${label}: the match is the oldest unechoed row with an equal hash: a flap marks each write, a no-op retry is left`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      // A, B, A on one document: each echo marks its own write and nothing newer.
      await record(sql, ID_A, h(1));
      await record(sql, ID_A, h(2));
      await record(sql, ID_A, h(1));
      assert.deepEqual(await matchEcho(sql, intent(ID_A, h(1))), { matched: true, marked: 1 });
      assert.deepEqual(await matchEcho(sql, intent(ID_A, h(2))), { matched: true, marked: 1 });
      assert.deepEqual(await matchEcho(sql, intent(ID_A, h(1))), { matched: true, marked: 1 });
      assert.deepEqual(await matchEcho(sql, intent(ID_A, h(1))), { matched: false, marked: 0 });

      // A, then A again with a stray B between them in Mongo: the stray matches
      // nothing, and each A echo marks its own write.
      await record(sql, ID_B, h(1));
      await record(sql, ID_B, h(1));
      assert.deepEqual(await matchEcho(sql, intent(ID_B, h(1))), { matched: true, marked: 1 });
      assert.deepEqual(await matchEcho(sql, intent(ID_B, h(2))), { matched: false, marked: 0 });
      assert.deepEqual(await matchEcho(sql, intent(ID_B, h(1))), { matched: true, marked: 1 });

      // A retried as A, the retry changing nothing in Mongo: the one event
      // marks the first row only; the second is left for the lost scan.
      await record(sql, ID_C, h(1));
      const retry = await record(sql, ID_C, h(1));
      assert.deepEqual(await matchEcho(sql, intent(ID_C, h(1))), { matched: true, marked: 1 });

      // A hash no write carries matches nothing and marks nothing.
      await record(sql, ID_D, h(3));
      assert.deepEqual(await matchEcho(sql, intent(ID_D, h(4))), { matched: false, marked: 0 });

      // The key is (ns, doc_id, field_group): another group or document is untouched.
      await record(sql, ID_D, h(5), "core");
      assert.deepEqual(await matchEcho(sql, intent(ID_D, h(5), "profile")), { matched: false, marked: 0 });
      assert.deepEqual(await matchEcho(sql, { ...intent(ID_D, h(5), "core"), ns: "gogocash.other" }), { matched: false, marked: 0 });
      assert.deepEqual(await echoed(sql), [
        [ID_A, true],
        [ID_A, true],
        [ID_A, true],
        [ID_B, true],
        [ID_B, true],
        [ID_C, true],
        [ID_C, false],
        [ID_D, false],
        [ID_D, false],
      ]);

      await age(sql, retry, 61);
      assert.deepEqual(
        (await findLost(sql, refs)).map((row) => row.writeSeq),
        [retry],
      );
    });
  });

  test(`${label}: two whole-document replaces before either echo, one group alike in both: each event matches every group`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      // A replace writes every group, so the consumer records one row per
      // group, and with no pre-image the forward side matches every group of
      // the replace event. V1 and V2 differ in core only.
      const hasher = createPathsHasher(SYNTHETIC_KEY);
      const id = ObjectId.createFromHexString(ID_A);
      const groups = Object.keys(ACCOUNTS_PATHS);
      const targetOf = (group: string): EchoTarget => ({ ns: ACCOUNTS_NS, docId: ID_A, group, paths: ACCOUNTS_PATHS[group]! });
      const version = (tier: string) =>
        new Map<string, unknown>([
          ["_id", id],
          ["tier", tier],
          ["displayName", "Synthetic A"],
          ["email", "a@example.invalid"],
          ["links", ["https://example.invalid/a"]],
        ]);
      const versions = [version("silver"), version("gold")];
      const written: string[][] = [];
      for (const [i, doc] of versions.entries()) {
        const op = projectOp({ ns: ACCOUNTS_NS, key: id, bytes: BSON.serialize(doc), paths: "all" });
        assert.equal(op.kind, "replace");
        const hashes = groups.map((group) => hasher.hash(targetOf(group), { kind: "op", op }));
        await recordIntent(
          sql,
          groups.map((group, g) => ({ ns: ACCOUNTS_NS, docId: ID_A, group, hash: hashes[g]! })),
        );
        written.push(hashes.map((hash) => Buffer.from(hash).toString("hex")));
        // Another document's write lands between the two.
        if (i === 0) await record(sql, ID_B, h(1));
      }
      assert.deepEqual(
        groups.map((_, g) => written[0]![g] === written[1]![g]),
        groups.map((group) => group !== "core"),
      );

      // The two events, in Mongo's order, each matched group by group.
      const results: Record<string, unknown>[] = [];
      for (const doc of versions) {
        const bytes = BSON.serialize(doc);
        const result: Record<string, unknown> = {};
        for (const group of groups) {
          const hash = hasher.hash(targetOf(group), { kind: "post-image", bytes });
          result[group] = await matchEcho(sql, { ns: ACCOUNTS_NS, docId: ID_A, group, hash });
        }
        results.push(result);
      }
      const every = Object.fromEntries(groups.map((group) => [group, { matched: true, marked: 1 }]));
      assert.deepEqual(results, [every, every]);

      // Nothing of ID_A is left unmatched: past 60 s, only the other
      // document's unechoed write is lost.
      for (const row of await ledger(sql)) await age(sql, row.write_seq, 2 * MINUTE);
      assert.deepEqual(
        (await findLost(sql, refs)).map((row) => row.docRef),
        [refs.ref(ACCOUNTS_NS, ID_B)],
      );
    });
  });

  test(`${label}: a match outside the 10-minute window fails; a newer match still marks the older row; the edges`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await age(sql, await record(sql, ID_A, h(1)), 11 * MINUTE);
      assert.deepEqual(await matchEcho(sql, intent(ID_A, h(1))), { matched: false, marked: 0 });
      assert.deepEqual(await echoed(sql), [[ID_A, false]]);

      await age(sql, await record(sql, ID_B, h(1)), 9 * MINUTE);
      assert.deepEqual(await matchEcho(sql, intent(ID_B, h(1))), { matched: true, marked: 1 });

      await age(sql, await record(sql, ID_C, h(1)), 11 * MINUTE);
      await record(sql, ID_C, h(2));
      assert.deepEqual(await matchEcho(sql, intent(ID_C, h(2))), { matched: true, marked: 2 });
      assert.deepEqual(await echoed(sql), [
        [ID_A, false],
        [ID_B, true],
        [ID_C, true],
        [ID_C, true],
      ]);

      // The edges, on one transaction's clock: 9 min 59 s and exactly 10
      // minutes are inside the window, 10 min 1 s is not.
      const edges = new Map<number, bigint>();
      for (const seconds of [599, 600, 601]) edges.set(seconds, await record(sql, ID_D, h(9), `edge_${seconds}`));
      const matched = await sql.transaction(async (tx) => {
        const out: Record<number, boolean> = {};
        for (const [seconds, writeSeq] of edges) {
          await age(tx, writeSeq, seconds);
          out[seconds] = (await matchEcho(tx, intent(ID_D, h(9), `edge_${seconds}`))).matched;
        }
        return out;
      });
      assert.deepEqual(matched, { 599: true, 600: true, 601: false });
    });
  });

  test(`${label}: a write lost for 60 s is found once, again after a rolled-back scan; a late echo matches; limit; edge`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      const young = await record(sql, ID_A, h(1));
      await age(sql, young, 30);
      const lost = await record(sql, ID_B, h(2));
      await age(sql, lost, 61);
      const done = await record(sql, ID_C, h(3));
      assert.equal((await matchEcho(sql, intent(ID_C, h(3)))).matched, true);
      await age(sql, done, 61);

      const found = await findLost(sql, refs);
      assert.equal(found.length, 1);
      const [only] = found;
      assert.deepEqual(Object.keys(only!).sort(), ["docRef", "group", "ns", "writeSeq", "writtenAt"]);
      assert.deepEqual(
        [only!.ns, only!.docRef, only!.group, only!.writeSeq],
        [ACCOUNTS_NS, refs.ref(ACCOUNTS_NS, ID_B), "profile", lost],
      );
      assert.ok(only!.writtenAt instanceof Date);
      assert.ok(Math.abs(Date.now() - only!.writtenAt.getTime() - 61_000) < 30_000);
      assert.deepEqual(await findLost(sql, refs), [], "a lost write is reported once");

      await age(sql, young, 61);
      assert.deepEqual(
        (await findLost(sql, refs)).map((row) => row.writeSeq),
        [young],
      );
      assert.deepEqual(await findLost(sql, refs), []);

      // The echo arrives late, inside 10 minutes: it still matches.
      assert.deepEqual(await matchEcho(sql, intent(ID_B, h(2))), { matched: true, marked: 1 });

      for (const docId of [ID_A, ID_B, ID_C]) await age(sql, await record(sql, docId, h(7)), 2 * MINUTE);
      assert.equal((await findLost(sql, refs, { limit: 2 })).length, 2);
      assert.equal((await findLost(sql, refs, { limit: 2 })).length, 1);
      assert.deepEqual(await findLost(sql, refs, { limit: 2 }), []);
      for (const limit of [0, -1, 1.5, 10_001, Number.NaN]) {
        await rejectsEcho(findLost(sql, refs, { limit }), "limit-invalid");
      }

      // A scan whose transaction rolls back (its page failed) reports its rows again.
      const retried = await record(sql, ID_A, h(6), "core");
      await age(sql, retried, 61);
      // No hasher is refused before the scan marks a row: the next scan still reports it.
      for (const missing of [undefined, null, {}, { ref: "not a function" }]) {
        await rejectsEcho(findLost(sql, missing as unknown as DocRefHasher), "key-invalid");
      }
      await assert.rejects(
        sql.transaction(async (tx) => {
          assert.deepEqual(
            (await findLost(tx, refs)).map((row) => row.writeSeq),
            [retried],
          );
          throw new Error("synthetic page failure");
        }),
        /synthetic page failure/,
      );
      assert.deepEqual(
        (await findLost(sql, refs)).map((row) => row.writeSeq),
        [retried],
      );

      // The edge, on one transaction's clock: 59 s is not lost yet, 60 s is.
      const at59 = await record(sql, ID_D, h(8), "edge_59");
      const at60 = await record(sql, ID_D, h(8), "edge_60");
      const taken = await sql.transaction(async (tx) => {
        await age(tx, at59, 59);
        await age(tx, at60, 60);
        return (await findLost(tx, refs)).map((row) => row.writeSeq);
      });
      assert.deepEqual(taken, [at60]);
    });
  });

  test(`${label}: purge deletes echoed rows and reported rows older than 1 h, and keeps every other unechoed row`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      // Echoed just now: purged.
      await record(sql, ID_A, h(1));
      assert.equal((await matchEcho(sql, intent(ID_A, h(1)))).matched, true);
      // Unechoed and younger than 1 h, inside the match window or past it,
      // reported lost or not yet: kept.
      await record(sql, ID_B, h(2));
      await age(sql, await record(sql, ID_C, h(3)), 5 * MINUTE);
      await age(sql, await record(sql, ID_D, h(4)), 11 * MINUTE);
      await age(sql, await record(sql, ID_A, h(5), "core"), 59 * MINUTE);
      // Unechoed and older than 1 h, once reported: purged.
      await age(sql, await record(sql, ID_B, h(6), "core"), 61 * MINUTE);
      assert.equal((await findLost(sql, refs)).length, 4);
      // Echoed long ago: purged.
      const oldEchoed = await record(sql, ID_C, h(7), "core");
      assert.equal((await matchEcho(sql, intent(ID_C, h(7), "core"))).matched, true);
      await age(sql, oldEchoed, 61 * MINUTE);
      // Older than 1 h but never reported (the scan was not running): kept
      // until a scan reports it, so a lost write is never purged unreported.
      const unreported = await record(sql, ID_D, h(8), "core");
      await age(sql, unreported, 2 * 60 * MINUTE);

      assert.equal(await purge(sql), 3);
      assert.deepEqual(
        (await ledger(sql)).map((row) => [row.doc_id, row.field_group, row.echoed, row.lost]),
        [
          [ID_B, "profile", false, false],
          [ID_C, "profile", false, true],
          [ID_D, "profile", false, true],
          [ID_A, "core", false, true],
          [ID_D, "core", false, false],
        ],
      );
      assert.equal(await purge(sql), 0);
      assert.deepEqual(
        (await findLost(sql, refs)).map((row) => row.writeSeq),
        [unreported],
      );
      assert.equal(await purge(sql), 1);
      assert.equal((await ledger(sql)).length, 4);
    });
  });

  test(`${label}: a value planted in a write never reaches a row, a report or an error`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      const hasher = createPathsHasher(SYNTHETIC_KEY);
      const id = ObjectId.createFromHexString(ID_A);
      const target: EchoTarget = { ns: ACCOUNTS_NS, docId: ID_A, group: "profile", paths: ACCOUNTS_PATHS.profile! };
      const op = projectOp({
        ns: ACCOUNTS_NS,
        key: id,
        bytes: BSON.serialize({ _id: id, displayName: PLANTED, email: PLANTED }),
        paths: ACCOUNTS_PATHS.profile!,
      });
      const hash = hasher.hash(target, { kind: "op", op });
      await recordIntent(sql, [{ ns: ACCOUNTS_NS, docId: ID_A, group: "profile", hash }]);
      const image = BSON.serialize({ _id: id, tier: "gold", displayName: PLANTED, email: PLANTED });
      const echo = hasher.hash(target, { kind: "post-image", bytes: image });
      assert.deepEqual(await matchEcho(sql, { ns: ACCOUNTS_NS, docId: ID_A, group: "profile", hash: echo }), { matched: true, marked: 1 });

      const unechoed = await record(sql, ID_B, hasher.hash({ ...target, docId: ID_B }, { kind: "op", op: { ...op, key: ID_B } }));
      await age(sql, unechoed, 61);
      const report = await findLost(sql, refs);
      assert.equal(report.length, 1);
      const shown = JSON.stringify(report, (_key, value: unknown) =>
        typeof value === "bigint" ? String(value) : value,
      );
      assertNoPlanted(shown, "report");
      // A report names its document by a keyed reference, never by its key (plan §8.2 keeps HMAC(_id)).
      assert.ok(!shown.includes(ID_B), "a report carries no doc_id");
      assert.deepEqual(Object.keys(report[0]!).sort(), ["docRef", "group", "ns", "writeSeq", "writtenAt"]);
      assert.equal(report[0]!.docRef, refs.ref(ACCOUNTS_NS, ID_B));

      // Refusals before any statement, and a CHECK refusal from the server, carry no value.
      const before = (await ledger(sql)).length;
      await rejectsEcho(recordIntent(sql, [{ ...intent(PLANTED, hash) }]), "target-invalid");
      await rejectsEcho(matchEcho(sql, { ...intent(PLANTED, hash) }), "target-invalid");
      await rejectsEcho(recordIntent(sql, [{ ...intent(ID_C, hash), ns: PLANTED }]), "target-invalid");
      assert.equal((await ledger(sql)).length, before);
      await assert.rejects(
        sql.query(
          "INSERT INTO sync.mirror_writes (ns, doc_id, field_group, paths_hash) VALUES ($1, $2, 'profile', decode($3, 'hex'))",
          [ACCOUNTS_NS, PLANTED, Buffer.from(hash).toString("hex")],
        ),
        (error: unknown) => {
          assert.ok(error instanceof SqlError);
          assert.equal(error.sqlState, "23514");
          assertValueFree(error);
          return true;
        },
      );

      const { rows } = await sql.query(
        `SELECT write_seq::text, ns, doc_id, field_group, encode(paths_hash, 'hex') AS hash,
                written_at::text, echoed_at::text, lost_at::text FROM sync.mirror_writes`,
      );
      assert.equal(rows.length, 2);
      assertNoPlanted(JSON.stringify(rows), "a ledger row");
      await purge(sql);
    });
  });

  test(`${label}: grants: bridge_reverse can INSERT only; bridge_rw can SELECT, UPDATE(echoed_at) and EXECUTE the two fixed-window functions only`, async () => {
    await withDb(makeSql, async ({ sql, roles }) => {
      const reverse = quoteIdent(roles.reverse);
      const forward = quoteIdent(roles.forward);
      await sql.query(`CREATE ROLE ${reverse} NOLOGIN`);
      await sql.query(`CREATE ROLE ${forward} NOLOGIN`);
      await sql.query(`GRANT USAGE ON SCHEMA sync TO ${reverse}, ${forward}`);
      // The consumer writes ahead; it cannot read, change or remove a row, or set its time.
      await sql.query(`GRANT INSERT (ns, doc_id, field_group, paths_hash) ON sync.mirror_writes TO ${reverse}`);
      // The forward bridge matches echoes; the lost scan and the purge are fixed-window functions.
      await sql.query(`GRANT SELECT, UPDATE (echoed_at) ON sync.mirror_writes TO ${forward}`);
      await sql.query(`GRANT EXECUTE ON FUNCTION sync.mirror_writes_take_lost(integer), sync.mirror_writes_purge() TO ${forward}`);

      const { rows } = await sql.query<Record<string, boolean>>(
        `SELECT
           has_any_column_privilege($1, 'sync.mirror_writes', 'INSERT') AS r_insert,
           has_table_privilege($1, 'sync.mirror_writes', 'INSERT') AS r_insert_table,
           has_column_privilege($1, 'sync.mirror_writes', 'written_at', 'INSERT') AS r_insert_written_at,
           has_column_privilege($1, 'sync.mirror_writes', 'echoed_at', 'INSERT') AS r_insert_echoed_at,
           has_any_column_privilege($1, 'sync.mirror_writes', 'SELECT') AS r_select,
           has_any_column_privilege($1, 'sync.mirror_writes', 'UPDATE') AS r_update,
           has_table_privilege($1, 'sync.mirror_writes', 'DELETE, TRUNCATE') AS r_delete,
           has_function_privilege($1, 'sync.mirror_writes_take_lost(integer)', 'EXECUTE') AS r_take_lost,
           has_table_privilege($2, 'sync.mirror_writes', 'SELECT') AS f_select,
           has_column_privilege($2, 'sync.mirror_writes', 'echoed_at', 'UPDATE') AS f_update_echoed_at,
           has_column_privilege($2, 'sync.mirror_writes', 'paths_hash', 'UPDATE') AS f_update_hash,
           has_column_privilege($2, 'sync.mirror_writes', 'written_at', 'UPDATE') AS f_update_written_at,
           has_column_privilege($2, 'sync.mirror_writes', 'lost_at', 'UPDATE') AS f_update_lost_at,
           has_any_column_privilege($2, 'sync.mirror_writes', 'INSERT') AS f_insert,
           has_table_privilege($2, 'sync.mirror_writes', 'DELETE, TRUNCATE') AS f_delete`,
        [roles.reverse, roles.forward],
      );
      assert.deepEqual(
        { ...rows[0] },
        {
          r_insert: true,
          r_insert_table: false,
          r_insert_written_at: false,
          r_insert_echoed_at: false,
          r_select: false,
          r_update: false,
          r_delete: false,
          r_take_lost: false,
          f_select: true,
          f_update_echoed_at: true,
          f_update_hash: false,
          f_update_written_at: false,
          f_update_lost_at: false,
          f_insert: false,
          f_delete: false,
        },
      );

      // Behaviour. One refusal per role switch: a failed statement makes
      // node-postgres discard its pooled connection, and the next statement
      // would run on a fresh one as the harness user.
      await asRole(sql, roles.reverse, () => recordIntent(sql, [intent(ID_A, h(1)), intent(ID_B, h(2))]));
      await asRole(sql, roles.reverse, () => rejectsSql(sql.query("SELECT 1 FROM sync.mirror_writes"), "42501"));
      await asRole(sql, roles.reverse, () =>
        rejectsSql(
          sql.query(
            `INSERT INTO sync.mirror_writes (ns, doc_id, field_group, paths_hash, written_at)
             VALUES ($1, $2, 'profile', decode($3, 'hex'), now() + interval '1 day')`,
            [ACCOUNTS_NS, ID_C, Buffer.from(h(3)).toString("hex")],
          ),
          "42501",
        ),
      );
      await asRole(sql, roles.reverse, () => rejectsSql(sql.query("UPDATE sync.mirror_writes SET echoed_at = now()"), "42501"));
      await asRole(sql, roles.reverse, () => rejectsSql(sql.query("DELETE FROM sync.mirror_writes"), "42501"));
      await asRole(sql, roles.reverse, () => rejectsSql(matchEcho(sql, intent(ID_A, h(1))), "42501"));
      await asRole(sql, roles.reverse, () => rejectsSql(findLost(sql, refs), "42501"));
      await asRole(sql, roles.reverse, () => rejectsSql(purge(sql), "42501"));

      assert.deepEqual(await asRole(sql, roles.forward, () => matchEcho(sql, intent(ID_A, h(1)))), { matched: true, marked: 1 });
      await age(sql, (await ledger(sql))[1]!.write_seq, 61);
      assert.equal((await asRole(sql, roles.forward, () => findLost(sql, refs))).length, 1);
      assert.equal(await asRole(sql, roles.forward, () => purge(sql)), 1);
      await asRole(sql, roles.forward, () => rejectsSql(recordIntent(sql, [intent(ID_C, h(3))]), "42501"));
      await asRole(sql, roles.forward, () => rejectsSql(sql.query("DELETE FROM sync.mirror_writes"), "42501"));
      await asRole(sql, roles.forward, () =>
        rejectsSql(sql.query("UPDATE sync.mirror_writes SET paths_hash = decode($1, 'hex')", [Buffer.from(h(9)).toString("hex")]), "42501"),
      );
      await asRole(sql, roles.forward, () =>
        rejectsSql(sql.query("UPDATE sync.mirror_writes SET written_at = now() + interval '1 day'"), "42501"),
      );
      await asRole(sql, roles.forward, () => rejectsSql(sql.query("UPDATE sync.mirror_writes SET lost_at = NULL"), "42501"));
      await asRole(sql, roles.forward, () => rejectsSql(sql.query("TRUNCATE sync.mirror_writes"), "42501"));
      assert.deepEqual(
        (await ledger(sql)).map((row) => [row.doc_id, row.echoed, row.lost]),
        [[ID_B, false, true]],
      );
    });
  });
}
