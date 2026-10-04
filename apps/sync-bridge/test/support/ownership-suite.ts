// Forward ownership (#3016 F1, #3014; plan §7.1, §7.2, §8 and §8.1,
// ADR-0002), written once and run on two engines: PGlite in `npm test`
// (test/applier-ownership.test.ts) and a real postgres:17 in the pg tier
// (test/pg/applier-ownership.pg.test.ts). The rs0 tier
// (test/rs0/ownership.rs0.test.ts) reuses the set-up with real change events.
//
// The split namespace is commerce_carts, whose tables come from the D1
// emitter (emitContract with the domain resolveDomain picks), under a
// synthetic split spec with V1's capture triggers installed: status and the
// items child table are the groups a case flips to Postgres, totals the one a
// case pauses, and core holds the key, the extras and every other column. The
// spec is built from the live columns, so a column the emitter adds for a
// field joins that field's group and any other joins core.
//
// The kill walk at the end SIGKILLs a child (the test file itself, re-run
// with SYNC_BRIDGE_OWNERSHIP_CHILD) at every cut point of ./stages.ts in the
// groups around a flip back at T_rb. Every value is synthetic.

import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { BSON, Double, Int32, ObjectId } from "mongodb";

import { emitContract, quoteIdent, validateContract } from "../../../../packages/db/src/index.ts";
import { parseDomains, resolveDomain } from "../../../../packages/db/src/ddl/domains.ts";
import type { BridgeChange, BridgeFoldResult } from "../../src/capture/fold.ts";
import { createApplier, HaltError, type Applier, type ApplierHooks, type ApplyGroup } from "../../src/apply/applier.ts";
import {
  applyForwardPauseSchema,
  pauseForward,
  resumeForward,
  type OwnedEvent,
  type OwnedEventSink,
} from "../../src/apply/ownership.ts";
import { createTransformRegistry, type TransformRegistry } from "../../src/apply/transform-registry.ts";
import {
  installEnqueueTriggers,
  MIRROR_METADATA_COLUMNS,
  readTableColumns,
  type MirrorSpec,
} from "../../src/reverse/enqueue-trigger.ts";
import type { SqlClient, SqlQueryable } from "../../src/sql/client.ts";
import { Cuts, KILL_MISSED, parseStageSpec, stagedSql } from "./stages.ts";
import {
  checkpointOf,
  ct,
  deleteOf,
  deltaOf,
  groupOf,
  keyOf,
  prepareDatabase,
  statementsOf,
  tokenOf,
  upsertOf,
  NS as SIWE_NS,
  siweDoc,
  type MakeSql,
} from "./applier-suite.ts";

const ROOT = new URL("../../../../", import.meta.url);
const CONTRACTS = new URL("packages/db/contracts/code/", ROOT);

export const CART_NS = "gogocash.commerce_carts";
export const CART_TABLE = "commerce_carts";
export const ITEMS_TABLE = "commerce_carts__items";

export const ID_A = "65f0000000000000000000a1";
export const ID_B = "65f0000000000000000000b2";
const ID_C = "65f0000000000000000000c3";

function loadContract(name: string) {
  const checked = validateContract(JSON.parse(readFileSync(new URL(name, CONTRACTS), "utf8")));
  assert.ok(checked.ok, `${name} must validate`);
  return checked.contract;
}

const cartContract = loadContract("commerce_carts.json");
export const CART_SCHEMA = resolveDomain(
  cartContract,
  parseDomains(JSON.parse(readFileSync(new URL("packages/db/ddl/domains.json", ROOT), "utf8"))),
);
const CART = `${quoteIdent(CART_SCHEMA)}.${quoteIdent(CART_TABLE)}`;
const ITEMS = `${quoteIdent(CART_SCHEMA)}.${quoteIdent(ITEMS_TABLE)}`;

/** The fields of the groups a case flips or pauses; core holds every other column. */
const SPLIT: Readonly<Record<string, readonly string[]>> = {
  status: ["status"],
  totals: ["subtotal_amount"],
  items: ["items"],
};
export const ALL_GROUPS = ["core", "status", "totals", "items"] as const;

/** The synthetic split spec over the parent table's live columns. */
export function cartSpec(columns: readonly string[], ns = CART_NS): MirrorSpec {
  const reserved = new Set([...MIRROR_METADATA_COLUMNS, "_null_present"]);
  const groups = new Map<string, string[]>(ALL_GROUPS.map((group) => [group, []]));
  for (const column of columns) {
    if (reserved.has(column)) continue;
    const group =
      Object.entries(SPLIT).find(([, fields]) =>
        fields.some((field) => column === field || column.startsWith(`${field}_`)),
      )?.[0] ?? "core";
    groups.get(group)!.push(column);
  }
  const presence: Readonly<Record<string, readonly string[]>> = {
    core: ["__v", "createdAt", "currency", "updatedAt", "user_id"],
    status: ["status"],
    totals: ["subtotal_amount"],
    items: [],
  };
  return {
    ns,
    schema: CART_SCHEMA,
    table: CART_TABLE,
    groups: ALL_GROUPS.map((name) => ({ name, columns: groups.get(name)!, presenceNames: presence[name]! })),
    children: [{ table: ITEMS_TABLE, group: "items" }],
  };
}

/** The registry over siwenonces and commerce_carts, read once; the directory is gone before this returns. */
export function ownershipRegistry(): TransformRegistry {
  const contractsDir = mkdtempSync(join(tmpdir(), "sync-bridge-ownership-"));
  try {
    for (const name of ["siwenonces.json", "commerce_carts.json"]) {
      writeFileSync(join(contractsDir, name), readFileSync(new URL(name, CONTRACTS), "utf8"));
    }
    return createTransformRegistry({ contractsDir });
  } finally {
    rmSync(contractsDir, { recursive: true, force: true });
  }
}

