// The binder: how PgRows cells reach Postgres. A hand-made table covers every
// column type the D1 emitter uses; usermycashbacks (the emitter's own DDL)
// covers child rows and the money anomaly register. Every value is synthetic.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { BSON, Double, ObjectId } from "mongodb";

import {
  modelFor,
  rawOnlyModel,
  toPg,
  type PgCell,
  type PgRows,
} from "../../../packages/data-model/src/index.ts";
import { emitContract, validateContract } from "../../../packages/db/src/index.ts";
import { createBinder, HaltError } from "../src/apply/bind.ts";
import type { SqlQueryable } from "../src/sql/client.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import { statementsOf } from "./support/applier-suite.ts";

const NS = "gogocash.probe";
const PROBE = { model: rawOnlyModel({ db: null, collection: "probe" }), schema: "bt" };

async function probeDb() {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  await sql.query("CREATE SCHEMA bt");
  await sql.query(`CREATE TABLE bt.probe (
    id text COLLATE "C" PRIMARY KEY,
    at timestamptz,
    at_ms timestamptz(3),
    amount numeric,
    tags text[] NOT NULL DEFAULT '{}',
    d double precision,
    n integer,
    t smallint,
    b bigint,
    flag boolean,
    blob bytea,
    j json,
    jb jsonb,
    untouched text,
    _src_ts bigint,
    _image_source text
  )`);
  return { db, sql };
}

function rowsOf(cells: Record<string, PgCell>): PgRows {
  return {
    parent: { table: "probe", cells },
    children: [],
    linkOwners: [],
    linkCounts: null,
    anomalies: [],
  };
}

async function one(sql: SqlQueryable, select: string, params: readonly (string | bigint)[] = []) {
  const { rows } = await sql.query<Record<string, unknown>>(
    `SELECT ${select} FROM bt.probe WHERE id = 'p1'`,
    params,
  );
  return rows[0]!;
}

test("timestamptz cells are exact to the microsecond across PG's whole range, in any session time zone", async () => {
  const { db, sql } = await probeDb();
  const binder = createBinder();
  // Epoch microseconds and the instant each must be. The last exceeds
  // int64 (PG's end of time, minus 1 ms) and the 9999 one is what
  // `bigint * interval '1 microsecond'` rounds to .999008 through float8.
  const cases: [bigint, string][] = [
    [1_791_024_959_838_123n, "2026-10-03 10:55:59.838123+00"],
    [-1n, "1969-12-31 23:59:59.999999+00"],
    [253_402_300_799_999_000n, "9999-12-31 23:59:59.999+00"],
    [-210_866_803_200_000_000n, "4714-11-24 00:00:00+00 BC"],
    [9_224_318_015_999_999_000n, "294276-12-31 23:59:59.999+00"],
  ];
  await sql.query("SET TimeZone = 'America/New_York'");
  for (const [micros, instant] of cases) {
    await sql.transaction((tx) =>
      binder.writeRows(tx, NS, PROBE, rowsOf({ id: "p1", at: micros, at_ms: micros }), 1n),
    );
    const row = await one(sql, "at = $1::timestamptz AS exact, at_ms = $1::timestamptz AS exact_ms", [instant]);
    // timestamptz(3), the D1 type of a Date column, holds whole milliseconds only.
    assert.deepEqual(row, { exact: true, exact_ms: micros % 1000n === 0n }, instant);
  }
  await db.close();
});

test("numeric cells bind as text, exactly; a number for a numeric column halts", async () => {
  const { db, sql } = await probeDb();
  const binder = createBinder();
  const text = "123456789012345678901234567890.123456789012345678901234567890";
  await sql.transaction((tx) =>
    binder.writeRows(tx, NS, PROBE, rowsOf({ id: "p1", amount: text }), 1n),
  );
  assert.equal((await one(sql, "amount::text AS amount")).amount, text);

  await assert.rejects(
    sql.transaction((tx) =>
      binder.writeRows(tx, NS, PROBE, rowsOf({ id: "p1", amount: 0.1 }), 1n),
    ),
    (error: unknown) =>
      error instanceof HaltError && error.code === "cell-type" && error.ns === NS,
  );
  assert.equal((await one(sql, "amount::text AS amount")).amount, text);
  await db.close();
});

