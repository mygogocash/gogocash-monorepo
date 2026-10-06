import { BSON, Decimal128, EJSON } from "bson";
import { describe, expect, it } from "vitest";

import { walkDocument, type BsonElement } from "../../src/bson-walk.ts";
import {
  decodeElementsFidelity,
  decodeValueFidelity,
  derivedJsonb,
  encodeElementsFidelity,
  encodeValueFidelity,
  TransformFidelityError,
  type FidelityCell,
} from "../../src/transform/fidelity.ts";
import { createDoubleSampler } from "../../../money/test/support/prng.ts";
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
  regex,
  str,
  sub,
  symbol,
  timestamp,
  undef,
} from "../fixtures/raw-bson-writer.ts";

// Every fixture is a one-element document whose element is named 'v'; the
// cell under test holds that element's value only.

const OID = Uint8Array.from({ length: 12 }, (_, i) => 0xa0 + i);
const READ_OPTIONS = {
  promoteValues: false,
  promoteLongs: false,
  promoteBuffers: false,
  bsonRegExp: true,
} as const;

function decimalBytes(text: string): Uint8Array {
  return Uint8Array.from(Decimal128.fromString(text).bytes);
}

/** A Decimal128 from its two 64-bit halves, for non-canonical encodings. */
function decimalWords(high: bigint, low: bigint): Uint8Array {
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  view.setBigUint64(0, low, true);
  view.setBigUint64(8, high, true);
  return out;
}

const UTF8 = [0xc3, 0xa9, 0xf0, 0x9f, 0x98, 0x80]; // e-acute, an astral emoji
const ESCAPES = [
  0x22, 0x5c, 0x2f, 0x08, 0x0c, 0x0a, 0x0d, 0x09, 0x01, 0x1f, 0x7f,
];

/** Values that canonical EJSON carries exactly: each must pick ejson. */
const REGULAR: readonly [string, Uint8Array][] = [
  ["double 5.0", doc(double("v", 5))],
  ["double 0.1", doc(double("v", 0.1))],
  ["double -0", doc(double("v", -0))],
  ["double 1e21", doc(double("v", 1e21))],
  ["double max", doc(double("v", Number.MAX_VALUE))],
  ["double min subnormal", doc(double("v", Number.MIN_VALUE))],
  ["double +Infinity", doc(double("v", Infinity))],
  ["double -Infinity", doc(double("v", -Infinity))],
  ["double canonical NaN", doc(doubleBits("v", 0x7ff8000000000000n))],
  ["string", doc(str("v", "x"))],
  ["empty string", doc(str("v", ""))],
  ["string, multi-byte UTF-8", doc(str("v", UTF8))],
  ["string, escapes and controls", doc(str("v", ESCAPES))],
  ["string, leading BOM", doc(str("v", [0xef, 0xbb, 0xbf, 0x61]))],
  ["document", doc(sub("v", int32("b", 1), str("a", "x")))],
  ["empty document", doc(sub("v"))],
  ["document, UTF-8 name", doc(sub("v", int32(UTF8, 1)))],
  ["document, empty name", doc(sub("v", int32("", 1)))],
  [
    "array",
    doc(
      arr(
        "v",
        (i) => int32(i, 1),
        (i) => str(i, "y"),
        (i) => sub(i, nul("n")),
      ),
    ),
  ],
  ["empty array", doc(arr("v"))],
  ["binary subtype 0", doc(binary("v", 0, [1, 2, 3]))],
  ["binary subtype 0, empty", doc(binary("v", 0, []))],
  ["binary subtype 2", doc(binary("v", 2, [3, 0, 0, 0, 1, 2, 3]))],
  ["binary subtype 4", doc(binary("v", 4, new Uint8Array(16).fill(7)))],
  ["binary subtype 0x80", doc(binary("v", 0x80, [9]))],
  ["objectId", doc(objectId("v", OID))],
  ["bool true", doc(bool("v", 1))],
  ["bool false", doc(bool("v", 0))],
  ["date epoch", doc(date("v", 0n))],
  ["date", doc(date("v", 1_700_000_000_123n))],
  ["date before 1970", doc(date("v", -1n))],
  ["date at the JS limit", doc(date("v", 8_640_000_000_000_000n))],
  ["null", doc(nul("v"))],
  ["regex", doc(regex("v", "a", "sx"))],
  ["regex, escapes", doc(regex("v", '^a\\.b"$', "imsux"))],
  ["regex, empty", doc(regex("v", "", ""))],
  ["javascript", doc(code("v", "return 1;"))],
  ["symbol", doc(symbol("v", "s"))],
  ["code with scope", doc(codeWithScope("v", "x", doc(int32("a", 1))))],
  ["code with empty scope", doc(codeWithScope("v", "x", doc()))],
  ["int32", doc(int32("v", 5))],
  ["int32 min", doc(int32("v", -2147483648))],
  ["timestamp", doc(timestamp("v", (7n << 32n) | 3n))],
  ["timestamp max", doc(timestamp("v", 0xffffffffffffffffn))],
  ["long above 2^53", doc(int64("v", 9007199254740993n))],
  ["long min", doc(int64("v", -9223372036854775808n))],
  ["decimal 1.00", doc(decimal128("v", decimalBytes("1.00")))],
  ["decimal -0", doc(decimal128("v", decimalBytes("-0")))],
  ["decimal NaN", doc(decimal128("v", decimalBytes("NaN")))],
  ["decimal -Infinity", doc(decimal128("v", decimalBytes("-Infinity")))],
  ["minKey", doc(minKey("v"))],
  ["maxKey", doc(maxKey("v"))],
];

