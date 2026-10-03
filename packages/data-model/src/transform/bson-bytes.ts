// Raw BSON byte builders for the transforms (#3025, plan section 5).
//
// toMongo assembles documents element by element from these, so stored name
// order, duplicate names and the exact type byte of every value survive. A
// value is written through the bson serializer only when it is a BSON wrapper
// (Int32, Double, Long, ...), never a bare JS number: the serializer would
// pick Int32 or Double for a number on its own, and that choice is what the
// migration must not make. undefined, minKey and maxKey have no value bytes
// and are written here directly; the serializer drops an undefined member.
//
// Every error names the rule that failed, never the value or the name.

import { BSON } from "bson";

import { BSON_TYPE } from "../bson-walk.ts";

/** A value without its name: the type byte and the value bytes. */
export interface BsonValueBytes {
  readonly type: number;
  readonly value: Uint8Array;
}

const INT32_MAX = 0x7fffffff;
const EMPTY = new Uint8Array(0);
const ENCODER = new TextEncoder();

/** One element: the type byte, the name, a NUL, then the value bytes. */
export function elementBytes(
  type: number,
  name: Uint8Array,
  value: Uint8Array,
): Uint8Array {
  if (!Number.isInteger(type) || type < 1 || type > 0xff) {
    throw new TypeError("elementBytes: the type must be a byte from 1 to 255");
  }
  if (name.includes(0x00)) {
    throw new TypeError("elementBytes: a name cannot hold a NUL byte");
  }
  const out = new Uint8Array(2 + name.length + value.length);
  out[0] = type;
  out.set(name, 1);
  out.set(value, 2 + name.length);
  return out;
}

/** A document: the int32 total length, the elements in order, then 0x00. */
export function documentBytes(elements: readonly Uint8Array[]): Uint8Array {
  let length = 5;
  for (const element of elements) length += element.length;
  if (length > INT32_MAX) {
    throw new RangeError(
      "documentBytes: the document exceeds the int32 length",
    );
  }
  const out = new Uint8Array(length);
  new DataView(out.buffer).setInt32(0, length, true);
  let offset = 4;
  for (const element of elements) {
    out.set(element, offset);
    offset += element.length;
  }
  out[offset] = 0x00;
  return out;
}

/** An array document: items named '0'..'n-1', in order. */
export function arrayBytes(values: readonly BsonValueBytes[]): Uint8Array {
  return documentBytes(
    values.map((item, index) =>
      elementBytes(item.type, nameBytes(String(index)), item.value),
    ),
  );
}

/** A name as UTF-8. A NUL or a lone surrogate has no faithful encoding. */
export function nameBytes(name: string): Uint8Array {
  if (name.includes("\u0000")) {
    throw new TypeError("nameBytes: a name cannot hold a NUL character");
  }
  if (/\p{Cs}/u.test(name)) {
    throw new TypeError("nameBytes: a name cannot hold a lone surrogate");
  }
  return ENCODER.encode(name);
}

// The wrappers the serializer writes with their own BSON type. Tags, not
// instanceof: the drivers load bson's CommonJS build and this module may load
// its ESM build, and instanceof does not cross the two.
const WRAPPER_TAGS = new Set([
  "Int32",
  "Double",
  "Long",
  "ObjectId",
  "BSONRegExp",
  "Binary",
  "Timestamp",
  "Decimal128",
  "Code",
  "BSONSymbol",
]);

function tagOf(value: object): unknown {
  return (value as { _bsontype?: unknown })._bsontype;
}

function isDate(value: object): boolean {
  return Object.prototype.toString.call(value) === "[object Date]";
}

