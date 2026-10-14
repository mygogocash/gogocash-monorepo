import { readFileSync } from "node:fs";

import {
  Binary,
  BSON,
  BSONRegExp,
  BSONSymbol,
  Code,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  ObjectId,
  Timestamp,
  UUID,
} from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// catalog.offers rows read back as the documents the Mongo driver hands
// Mongoose (W1 S2b, src/w1/offer-row.ts). The oracle is bson's own
// deserialize of the bytes the bridge wrote from; every document is written
// the bridge's way (data-model toPg, then the sync-bridge binder) into the D1
// draft on PGlite.
import { modelFor } from "../../../packages/data-model/src/index.ts";
import type { SlotShape } from "../../../packages/data-model/src/transform/model.ts";
import { validateContract } from "../../../packages/db/src/validate-contract.ts";
import { BsonOpaque, DriverRefusal } from "../../../packages/workers-kernel/src/bson/decode.ts";
import { StoredValueError } from "../../../packages/workers-kernel/src/bson/extras.ts";
import { serializeHydratedOffer } from "../src/w1/offer-json.ts";
// The statement's own text (packages/db), which W1 S4a's catalog.offers__by_ids runs verbatim; the
// Worker sends OFFERS_BY_IDS_SQL from src/w1/offer-row.ts, the inline text before S4a and the call after.
import { OFFER_ROW_COLUMNS, OFFER_SLOTS, OFFERS_BY_IDS_READS, OFFERS_BY_IDS_SQL as OFFERS_BY_IDS_BODY } from "../../../packages/db/src/ddl/offers-by-ids.ts";
import { decodeOfferRow, OFFERS_BY_IDS_SQL, type OfferRow } from "../src/w1/offer-row.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

const DB = new URL("../../../packages/db/", import.meta.url);

/** One offer row by id, through the Worker's own statement. */
async function rowOf(database: AdminDatabase, id: string): Promise<OfferRow> {
  const { rows } = await database.sql.query<OfferRow>(OFFERS_BY_IDS_SQL, [[id]]);
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

// ------------------------------------------------------------------ raw BSON (as test/landing-rails.spec.ts builds it)

const utf8 = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function int32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, n, true);
  return out;
}

/** One element exactly as BSON.serialize writes `{ [name]: value }`. */
function el(name: string, value: unknown): Uint8Array {
  const doc = BSON.serialize({ [name]: value });
  return doc.subarray(4, doc.length - 1);
}

/** A document from whole elements, repeated names and all. */
function doc(...elements: Uint8Array[]): Uint8Array {
  const body = concat(...elements);
  return concat(int32(body.length + 5), body, Uint8Array.of(0));
}

/** A BSON date element holding any int64, including one past the JS Date range. */
function dateEl(name: string, ms: bigint): Uint8Array {
  const value = new Uint8Array(8);
  new DataView(value.buffer).setBigInt64(0, ms, true);
  return concat(Uint8Array.of(0x09), utf8.encode(name), Uint8Array.of(0), value);
}

/** A BSON undefined element (type 0x06), which no JS value serializes to. */
function undefinedEl(name: string): Uint8Array {
  return concat(Uint8Array.of(0x06), utf8.encode(name), Uint8Array.of(0));
}

/** A BSON string element from raw bytes, so invalid UTF-8 can be written. */
function stringEl(name: string, bytes: number[]): Uint8Array {
  return concat(Uint8Array.of(0x02), utf8.encode(name), Uint8Array.of(0), int32(bytes.length + 1), Uint8Array.from(bytes), Uint8Array.of(0));
}

// ------------------------------------------------------------------ comparing the two sides

/**
 * A value in one form for both sides: the driver's classes and the kernel's
 * BsonOpaque meet as their kind and text, and every object keeps its key
 * order. A Decimal128 the kernel read from bytes has no text ("?").
 */
