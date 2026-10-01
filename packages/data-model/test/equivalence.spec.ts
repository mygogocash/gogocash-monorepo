import { BSON, Decimal128 } from "bson";
import { describe, expect, it } from "vitest";

import {
  BSON_TYPE,
  equivalentV1,
  RELATION_V1,
  type DiffV1,
  type EquivalenceOptionsV1,
} from "../src";
import {
  arr,
  ascii,
  binary,
  bool,
  code,
  codeWithScope,
  concat,
  date,
  dbPointer,
  decimal128,
  doc,
  double,
  doubleBits,
  element,
  int32,
  int64,
  maxKey,
  minKey,
  nul,
  objectId,
  patch,
  regex,
  str,
  sub,
  symbol,
  timestamp,
  undef,
} from "./fixtures/raw-bson-writer";

const UUID_BYTES = [
  0x11, 0x11, 0x11, 0x11, 0x22, 0x22, 0x44, 0x44, 0x88, 0x88, 0x33, 0x33, 0x33,
  0x33, 0x33, 0x33,
];
const OID = [0x5f, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const OID_HEX = "5f0102030405060708090a0b";
const DEC_1_0 = Array.from(Decimal128.fromString("1.0").bytes);
const DEC_1_00 = Array.from(Decimal128.fromString("1.00").bytes);
const NAN = 0x7ff8000000000000n;
const NAN_WITH_PAYLOAD = 0x7ff8000000000001n;
const NEGATIVE_NAN = 0xfff8000000000000n;
const BEYOND_JS_DATE = 8640000000000001n;

const MONEY: EquivalenceOptionsV1 = {
  numericNormalizedPaths: ["amount", "balance[].amount"],
};
const WAIVED: EquivalenceOptionsV1 = { topLevelKeyOrderWaived: true };

function compare(a: Uint8Array, b: Uint8Array, options?: EquivalenceOptionsV1) {
  const result = equivalentV1(a, b, options);
  expect(result.relation).toBe(RELATION_V1);
  expect(result.equal).toBe(result.diffs.length === 0);
  // Deterministic: the same inputs always give the same diffs, in order.
  expect(equivalentV1(a, b, options)).toEqual(result);
  return result;
}

function expectEqual(
  a: Uint8Array,
  b: Uint8Array,
  options?: EquivalenceOptionsV1,
) {
  expect(compare(a, b, options).diffs).toEqual([]);
}

function expectDiffs(
  a: Uint8Array,
  b: Uint8Array,
  diffs: readonly DiffV1[],
  options?: EquivalenceOptionsV1,
) {
  const result = compare(a, b, options);
  expect(result.equal).toBe(false);
  expect(result.diffs).toEqual(diffs);
}

const diff = (
  path: string,
  kind: DiffV1["kind"],
  aType: DiffV1["aType"],
  bType: DiffV1["bType"],
): DiffV1 => ({ path, kind, aType, bType });

/** Every BSON type once, including the ones only raw bytes can express. */
function everyType(): Uint8Array {
  return doc(
    double("d", 5),
    doubleBits("nan", NAN_WITH_PAYLOAD),
    double("negZero", -0),
    str("s", [0xff, 0x00, 0x41]),
    sub("o", int32("k", 1)),
    arr(
      "a",
      (i) => int32(i, 1),
      (i) => int32(i, 1),
    ),
    binary("b", 4, UUID_BYTES),
    undef("u"),
    objectId("id", OID),
    bool("t", 1),
    date("when", BEYOND_JS_DATE),
    nul("z"),
    regex("r", "a", "sx"),
    dbPointer("p", "db.c", OID),
    code("js", "f()"),
    symbol("sym", "y"),
    codeWithScope("cws", "g()", doc(int32("x", 1))),
    int32("i", -7),
    timestamp("ts", 42n),
    int64("l", 9007199254740993n),
    decimal128("dec", DEC_1_0),
    minKey("lo"),
    maxKey("hi"),
    int32("i", 8),
  );
}

describe("R1: presence is exact", () => {
  it("equal when presence and kind match", () => {
    expectEqual(doc(), doc());
    expectEqual(doc(nul("a")), doc(nul("a")));
    expectEqual(doc(sub("a")), doc(sub("a")));
    expectEqual(doc(arr("a")), doc(arr("a")));
  });

  it("missing, null, empty string, empty array and empty object all differ", () => {
    expectDiffs(doc(), doc(nul("a")), [
      diff("a", "missing", "missing", "null"),
    ]);
    expectDiffs(doc(nul("a")), doc(), [
      diff("a", "missing", "null", "missing"),
    ]);
    expectDiffs(doc(nul("a")), doc(str("a", "")), [
      diff("a", "type", "null", "string"),
    ]);
    expectDiffs(doc(str("a", "")), doc(arr("a")), [
      diff("a", "type", "string", "array"),
    ]);
    expectDiffs(doc(arr("a")), doc(sub("a")), [
      diff("a", "type", "array", "object"),
    ]);
    expectDiffs(doc(nul("a")), doc(undef("a")), [
      diff("a", "type", "null", "undefined"),
    ]);
  });
});

describe("R2: non-numeric types are exact", () => {
  it("equal when binary subtype, regex flags and id type match", () => {
    expectEqual(
      doc(binary("b", 4, UUID_BYTES)),
      doc(binary("b", 4, UUID_BYTES)),
    );
    expectEqual(doc(regex("r", "a", "sx")), doc(regex("r", "a", "sx")));
    expectEqual(doc(objectId("_id", OID)), doc(objectId("_id", OID)));
  });

  it("binary subtype, regex flags, ObjectId vs string and Date vs string differ", () => {
    expectDiffs(
      doc(binary("b", 4, UUID_BYTES)),
      doc(binary("b", 0, UUID_BYTES)),
      [diff("b", "binary-subtype", "binData:4", "binData:0")],
    );
    expectDiffs(
      doc(binary("b", 4, UUID_BYTES)),
      doc(binary("b", 3, UUID_BYTES)),
      [diff("b", "binary-subtype", "binData:4", "binData:3")],
    );
    expectDiffs(
      doc(binary("b", 4, UUID_BYTES)),
      doc(binary("b", 4, UUID_BYTES.slice(0, 15))),
      [diff("b", "value", "binData:4", "binData:4")],
    );
    expectDiffs(doc(regex("r", "a", "sx")), doc(regex("r", "a", "s")), [
      diff("r", "regex-flags", "regex", "regex"),
    ]);
    // Flags are stored bytes: no reordering, even into bson's alphabetical order.
    expectDiffs(doc(regex("r", "a", "sx")), doc(regex("r", "a", "xs")), [
      diff("r", "regex-flags", "regex", "regex"),
    ]);
    expectDiffs(doc(regex("r", "a", "sx")), doc(regex("r", "b", "sx")), [
      diff("r", "value", "regex", "regex"),
    ]);
    expectDiffs(doc(objectId("_id", OID)), doc(str("_id", OID_HEX)), [
      diff("_id", "type", "objectId", "string"),
    ]);
    expectDiffs(
      doc(date("at", 0n)),
      doc(str("at", "1970-01-01T00:00:00.000Z")),
      [diff("at", "type", "date", "string")],
    );
    expectDiffs(doc(timestamp("at", 0n)), doc(date("at", 0n)), [
      diff("at", "type", "timestamp", "date"),
    ]);
  });
});

describe("R3: numeric subtypes compare by value only on normalized paths", () => {
  it("Int32, Int64 and Double of the same value are equal on a normalized path", () => {
    expectEqual(doc(int32("amount", 5)), doc(int64("amount", 5n)), MONEY);
    expectEqual(doc(int32("amount", 5)), doc(double("amount", 5)), MONEY);
    expectEqual(doc(int64("amount", -5n)), doc(double("amount", -5)), MONEY);
    expectEqual(
      doc(arr("balance", (i) => sub(i, int32("amount", 5)))),
      doc(arr("balance", (i) => sub(i, double("amount", 5)))),
      MONEY,
    );
  });

  it("NaN equals NaN on any path, whatever its payload bits", () => {
    expectEqual(doc(doubleBits("x", NAN)), doc(doubleBits("x", NAN)));
    expectEqual(
      doc(doubleBits("x", NAN)),
      doc(doubleBits("x", NAN_WITH_PAYLOAD)),
    );
    expectEqual(doc(doubleBits("x", NAN)), doc(doubleBits("x", NEGATIVE_NAN)));
  });

  it("a waived path treats -0 as +0", () => {
    expectEqual(doc(double("x", -0)), doc(double("x", 0)), {
      negativeZeroWaivedPaths: ["x"],
    });
    expectEqual(doc(double("amount", -0)), doc(int32("amount", 0)), {
      ...MONEY,
      negativeZeroWaivedPaths: ["amount"],
    });
  });

  it("keeps exact types off normalized paths and exact values on them", () => {
    expectDiffs(
      doc(int32("x", 5)),
      doc(double("x", 5)),
      [diff("x", "type", "int", "double")],
      MONEY,
    );
    expectDiffs(doc(int32("x", 5)), doc(int64("x", 5n)), [
      diff("x", "type", "int", "long"),
    ]);
    expectDiffs(
      doc(double("amount", -0)),
      doc(int32("amount", 0)),
      [diff("amount", "negative-zero", "double", "int")],
      MONEY,
    );
    expectDiffs(doc(double("x", -0)), doc(double("x", 0)), [
      diff("x", "negative-zero", "double", "double"),
    ]);
    expectDiffs(
      doc(double("y", -0)),
      doc(double("y", 0)),
      [diff("y", "negative-zero", "double", "double")],
      { negativeZeroWaivedPaths: ["x"] },
    );
    expectDiffs(
      doc(int64("amount", 9007199254740993n)),
      doc(double("amount", 2 ** 53)),
      [diff("amount", "numeric-value", "long", "double")],
      MONEY,
    );
    expectDiffs(
      doc(double("amount", 5.5)),
      doc(int32("amount", 5)),
      [diff("amount", "numeric-value", "double", "int")],
      MONEY,
    );
    expectDiffs(
      doc(int32("amount", 5)),
      doc(int64("amount", 6n)),
      [diff("amount", "numeric-value", "int", "long")],
      MONEY,
    );
    expectDiffs(
      doc(doubleBits("amount", NAN)),
      doc(int32("amount", 0)),
      [diff("amount", "numeric-value", "double", "int")],
      MONEY,
    );
    expectDiffs(
      doc(double("amount", Infinity)),
      doc(int64("amount", 9223372036854775807n)),
      [diff("amount", "numeric-value", "double", "long")],
      MONEY,
    );
    expectDiffs(doc(double("x", 1.5)), doc(double("x", 2.5)), [
      diff("x", "value", "double", "double"),
    ]);
    // Decimal128 is not one of the normalized subtypes.
    expectDiffs(
      doc(decimal128("amount", DEC_1_0)),
      doc(double("amount", 1)),
      [diff("amount", "type", "decimal", "double")],
      MONEY,
    );
    // 'amount' names the top-level field only.
    expectDiffs(
      doc(sub("nested", int32("amount", 5))),
      doc(sub("nested", double("amount", 5))),
      [diff("nested.amount", "type", "int", "double")],
      MONEY,
    );
  });
});

describe("R4: arrays are exact, key order counts unless waived at the top level", () => {
  it("equal when order matches, or differs only at a waived top level", () => {
    expectEqual(
      doc(
        arr(
          "arr",
          (i) => int32(i, 1),
          (i) => int32(i, 2),
        ),
      ),
      doc(
        arr(
          "arr",
          (i) => int32(i, 1),
          (i) => int32(i, 2),
        ),
      ),
    );
    expectEqual(
      doc(int32("a", 1), int32("b", 2)),
      doc(int32("b", 2), int32("a", 1)),
      WAIVED,
    );
    // Duplicate names pair up by occurrence, so their relative order still holds.
    expectEqual(
      doc(int32("a", 1), int32("b", 0), int32("a", 2)),
      doc(int32("b", 0), int32("a", 1), int32("a", 2)),
      WAIVED,
    );
  });

  it("key order, array order, array length and duplicate occurrences differ", () => {
    expectDiffs(
      doc(int32("a", 1), int32("b", 2)),
      doc(int32("b", 2), int32("a", 1)),
      [diff("", "key-order", "object", "object")],
    );
    expectDiffs(
      doc(sub("x", int32("a", 1), int32("b", 2))),
      doc(sub("x", int32("b", 2), int32("a", 1))),
      [diff("x", "key-order", "object", "object")],
      WAIVED,
    );
    expectDiffs(
      doc(
        arr(
          "arr",
          (i) => int32(i, 1),
          (i) => int32(i, 2),
        ),
      ),
      doc(
        arr(
          "arr",
          (i) => int32(i, 2),
          (i) => int32(i, 1),
        ),
      ),
      [
        diff("arr[0]", "value", "int", "int"),
        diff("arr[1]", "value", "int", "int"),
      ],
    );
    expectDiffs(
      doc(
        arr(
          "arr",
          (i) => int32(i, 1),
          (i) => int32(i, 1),
        ),
      ),
      doc(arr("arr", (i) => int32(i, 1))),
      [diff("arr", "array-length", "array", "array")],
    );
    expectDiffs(
      doc(element(BSON_TYPE.array, "arr", doc(int32("0", 1), int32("2", 2)))),
      doc(element(BSON_TYPE.array, "arr", doc(int32("0", 1), int32("1", 2)))),
      [diff("arr[1]", "array-index", "int", "int")],
    );
    expectDiffs(doc(int32("a", 1), int32("a", 2)), doc(int32("a", 1)), [
      diff("a~2", "missing", "int", "missing"),
    ]);
    expectDiffs(
      doc(int32("a", 1), int32("a", 2)),
      doc(int32("a", 2), int32("a", 1)),
      [diff("a", "value", "int", "int"), diff("a~2", "value", "int", "int")],
      WAIVED,
    );
    // Fidelity subdocuments keep exact types and bytes.
    expectDiffs(doc(sub("m", double("v", 5))), doc(sub("m", int32("v", 5))), [
      diff("m.v", "type", "double", "int"),
    ]);
  });
});

describe("R5: strings are byte-exact", () => {
  it("equal for identical bytes, including invalid UTF-8 and interior NUL", () => {
    const invalid = doc(str("s", [0xff]));
    // A parsed-object comparator never even gets this far.
    expect(() => BSON.deserialize(invalid)).toThrow();
    expectEqual(invalid, doc(str("s", [0xff])));
    expectEqual(
      doc(str("s", [0x61, 0x00, 0x62])),
      doc(str("s", [0x61, 0x00, 0x62])),
    );
  });

  it("differs on any byte, where decoding would merge them", () => {
    const lossy = new TextDecoder("utf-8");
    expect(lossy.decode(Uint8Array.of(0xff))).toBe(
      lossy.decode(Uint8Array.of(0xfe)),
    );
    expectDiffs(doc(str("s", [0xff])), doc(str("s", [0xfe])), [
      diff("s", "value", "string", "string"),
    ]);
    expectDiffs(
      doc(str("s", [0x61, 0x00, 0x62])),
      doc(str("s", [0x61, 0x00, 0x63])),
      [diff("s", "value", "string", "string")],
    );
    expectDiffs(doc(str("s", [0x61, 0x00, 0x62])), doc(str("s", "a")), [
      diff("s", "value", "string", "string"),
    ]);
    // NFC e-acute vs NFD e + combining acute.
    expectDiffs(
      doc(str("s", [0xc3, 0xa9])),
      doc(str("s", [0x65, 0xcc, 0x81])),
      [diff("s", "value", "string", "string")],
    );
    expectDiffs(doc(str("s", "A")), doc(str("s", "a")), [
      diff("s", "value", "string", "string"),
    ]);
  });
});

describe("R6: nothing else is normalized", () => {
  it("a byte-identical document of every BSON type is equal under the defaults", () => {
    expectEqual(everyType(), everyType());
  });

  it("Decimal128 scale, out-of-range dates, whitespace, scopes and symbols differ", () => {
    expectDiffs(doc(decimal128("d", DEC_1_0)), doc(decimal128("d", DEC_1_00)), [
      diff("d", "value", "decimal", "decimal"),
    ]);
    const early = doc(date("at", BEYOND_JS_DATE));
    const late = doc(date("at", BEYOND_JS_DATE + 1n));
    // Both parse to an Invalid Date, so a parsed comparator calls them equal.
    const parsed = [early, late].map((bytes) =>
      (BSON.deserialize(bytes).at as Date).getTime(),
    );
    expect(parsed.every(Number.isNaN)).toBe(true);
    expectDiffs(early, late, [diff("at", "value", "date", "date")]);
    expectDiffs(doc(str("s", "a")), doc(str("s", "a ")), [
      diff("s", "value", "string", "string"),
    ]);
    expectDiffs(
      doc(codeWithScope("c", "f()", doc(int32("x", 1)))),
      doc(codeWithScope("c", "f()", doc(int32("x", 2)))),
      [diff("c", "value", "javascriptWithScope", "javascriptWithScope")],
    );
    expectDiffs(doc(symbol("s", "y")), doc(str("s", "y")), [
      diff("s", "type", "symbol", "string"),
    ]);
    expectDiffs(doc(bool("t", 0)), doc(bool("t", 1)), [
      diff("t", "value", "bool", "bool"),
    ]);
  });
});

describe("malformed input", () => {
  const truncated = everyType().subarray(0, 40);

  it("is never equal, even to identical bytes", () => {
    expectDiffs(truncated, Uint8Array.from(truncated), [
      diff("", "malformed", "malformed", "malformed"),
    ]);
    expectDiffs(truncated, everyType(), [
      diff("", "malformed", "malformed", "object"),
    ]);
    expectDiffs(everyType(), concat(everyType(), [0]), [
      diff("", "malformed", "object", "malformed"),
    ]);
    const badInner = doc(sub("o", int32("k", 1)));
    expectDiffs(badInner, patch(badInner, 18, [1]), [
      diff("", "malformed", "object", "malformed"),
    ]);
  });
});

describe("input and option guards", () => {
  it("accepts raw bytes only, never parsed documents", () => {
    const parsed = { a: 1 } as unknown as Uint8Array;
    expect(() => equivalentV1(parsed, doc())).toThrow(TypeError);
    expect(() => equivalentV1(doc(), parsed)).toThrow(TypeError);
    expectEqual(Buffer.from(doc(int32("a", 1))), doc(int32("a", 1)));
  });

  it("rejects malformed option paths by index", () => {
    expect(() =>
      equivalentV1(doc(), doc(), {
        numericNormalizedPaths: ["amount", "a..b"],
      }),
    ).toThrow(/numericNormalizedPaths\[1\]/);
    expect(() =>
      equivalentV1(doc(), doc(), { negativeZeroWaivedPaths: ["0"] }),
    ).toThrow(/negativeZeroWaivedPaths\[0\]/);
    expect(() =>
      equivalentV1(doc(), doc(), { numericNormalizedPaths: ["balance.[]"] }),
    ).toThrow(TypeError);
    expect(() =>
      equivalentV1(doc(), doc(), {
        topLevelKeyOrderWaived: "yes" as unknown as boolean,
      }),
    ).toThrow(TypeError);
  });

  it("keeps raw names apart even when they spell the same text once decoded", () => {
    // Two invalid UTF-8 names that a lossy decoder turns into the same key.
    expectDiffs(doc(int32([0xff], 1)), doc(int32([0xfe], 1)), [
      {
        path: expect.any(String),
        kind: "missing",
        aType: "int",
        bType: "missing",
      },
      {
        path: expect.any(String),
        kind: "missing",
        aType: "missing",
        bType: "int",
      },
    ] as unknown as DiffV1[]);
    expectEqual(doc(int32(ascii("a"), 1)), doc(int32("a", 1)));
  });
});