/** Irregular names and text: each must go to bson without a round trip. */
const IRREGULAR: readonly [string, Uint8Array][] = [
  ["duplicate name", doc(sub("v", int32("a", 1), int32("a", 2)))],
  ["integer-like name", doc(sub("v", int32("b", 1), int32("1", 2)))],
  ["negative integer-like name", doc(sub("v", int32("-3", 1)))],
  ["zero-padded integer-like name", doc(sub("v", int32("007", 1)))],
  ["$-prefixed name", doc(sub("v", int32("$x", 1)))],
  ["wrapper name", doc(sub("v", str("$oid", "0123456789abcdef01234567")))],
  ["$ref and $id", doc(sub("v", str("$ref", "c"), objectId("$id", OID)))],
  ["dotted name", doc(sub("v", int32("a.b", 1)))],
  ["__proto__ name", doc(sub("v", sub("__proto__", int32("a", 1))))],
  ["invalid UTF-8 name", doc(sub("v", int32([0xff], 1)))],
  ["truncated UTF-8 name", doc(sub("v", int32([0x61, 0xc3], 1)))],
  ["NUL in a string", doc(str("v", [0x61, 0x00, 0x62]))],
  ["invalid UTF-8 string", doc(str("v", [0xc3]))],
  ["overlong UTF-8 string", doc(str("v", [0xc0, 0xaf]))],
  ["UTF-8 surrogate string", doc(str("v", [0xed, 0xa0, 0x80]))],
  ["NUL in code", doc(code("v", [0x61, 0x00]))],
  ["NUL in a symbol", doc(symbol("v", [0x00]))],
  ["invalid UTF-8 regex pattern", doc(regex("v", [0xff], ""))],
  [
    "out-of-order array keys",
    doc(element(0x04, "v", doc(int32("1", 1), int32("0", 2)))),
  ],
  ["non-numeric array key", doc(element(0x04, "v", doc(int32("x", 1))))],
  [
    "gap in array keys",
    doc(element(0x04, "v", doc(int32("0", 1), int32("2", 2)))),
  ],
  [
    "nested irregular name",
    doc(
      arr("v", (i) =>
        sub(
          i,
          arr("a", (j) => sub(j, int32("$x", 1))),
        ),
      ),
    ),
  ],
  [
    "irregular name in a code scope",
    doc(codeWithScope("v", "x", doc(int32("$x", 1)))),
  ],
  [
    "NUL in a scope string",
    doc(codeWithScope("v", "x", doc(str("a", [0x00])))),
  ],
];

