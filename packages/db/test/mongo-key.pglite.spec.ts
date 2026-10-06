import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { modelFor } from "../../data-model/src/transform/model.ts";
import type { PgCell } from "../../data-model/src/transform/rows.ts";
import { toPg } from "../../data-model/src/transform/to-pg.ts";
import {
  arr,
  bool,
  code,
  date,
  decimal128,
  doc,
  double,
  doubleBits,
  int32,
  int64,
  nul,
  objectId,
  str,
  sub,
  symbol,
  undef,
} from "../../data-model/test/fixtures/raw-bson-writer.ts";
import type { Contract, ContractIndex } from "../src/contract.ts";
import { emitContract } from "../src/ddl/emit.ts";
import { quoteIdent } from "../src/ddl/identifiers.ts";
import { keyFunctions, MONGO_KEY_ERRORS } from "../src/ddl/mongo-key.ts";
import { contract, index, OBJECT_ID, path, rawOnly } from "./fixtures.ts";

// The (type_class, canonical_value) unique key (#3026, plan §4) on
// PostgreSQL 18 (PGlite 0.3.16), against the #3029 census evaluator
// (scripts/migration/lib/uniqueness.mjs) on one shared fixture set. Every
// document goes through the real D2 codec (packages/data-model toPg) into the
// emitted table, so the rows are the ones the loader and the bridge write.
// For each case Postgres must refuse a duplicate exactly when the census
// counts one, and accept the documents exactly when it counts none. A value
// the key cannot read from its cells (held in bytes or in the row's extras,
// or a non-empty array Mongo keys element by element) fails closed with its
// own SQLSTATE instead of being keyed by a guess. All values are synthetic.

/** The census evaluator: plain .mjs outside this workspace's type program, loaded at run time. */
interface CensusCheck {
  readonly status: string;
  readonly duplicate_keys?: number;
}
interface CensusResult {
  readonly sections: {
    readonly uniqueness: {
      readonly namespaces: readonly {
        readonly checks: readonly CensusCheck[];
      }[];
    };
  };
}
interface Census {
  namespace(ns: string, metadata: unknown): void;
  push(ns: string, raw: Uint8Array): void;
  finish(): CensusResult;
}
const censusLib = (file: string) =>
  new URL(`../../../scripts/migration/lib/${file}`, import.meta.url).href;
const { createCensus } = (await import(censusLib("engine.mjs"))) as {
  createCensus(options: unknown): Census;
};
const { createUniquenessScan } = (await import(
  censusLib("uniqueness.mjs")
)) as { createUniquenessScan(options: { intended: unknown[] }): unknown };

const SCHEMA = "mk";
const DB = "mk";
const RUN_KEY = new Uint8Array(32).fill(7);
const TIMEOUT = 120_000;

/** Every field shape a unique can key: numeric-tagged, text-tagged, Mixed, and a case-insensitive text. */
const PATHS = [
  OBJECT_ID,
  path(["n"], ["double", "int", "long", "decimal"]),
  path(
    ["s"],
    [
      "string",
      "objectId",
      "symbol",
      "javascript",
      "bool",
      "date",
      "int",
      "double",
    ],
  ),
  path(["m"], ["mixed"]),
  path(["c"], ["string", "int"]),
  path(["o"], ["object"]),
  path(["o", "k"], ["string"]),
];

const LIVE = { unique: true, source: "live" } as const;
const INDEXES = {
  n: index("n_1", [["n", 1]], LIVE),
  s: index("s_1", [["s", 1]], LIVE),
  m: index("m_1", [["m", 1]], LIVE),
  c: index("c_ci", [["c", 1]], {
    ...LIVE,
    collation: { locale: "en", strength: 2 },
  }),
  s_sparse: index("s_sparse", [["s", 1]], { ...LIVE, sparse: true }),
  m_sparse: index("m_sparse", [["m", 1]], { ...LIVE, sparse: true }),
  m_partial: index("m_partial", [["m", 1]], {
    ...LIVE,
    partialFilterExpression: { m: { $exists: true } },
  }),
  s_n: index(
    "s_1_n_1",
    [
      ["s", 1],
      ["n", 1],
    ],
    LIVE,
  ),
  // A nested key under a subdocument and under a Mixed field (path overload).
  ok: index("o.k_1", [["o.k", 1]], LIVE),
  mk: index("m.k_1", [["m.k", 1]], LIVE),
  // $type on a Mixed field, through the derived jsonb (partial-filter.ts).
  m_type: index("m_type", [["m", 1]], {
    ...LIVE,
    partialFilterExpression: { m: { $type: "objectId" } },
  }),
} satisfies Record<string, ContractIndex>;
type Case = keyof typeof INDEXES | "id";

