// What the Node driver hands Mongoose's lean() for a stored value: bson 7.3.1
// deserialize with the driver's defaults (promoteValues, promoteLongs, UTF-8
// validation on, bsonRegExp off), for both forms the sync bridge keeps a
// value in. Canonical EJSON v2 text (<field>_ejson, _extra_ejson and their
// jsonb copies) goes through fromCanonicalEjson; the verbatim BSON bytes of
// the _extra_bson envelope go through decodeValue. Each throws where the
// driver's deserialize throws, so a port answers Nest's 500 there.
//
// bson-walk.ts is the bridge's own dependency-free walker, imported by path
// because the kernel takes no package dependency on @gogocash/data-model.
import { BSON_TYPE, walkDocument, type BsonElement } from "../../../data-model/src/bson-walk.ts";

/** A value the driver refuses (Nest's read then fails); the message is a code, never a value or a name. */
export class DriverRefusal extends Error {
  /** Value-free by construction (field names and codes), so the 500 log line may carry it. */
  readonly logDetail: string;
  constructor(code: "invalid-utf8" | "invalid-regexp" | "bad-subtype-2-binary") {
    super(`the Mongo driver refuses to deserialize this document: ${code}`);
    this.name = "DriverRefusal";
    this.logDetail = this.message;
  }
}

/** bson decodes a string value strictly and keeps a BOM, as Buffer#toString does. */
const UTF8_STRICT = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** Names, regex patterns and options, and a Binary's text decode leniently. */
const UTF8_LOSSY = new TextDecoder("utf-8", { ignoreBOM: true });

/** A string, code or symbol value's text; invalid UTF-8 is the driver's refusal. */
export function strictUtf8(bytes: Uint8Array): string {
  try {
    return UTF8_STRICT.decode(bytes);
  } catch {
    throw new DriverRefusal("invalid-utf8");
  }
}

/** An element name's text, decoded as bson decodes names: never refused. */
export function elementName(bytes: Uint8Array, el: BsonElement): string {
  return UTF8_LOSSY.decode(bytes.subarray(el.nameStart, el.nameEnd));
}

/** The content bytes of a string, code or symbol value (no length prefix, no NUL). */
export function stringContent(bytes: Uint8Array, el: BsonElement): Uint8Array {
  return bytes.subarray(el.valueStart + 4, el.valueEnd - 1);
}

/**
 * A BSON value lean() hands over as a driver class instance (ObjectId,
 * Decimal128, Binary, Timestamp, a Long past ±2^53, Code, DBRef, MinKey,
 * MaxKey). Nothing the ports check accepts one, so only its kind is kept,
 * plus the String() the driver's instance prints, which Number() and String()
 * read: an ObjectId's hex, a Long's or Timestamp's digits, a Binary's bytes as
 * UTF-8 (a 16-byte subtype-4 Binary is a UUID, printed with dashes), a
 * Decimal128's canonical text. Code, DBRef, MinKey and MaxKey print
 * "[object Object]", as the driver's do. A Decimal128 read from bytes has no
 * text here (README.md, "Remaining gaps").
 */
export class BsonOpaque {
  declare readonly bsonType: string;
  declare readonly text: string | undefined;

  constructor(bsonType: string, text?: string) {
    Object.defineProperty(this, "bsonType", { value: bsonType, enumerable: false });
    Object.defineProperty(this, "text", { value: text, enumerable: false });
  }

  toString(): string {
    return this.text ?? "[object Object]";
  }
}

/** JS_INT_MAX in bson's constants: a Long within ±2^53 is promoted to a number. */
const JS_INT_MAX = 2n ** 53n;

/** The driver's promoteLongs. */
function promoteLong(value: bigint): number | BsonOpaque {
  return value <= JS_INT_MAX && value >= -JS_INT_MAX ? Number(value) : new BsonOpaque("Long", value.toString());
}

/** bson's RegExp with bsonRegExp off: options m, s and i become m, g and i, any other is dropped. */
function driverRegExp(source: string, options: string): RegExp {
  let flags = "";
  for (const option of options) {
    if (option === "m") flags += "m";
    else if (option === "s") flags += "g";
    else if (option === "i") flags += "i";
  }
  try {
    return new RegExp(source, flags);
  } catch {
    throw new DriverRefusal("invalid-regexp");
  }
}

/** bson's assignValue: "__proto__" becomes an own key, never the prototype. */
function assign(target: Record<string, unknown>, name: string, value: unknown): void {
  if (name === "__proto__") {
    Object.defineProperty(target, name, { value, writable: true, enumerable: true, configurable: true });
  } else {
    target[name] = value;
  }
}

