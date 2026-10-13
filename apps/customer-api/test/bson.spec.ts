import {
  BSON,
  BSONRegExp,
  BSONSymbol,
  Binary,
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
  UUID,
} from "mongodb";
import { describe, expect, it } from "vitest";

const { EJSON } = BSON;

// The bridge's own envelope writer (packages/data-model codec.ts).
import { envelopeBytes } from "../../../packages/data-model/src/transform/codec.ts";
import { BsonOpaque, DriverRefusal, decodeDocument, fromCanonicalEjson } from "../../../packages/workers-kernel/src/bson/decode.ts";
import {
  StoredValueError,
  bsonEqualsText,
  elementsNamed,
  envelopeExtras,
  isRootDbRef,
  leanExtras,
  readExtras,
} from "../../../packages/workers-kernel/src/bson/extras.ts";

/** A value as order-sensitive JSON: the driver's classes by kind and the String() they print. */
function shape(value: unknown, decimalText = false): unknown {
  if (value instanceof Date) return { date: Number.isNaN(value.getTime()) ? "invalid" : value.getTime() };
  if (value instanceof RegExp) return { regexp: `${value.source}/${value.flags}` };
  if (typeof value === "number") return Object.is(value, -0) ? "-0" : Number.isNaN(value) ? "NaN" : value;
  if (Array.isArray(value)) return value.map((item) => shape(item, decimalText));
  if (value instanceof BsonOpaque) {
    return { opaque: value.bsonType, text: value.bsonType === "Decimal128" && !decimalText ? null : String(value) };
  }
  if (value !== null && typeof value === "object") {
    if ("_bsontype" in value) {
      const kind = value instanceof DBRef ? "DBRef" : String(value._bsontype);
      return { opaque: kind, text: kind === "Decimal128" && !decimalText ? null : String(value) };
    }
    return Object.fromEntries(Object.keys(value).map((key) => [key, shape((value as Record<string, unknown>)[key], decimalText)]));
  }
  return value === undefined ? "undefined" : value;
}

const utf8 = (text: string) => new TextEncoder().encode(text);
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
function int32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, value, true);
  return out;
}
const element = (type: number, name: string | number[], value: Uint8Array) =>
  concat(Uint8Array.of(type), typeof name === "string" ? utf8(name) : Uint8Array.from(name), Uint8Array.of(0), value);
const bsonString = (bytes: Uint8Array) => concat(int32(bytes.length + 1), bytes, Uint8Array.of(0));
const documentOf = (...elements: Uint8Array[]) => {
  const body = concat(...elements);
  return concat(int32(body.length + 5), body, Uint8Array.of(0));
};
/** An element exactly as BSON.serialize writes `{ [name]: value }`. */
const serialized = (name: string, value: unknown) => {
  const bytes = BSON.serialize({ [name]: value });
  return bytes.subarray(4, bytes.length - 1);
};
const INVALID_UTF8 = Uint8Array.of(0x61, 0xc3, 0x28);

const proto = { size: 64 };
Object.defineProperty(proto, "__proto__", { value: { inner: 1 }, enumerable: true, writable: true, configurable: true });

