// The reverse mirror's stray-write detector (#3016 V5a; plan sections 8.1
// "Echoes", 8.2 and 11.2): sync.stray_writes and the detector over the V4a
// write ledger, written once and run on two engines: PGlite in `npm test`
// (test/reverse-stray.test.ts) and a real postgres:18 in the pg tier
// (test/pg/reverse-stray.pg.test.ts).
//
// The forward events are synthetic: what the forward run's OwnedEventSink
// will hand the detector once V5b wires it (a document key's text, the op,
// the group's token and the withheld fields the event changed), with its
// post-image hashed by the real V4a hasher and matched by the real ledger.
// The reverse writes are the consumer's: projectOp's op for a document,
// recorded with recordIntent. Every window is the database's own clock: a
// test moves a row back in time with an UPDATE as the harness user, so
// nothing here sleeps. Every value and key is synthetic.

import assert from "node:assert/strict";
import { test } from "node:test";

import { BSON, Decimal128 } from "mongodb";

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import type { ChangeOp } from "../../../../packages/data-model/src/index.ts";
import type { Alert, AlertKind } from "../../src/ops/types.ts";
import { applyMirrorWritesSchema, matchEcho, recordIntent } from "../../src/reverse/echo/ledger.ts";
import { createPathsHasher, type EchoSource } from "../../src/reverse/echo/paths-hash.ts";
import { projectOp } from "../../src/reverse/project.ts";
import { applyReverseSchema } from "../../src/reverse/schema.ts";
import { StrayError, type StrayEvent, type StrayMode, type StrayVerdict } from "../../src/reverse/stray/classify.ts";
import { createStrayDetector, createStrayIdHasher, type StrayDetector } from "../../src/reverse/stray/detector.ts";
import { applyStrayWritesSchema } from "../../src/reverse/stray/schema.ts";
import { SqlError, type SqlClient, type SqlQueryable } from "../../src/sql/client.ts";
import { ACCOUNTS_PATHS, asRole, ID_A, ID_B, ID_C, oid, setOwners } from "./reverse-consumer-suite.ts";
import { assertNoPlanted, assertValueFree, PLANTED, SYNTHETIC_KEY } from "./reverse-echo-suite.ts";
import { ACCOUNTS_NS, ACCOUNTS_SPEC } from "./reverse-enqueue-suite.ts";

export interface StrayHarness {
  readonly sql: SqlClient;
  /**
   * The forward bridge's role (bridge_rw) a test may create. Roles are
   * cluster-wide, so the pg tier makes the name unique and drops it in
   * `close`.
   */
  readonly roles: { readonly forward: string };
  close(): Promise<void>;
}
export type MakeStraySql = () => Promise<StrayHarness>;

/** A synthetic id HMAC key: 32 bytes, never a real one, and not the paths-hash key. */
export const ID_KEY = new Uint8Array(32).fill(0x3c);
/** The page kind is the caller's (src/ops has no stray kind yet); any kind does here. */
const PAGE_KIND: AlertKind = "halt";
/**
 * A synthetic resume token: a BSON { _data } of hex, holding no document key.
 * A real token embeds the key of the group's last event (an ObjectId as
 * plain hex), so the value-free checks below prove every column but the
 * token's content (src/reverse/stray/schema.ts).
 */
const TOKEN = BSON.serialize({ _data: "8266F00000000000012B0429296E1404" });
const ID_D = "65d0000000000000000000d4";
const OTHER_NS = "gogocash.other_accounts";
const NAMESPACES = [{ mirror: ACCOUNTS_SPEC, paths: ACCOUNTS_PATHS }];
const MINUTE = 60;
const DAY = 24 * 60 * MINUTE;

const hasher = createPathsHasher(SYNTHETIC_KEY);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const sorted = (list: readonly string[]) => [...list].sort();
const ALL_GROUPS = ["core", "profile", "links"];
const ALL_PATHS = sorted(ALL_GROUPS.flatMap((group) => ACCOUNTS_PATHS[group]!));

interface Detected {
  readonly detector: StrayDetector;
  readonly pages: Alert[];
  readonly lines: string[];
}

function detectorFor(mode: StrayMode): Detected {
  const pages: Alert[] = [];
  const lines: string[] = [];
  const detector = createStrayDetector({
    namespaces: NAMESPACES,
    mode,
    idKey: ID_KEY,
    pager: {
      sink: {
        send: async (alert) => {
          pages.push(alert);
        },
      },
      kind: PAGE_KIND,
    },
    report: (line) => lines.push(line),
  });
  return { detector, pages, lines };
}

/** A document of `id`: Mongo-owned core fields and the profile, as Mongo would hold it after a write. */
function accountDoc(id: string, name: string, tier = "gold"): Map<string, unknown> {
  return new Map<string, unknown>([
    ["_id", oid(id)],
    ["tier", tier],
    ["balance", Decimal128.fromString("1.50")],
    ["displayName", name],
    ["email", `${name.toLowerCase().replaceAll(" ", ".")}@example.invalid`],
    ["links", ["https://example.invalid/a"]],
  ]);
}

const postImage = (doc: Map<string, unknown>): EchoSource => ({ kind: "post-image", bytes: BSON.serialize(doc) });
const DELETED: EchoSource = { kind: "delete" };

