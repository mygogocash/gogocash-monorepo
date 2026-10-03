import { Decimal128 } from "bson";
import { describe, expect, it } from "vitest";

import { equivalentV1 } from "../../src/equivalence.ts";
import { envelopeBytes, readEnvelope } from "../../src/transform/codec.ts";
import { modelFor, rawOnlyModel } from "../../src/transform/model.ts";
import type { PgRows } from "../../src/transform/rows.ts";
import { toMongo } from "../../src/transform/to-mongo.ts";
import { keyPassesCheck, toPg } from "../../src/transform/to-pg.ts";
import {
  arr,
  binary,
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
  regex,
  str,
  sub,
  symbol,
  timestamp,
} from "../fixtures/raw-bson-writer.ts";
import { allTypesContract, loadContract } from "../property/generators.ts";

const OID = Uint8Array.from({ length: 12 }, (_, i) => (i < 8 ? 0x11 : i));
const OID_HEX = "111111111111111108090a0b";
const ID = () => objectId("_id", OID);
const model = modelFor(allTypesContract());
const Decimal = (text: string) =>
  Uint8Array.from(Decimal128.fromString(text).bytes);

/** toPg, then toMongo: the bytes must come back identical (and v1-equal). */
function roundTrip(m: typeof model, raw: Uint8Array): PgRows {
  const rows = toPg(m, raw);
  const back = toMongo(m, rows);
  expect(equivalentV1(raw, back).diffs).toEqual([]);
  expect(back).toEqual(raw);
  return rows;
}

const cellsOf = (raw: Uint8Array, m = model) => roundTrip(m, raw).parent.cells;

describe("scalar columns, one per BSON type", () => {
  const cases: [string, (name: string) => Uint8Array, string, unknown][] = [
    ["double", (n) => double(n, 2.5), "f_double", 2.5],
    ["string", (n) => str(n, "hello"), "f_string", "hello"],
    ["objectId", (n) => objectId(n, OID), "f_oid", OID_HEX],
    ["bool", (n) => bool(n, 1), "f_bool", true],
    ["date", (n) => date(n, 1_700_000_000_123n), "f_date", 1_700_000_000_123_000n],
    ["int", (n) => int32(n, -7), "f_int", -7],
    ["long", (n) => int64(n, 2n ** 53n + 1n), "f_long", 2n ** 53n + 1n],
    [
      "decimal",
      (n) => decimal128(n, Decimal("1.50")),
      "f_decimal",
      "1.50",
    ],
    ["binData", (n) => binary(n, 0, [1, 2, 3]), "f_bin", Uint8Array.from([1, 2, 3])],
    ["timestamp", (n) => timestamp(n, 5n), "f_ts", 5n],
    ["regex", (n) => regex(n, "a+b", "i"), "f_regex", "/a+b/i"],
    ["symbol", (n) => symbol(n, "sym"), "f_symbol", "sym"],
    ["javascript", (n) => code(n, "x()"), "f_code", "x()"],
  ];

  for (const [type, build, field, cell] of cases) {
    it(`${type}: a value, an explicit null and a missing field stay distinct`, () => {
      const value = cellsOf(doc(ID(), build(field)));
      expect(value[field]).toEqual(cell);
      expect(value._null_present).toEqual([]);

      const explicit = cellsOf(doc(ID(), nul(field)));
      expect(explicit[field]).toBeNull();
      expect(explicit._null_present).toEqual([field]);

      const missing = cellsOf(doc(ID()));
      expect(missing[field]).toBeNull();
      expect(missing._null_present).toEqual([]);
    });
  }

  it("keeps a non-zero binary subtype in an in-memory cell", () => {
    const cells = cellsOf(doc(ID(), binary("f_bin", 4, new Uint8Array(16))));
    expect(cells.f_bin__subtype).toBe(4);
  });

  it("keeps an empty string apart from null and missing", () => {
    const cells = cellsOf(doc(ID(), str("f_string", "")));
    expect(cells.f_string).toBe("");
    expect(cells._null_present).toEqual([]);
  });

  it("sends an off-type value to fidelity, never coerced into the column", () => {
    const cells = cellsOf(doc(ID(), double("f_int", 5)));
    expect(cells.f_int).toBeNull();
    expect(cells._null_present).toEqual([]);
    expect(cells._extra_ejson ?? cells._extra_bson ?? null).not.toBeNull();
  });

  it("sends a date outside PG's timestamptz range to fidelity", () => {
    const cells = cellsOf(doc(ID(), date("f_date", 9_224_318_016_000_000n)));
    expect(cells.f_date).toBeNull();
  });

  it("sends an unsorted regex flag set and a Decimal128 cohort to fidelity", () => {
    expect(cellsOf(doc(ID(), regex("f_regex", "a", "si"))).f_regex).toBeNull();
    expect(
      cellsOf(doc(ID(), decimal128("f_decimal", Decimal("1E+3")))).f_decimal,
    ).toBeNull();
  });
});