/** Documents BSON.serialize can write: every type, nesting, DBRef shapes, a __proto__ key. */
const DOCUMENTS: Record<string, unknown>[] = [
  { i: new Int32(-7), d: new Double(-0), n: new Double(Number.NaN), inf: new Double(Number.POSITIVE_INFINITY), f: 1.5 },
  {
    max: Long.fromString("9007199254740992"),
    past: Long.fromString("9007199254740993"),
    min: Long.fromString("-9007199254740992"),
    below: Long.fromString("-9007199254740993"),
    ten: Long.fromNumber(10),
  },
  { date: new Date("2026-10-01T00:00:00.123Z"), old: new Date(-1), ok: true, no: false, nil: null },
  { oid: new ObjectId("66f0000000000000000000ab"), dec: new Decimal128("1.5E+3"), ts: new Timestamp({ t: 4_000_000_000, i: 7 }) },
  { re: /a+b/ims, dotAll: new BSONRegExp("a.b", "is"), all: new BSONRegExp("b", "ilmsux") },
  { nested: { b: 1, a: [1, { z: "z", y: [] }] }, "10": "int-like", "2": "two", bom: "\uFEFFtext", text: "a\u0000b" },
  { ref: { $ref: "c", $id: 1 }, withDb: { $ref: "c", $id: 1, $db: "d" }, notRef: { $ref: "c" }, other: { $id: 1, $other: 2, $ref: "c" } },
  { nullId: { $ref: "c", $id: null }, badDb: { $ref: "c", $id: 1, $db: 1 }, inArray: [{ $ref: "c", $id: 1 }] },
  { sym: new BSONSymbol("KH"), code: new Code("f()"), scoped: new Code("g()", { a: [1] }), min: new MinKey(), max: new MaxKey() },
  {
    bin: new Binary(Buffer.from("KH")),
    uuid: new UUID("31313131-3131-3131-3131-313131313131"),
    old: new Binary(Buffer.from("KH"), 2),
    user: new Binary(Uint8Array.of(0xff, 0x4b), 0x80),
  },
  { proto },
  // A subtype-4 Binary that is not 16 bytes stays a Binary.
  { notUuid: new Binary(Buffer.from("KH"), 4) },
  // A Binary's text keeps a leading BOM, as Buffer#toString does: a port must not strip it.
  { bomText: new Binary(Uint8Array.of(0xef, 0xbb, 0xbf, 0x56, 0x4e)) },
];

describe("decodeDocument: verbatim BSON bytes as the driver deserializes them", () => {
  it.each(DOCUMENTS.map((document, index) => [index, document] as const))("document %i", (_index, document) => {
    const bytes = BSON.serialize(document);
    expect(JSON.stringify(shape(decodeDocument(bytes)))).toBe(JSON.stringify(shape(BSON.deserialize(bytes))));
  });

  it("reads undefined, a DBPointer, a date outside the JS range and a repeated name (the last wins), which only raw BSON holds", () => {
    const bytes = documentOf(
      element(0x06, "u", new Uint8Array()),
      element(0x0c, "p", concat(bsonString(utf8("db.c")), new ObjectId("66f0000000000000000000cd").id)),
      element(0x09, "far", Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0x7f])),
      serialized("twice", 1),
      serialized("twice", "second"),
    );
    expect(JSON.stringify(shape(decodeDocument(bytes)))).toBe(JSON.stringify(shape(BSON.deserialize(bytes))));
  });

  it("decodes a root shaped like a DBRef to a DBRef, as the driver does", () => {
    const bytes = BSON.serialize({ $ref: "c", $id: 1, a: 1 });
    expect(BSON.deserialize(bytes)).toBeInstanceOf(DBRef);
    expect(decodeDocument(bytes)).toBeInstanceOf(BsonOpaque);
  });

  const refused: [string, Uint8Array][] = [
    ["invalid UTF-8 in a string", element(0x02, "s", bsonString(INVALID_UTF8))],
    ["invalid UTF-8 in a symbol", element(0x0e, "s", bsonString(INVALID_UTF8))],
    ["invalid UTF-8 in code", element(0x0d, "s", bsonString(INVALID_UTF8))],
    ["invalid UTF-8 in a DBPointer namespace", element(0x0c, "s", concat(bsonString(INVALID_UTF8), new Uint8Array(12)))],
    ["invalid UTF-8 in an array item", element(0x04, "s", documentOf(element(0x02, "0", bsonString(INVALID_UTF8))))],
    [
      "invalid UTF-8 in a code-with-scope's code",
      element(0x0f, "s", concat(int32(4 + 4 + INVALID_UTF8.length + 1 + 5), bsonString(INVALID_UTF8), documentOf())),
    ],
    [
      "invalid UTF-8 in a code-with-scope's scope",
      (() => {
        const scope = documentOf(element(0x02, "x", bsonString(INVALID_UTF8)));
        return element(0x0f, "s", concat(int32(4 + 6 + scope.length), bsonString(utf8("f")), scope));
      })(),
    ],
    ["a regex JS cannot compile", serialized("r", new BSONRegExp("(", ""))],
    ["regex options that map to a repeated flag", serialized("r", new BSONRegExp("a", "ss"))],
    ["a subtype-2 binary whose inner length is too long", element(0x05, "b", concat(int32(6), Uint8Array.of(2), int32(3), utf8("ab")))],
    ["a subtype-2 binary whose inner length is too short", element(0x05, "b", concat(int32(6), Uint8Array.of(2), int32(1), utf8("ab")))],
    ["a subtype-2 binary shorter than its inner length", element(0x05, "b", concat(int32(3), Uint8Array.of(2), Uint8Array.of(1, 2, 3)))],
    [
      "a subtype-2 binary shorter than 4 bytes, whose next 4 bytes read as its size less 4",
      concat(element(0x05, "b", concat(int32(3), Uint8Array.of(2), Uint8Array.of(0xff, 0xff, 0xff))), element(0xff, "z", new Uint8Array())),
    ],
  ];

  it.each(refused)("throws where the driver throws: %s", (_name, bad) => {
    const bytes = documentOf(serialized("ok", 1), bad);
    expect(() => BSON.deserialize(bytes)).toThrow();
    expect(() => decodeDocument(bytes)).toThrow(DriverRefusal);
  });

  it("never refuses a name or a regex pattern for its UTF-8, as bson decodes them leniently", () => {
    const bytes = documentOf(element(0x10, [0x41, 0xff], int32(1)), element(0x0b, "r", Uint8Array.of(0xff, 0, 0)));
    expect(JSON.stringify(shape(decodeDocument(bytes)))).toBe(JSON.stringify(shape(BSON.deserialize(bytes))));
  });
});