/** One table per index, so no other unique interferes with a case. */
const CONTRACTS = new Map<Case, Contract>([
  ...Object.entries(INDEXES).map(
    ([name, spec]) =>
      [name as Case, contract(`mk_${name}`, PATHS, [spec])] as const,
  ),
  ["id", rawOnly("mk_id", "apps/api/src/mongo-key-fixture.ts")],
]);
/** The census's view of the raw-only table's key: Mongo's own _id index. */
const ID_INDEX = index("_id_", [["_id", 1]], LIVE);

/** A synthetic ObjectId: "mk", eight zero bytes, then n as two bytes. */
const oid = (n: number) => {
  const bytes = Uint8Array.of(0x6d, 0x6b, ...new Array<number>(10).fill(0));
  new DataView(bytes.buffer).setUint16(10, n);
  return bytes;
};
const hex = (n: number) => Buffer.from(oid(n)).toString("hex");
let next = 0;
/** A document with a fresh ObjectId _id. */
const d = (...fields: Uint8Array[]) => {
  next += 1;
  return doc(objectId("_id", oid(next)), ...fields);
};

/** Decimal128 bytes from a coefficient below 2^64 and an exponent (BID, little-endian). */
function decimal(coefficient: bigint, exponent: number): Uint8Array {
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  view.setBigUint64(0, coefficient, true);
  view.setBigUint64(8, BigInt(exponent + 6176) << 49n, true);
  return out;
}
const DECIMAL_NAN = Uint8Array.from([...new Array(15).fill(0), 0x7c]);
const utf8 = (text: string) => new TextEncoder().encode(text);

type Verdict = "accept" | "refuse";
interface KeyCase {
  readonly name: string;
  readonly on: Case;
  readonly docs: readonly Uint8Array[];
  /** What the census decides, and Postgres must decide too; or the SQLSTATE a fail-closed value raises. */
  readonly expect: Verdict | `fail-closed ${string}`;
}