describe("structured and array presence (R1)", () => {
  it("keeps missing, null, '', [] and {} distinct in <f>_state and <f>_ejson", () => {
    const states = [
      doc(ID()),
      doc(ID(), nul("f_mixed")),
      doc(ID(), str("f_mixed", "")),
      doc(ID(), arr("f_mixed")),
      doc(ID(), sub("f_mixed")),
      doc(ID(), sub("f_mixed", int32("a", 1))),
    ].map((raw) => cellsOf(raw));
    expect(states.map((cells) => cells.f_mixed_state)).toEqual([
      "missing",
      "null",
      "empty",
      "empty",
      "empty",
      "value",
    ]);
    const empties = states.slice(2, 5).map((cells) => cells.f_mixed_ejson);
    expect(new Set(empties).size).toBe(3);
    expect(states[0]!.f_mixed_ejson).toBeNull();
    expect(states[1]!.f_mixed_ejson).toBeNull();
    for (const cells of states) expect(cells._null_present).toEqual([]);
  });

  it("keeps an array field's empty array apart from null and missing", () => {
    const states = [
      doc(ID()),
      doc(ID(), nul("f_arr")),
      doc(ID(), arr("f_arr")),
      doc(ID(), arr("f_arr", (i) => str(i, "x"))),
    ].map((raw) => cellsOf(raw).f_arr_state);
    expect(states).toEqual(["missing", "null", "empty", "value"]);
  });
});

describe("numeric type tags", () => {
  it("keeps Int32 5 and Double 5.0 apart: __t 16 against 1", () => {
    const asInt = cellsOf(doc(ID(), int32("f_num", 5)));
    const asDouble = cellsOf(doc(ID(), double("f_num", 5)));
    expect([asInt.f_num__t, asInt.f_num]).toEqual([16, "5"]);
    expect([asDouble.f_num__t, asDouble.f_num]).toEqual([1, "5"]);
    const swapped = toMongo(model, {
      ...toPg(model, doc(ID(), int32("f_num", 5))),
      parent: { table: model.table, cells: asDouble },
    });
    expect(equivalentV1(doc(ID(), int32("f_num", 5)), swapped).equal).toBe(false);
  });

  it("tags an explicit null with type 10 and lists it", () => {
    const cells = cellsOf(doc(ID(), nul("f_num")));
    expect([cells.f_num__t, cells.f_num, cells._null_present]).toEqual([
      10,
      null,
      ["f_num"],
    ]);
  });

  it("keeps -0 and NaN bit-exact, NaN up to its payload", () => {
    const negZero = cellsOf(doc(ID(), double("f_double", -0)));
    expect(Object.is(negZero.f_double, -0)).toBe(true);
    const nan = cellsOf(doc(ID(), double("f_double", Number.NaN)));
    expect(Number.isNaN(nan.f_double)).toBe(true);
    // PG float8 keeps one NaN: any other payload goes to fidelity, bytes intact.
    const payload = cellsOf(doc(ID(), doubleBits("f_double", 0x7ff0000000000001n)));
    expect(payload.f_double).toBeNull();

    const tagged = cellsOf(doc(ID(), double("f_num", -0)));
    expect([tagged.f_num__t, tagged.f_num, tagged.f_num_neg_zero]).toEqual([
      1,
      "0",
      true,
    ]);
    const words = [Number.NaN, Infinity, -Infinity].map(
      (value) => cellsOf(doc(ID(), double("f_num", value))).f_num,
    );
    expect(words).toEqual(["NaN", "Infinity", "-Infinity"]);
  });

  it("tags offers.offer_id: number cohorts typed, a string kept in fidelity", () => {
    const offers = modelFor(loadContract("offers"));
    const int = cellsOf(doc(ID(), int32("offer_id", 42)), offers);
    const dbl = cellsOf(doc(ID(), double("offer_id", 42.5)), offers);
    const text = cellsOf(doc(ID(), str("offer_id", "42")), offers);
    expect([int.offer_id__t, int.offer_id]).toEqual([16, "42"]);
    expect([dbl.offer_id__t, dbl.offer_id]).toEqual([1, "42.5"]);
    expect([text.offer_id__t, text.offer_id]).toEqual([2, null]);
    expect(text._extra_ejson ?? text._extra_bson).not.toBeNull();
  });
});