function view(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Object.is(value, -0) ? { $negzero: true } : Number.isNaN(value) ? { $nan: true } : value;
  if (value instanceof Date) return { $date: Number.isNaN(value.getTime()) ? "invalid" : value.getTime() };
  if (value instanceof RegExp) return { $regex: `${value.source}/${value.flags}` };
  if (value instanceof BsonOpaque) {
    if (value.bsonType === "ObjectId") return { $oid: value.text };
    if (value.bsonType === "Decimal128") return { $decimal: value.text ?? "?" };
    if (value.bsonType === "Long") return { $long: value.text };
    return { $opaque: value.bsonType === "Binary" ? "Binary" : value.bsonType };
  }
  const bsontype = (value as { _bsontype?: string })._bsontype;
  if (bsontype === "ObjectId") return { $oid: (value as ObjectId).toHexString() };
  if (bsontype === "Decimal128") return { $decimal: String(value) };
  if (bsontype === "Long") return { $long: String(value) };
  if (bsontype === "Binary" || bsontype === "UUID") return { $opaque: "Binary" };
  if (bsontype !== undefined) return { $opaque: bsontype === "DBPointer" ? "DBRef" : bsontype };
  if (Array.isArray(value)) return value.map(view);
  const keys = Object.keys(value);
  return { $keys: keys, ...Object.fromEntries(keys.map((key) => [key, view((value as Record<string, unknown>)[key])])) };
}

/** Equal, except that a Decimal128 the kernel read from bytes ("?") matches any text. */
function sameDocument(driver: unknown, port: unknown): boolean {
  if (typeof driver !== "object" || driver === null || typeof port !== "object" || port === null) return Object.is(driver, port);
  const d = driver as Record<string, unknown>;
  const p = port as Record<string, unknown>;
  if ("$decimal" in d && "$decimal" in p) return p.$decimal === "?" || p.$decimal === d.$decimal;
  const keys = Object.keys(d);
  if (keys.length !== Object.keys(p).length || keys.some((key, i) => Object.keys(p)[i] !== key)) return false;
  return keys.every((key) => sameDocument(d[key], p[key]));
}

// ------------------------------------------------------------------ a seeded corpus