/**
 * The consumer's write of `doc` (null: a delete) over `groups` ("all": a
 * whole-document replace of every group), recorded write-ahead the way the
 * consumer records it: one intent per group, hashed from projectOp's op.
 */
async function writeAhead(sql: SqlClient, id: string, doc: Map<string, unknown> | null, groups: readonly string[] | "all"): Promise<void> {
  const names = groups === "all" ? ALL_GROUPS : groups;
  const op = projectOp({
    ns: ACCOUNTS_NS,
    key: oid(id),
    bytes: doc === null ? null : BSON.serialize(doc),
    paths: doc === null ? [] : groups === "all" ? "all" : names.flatMap((group) => ACCOUNTS_PATHS[group]!),
  });
  await recordIntent(
    sql,
    names.map((group) => ({
      ns: ACCOUNTS_NS,
      docId: id,
      group,
      hash: hasher.hash({ ns: ACCOUNTS_NS, docId: id, group, paths: ACCOUNTS_PATHS[group]! }, { kind: "op", op }),
    })),
  );
}

const eventOf = (docId: string, op: ChangeOp | null, paths: readonly string[], ns = ACCOUNTS_NS): StrayEvent => ({
  ns,
  docId,
  op,
  token: TOKEN,
  paths,
});

/** One forward event through the detector, inside a transaction, as the forward group's sink will call it. */
function inspect(sql: SqlClient, { detector }: Detected, event: StrayEvent, source: EchoSource): Promise<StrayVerdict> {
  return sql.transaction((tx) =>
    detector.inspect(tx, event, async (group, paths) => {
      const hash = hasher.hash({ ns: event.ns, docId: event.docId, group, paths }, source);
      return (await matchEcho(tx, { ns: event.ns, docId: event.docId, group, hash })).matched;
    }),
  );
}

interface StrayRow extends Record<string, unknown> {
  readonly seq: bigint;
  readonly ns: string;
  readonly id_hmac: string;
  readonly token: string | null;
  readonly paths: readonly string[];
  readonly kind: string;
  readonly mode: string;
  readonly paged: boolean;
}

/** Every stray_writes row, in order, the bytes as hex. */
async function strayRows(sql: SqlQueryable): Promise<StrayRow[]> {
  const { rows } = await sql.query<StrayRow>(
    `SELECT seq, ns, encode(id_hmac, 'hex') AS id_hmac, encode(token, 'hex') AS token, paths, kind, mode,
            paged_at IS NOT NULL AS paged
     FROM sync.stray_writes ORDER BY seq`,
  );
  return [...rows];
}

/** Every column of every stray_writes row as text: what a reader of the table can see. */
async function strayText(sql: SqlQueryable): Promise<string> {
  const { rows } = await sql.query(
    `SELECT seq::text, ns, encode(id_hmac, 'escape') AS id_escaped, encode(id_hmac, 'hex') AS id_hex,
            encode(token, 'escape') AS token_escaped, encode(token, 'hex') AS token_hex, paths::text, kind, mode,
            detected_at::text, paged_at::text
     FROM sync.stray_writes ORDER BY seq`,
  );
  return JSON.stringify(rows);
}

/** `[kind, docId hash, paths]` per row: what a row says, without its times. */
const summary = (rows: readonly StrayRow[]) => rows.map((row) => [row.kind, row.id_hmac, [...row.paths]]);

const idHmac = (docId: string, ns = ACCOUNTS_NS) => hex(createStrayIdHasher(ID_KEY).hash(ns, docId));

/** Moves every ledger row of `docId` `seconds` into the past, as the harness user. */
async function ageWrites(sql: SqlQueryable, docId: string, seconds: number): Promise<void> {
  await sql.query("UPDATE sync.mirror_writes SET written_at = now() - make_interval(secs => $1::int) WHERE doc_id = $2::text", [
    seconds,
    docId,
  ]);
}

/** Moves one stray_writes row's detected_at `seconds` into the past, as the harness user. */
async function ageStray(sql: SqlQueryable, seq: bigint, seconds: number): Promise<void> {
  await sql.query("UPDATE sync.stray_writes SET detected_at = now() - make_interval(secs => $1::int) WHERE seq = $2::int8", [seconds, seq]);
}

function rejectsSql(promise: Promise<unknown>, sqlState: string): Promise<void> {
  return assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof SqlError, `expected a SqlError ${sqlState}, got ${String(error)}`);
    assert.equal(error.sqlState, sqlState);
    assertValueFree(error);
    return true;
  });
}

function rejectsStray(promise: Promise<unknown>, code: string): Promise<void> {
  return assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof StrayError, `expected a StrayError ${code}, got ${String(error)}`);
    assert.equal(error.code, code);
    assertValueFree(error);
    return true;
  });
}

/** Neither the planted value nor a raw document key is in `text`. */
function assertNoValue(text: string, where: string): void {
  assertNoPlanted(text, where);
  for (const id of [ID_A, ID_B, ID_C, ID_D]) assert.ok(!text.includes(id), `${where} holds a document key`);
}