describe("fromCanonicalEjson: the bridge's canonical EJSON text as the driver deserializes the same BSON", () => {
  // Text carries no NUL, $-name, integer-like or __proto__ name, and no
  // malformed UUID: the bridge keeps those as bytes.
  const TEXT_DOCUMENTS = DOCUMENTS.filter((_document, index) => ![5, 6, 7, 10, 11].includes(index));

  it.each(TEXT_DOCUMENTS.map((document, index) => [index, document] as const))("document %i", (_index, document) => {
    const text = EJSON.stringify(document, { relaxed: false });
    const driver = BSON.deserialize(BSON.serialize(EJSON.parse(text, { relaxed: false })));
    expect(JSON.stringify(shape(fromCanonicalEjson(JSON.parse(text)), true))).toBe(JSON.stringify(shape(driver, true)));
  });

  it("throws where the driver throws: a regex JS cannot compile, also inside a code-with-scope's scope", () => {
    for (const value of [new BSONRegExp("(", ""), [new BSONRegExp("a", "ss")], new Code("f()", { r: new BSONRegExp("(", "") })]) {
      const text = EJSON.stringify({ value }, { relaxed: false });
      expect(() => BSON.deserialize(BSON.serialize(EJSON.parse(text, { relaxed: false })))).toThrow();
      expect(() => fromCanonicalEjson(JSON.parse(text))).toThrow(DriverRefusal);
    }
  });
});

describe("the _extra_bson envelope", () => {
  const extras = BSON.serialize({ a: 1, b: "two" });

  it("hands back the extras the bridge wrote, or null without them", () => {
    expect([...(envelopeExtras(envelopeBytes({ order: [0, 1], extras })) ?? [])]).toEqual([...extras]);
    expect(envelopeExtras(envelopeBytes({ order: [1] }))).toBeNull();
    expect(envelopeExtras(null)).toBeNull();
    expect(envelopeExtras(undefined)).toBeNull();
  });

  const binary = (name: string, payload: Uint8Array, subtype = 0) =>
    element(0x05, name, concat(int32(payload.length), Uint8Array.of(subtype), payload));
  const corrupt: [string, unknown][] = [
    ["a text cell", "x"],
    ["bytes that are not a document", Uint8Array.of(1, 2, 3, 4)],
    ["a field that is not binary", documentOf(serialized("x", 1))],
    ["a binary of another subtype", documentOf(binary("x", extras, 4))],
    ["an unknown field", documentOf(binary("z", extras))],
    ["a repeated field", documentOf(binary("x", extras), binary("x", extras))],
    ["extras that are not a document", documentOf(binary("x", Uint8Array.of(9, 0, 0, 0, 0)))],
  ];

  it.each(corrupt)("refuses %s: a cell the bridge could not have written", (_name, cell) => {
    expect(() => envelopeExtras(cell)).toThrow(StoredValueError);
  });
});

