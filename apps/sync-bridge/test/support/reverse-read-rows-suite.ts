// The reverse reader (#3016 R1; src/reverse/read-rows.ts), written once and
// run on two engines: PGlite in `npm test` (test/reverse-read-rows.test.ts)
// and a real postgres:18 in the pg tier (test/pg/reverse-read-rows.pg.test.ts).
//
// The tables are the emitter's own DDL (packages/db emitContract) for the
// synthetic all-types contract of the D2 property specs, the real
// usermycashbacks, withdraws and rewardlists contracts (rewardlists__data
// carries the derived numeric of a Mixed money leaf, #3026) and a namespace
// with no contract, codec columns included since #3026, and the money anomaly register
// (packages/db/ddl/draft/sync.sql). Every row is
// written by the real forward binder (src/apply/bind.ts). Every value is
// synthetic; generated documents come from the D2 generators.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";

import { BSON, Decimal128, ObjectId } from "mongodb";

import {
  BSON_TYPE,
  modelFor,
  newObjectId,
  rawOnlyModel,
  toMongo,
  toPg,
  TransformError,
  walkDocument,
  type PgCell,
  type PgRow,
  type PgRows,
  type TransformModel,
} from "../../../../packages/data-model/src/index.ts";
import {
  EXTRA_BSON,
  negZeroCell,
  subtypeCell,
  type SlotModel,
} from "../../../../packages/data-model/src/transform/model.ts";
import { keyPassesCheck } from "../../../../packages/data-model/src/transform/to-pg.ts";
import {
  arr,
  binary,
  date,
  decimal128,
  doc,
  double,
  int32,
  nul,
  objectId,
  str,
  sub,
  symbol,
} from "../../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import {
  allTypesContract,
  generateDocument,
  loadContract,
} from "../../../../packages/data-model/test/property/generators.ts";
import { createRng } from "../../../../packages/data-model/test/property/prng.ts";
import type { Contract } from "../../../../packages/db/src/contract.ts";
import { emitContract, quoteIdent } from "../../../../packages/db/src/index.ts";
import { createBinder, type TypedTarget } from "../../src/apply/bind.ts";
import { objectIdKey, toMongoCodec, type ReadRows } from "../../src/reverse/codec.ts";
import { ReverseError } from "../../src/reverse/project.ts";
import { createReadRows } from "../../src/reverse/read-rows.ts";
import type { SqlClient, SqlQueryable } from "../../src/sql/client.ts";
import { statementsOf } from "./applier-suite.ts";

export interface ReadRowsHarness {
  readonly sql: SqlClient;
  /**
   * A role the test may create. Roles are cluster-wide, so the pg tier makes
   * the name unique and drops it in `close`.
   */
  readonly role: string;
  close(): Promise<void>;
}
export type MakeReadRowsSql = () => Promise<ReadRowsHarness>;

const SCHEMA = "rr";

/** A namespace with no contract, as the loader plans it: (id__t, id) and the metadata columns. */
const RAW_CONTRACT: Contract = {
  contract_version: 1,
  transform_version: 1,
  relation: "v1",
  namespace: { db: "scratch", collection: "tmp" },
  source: "live",
  code_refs: [],
  options: {
    timestamps: false,
    autoIndex: false,
    versionKey: false,
    strict: false,
    collection_resolution: "explicit",
  },
  paths: [],
  indexes: [],
  collection_disposition: "migrate-as-fidelity",
};

const contracted = (label: string, contract: Contract) => [label, contract, modelFor(contract)] as const;
const CONTRACTS: readonly (readonly [string, Contract, TransformModel])[] = [
  contracted("all-types", allTypesContract()),
  ["raw-only", RAW_CONTRACT, rawOnlyModel(RAW_CONTRACT.namespace)],
  contracted("usermycashbacks", loadContract("usermycashbacks")),
  contracted("withdraws", loadContract("withdraws")),
  contracted("rewardlists", loadContract("rewardlists")),
];

const target = (model: TransformModel): TypedTarget => ({ model, schema: SCHEMA });
const ALL = target(CONTRACTS[0]![2]);
const RAW = target(CONTRACTS[1]![2]);
const nsOf = (model: TransformModel) => `scratch.${model.namespace.collection}`;

/**
 * Every codec column one table's slots could have, `_extra_bson` first: the
 * -0 flag beside every double, numeric, tagged and money-text column, a
 * superset of what the emitter writes (the reader's fidelity columns).
 * Dropped where present to stand for a draft from before #3026.
 */
