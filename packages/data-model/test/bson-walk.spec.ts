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
} from "bson";
import { describe, expect, it } from "vitest";

import {
  BSON_TYPE,
  BsonWalkError,
  MAX_DEPTH,
  validateDocument,
  walkDocument,
  type BsonElement,
  type BsonWalkErrorCode,
} from "../src/bson-walk";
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
  element,
  int32,
  int64,
  maxKey,
  minKey,
  nul,
  objectId,
  patch,
  patchInt32,
  regex,
  str,
  sub,
  symbol,
  timestamp,
  undef,
} from "./fixtures/raw-bson-writer";

const OID = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const DEC_ONE = [10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x3e, 0x30];

/** Every BSON type once, plus nesting, a duplicate name and odd bytes. */
function everyType(): Uint8Array {
  return doc(
    double("d", 5),
    str("s", [0xff, 0x00, 0x41]),
    sub("o", int32("k", 1), sub("deep", nul("n"))),
    arr(
      "a",
      (i) => int32(i, 1),
      (i) => str(i, "x"),
    ),
    binary("b", 4, [1, 2, 3, 4]),
    undef("u"),
    objectId("id", OID),
    bool("t", 1),
    date("when", 8640000000000001n),
    nul("z"),
    regex("r", "a", "sx"),
    dbPointer("p", "db.c", OID),
    code("js", "f()"),
    symbol("sym", "y"),
    codeWithScope("cws", "g()", doc(int32("x", 1))),
    int32("i", -7),
    timestamp("ts", 42n),
    int64("l", 9007199254740993n),
    decimal128("dec", DEC_ONE),
    minKey("lo"),
    maxKey("hi"),
    int32("i", 8),
  );
}

function tuples(elements: readonly BsonElement[]) {
  return elements.map((el) => [
    el.type,
    el.nameStart,
    el.nameEnd - el.nameStart,
    el.valueStart,
    el.valueEnd - el.valueStart,
  ]);
}

function nameOf(bytes: Uint8Array, el: BsonElement): number[] {
  return Array.from(bytes.subarray(el.nameStart, el.nameEnd));
}

function walkError(run: () => unknown): BsonWalkError {
  try {
    run();
  } catch (error) {
    if (error instanceof BsonWalkError) return error;
    throw error;
  }
  throw new Error("expected a BsonWalkError");
}

describe("raw-bson-writer", () => {
  it("writes the same bytes as bson.serialize wherever bson can express the document", () => {
    expect(
      doc(
        int32("a", 5),
        str("s", "x"),
        double("d", 5.5),
        sub("o", int32("k", 1)),
        arr(
          "l",
          (i) => int32(i, 1),
          (i) => int32(i, 2),
        ),
        binary("b", 4, [1, 2, 3, 4]),
        regex("r", "a", "sx"),
        objectId("id", OID),
        int64("n", 9007199254740993n),
        decimal128("dec", DEC_ONE),
        timestamp("ts", 42n),
        symbol("sym", "y"),
        code("js", "f()"),
        codeWithScope("cws", "g()", doc(int32("x", 1))),
        nul("z"),
        minKey("lo"),
        maxKey("hi"),
        double("five", 5),
      ),
    ).toEqual(
      new Uint8Array(
        BSON.serialize({
          a: 5,
          s: "x",
          d: 5.5,
          o: { k: 1 },
          l: [1, 2],
          b: new Binary(Uint8Array.of(1, 2, 3, 4), 4),
          r: new BSONRegExp("a", "sx"),
          id: new ObjectId(Uint8Array.from(OID)),
          n: Long.fromBigInt(9007199254740993n),
          dec: new Decimal128(Uint8Array.from(DEC_ONE)),
          ts: new Timestamp(42n),
          sym: new BSONSymbol("y"),
          js: new Code("f()"),
          cws: new Code("g()", { x: new Int32(1) }),
          z: null,
          lo: new MinKey(),
          hi: new MaxKey(),
          five: new Double(5),
        }),
      ),
    );
  });
});

describe("walkDocument", () => {
  it("keeps duplicate names, in order, each with its own value range", () => {
    const bytes = doc(int32("a", 1), int32("b", 0), int32("a", 2));
    const elements = walkDocument(bytes);
    expect(elements.map((el) => nameOf(bytes, el))).toEqual([
      ascii("a"),
      ascii("b"),
      ascii("a"),
    ]);
    expect(elements.map((el) => el.type)).toEqual([
      BSON_TYPE.int,
      BSON_TYPE.int,
      BSON_TYPE.int,
    ]);
    const [first, , third] = elements;
    expect(first!.valueEnd - first!.valueStart).toBe(4);
    expect(third!.valueStart).toBeGreaterThan(first!.valueEnd);
    expect(
      Array.from(bytes.subarray(first!.valueStart, first!.valueEnd)),
    ).toEqual([1, 0, 0, 0]);
    expect(
      Array.from(bytes.subarray(third!.valueStart, third!.valueEnd)),
    ).toEqual([2, 0, 0, 0]);
  });

  it("walks invalid UTF-8 and interior NUL strings without decoding them", () => {
    const bytes = doc(
      str("s", [0xff]),
      str("t", [0x61, 0x00, 0x62]),
      str([0xc3, 0x28], "x"),
    );
    // The same bytes that bson refuses to deserialize by default.
    expect(() => BSON.deserialize(bytes)).toThrow();
    const [s, t, badName] = walkDocument(bytes);
    // int32 length, the bytes, the NUL terminator.
    expect(Array.from(bytes.subarray(s!.valueStart, s!.valueEnd))).toEqual([
      2, 0, 0, 0, 0xff, 0,
    ]);
    expect(Array.from(bytes.subarray(t!.valueStart, t!.valueEnd))).toEqual([
      4, 0, 0, 0, 0x61, 0x00, 0x62, 0,
    ]);
    expect(nameOf(bytes, badName!)).toEqual([0xc3, 0x28]);
  });

  it("matches bson onDemand.parseToElements on well-formed documents, top level and nested", () => {
    const bytes = everyType();
    const top = walkDocument(bytes);
    expect(tuples(top)).toEqual(
      Array.from(BSON.onDemand.parseToElements(bytes)),
    );
    expect(top).toHaveLength(22);
    for (const el of top) {
      if (el.type !== BSON_TYPE.object && el.type !== BSON_TYPE.array) continue;
      expect(tuples(walkDocument(bytes, el.valueStart, 1))).toEqual(
        Array.from(BSON.onDemand.parseToElements(bytes, el.valueStart)),
      );
    }
    expect(() => validateDocument(bytes)).not.toThrow();
  });

  it("walks an empty document to no elements", () => {
    expect(walkDocument(doc())).toEqual([]);
    expect(() => validateDocument(doc())).not.toThrow();
  });
});