/** Regular names whose canonical text does not decode to the same bytes. */
const SELF_VERIFY: readonly [string, Uint8Array][] = [
  ["undefined", doc(undef("v"))],
  ["undefined in a document", doc(sub("v", undef("a")))],
  ["date past the JS range", doc(date("v", 8_640_000_000_000_001n))],
  ["date before the JS range", doc(date("v", -8_640_000_000_000_001n))],
  ["unsorted regex flags", doc(regex("v", "a", "xs"))],
  ["unknown regex flag", doc(regex("v", "a", "g"))],
  ["NaN with a payload", doc(doubleBits("v", 0x7ff8000000000001n))],
  ["negative NaN", doc(doubleBits("v", 0xfff8000000000000n))],
  [
    "non-canonical decimal coefficient",
    doc(
      decimal128(
        "v",
        decimalWords(
          (0x1820n << 49n) | ((1n << 49n) - 1n),
          0xffffffffffffffffn,
        ),
      ),
    ),
  ],
  [
    "decimal 11-form",
    doc(decimal128("v", decimalWords(0x6000000000000000n, 1n))),
  ],
  ["dbPointer", doc(dbPointer("v", "db.c", OID))],
  [
    "binary subtype 2 with a bad inner length",
    doc(binary("v", 2, [9, 0, 0, 0, 1])),
  ],
  [
    "binary subtype 2 shorter than its inner length",
    doc(binary("v", 2, [1, 0])),
  ],
  ["binary subtype 4 of 3 bytes", doc(binary("v", 4, [1, 2, 3]))],
  ["a _bsontype name", doc(sub("v", str("_bsontype", "ObjectId")))],
];

function only(fixture: Uint8Array): BsonElement {
  const elements = walkDocument(fixture);
  expect(elements).toHaveLength(1);
  return elements[0]!;
}

function valueBytes(fixture: Uint8Array, el: BsonElement): Uint8Array {
  return fixture.slice(el.valueStart, el.valueEnd);
}

function expectValueRoundTrip(fixture: Uint8Array): FidelityCell {
  const el = only(fixture);
  const cell = encodeValueFidelity(fixture, el);
  expect((cell.ejson === null) !== (cell.bson === null)).toBe(true);
  const back = decodeValueFidelity(cell);
  expect(back.type).toBe(el.type);
  expect(back.value).toEqual(valueBytes(fixture, el));
  return cell;
}

function elementSlices(bytes: Uint8Array): Uint8Array[] {
  return walkDocument(bytes).map((el) =>
    bytes.slice(el.nameStart - 1, el.valueEnd),
  );
}