describe("a row's extras as lean() reads them", () => {
  it("decodes the text or the bytes in stored order, the last of a repeated name winning", () => {
    const text = EJSON.stringify({ market: new BSONSymbol("TH"), n: new Int32(3) }, { relaxed: false });
    expect(readExtras(text, null)).toEqual([
      { name: "market", value: "TH" },
      { name: "n", value: 3 },
    ]);
    const bytes = documentOf(serialized("a", 1), serialized("b", "x"), serialized("a", new BSONSymbol("last")));
    const fields = readExtras(null, envelopeBytes({ extras: bytes }));
    expect(fields.map((field) => field.name)).toEqual(["a", "b", "a"]);
    expect([...leanExtras(fields)]).toEqual([
      ["a", "last"],
      ["b", "x"],
    ]);
    expect(readExtras(null, null)).toEqual([]);
  });

  it("throws where the driver would deserialize the whole document and refuse it", () => {
    expect(() => readExtras(null, envelopeBytes({ extras: documentOf(element(0x02, "s", bsonString(INVALID_UTF8))) }))).toThrow(DriverRefusal);
    expect(() => readExtras(EJSON.stringify({ r: new BSONRegExp("(", "") }, { relaxed: false }), null)).toThrow(DriverRefusal);
  });

  const roots: [string, Uint8Array][] = [
    ["$ref and $id", documentOf(serialized("$ref", "x"), serialized("$id", 1))],
    ["$ref, $id and a string $db", documentOf(serialized("$ref", "x"), serialized("$id", 1), serialized("$db", "d"))],
    ["a symbol $ref", documentOf(serialized("$ref", new BSONSymbol("x")), serialized("$id", "a"))],
    ["a repeated $ref whose last is a string", documentOf(serialized("$ref", 1), serialized("$id", 1), serialized("$ref", "x"))],
    ["a $ref that is not a string", documentOf(serialized("$ref", 1), serialized("$id", 1))],
    ["a null $id", documentOf(serialized("$ref", "x"), serialized("$id", null))],
    ["no $id", documentOf(serialized("$ref", "x"))],
    ["a $db that is not a string", documentOf(serialized("$ref", "x"), serialized("$id", 1), serialized("$db", 1))],
    ["another $-name beside them", documentOf(serialized("$ref", "x"), serialized("$id", 1), serialized("$x", 1))],
    ["no $-name at all", documentOf(serialized("a", 1))],
  ];

  it.each(roots)("reads a root with %s as the driver does (a DBRef or not)", (_name, extrasBytes) => {
    // Every root $-name is an extra; the typed columns hold the rest.
    const document = documentOf(serialized("market", "TH"), extrasBytes.subarray(4, extrasBytes.length - 1));
    const fields = readExtras(null, envelopeBytes({ extras: extrasBytes }));
    expect(isRootDbRef(fields)).toBe(BSON.deserialize(document) instanceof DBRef);
  });
});

describe("Mongo's equality on bytes the bridge kept (the server never validates UTF-8)", () => {
  const extras = documentOf(
    serialized("market", "TH"),
    serialized("market", "VN"),
    serialized("list", ["x", new BSONSymbol("LA"), ["AU"]]),
    serialized("sym", new BSONSymbol("MY")),
    element(0x02, "bad", bsonString(INVALID_UTF8)),
  );

  it("finds every occurrence of a name in stored order", () => {
    expect(elementsNamed(extras, "market")).toHaveLength(2);
    expect(elementsNamed(extras, "none")).toEqual([]);
  });

  it("matches the same string, a symbol of it, or an array holding either at top level", () => {
    const [first, second] = elementsNamed(extras, "market");
    expect(bsonEqualsText(extras, first!, "TH")).toBe(true);
    expect(bsonEqualsText(extras, second!, "TH")).toBe(false);
    const [list] = elementsNamed(extras, "list");
    expect(["x", "LA", "AU"].map((text) => bsonEqualsText(extras, list!, text))).toEqual([true, true, false]);
    expect(bsonEqualsText(extras, elementsNamed(extras, "sym")[0]!, "MY")).toBe(true);
    expect(bsonEqualsText(extras, elementsNamed(extras, "bad")[0]!, "a")).toBe(false);
  });
});