function isPlainDocument(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// The serializer writes a lone surrogate as U+FFFD, so text holding one has
// no faithful UTF-8 form.
const LONE_SURROGATE = /\p{Cs}/u;

function assertText(text: unknown): void {
  if (typeof text !== "string") {
    throw new TypeError("wrapperValue: this wrapper holds no text");
  }
  if (LONE_SURROGATE.test(text)) {
    throw new TypeError("wrapperValue: text cannot hold a lone surrogate");
  }
}

/**
 * Throws unless `value` is something the serializer writes without choosing a
 * type or altering it: a wrapper, a valid Date, well-formed text, a boolean,
 * null, or a document or array whose names and members all pass the same
 * check.
 */
function assertTyped(value: unknown, depth: number): void {
  if (depth > 256) throw new TypeError("wrapperValue: nesting is too deep");
  if (value === null) return;
  switch (typeof value) {
    case "string":
      assertText(value);
      return;
    case "boolean":
      return;
    case "number":
    case "bigint":
      throw new TypeError(
        "wrapperValue: a bare number has no BSON type; wrap it (Int32, Double, Long)",
      );
    case "object":
      break;
    default:
      throw new TypeError("wrapperValue: this value has no BSON form");
  }
  const tag = tagOf(value);
  if (typeof tag === "string") {
    if (!WRAPPER_TAGS.has(tag) && tag !== "MinKey" && tag !== "MaxKey") {
      throw new TypeError("wrapperValue: this wrapper is not written here");
    }
    if (tag === "Code") {
      const { code, scope } = value as { code?: unknown; scope?: unknown };
      assertText(code);
      if (scope !== null && scope !== undefined)
        assertMembers(scope, depth + 1);
    } else if (tag === "BSONSymbol") {
      assertText((value as { value?: unknown }).value);
    } else if (tag === "BSONRegExp") {
      const { pattern, options } = value as {
        pattern?: unknown;
        options?: unknown;
      };
      assertText(pattern);
      assertText(options);
    }
    return;
  }
  if (isDate(value)) {
    // The serializer writes an invalid Date as epoch 0.
    if (Number.isNaN((value as Date).getTime())) {
      throw new TypeError("wrapperValue: an invalid Date has no BSON form");
    }
    return;
  }
  if (Array.isArray(value) || isPlainDocument(value)) {
    assertMembers(value, depth + 1);
    return;
  }
  throw new TypeError("wrapperValue: this object has no faithful BSON form");
}

function assertMembers(container: object, depth: number): void {
  // An array is read by index, so a hole is seen (the serializer writes it as
  // null); a document's names must be well-formed text.
  const members = Array.isArray(container)
    ? Array.from(container as unknown[])
    : Object.keys(container).map((name) => {
        assertText(name);
        return (container as Record<string, unknown>)[name];
      });
  for (const member of members) {
    if (member === undefined) {
      throw new TypeError(
        "wrapperValue: an undefined member would be dropped or nulled",
      );
    }
    assertTyped(member, depth);
  }
}

/**
 * The type byte and value bytes of one value, sliced out of
 * BSON.serialize({ v }). Accepts the BSON wrappers (Int32, Double, Long,
 * ObjectId, BSONRegExp, Binary, Timestamp, Decimal128, Code, BSONSymbol,
 * MinKey, MaxKey), Date, string, boolean, null, and documents and arrays of
 * those. undefined, MinKey and MaxKey are written raw. A bare JS number or
 * bigint is a TypeError, and so is anything the serializer would alter: an
 * invalid Date, a lone surrogate in text or a name, or an array hole.
 */
export function wrapperValue(v: unknown): BsonValueBytes {
  if (v === undefined) return { type: BSON_TYPE.undefined, value: EMPTY };
  assertTyped(v, 0);
  if (typeof v === "object" && v !== null) {
    const tag = tagOf(v);
    if (tag === "MinKey") return { type: BSON_TYPE.minKey, value: EMPTY };
    if (tag === "MaxKey") return { type: BSON_TYPE.maxKey, value: EMPTY };
  }
  let out: Uint8Array;
  try {
    out = BSON.serialize({ v });
  } catch {
    // The serializer's own messages can quote a name; this one cannot.
    throw new TypeError("wrapperValue: the value cannot be serialized");
  }
  // int32 length, type byte, 'v', NUL, value bytes, document terminator.
  if (out.length < 8 || out[5] !== 0x76 || out[6] !== 0x00) {
    throw new TypeError("wrapperValue: the value cannot be serialized");
  }
  // A copy into a plain Uint8Array: in Node the serializer returns a Buffer.
  return {
    type: out[4]!,
    value: new Uint8Array(out.subarray(7, out.length - 1)),
  };
}

/** A signed little-endian int64 at `offset`. */
export function int64At(bytes: Uint8Array, offset: number): bigint {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getBigInt64(
    offset,
    true,
  );
}

const HEX = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, "0"),
);

/** Lowercase hex of `[start, end)`. */
export function hexAt(bytes: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i < end; i += 1) out += HEX[bytes[i]!];
  return out;
}