describe("encodeValueFidelity / decodeValueFidelity", () => {
  it.each(REGULAR)("keeps %s as canonical ejson, byte-exact", (_, fixture) => {
    const cell = expectValueRoundTrip(fixture);
    expect(cell.ejson).not.toBeNull();
    expect(cell.bson).toBeNull();
  });

  it.each(IRREGULAR)("routes %s to bson, byte-exact", (_, fixture) => {
    const cell = expectValueRoundTrip(fixture);
    expect(cell.ejson).toBeNull();
    expect(cell.bson).not.toBeNull();
  });

  it.each(SELF_VERIFY)(
    "routes %s to bson when the canonical text would not round-trip",
    (_, fixture) => {
      const cell = expectValueRoundTrip(fixture);
      expect(cell.ejson).toBeNull();
      expect(cell.bson).not.toBeNull();
    },
  );

  it("writes the same text as bson's canonical writer for every regular fixture", () => {
    for (const [, fixture] of REGULAR) {
      const decoded = BSON.deserialize(fixture, READ_OPTIONS) as { v: unknown };
      const oracle = EJSON.stringify(decoded.v, undefined, undefined, {
        relaxed: false,
      });
      expect(encodeValueFidelity(fixture, only(fixture)).ejson).toBe(oracle);
    }
  });

  it("writes the canonical wrappers for the self-test scalars", () => {
    const text = (fixture: Uint8Array) =>
      encodeValueFidelity(fixture, only(fixture)).ejson;
    expect(text(doc(int32("v", 5)))).toBe('{"$numberInt":"5"}');
    expect(text(doc(double("v", 5)))).toBe('{"$numberDouble":"5.0"}');
    expect(text(doc(double("v", -0)))).toBe('{"$numberDouble":"-0.0"}');
    expect(text(doc(doubleBits("v", 0x7ff8000000000000n)))).toBe(
      '{"$numberDouble":"NaN"}',
    );
    expect(text(doc(int64("v", 9007199254740993n)))).toBe(
      '{"$numberLong":"9007199254740993"}',
    );
    expect(text(doc(regex("v", "a", "sx")))).toBe(
      '{"$regularExpression":{"pattern":"a","options":"sx"}}',
    );
    expect(text(doc(binary("v", 4, new Uint8Array(16))))).toBe(
      '{"$binary":{"base64":"AAAAAAAAAAAAAAAAAAAAAA==","subType":"04"}}',
    );
  });

  it("keeps stored key order, and two permutations stay distinct", () => {
    const ba = doc(sub("v", int32("b", 1), int32("a", 2)));
    const ab = doc(sub("v", int32("a", 2), int32("b", 1)));
    const first = encodeValueFidelity(ba, only(ba)).ejson;
    expect(first).toBe('{"b":{"$numberInt":"1"},"a":{"$numberInt":"2"}}');
    expect(encodeValueFidelity(ba, only(ba)).ejson).toBe(first);
    expect(encodeValueFidelity(ab, only(ab)).ejson).toBe(
      '{"a":{"$numberInt":"2"},"b":{"$numberInt":"1"}}',
    );
    expectValueRoundTrip(ba);
    expectValueRoundTrip(ab);
  });

  it("reads an element at any offset of a larger document", () => {
    const outer = doc(int32("a", 1), sub("v", str("b", "x")), int32("c", 2));
    const el = walkDocument(outer)[1]!;
    const cell = encodeValueFidelity(outer, el);
    expect(cell.ejson).toBe('{"b":"x"}');
    expect(decodeValueFidelity(cell).value).toEqual(valueBytes(outer, el));
  });
});

describe("encodeElementsFidelity / decodeElementsFidelity", () => {
  it("keeps regular elements as one ejson object in stored order", () => {
    const bytes = doc(str("z", "x"), int32("a", 1), sub("m", double("d", 5)));
    const cell = encodeElementsFidelity(bytes, walkDocument(bytes));
    expect(cell).toEqual({
      ejson:
        '{"z":"x","a":{"$numberInt":"1"},"m":{"d":{"$numberDouble":"5.0"}}}',
      bson: null,
    });
    expect(decodeElementsFidelity(cell)).toEqual(elementSlices(bytes));
  });

  it("keeps duplicates, in stored order, as bson", () => {
    const bytes = doc(int32("a", 1), str("b", "x"), int32("a", 2));
    const cell = encodeElementsFidelity(bytes, walkDocument(bytes));
    expect(cell.ejson).toBeNull();
    expect(decodeElementsFidelity(cell)).toEqual(elementSlices(bytes));
  });

  it.each([
    ["integer-like", doc(int32("b", 1), int32("2", 2))],
    ["$-prefixed", doc(int32("$set", 1))],
    ["dotted", doc(int32("a.b", 1))],
    ["__proto__", doc(int32("__proto__", 1))],
    ["invalid UTF-8", doc(int32([0x80], 1))],
    ["undefined value", doc(int32("a", 1), undef("b"))],
  ])("routes a %s element list to bson, byte-exact", (_, bytes) => {
    const cell = encodeElementsFidelity(bytes, walkDocument(bytes));
    expect(cell.ejson).toBeNull();
    expect(decodeElementsFidelity(cell)).toEqual(elementSlices(bytes));
  });

  it("encodes a subset of a document's elements", () => {
    const bytes = doc(int32("kept", 1), str("extra", "x"), int32("also", 2));
    const all = walkDocument(bytes);
    const cell = encodeElementsFidelity(bytes, [all[1]!]);
    expect(cell.ejson).toBe('{"extra":"x"}');
    expect(decodeElementsFidelity(cell)).toEqual([elementSlices(bytes)[1]]);
  });

  it("writes no elements as an empty object", () => {
    const cell = encodeElementsFidelity(doc(), []);
    expect(cell).toEqual({ ejson: "{}", bson: null });
    expect(decodeElementsFidelity(cell)).toEqual([]);
  });
});