// One case per line: a table reads better than its wrapped form.
// prettier-ignore
const CASES: readonly KeyCase[] = [
  // Numbers: one class, keyed by the shortest decimal (5 = 5.0 = 5n, -0 = 0, NaN = NaN).
  { name: "Int32 5 and Double 5.0", on: "n", docs: [d(int32("n", 5)), d(double("n", 5))], expect: "refuse" },
  { name: "Int32 5 and Int64 5", on: "n", docs: [d(int32("n", 5)), d(int64("n", 5n))], expect: "refuse" },
  { name: "Double 5.0 and Decimal128 5.0", on: "n", docs: [d(double("n", 5)), d(decimal128("n", decimal(50n, -1)))], expect: "refuse" },
  { name: "Double -0 and Int32 0", on: "n", docs: [d(double("n", -0)), d(int32("n", 0))], expect: "refuse" },
  { name: "Double NaN and Decimal128 NaN", on: "n", docs: [d(double("n", Number.NaN)), d(decimal128("n", DECIMAL_NAN))], expect: "refuse" },
  { name: "NaN and Infinity", on: "n", docs: [d(double("n", Number.NaN)), d(double("n", Number.POSITIVE_INFINITY))], expect: "accept" },
  { name: "Infinity and -Infinity", on: "n", docs: [d(double("n", Number.POSITIVE_INFINITY)), d(double("n", Number.NEGATIVE_INFINITY))], expect: "accept" },
  { name: "Double 0.1 and Decimal128 0.1", on: "n", docs: [d(double("n", 0.1)), d(decimal128("n", decimal(1n, -1)))], expect: "refuse" },
  { name: "Int64 2^53+1 and Double 2^53", on: "n", docs: [d(int64("n", 2n ** 53n + 1n)), d(double("n", 2 ** 53))], expect: "accept" },
  { name: "Double 1.5 and Decimal128 1.50", on: "n", docs: [d(double("n", 1.5)), d(decimal128("n", decimal(150n, -2)))], expect: "refuse" },
  { name: "Double 1e19 and Decimal128 10^19", on: "n", docs: [d(double("n", 1e19)), d(decimal128("n", decimal(10n ** 19n, 0)))], expect: "refuse" },
  { name: "a Decimal128 1E+21 kept in the fidelity columns", on: "n", docs: [d(decimal128("n", decimal(1n, 21)))], expect: "fail-closed MK001" },
  { name: "missing and explicit null", on: "n", docs: [d(), d(nul("n"))], expect: "refuse" },
  { name: "explicit null and undefined", on: "s", docs: [d(nul("s")), d(undef("s"))], expect: "refuse" },
  { name: "missing and Int32 0", on: "n", docs: [d(), d(int32("n", 0))], expect: "accept" },
  { name: "a NaN payload kept in the fidelity columns", on: "n", docs: [d(doubleBits("n", 0x7ff8000000000001n))], expect: "fail-closed MK001" },
  // A multi-typed text column: the class keeps types apart, numbers still compare by value.
  { name: "ObjectId and its hex string", on: "s", docs: [d(objectId("s", oid(900))), d(str("s", hex(900)))], expect: "accept" },
  { name: "'a' and 'A' without a collation", on: "s", docs: [d(str("s", "a")), d(str("s", "A"))], expect: "accept" },
  { name: "string and symbol 'a'", on: "s", docs: [d(str("s", "a")), d(symbol("s", "a"))], expect: "refuse" },
  { name: "string and code 'a'", on: "s", docs: [d(str("s", "a")), d(code("s", "a"))], expect: "accept" },
  { name: "true and 'true'", on: "s", docs: [d(bool("s", 1)), d(str("s", "true"))], expect: "accept" },
  { name: "Int32 7 and Double 7.0 in a text column", on: "s", docs: [d(int32("s", 7)), d(double("s", 7))], expect: "refuse" },
  { name: "a date and the int of its milliseconds", on: "s", docs: [d(date("s", 0n)), d(int32("s", 0))], expect: "accept" },
  { name: "one date twice", on: "s", docs: [d(date("s", 86_400_000n)), d(date("s", 86_400_000n))], expect: "refuse" },
  { name: "a string holding NUL", on: "s", docs: [d(str("s", [0x61, 0x00, 0x62]))], expect: "fail-closed MK001" },
  // Strength 2: ASCII-lowercased strings, as the census and lower() under "C" both fold.
  { name: "'Ab' and 'aB' under strength 2", on: "c", docs: [d(str("c", "Ab")), d(str("c", "aB"))], expect: "refuse" },
  { name: "non-ASCII case under strength 2", on: "c", docs: [d(str("c", utf8("É"))), d(str("c", utf8("é")))], expect: "accept" },
  { name: "Int32 1 and '1' under strength 2", on: "c", docs: [d(int32("c", 1)), d(str("c", "1"))], expect: "accept" },
  // Mixed: the key reads <f>_ejson, the canonical EJSON.
  { name: "Mixed ObjectId and its hex string", on: "m", docs: [d(objectId("m", oid(901))), d(str("m", hex(901)))], expect: "accept" },
  { name: "Mixed Int32 5 and Double 5.0", on: "m", docs: [d(int32("m", 5)), d(double("m", 5))], expect: "refuse" },
  { name: "Mixed Double 2^60 and Int64 of its shortest decimal", on: "m", docs: [d(double("m", 2 ** 60)), d(int64("m", 1152921504606847000n))], expect: "refuse" },
  { name: "Mixed Double 2^60 and Int64 2^60", on: "m", docs: [d(double("m", 2 ** 60)), d(int64("m", 2n ** 60n))], expect: "accept" },
  { name: "Mixed Double 0.1+0.2 and Decimal128 0.30000000000000004", on: "m", docs: [d(double("m", 0.1 + 0.2)), d(decimal128("m", decimal(30000000000000004n, -17)))], expect: "refuse" },
  { name: "Mixed Double -0 and Decimal128 0E-6176", on: "m", docs: [d(double("m", -0)), d(decimal128("m", decimal(0n, -6176)))], expect: "refuse" },
  { name: "Mixed equal subdocuments", on: "m", docs: [d(sub("m", int32("a", 1))), d(sub("m", int32("a", 1)))], expect: "refuse" },
  { name: "Mixed subdocuments with Int32 1 and Double 1.0", on: "m", docs: [d(sub("m", int32("a", 1))), d(sub("m", double("a", 1)))], expect: "accept" },
  { name: "Mixed equal strings", on: "m", docs: [d(str("m", "x")), d(str("m", "x"))], expect: "refuse" },
  { name: "Mixed true and 'true'", on: "m", docs: [d(bool("m", 1)), d(str("m", "true"))], expect: "accept" },
  { name: "Mixed equal dates", on: "m", docs: [d(date("m", 1n)), d(date("m", 1n))], expect: "refuse" },
  { name: "Mixed empty arrays", on: "m", docs: [d(arr("m")), d(arr("m"))], expect: "refuse" },
  { name: "Mixed empty array and missing", on: "m", docs: [d(arr("m")), d()], expect: "accept" },
  { name: "Mixed missing and explicit null", on: "m", docs: [d(), d(nul("m"))], expect: "refuse" },
  { name: "Mixed non-empty array", on: "m", docs: [d(arr("m", (i) => int32(i, 1)))], expect: "fail-closed MK002" },
  { name: "Mixed string holding NUL", on: "m", docs: [d(str("m", [0x61, 0x00]))], expect: "fail-closed MK001" },
  // Sparse and partial: missing is not indexed, an explicit null is.
  { name: "sparse: missing and missing", on: "s_sparse", docs: [d(), d()], expect: "accept" },
  { name: "sparse: null and null", on: "s_sparse", docs: [d(nul("s")), d(nul("s"))], expect: "refuse" },
  { name: "sparse: null and missing", on: "s_sparse", docs: [d(nul("s")), d()], expect: "accept" },
  { name: "sparse Mixed: missing and missing", on: "m_sparse", docs: [d(), d()], expect: "accept" },
  { name: "sparse Mixed: null and null", on: "m_sparse", docs: [d(nul("m")), d(nul("m"))], expect: "refuse" },
  { name: "sparse Mixed: null and missing", on: "m_sparse", docs: [d(nul("m")), d()], expect: "accept" },
  { name: "sparse Mixed: Int32 5 and Double 5.0", on: "m_sparse", docs: [d(int32("m", 5)), d(double("m", 5))], expect: "refuse" },
  { name: "partial Mixed: missing and missing", on: "m_partial", docs: [d(), d()], expect: "accept" },
  { name: "partial Mixed: null and null", on: "m_partial", docs: [d(nul("m")), d(nul("m"))], expect: "refuse" },
  // Compound: the product of each field's key, missing keyed as null.
  { name: "compound: ('a', 5) and ('a', 5.0)", on: "s_n", docs: [d(str("s", "a"), int32("n", 5)), d(str("s", "a"), double("n", 5))], expect: "refuse" },
  { name: "compound: ('a', missing) and ('a', null)", on: "s_n", docs: [d(str("s", "a")), d(str("s", "a"), nul("n"))], expect: "refuse" },
  { name: "compound: ('a', 5) and ('b', 5)", on: "s_n", docs: [d(str("s", "a"), int32("n", 5)), d(str("s", "b"), int32("n", 5))], expect: "accept" },
  // A nested key: the census's dotted path, read from the field's <f>_ejson.
  { name: "nested: equal strings in a subdocument", on: "ok", docs: [d(sub("o", str("k", "x"))), d(sub("o", str("k", "x")))], expect: "refuse" },
  { name: "nested: 'x' and 'X'", on: "ok", docs: [d(sub("o", str("k", "x"))), d(sub("o", str("k", "X")))], expect: "accept" },
  { name: "nested: a missing subdocument and a subdocument without the field", on: "ok", docs: [d(), d(sub("o", str("j", "x")))], expect: "refuse" },
  { name: "nested: a null subdocument and an explicit null field", on: "ok", docs: [d(nul("o")), d(sub("o", nul("k")))], expect: "refuse" },
  { name: "nested: the field and a missing one", on: "ok", docs: [d(sub("o", str("k", "x"))), d()], expect: "accept" },
  { name: "nested Mixed: Int32 5 and Double 5.0", on: "mk", docs: [d(sub("m", int32("k", 5))), d(sub("m", double("k", 5)))], expect: "refuse" },
  { name: "nested Mixed: ObjectId and its hex string", on: "mk", docs: [d(sub("m", objectId("k", oid(905)))), d(sub("m", str("k", hex(905))))], expect: "accept" },
  { name: "nested Mixed: a scalar on the path and a missing field", on: "mk", docs: [d(str("m", "x")), d()], expect: "refuse" },
  { name: "nested Mixed: an ObjectId on the path and a missing field", on: "mk", docs: [d(objectId("m", oid(906))), d()], expect: "refuse" },
  { name: "nested Mixed: equal subdocuments at the field", on: "mk", docs: [d(sub("m", sub("k", int32("a", 1)))), d(sub("m", sub("k", int32("a", 1))))], expect: "refuse" },
  { name: "nested Mixed: empty arrays at the field", on: "mk", docs: [d(sub("m", arr("k"))), d(sub("m", arr("k")))], expect: "refuse" },
  { name: "nested Mixed: an array on the path", on: "mk", docs: [d(arr("m", (i) => sub(i, int32("k", 1))))], expect: "fail-closed MK002" },
  { name: "nested Mixed: a non-empty array at the field", on: "mk", docs: [d(sub("m", arr("k", (i) => int32(i, 1))))], expect: "fail-closed MK002" },
  { name: "nested Mixed: the field held in bytes", on: "mk", docs: [d(sub("m", str("k", [0x61, 0x00])))], expect: "fail-closed MK001" },
  // $type on a Mixed field: an ObjectId, or an array holding one, is indexed.
  { name: "partial $type objectId: equal ObjectIds", on: "m_type", docs: [d(objectId("m", oid(907))), d(objectId("m", oid(907)))], expect: "refuse" },
  { name: "partial $type objectId: equal strings are not indexed", on: "m_type", docs: [d(str("m", "x")), d(str("m", "x"))], expect: "accept" },
  { name: "partial $type objectId: equal subdocuments are not indexed", on: "m_type", docs: [d(sub("m", objectId("k", oid(908)))), d(sub("m", objectId("k", oid(908))))], expect: "accept" },
  { name: "partial $type objectId: missing and null are not indexed", on: "m_type", docs: [d(), d(), d(nul("m")), d(nul("m"))], expect: "accept" },
  { name: "partial $type objectId: arrays without an ObjectId are not indexed", on: "m_type", docs: [d(arr("m", (i) => str(i, "x"))), d(arr("m", (i) => str(i, "x")))], expect: "accept" },
  { name: "partial $type objectId: an array holding an ObjectId", on: "m_type", docs: [d(arr("m", (i) => objectId(i, oid(909))))], expect: "fail-closed MK002" },
  { name: "partial $type objectId: a value held in bytes", on: "m_type", docs: [d(str("m", [0x61, 0x00]))], expect: "fail-closed MK001" },
  // A multi-typed _id, keyed (id__t, id): the key adds Mongo's own _id equality.
  { name: "_id Int32 5 and Double 5.0", on: "id", docs: [doc(int32("_id", 5)), doc(double("_id", 5))], expect: "refuse" },
  { name: "_id Int64 7 and Decimal128 7", on: "id", docs: [doc(int64("_id", 7n)), doc(decimal128("_id", decimal(7n, 0)))], expect: "refuse" },
  { name: "_id ObjectId and its hex string", on: "id", docs: [doc(objectId("_id", oid(902))), doc(str("_id", hex(902)))], expect: "accept" },
  { name: "_id string and symbol", on: "id", docs: [doc(str("_id", "k")), doc(symbol("_id", "k"))], expect: "refuse" },
  { name: "_id 'k' and 'K'", on: "id", docs: [doc(str("_id", "k")), doc(str("_id", "K"))], expect: "accept" },
  { name: "_id true and 'true'", on: "id", docs: [doc(bool("_id", 1)), doc(str("_id", "true"))], expect: "accept" },
];