describe("money text", () => {
  it("keeps the original string and derives numeric only from a canonical decimal", () => {
    const plain = cellsOf(doc(ID(), str("f_money_text", "1000")));
    expect([plain.f_money_text_text, plain.f_money_text]).toEqual(["1000", "1000"]);
    const padded = cellsOf(doc(ID(), str("f_money_text", "01.50")));
    expect([padded.f_money_text_text, padded.f_money_text]).toEqual(["01.50", null]);
    const fraction = cellsOf(doc(ID(), str("f_atomic", "1.5")));
    expect([fraction.f_atomic_text, fraction.f_atomic]).toEqual(["1.5", null]);
    const number = cellsOf(doc(ID(), int32("f_atomic", 7)));
    expect([number.f_atomic__t, number.f_atomic_text, number.f_atomic]).toEqual([
      16,
      "7",
      "7",
    ]);
  });
});

describe("_id", () => {
  it("stores an ObjectId _id as lowercase hex", () => {
    const rows = roundTrip(model, doc(ID(), str("f_string", "x")));
    expect(rows.parent.cells.id).toBe(OID_HEX);
    expect(rows.parent.cells._extra_bson).toBeUndefined();
  });

  it("carries a string _id in an ObjectId collection through the envelope", () => {
    const rows = roundTrip(model, doc(str("_id", "not-an-object-id")));
    expect(rows.parent.cells.id).toBe("not-an-object-id");
    const envelope = readEnvelope(rows.parent.cells._extra_bson, "");
    expect(envelope.id?.type).toBe(0x02);
  });

  it("says whether D1's key CHECK accepts the row key", () => {
    // An ObjectId-keyed table: CHECK (id ~ '^[0-9a-f]{24}$').
    expect(keyPassesCheck(model, toPg(model, doc(ID())))).toBe(true);
    expect(keyPassesCheck(model, toPg(model, doc(str("_id", "not-an-object-id"))))).toBe(
      false,
    );
    expect(keyPassesCheck(model, toPg(model, doc(int32("_id", 5))))).toBe(false);
    // A string key and a (id__t, id) key carry no hex CHECK.
    const strings = modelFor(loadContract("scheduler_heartbeats"));
    expect(keyPassesCheck(strings, toPg(strings, doc(str("_id", "beat"))))).toBe(true);
    const raw = rawOnlyModel({ db: null, collection: "scratch" });
    expect(keyPassesCheck(raw, toPg(raw, doc(str("_id", "abc"))))).toBe(true);
  });

  it("keys a raw-only namespace by (id__t, id) for mixed _id types", () => {
    const raw = rawOnlyModel({ db: null, collection: "scratch" });
    const ids: [Uint8Array, number, string][] = [
      [objectId("_id", OID), 7, OID_HEX],
      [str("_id", "abc"), 2, "abc"],
      [int32("_id", 5), 16, "5"],
      [double("_id", 5), 1, "5"],
      [int64("_id", 5n), 18, "5"],
      [sub("_id", int32("a", 1)), 3, "0c0000001061000100000000"],
    ];
    for (const [id, type, text] of ids) {
      const rows = roundTrip(raw, doc(id, str("v", "x")));
      expect([rows.parent.cells.id__t, rows.parent.cells.id]).toEqual([type, text]);
    }
  });

  it("refuses an _id of another type whose key text the declared type could hold", () => {
    // Beside the ObjectId of the same hex, both documents would share one row key.
    for (const bytes of [doc(str("_id", OID_HEX)), doc(double("_id", 1e23))]) {
      expect(() => toPg(model, bytes)).toThrow(
        expect.objectContaining({ code: "id-ambiguous", path: "_id" }),
      );
    }
    // A string key: every other type's key text is a string too.
    const strings = modelFor(loadContract("scheduler_heartbeats"));
    for (const bytes of [doc(objectId("_id", OID)), doc(int32("_id", 5))]) {
      expect(() => toPg(strings, bytes)).toThrow(
        expect.objectContaining({ code: "id-ambiguous", path: "_id" }),
      );
    }
    expect(roundTrip(strings, doc(str("_id", OID_HEX))).parent.cells.id).toBe(OID_HEX);
    // A tagged key keeps the types apart, so the same text is no collision.
    const raw = rawOnlyModel({ db: null, collection: "scratch" });
    expect(roundTrip(raw, doc(str("_id", OID_HEX))).parent.cells.id__t).toBe(2);
  });

  it("refuses a textual _id with no canonical key text, whose hex a valid text could share", () => {
    // String bytes [0xff] would key as the hex of its value bytes, which is
    // also the key of the valid string '02000000ff00': Mongo keeps the two apart.
    const invalid = (name: string) => str(name, Uint8Array.from([0xff]));
    const raw = rawOnlyModel({ db: null, collection: "scratch" });
    const strings = modelFor(loadContract("scheduler_heartbeats"));
    for (const m of [raw, strings, model]) {
      expect(() => toPg(m, doc(invalid("_id")))).toThrow(
        expect.objectContaining({ code: "id-unrepresentable", path: "_id" }),
      );
    }
    for (const id of [symbol("_id", "a\u0000b"), regex("_id", [0x61, 0xff], "i")]) {
      expect(() => toPg(raw, doc(id))).toThrow(
        expect.objectContaining({ code: "id-unrepresentable", path: "_id" }),
      );
    }
    // The valid text keeps its key and round-trips.
    expect(roundTrip(raw, doc(str("_id", "02000000ff00"))).parent.cells.id).toBe(
      "02000000ff00",
    );
    expect(roundTrip(strings, doc(str("_id", "02000000ff00"))).parent.cells.id).toBe(
      "02000000ff00",
    );
  });

  it("rejects a document with no _id", () => {
    expect(() => toPg(model, doc(str("f_string", "x")))).toThrow(
      expect.objectContaining({ code: "id-missing", path: "_id" }),
    );
  });

  it("rejects malformed bytes with a value-free code", () => {
    expect(() => toPg(model, Uint8Array.from([5, 0, 0, 0, 1]))).toThrow(
      expect.objectContaining({ code: "malformed-source", path: "" }),
    );
  });
});