/** mulberry32: the same corpus on every run. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SLOT_NAMES = OFFER_SLOTS.map(([name]) => name).filter((name) => name !== "_id");

function corpus(seed: number, count: number): Uint8Array[] {
  const rnd = prng(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rnd() * items.length)]!;
  const leaf = (): unknown =>
    pick<() => unknown>([
      () => pick(["", "text", "a\u0000b", "ไทย", "12", "2026-10-01"]),
      () => pick([new Int32(5), new Int32(-1), new Double(1.5), new Double(-0), NaN, Infinity, 1e21, 5e-324]),
      () => pick([Long.fromNumber(3), Long.fromString("9007199254740993"), Long.fromString("-9223372036854775808")]),
      () => pick([Decimal128.fromString("2.50"), Decimal128.fromString("1E+3"), Decimal128.fromString("-0"), Decimal128.fromString("NaN")]),
      () => rnd() < 0.5,
      () => null,
      () => pick([new Date(0), new Date(Date.UTC(2026, 9, 1)), new Date(8.64e15), new Date(-8.64e15)]),
      () => new ObjectId(pick(["65010000000000000000e001", "123456789012345678901234"])),
      () => new BSONSymbol("sym"),
      () => pick([new Binary(Buffer.from("bin")), new UUID("12345678-1234-4234-8234-123456789abc"), new BSONRegExp("a+", "i"), new Timestamp({ t: 5, i: 1 })]),
      () => pick([new Code("f()"), new Code("g()", { a: 1 }), new MinKey(), new MaxKey()]),
    ])();
  const KEYS = ["a", "b", "0", "17", "a.b", "$x", "_id", "__proto__", "x y", "ไทย"];
  const value = (depth: number): unknown => {
    const k = rnd();
    if (depth < 3 && k < 0.15) return Object.fromEntries(Array.from({ length: Math.floor(rnd() * 3) }, () => [pick(KEYS), value(depth + 1)]));
    if (depth < 3 && k < 0.25) return Array.from({ length: Math.floor(rnd() * 3) }, () => value(depth + 1));
    return leaf();
  };
  const docs: Uint8Array[] = [];
  for (let n = 0; n < count; n++) {
    const elements: Uint8Array[] = [el("_id", new ObjectId(`65010000000000000000${(0xb000 + n).toString(16)}`))];
    const density = pick([0.05, 0.2, 0.5]);
    for (const name of SLOT_NAMES) if (rnd() < density) elements.push(el(name, value(0)));
    for (let u = Math.floor(rnd() * 3); u > 0; u--) elements.push(el(pick(["legacy", "notes", "0", "x.y", "id"]), value(0)));
    // Repeated names, a date past the JS range and BSON undefined only raw bytes can hold.
    if (rnd() < 0.15) elements.push(el(pick(SLOT_NAMES), value(0)));
    if (rnd() < 0.1) elements.push(dateEl(pick(["createdAt", "legacy_at"]), 9_000_000_000_000_000n));
    if (rnd() < 0.05) elements.push(undefinedEl(pick(["legacy_undefined", "offer_name"])));
    // Any order after _id, which mongod keeps first.
    for (let i = elements.length - 1; i > 1; i--) {
      const j = 1 + Math.floor(rnd() * i);
      [elements[i], elements[j]] = [elements[j]!, elements[i]!];
    }
    docs.push(doc(...elements));
  }
  return docs;
}

// ------------------------------------------------------------------ the specs

describe("the statement and the slots", () => {
  let database: AdminDatabase;
  beforeAll(async () => {
    database = await adminDatabase();
  }, 120_000);
  afterAll(async () => {
    await database.close();
  });

  it("R1: OFFER_SLOTS is the offers transform model's slot list, in order, with each slot's shape", () => {
    const result = validateContract(JSON.parse(readFileSync(new URL("contracts/code/offers.json", DB), "utf8")));
    if (!result.ok) throw new Error("the offers contract is invalid");
    const kind = (shape: SlotShape): string => (shape.kind === "scalar" ? shape.sql : shape.kind === "tagged" && shape.numeric ? "numeric" : shape.kind);
    expect(OFFER_SLOTS.map(([name, slotKind]) => [name, slotKind])).toEqual(modelFor(result.contract).slots.map((slot) => [slot.name, kind(slot.shape)]));
  });

  it("R2: the statement returns exactly OFFER_ROW_COLUMNS, with those types (an S4a definer's RETURNS TABLE), and so does what the Worker sends", async () => {
    await database.load("offers", { _id: new ObjectId("65010000000000000000b0ff"), offer_name: "columns" });
    const types = async (statement: string) =>
      (
        await database.sql.query<Record<string, unknown>>(
          `SELECT ${OFFER_ROW_COLUMNS.map(([column]) => `pg_typeof(r."${column}")::text AS "${column}"`).join(", ")} FROM (${statement}) AS r`,
          [["65010000000000000000b0ff"]],
        )
      ).rows[0]!;
    for (const statement of [OFFERS_BY_IDS_BODY, OFFERS_BY_IDS_SQL]) {
      const row = await types(statement);
      expect(Object.keys(row)).toEqual(OFFER_ROW_COLUMNS.map(([column]) => column));
      expect(Object.values(row)).toEqual(OFFER_ROW_COLUMNS.map(([, type]) => type));
    }
    expect(OFFERS_BY_IDS_BODY).toContain("WHERE id = ANY($1::text[])");
    expect(OFFERS_BY_IDS_BODY).not.toMatch(/\b_extra\b(?!_)|_src_ts|_row_hash/);
  });

  it("R2b: OFFERS_BY_IDS_READS is what the statement needs (S4a's owner grant): it runs with SELECT on those columns alone, and not without one of them", async () => {
    expect(new Set(OFFERS_BY_IDS_READS).size).toBe(OFFERS_BY_IDS_READS.length);
    const { rows } = await database.db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'catalog' AND table_name = 'offers'`,
    );
    const columns = new Set(rows.map((row) => row.column_name));
    expect(OFFERS_BY_IDS_READS.filter((column) => !columns.has(column))).toEqual([]);
    const grant = (names: readonly string[]) => names.map((name) => `"${name}"`).join(", ");
    await database.db.exec(`CREATE ROLE s2b_offers_reader NOLOGIN; GRANT USAGE ON SCHEMA catalog TO s2b_offers_reader;`);
    await database.db.exec(`GRANT SELECT (${grant(OFFERS_BY_IDS_READS)}) ON catalog.offers TO s2b_offers_reader;`);
    const run = async () => {
      await database.db.exec("SET ROLE s2b_offers_reader");
      try {
        await database.db.query(OFFERS_BY_IDS_BODY, [["65010000000000000000b0ff"]]);
      } finally {
        await database.db.exec("RESET ROLE");
      }
    };
    await run();
    await database.db.exec(`REVOKE SELECT ("_extra_bson") ON catalog.offers FROM s2b_offers_reader;`);
    await expect(run()).rejects.toThrow(/permission denied/);
  });
});

describe("rows read back as the driver reads the stored bytes", () => {
  let database: AdminDatabase;
  const docs = corpus(3017, 240);
  beforeAll(async () => {
    database = await adminDatabase();
    for (const bytes of docs) await database.load("offers", bytes);
  }, 120_000);
  afterAll(async () => {
    await database.close();
  });

  it("R3: 240 seeded documents (every BSON type, repeated and integer-like names, dates past the JS range) equal bson's deserialize, key order included", async () => {
    const ids = docs.map((bytes) => (BSON.deserialize(bytes)._id as ObjectId).toHexString());
    const { rows } = await database.sql.query<OfferRow>(OFFERS_BY_IDS_SQL, [ids]);
    expect(rows).toHaveLength(docs.length);
    const byId = new Map(docs.map((bytes, index) => [ids[index]!, bytes]));
    const differences: string[] = [];
    let repeatedIds = 0;
    for (const row of rows) {
      const decoded = decodeOfferRow(row);
      if (decoded.notPortable !== undefined) {
        // The corpus repeats a slot name now and then; a repeated _id is the only refusal it can make.
        expect(decoded.notPortable).toBe("repeated-id");
        repeatedIds += 1;
        continue;
      }
      const driver = view(BSON.deserialize(byId.get(row.id)!));
      const port = view(decoded.lean);
      if (!sameDocument(driver, port)) differences.push(`${row.id}\n driver ${JSON.stringify(driver)}\n port   ${JSON.stringify(port)}`);
    }
    expect(differences).toEqual([]);
    expect(repeatedIds).toBeLessThan(docs.length / 10);
  });
});

describe("rows the bridge could not have written, and documents Nest cannot be matched to", () => {
  let database: AdminDatabase;
  let next = 0xa00;
  /** Loads one document and reads its row back through OFFERS_BY_IDS_SQL. */
  const loaded = async (fields: Record<string, unknown> | ((id: ObjectId) => Uint8Array)): Promise<OfferRow> => {
    const id = new ObjectId(`65010000000000000000${(next++).toString(16).padStart(4, "0")}`);
    await database.load("offers", typeof fields === "function" ? fields(id) : { _id: id, ...fields });
    return rowOf(database, id.toHexString());
  };
  beforeAll(async () => {
    database = await adminDatabase();
  }, 120_000);
  afterAll(async () => {
    await database.close();
  });

  // The D1 presence trigger keeps some of these invariants in the database itself, so each row is
  // read back as the bridge wrote it and then changed in memory: the decoder must refuse it anyway.
  it.each<[string, Record<string, unknown>, (row: OfferRow) => OfferRow]>([
    ["a _null_present name whose value cell is set", { offer_name: "x" }, (row) => ({ ...row, _null_present: ["offer_name"] })],
    ["a _null_present name that is no null-tracked slot", { commissions: null }, (row) => ({ ...row, _null_present: ["commissions"] })],
    ["a _null_present that is not a list", { offer_name: "x" }, (row) => ({ ...row, _null_present: "offer_name" })],
    ["a numeric slot whose tag is not a number type", { max_cap: 5 }, (row) => ({ ...row, max_cap__t: 2 })],
    ["a -0 flag on an int32", { max_cap: new Int32(5) }, (row) => ({ ...row, max_cap_neg_zero: true })],
    ["a null numeric whose tag is not null", { max_cap: null }, (row) => ({ ...row, max_cap__t: 1 })],
    ["an epoch that is not an integer", { createdAt: new Date(0) }, (row) => ({ ...row, createdAt__ms: "1.5" })],
    ["a structured value with no EJSON and no extra", { commissions: [{ a: "1%" }] }, (row) => ({ ...row, commissions_ejson: null })],
    ["a missing structured field with EJSON beside it", { commissions: [{ a: "1%" }] }, (row) => ({ ...row, commissions_state: "missing" })],
    ["an unknown structured state", { commissions: [] }, (row) => ({ ...row, commissions_state: "gone" })],
    ["an order envelope naming a slot with no value", { offer_name: "x", logo: "y" }, (row) => ({ ...row, logo: null })],
    ["a slot value beside an extra of its name", { offer_name: new Int32(5) }, (row) => ({ ...row, offer_name: "typed" })],
    ["extras kept both as text and as bytes", { offer_name: "x", "a.b": 1 }, (row) => ({ ...row, _extra_ejson: '{"legacy":"x"}' })],
    ["an envelope that is not one", { offer_name: "x" }, (row) => ({ ...row, _extra_bson: Uint8Array.of(0) })],
    ["an envelope holding a child element's value", { offer_name: "x" }, (row) => ({ ...row, _extra_bson: BSON.serialize({ v: new Binary(Uint8Array.of(2, 0x41)) }) })],
    // The bridge refuses an _id that is no ObjectId on catalog.offers (its key CHECK, and codec.ts "id-ambiguous").
    ["an envelope carrying the _id", { offer_name: "x" }, (row) => ({ ...row, _extra_bson: BSON.serialize({ i: new Binary(Uint8Array.of(2, 0x41)) }) })],
  ])("R4: %s answers 500 (StoredValueError)", async (_label, fields, tamper) => {
    const row = tamper(await loaded(fields));
    expect(() => decodeOfferRow(row)).toThrow(StoredValueError);
  });

  it("R5: a value the driver refuses (invalid UTF-8, in an unread field) answers 500 (DriverRefusal)", async () => {
    const row = await loaded((id) => doc(el("_id", id), el("offer_name", "x"), stringEl("notes", [0x61, 0xc3, 0x28])));
    expect(() => decodeOfferRow(row)).toThrow(DriverRefusal);
  });

  it("R6: a DBRef-shaped root and a repeated _id come back not portable (503), each with its reason; the bridge refuses a non-ObjectId _id", async () => {
    const dbref = await loaded((id) => doc(el("_id", id), el("$ref", "offers"), el("$id", new ObjectId("65010000000000000000aaab"))));
    expect(decodeOfferRow(dbref).notPortable).toBe("root-dbref");
    const repeated = await loaded((id) => doc(el("_id", id), el("offer_name", "x"), el("_id", new ObjectId("65010000000000000000aaac"))));
    expect(decodeOfferRow(repeated).notPortable).toBe("repeated-id");
    // Nest's ObjectId $in never matches a string _id; the bridge never stores one in catalog.offers.
    await expect(database.load("offers", { _id: "65010000000000000000aaaa", offer_name: "string id" })).rejects.toThrow(/id-ambiguous/);
  });

  // What real Mongoose 9.9.5 printed for documents only raw bytes can hold (plans/s2b/probe/raw-cases.mjs, oracle.cjs).
  it.each<[string, (id: ObjectId) => Uint8Array, string, string]>([
    [
      "R7: a date past the JS range is no Date in a Date path and null elsewhere",
      (id) => doc(el("_id", id), dateEl("createdAt", 9_000_000_000_000_000n), el("offer_display_tags", { a: 1 }), dateEl("legacy_at", 9_000_000_000_000_000n), el("offer_name", "far dates")),
      '"offer_display_tags":{"a":1},"legacy_at":null,"offer_name":"far dates","competitor_rates":[]}',
      "",
    ],
    [
      "R8: a repeated name keeps the last value at the first position",
      (id) => doc(el("_id", id), el("offer_name", "first"), el("offer_id", 5), el("offer_name", "second")),
      '"offer_name":"second","offer_id":5,"competitor_rates":[]}',
      "",
    ],
    [
      "R9: a repeated unknown name and a repeated Number path, read as Mongoose casts the last",
      (id) => doc(el("_id", id), el("x", 1), el("commission_store", "1"), el("x", { y: 2 }), el("commission_store", 7)),
      '"x":{"y":2},"commission_store":7,"competitor_rates":[]}',
      "7%",
    ],
  ])("%s", async (_label, bytes, tail, cashback) => {
    const row = await loaded(bytes);
    const decoded = decodeOfferRow(row);
    if (decoded.lean === undefined) throw new Error(`not portable: ${decoded.notPortable}`);
    const printed = serializeHydratedOffer(decoded.lean);
    const defaults =
      '{"merchant_domains":[],"is_require_approval":0,"tracking_period_mode":"auto","flow_type":"three_step","marketplace_store_offer":false,"countries_iso":[],"commissions":[],"special_commissions":[],"extra_point":1,"product_type":[],"upsize_start_date":null,"upsize_end_date":null,"upsize_start_time":null,"upsize_end_time":null,"upsize_special_commission":null,"upsize_max_cap":null,"source":"involve","partner_availability":"unknown","partner_last_sync_state":"never","affiliate_network_id":null,"deeplink_store_id":null,"status":"approved","is_global":false,"is_platform":false,';
    expect(JSON.stringify(printed.item)).toBe(`${defaults}"_id":"${row.id}",${tail}`);
    expect(printed.cashback).toBe(cashback);
  });
});