describe("derivedJsonb", () => {
  it("derives from the ejson text, and never from bson bytes", () => {
    const regular = doc(sub("v", int32("a", 1)));
    const cell = encodeValueFidelity(regular, only(regular));
    expect(cell.ejson).toBe('{"a":{"$numberInt":"1"}}');
    expect(derivedJsonb(cell)).toBe(cell.ejson);
    const irregular = doc(sub("v", int32("$a", 1)));
    expect(
      derivedJsonb(encodeValueFidelity(irregular, only(irregular))),
    ).toBeNull();
  });
});

describe("cell guards", () => {
  it.each([
    ["neither", { ejson: null, bson: null }],
    ["both", { ejson: "null", bson: doc(nul("v")) }],
  ])("refuses a cell with %s set", (_, cell) => {
    expect(() => decodeValueFidelity(cell)).toThrow(TransformFidelityError);
    expect(() => decodeElementsFidelity(cell)).toThrow(TransformFidelityError);
  });

  it("refuses unparsable text without echoing it", () => {
    const cell = { ejson: '{"canary-secret": tru', bson: null };
    for (const decode of [decodeValueFidelity, decodeElementsFidelity]) {
      let caught: unknown;
      try {
        decode(cell);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(TransformFidelityError);
      expect(String((caught as Error).message)).not.toMatch(/canary/);
      expect((caught as { cause?: unknown }).cause).toBeUndefined();
    }
  });

  // EJSON.parse accepts spellings this codec never writes, and some of them
  // change the value: an Int32 past 2^31 wraps, '0x10' reads as 0, a $date
  // past the JS range becomes epoch 0, a microsecond ISO date loses its
  // microseconds. A cell is decoded only when it is exactly the canonical text
  // of the bytes it decodes to, so equal text always means equal bytes.
  // A value the serializer could only alter (an invalid Date, a lone
  // surrogate) is unwritable; any other spelling that is not the canonical
  // text is non-canonical.
  const NON_CANONICAL = "non-canonical-ejson";
  const UNWRITABLE = "unwritable-value";

  it.each([
    ["an Int32 past 2^31", '{"$numberInt":"4294967301"}', NON_CANONICAL],
    ["a fractional Int32", '{"$numberInt":"5.7"}', NON_CANONICAL],
    [
      "a Long past 2^63",
      '{"$numberLong":"99999999999999999999"}',
      NON_CANONICAL,
    ],
    ["a hex Double", '{"$numberDouble":"0x10"}', NON_CANONICAL],
    ["a non-numeric Double", '{"$numberDouble":"abc"}', NON_CANONICAL],
    [
      "a $date past the JS range",
      '{"$date":{"$numberLong":"8640000000000001"}}',
      UNWRITABLE,
    ],
    [
      "a microsecond ISO $date",
      '{"$date":"2026-01-01T00:00:00.123456Z"}',
      NON_CANONICAL,
    ],
    [
      "a $timestamp past 2^32",
      '{"$timestamp":{"t":4294967296,"i":1}}',
      NON_CANONICAL,
    ],
    [
      "a binary subtype past one byte",
      '{"$binary":{"base64":"AA==","subType":"100"}}',
      NON_CANONICAL,
    ],
    ["an uppercase $oid", '{"$oid":"ABABABABABABABABABABABAB"}', NON_CANONICAL],
    ["a -0 Double without its .0", '{"$numberDouble":"-0"}', NON_CANONICAL],
    ["a bare JSON number", "5", NON_CANONICAL],
    ["insignificant whitespace", '{ "$numberInt" : "5" }', NON_CANONICAL],
    ["an escaped lone surrogate", '"\\ud800"', UNWRITABLE],
  ])("refuses %s as a value cell, without echoing it", (_, ejson, code) => {
    let caught: unknown;
    try {
      decodeValueFidelity({ ejson, bson: null });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(TransformFidelityError);
    expect((caught as TransformFidelityError).code).toBe(code);
    expect((caught as Error).message).toBe(code);
  });

  it.each([
    ["an Int32 past 2^31", '{"a":{"$numberInt":"4294967301"}}', NON_CANONICAL],
    ["a bare JSON number", '{"a":1}', NON_CANONICAL],
    [
      "a $date past the JS range",
      '{"d":{"$date":{"$numberLong":"-8640000000000001"}}}',
      UNWRITABLE,
    ],
    ["insignificant whitespace", '{"a": "x"}', NON_CANONICAL],
  ])("refuses %s as an element cell", (_, ejson, code) => {
    expect(() => decodeElementsFidelity({ ejson, bson: null })).toThrow(
      expect.objectContaining({ code }),
    );
  });

  it.each([
    ["a lone surrogate", '{"a\\ud800":"x"}'],
    ["a NUL", '{"a\\u0000":"x"}'],
  ])("refuses an element cell whose name holds %s", (_, ejson) => {
    expect(() => decodeElementsFidelity({ ejson, bson: null })).toThrow(
      TransformFidelityError,
    );
  });

  it("refuses an element cell whose text is not a document", () => {
    expect(() => decodeElementsFidelity({ ejson: "[]", bson: null })).toThrow(
      TransformFidelityError,
    );
    expect(() =>
      decodeElementsFidelity({ ejson: '{"$numberInt":"5"}', bson: null }),
    ).toThrow(TransformFidelityError);
  });

  it("refuses a value cell that is not one element named v", () => {
    expect(() =>
      decodeValueFidelity({ ejson: null, bson: doc(int32("w", 1)) }),
    ).toThrow(TransformFidelityError);
    expect(() =>
      decodeValueFidelity({
        ejson: null,
        bson: doc(int32("v", 1), int32("v", 2)),
      }),
    ).toThrow(TransformFidelityError);
  });
});

// A seeded, dependency-free generator (no fast-check): random documents of
// every common type, with names drawn from a pool that mixes regular and
// irregular spellings. Every document must round-trip byte-exact, as a value
// and as an element list, and the regular ones must stay ejson.

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const REGULAR_NAMES = [
  "a",
  "b",
  "amount",
  "created_at",
  "",
  "x y",
  "camelCase",
];
const IRREGULAR_NAMES: readonly (string | number[])[] = [
  "0",
  "12",
  "$x",
  "$numberInt",
  "a.b",
  "__proto__",
  [0xff],
];

interface Generated {
  readonly bytes: Uint8Array;
  /** False once an irregular name or a non-canonical NaN was drawn. */
  readonly regular: boolean;
}

interface DrawState {
  regular: boolean;
}

function generator(seed: number) {
  const next = mulberry32(seed);
  const nextDouble = createDoubleSampler(seed ^ 0x5eed);
  const pick = <T>(items: readonly T[]): T => items[next() % items.length]!;

  function value(
    name: string | number[],
    depth: number,
    state: DrawState,
  ): Uint8Array {
    const kind = next() % (depth < 3 ? 12 : 10);
    switch (kind) {
      case 0:
        return int32(name, next() | 0);
      case 1: {
        const v = nextDouble();
        // Only the canonical NaN survives a trip through a JS number.
        if (Number.isNaN(v)) state.regular = false;
        return double(name, v);
      }
      case 2:
        return int64(
          name,
          BigInt.asIntN(64, (BigInt(next()) << 32n) | BigInt(next())),
        );
      case 3:
        return str(name, ascii(String(next() % 1000)));
      case 4:
        return bool(name, next() & 1);
      case 5:
        return nul(name);
      case 6:
        return date(
          name,
          BigInt((next() % 2_000_000_000) - 1_000_000_000) * 1000n,
        );
      case 7:
        return objectId(
          name,
          Uint8Array.from({ length: 12 }, () => next() & 0xff),
        );
      case 8:
        return binary(
          name,
          pick([0, 4, 0x80]),
          Uint8Array.from({ length: 16 }, () => next() & 0xff),
        );
      case 9:
        return str(name, UTF8);
      case 10:
        return sub(name, ...elements(depth + 1, state));
      default: {
        const count = next() % 4;
        return element(
          0x04,
          name,
          doc(
            ...Array.from({ length: count }, (_, i) =>
              value(String(i), depth + 1, state),
            ),
          ),
        );
      }
    }
  }

  function elements(depth: number, state: DrawState): Uint8Array[] {
    const count = next() % 5;
    return Array.from({ length: count }, () => {
      let name: string | number[];
      if (next() % 10 === 0) {
        name = pick(IRREGULAR_NAMES);
        state.regular = false;
      } else {
        name = pick(REGULAR_NAMES);
      }
      return value(name, depth, state);
    });
  }

  return (): Generated => {
    const state = { regular: true };
    const parts = elements(0, state);
    return { bytes: doc(sub("v", ...parts)), regular: state.regular };
  };
}

function hasDuplicateNames(bytes: Uint8Array, start: number): boolean {
  const seen = new Set<string>();
  for (const el of walkDocument(bytes, start)) {
    const name = Array.from(bytes.subarray(el.nameStart, el.nameEnd)).join(",");
    if (seen.has(name)) return true;
    seen.add(name);
    if (el.type === 0x03 && hasDuplicateNames(bytes, el.valueStart))
      return true;
    if (el.type === 0x04 && hasDuplicateNames(bytes, el.valueStart))
      return true;
  }
  return false;
}

describe("seeded property run", () => {
  const SEED = 0x66696465; // "fide"
  const CASES = 3000;

  // Like the property specs: thousands of seeded cases outrun vitest's 5 s
  // default under machine load, so the run carries its own timeout.
  it(
    `round-trips ${CASES} generated documents byte-exact (seed ${SEED})`,
    () => {
      const generate = generator(SEED);
      let ejson = 0;
      let bson = 0;
      for (let i = 0; i < CASES; i += 1) {
        const { bytes, regular } = generate();
        const el = only(bytes);
        const cell = expectValueRoundTrip(bytes);
        if (cell.ejson !== null) ejson += 1;
        else bson += 1;
        if (regular && !hasDuplicateNames(bytes, el.valueStart)) {
          expect(cell.ejson, `case ${i} of seed ${SEED}`).not.toBeNull();
        }
        const inner = walkDocument(bytes, el.valueStart);
        const list = encodeElementsFidelity(bytes, inner);
        expect(
          concat(...decodeElementsFidelity(list)),
          `case ${i} of seed ${SEED}`,
        ).toEqual(
          concat(...inner.map((e) => bytes.slice(e.nameStart - 1, e.valueEnd))),
        );
      }
      // Not vacuous: both encodings were exercised.
      expect(ejson).toBeGreaterThan(CASES / 4);
      expect(bson).toBeGreaterThan(CASES / 20);
    },
    Math.max(60_000, CASES * 5),
  );
});