function codecColumns(slots: readonly SlotModel[]): [string, string][] {
  const columns = new Map<string, string>([[EXTRA_BSON, "bytea"]]);
  for (const { shape } of slots) {
    if (shape.kind === "scalar") {
      if (shape.sql === "double" || shape.sql === "numeric") columns.set(negZeroCell(shape.column), "boolean");
      if (shape.sql === "bytea") columns.set(subtypeCell(shape.column), "smallint");
    } else if (shape.kind === "tagged") {
      columns.set(negZeroCell(shape.column), "boolean");
    } else if (shape.kind === "money-text") {
      columns.set(negZeroCell(shape.text), "boolean");
    }
  }
  return [...columns];
}

/** Each table of `model` with the slots that fill it. */
function tablesOf(model: TransformModel): [string, readonly SlotModel[]][] {
  return [
    [model.table, model.slots],
    ...model.slots.flatMap((slot): [string, readonly SlotModel[]][] =>
      slot.shape.kind === "children" ? [[slot.shape.child.table, slot.shape.child.slots]] : [],
    ),
  ];
}

const table = (name: string) => `${quoteIdent(SCHEMA)}.${quoteIdent(name)}`;

/** The D1 draft tables of every contract and the anomaly register; without `codec`, minus the codec columns. */
async function createTables(sql: SqlQueryable, codec: boolean): Promise<void> {
  await sql.query(`CREATE SCHEMA ${quoteIdent(SCHEMA)}`);
  for (const [, contract, model] of CONTRACTS) {
    for (const statement of statementsOf(emitContract(contract, { schema: SCHEMA }).sql)) {
      await sql.query(statement);
    }
    if (codec) continue;
    for (const [name, slots] of tablesOf(model)) {
      const columns = codecColumns(slots).map(([column]) => `DROP COLUMN IF EXISTS ${quoteIdent(column)}`);
      await sql.query(`ALTER TABLE ${table(name)} ${columns.join(", ")}`);
    }
  }
  const draft = readFileSync(new URL("../../../../packages/db/ddl/draft/sync.sql", import.meta.url), "utf8");
  for (const statement of statementsOf(draft)) await sql.query(statement);
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

/** The document's first _id element, alone: the documentKey the binder deletes by. */
function documentKey(raw: Uint8Array): Uint8Array {
  const id = walkDocument(raw).find(
    (el) => el.nameEnd - el.nameStart === 3 && String.fromCharCode(...raw.subarray(el.nameStart, el.nameEnd)) === "_id",
  );
  assert.ok(id !== undefined);
  return doc(raw.slice(id.nameStart - 1, id.valueEnd));
}

/** The parent's jsonb columns: derived, and normalized by Postgres, so compared as JSON. */
function jsonbColumns(model: TransformModel): Set<string> {
  return new Set([
    "_extra",
    ...model.slots.flatMap((slot) => (slot.shape.kind === "structured" && slot.shape.jsonb !== null ? [slot.shape.jsonb] : [])),
  ]);
}

function comparable(cells: Readonly<Record<string, PgCell>>, jsonb: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(cells).map(([column, cell]) => [
      column,
      jsonb.has(column) && typeof cell === "string" ? { jsonb: JSON.parse(cell) as unknown } : cell,
    ]),
  );
}

/**
 * Child rows grouped by table in layout order, each table's rows in their own
 * order (a stable sort). toPg emits a document's arrays in its stored order,
 * which a shuffled document changes; toMongo groups rows by table.
 */
function byLayout(model: TransformModel, rows: readonly PgRow[]): PgRow[] {
  const order = tablesOf(model).map(([name]) => name);
  return [...rows].sort((a, b) => order.indexOf(a.table) - order.indexOf(b.table));
}

/** The rows the reader gives back must be toPg's, cell for cell (jsonb as JSON), child tables in layout order. */
function assertSameRows(model: TransformModel, read: PgRows, written: PgRows, label: string): void {
  const jsonb = jsonbColumns(model);
  assert.equal(read.parent.table, written.parent.table, label);
  assert.deepEqual(comparable(read.parent.cells, jsonb), comparable(written.parent.cells, jsonb), label);
  assert.deepEqual(read.children, byLayout(model, written.children), label);
}