/** bson's allowedDBRefKeys. */
const DBREF_NAMES: ReadonlySet<string> = new Set(["$ref", "$id", "$db"]);

/** bson's isDBRefLike (db_ref.ts), on a document's own fields. */
function isDbRefLike(doc: Record<string, unknown>): boolean {
  return (
    Object.hasOwn(doc, "$id") &&
    doc.$id != null &&
    Object.hasOwn(doc, "$ref") &&
    typeof doc.$ref === "string" &&
    (!Object.hasOwn(doc, "$db") || typeof doc.$db === "string")
  );
}

/**
 * Whether bson promotes a document with these names and fields to a DBRef:
 * every $-prefixed name, in stored order, is $ref, $id or $db (at least
 * one), and the fields are DBRef-like. A DBRef has none of the stored fields.
 */
export function isDbRefShaped(names: readonly string[], fields: Record<string, unknown>): boolean {
  let possible: boolean | null = null;
  for (const name of names) {
    if (possible !== false && name.startsWith("$")) possible = DBREF_NAMES.has(name);
  }
  return possible === true && isDbRefLike(fields);
}

const HEX = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"));

function hexOf(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += HEX[byte];
  return out;
}

/** The driver's Binary (or UUID, for 16 bytes of subtype 4), with its String(). */
function binaryValue(payload: Uint8Array, subtype: number): BsonOpaque {
  if (subtype === 4 && payload.length === 16) {
    const hex = hexOf(payload);
    return new BsonOpaque("Binary", `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`);
  }
  return new BsonOpaque("Binary", UTF8_LOSSY.decode(payload));
}

/** Timestamp prints as the unsigned 64-bit value t·2^32 + i. */
function timestampValue(t: bigint, i: bigint): BsonOpaque {
  return new BsonOpaque("Timestamp", ((t << 32n) + i).toString());
}

/**
 * Canonical EJSON v2 (as the bridge writes it, or the jsonb copy of it) →
 * the value the driver deserializes from the same BSON. Every $-prefixed
 * first name is a type wrapper: the bridge moves a document with a real
 * $-name to bytes. A regex JS cannot compile throws, at any depth, a code
 * with scope's scope included.
 */
export function fromCanonicalEjson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(fromCanonicalEjson);
  if (value === null || typeof value !== "object") return value;
  const doc = value as Record<string, unknown>;
  const names = Object.keys(doc);
  if (names.length > 0 && names[0]!.startsWith("$")) return fromWrapper(doc, names[0]!);
  const out: Record<string, unknown> = {};
  for (const name of names) assign(out, name, fromCanonicalEjson(doc[name]));
  return out;
}

function fromWrapper(doc: Record<string, unknown>, name: string): unknown {
  switch (name) {
    case "$numberInt":
    case "$numberDouble":
      // "Infinity", "-Infinity", "NaN" and "-0.0" all parse as the driver reads them.
      return Number(doc[name]);
    case "$numberLong":
      return promoteLong(BigInt(String(doc[name])));
    case "$date": {
      const date = doc.$date as { $numberLong?: unknown } | string;
      const ms = typeof date === "object" && date !== null ? Number(BigInt(String(date.$numberLong))) : Date.parse(String(date));
      return new Date(ms);
    }
    case "$symbol":
      return String(doc.$symbol);
    case "$oid":
      return new BsonOpaque("ObjectId", String(doc.$oid).toLowerCase());
    case "$numberDecimal":
      return new BsonOpaque("Decimal128", String(doc.$numberDecimal));
    case "$binary": {
      const binary = doc.$binary as { base64: string; subType: string };
      const payload = Uint8Array.from(atob(String(binary.base64)), (ch) => ch.charCodeAt(0));
      return binaryValue(payload, Number.parseInt(String(binary.subType), 16));
    }
    case "$timestamp": {
      const timestamp = doc.$timestamp as { t: number; i: number };
      return timestampValue(BigInt(timestamp.t), BigInt(timestamp.i));
    }
    case "$regularExpression": {
      const regex = doc.$regularExpression as { pattern: string; options: string };
      return driverRegExp(String(regex.pattern), String(regex.options));
    }
    case "$code":
      // The driver deserializes a scope like any document, so its refusals count.
      if (Object.hasOwn(doc, "$scope")) fromCanonicalEjson(doc.$scope);
      return new BsonOpaque("Code");
    case "$minKey":
      return new BsonOpaque("MinKey");
    case "$maxKey":
      return new BsonOpaque("MaxKey");
    case "$dbPointer":
      // The driver reads a DBPointer as a DBRef.
      return new BsonOpaque("DBRef");
    case "$undefined":
      return undefined;
    default:
      throw new Error(`unknown EJSON wrapper ${name}`);
  }
}