/** The cart tables, sync.forward_pause and V1's capture for `ns`, after the applier suite's set-up; the spec. */
export async function prepareCartTables(sql: SqlClient, ns = CART_NS): Promise<MirrorSpec> {
  await sql.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(CART_SCHEMA)}`);
  for (const statement of statementsOf(emitContract(cartContract, { schema: CART_SCHEMA }).sql)) {
    await sql.query(statement);
  }
  await applyForwardPauseSchema(sql);
  const columns = await readTableColumns(sql, CART_SCHEMA, [CART_TABLE]);
  const spec = cartSpec(columns.get(CART_TABLE)!, ns);
  await installEnqueueTriggers(sql, spec);
  await sql.query(
    `CREATE TABLE IF NOT EXISTS public.owned_events (
       seq bigserial PRIMARY KEY, ns text NOT NULL, doc bytea NOT NULL, op text,
       paths text[] NOT NULL, groups text[] NOT NULL, token bytea NOT NULL)`,
  );
  return spec;
}

export async function prepareOwnership(sql: SqlClient): Promise<MirrorSpec> {
  await prepareDatabase(sql);
  return prepareCartTables(sql);
}

// ------------------------------------------------------------------ fixtures

export interface Cart {
  readonly currency?: string | null;
  readonly items?: readonly string[] | null;
  readonly status?: string | null;
  /** A number is written as an int32. */
  readonly subtotal?: number | Double | null;
  /** Every item's unit_amount. */
  readonly unitAmount?: Int32 | Double;
  readonly user?: string | null;
}

const DEFAULT_CART: Required<Cart> = {
  currency: "THB",
  items: ["first"],
  status: "open",
  subtotal: 300,
  unitAmount: new Int32(100),
  user: "user-1",
};

/**
 * A commerce_carts post-image in the emitted column order, so it needs no
 * envelope. A key set to undefined leaves the field out; null is an explicit
 * null.
 */
export function cartDoc(idHex: string, cart: Cart = {}): Uint8Array {
  const value = <K extends keyof Cart>(key: K) => (key in cart ? cart[key] : DEFAULT_CART[key]);
  const doc = new Map<string, unknown>([
    ["_id", new ObjectId(idHex)],
    ["__v", new Int32(0)],
    ["createdAt", new Date(1_759_000_000_123)],
  ]);
  const put = (name: string, field: unknown) => {
    if (field !== undefined) doc.set(name, field);
  };
  put("currency", value("currency"));
  const items = value("items");
  put(
    "items",
    items === null || items === undefined
      ? items
      : items.map((title) => ({ currency: "THB", quantity: new Int32(1), title, unit_amount: value("unitAmount") })),
  );
  put("status", value("status"));
  const subtotal = value("subtotal");
  put("subtotal_amount", typeof subtotal === "number" ? new Int32(subtotal) : subtotal);
  doc.set("updatedAt", new Date(1_759_000_000_124));
  put("user_id", value("user"));
  return new Uint8Array(BSON.serialize(doc));
}

export const cartUpsert = (idHex: string, cart: Cart = {}, ns = CART_NS): BridgeFoldResult =>
  upsertOf(ns, idHex, cartDoc(idHex, cart));

/** One CRUD change as the grouper keeps it before the fold. */
export function changeOf(
  op: BridgeChange["op"],
  idHex: string,
  postImage: Uint8Array | null,
  updateDescription: Uint8Array | null = null,
  ns = CART_NS,
): BridgeChange {
  return { op, ns, documentKey: keyOf(idHex), postImage, updateDescription };
}

// ------------------------------------------------------------------ reading

export interface CartRow {
  readonly status: string | null;
  readonly subtotal: string | null;
  readonly currency: string | null;
  readonly user: string | null;
  readonly itemsState: string | null;
  readonly nulls: readonly string[];
}

export async function cartOf(sql: SqlQueryable, idHex: string): Promise<CartRow | undefined> {
  const { rows } = await sql.query<Record<string, unknown>>(
    `SELECT status, subtotal_amount::text AS subtotal, currency, user_id, items_state, _null_present
     FROM ${CART} WHERE id = $1::text`,
    [idHex],
  );
  const row = rows[0];
  if (row === undefined) return undefined;
  return {
    status: row.status as string | null,
    subtotal: row.subtotal as string | null,
    currency: row.currency as string | null,
    user: row.user_id as string | null,
    itemsState: row.items_state as string | null,
    nulls: [...(row._null_present as string[])].sort(),
  };
}

/** The whole parent row as text, for unchanged-row assertions. */
async function cartText(sql: SqlQueryable, idHex: string): Promise<string | undefined> {
  const { rows } = await sql.query<{ row: string }>(`SELECT t::text AS row FROM ${CART} t WHERE id = $1::text`, [
    idHex,
  ]);
  return rows[0]?.row;
}

export async function itemsOf(sql: SqlQueryable, idHex: string): Promise<string[]> {
  const { rows } = await sql.query<{ title: string }>(
    `SELECT title FROM ${ITEMS} WHERE parent_id = $1::text ORDER BY ordinal`,
    [idHex],
  );
  return rows.map((row) => row.title);
}

export async function outboxOf(sql: SqlQueryable): Promise<string[]> {
  const { rows } = await sql.query<{ doc_id: string; field_group: string }>(
    "SELECT doc_id, field_group FROM sync.mirror_outbox ORDER BY seq",
  );
  return rows.map((row) => `${row.doc_id}/${row.field_group}`).sort();
}

export const clearOutbox = (sql: SqlQueryable) => sql.query("DELETE FROM sync.mirror_outbox");

export async function rawOf(sql: SqlQueryable, ns: string, idHex: string) {
  const { rows } = await sql.query<{ doc: Uint8Array; cluster_time: bigint }>(
    "SELECT doc, cluster_time FROM raw.docs WHERE ns = $1::text AND id = $2::bytea",
    [ns, keyOf(idHex)],
  );
  const row = rows[0];
  return row === undefined ? undefined : { doc: new Uint8Array(row.doc), ct: row.cluster_time };
}

async function count(sql: SqlQueryable, from: string): Promise<number> {
  const { rows } = await sql.query<{ n: bigint }>(`SELECT count(*) AS n FROM ${from}`);
  return Number(rows[0]!.n);
}

export async function setOwner(
  sql: SqlQueryable,
  group: string,
  owner: "mongo" | "pg",
  since: Uint8Array | null = null,
  ns = CART_NS,
): Promise<void> {
  await sql.query(
    `INSERT INTO sync.ownership (ns, field_group, owner, since_token) VALUES ($1::text, $2::text, $3::text, $4::bytea)
     ON CONFLICT (ns, field_group) DO UPDATE SET owner = EXCLUDED.owner, since_token = EXCLUDED.since_token`,
    [ns, group, owner, since],
  );
}

/** A sink that keeps every event, and one that inserts it in the group's transaction. */
export function memorySink(): { readonly sink: OwnedEventSink; readonly events: OwnedEvent[] } {
  const events: OwnedEvent[] = [];
  return {
    events,
    sink: {
      record: async (_tx, event) => {
        events.push(event);
      },
    },
  };
}

export const tableSink: OwnedEventSink = {
  record: async (tx, event) => {
    await tx.query(
      `INSERT INTO public.owned_events (ns, doc, op, paths, groups, token)
       VALUES ($1::text, $2::bytea, $3::text, $4::text[], $5::text[], $6::bytea)`,
      [event.ns, event.documentKey, event.op, event.paths, event.groups, event.token],
    );
  },
};

export async function ownedEventsOf(sql: SqlQueryable) {
  const { rows } = await sql.query<Record<string, unknown>>(
    "SELECT ns, doc, op, paths, groups, token FROM public.owned_events ORDER BY seq",
  );
  return rows.map((row) => ({
    ns: row.ns as string,
    doc: new Uint8Array(row.doc as Uint8Array),
    op: row.op as string | null,
    paths: row.paths as string[],
    groups: row.groups as string[],
    token: new Uint8Array(row.token as Uint8Array),
  }));
}

function isHalt(code: string, ns?: string | null) {
  return (error: unknown) => {
    assert.ok(error instanceof HaltError, `expected a HaltError, got ${String(error)}`);
    assert.equal(error.code, code);
    if (ns !== undefined) assert.equal(error.ns, ns);
    return true;
  };
}

/**
 * A resume token in the server's format: _data is a keystring whose first
 * value is the event's clusterTime (0x82, then seconds and increment, 8 bytes
 * big-endian). tokenOf's tokens are too short to carry one.
 */
function serverToken(at: { readonly t: number; readonly i: number }): Uint8Array {
  const hex = (n: number) => n.toString(16).padStart(8, "0").toUpperCase();
  return new Uint8Array(BSON.serialize({ _data: `82${hex(at.t)}${hex(at.i)}2B0229296E5A1004` }));
}

const RAW_VALUES = { promoteValues: false, promoteBuffers: false, promoteLongs: false, bsonRegExp: true } as const;

/** `doc` with `name` moved to the end and set to `value`. */
function trailing(doc: Uint8Array, name: string, value: unknown): Uint8Array {
  const fields = new Map(Object.entries(BSON.deserialize(doc, RAW_VALUES)));
  fields.delete(name);
  fields.set(name, value);
  return new Uint8Array(BSON.serialize(fields));
}

/** `doc` with a second `name` element at the end: Mongo stores a repeated name; D1 keeps the repeat in _extra_bson. */
function repeated(doc: Uint8Array, name: string, value: unknown): Uint8Array {
  const element = BSON.serialize({ [name]: value }).subarray(4, -1);
  const out = new Uint8Array(doc.length + element.length);
  out.set(doc.subarray(0, -1));
  out.set(element, doc.length - 1);
  new DataView(out.buffer).setInt32(0, out.length, true);
  return out;
}

/**
 * The cart's codec columns (the D2 codec's -0 flag beside the tagged
 * subtotal, and the envelope), present since #3026; ADD COLUMN IF NOT EXISTS
 * keeps a pre-#3026 table working. The split spec V1 builds from the live
 * columns, and the same spec with every codec column left out.
 */
async function cartCodecSpecs(sql: SqlClient): Promise<{ listed: MirrorSpec; unlisted: MirrorSpec }> {
  await sql.query(
    `ALTER TABLE ${CART} ADD COLUMN IF NOT EXISTS subtotal_amount_neg_zero boolean,
       ADD COLUMN IF NOT EXISTS _extra_bson bytea`,
  );
  const listed = cartSpec((await readTableColumns(sql, CART_SCHEMA, [CART_TABLE])).get(CART_TABLE)!);
  const codec = (column: string) => column === "_extra_bson" || /(_neg_zero|__subtype)$/.test(column);
  assert.deepEqual(
    listed.groups.map((group) => [group.name, group.columns.filter(codec)]),
    [["core", ["_extra_bson"]], ["status", []], ["totals", ["subtotal_amount_neg_zero"]], ["items", []]],
  );
  const groups = listed.groups.map((group) => ({ ...group, columns: group.columns.filter((c) => !codec(c)) }));
  return { listed, unlisted: { ...listed, groups } };
}

/** The cart's codec cells as stored: the -0 flag, and the envelope's hex. */
async function cartCodecOf(sql: SqlQueryable, idHex: string) {
  const { rows } = await sql.query<{ neg_zero: boolean | null; envelope: string | null }>(
    `SELECT subtotal_amount_neg_zero AS neg_zero, encode(_extra_bson, 'hex') AS envelope
     FROM ${CART} WHERE id = $1::text`,
    [idHex],
  );
  return { negZero: rows[0]!.neg_zero, envelope: rows[0]!.envelope };
}

/** What a sink event says, without the key and token bytes. */
const summary = (event: OwnedEvent) => ({ op: event.op, paths: [...event.paths], groups: [...event.groups] });

// --------------------------------------------------------------------- suite

export function ownershipSuite(makeSql: MakeSql, label: string): void {
  const withDb = (name: string, body: (sql: SqlClient, spec: MirrorSpec) => Promise<void>) =>
    test(`${label}: ${name}`, { timeout: 120_000 }, async () => {
      const harness = await makeSql();
      try {
        const spec = await prepareOwnership(harness.sql);
        await body(harness.sql, spec);
      } finally {
        await harness.close();
      }
    });

  const owned = (
    sql: SqlClient,
    spec: MirrorSpec,
    options: { sink?: OwnedEventSink; hooks?: ApplierHooks; registry?: TransformRegistry } = {},
  ): Applier =>
    createApplier({
      sql,
      registry: options.registry ?? ownershipRegistry(),
      ownership: { mirrors: [spec], ...(options.sink === undefined ? {} : { sink: options.sink }) },
      ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
    });

  /** Every row, raw doc and bookkeeping row a group can write, as text. */
  async function writtenState(sql: SqlQueryable) {
    const rows = async (text: string) => (await sql.query<{ row: string }>(text)).rows.map((row) => row.row);
    return {
      carts: await rows(`SELECT t::text AS row FROM ${CART} t ORDER BY id`),
      items: await rows(`SELECT t::text AS row FROM ${ITEMS} t ORDER BY parent_id, ordinal`),
      siwe: await rows("SELECT t::text AS row FROM identity.siwenonces t ORDER BY id"),
      raw: await rows("SELECT ns || ' ' || encode(id, 'hex') || ' ' || encode(sha256, 'hex') AS row FROM raw.docs ORDER BY ns, id"),
      deletes: await rows("SELECT ns || ' ' || encode(id, 'hex') AS row FROM sync.delete_log ORDER BY ns, id"),
      history: await rows("SELECT encode(resume_token, 'hex') AS row FROM sync.checkpoint_history ORDER BY seq"),
      outbox: await outboxOf(sql),
    };
  }

  const PLAIN_GROUPS: readonly ApplyGroup[] = [
    groupOf(ct(10), 1, [cartUpsert(ID_A), upsertOf(SIWE_NS, ID_B, siweDoc(ID_B, "n-b"))]),
    groupOf(ct(20), 2, [cartUpsert(ID_A, { status: "paid", items: ["first", "second"] }), cartUpsert(ID_B)]),
    groupOf(ct(30), 3, [deleteOf(CART_NS, ID_A)]),
  ];

  test(`${label}: with no ownership rows, the writes are exactly those of an applier without ownership`, { timeout: 120_000 }, async () => {
    const plain = await makeSql();
    const split = await makeSql();
    try {
      await prepareOwnership(plain.sql);
      const spec = await prepareOwnership(split.sql);
      const { sink, events } = memorySink();
      const withOwnership = owned(split.sql, spec, { sink });
      const without = createApplier({ sql: plain.sql, registry: ownershipRegistry() });
      for (const group of PLAIN_GROUPS) {
        const a = await without.apply(group);
        const b = await withOwnership.apply(group);
        assert.deepEqual(
          { upserts: b.upserts, deletes: b.deletes, excluded: b.excluded },
          { upserts: a.upserts, deletes: a.deletes, excluded: a.excluded },
        );
      }
      assert.deepEqual(await writtenState(split.sql), await writtenState(plain.sql));
      assert.deepEqual(events, [], "no namespace has a withheld group, so the sink hears nothing");
    } finally {
      await plain.close();
      await split.close();
    }
  });

  withDb("an applier without the ownership option reads neither sync.ownership nor sync.forward_pause", async (sql) => {
    const texts: string[] = [];
    const recording: SqlClient = {
      query: (text, params) => sql.query(text, params),
      transaction: (fn) =>
        sql.transaction((tx) =>
          fn({
            query: (text, params) => {
              texts.push(text);
              return tx.query(text, params);
            },
          }),
        ),
    };
    await setOwner(sql, "status", "pg");
    await createApplier({ sql: recording, registry: ownershipRegistry() }).apply(PLAIN_GROUPS[0]!);
    assert.ok(texts.length > 0);
    assert.ok(texts.every((text) => !/sync\.(ownership|forward_pause)/.test(text)));
  });

  withDb("a Mongo-owned change on a split document writes only Mongo-owned columns and enqueues nothing", async (sql, spec) => {
    const { sink, events } = memorySink();
    const applier = owned(sql, spec, { sink });
    await applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A)]));
    await setOwner(sql, "status", "pg");
    await setOwner(sql, "items", "pg");
    // Postgres-native writes to the flipped groups, then the consumer drains.
    await sql.query(`UPDATE ${CART} SET status = 'pg-native' WHERE id = $1::text`, [ID_A]);
    await sql.query(`UPDATE ${ITEMS} SET title = 'pg-title' WHERE parent_id = $1::text`, [ID_A]);
    assert.deepEqual(await outboxOf(sql), [`${ID_A}/items`, `${ID_A}/status`]);
    await clearOutbox(sql);
    const before = await cartOf(sql, ID_A);

    const doc = cartDoc(ID_A, { currency: "USD", subtotal: 450, items: ["mongo-title"] });
    const outcome = await applier.apply(groupOf(ct(20), 2, [upsertOf(CART_NS, ID_A, doc)]));
    assert.equal(outcome.upserts, 1);
    assert.deepEqual(await cartOf(sql, ID_A), { ...before!, currency: "USD", subtotal: "450" });
    assert.deepEqual(await itemsOf(sql, ID_A), ["pg-title"], "the PG-owned child rows are untouched");
    assert.deepEqual(await outboxOf(sql), [], "no PG-owned group changed, so nothing is enqueued");
    assert.deepEqual((await rawOf(sql, CART_NS, ID_A))?.doc, doc, "a split namespace's raw.docs stays forward-written");
    assert.deepEqual(events.map(summary), [{ op: null, paths: ["items", "status"], groups: ["items", "status"] }]);
    assert.deepEqual(events[0]!.documentKey, keyOf(ID_A));
    assert.deepEqual(events[0]!.token, tokenOf(2));
    assert.equal(events[0]!.ns, CART_NS);

    // Mongo now holds what Postgres holds for the flipped groups: still an event, with no path.
    await applier.apply(
      groupOf(ct(30), 3, [cartUpsert(ID_A, { currency: "EUR", status: "pg-native", items: ["pg-title"] })]),
    );
    assert.equal((await cartOf(sql, ID_A))?.currency, "EUR");
    assert.deepEqual(events.map(summary).at(-1), { op: null, paths: [], groups: [] });
    assert.deepEqual(await outboxOf(sql), []);
  });

  withDb("a forward event never overwrites a PG-owned column, its presence included", async (sql, spec) => {
    const applier = owned(sql, spec);
    await applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A)]));
    await setOwner(sql, "status", "pg");
    // An explicit null in the PG-owned group.
    await sql.query(
      `UPDATE ${CART} SET status = NULL, _null_present = array_append(_null_present, 'status') WHERE id = $1::text`,
      [ID_A],
    );
    await clearOutbox(sql);

    await applier.apply(groupOf(ct(20), 2, [cartUpsert(ID_A, { status: "mongo", currency: null, items: ["x", "y"] })]));
    let row = await cartOf(sql, ID_A);
    assert.equal(row?.status, null);
    assert.equal(row?.currency, null);
    assert.deepEqual(row?.nulls, ["currency", "status"], "Mongo's explicit null joins, Postgres's stays");
    assert.deepEqual(await itemsOf(sql, ID_A), ["x", "y"], "the Mongo-owned child rows are replaced");

    await applier.apply(groupOf(ct(30), 3, [cartUpsert(ID_A, { status: undefined, currency: "THB" })]));
    row = await cartOf(sql, ID_A);
    assert.equal(row?.status, null);
    assert.deepEqual(row?.nulls, ["status"], "a missing PG-owned field in Mongo changes nothing in Postgres");
    assert.deepEqual(await outboxOf(sql), []);
  });

  withDb("a Mongo null on a PG-owned field never reaches _null_present, on a stored row or a new one", async (sql, spec) => {
    const applier = owned(sql, spec);
    await applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A)]));
    await setOwner(sql, "status", "pg");
    await sql.query(`UPDATE ${CART} SET status = 'pg-native' WHERE id = $1::text`, [ID_A]);
    await clearOutbox(sql);

    // The image's _null_present lists status (a lagging mirror, or a stray
    // write): written, it would sit beside Postgres's value (the D1
    // invariant) and enqueue the PG-owned group.
    await applier.apply(groupOf(ct(20), 2, [cartUpsert(ID_A, { status: null, currency: "USD" })]));
    const row = await cartOf(sql, ID_A);
    assert.equal(row?.status, "pg-native");
    assert.equal(row?.currency, "USD");
    assert.ok(!row?.nulls.includes("status"), "the image's null for a PG-owned field is not written");
    assert.deepEqual(await outboxOf(sql), []);

    await applier.apply(groupOf(ct(30), 3, [cartUpsert(ID_B, { status: null })]));
    assert.ok(!(await cartOf(sql, ID_B))?.nulls.includes("status"), "nor on a document Postgres does not hold");
    assert.deepEqual(await outboxOf(sql), []);
  });

  withDb("a whole-namespace flip writes no typed row and leaves raw.docs as it was, deletes excepted", async (sql, spec) => {
    const { sink, events } = memorySink();
    const applier = owned(sql, spec, { sink });
    await applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A)]));
    for (const group of ALL_GROUPS) await setOwner(sql, group, "pg");
    const row = await cartText(sql, ID_A);
    const raw = await rawOf(sql, CART_NS, ID_A);

    const outcome = await applier.apply(
      groupOf(ct(20), 2, [
        cartUpsert(ID_A, { status: "paid", currency: "USD" }),
        cartUpsert(ID_C),
        { kind: "image-missing", ns: CART_NS, documentKey: keyOf(ID_B), rebuild: { base: null, deltas: [deltaOf([["status", "x"]])] } },
      ]),
    );
    assert.deepEqual(
      { upserts: outcome.upserts, deletes: outcome.deletes, frozen: outcome.frozen },
      { upserts: 0, deletes: 0, frozen: 3 },
    );
    assert.deepEqual(await rawOf(sql, CART_NS, ID_A), raw, "raw.docs is frozen once the last group flips");
    const deleted = await applier.apply(groupOf(ct(30), 3, [deleteOf(CART_NS, ID_A)]));
    assert.deepEqual({ deletes: deleted.deletes, frozen: deleted.frozen }, { deletes: 0, frozen: 1 });

    assert.equal(await cartText(sql, ID_A), row, "the typed row is untouched, the delete included");
    assert.equal(await rawOf(sql, CART_NS, ID_A), undefined, "a delete still erases the document from raw.docs");
    assert.equal(await count(sql, "sync.delete_log"), 1, "and logs it");
    assert.equal(await cartOf(sql, ID_C), undefined);
    assert.equal(await rawOf(sql, CART_NS, ID_C), undefined);
    assert.equal(await count(sql, "sync.image_rebuilds"), 0);
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(3));
    assert.deepEqual(await outboxOf(sql), []);
    const every = ["__v", "createdAt", "currency", "items", "status", "subtotal_amount", "updatedAt", "user_id"];
    assert.deepEqual(events.map(summary), [
      { op: null, paths: ["currency", "status"], groups: ["core", "status"] },
      { op: null, paths: every, groups: [...ALL_GROUPS].sort() },
      { op: "update", paths: ["status"], groups: ["status"] },
      { op: "delete", paths: every, groups: [...ALL_GROUPS].sort() },
    ]);
  });

  withDb("a paused group is not applied; the rest of the document is", async (sql, spec) => {
    const { sink, events } = memorySink();
    const applier = owned(sql, spec, { sink });
    await applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A)]));
    await pauseForward(sql, CART_NS, ["totals"]);
    await applier.apply(groupOf(ct(20), 2, [cartUpsert(ID_A, { subtotal: 500, currency: "USD" })]));
    assert.deepEqual(
      { subtotal: (await cartOf(sql, ID_A))?.subtotal, currency: (await cartOf(sql, ID_A))?.currency },
      { subtotal: "300", currency: "USD" },
    );
    assert.deepEqual(events.map(summary), [{ op: null, paths: ["subtotal_amount"], groups: ["totals"] }]);
    assert.deepEqual(await outboxOf(sql), [], "a paused group is still Mongo-owned, so nothing is captured");

    await resumeForward(sql, CART_NS, ["totals"]);
    await applier.apply(groupOf(ct(30), 3, [cartUpsert(ID_A, { subtotal: 700, currency: "USD" })]));
    assert.equal((await cartOf(sql, ID_A))?.subtotal, "700");
    assert.equal(events.length, 1, "with the pause lifted the namespace has no withheld group");
  });

  withDb("a pause waits for the group transaction in flight, and the next group sees it", async (sql, spec) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached!: () => void;
    const atCommit = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let armed = true;
    const applier = owned(sql, spec, {
      hooks: {
        beforeCommit: async () => {
          if (!armed) return;
          armed = false;
          reached();
          await gate;
        },
      },
    });
    const applying = applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A, { subtotal: 100 })]));
    await atCommit;
    let paused = false;
    const pausing = pauseForward(sql, CART_NS, ["totals"]).then(() => {
      paused = true;
    });
    await sleep(150);
    assert.equal(paused, false, "the pause waits for the checkpoint row the group holds");
    release();
    await applying;
    await pausing;
    assert.equal((await cartOf(sql, ID_A))?.subtotal, "100", "the group in flight read no pause");
    await applier.apply(groupOf(ct(20), 2, [cartUpsert(ID_A, { subtotal: 200 })]));
    assert.equal((await cartOf(sql, ID_A))?.subtotal, "100", "the next group is paused");
  });

  withDb("after a flip back at T_rb, only events after T_rb apply", async (sql, spec) => {
    const { sink, events } = memorySink();
    const applier = owned(sql, spec, { sink });
    await applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A, { status: "m-1" })]));
    await setOwner(sql, "status", "pg");
    await sql.query(`UPDATE ${CART} SET status = 'pg' WHERE id = $1::text`, [ID_A]);
    await clearOutbox(sql);
    await applier.apply(groupOf(ct(20), 2, [cartUpsert(ID_A, { status: "m-2" })]));
    // The flip back, with T_rb ahead of the bridge's checkpoint.
    await setOwner(sql, "status", "mongo", tokenOf(4));
    await applier.apply(groupOf(ct(30), 3, [cartUpsert(ID_A, { status: "m-3" })]));
    assert.equal((await cartOf(sql, ID_A))?.status, "pg", "before T_rb");
    await applier.apply(groupOf(ct(40), 4, [cartUpsert(ID_A, { status: "m-4" })]));
    assert.equal((await cartOf(sql, ID_A))?.status, "pg", "at T_rb");
    await applier.apply(groupOf(ct(50), 5, [cartUpsert(ID_A, { status: "m-5" })]));
    assert.equal((await cartOf(sql, ID_A))?.status, "m-5", "after T_rb");
    assert.deepEqual(
      events.map((event) => Buffer.from(event.token).toString("hex")),
      [tokenOf(2), tokenOf(3), tokenOf(4)].map((token) => Buffer.from(token).toString("hex")),
    );
    assert.deepEqual(await outboxOf(sql), []);

    // A T_rb the bridge has already committed: a new process applies at once.
    await setOwner(sql, "status", "mongo", tokenOf(5));
    await owned(sql, spec).apply(groupOf(ct(60), 6, [cartUpsert(ID_A, { status: "m-6" })]));
    assert.equal((await cartOf(sql, ID_A))?.status, "m-6");
  });

  withDb("a T_rb the bridge passes without committing halts instead of withholding the group for good", async (sql, spec) => {
    const applier = owned(sql, spec);
    const update = (n: number): ApplyGroup => ({
      ...groupOf(ct(n * 10), n, [cartUpsert(ID_A, { status: `m-${n}` })]),
      resumeToken: serverToken(ct(n * 10)),
    });
    await applier.apply(update(1));
    // A valid stream position between two groups, but no group's token.
    await setOwner(sql, "status", "mongo", serverToken(ct(25)));
    await applier.apply(update(2));
    assert.equal((await cartOf(sql, ID_A))?.status, "m-1", "before T_rb");
    await assert.rejects(applier.apply(update(3)), isHalt("ownership-since-token-missed", CART_NS));
    assert.deepEqual((await checkpointOf(sql)).resume_token, serverToken(ct(20)));

    // T_rb as the rollback records it: a group's token.
    await setOwner(sql, "status", "mongo", serverToken(ct(30)));
    await applier.apply(update(3));
    assert.equal((await cartOf(sql, ID_A))?.status, "m-1", "at T_rb");
    await applier.apply(update(4));
    assert.equal((await cartOf(sql, ID_A))?.status, "m-4", "after T_rb");
  });

  withDb("resumeFrom drops a pending T_rb, so one another process committed meanwhile is found", async (sql, spec) => {
    const applier = owned(sql, spec);
    await applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A, { status: "m-1" })]));
    await setOwner(sql, "status", "mongo", tokenOf(3));
    await applier.apply(groupOf(ct(20), 2, [cartUpsert(ID_A, { status: "m-2" })]));
    // Another process commits the T_rb group; this one resumes after it.
    await owned(sql, spec).apply(groupOf(ct(30), 3, [cartUpsert(ID_A, { status: "m-3" })]));
    assert.equal((await cartOf(sql, ID_A))?.status, "m-1");
    applier.resumeFrom(tokenOf(3), 0n);
    await applier.apply(groupOf(ct(40), 4, [cartUpsert(ID_A, { status: "m-4" })]));
    assert.equal((await cartOf(sql, ID_A))?.status, "m-4");
  });

  withDb("a money anomaly on a withheld path is not registered; one on an owned path is", async (sql, spec) => {
    const applier = owned(sql, spec);
    const anomalies = async () =>
      (await sql.query<{ path: string }>("SELECT path FROM sync.money_conversion_anomalies ORDER BY path")).rows.map(
        (row) => row.path,
      );
    await applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A, { subtotal: new Double(300.5) })]));
    assert.deepEqual(await anomalies(), ["subtotal_amount"], "a money double off the unit is an anomaly");
    await sql.query("DELETE FROM sync.money_conversion_anomalies");

    await pauseForward(sql, CART_NS, ["totals"]);
    await applier.apply(
      groupOf(ct(20), 2, [cartUpsert(ID_A, { subtotal: new Double(450.5), unitAmount: new Double(99.5) })]),
    );
    const paths = await anomalies();
    assert.ok(!paths.includes("subtotal_amount"), "the paused group's anomaly is not registered");
    assert.equal(paths.length, 1, "the items group's anomaly is");
    assert.match(paths[0]!, /^items\b/);
  });

  withDb("a TTL whose date field is in a withheld group leaves _ttl_expires_at as stored", async (sql, spec) => {
    const columns = (await readTableColumns(sql, "identity", ["siwenonces"])).get("siwenonces")!;
    const reserved = new Set([...MIRROR_METADATA_COLUMNS, "_null_present"]);
    const siwe: MirrorSpec = {
      ns: SIWE_NS,
      schema: "identity",
      table: "siwenonces",
      groups: [
        {
          name: "core",
          columns: columns.filter((column) => !reserved.has(column) && column !== "createdAt"),
          presenceNames: ["__v", "address", "nonce", "updatedAt"],
        },
        { name: "created", columns: ["createdAt"], presenceNames: ["createdAt"] },
      ],
    };
    const applier = createApplier({ sql, registry: ownershipRegistry(), ownership: { mirrors: [spec, siwe] } });
    const nonceRow = async () =>
      (
        await sql.query<{ nonce: string; ttl: string | null }>(
          "SELECT nonce, _ttl_expires_at::text AS ttl FROM identity.siwenonces WHERE id = $1::text",
          [ID_A],
        )
      ).rows[0];
    await applier.apply(groupOf(ct(10), 1, [upsertOf(SIWE_NS, ID_A, siweDoc(ID_A, "n-1", 1_759_000_000_123))]));
    const ttl = (await nonceRow())?.ttl;
    assert.ok(typeof ttl === "string", "the contract derives _ttl_expires_at from createdAt");

    await setOwner(sql, "created", "pg", null, SIWE_NS);
    await applier.apply(groupOf(ct(20), 2, [upsertOf(SIWE_NS, ID_A, siweDoc(ID_A, "n-2", 1_759_000_900_000))]));
    assert.deepEqual(await nonceRow(), { nonce: "n-2", ttl }, "the PG-owned date's expiry is left as stored");

    await setOwner(sql, "created", "mongo", null, SIWE_NS);
    await applier.apply(groupOf(ct(30), 3, [upsertOf(SIWE_NS, ID_A, siweDoc(ID_A, "n-3", 1_759_000_900_000))]));
    assert.notEqual((await nonceRow())?.ttl, ttl, "a Mongo-owned date moves it");
  });

  withDb("a delete of a split document halts while Postgres still holds the row; an echo of a PG delete applies", async (sql, spec) => {
    const applier = owned(sql, spec, { sink: tableSink });
    await applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A)]));
    await setOwner(sql, "status", "pg");
    const before = await cartText(sql, ID_A);
    await assert.rejects(applier.apply(groupOf(ct(20), 2, [deleteOf(CART_NS, ID_A)])), isHalt("owned-group-delete", CART_NS));
    assert.equal(await cartText(sql, ID_A), before);
    assert.ok(await rawOf(sql, CART_NS, ID_A));
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
    assert.deepEqual(await ownedEventsOf(sql), [], "the halted group's sink rows rolled back with it");

    // Postgres deletes the parent row; the reverse write's echo arrives.
    await sql.query(`DELETE FROM ${CART} WHERE id = $1::text`, [ID_A]);
    await clearOutbox(sql);
    assert.deepEqual(await itemsOf(sql, ID_A), ["first"]);
    const outcome = await applier.apply(groupOf(ct(20), 2, [deleteOf(CART_NS, ID_A)]));
    assert.equal(outcome.deletes, 1);
    assert.equal(await rawOf(sql, CART_NS, ID_A), undefined);
    assert.deepEqual(await itemsOf(sql, ID_A), [], "the Mongo-owned child rows go with it: D1 has no foreign keys");
    assert.equal(await count(sql, "sync.delete_log"), 1);
    assert.deepEqual(await outboxOf(sql), []);
    assert.deepEqual(
      (await ownedEventsOf(sql)).map((event) => [event.op, event.paths]),
      [["delete", ["status"]]],
    );
  });

  withDb("the sink reads each update's description, and compares an insert or replace with the stored row", async (sql, spec) => {
    const { sink, events } = memorySink();
    const applier = owned(sql, spec, { sink });
    await applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A)]));
    await setOwner(sql, "status", "pg");
    await setOwner(sql, "items", "pg");
    await sql.query(`UPDATE ${CART} SET status = 'pg-native' WHERE id = $1::text`, [ID_A]);
    await clearOutbox(sql);

    const last = cartDoc(ID_A, { status: "pg-native", currency: "EUR" });
    const group: ApplyGroup = {
      ...groupOf(ct(20), 2, [upsertOf(CART_NS, ID_A, last)]),
      changes: [
        changeOf("update", ID_A, cartDoc(ID_A, { currency: "USD" }), deltaOf([["currency", "USD"]])),
        changeOf("update", ID_A, null, deltaOf([["status", "x"], ["items.0.title", "y"]], ["user_id"])),
        changeOf("update", ID_A, null, deltaOf([], ["status"])),
        changeOf("replace", ID_A, cartDoc(ID_A, { status: "stray", items: ["other"] })),
        changeOf("replace", ID_A, last),
      ],
    };
    await applier.apply(group);
    assert.deepEqual(events.map(summary), [
      { op: "update", paths: [], groups: [] },
      { op: "update", paths: ["items", "status"], groups: ["items", "status"] },
      { op: "update", paths: ["status"], groups: ["status"] },
      { op: "replace", paths: ["items", "status"], groups: ["items", "status"] },
      { op: "replace", paths: [], groups: [] },
    ]);
    // A new document while items (a state column) is PG-owned halts; see owned-group-insert.
    await setOwner(sql, "items", "mongo");
    await applier.apply({
      ...groupOf(ct(30), 3, [cartUpsert(ID_B, { status: "pg-native" })]),
      changes: [changeOf("insert", ID_B, cartDoc(ID_B, { status: "pg-native" }))],
    });
    assert.deepEqual(
      events.map(summary).at(-1),
      { op: "insert", paths: ["status"], groups: ["status"] },
      "a new document has no stored row, so every withheld field with a value changed",
    );
    assert.equal((await cartOf(sql, ID_B))?.status, null, "and its PG-owned fields are not written");
  });

  withDb("a new split document halts when a PG-owned group keeps a state column; with scalar groups only it is written", async (sql, spec) => {
    const applier = owned(sql, spec);
    // items_state would be left NULL, which no D1 decode accepts.
    await setOwner(sql, "items", "pg");
    await assert.rejects(applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A)])), isHalt("owned-group-insert", CART_NS));
    assert.equal(await cartOf(sql, ID_A), undefined);
    assert.equal(await rawOf(sql, CART_NS, ID_A), undefined);

    await setOwner(sql, "items", "mongo");
    await setOwner(sql, "status", "pg");
    await applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A)]));
    const row = await cartOf(sql, ID_A);
    assert.deepEqual(
      { status: row?.status, currency: row?.currency, itemsState: row?.itemsState },
      { status: null, currency: "THB", itemsState: "value" },
      "a PG-owned scalar is left absent",
    );
    // A stored row is written while items is PG-owned.
    await setOwner(sql, "items", "pg");
    await applier.apply(groupOf(ct(20), 2, [cartUpsert(ID_A, { currency: "USD" })]));
    assert.equal((await cartOf(sql, ID_A))?.currency, "USD");
    assert.deepEqual(await outboxOf(sql), []);
  });

  withDb("a PG-owned field's Mongo value that lands in the owned extras halts instead of sitting beside Postgres's value", async (sql, spec) => {
    const applier = owned(sql, spec);
    await applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A)]));
    await setOwner(sql, "status", "pg");
    const before = await cartText(sql, ID_A);
    // status as an int32 fails its string slot, so D1 keeps it in _extra_ejson (core's).
    const doc = trailing(cartDoc(ID_A, { currency: "USD" }), "status", new Int32(5));
    await assert.rejects(
      applier.apply(groupOf(ct(20), 2, [upsertOf(CART_NS, ID_A, doc)])),
      isHalt("owned-field-in-extras", CART_NS),
    );
    assert.equal(await cartText(sql, ID_A), before);
    // An undeclared field in the extras is core's, and applies.
    await applier.apply(groupOf(ct(20), 2, [upsertOf(CART_NS, ID_A, trailing(cartDoc(ID_A), "note", "kept"))]));
    assert.match((await cartText(sql, ID_A)) ?? "", /note/);
    assert.deepEqual(await outboxOf(sql), []);
  });

  withDb("a Mongo-owned field's value that D1 keeps in the PG-owned extras halts instead of being withheld with them", async (sql, spec) => {
    const applier = owned(sql, spec);
    await applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A)]));
    await setOwner(sql, "core", "pg");
    const before = await cartText(sql, ID_A);
    // status is Mongo's. As an int32 it fails its string slot, so D1 keeps it in
    // _extra_ejson; a repeat of it goes to the envelope. Both are core's, which
    // the write leaves as stored, so Postgres would lose Mongo's status.
    const irregular = trailing(cartDoc(ID_A), "status", new Int32(5));
    for (const doc of [irregular, repeated(cartDoc(ID_A), "status", "repeat")]) {
      await assert.rejects(
        applier.apply(groupOf(ct(20), 2, [upsertOf(CART_NS, ID_A, doc)])),
        isHalt("field-in-withheld-extras", CART_NS),
      );
      assert.equal(await cartText(sql, ID_A), before);
    }
    // An undeclared field in the extras is core's: withheld, and Mongo's status applies.
    const undeclared = trailing(cartDoc(ID_A, { status: "paid" }), "note", "withheld");
    await applier.apply(groupOf(ct(20), 2, [upsertOf(CART_NS, ID_A, undeclared)]));
    assert.equal((await cartOf(sql, ID_A))?.status, "paid");
    assert.doesNotMatch((await cartText(sql, ID_A)) ?? "", /note/);
    assert.deepEqual(await outboxOf(sql), []);
  });

  withDb("the sink runs in the group's transaction: a halt rolls its rows back and a re-delivered group adds none", async (sql, spec) => {
    await setOwner(sql, "status", "pg");
    let fail = true;
    const applier = owned(sql, spec, {
      sink: tableSink,
      hooks: {
        afterRowsWritten: async () => {
          if (fail) throw new Error("refused by the test");
        },
      },
    });
    const group = groupOf(ct(10), 1, [cartUpsert(ID_A)]);
    await assert.rejects(applier.apply(group), isHalt("apply-failed"));
    assert.deepEqual(await ownedEventsOf(sql), []);
    fail = false;
    await applier.apply(group);
    await applier.apply(group);
    assert.equal((await ownedEventsOf(sql)).length, 1);

    const refusing = owned(sql, spec, {
      sink: {
        record: async () => {
          throw new Error("sink down");
        },
      },
    });
    await assert.rejects(refusing.apply(groupOf(ct(20), 2, [cartUpsert(ID_A, { currency: "USD" })])), isHalt("apply-failed", CART_NS));
    assert.equal((await cartOf(sql, ID_A))?.currency, "THB");
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
  });

  withDb("a withheld group the applier cannot place halts before anything is written", async (sql, spec) => {
    const applier = owned(sql, spec);
    await setOwner(sql, "nonce", "pg", null, SIWE_NS);
    await assert.rejects(
      applier.apply(groupOf(ct(10), 1, [upsertOf(SIWE_NS, ID_A, siweDoc(ID_A, "n"))])),
      isHalt("ownership-unconfigured", SIWE_NS),
    );
    await sql.query("DELETE FROM sync.ownership");
    await setOwner(sql, "not_in_spec", "pg");
    await assert.rejects(applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A)])), isHalt("ownership-group-unknown", CART_NS));
    await sql.query("DELETE FROM sync.ownership");
    await pauseForward(sql, CART_NS, ["not_in_spec"]);
    await assert.rejects(applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A)])), isHalt("ownership-group-unknown", CART_NS));
    assert.equal(await cartOf(sql, ID_A), undefined);
    assert.equal((await checkpointOf(sql)).resume_token, null);
  });

  withDb("a split spec that does not match the contract is refused when the applier is built", async (sql, spec) => {
    const registry = ownershipRegistry();
    const build = (mirror: MirrorSpec) => () => createApplier({ sql, registry, ownership: { mirrors: [mirror] } });
    const groups = (edit: (name: string, columns: readonly string[]) => readonly string[]) =>
      spec.groups.map((group) => ({ ...group, columns: edit(group.name, group.columns) }));
    assert.throws(build({ ...spec, table: "siwenonces" }), isHalt("ownership-spec-target", CART_NS));
    assert.throws(build({ ...spec, ns: "gogocash.no_contract_here" }), isHalt("ownership-spec-target", "gogocash.no_contract_here"));
    assert.throws(
      build({
        ...spec,
        groups: groups((name, columns) =>
          name === "core"
            ? [...columns, "subtotal_amount__t"]
            : columns.filter((column) => column !== "subtotal_amount__t"),
        ),
      }),
      isHalt("ownership-spec-field-split", CART_NS),
    );
    assert.throws(build({ ...spec, children: [{ table: ITEMS_TABLE, group: "status" }] }), isHalt("ownership-spec-child", CART_NS));
    assert.throws(
      build({ ...spec, groups: spec.groups.map((group) => (group.name === "totals" ? { ...group, presenceNames: ["status"] } : group)) }),
      isHalt("ownership-spec-presence", CART_NS),
    );
    // A null-tracked field its group does not claim: V1 would enqueue every
    // PG-owned group whenever its null-ness changed.
    assert.throws(
      build({
        ...spec,
        groups: spec.groups.map((group) =>
          group.name === "core"
            ? { ...group, presenceNames: (group.presenceNames ?? []).filter((name) => name !== "currency") }
            : group,
        ),
      }),
      isHalt("ownership-spec-presence", CART_NS),
    );
    assert.throws(build({ ...spec, groups: groups((_, columns) => columns.filter((column) => column !== "currency")) }), isHalt("ownership-spec-column-unassigned", CART_NS));
    assert.throws(() => createApplier({ sql, registry, ownership: { mirrors: [spec, spec] } }), isHalt("ownership-spec-duplicate", CART_NS));
  });

  withDb("a codec column listed apart from its field's group, or _extra_bson apart from the extras, is refused when the applier is built", async (sql, spec) => {
    const registry = ownershipRegistry();
    const build = (mirror: MirrorSpec) => () => createApplier({ sql, registry, ownership: { mirrors: [mirror] } });
    /** The spec with `column` listed in `group` only, or in no group. */
    const listing = (column: string, group: string | null): MirrorSpec => ({
      ...spec,
      groups: spec.groups.map((g) => {
        const columns = g.columns.filter((c) => c !== column);
        return { ...g, columns: g.name === group ? [...columns, column] : columns };
      }),
    });
    // Forward apply would write totals' -0 flag beside Postgres's subtotal,
    // or the envelope (key order, irregular extras) from a group the extras
    // are not in.
    assert.throws(build(listing("subtotal_amount_neg_zero", "core")), isHalt("ownership-spec-field-split", CART_NS));
    assert.throws(build(listing("subtotal_amount__t_neg_zero", "status")), isHalt("ownership-spec-field-split", CART_NS));
    assert.throws(build(listing("_extra_bson", "status")), isHalt("ownership-spec-extras", CART_NS));
    // Listed with their own groups, or not at all, they are accepted.
    build(listing("subtotal_amount_neg_zero", "totals"))();
    build(listing("subtotal_amount_neg_zero", null))();
    build(listing("_extra_bson", "core"))();
    build(listing("_extra_bson", null))();
  });

  withDb("a codec cell follows its field's group, listed or not: a withheld one is left as stored and an owned one is written", async (sql) => {
    const specs = await cartCodecSpecs(sql);
    let n = 0;
    const apply = (applier: Applier, idHex: string, doc: Uint8Array) => {
      n += 1;
      return applier.apply(groupOf(ct(n * 10), n, [upsertOf(CART_NS, idHex, doc)]));
    };
    for (const [id, mirror] of [[ID_A, specs.unlisted], [ID_B, specs.listed]] as const) {
      await sql.query("DELETE FROM sync.ownership");
      const applier = owned(sql, mirror);
      await apply(applier, id, cartDoc(id, { subtotal: 300 }));

      // Totals is PG-owned: Mongo's -0 neither halts nor sets the flag beside Postgres's subtotal.
      await setOwner(sql, "totals", "pg");
      await apply(applier, id, cartDoc(id, { subtotal: new Double(-0), currency: "USD" }));
      assert.deepEqual([(await cartOf(sql, id))?.subtotal, (await cartOf(sql, id))?.currency], ["300", "USD"]);
      assert.deepEqual(await cartCodecOf(sql, id), { negZero: null, envelope: null });

      // Totals and core are Mongo's: the flag and the envelope a field order needs are written.
      await setOwner(sql, "totals", "mongo");
      await setOwner(sql, "status", "pg");
      await apply(applier, id, trailing(cartDoc(id, { subtotal: new Double(-0) }), "currency", "EUR"));
      const written = await cartCodecOf(sql, id);
      assert.equal((await cartOf(sql, id))?.subtotal, "0");
      assert.equal(written.negZero, true);
      assert.ok(written.envelope !== null);

      // Core, the extras' group, is PG-owned: another field order leaves the stored envelope.
      await setOwner(sql, "core", "pg");
      await apply(applier, id, trailing(cartDoc(id, { subtotal: 7 }), "__v", new Int32(0)));
      assert.deepEqual([(await cartOf(sql, id))?.subtotal, (await cartOf(sql, id))?.currency], ["7", "EUR"]);
      assert.equal((await cartCodecOf(sql, id)).envelope, written.envelope);
    }
  });

  withDb("a PG-owned field's repeat that D1 keeps in _extra_bson halts instead of reaching the owned envelope", async (sql) => {
    const specs = await cartCodecSpecs(sql);
    let n = 0;
    const apply = (applier: Applier, idHex: string, doc: Uint8Array) => {
      n += 1;
      return applier.apply(groupOf(ct(n * 10), n, [upsertOf(CART_NS, idHex, doc)]));
    };
    for (const [id, mirror] of [[ID_A, specs.unlisted], [ID_B, specs.listed]] as const) {
      await sql.query("DELETE FROM sync.ownership");
      const applier = owned(sql, mirror);
      await apply(applier, id, cartDoc(id));
      await setOwner(sql, "status", "pg");
      const before = await cartText(sql, id);
      await assert.rejects(
        apply(applier, id, repeated(cartDoc(id, { currency: "USD" }), "status", "repeat")),
        isHalt("owned-field-in-extras", CART_NS),
      );
      assert.equal(await cartText(sql, id), before);
      // A repeated undeclared field is core's, and applies.
      await apply(applier, id, repeated(trailing(cartDoc(id), "note", "first"), "note", "second"));
      assert.ok((await cartCodecOf(sql, id)).envelope !== null);
    }
  });

  withDb("the sink compares a withheld field's listed -0 flag: Mongo's 0 turned -0 is a change", async (sql) => {
    const { listed } = await cartCodecSpecs(sql);
    const { sink, events } = memorySink();
    const applier = owned(sql, listed, { sink });
    await applier.apply(groupOf(ct(10), 1, [cartUpsert(ID_A, { subtotal: new Double(0) })]));
    await setOwner(sql, "totals", "pg");
    await applier.apply(groupOf(ct(20), 2, [cartUpsert(ID_A, { subtotal: new Double(0) })]));
    await applier.apply(groupOf(ct(30), 3, [cartUpsert(ID_A, { subtotal: new Double(-0) })]));
    assert.deepEqual(events.map(summary), [
      { op: null, paths: [], groups: [] },
      { op: null, paths: ["subtotal_amount"], groups: ["totals"] },
    ]);
    assert.deepEqual(await cartCodecOf(sql, ID_A), { negZero: null, envelope: null });
  });
}

// ---------------------------------------------------------------- kill walk

/** The flip back's T_rb: the token of the walk's third group. */
export const WALK_T_RB = 3;

/**
 * Five updates of one cart. Its status group was flipped back to Mongo at
 * T_rb (group 3) while Postgres held 'pg'; core is Mongo-owned throughout.
 */
export const WALK_GROUPS: readonly ApplyGroup[] = [1, 2, 3, 4, 5].map((n) =>
  groupOf(ct(n * 10), n, [cartUpsert(ID_A, { status: `m-${n}`, currency: `C${n}`, items: null })]),
);

/** The walk's starting state, before any group: the PG-held cart and the flip back. */
export async function prepareWalk(sql: SqlClient): Promise<void> {
  await prepareOwnership(sql);
  await sql.query(`INSERT INTO ${CART} (id, status) VALUES ($1::text, 'pg')`, [ID_A]);
  await setOwner(sql, "status", "mongo", tokenOf(WALK_T_RB));
  await clearOutbox(sql);
}

export interface WalkState {
  /** How many walk groups are committed (the stored token's group number). */
  readonly committed: number;
  readonly status: string | null;
  readonly currency: string | null;
  /** The group number of each sink row, in order. */
  readonly sunk: readonly number[];
  readonly outbox: readonly string[];
}

const tokenNumber = (token: Uint8Array | null): number => {
  if (token === null) return 0;
  const found = WALK_GROUPS.findIndex((group) => Buffer.from(group.resumeToken).equals(token));
  assert.ok(found >= 0, "the stored token is a walk group's");
  return found + 1;
};

export async function walkState(sql: SqlQueryable): Promise<WalkState> {
  const row = await cartOf(sql, ID_A);
  return {
    committed: tokenNumber((await checkpointOf(sql)).resume_token),
    status: row?.status ?? null,
    currency: row?.currency ?? null,
    sunk: (await ownedEventsOf(sql)).map((event) => tokenNumber(event.token)),
    outbox: await outboxOf(sql),
  };
}

/** Exactly the committed prefix: nothing at or before T_rb in status, nothing after it lost, each sink row once. */
export function assertWalkState(state: WalkState, committed: number, what: string): void {
  assert.equal(state.committed, committed, `${what}: committed groups`);
  assert.equal(state.currency, committed === 0 ? null : `C${committed}`, `${what}: the Mongo-owned group follows every group`);
  assert.equal(state.status, committed > WALK_T_RB ? `m-${committed}` : "pg", `${what}: status applies only after T_rb`);
  const sunk = Array.from({ length: Math.min(committed, WALK_T_RB) }, (_, k) => k + 1);
  assert.deepEqual(state.sunk, sunk, `${what}: one sink row per committed withheld event`);
  assert.deepEqual(state.outbox, [], `${what}: nothing enqueued`);
}

/**
 * The child: applies the walk groups after the stored checkpoint through the
 * stage-indexed client, SIGKILLing itself at `kill` (`<stage>[:<n>]`, as
 * ./stages.ts reads it). Returns the exit code: 0, or KILL_MISSED when the
 * armed cut was never reached.
 */
export async function runWalkChild(sql: SqlClient, kill: string | null): Promise<number> {
  const cuts = new Cuts(kill === null ? {} : { kill: parseStageSpec(kill) });
  const columns = await readTableColumns(sql, CART_SCHEMA, [CART_TABLE]);
  const applier = createApplier({
    sql: stagedSql(sql, cuts, () => true),
    registry: ownershipRegistry(),
    ownership: { mirrors: [cartSpec(columns.get(CART_TABLE)!)], sink: tableSink },
  });
  const from = tokenNumber((await checkpointOf(sql)).resume_token);
  applier.resumeFrom(from === 0 ? null : tokenOf(from), 0n);
  for (const group of WALK_GROUPS.slice(from)) await applier.apply(group);
  return cuts.killArmed ? KILL_MISSED : 0;
}

/**
 * The walk: for each group from `first` to `last`, a child is killed after
 * each statement of the group's transaction (until the child reports that
 * the transaction has no such statement), then before and after its COMMIT;
 * after every kill the state is exactly the committed prefix. The groups
 * before `first` commit through a child killed right after its first COMMIT,
 * and a last child applies the rest.
 */
export async function walkKills(
  spawn: (kill: string | null) => SpawnSyncReturns<string>,
  read: () => Promise<WalkState>,
  range: { readonly first: number; readonly last: number },
): Promise<{ readonly kills: number }> {
  const { first, last } = range;
  let kills = 0;
  const killed = (child: SpawnSyncReturns<string>, what: string) => {
    assert.equal(child.signal, "SIGKILL", `${what}: the child ended with ${child.status ?? child.signal}: ${child.stderr}`);
    kills += 1;
  };
  assertWalkState(await read(), 0, "before the walk");
  if (first > 1) {
    // Commit the groups before `first` without a kill.
    for (let group = 1; group < first; group += 1) {
      killed(spawn("commit-ack-lost:1"), `group ${group} commit`);
      assertWalkState(await read(), group, `group ${group} committed`);
    }
  }
  for (let group = first; group <= last; group += 1) {
    let k = 0;
    for (; ; k += 1) {
      const child = spawn(`tx-stmt-${k}:1`);
      if (child.status === KILL_MISSED) break;
      killed(child, `group ${group} tx-stmt-${k}`);
      assertWalkState(await read(), group - 1, `group ${group} after statement ${k}`);
      assert.ok(k < 200, "a group transaction ends");
    }
    // At least the WAL position, the place, the ownership read, the raw.docs
    // read and write, the parent upsert, the checkpoint and its history row.
    assert.ok(k >= 8, `group ${group}'s transaction was walked statement by statement (${k})`);
    killed(spawn("before-commit:1"), `group ${group} before-commit`);
    assertWalkState(await read(), group - 1, `group ${group} before COMMIT`);
    killed(spawn("commit-ack-lost:1"), `group ${group} commit-ack-lost`);
    assertWalkState(await read(), group, `group ${group} after COMMIT`);
  }
  const rest = spawn(null);
  assert.equal(rest.status, 0, `the last child: ${rest.stderr}`);
  assertWalkState(await read(), WALK_GROUPS.length, "after the walk");
  return { kills };
}