test("text[] binds element for element, quotes, commas, braces and all", async () => {
  const { db, sql } = await probeDb();
  const binder = createBinder();
  for (const tags of [[], ["a", 'b"c', "d,e", "{x}", "NULL", "", "back\\slash", "ไทย"]]) {
    await sql.transaction((tx) =>
      binder.writeRows(tx, NS, PROBE, rowsOf({ id: "p1", tags }), 1n),
    );
    assert.deepEqual((await one(sql, "tags")).tags, tags);
  }
  await db.close();
});

test("every other column type binds exactly, -0 and the non-finite doubles included", async () => {
  const { db, sql } = await probeDb();
  const binder = createBinder();
  const blob = new Uint8Array([0, 1, 254, 255]);
  await sql.transaction((tx) =>
    binder.writeRows(
      tx,
      NS,
      PROBE,
      rowsOf({
        id: "p1",
        d: -0,
        n: -2_147_483_648,
        t: 7,
        b: -9_223_372_036_854_775_808n,
        flag: false,
        blob,
        j: '{"b":1, "a":[2]}',
        jb: '{"k":"v"}',
      }),
      1n,
    ),
  );
  assert.deepEqual(
    await one(sql, "d::text AS d, n, t, b, flag, blob, j::text AS j, jb::text AS jb"),
    {
      d: "-0",
      n: -2_147_483_648,
      t: 7,
      b: -9_223_372_036_854_775_808n,
      flag: false,
      blob,
      j: '{"b":1, "a":[2]}',
      jb: '{"k": "v"}',
    },
  );
  for (const [value, text] of [
    [Number.NaN, "NaN"],
    [Number.POSITIVE_INFINITY, "Infinity"],
    [Number.NEGATIVE_INFINITY, "-Infinity"],
    [5e-324, "5e-324"],
    [0.1, "0.1"],
  ] as const) {
    await sql.transaction((tx) =>
      binder.writeRows(tx, NS, PROBE, rowsOf({ id: "p1", d: value }), 1n),
    );
    assert.equal((await one(sql, "d::text AS d")).d, text);
  }
  await db.close();
});

test("the upsert touches only the cells' columns, plus _src_ts and _image_source", async () => {
  const { db, sql } = await probeDb();
  const binder = createBinder();
  await sql.query(
    "INSERT INTO bt.probe (id, n, untouched, _src_ts, _image_source) VALUES ('p1', 1, 'keep', 5, 'delta')",
  );
  await sql.transaction((tx) =>
    binder.writeRows(tx, NS, PROBE, rowsOf({ id: "p1", flag: true }), 42n),
  );
  assert.deepEqual(await one(sql, "n, flag, untouched, _src_ts, _image_source"), {
    n: 1,
    flag: true,
    untouched: "keep",
    _src_ts: 42n,
    _image_source: "post-image",
  });
  await db.close();
});

test("_image_source is what the caller names: 'delta' for a rebuilt image; any other value halts", async () => {
  const { db, sql } = await probeDb();
  const binder = createBinder();
  await sql.transaction((tx) =>
    binder.writeRows(tx, NS, PROBE, rowsOf({ id: "p1", n: 2 }), 7n, "delta"),
  );
  assert.deepEqual(await one(sql, "n, _src_ts, _image_source"), { n: 2, _src_ts: 7n, _image_source: "delta" });
  await assert.rejects(
    sql.transaction((tx) =>
      binder.writeRows(tx, NS, PROBE, rowsOf({ id: "p1", n: 3 }), 8n, "guess" as "delta"),
    ),
    (error: unknown) =>
      error instanceof HaltError && error.code === "image-source-invalid" && error.ns === NS,
  );
  assert.deepEqual(await one(sql, "n, _image_source"), { n: 2, _image_source: "delta" });
  await db.close();
});

