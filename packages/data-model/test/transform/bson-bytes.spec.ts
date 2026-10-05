import {
  Binary,
  BSONRegExp,
  BSONSymbol,
  Code,
  DBRef,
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

import { BSON_TYPE } from "../../src/bson-walk.ts";
import {
  arrayBytes,
  documentBytes,
  elementBytes,
  hexAt,
  int64At,
  nameBytes,
  wrapperValue,
} from "../../src/transform/bson-bytes.ts";
import {
  arr,
  ascii,
  binary,
  bool,
  date,
  decimal128,
  doc,
  double,
  int32,
  int64,
  nul,
  objectId,
  regex,
  str,
  sub,
  timestamp,
} from "../fixtures/raw-bson-writer.ts";

/** The value bytes of the single element in a one-element fixture document. */
function valueOf(fixture: Uint8Array): Uint8Array {
  // int32 length, type byte, name 'v', NUL, value, terminator.
  return fixture.slice(7, fixture.length - 1);
}

const OID = Uint8Array.from({ length: 12 }, (_, i) => i + 1);

describe("elementBytes, documentBytes and arrayBytes", () => {
  it("build the same bytes as the raw fixture writer", () => {
    const expected = doc(
      int32("a", 5),
      str("b", "x"),
      sub("c", double("d", 5)),
    );
    const built = documentBytes([
      elementBytes(BSON_TYPE.int, nameBytes("a"), valueOf(doc(int32("v", 5)))),
      elementBytes(
        BSON_TYPE.string,
        nameBytes("b"),
        valueOf(doc(str("v", "x"))),
      ),
      elementBytes(
        BSON_TYPE.object,
        nameBytes("c"),
        documentBytes([
          elementBytes(
            BSON_TYPE.double,
            nameBytes("d"),
            valueOf(doc(double("v", 5))),
          ),
        ]),
      ),
    ]);
    expect(built).toEqual(expected);
  });

  it("writes the empty document as five bytes", () => {
    expect(documentBytes([])).toEqual(Uint8Array.from([5, 0, 0, 0, 0]));
  });

  it("names array items '0'..'n-1' in order", () => {
    const expected = doc(
      arr(
        "v",
        (i) => int32(i, 1),
        (i) => str(i, "y"),
        (i) => nul(i),
      ),
    );
    const items = arrayBytes([
      { type: BSON_TYPE.int, value: valueOf(doc(int32("v", 1))) },
      { type: BSON_TYPE.string, value: valueOf(doc(str("v", "y"))) },
      { type: BSON_TYPE.null, value: new Uint8Array(0) },
    ]);
    expect(
      documentBytes([elementBytes(BSON_TYPE.array, nameBytes("v"), items)]),
    ).toEqual(expected);
  });

  it("refuses a name holding a NUL byte", () => {
    expect(() =>
      elementBytes(
        BSON_TYPE.null,
        Uint8Array.from([0x61, 0x00]),
        new Uint8Array(),
      ),
    ).toThrow(TypeError);
  });
});

describe("wrapperValue", () => {
  const cases: readonly [string, unknown, Uint8Array][] = [
    ["Int32", new Int32(5), doc(int32("v", 5))],
    ["Double", new Double(5), doc(double("v", 5))],
    ["Double -0", new Double(-0), doc(double("v", -0))],
    [
      "Long",
      Long.fromString("9007199254740993"),
      doc(int64("v", 9007199254740993n)),
    ],
    ["ObjectId", new ObjectId(OID), doc(objectId("v", OID))],
    ["BSONRegExp", new BSONRegExp("a", "sx"), doc(regex("v", "a", "sx"))],
    [
      "Binary subtype 4",
      new Binary(new Uint8Array(16), 4),
      doc(binary("v", 4, new Uint8Array(16))),
    ],
    [
      "Timestamp",
      new Timestamp({ t: 7, i: 3 }),
      doc(timestamp("v", (7n << 32n) | 3n)),
    ],
    [
      "Decimal128",
      new Decimal128(
        Uint8Array.from({ length: 16 }, (_, i) => (i === 15 ? 0x30 : 0)),
      ),
      doc(
        decimal128(
          "v",
          Uint8Array.from({ length: 16 }, (_, i) => (i === 15 ? 0x30 : 0)),
        ),
      ),
    ],
    ["Date", new Date(1_700_000_000_123), doc(date("v", 1_700_000_000_123n))],
    ["string", "x", doc(str("v", "x"))],
    ["boolean", true, doc(bool("v", 1))],
    ["null", null, doc(nul("v"))],
  ];

  it.each(cases)(
    "writes %s with its own type byte and bytes",
    (_, value, fixture) => {
      const out = wrapperValue(value);
      expect(out.type).toBe(fixture[4]);
      expect(out.value).toEqual(valueOf(fixture));
    },
  );

  it("keeps Int32 5 and Double 5.0 apart", () => {
    expect(wrapperValue(new Int32(5))).not.toEqual(wrapperValue(new Double(5)));
  });

  it("writes undefined, minKey and maxKey raw, with an empty value", () => {
    expect(wrapperValue(undefined)).toEqual({
      type: BSON_TYPE.undefined,
      value: new Uint8Array(0),
    });
    expect(wrapperValue(new MinKey())).toEqual({
      type: BSON_TYPE.minKey,
      value: new Uint8Array(0),
    });
    expect(wrapperValue(new MaxKey())).toEqual({
      type: BSON_TYPE.maxKey,
      value: new Uint8Array(0),
    });
  });

  it("writes code, code with scope, symbols, documents and arrays", () => {
    expect(wrapperValue(new Code("x")).type).toBe(BSON_TYPE.javascript);
    expect(wrapperValue(new Code("x", { a: new Int32(1) })).type).toBe(
      BSON_TYPE.javascriptWithScope,
    );
    expect(wrapperValue(new BSONSymbol("s")).type).toBe(BSON_TYPE.symbol);
    const document = wrapperValue({ a: new Int32(1) });
    expect(document.type).toBe(BSON_TYPE.object);
    expect(document.value).toEqual(doc(int32("a", 1)));
    const list = wrapperValue([new Int32(1), "y"]);
    expect(list.type).toBe(BSON_TYPE.array);
    expect(list.value).toEqual(doc(int32("0", 1), str("1", "y")));
  });

  it.each([
    ["a bare integer", 5],
    ["a bare double", 5.5],
    ["a bigint", 5n],
    ["a bare number inside a document", { a: 5 }],
    ["a bare number inside an array", [5]],
    ["a bare number inside a code scope", new Code("x", { a: 5 })],
    ["undefined inside a document", { a: undefined }],
    ["a JS RegExp", /a/s],
    ["a DBRef", new DBRef("c", new ObjectId(OID))],
    ["a byte array", new Uint8Array(1)],
  ])("refuses %s with a TypeError", (_, value) => {
    expect(() => wrapperValue(value)).toThrow(TypeError);
  });

  // The serializer accepts each of these and writes different bytes: an
  // invalid Date as epoch 0, a lone surrogate as U+FFFD, an array hole as
  // null. Each is refused rather than altered.
  it.each([
    ["an invalid Date", new Date(Number.NaN)],
    ["an invalid Date inside a document", { a: new Date(Number.NaN) }],
    ["a lone surrogate in a string", "a\ud800"],
    ["a lone surrogate in a name", { "a\udc00": "x" }],
    ["a lone surrogate in a nested name", [{ "\ud800": "x" }]],
    ["a lone surrogate in code", new Code("\udc00")],
    ["a lone surrogate in a code scope name", new Code("x", { "\ud800": 1 })],
    ["a lone surrogate in a symbol", new BSONSymbol("\ud800")],
    ["a lone surrogate in a regex pattern", new BSONRegExp("\ud800", "")],
    ["a hole in an array", Object.assign(new Array<unknown>(2), { 1: "x" })],
  ])("refuses %s rather than writing other bytes", (_, value) => {
    expect(() => wrapperValue(value)).toThrow(TypeError);
  });

  it("still writes a valid astral character, a surrogate pair", () => {
    expect(wrapperValue("😀").value).toEqual(
      valueOf(doc(str("v", [0xf0, 0x9f, 0x98, 0x80]))),
    );
  });

  it("never echoes the value in its error", () => {
    expect(() => wrapperValue({ "canary-key": 12345 })).toThrow(
      expect.objectContaining({
        message: expect.not.stringMatching(/canary|12345/),
      }),
    );
  });
});

describe("nameBytes", () => {
  it("encodes UTF-8", () => {
    expect(nameBytes("a")).toEqual(Uint8Array.from(ascii("a")));
    expect(nameBytes("é")).toEqual(Uint8Array.from([0xc3, 0xa9]));
    expect(nameBytes("")).toEqual(new Uint8Array(0));
  });

  it("refuses a NUL and a lone surrogate", () => {
    expect(() => nameBytes("a\u0000b")).toThrow(TypeError);
    expect(() => nameBytes("a\ud800")).toThrow(TypeError);
  });
});

describe("byte readers", () => {
  it("reads a signed little-endian int64 and lowercase hex", () => {
    const bytes = doc(int64("v", -2n));
    expect(int64At(bytes, 7)).toBe(-2n);
    expect(hexAt(Uint8Array.from([0x0a, 0xbc, 0xff]), 0, 3)).toBe("0abcff");
    expect(hexAt(Uint8Array.from([0x0a, 0xbc, 0xff]), 1, 2)).toBe("bc");
  });
});