describe("toMongo on rows it did not write", () => {
  const rows = toPg(model, doc(ID(), int32("f_int", 1), str("note", "x")));
  const withCells = (cells: Record<string, unknown>): PgRows => ({
    ...rows,
    parent: {
      table: model.table,
      cells: { ...rows.parent.cells, ...cells } as PgRows["parent"]["cells"],
    },
  });
  const refusal = (bad: PgRows) => {
    try {
      toMongo(model, bad);
    } catch (error) {
      return {
        name: (error as Error).name,
        code: (error as { code?: unknown }).code,
        path: (error as { path?: unknown }).path,
        message: (error as Error).message,
      };
    }
    return null;
  };

  it("refuses a cell of the wrong JS type, naming only the column's field", () => {
    const error = refusal(withCells({ f_int: "1" }));
    expect(error).toMatchObject({ name: "TransformError", code: "cell-type", path: "f_int" });
  });

  it("refuses corrupt extras with the fidelity codec's code, never its text", () => {
    const error = refusal(withCells({ _extra_ejson: "{not json" }));
    expect(error).toMatchObject({ name: "TransformError", code: "fidelity-unparsable-ejson" });
    expect(error?.message).not.toContain("not json");
  });

  it("refuses key cells that no longer name the _id the envelope carries", () => {
    const carried = toPg(model, doc(str("_id", "not-an-object-id")));
    const moved: PgRows = {
      ...carried,
      parent: { table: model.table, cells: { ...carried.parent.cells, id: "other-id" } },
    };
    expect(refusal(moved)).toMatchObject({ code: "id-mismatch", path: "_id" });
  });

  it("refuses an envelope _id with no canonical key text, even when its hex names the key", () => {
    const raw = rawOnlyModel({ db: null, collection: "scratch" });
    const valid = toPg(raw, doc(str("_id", "02000000ff00")));
    const envelope = envelopeBytes({
      id: { type: 0x02, value: Uint8Array.from([2, 0, 0, 0, 0xff, 0]) },
    });
    const crafted: PgRows = {
      ...valid,
      parent: { table: raw.table, cells: { ...valid.parent.cells, _extra_bson: envelope } },
    };
    expect(() => toMongo(raw, crafted)).toThrow(
      expect.objectContaining({ code: "id-unrepresentable", path: "_id" }),
    );
  });

  it("refuses a _null_present name that is unknown, listed twice or beside a value", () => {
    // 'note' is undeclared, f_mixed keeps presence in f_mixed_state, f_int holds 1.
    for (const list of [["note"], ["f_mixed"], ["f_string", "f_string"], ["f_int"]]) {
      expect(refusal(withCells({ _null_present: list }))).toMatchObject({
        name: "TransformError",
        code: "null-present",
        path: "_null_present",
      });
    }
  });

  it("refuses a value beside a <f>_state of 'missing' or 'null'", () => {
    const ejson = toPg(model, doc(ID(), sub("f_mixed", int32("a", 1)))).parent.cells
      .f_mixed_ejson;
    expect(typeof ejson).toBe("string");
    for (const state of ["missing", "null"]) {
      expect(refusal(withCells({ f_mixed_state: state, f_mixed_ejson: ejson }))).toMatchObject({
        name: "TransformError",
        code: "presence-mismatch",
        path: "f_mixed",
      });
    }
  });

  it("refuses presence that points at the extras when the extras do not hold the field", () => {
    // 'value' with the ejson NULL, and a type tag with its text NULL, mean
    // toPg sent the element to fidelity; with no extra of that name it is gone.
    const cases: [Record<string, unknown>, string][] = [
      [{ f_mixed_state: "value", f_mixed_ejson: null }, "f_mixed"],
      [{ f_mixed_state: "empty", f_mixed_ejson: null }, "f_mixed"],
      [{ f_num__t: 16, f_num: null }, "f_num"],
    ];
    for (const [cells, path] of cases) {
      expect(refusal(withCells(cells))).toMatchObject({ code: "presence-mismatch", path });
    }
    // An explicit null is tagged null.
    expect(refusal(withCells({ f_num__t: 16, _null_present: ["f_num"] }))).toMatchObject({
      code: "presence-mismatch",
      path: "f_num",
    });
  });

  it("refuses an extra of a name whose slot already holds a value", () => {
    const offType = toPg(model, doc(ID(), double("f_int", 5))).parent.cells;
    expect(typeof offType._extra_ejson).toBe("string");
    // f_int holds 1, and the extras hold another f_int.
    expect(refusal(withCells({ _extra_ejson: offType._extra_ejson }))).toMatchObject({
      code: "presence-mismatch",
      path: "f_int",
    });
    const mixed = toPg(model, doc(ID(), sub("f_mixed", int32("a", 1)))).parent.cells;
    const twice = toPg(model, doc(ID(), int32("f_mixed", 1), int32("f_mixed", 2))).parent
      .cells;
    // A repeated name goes to the extras whole, in the envelope.
    expect(twice.f_mixed_state).toBe("missing");
    expect(twice._extra_bson).toBeInstanceOf(Uint8Array);
    expect(
      refusal(
        withCells({
          f_mixed_state: "value",
          f_mixed_ejson: mixed.f_mixed_ejson,
          _extra_ejson: null,
          _extra_bson: twice._extra_bson,
        }),
      ),
    ).toMatchObject({ code: "presence-mismatch", path: "f_mixed" });
  });

  it("still takes a duplicate _id from the extras beside the key", () => {
    roundTrip(model, doc(ID(), int32("f_int", 1), objectId("_id", OID)));
  });

  it("refuses rows of another table and an order record that does not fit", () => {
    expect(refusal({ ...rows, parent: { ...rows.parent, table: "other" } })).toMatchObject({
      code: "table-mismatch",
    });
    const order = toPg(model, doc(int32("f_int", 1), ID())).parent.cells._extra_bson;
    expect(refusal(withCells({ _extra_bson: order, f_int: null }))).toMatchObject({
      code: "order-mismatch",
    });
  });
});