const db = new PGlite();
afterAll(async () => {
  await db.close();
});

beforeAll(async () => {
  await db.exec(`CREATE SCHEMA ${quoteIdent(SCHEMA)};`);
  for (const statement of keyFunctions(SCHEMA)) await db.exec(statement);
  for (const spec of CONTRACTS.values()) {
    const emitted = emitContract(spec, { schema: SCHEMA });
    expect(emitted.keyIndexes).toContain(`${quoteIdent(SCHEMA)}."mongo_key"(`);
    await db.exec(emitted.sql);
    await db.exec(emitted.keyIndexes);
    await db.exec(emitted.triggers);
  }
}, TIMEOUT);

const target = (table: string) => `${quoteIdent(SCHEMA)}.${quoteIdent(table)}`;

/** A driver value for one codec cell. */
const bind = (cell: PgCell) =>
  typeof cell === "bigint" ? cell.toString() : cell;

/** Postgres's verdict: every document's rows inserted in order. */
async function pgVerdict(
  on: Case,
  docs: readonly Uint8Array[],
): Promise<string> {
  const spec = CONTRACTS.get(on)!;
  const model = modelFor(spec);
  await db.exec(`TRUNCATE ${target(model.table)};`);
  for (const raw of docs) {
    const { parent, children } = toPg(model, raw);
    expect(children).toEqual([]);
    const names = Object.keys(parent.cells);
    try {
      await db.query(
        `INSERT INTO ${target(parent.table)} (${names.map(quoteIdent).join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
        names.map((name) => bind(parent.cells[name]!)),
      );
    } catch (error) {
      const sqlstate = (error as { code?: string }).code;
      if (sqlstate === "23505") return "refuse";
      if (
        sqlstate !== undefined &&
        Object.values(MONGO_KEY_ERRORS).includes(
          sqlstate as (typeof MONGO_KEY_ERRORS)[keyof typeof MONGO_KEY_ERRORS],
        )
      ) {
        return `fail-closed ${sqlstate}`;
      }
      throw error;
    }
  }
  return "accept";
}

/** The census's verdict: the same documents under the same index, as a live index. */
function censusVerdict(on: Case, docs: readonly Uint8Array[]): Verdict {
  const spec = on === "id" ? ID_INDEX : INDEXES[on];
  const ns = `${DB}.${CONTRACTS.get(on)!.namespace.collection}`;
  const census = createCensus({
    runKey: RUN_KEY,
    scans: [createUniquenessScan({ intended: [] })],
    options: { expectedDatabases: [DB] },
  });
  census.namespace(ns, {
    type: "collection",
    options: {},
    indexes: [
      {
        name: spec.name,
        key: Object.fromEntries(spec.key),
        unique: true,
        ...(spec.sparse ? { sparse: true } : {}),
        ...(spec.partialFilterExpression
          ? { partialFilterExpression: spec.partialFilterExpression }
          : {}),
        ...(spec.collation ? { collation: spec.collation } : {}),
      },
    ],
  });
  for (const raw of docs) census.push(ns, raw);
  const [check] = census.finish().sections.uniqueness.namespaces[0]!.checks;
  expect(check?.status).toBe("evaluated");
  return (check!.duplicate_keys ?? 0) > 0 ? "refuse" : "accept";
}

describe("the (type_class, canonical_value) unique key on PostgreSQL 18", () => {
  it.each(CASES.map((item) => [item.name, item] as const))(
    "%s",
    async (_name, item) => {
      const pg = await pgVerdict(item.on, item.docs);
      if (item.expect.startsWith("fail-closed")) {
        // The census keys every value; Postgres refuses to key it from bytes.
        expect(pg).toBe(item.expect);
        return;
      }
      expect({ census: censusVerdict(item.on, item.docs), pg }).toEqual({
        census: item.expect,
        pg: item.expect,
      });
    },
    TIMEOUT,
  );
});