/** One REPEATABLE READ transaction, as the consumer reads. */
function snapshot<T>(sql: SqlClient, fn: (tx: SqlQueryable) => Promise<T>, setup: readonly string[] = []): Promise<T> {
  return sql.transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    for (const statement of setup) await tx.query(statement);
    return fn(tx);
  });
}

/** `tx`, recording the text of each statement it runs into `texts`. */
function recording(tx: SqlQueryable, texts: string[]): SqlQueryable {
  return {
    query: (text, params) => {
      texts.push(text);
      return tx.query(text, params);
    },
  };
}

/** A ReverseError codec-failed whose whole message is the code and the data-model code. */
function refusal(detail: string) {
  return (error: unknown) =>
    error instanceof ReverseError &&
    error.code === "codec-failed" &&
    error.detail === detail &&
    error.message === `codec-failed ${detail}`;
}

const CASES = Number(process.env.SYNC_BRIDGE_READ_ROWS_CASES ?? "240");
const SEED = Number(process.env.SYNC_BRIDGE_READ_ROWS_SEED ?? "12310") >>> 0;
/** The seed of case `index`, as packages/data-model/test/property/prng.ts derives it. */
const caseSeed = (seed: number, index: number) => (seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;

// Hex ObjectIds for the hand-built documents.
const OID_1 = "65e000000000000000000001";
const OID_2 = "65e000000000000000000002";
const oidBytes = (hex: string) => ObjectId.createFromHexString(hex).id;
const decimal = (text: string) => Decimal128.fromString(text).bytes;
/** 9999-12-31T23:59:59.999Z, PG's last instant (294276 AD, past int64 µs) and its first (4714 BC). */
const LAST_9999_MS = 253_402_300_799_999n;
const PG_LAST_MS = 9_224_318_016_000_000n - 1n;
const PG_FIRST_MS = -210_866_803_200_000n;

/**
 * -0 in a float8 column, a money double -0 (numeric plus its flag), 1.0, the
 * 9999 boundary, text that starts with U+FEFF, an explicit null, three child
 * rows.
 */
const DOC_1 = doc(
  objectId("_id", oidBytes(OID_1)),
  double("f_double", -0),
  str("f_string", new TextEncoder().encode("สวัสดี")),
  nul("f_oid"),
  date("f_date", LAST_9999_MS),
  decimal128("f_decimal", decimal("1.0")),
  binary("f_bin", 4, [1, 2, 3]),
  symbol("f_symbol", [0xef, 0xbb, 0xbf, 0x73]),
  str("currency", "THB"),
  double("f_money", -0),
  nul("f_obj"),
  arr(
    "lines",
    ...[0, 1, 2].map((n) => (name: string) =>
      sub(name, objectId("_id", oidBytes(`65e0000000000000000001${n}0`)), int32("amount", n * 10), str("note", `line ${n}`)),
    ),
  ),
  arr("vals", (name) => double(name, -0), (name) => double(name, 1.5), (name) => double(name, 2.25)),
  date("expires", LAST_9999_MS),
);

/** 1.00 beside DOC_1's 1.0, a double float8 text would round, +0, PG's first and last instants, missing fields and an empty child array. */
const DOC_2 = doc(
  objectId("_id", oidBytes(OID_2)),
  double("f_double", 0.1 + 0.2),
  date("f_date", PG_LAST_MS),
  decimal128("f_decimal", decimal("1.00")),
  binary("f_bin", 0, [9]),
  double("f_money", 0),
  arr("lines"),
  date("expires", PG_FIRST_MS),
);

export function reverseReadRowsSuite(make: MakeReadRowsSql, engine: "pglite" | "pg"): void {
  const withDb = (name: string, fn: (h: ReadRowsHarness, t: TestContext) => Promise<void>, codec = true) =>
    test(`${engine}: ${name}`, { timeout: 600_000 }, async (t) => {
      const h = await make();
      try {
        await createTables(h.sql, codec);
        await fn(h, t);
      } finally {
        await h.close();
      }
    });

  const write = (sql: SqlClient, t: TypedTarget, rows: PgRows, srcTs = 1n) =>
    sql.transaction((tx) => createBinder().writeRows(tx, nsOf(t.model), t, rows, srcTs));

  withDb(
    `generated documents survive toPg, the forward binder, readRows and toMongo byte for byte (${CASES} cases, seed ${SEED})`,
    async ({ sql }, t) => {
      const binder = createBinder();
      const readers = new Map(CONTRACTS.map(([label, , model]) => [label, createReadRows(target(model))]));
      const seen = { written: 0, refused: 0, keyCheck: 0, envelope: 0, negZero: 0, subtype: 0, children: 0, nullPresent: 0, ejsonExtras: 0, moneyCopy: 0 };
      for (let index = 0; index < CASES; index += 1) {
        const [label, , model] = CONTRACTS[index % CONTRACTS.length]!;
        const where = `${label}: SYNC_BRIDGE_READ_ROWS_SEED=${SEED} case ${index}`;
        const rng = createRng(caseSeed(SEED, index));
        const raw = generateDocument(rng, model);
        let rows: PgRows;
        try {
          rows = toPg(model, raw);
        } catch (error) {
          // The codec's refusals by design (packages/data-model roundtrip
          // property spec): an _id with no canonical key text, or one whose
          // key text another type's _id could share.
          const code = (error as { code?: unknown }).code;
          assert.ok(code === "id-unrepresentable" || code === "id-ambiguous", `${where}: toPg threw ${String(code)}`);
          seen.refused += 1;
          continue;
        }
        // D1's key CHECK refuses a non-hex key in an ObjectId table; the loader fails such a document too.
        if (!keyPassesCheck(model, rows)) {
          seen.keyCheck += 1;
          continue;
        }
        const typed = target(model);
        const ns = nsOf(model);
        await sql.transaction((tx) => binder.writeRows(tx, ns, typed, rows, BigInt(index + 1)));
        const docId = rows.parent.cells[model.slots[0]!.columns.at(-1)!] as string;
        const read = await snapshot(sql, (tx) => readers.get(label)!(tx, docId));
        assert.ok(read !== null, `${where}: the written row reads as gone`);
        assertSameRows(model, read, rows, where);
        assert.ok(sameBytes(toMongo(model, read), raw), `${where}: bytes differ`);

        seen.written += 1;
        const all = [read.parent, ...read.children].map((row) => Object.keys(row.cells));
        if (all.some((columns) => columns.includes(EXTRA_BSON))) seen.envelope += 1;
        if (all.some((columns) => columns.some((column) => column.endsWith("_neg_zero")))) seen.negZero += 1;
        if (all.some((columns) => columns.some((column) => column.endsWith("__subtype")))) seen.subtype += 1;
        if (read.children.length > 0) seen.children += 1;
        if ((read.parent.cells._null_present as readonly string[]).length > 0) seen.nullPresent += 1;
        if (typeof read.parent.cells._extra_ejson === "string") seen.ejsonExtras += 1;
        // A Mixed money leaf's derived numeric (rewardlists__data.reward, #3026).
        if (read.children.some((row) => row.table === "rewardlists__data" && typeof row.cells.reward === "string")) {
          seen.moneyCopy += 1;
        }

        await sql.transaction((tx) => binder.deleteRows(tx, ns, typed, documentKey(raw)));
        assert.equal(await snapshot(sql, (tx) => readers.get(label)!(tx, docId)), null, `${where}: a deleted row reads back`);
      }
      t.diagnostic(`routes ${JSON.stringify(seen)}`);
      // The generators reach every route the reader must carry, not only the
      // easy one. About one written document in fifty holds a -0 a numeric
      // column flags, so that route is required of long runs only; the
      // hand-built documents below cover it in every run.
      if (CASES >= 200) {
        for (const [route, count] of Object.entries(seen)) {
          if (route === "refused" || route === "keyCheck" || (route === "negZero" && CASES < 1_000)) continue;
          assert.ok(count > 0, `no case reached ${route}`);
        }
      }
      assert.ok(seen.written >= CASES * 0.8, `only ${seen.written} of ${CASES} cases were written`);
    },
  );

  withDb("-0, 1.0 against 1.00, the 9999-12-31T23:59:59.999 boundary, null against missing and child order come back exactly, in any session", async ({ sql }) => {
    const rows1 = toPg(ALL.model, DOC_1);
    const rows2 = toPg(ALL.model, DOC_2);
    await write(sql, ALL, rows1);
    await write(sql, ALL, rows2);
    const readRows = createReadRows(ALL);
    const hostile = [
      "SET LOCAL extra_float_digits = -15",
      "SET LOCAL TimeZone = 'Pacific/Kiritimati'",
      "SET LOCAL bytea_output = 'escape'",
      "SET LOCAL DateStyle = 'SQL, DMY'",
      "SET LOCAL IntervalStyle = 'sql_standard'",
    ];
    for (const setup of [[], hostile]) {
      const [read1, read2] = await snapshot(sql, async (tx) => [await readRows(tx, OID_1), await readRows(tx, OID_2)], setup);
      assert.ok(read1 !== null && read2 !== null);
      const c1 = read1.parent.cells;
      const c2 = read2.parent.cells;

      // float8 is exact: -0 keeps its sign, and every digit stays whatever extra_float_digits is.
      assert.ok(Object.is(c1.f_double, -0));
      assert.equal(c2.f_double, 0.30000000000000004);
      // numeric holds -0 as '0' and the flag, +0 as '0' alone.
      assert.equal(c1.f_money, "0");
      assert.equal(c1.f_money_neg_zero, true);
      assert.equal(c2.f_money, "0");
      assert.ok(!("f_money_neg_zero" in c2));
      // numeric keeps its scale.
      assert.equal(c1.f_decimal, "1.0");
      assert.equal(c2.f_decimal, "1.00");
      // Epoch microseconds, exact at the 9999 boundary and past int64 at PG's last instant.
      assert.equal(c1.f_date, LAST_9999_MS * 1000n);
      assert.equal(c1._ttl_expires_at, (LAST_9999_MS + 60_000n) * 1000n);
      assert.equal(c2.f_date, PG_LAST_MS * 1000n);
      assert.ok((c2.f_date as bigint) > 2n ** 63n - 1n);
      assert.equal(c2.expires, PG_FIRST_MS * 1000n);
      // A leading byte order mark is part of the text.
      assert.equal(c1.f_symbol, "\uFEFFs");
      // A binary subtype rides beside its bytea; subtype 0 has no cell.
      assert.deepEqual(c1.f_bin, new Uint8Array([1, 2, 3]));
      assert.equal(c1.f_bin__subtype, 4);
      assert.ok(!("f_bin__subtype" in c2));
      // Explicit null against missing: _null_present and <f>_state.
      assert.equal(c1.f_oid, null);
      assert.deepEqual(c1._null_present, ["f_oid"]);
      assert.deepEqual(c2._null_present, []);
      assert.equal(c2.f_string, null);
      assert.equal(c1.f_obj_state, "null");
      assert.equal(c2.f_obj_state, "missing");
      assert.equal(c1.lines_state, "value");
      assert.equal(c2.lines_state, "empty");
      assert.equal(c2.vals_state, "missing");
      // Child rows: lines then vals (layout order), each by ordinal.
      assert.deepEqual(
        read1.children.map((row) => [row.table, row.cells.ordinal, row.cells.note ?? row.cells.value]),
        [
          ["d2_all_types__lines", 0, "line 0"],
          ["d2_all_types__lines", 1, "line 1"],
          ["d2_all_types__lines", 2, "line 2"],
          ["d2_all_types__vals", 0, "0"],
          ["d2_all_types__vals", 1, "1.5"],
          ["d2_all_types__vals", 2, "2.25"],
        ],
      );
      assert.equal(read1.children[3]!.cells.value_neg_zero, true);
      assert.deepEqual(read2.children, []);

      assertSameRows(ALL.model, read1, rows1, "DOC_1");
      assertSameRows(ALL.model, read2, rows2, "DOC_2");
      assert.ok(sameBytes(toMongo(ALL.model, read1), DOC_1));
      assert.ok(sameBytes(toMongo(ALL.model, read2), DOC_2));
    }

    // The consumer's codec, over this reader, rebuilds the same bytes.
    const codec = toMongoCodec(ALL.model, readRows, objectIdKey);
    const bytes = await snapshot(sql, (tx) => codec.read(tx, OID_1));
    assert.ok(bytes !== null && sameBytes(bytes, DOC_1));
  });

  withDb("a gone row reads as null: never written, or deleted by the forward binder", async ({ sql }) => {
    const readRows = createReadRows(ALL);
    assert.equal(await snapshot(sql, (tx) => readRows(tx, OID_1)), null);
    await write(sql, ALL, toPg(ALL.model, DOC_1));
    assert.ok((await snapshot(sql, (tx) => readRows(tx, OID_1))) !== null);
    await sql.transaction((tx) => createBinder().deleteRows(tx, nsOf(ALL.model), ALL, documentKey(DOC_1)));
    assert.equal(await snapshot(sql, (tx) => readRows(tx, OID_1)), null);
    const { rows } = await sql.query(`SELECT 1 FROM ${table("d2_all_types__lines")}`);
    assert.equal(rows.length, 0);
    assert.equal(await snapshot(sql, (tx) => toMongoCodec(ALL.model, readRows, objectIdKey).read(tx, OID_1)), null);
  });

  withDb(
    "the D1 draft without the codec columns refuses fidelity-column-missing, value-free, before any row is read",
    async ({ sql }) => {
      // DOC_2 without its -0, subtype and envelope needs: the binder can write it to the draft.
      const plain = doc(objectId("_id", oidBytes(OID_2)), str("f_string", "visible-value"));
      const rows = toPg(ALL.model, plain);
      assert.ok(!(EXTRA_BSON in rows.parent.cells));
      await write(sql, ALL, rows);
      const readRows = createReadRows(ALL);
      for (const docId of [OID_2, OID_1]) {
        const failed = await snapshot(sql, (tx) => readRows(tx, docId)).then(
          () => null,
          (error: unknown) => error,
        );
        assert.ok(refusal("fidelity-column-missing")(failed), `${docId}: ${String(failed)}`);
        assert.ok(!(failed as Error).message.includes("visible"));
      }
      await assert.rejects(
        snapshot(sql, (tx) => toMongoCodec(ALL.model, readRows, objectIdKey).read(tx, OID_2)),
        refusal("fidelity-column-missing"),
      );
    },
    false,
  );

  withDb("each fidelity column the model can need refuses when dropped; one it cannot need is not read", async ({ sql }) => {
    await write(sql, ALL, toPg(ALL.model, DOC_1));
    const drop = (name: string, column: string) => sql.query(`ALTER TABLE ${table(name)} DROP COLUMN ${quoteIdent(column)}`);
    const add = (name: string, column: string, type: string) =>
      sql.query(`ALTER TABLE ${table(name)} ADD COLUMN ${quoteIdent(column)} ${type}`);
    const needed: [string, string, string][] = [
      ["d2_all_types", "_extra_bson", "bytea"],
      ["d2_all_types", "f_money_neg_zero", "boolean"],
      ["d2_all_types", "f_tag_neg_zero", "boolean"],
      ["d2_all_types", "f_atomic_text_neg_zero", "boolean"],
      ["d2_all_types", "f_bin__subtype", "smallint"],
      ["d2_all_types__lines", "_extra_bson", "bytea"],
      ["d2_all_types__lines", "amount_neg_zero", "boolean"],
      ["d2_all_types__vals", "value_neg_zero", "boolean"],
    ];
    for (const [name, column, type] of needed) {
      await drop(name, column);
      // A fresh reader: a shape is cached once it is complete.
      await assert.rejects(snapshot(sql, (tx) => createReadRows(ALL)(tx, OID_1)), refusal("fidelity-column-missing"), column);
      await add(name, column, type);
    }
    // float8 keeps -0, a decimal is never -0 in numeric, an untagged money
    // text is a string: the draft has no flag there, and the reader reads none.
    const { rows: unneeded } = await sql.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = $1 AND table_name = 'd2_all_types' AND column_name = ANY ($2::text[])`,
      [SCHEMA, ["f_double_neg_zero", "f_decimal_neg_zero", "f_money_text_text_neg_zero"]],
    );
    assert.deepEqual(unneeded, []);
    // The drops above took DOC_1's flags and subtype with them: write it again.
    await write(sql, ALL, toPg(ALL.model, DOC_1), 2n);
    const read = await snapshot(sql, (tx) => createReadRows(ALL)(tx, OID_1));
    assert.ok(read !== null && sameBytes(toMongo(ALL.model, read), DOC_1));

    // Any other model column is column-missing; no table at all is table-missing.
    await drop("d2_all_types__lines", "note");
    await assert.rejects(snapshot(sql, (tx) => createReadRows(ALL)(tx, OID_1)), refusal("column-missing"));
    await assert.rejects(
      snapshot(sql, (tx) => createReadRows({ model: ALL.model, schema: "absent" })(tx, OID_1)),
      refusal("table-missing"),
    );
  });

  withDb("two parent rows for one doc_id (a type-tagged key) are key-ambiguous; one reads back exactly", async ({ sql }) => {
    const asString = doc(str("_id", OID_1), int32("n", 1));
    const asObjectId = doc(objectId("_id", oidBytes(OID_1)), int32("n", 2));
    const readRows = createReadRows(RAW);
    await write(sql, RAW, toPg(RAW.model, asString));
    const one = await snapshot(sql, (tx) => readRows(tx, OID_1));
    assert.ok(one !== null && sameBytes(toMongo(RAW.model, one), asString));
    assert.equal(one.parent.cells.id__t, BSON_TYPE.string);
    await write(sql, RAW, toPg(RAW.model, asObjectId));
    await assert.rejects(
      snapshot(sql, (tx) => readRows(tx, OID_1)),
      (error: unknown) => error instanceof ReverseError && error.code === "key-ambiguous" && error.message === "key-ambiguous",
    );
  });

  withDb("a role with only SELECT on the tables reads every type: no superuser function is needed", async ({ sql, role }) => {
    await write(sql, ALL, toPg(ALL.model, DOC_1));
    await sql.query(`CREATE ROLE ${quoteIdent(role)} NOLOGIN`);
    await sql.query(`GRANT USAGE ON SCHEMA ${quoteIdent(SCHEMA)} TO ${quoteIdent(role)}`);
    await sql.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${quoteIdent(SCHEMA)} TO ${quoteIdent(role)}`);
    const read = await snapshot(sql, (tx) => createReadRows(ALL)(tx, OID_1), [`SET LOCAL ROLE ${quoteIdent(role)}`]);
    assert.ok(read !== null && sameBytes(toMongo(ALL.model, read), DOC_1));
  });

  withDb("a transaction below REPEATABLE READ is refused at its first read, before any other statement; the check runs once per transaction", async ({ sql }) => {
    await write(sql, ALL, toPg(ALL.model, DOC_1));
    const readRows = createReadRows(ALL);
    const refused = refusal("isolation-below-repeatable-read");
    // READ COMMITTED (the default) and READ UNCOMMITTED take a snapshot per
    // statement: the parent row and its child rows could come from different commits.
    for (const level of [null, "READ COMMITTED", "READ UNCOMMITTED"]) {
      const texts: string[] = [];
      const failed = await sql
        .transaction(async (tx) => {
          if (level !== null) await tx.query(`SET TRANSACTION ISOLATION LEVEL ${level}`);
          return readRows(recording(tx, texts), OID_1);
        })
        .then(
          () => null,
          (error: unknown) => error,
        );
      assert.ok(refused(failed), `${String(level)}: ${String(failed)}`);
      assert.equal(texts.length, 1, `${String(level)}: the check is the only statement`);
    }
    // Through the consumer's codec.
    await assert.rejects(
      sql.transaction((tx) => toMongoCodec(ALL.model, readRows, objectIdKey).read(tx, OID_1)),
      refused,
    );
    // The pool-level client is no transaction whatever its default level: each
    // statement on it autocommits under its own snapshot. One whose statements
    // report REPEATABLE READ (default_transaction_isolation) is refused too,
    // before any statement, and is not remembered as checked.
    const outside = refusal("transaction-missing");
    await assert.rejects(readRows(sql, OID_1), outside);
    await snapshot(sql, async (tx) => {
      const texts: string[] = [];
      const pool: SqlClient = { ...recording(tx, texts), transaction: (fn) => sql.transaction(fn) };
      for (let k = 0; k < 2; k += 1) await assert.rejects(readRows(pool, OID_1), outside);
      assert.deepEqual(texts, []);
    });

    // REPEATABLE READ and SERIALIZABLE read, and each transaction is checked once.
    for (const level of ["REPEATABLE READ", "SERIALIZABLE"]) {
      const texts: string[] = [];
      const reads = await sql.transaction(async (tx) => {
        await tx.query(`SET TRANSACTION ISOLATION LEVEL ${level}`);
        const seen = recording(tx, texts);
        return [await readRows(seen, OID_1), await readRows(seen, OID_2), await readRows(seen, OID_1)];
      });
      assert.ok(reads[0] !== null && sameBytes(toMongo(ALL.model, reads[0]), DOC_1), level);
      assert.equal(reads[1], null, level);
      assert.equal(texts.filter((text) => text.includes("transaction_isolation")).length, 1, level);
    }
  });

  withDb("child rows come back by ordinal when the heap holds them out of order", async ({ sql }) => {
    await write(sql, ALL, toPg(ALL.model, DOC_1));
    // Each child table's rows stored again, highest ordinal first.
    for (const name of ["d2_all_types__lines", "d2_all_types__vals"]) {
      await sql.transaction(async (tx) => {
        await tx.query(`CREATE TEMP TABLE kept ON COMMIT DROP AS SELECT * FROM ${table(name)}`);
        await tx.query(`DELETE FROM ${table(name)}`);
        await tx.query(`INSERT INTO ${table(name)} SELECT * FROM kept ORDER BY ordinal DESC`);
      });
    }
    // A sequential scan only (PGlite's default turns enable_seqscan off), so
    // a statement without ORDER BY returns the heap order.
    const heapOrder = [
      "SET LOCAL enable_seqscan = on",
      "SET LOCAL enable_indexscan = off",
      "SET LOCAL enable_indexonlyscan = off",
      "SET LOCAL enable_bitmapscan = off",
    ];
    for (const name of ["d2_all_types__lines", "d2_all_types__vals"]) {
      const scan = `SELECT ordinal FROM ${table(name)} WHERE parent_id = $1::text`;
      const heap = await snapshot(
        sql,
        async (tx) => (await tx.query<{ ordinal: number }>(scan, [OID_1])).rows.map((row) => row.ordinal),
        heapOrder,
      );
      assert.deepEqual(heap, [2, 1, 0], `${name}: the heap holds the rows out of ordinal order`);
    }
    const read = await snapshot(sql, (tx) => createReadRows(ALL)(tx, OID_1), heapOrder);
    assert.ok(read !== null);
    assert.deepEqual(
      read.children.map((row) => [row.table, row.cells.ordinal]),
      [
        ["d2_all_types__lines", 0],
        ["d2_all_types__lines", 1],
        ["d2_all_types__lines", 2],
        ["d2_all_types__vals", 0],
        ["d2_all_types__vals", 1],
        ["d2_all_types__vals", 2],
      ],
    );
    assert.ok(sameBytes(toMongo(ALL.model, read), DOC_1));
  });

  withDb("a PG-native ObjectId and a leftover-µs timestamptz reverse through toMongoCodec", async ({ sql }) => {
    const nowMs = 1_700_000_123_456;
    const minted = newObjectId(nowMs);
    const hex = minted.toHexString();
    const dateMs = 1_700_000_000_000n;
    const leftoverMicros = dateMs * 1000n + 500n;
    const raw = doc(
      objectId("_id", minted.id),
      date("f_date", dateMs),
      arr(
        "lines",
        (name) =>
          sub(
            name,
            objectId("_id", oidBytes("65e000000000000000000010")),
            int32("amount", 1),
            str("note", "when"),
            date("when", dateMs),
          ),
      ),
    );
    await write(sql, ALL, toPg(ALL.model, raw));
    const readRows = createReadRows(ALL);
    const overlayLeftover: ReadRows = async (tx, docId) => {
      const rows = await readRows(tx, docId);
      if (rows === null) return null;
      return {
        ...rows,
        parent: { table: rows.parent.table, cells: { ...rows.parent.cells, f_date: leftoverMicros } },
        children: rows.children.map((row) =>
          typeof row.cells.when === "bigint" ? { table: row.table, cells: { ...row.cells, when: leftoverMicros } } : row,
        ),
      };
    };
    const leftover = await snapshot(sql, (tx) => overlayLeftover(tx, hex));
    assert.ok(leftover !== null);
    assert.throws(
      () => toMongo(ALL.model, leftover),
      (error: unknown) => error instanceof TransformError && error.code === "sub-millisecond",
    );
    const codec = toMongoCodec(ALL.model, overlayLeftover, objectIdKey);
    const bytes = await snapshot(sql, (tx) => codec.read(tx, hex));
    assert.ok(bytes !== null);
    const parsed = BSON.deserialize(bytes, {
      promoteValues: false,
      promoteBuffers: false,
      promoteLongs: false,
      bsonRegExp: true,
    }) as { _id: ObjectId; f_date: Date; lines: { when: Date }[] };
    assert.ok(parsed._id instanceof ObjectId);
    assert.equal(parsed._id.toHexString(), hex);
    assert.equal(parsed._id.getTimestamp().getTime(), Math.floor(nowMs / 1000) * 1000);
    assert.ok(parsed.f_date instanceof Date);
    assert.equal(parsed.f_date.getTime(), Number(dateMs));
    assert.ok(parsed.lines[0]!.when instanceof Date);
    assert.equal(parsed.lines[0]!.when.getTime(), Number(dateMs));
  });
}