function int32At(bytes: Uint8Array, at: number): number {
  return bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24);
}

function viewAt(bytes: Uint8Array, at: number, length: number): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset + at, length);
}

/**
 * One element's value, decoded as the driver decodes it, at nesting `depth`
 * (walkDocument's depth of the document holding it). Throws where the driver
 * throws: invalid UTF-8 in a string, code, symbol or DBPointer namespace at
 * any depth, a regex JS cannot compile, a subtype-2 binary whose inner length
 * is not its size less 4. The walker has already checked the structure.
 */
export function decodeValue(bytes: Uint8Array, el: BsonElement, depth = 0): unknown {
  const at = el.valueStart;
  switch (el.type) {
    case BSON_TYPE.double:
      return viewAt(bytes, at, 8).getFloat64(0, true);
    case BSON_TYPE.string:
    case BSON_TYPE.symbol:
      return strictUtf8(stringContent(bytes, el));
    case BSON_TYPE.object:
      return decodeDocument(bytes, at, depth + 1);
    case BSON_TYPE.array:
      // The driver ignores array element names and numbers the items in order.
      return walkDocument(bytes, at, depth + 1).map((item) => decodeValue(bytes, item, depth + 1));
    case BSON_TYPE.binData: {
      const size = int32At(bytes, at);
      const subtype = bytes[at + 4]!;
      if (subtype === 0x02) {
        if (size < 4 || int32At(bytes, at + 5) !== size - 4) throw new DriverRefusal("bad-subtype-2-binary");
        return binaryValue(bytes.subarray(at + 9, el.valueEnd), subtype);
      }
      return binaryValue(bytes.subarray(at + 5, el.valueEnd), subtype);
    }
    case BSON_TYPE.undefined:
      return undefined;
    case BSON_TYPE.objectId:
      return new BsonOpaque("ObjectId", hexOf(bytes.subarray(at, at + 12)));
    case BSON_TYPE.bool:
      return bytes[at] === 1;
    case BSON_TYPE.date:
      // Outside the JS range this is an Invalid Date, as bson's is.
      return new Date(Number(viewAt(bytes, at, 8).getBigInt64(0, true)));
    case BSON_TYPE.null:
      return null;
    case BSON_TYPE.regex: {
      const patternEnd = bytes.indexOf(0, at);
      return driverRegExp(
        UTF8_LOSSY.decode(bytes.subarray(at, patternEnd)),
        UTF8_LOSSY.decode(bytes.subarray(patternEnd + 1, el.valueEnd - 1)),
      );
    }
    case BSON_TYPE.dbPointer:
      // A namespace string, then an ObjectId; the driver reads it as a DBRef.
      strictUtf8(bytes.subarray(at + 4, el.valueEnd - 13));
      return new BsonOpaque("DBRef");
    case BSON_TYPE.javascript:
      strictUtf8(stringContent(bytes, el));
      return new BsonOpaque("Code");
    case BSON_TYPE.javascriptWithScope: {
      // int32 total, the code string, then the scope document.
      const scope = at + 8 + int32At(bytes, at + 4);
      strictUtf8(bytes.subarray(at + 8, scope - 1));
      decodeDocument(bytes, scope, depth + 1);
      return new BsonOpaque("Code");
    }
    case BSON_TYPE.int:
      return int32At(bytes, at);
    case BSON_TYPE.timestamp:
      return timestampValue(BigInt(viewAt(bytes, at + 4, 4).getUint32(0, true)), BigInt(viewAt(bytes, at, 4).getUint32(0, true)));
    case BSON_TYPE.long:
      return promoteLong(viewAt(bytes, at, 8).getBigInt64(0, true));
    case BSON_TYPE.decimal:
      return new BsonOpaque("Decimal128");
    case BSON_TYPE.minKey:
      return new BsonOpaque("MinKey");
    case BSON_TYPE.maxKey:
      return new BsonOpaque("MaxKey");
    default:
      // walkDocument refuses unknown types before this point.
      throw new Error(`unknown BSON type ${el.type}`);
  }
}

/** The embedded document at `start`, decoded as the driver decodes it: a plain object, or a DBRef when shaped like one. */
export function decodeDocument(bytes: Uint8Array, start = 0, depth = 0): Record<string, unknown> | BsonOpaque {
  const doc: Record<string, unknown> = {};
  const names: string[] = [];
  for (const el of walkDocument(bytes, start, depth)) {
    const name = elementName(bytes, el);
    names.push(name);
    assign(doc, name, decodeValue(bytes, el, depth));
  }
  return isDbRefShaped(names, doc) ? new BsonOpaque("DBRef") : doc;
}