function nested(levels: number): Uint8Array {
  let inner = doc();
  for (let i = 0; i < levels; i += 1)
    inner = doc(element(BSON_TYPE.object, "o", inner));
  return inner;
}

const one = doc(int32("a", 1));

const MALFORMED: readonly [string, Uint8Array, BsonWalkErrorCode][] = [
  ["fewer than 5 bytes", Uint8Array.of(5, 0, 0), "truncated"],
  ["declared length beyond the buffer", patchInt32(one, 0, 100), "truncated"],
  ["declared length below 5", Uint8Array.of(4, 0, 0, 0, 0), "bad-length"],
  ["no 0x00 terminator", patch(one, one.length - 1, [1]), "missing-terminator"],
  ["a 0x00 type byte before the end", patch(one, 4, [0]), "early-terminator"],
  ["unknown type 0x14", doc(element(0x14, "x")), "unknown-type"],
  [
    "a name that runs into the terminator",
    Uint8Array.of(8, 0, 0, 0, 0x10, 0x61, 0x62, 0),
    "name-not-terminated",
  ],
  [
    "a string with int32 length 0",
    doc(element(BSON_TYPE.string, "s", [0, 0, 0, 0])),
    "bad-string-length",
  ],
  [
    "a string with a negative length",
    doc(element(BSON_TYPE.string, "s", [0xff, 0xff, 0xff, 0xff])),
    "bad-string-length",
  ],
  [
    "a string not NUL-terminated",
    doc(element(BSON_TYPE.string, "s", [2, 0, 0, 0, 0x61, 0x62])),
    "string-not-terminated",
  ],
  [
    "a string longer than its document",
    patchInt32(doc(str("s", "x")), 7, 50),
    "value-overflow",
  ],
  [
    "an int32 cut short",
    doc(element(BSON_TYPE.int, "i", [1, 0])),
    "value-overflow",
  ],
  [
    "a nested length beyond its parent",
    patchInt32(doc(sub("o", int32("k", 1))), 7, 200),
    "value-overflow",
  ],
  [
    "a nested length below 5",
    patchInt32(doc(sub("o", int32("k", 1))), 7, 4),
    "bad-length",
  ],
  [
    "a nested document without its terminator",
    patch(doc(sub("o", int32("k", 1))), 18, [1]),
    "missing-terminator",
  ],
  [
    "a binary with a negative length",
    patchInt32(doc(binary("b", 0, [1, 2])), 7, -1),
    "bad-length",
  ],
  [
    "a regex whose flags run into the terminator",
    doc(element(BSON_TYPE.regex, "r", [0x61, 0, 0x69])),
    "string-not-terminated",
  ],
  ["a boolean byte other than 0 or 1", doc(bool("b", 2)), "bad-boolean"],
  [
    "a code-with-scope whose parts disagree with its total",
    patchInt32(doc(codeWithScope("c", "f", doc(int32("x", 1)))), 7, 20),
    "bad-length",
  ],
  [
    "a code-with-scope whose scope is malformed",
    patch(doc(codeWithScope("c", "f", doc(int32("x", 1)))), 28, [1]),
    "missing-terminator",
  ],
  ["bytes after the document", concat(one, [0]), "trailing-bytes"],
  [`nesting deeper than ${MAX_DEPTH}`, nested(MAX_DEPTH + 1), "depth-exceeded"],
];

describe("validateDocument", () => {
  it.each(MALFORMED)("rejects %s", (_label, bytes, codeExpected) => {
    const error = walkError(() => validateDocument(bytes));
    expect(error.code).toBe(codeExpected);
  });

  it("reports only the error code and a byte offset, never document bytes", () => {
    for (const [, bytes] of MALFORMED) {
      const error = walkError(() => validateDocument(bytes));
      expect(error.message).toMatch(/^[a-z-]+ at \d+$/);
      expect(error.message).toBe(`${error.code} at ${error.offset}`);
    }
  });

  it(`accepts nesting of exactly ${MAX_DEPTH}`, () => {
    expect(() => validateDocument(nested(MAX_DEPTH))).not.toThrow();
  });
});