test("a cell with no column halts column-not-in-ddl; link owners halt link-owner-pending", async () => {
  const { db, sql } = await probeDb();
  const binder = createBinder();
  const halts = async (rows: PgRows, code: string) =>
    assert.rejects(
      sql.transaction((tx) => binder.writeRows(tx, NS, PROBE, rows, 1n)),
      (error: unknown) => error instanceof HaltError && error.code === code && error.ns === NS,
    );
  await halts(rowsOf({ id: "p1", _extra_bson: new Uint8Array([5, 0, 0, 0, 0]) }), "column-not-in-ddl");
  await halts(rowsOf({ id: "p1", amount_neg_zero: true }), "column-not-in-ddl");
  await halts(
    {
      ...rowsOf({ id: "p1" }),
      linkOwners: [{ link_id: "x", user_id: "65a000000000000000000001" }] as unknown as PgRows["linkOwners"],
    },
    "link-owner-pending",
  );
  const { rows } = await sql.query("SELECT 1 FROM bt.probe");
  assert.equal(rows.length, 0);
  await db.close();
});

// ------------------------------------------------- children and money anomalies

const contract = (() => {
  const checked = validateContract(
    JSON.parse(
      readFileSync(
        new URL("../../../packages/db/contracts/code/usermycashbacks.json", import.meta.url),
        "utf8",
      ),
    ),
  );
  assert.ok(checked.ok);
  return checked.contract;
})();
const UMC = { model: modelFor(contract), schema: "money_core" };
const UMC_NS = "gogocash.usermycashbacks";
const PARENT = "65a000000000000000000001";

function cashbackDoc(amounts: readonly number[]): Uint8Array {
  return new Uint8Array(
    BSON.serialize({
      _id: new ObjectId(PARENT),
      balance: amounts.map((amount, index) => ({
        _id: new ObjectId(`65a0000000000000000001${index.toString(16).padStart(2, "0")}`),
        amount: new Double(amount),
        currency: "THB",
      })),
      email: "synthetic@example.invalid",
    }),
  );
}

async function cashbackDb() {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  await sql.query("CREATE SCHEMA money_core");
  for (const statement of statementsOf(emitContract(contract, { schema: "money_core" }).sql)) {
    await sql.query(statement);
  }
  const draft = readFileSync(
    new URL("../../../packages/db/ddl/draft/sync.sql", import.meta.url),
    "utf8",
  );
  for (const statement of statementsOf(draft)) await sql.query(statement);
  return { db, sql };
}

test("child rows are replaced, not merged; anomalies upsert; a delete removes children first", async () => {
  const { db, sql } = await cashbackDb();
  const binder = createBinder();
  const write = (doc: Uint8Array, srcTs: bigint) =>
    sql.transaction((tx) => binder.writeRows(tx, UMC_NS, UMC, toPg(UMC.model, doc), srcTs));
  const children = async () =>
    (
      await sql.query<{ ordinal: number; amount: string }>(
        "SELECT ordinal, amount::text AS amount FROM money_core.usermycashbacks__balance ORDER BY ordinal",
      )
    ).rows.map((row) => [row.ordinal, row.amount]);

  await write(cashbackDoc([0.1 + 0.2, 5]), 1n);
  assert.deepEqual(await children(), [
    [0, "0.30000000000000004"],
    [1, "5"],
  ]);
  const anomalies = async () =>
    (
      await sql.query<Record<string, unknown>>(
        `SELECT collection, _id, path, f8_bits, shortest_decimal, proposed_minor::text AS proposed_minor, residue_class
         FROM sync.money_conversion_anomalies`,
      )
    ).rows;
  const [anomaly] = toPg(UMC.model, cashbackDoc([0.1 + 0.2, 5])).anomalies;
  assert.deepEqual(await anomalies(), [{ ...anomaly }]);

  await write(cashbackDoc([0.1 + 0.2]), 2n);
  assert.deepEqual(await children(), [[0, "0.30000000000000004"]]);
  assert.equal((await anomalies()).length, 1);
  const { rows } = await sql.query<{ _src_ts: bigint; balance_state: string }>(
    "SELECT _src_ts, balance_state FROM money_core.usermycashbacks",
  );
  assert.deepEqual(rows, [{ _src_ts: 2n, balance_state: "value" }]);

  await sql.transaction((tx) =>
    binder.deleteRows(
      tx,
      UMC_NS,
      UMC,
      new Uint8Array(BSON.serialize({ _id: new ObjectId(PARENT) })),
    ),
  );
  assert.deepEqual(await children(), []);
  const parents = await sql.query("SELECT 1 FROM money_core.usermycashbacks");
  assert.equal(parents.rows.length, 0);
  await db.close();
});