async function withDb(makeSql: MakeStraySql, fn: (h: StrayHarness) => Promise<void>): Promise<void> {
  const harness = await makeSql();
  try {
    await applyReverseSchema(harness.sql);
    await applyMirrorWritesSchema(harness.sql);
    await applyStrayWritesSchema(harness.sql);
    await fn(harness);
  } finally {
    await harness.close();
  }
}

// ------------------------------------------------------------------ suite

export function reverseStraySuite(makeSql: MakeStraySql, label: string): void {
  test(`${label}: the schema applies twice; its columns, value-free CHECKs, stamp trigger and fixed-window functions; PUBLIC gets nothing`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await applyStrayWritesSchema(sql);
      const { rows: columns } = await sql.query<{ name: string }>(
        `SELECT attname::text AS name FROM pg_catalog.pg_attribute
         WHERE attrelid = 'sync.stray_writes'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`,
      );
      assert.deepEqual(
        columns.map((column) => column.name),
        ["seq", "ns", "id_hmac", "token", "paths", "kind", "mode", "detected_at", "paged_at"],
      );
      const { rows: grants } = await sql.query<Record<string, boolean>>(
        `SELECT has_table_privilege('public', 'sync.stray_writes', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') AS tbl,
                has_function_privilege('public', 'sync.stray_writes_take_unpaged(integer)', 'EXECUTE') AS take_unpaged,
                has_function_privilege('public', 'sync.stray_writes_purge()', 'EXECUTE') AS purge,
                has_function_privilege('public', 'sync.stray_writes_count(text, text[], timestamptz)', 'EXECUTE') AS count,
                has_function_privilege('public', 'sync.stray_writes_stamp()', 'EXECUTE') AS stamp`,
      );
      assert.deepEqual({ ...grants[0] }, { tbl: false, take_unpaged: false, purge: false, count: false, stamp: false });
      const { rows: functions } = await sql.query<{ name: string; definer: boolean; config: string[] | null }>(
        `SELECT proname::text AS name, prosecdef AS definer, proconfig AS config FROM pg_catalog.pg_proc
         WHERE pronamespace = 'sync'::regnamespace AND proname LIKE 'stray\\_writes\\_%' ORDER BY proname`,
      );
      const pinned = ["search_path=pg_catalog, pg_temp"];
      assert.deepEqual(
        functions.map((fn) => [fn.name, fn.definer, fn.config]),
        [
          ["stray_writes_count", true, pinned],
          ["stray_writes_purge", true, pinned],
          ["stray_writes_stamp", false, pinned],
          ["stray_writes_take_unpaged", true, pinned],
        ],
      );

      // Each column holds a value-free shape, so free text cannot be stored
      // even by a direct INSERT.
      const id = hex(new Uint8Array(32).fill(1));
      const token = hex(TOKEN);
      const insert = (ns: string, idHex: string, tokenHex: string | null, paths: readonly string[], kind: string, mode: string) =>
        sql.query(
          `INSERT INTO sync.stray_writes (ns, id_hmac, token, paths, kind, mode)
           VALUES ($1, decode($2, 'hex'), decode($3, 'hex'), $4::text[], $5, $6)`,
          [ns, idHex, tokenHex, paths, kind, mode],
        );
      const insertPaths = (pathsSql: string) =>
        sql.query(
          `INSERT INTO sync.stray_writes (ns, id_hmac, token, paths, kind, mode)
           VALUES ($1, decode($2, 'hex'), decode($3, 'hex'), ${pathsSql}, 'stray', 'per-group')`,
          [ACCOUNTS_NS, id, token],
        );
      await insert(ACCOUNTS_NS, id, token, ["displayName", "$undeclared"], "stray", "per-group");
      await insert(ACCOUNTS_NS, id, null, [], "lost-reverse-write", "whole-store");
      await rejectsSql(insert("not a namespace", id, token, ["tier"], "stray", "per-group"), "23514");
      for (const paths of [[PLANTED], ["has space"], ["a,b"], ["tier", ""], ["$other"], ["x".repeat(65)], []]) {
        await rejectsSql(insert(ACCOUNTS_NS, id, token, paths, "stray", "per-group"), "23514");
      }
      await rejectsSql(insertPaths("ARRAY['tier', NULL]::text[]"), "23514");
      await rejectsSql(insertPaths("ARRAY[ARRAY['tier'], ARRAY['score']]::text[]"), "23514");
      await rejectsSql(insert(ACCOUNTS_NS, id, token, ["tier"], "report", "per-group"), "23514");
      await rejectsSql(insert(ACCOUNTS_NS, id, token, ["tier"], "stray", "enforce"), "23514");
      await rejectsSql(insert(ACCOUNTS_NS, id.slice(2), token, ["tier"], "stray", "per-group"), "23514");
      await rejectsSql(insert(ACCOUNTS_NS, id, null, ["tier"], "stray", "per-group"), "23514");
      await rejectsSql(insert(ACCOUNTS_NS, id, token, [], "lost-reverse-write", "per-group"), "23514");
      await rejectsSql(insert(ACCOUNTS_NS, id, "00000000", ["tier"], "stray", "per-group"), "23514");
      // The token must be one BSON frame: its length prefix equal to its
      // length and a final NUL. Free text is refused, and so is a prefix no
      // 16 KiB token carries (a refusal, not an integer overflow).
      for (const bad of [hex(Buffer.from(PLANTED)), "0600000000", "0500000001", "0600000000ff", "ffffffff00"]) {
        await rejectsSql(insert(ACCOUNTS_NS, id, bad, ["tier"], "stray", "per-group"), "23514");
      }
      // The CHECK proves the frame, not its content: a BSON document holding
      // chosen text is accepted, as a real token holding a document key is.
      await insert(ACCOUNTS_NS, id, hex(BSON.serialize({ _data: "synthetic" })), ["tier"], "stray", "per-group");
      assert.equal((await strayRows(sql)).length, 3);

      // An INSERT that names detected_at or paged_at gets now() and NULL: no
      // writer chooses when its row was found or marks it paged.
      await sql.query(
        `INSERT INTO sync.stray_writes (ns, id_hmac, token, paths, kind, mode, detected_at, paged_at)
         VALUES ($1, decode($2, 'hex'), decode($3, 'hex'), ARRAY['tier'], 'stray', 'per-group', now() - interval '40 days', now())`,
        [ACCOUNTS_NS, id, token],
      );
      const { rows: stamped } = await sql.query<{ fresh: boolean; unpaged: boolean }>(
        `SELECT detected_at > now() - interval '1 minute' AS fresh, paged_at IS NULL AS unpaged
         FROM sync.stray_writes ORDER BY seq DESC LIMIT 1`,
      );
      assert.deepEqual({ ...stamped[0] }, { fresh: true, unpaged: true });
    });
  });

  test(`${label}: a stray script write on a PG-owned path of a split document is recorded value-free and pages exactly once`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      // Split: profile and core (which holds the extras) are PG-owned, links is Mongo's.
      await setOwners(sql, { core: "pg", profile: "pg" });
      const detected = detectorFor("per-group");
      const { detector, pages, lines } = detected;

      // A script sets two profile fields on a split document; no reverse
      // write explains it. The value lands in the post-image.
      const image = accountDoc(ID_A, "Synthetic A");
      image.set("displayName", PLANTED);
      image.set("email", PLANTED);
      assert.deepEqual(await inspect(sql, detected, eventOf(ID_A, "update", ["email", "displayName", "links"]), postImage(image)), {
        kind: "stray",
        groups: ["profile"],
        paths: ["displayName", "email"],
      });
      const rows = await strayRows(sql);
      assert.deepEqual(
        rows.map(({ seq: _seq, ...row }) => ({ ...row, paths: [...row.paths] })),
        [
          {
            ns: ACCOUNTS_NS,
            id_hmac: idHmac(ID_A),
            token: hex(TOKEN),
            paths: ["displayName", "email"],
            kind: "stray",
            mode: "per-group",
            paged: false,
          },
        ],
      );

      // One page, once.
      assert.deepEqual(await detector.sendPages(sql), { rows: 1, pages: 1 });
      assert.deepEqual(pages, [{ kind: PAGE_KIND, code: "reverse.stray-write", ns: ACCOUNTS_NS }]);
      assert.deepEqual(await detector.sendPages(sql), { rows: 0, pages: 0 });
      assert.equal(pages.length, 1);
      assert.equal((await strayRows(sql))[0]!.paged, true);

      // The same document's update of a Mongo-owned field only is not a stray.
      assert.deepEqual(await inspect(sql, detected, eventOf(ID_A, "update", ["links"]), postImage(image)), { kind: "not-pg-owned" });
      // A script adds a field whose name is itself a value: an undeclared
      // field, so the extras group's; the row names it only as $undeclared.
      const named = accountDoc(ID_B, "Synthetic B");
      named.set(PLANTED, 1);
      assert.deepEqual(await inspect(sql, detected, eventOf(ID_B, "update", [PLANTED]), postImage(named)), {
        kind: "stray",
        groups: ["core"],
        paths: ["$undeclared"],
      });
      assert.deepEqual(await detector.sendPages(sql), { rows: 1, pages: 1 });
      assert.equal(pages.length, 2);

      // Value-free: the rows, the pages and every report line hold neither
      // the planted value nor a document key (a row keeps a keyed HMAC).
      assert.ok(lines.length > 0);
      assertNoValue(await strayText(sql), "a stray row");
      assertNoValue(JSON.stringify(pages), "a page");
      assertNoValue(lines.join("\n"), "a report line");

      // A refusal before any statement carries no value either.
      await rejectsStray(inspect(sql, detected, eventOf(PLANTED, "update", ["displayName"]), postImage(image)), "event-invalid");
      assert.equal((await strayRows(sql)).length, 2);
    });
  });

  test(`${label}: an echo is never a stray: the echo race (V1, V2 before V1's echo), an upsert, a delete and a Mongo-owned update`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await setOwners(sql, { profile: "pg" });
      const detected = detectorFor("per-group");
      const { detector, pages } = detected;

      // V1, then V2, written by the consumer before V1's echo arrives. Each
      // echo matches its own write; V1's arrives while Postgres already holds V2.
      const v1 = accountDoc(ID_A, "Synthetic V1");
      const v2 = accountDoc(ID_A, "Synthetic V2");
      await writeAhead(sql, ID_A, v1, ["profile"]);
      await writeAhead(sql, ID_A, v2, ["profile"]);
      for (const doc of [v1, v2]) {
        assert.deepEqual(await inspect(sql, detected, eventOf(ID_A, "update", ["displayName", "email"]), postImage(doc)), {
          kind: "echo",
          groups: ["profile"],
        });
      }

      // A PG-native insert reaches Mongo as an upsert: an insert event whose
      // image matches what Postgres holds (no difference to report).
      const created = new Map(
        [...accountDoc(ID_B, "Synthetic B")].filter(([name]) => name === "_id" || ACCOUNTS_PATHS.profile!.includes(name)),
      );
      await writeAhead(sql, ID_B, created, ["profile"]);
      assert.deepEqual(await inspect(sql, detected, eventOf(ID_B, "insert", []), postImage(created)), {
        kind: "echo",
        groups: ["profile"],
      });

      // A Postgres delete reaches Mongo as deleteOne.
      await writeAhead(sql, ID_C, null, ["profile"]);
      assert.deepEqual(await inspect(sql, detected, eventOf(ID_C, "delete", ACCOUNTS_PATHS.profile!), DELETED), {
        kind: "echo",
        groups: ["profile"],
      });

      // The app's own write of Mongo-owned fields matches nothing and is no stray.
      assert.deepEqual(await inspect(sql, detected, eventOf(ID_D, "update", ["tier", "balance"]), postImage(accountDoc(ID_D, "D"))), {
        kind: "not-pg-owned",
      });

      // Nothing stray, nothing lost, nothing paged.
      assert.deepEqual(await strayRows(sql), []);
      for (const id of [ID_A, ID_B, ID_C]) await ageWrites(sql, id, 2 * MINUTE);
      assert.equal(await detector.recordLost(sql), 0);
      assert.deepEqual(await detector.sendPages(sql), { rows: 0, pages: 0 });
      assert.deepEqual(pages, []);
    });
  });

  test(`${label}: a lost reverse write is recorded once and pages once; a rolled-back scan records it again; one page per namespace`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await setOwners(sql, { profile: "pg" });
      const { detector, pages, lines } = detectorFor("per-group");

      // A write the consumer recorded whose echo never came.
      await writeAhead(sql, ID_A, accountDoc(ID_A, "Synthetic A"), ["profile"]);
      await ageWrites(sql, ID_A, 30);
      assert.equal(await detector.recordLost(sql), 0, "not lost before 60 s");
      await ageWrites(sql, ID_A, 61);
      assert.equal(await detector.recordLost(sql), 1);
      assert.equal(await detector.recordLost(sql), 0, "a lost write is recorded once");
      assert.deepEqual(summary(await strayRows(sql)), [["lost-reverse-write", idHmac(ID_A), ACCOUNTS_PATHS.profile]]);
      const [lost] = await strayRows(sql);
      assert.deepEqual([lost!.token, lost!.mode, lost!.paged], [null, "per-group", false]);
      assert.deepEqual(await detector.sendPages(sql), { rows: 1, pages: 1 });
      assert.deepEqual(await detector.sendPages(sql), { rows: 0, pages: 0 });
      assert.deepEqual(pages, [{ kind: PAGE_KIND, code: "reverse.lost-write", ns: ACCOUNTS_NS }]);

      // A scan whose transaction rolls back (its INSERT failed) leaves the
      // write unreported, and the next scan records it.
      await writeAhead(sql, ID_B, accountDoc(ID_B, "Synthetic B"), ["profile"]);
      await ageWrites(sql, ID_B, 61);
      const failing: SqlClient = {
        query: (text, params) => sql.query(text, params),
        transaction: (fn) =>
          sql.transaction((tx) =>
            fn({
              query: (text, params) =>
                text.includes("INSERT INTO sync.stray_writes")
                  ? Promise.reject(new Error("synthetic insert failure"))
                  : tx.query(text, params),
            }),
          ),
      };
      await assert.rejects(detector.recordLost(failing), /synthetic insert failure/);
      assert.equal((await strayRows(sql)).length, 1);
      assert.equal(await detector.recordLost(sql), 1);

      // Two more in this namespace and one in a namespace the detector has no
      // spec for (recorded with no paths): one page per namespace and code.
      await writeAhead(sql, ID_C, accountDoc(ID_C, "Synthetic C"), ["profile"]);
      await recordIntent(sql, [{ ns: OTHER_NS, docId: ID_D, group: "profile", hash: new Uint8Array(32).fill(7) }]);
      for (const id of [ID_C, ID_D]) await ageWrites(sql, id, 2 * MINUTE);
      assert.equal(await detector.recordLost(sql), 2);
      assert.deepEqual(summary(await strayRows(sql)).slice(1), [
        ["lost-reverse-write", idHmac(ID_B), ACCOUNTS_PATHS.profile],
        ["lost-reverse-write", idHmac(ID_C), ACCOUNTS_PATHS.profile],
        ["lost-reverse-write", idHmac(ID_D, OTHER_NS), []],
      ]);
      assert.deepEqual(await detector.sendPages(sql), { rows: 3, pages: 2 });
      assert.deepEqual(pages.slice(1), [
        { kind: PAGE_KIND, code: "reverse.lost-write", ns: ACCOUNTS_NS },
        { kind: PAGE_KIND, code: "reverse.lost-write", ns: OTHER_NS },
      ]);
      assertNoValue(lines.join("\n"), "a report line");
      for (const limit of [0, -1, 1.5, 10_001, Number.NaN]) {
        await rejectsStray(detector.recordLost(sql, { limit }), "limit-invalid");
        await rejectsStray(detector.sendPages(sql, { limit }), "limit-invalid");
      }
    });
  });

  test(`${label}: a page the sink throws on rolls the scan back and pages again next time; with no pager the report line is the notice`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await setOwners(sql, { profile: "pg" });
      const lines: string[] = [];
      const sent: Alert[] = [];
      let refuse = true;
      const detector = createStrayDetector({
        namespaces: NAMESPACES,
        mode: "per-group",
        idKey: ID_KEY,
        pager: {
          sink: {
            // A sink that breaks AlertSink's never-rejects contract, with a
            // value in its error that must not travel on.
            send: async (alert) => {
              if (refuse) throw new Error(`synthetic sink failure ${PLANTED}`);
              sent.push(alert);
            },
          },
          kind: PAGE_KIND,
        },
        report: (line) => lines.push(line),
      });
      const detected = { detector, pages: sent, lines };
      const stray = (d: Detected, id: string) =>
        inspect(sql, d, eventOf(id, "update", ["displayName"]), postImage(accountDoc(id, "Synthetic stray")));

      // The throw rolls the scan back: the row is still unpaged, so purge
      // cannot take it, and the next scan pages it.
      await stray(detected, ID_A);
      await rejectsStray(detector.sendPages(sql), "page-failed");
      assert.deepEqual(
        (await strayRows(sql)).map((row) => row.paged),
        [false],
      );
      refuse = false;
      assert.deepEqual(await detector.sendPages(sql), { rows: 1, pages: 1 });
      assert.deepEqual(sent, [{ kind: PAGE_KIND, code: "reverse.stray-write", ns: ACCOUNTS_NS }]);

      // No pager: the report line is the only notice, and the rows count as
      // paged, so the 30-day purge applies to them.
      const silent: Detected = {
        detector: createStrayDetector({ namespaces: NAMESPACES, mode: "per-group", idKey: ID_KEY, report: (line) => lines.push(line) }),
        pages: [],
        lines,
      };
      await stray(silent, ID_B);
      assert.deepEqual(await silent.detector.sendPages(sql), { rows: 1, pages: 0 });
      assert.match(lines.at(-1)!, /no pager configured/);
      assert.deepEqual(
        (await strayRows(sql)).map((row) => row.paged),
        [true, true],
      );
      assertNoValue(lines.join("\n"), "a report line");
    });
  });

  test(`${label}: purge deletes paged rows older than 30 days and keeps younger or unpaged ones`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await setOwners(sql, { profile: "pg" });
      const detected = detectorFor("per-group");
      const { detector } = detected;
      const stray = (id: string) =>
        inspect(sql, detected, eventOf(id, "update", ["displayName"]), postImage(accountDoc(id, "Synthetic stray")));

      await stray(ID_A);
      await stray(ID_B);
      await detector.sendPages(sql);
      await stray(ID_C);
      await stray(ID_D);
      const [a, b, c] = (await strayRows(sql)).map((row) => row.seq);
      await ageStray(sql, a!, 31 * DAY);
      await ageStray(sql, b!, 29 * DAY);
      // Older than 30 days but never paged (the pager scan was not running):
      // kept until it pages, so no stray is purged unreported.
      await ageStray(sql, c!, 31 * DAY);

      assert.equal(await detector.purge(sql), 1);
      assert.deepEqual(
        (await strayRows(sql)).map((row) => [row.id_hmac, row.paged]),
        [
          [idHmac(ID_B), true],
          [idHmac(ID_C), false],
          [idHmac(ID_D), false],
        ],
      );
      assert.equal(await detector.purge(sql), 0);
      assert.deepEqual(await detector.sendPages(sql), { rows: 2, pages: 1 });
      assert.equal(await detector.purge(sql), 1);
      assert.deepEqual(
        (await strayRows(sql)).map((row) => row.id_hmac),
        [idHmac(ID_B), idHmac(ID_D)],
      );

      // The edge, on one transaction's clock: 30 days less 1 s is kept, 30 days and 1 s is not.
      const [keep, drop] = (await strayRows(sql)).map((row) => row.seq);
      const purged = await sql.transaction(async (tx) => {
        await ageStray(tx, keep!, 30 * DAY - 1);
        await ageStray(tx, drop!, 30 * DAY + 1);
        return detector.purge(tx);
      });
      assert.equal(purged, 1);
      assert.deepEqual(
        (await strayRows(sql)).map((row) => row.seq),
        [keep],
      );
    });
  });

  test(`${label}: Route B whole-store mode: any write the mirror did not produce is a stray, an identical rewrite included`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await setOwners(sql, { core: "pg", profile: "pg", links: "pg" });
      const whole = detectorFor("whole-store");
      const perGroup = detectorFor("per-group");

      // The consumer's replaces (every group PG-owned), V1 then V2 before
      // V1's echo: each echo matches every group of its own write.
      const v1 = accountDoc(ID_A, "Synthetic A", "silver");
      const v2 = accountDoc(ID_A, "Synthetic A", "gold");
      await writeAhead(sql, ID_A, v1, "all");
      await writeAhead(sql, ID_A, v2, "all");
      assert.deepEqual(await inspect(sql, whole, eventOf(ID_A, "replace", ["tier"]), postImage(v1)), { kind: "echo", groups: ALL_GROUPS });
      assert.deepEqual(await inspect(sql, whole, eventOf(ID_A, "replace", []), postImage(v2)), { kind: "echo", groups: ALL_GROUPS });

      // A script rewrites the document exactly as Postgres holds it: no
      // PG-owned path differs, so per-group mode lets it pass; Route B flags it.
      assert.deepEqual(await inspect(sql, perGroup, eventOf(ID_A, "replace", []), postImage(v2)), { kind: "not-pg-owned" });
      assert.deepEqual(await inspect(sql, whole, eventOf(ID_A, "replace", []), postImage(v2)), {
        kind: "stray",
        groups: ALL_GROUPS,
        paths: ALL_PATHS,
      });
      // A script's update of one field, and a delete the mirror did not write.
      const changed = accountDoc(ID_A, "Synthetic A", "platinum");
      assert.deepEqual(await inspect(sql, whole, eventOf(ID_A, "update", ["tier"]), postImage(changed)), {
        kind: "stray",
        groups: ["core"],
        paths: ["tier"],
      });
      assert.deepEqual(await inspect(sql, whole, eventOf(ID_B, "delete", []), DELETED), {
        kind: "stray",
        groups: ALL_GROUPS,
        paths: ALL_PATHS,
      });
      assert.deepEqual(
        (await strayRows(sql)).map((row) => [row.mode, row.id_hmac, [...row.paths]]),
        [
          ["whole-store", idHmac(ID_A), ALL_PATHS],
          ["whole-store", idHmac(ID_A), ["tier"]],
          ["whole-store", idHmac(ID_B), ALL_PATHS],
        ],
      );
      assert.deepEqual(await whole.detector.sendPages(sql), { rows: 3, pages: 1 });
      assert.deepEqual(whole.pages, [{ kind: PAGE_KIND, code: "reverse.stray-write", ns: ACCOUNTS_NS }]);

      // Route B moves the whole store: a namespace only partly PG-owned
      // contradicts the mode and fails closed (the forward group halts).
      await setOwners(sql, { links: "mongo" });
      await rejectsStray(inspect(sql, whole, eventOf(ID_A, "update", ["tier"]), postImage(changed)), "ownership-partial");
      // Before the cutover nothing is PG-owned, and nothing is a stray.
      await setOwners(sql, { core: "mongo", profile: "mongo" });
      assert.deepEqual(await inspect(sql, whole, eventOf(ID_A, "update", ["tier"]), postImage(changed)), { kind: "not-pg-owned" });
      assert.equal((await strayRows(sql)).length, 3);
    });
  });

  test(`${label}: the exit counter counts the strays on a group's paths over the soak window, inside the 30-day retention`, async () => {
    await withDb(makeSql, async ({ sql }) => {
      await setOwners(sql, { core: "pg", profile: "pg" });
      const detected = detectorFor("per-group");
      const { detector } = detected;
      const image = accountDoc(ID_A, "Synthetic stray");
      await inspect(sql, detected, eventOf(ID_A, "update", ["displayName"]), postImage(image));
      await inspect(sql, detected, eventOf(ID_B, "update", ["tier"]), postImage(image));
      // An undeclared field belongs to core, the group holding the extras.
      await inspect(sql, detected, eventOf(ID_C, "update", ["nickname"]), postImage(image));
      // A lost write is not a stray and is not counted.
      await writeAhead(sql, ID_D, accountDoc(ID_D, "Synthetic D"), ["profile"]);
      await ageWrites(sql, ID_D, 2 * MINUTE);
      assert.equal(await detector.recordLost(sql), 1);
      assert.deepEqual(
        (await strayRows(sql)).map((row) => [row.kind, [...row.paths]]),
        [
          ["stray", ["displayName"]],
          ["stray", ["tier"]],
          ["stray", ["$undeclared"]],
          ["lost-reverse-write", ACCOUNTS_PATHS.profile],
        ],
      );

      const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);
      const count = (group: string, since: Date) => detector.exitCount(sql, { ns: ACCOUNTS_NS, group, since });
      assert.equal(await count("profile", ago(10 * MINUTE)), 1);
      assert.equal(await count("core", ago(10 * MINUTE)), 2);
      assert.equal(await count("links", ago(10 * MINUTE)), 0);
      assert.equal(await count("profile", new Date(Date.now() + 10 * MINUTE * 1000)), 0);

      // A stray found before the window does not count.
      await ageStray(sql, (await strayRows(sql))[0]!.seq, 2 * 60 * MINUTE);
      assert.equal(await count("profile", ago(60 * MINUTE)), 0);
      assert.equal(await count("profile", ago(3 * 60 * MINUTE)), 1);

      // A window that starts before the 30-day retention could miss purged
      // rows, so it is refused rather than counted.
      assert.equal(await count("profile", ago(29 * DAY)), 1);
      await rejectsSql(count("profile", ago(31 * DAY)), "22023");
      await rejectsStray(count("ghost", ago(MINUTE)), "group-unknown");
      await rejectsStray(detector.exitCount(sql, { ns: OTHER_NS, group: "profile", since: ago(MINUTE) }), "ns-unconfigured");
      await rejectsStray(count("profile", new Date(Number.NaN)), "since-invalid");
    });
  });

  test(`${label}: grants: bridge_rw can only INSERT stray_writes, and can neither read a row back nor choose its times`, async () => {
    await withDb(makeSql, async ({ sql, roles }) => {
      const forward = quoteIdent(roles.forward);
      await sql.query(`CREATE ROLE ${forward} NOLOGIN`);
      await sql.query(`GRANT USAGE ON SCHEMA sync TO ${forward}`);
      // What src/flip/grants.ts gives bridge_rw on these tables, plus EXECUTE
      // on the ledger's lost scan and on this table's pager scan and purge.
      await sql.query(`GRANT SELECT ON sync.ownership TO ${forward}`);
      await sql.query(`GRANT SELECT, UPDATE (echoed_at) ON sync.mirror_writes TO ${forward}`);
      await sql.query(`GRANT INSERT ON sync.stray_writes TO ${forward}`);
      await sql.query(
        `GRANT EXECUTE ON FUNCTION sync.mirror_writes_take_lost(integer), sync.stray_writes_take_unpaged(integer), sync.stray_writes_purge() TO ${forward}`,
      );

      const { rows } = await sql.query<Record<string, boolean>>(
        `SELECT
           has_table_privilege($1, 'sync.stray_writes', 'INSERT') AS insert,
           has_any_column_privilege($1, 'sync.stray_writes', 'SELECT') AS select,
           has_any_column_privilege($1, 'sync.stray_writes', 'UPDATE') AS update,
           has_table_privilege($1, 'sync.stray_writes', 'DELETE') AS delete,
           has_table_privilege($1, 'sync.stray_writes', 'TRUNCATE') AS truncate,
           has_table_privilege($1, 'sync.stray_writes', 'REFERENCES, TRIGGER') AS other,
           has_function_privilege($1, 'sync.stray_writes_count(text, text[], timestamptz)', 'EXECUTE') AS count`,
        [roles.forward],
      );
      assert.deepEqual(
        { ...rows[0] },
        { insert: true, select: false, update: false, delete: false, truncate: false, other: false, count: false },
      );

      // Behaviour. One refusal per role switch: a failed statement makes
      // node-postgres discard its pooled connection, and the next statement
      // would run on a fresh one as the harness user.
      await setOwners(sql, { profile: "pg" });
      const detected = detectorFor("per-group");
      const { detector } = detected;
      const image = accountDoc(ID_A, "Synthetic stray");
      assert.equal(
        (await asRole(sql, roles.forward, () => inspect(sql, detected, eventOf(ID_A, "update", ["displayName"]), postImage(image)))).kind,
        "stray",
      );
      await writeAhead(sql, ID_B, accountDoc(ID_B, "Synthetic B"), ["profile"]);
      await ageWrites(sql, ID_B, 61);
      assert.equal(await asRole(sql, roles.forward, () => detector.recordLost(sql)), 1);
      assert.deepEqual(await asRole(sql, roles.forward, () => detector.sendPages(sql)), { rows: 2, pages: 2 });
      assert.equal(await asRole(sql, roles.forward, () => detector.purge(sql)), 0);
      await asRole(sql, roles.forward, () => rejectsSql(sql.query("SELECT 1 FROM sync.stray_writes"), "42501"));
      await asRole(sql, roles.forward, () => rejectsSql(sql.query("UPDATE sync.stray_writes SET paged_at = NULL"), "42501"));
      await asRole(sql, roles.forward, () => rejectsSql(sql.query("DELETE FROM sync.stray_writes"), "42501"));
      await asRole(sql, roles.forward, () => rejectsSql(sql.query("TRUNCATE sync.stray_writes"), "42501"));
      await asRole(sql, roles.forward, () =>
        rejectsSql(detector.exitCount(sql, { ns: ACCOUNTS_NS, group: "profile", since: new Date(Date.now() - 60_000) }), "42501"),
      );
      // A direct INSERT naming its own times is stamped: found now, unpaged.
      await asRole(sql, roles.forward, () =>
        sql.query(
          `INSERT INTO sync.stray_writes (ns, id_hmac, token, paths, kind, mode, detected_at, paged_at)
           VALUES ($1, decode($2, 'hex'), decode($3, 'hex'), ARRAY['tier'], 'stray', 'per-group', now() - interval '40 days', now())`,
          [ACCOUNTS_NS, idHmac(ID_C), hex(TOKEN)],
        ),
      );
      const { rows: after } = await sql.query<{ kind: string; paged: boolean; fresh: boolean }>(
        `SELECT kind, paged_at IS NOT NULL AS paged, detected_at > now() - interval '1 minute' AS fresh
         FROM sync.stray_writes ORDER BY seq`,
      );
      assert.deepEqual(
        after.map((row) => [row.kind, row.paged, row.fresh]),
        [
          ["stray", true, true],
          ["lost-reverse-write", true, true],
          ["stray", false, true],
        ],
      );
    });
  });
}
