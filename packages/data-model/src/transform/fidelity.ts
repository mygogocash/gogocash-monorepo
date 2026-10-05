// Fidelity cells: the lossless home of values no typed column carries (#3025,
// plan section 4: <field>_ejson / _extra_ejson, or bytea where the census
// flags a document).
//
// A cell holds either canonical EJSON v2 text or the verbatim BSON bytes,
// never both. The text is written here straight from the raw bytes by an
// order-preserving walker, so stored name order is the text's key order and no
// value passes through a JS number. Decoding parses it back with
// EJSON.parse(text, { relaxed: false }) and re-serializes through
// ./bson-bytes.ts. Decoding is strict: text is accepted only when it is
// exactly the canonical text of the bytes it decodes to, so a lossy spelling
// the parser would accept (an Int32 past 2^31, a microsecond ISO date) is
// refused rather than altered.
//
// Text cannot carry everything, so a value goes to bytes when:
// - any name, at any depth, is a duplicate, integer-like (JS objects reorder
//   those keys), $-prefixed (which covers every EJSON wrapper name, and $ref
//   and $id), dotted, __proto__, or invalid UTF-8;
// - an array's item names are not exactly '0'..'n-1' in order;
// - a string, code or symbol holds a NUL (jsonb and PG text refuse U+0000) or
//   invalid UTF-8, or a regex or dbPointer name does;
// - or the text, decoded, does not reproduce the bytes exactly. This
//   self-verify catches what a name scan cannot: undefined (EJSON reads it
//   back as null), dates outside the JS range, unsorted or unknown regex
//   flags, non-canonical Decimal128 encodings, NaN payloads, dbPointer (read
//   back as a DBRef document) and malformed subtype-2 or UUID binaries.
//
// The jsonb column is derived from the text for queries only; nothing is ever
// read back from it. Errors carry a code and never a value or a name.

import { Decimal128, EJSON } from "bson";

import {
  BSON_TYPE,
  validateDocument,
  walkDocument,
  type BsonElement,
} from "../bson-walk.ts";

import {
  documentBytes,
  elementBytes,
  hexAt,
  int64At,
  nameBytes,
  wrapperValue,
  type BsonValueBytes,
} from "./bson-bytes.ts";

/** Exactly one of the two is set. */
export interface FidelityCell {
  readonly ejson: string | null;
  readonly bson: Uint8Array | null;
}

export type TransformFidelityErrorCode =
  /** Neither or both of ejson and bson are set. */
  | "bad-cell"
  | "unparsable-ejson"
  /** An element cell whose text is not a plain document. */
  | "not-a-document"
  /** A value cell whose bytes are not one element named 'v'. */
  | "not-one-value"
  /** Parsed text holding something the serializer cannot write faithfully. */
  | "unwritable-value"
  /** Text that is not exactly the canonical text of the bytes it decodes to. */
  | "non-canonical-ejson";

export class TransformFidelityError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly code: TransformFidelityErrorCode;

  constructor(code: TransformFidelityErrorCode) {
    super(code);
    this.name = "TransformFidelityError";
    this.code = code;
  }
}

/** A single value's bytes cell is the one-element document { v: value }. */
const VALUE_NAME = Uint8Array.of(0x76);

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const PROTO = [0x5f, 0x5f, 0x70, 0x72, 0x6f, 0x74, 0x6f, 0x5f, 0x5f]; // __proto__

function int32At(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset]! |
    (bytes[offset + 1]! << 8) |
    (bytes[offset + 2]! << 16) |
    (bytes[offset + 3]! << 24)
  );
}

function uint32At(bytes: Uint8Array, offset: number): number {
  return int32At(bytes, offset) >>> 0;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

// --- The scan: names and text that canonical EJSON cannot carry. ---

function isUtf8(bytes: Uint8Array, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    if (bytes[i]! >= 0x80) {
      try {
        UTF8.decode(bytes.subarray(start, end));
        return true;
      } catch {
        return false;
      }
    }
  }
  return true;
}

function hasNul(bytes: Uint8Array, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) if (bytes[i] === 0x00) return true;
  return false;
}

/** /^-?[0-9]+$/ on the name bytes, as the edge census tests key_integer_like. */
function isIntegerLike(bytes: Uint8Array, start: number, end: number): boolean {
  let i = start;
  if (i < end && bytes[i] === 0x2d) i += 1;
  if (i === end) return false;
  for (; i < end; i += 1) {
    if (bytes[i]! < 0x30 || bytes[i]! > 0x39) return false;
  }
  return true;
}

function isProto(bytes: Uint8Array, start: number, end: number): boolean {
  if (end - start !== PROTO.length) return false;
  return PROTO.every((byte, i) => bytes[start + i] === byte);
}

function irregularName(bytes: Uint8Array, el: BsonElement): boolean {
  const { nameStart: start, nameEnd: end } = el;
  if (start < end && bytes[start] === 0x24) return true; // '$'
  for (let i = start; i < end; i += 1) if (bytes[i] === 0x2e) return true; // '.'
  return (
    isIntegerLike(bytes, start, end) ||
    isProto(bytes, start, end) ||
    !isUtf8(bytes, start, end)
  );
}

/** True when array item `index` is not named exactly String(index). */
function wrongIndexName(
  bytes: Uint8Array,
  el: BsonElement,
  index: number,
): boolean {
  const expected = String(index);
  if (el.nameEnd - el.nameStart !== expected.length) return true;
  for (let i = 0; i < expected.length; i += 1) {
    if (bytes[el.nameStart + i] !== expected.charCodeAt(i)) return true;
  }
  return false;
}

/** A NUL or invalid UTF-8 in the length-prefixed string at `valueStart`. */
function irregularString(bytes: Uint8Array, valueStart: number): boolean {
  const start = valueStart + 4;
  const end = start + int32At(bytes, valueStart) - 1;
  return hasNul(bytes, start, end) || !isUtf8(bytes, start, end);
}

function cstringEnd(bytes: Uint8Array, start: number): number {
  let end = start;
  while (bytes[end] !== 0x00) end += 1;
  return end;
}

function scopeStart(bytes: Uint8Array, valueStart: number): number {
  return valueStart + 8 + int32At(bytes, valueStart + 4);
}

/** True when the element list cannot be carried as canonical text. */
function irregularElements(
  bytes: Uint8Array,
  elements: readonly BsonElement[],
  depth: number,
): boolean {
  const seen = new Set<string>();
  for (const el of elements) {
    const name = hexAt(bytes, el.nameStart, el.nameEnd);
    if (seen.has(name) || irregularName(bytes, el)) return true;
    seen.add(name);
    if (irregularValue(bytes, el.type, el.valueStart, el.valueEnd, depth)) {
      return true;
    }
  }
  return false;
}

function irregularValue(
  bytes: Uint8Array,
  type: number,
  start: number,
  end: number,
  depth: number,
): boolean {
  switch (type) {
    case BSON_TYPE.string:
    case BSON_TYPE.javascript:
    case BSON_TYPE.symbol:
    case BSON_TYPE.dbPointer:
      return irregularString(bytes, start);
    case BSON_TYPE.regex: {
      const patternEnd = cstringEnd(bytes, start);
      return (
        !isUtf8(bytes, start, patternEnd) ||
        !isUtf8(bytes, patternEnd + 1, end - 1)
      );
    }
    case BSON_TYPE.object:
      return irregularElements(
        bytes,
        walkDocument(bytes, start, depth + 1),
        depth + 1,
      );
    case BSON_TYPE.array:
      return walkDocument(bytes, start, depth + 1).some(
        (item, index) =>
          wrongIndexName(bytes, item, index) ||
          irregularValue(
            bytes,
            item.type,
            item.valueStart,
            item.valueEnd,
            depth + 1,
          ),
      );
    case BSON_TYPE.javascriptWithScope: {
      if (irregularString(bytes, start + 4)) return true;
      const scope = scopeStart(bytes, start);
      return irregularElements(
        bytes,
        walkDocument(bytes, scope, depth + 1),
        depth + 1,
      );
    }
    default:
      return false;
  }
}

// --- The writer: canonical EJSON v2 text from raw bytes. ---

const SHORT_ESCAPES: Readonly<Record<string, string>> = {
  '"': '\\"',
  "\\": "\\\\",
  "\b": "\\b",
  "\f": "\\f",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
};
const NEEDS_ESCAPE = /["\\\u0000-\u001f]/g;

/** A quoted string literal, escaped as ECMA-262's well-formed serializer does. */
function quote(text: string): string {
  const escaped = text.replace(
    NEEDS_ESCAPE,
    (c) =>
      SHORT_ESCAPES[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `"${escaped}"`;
}

/** Throws a TypeError on invalid UTF-8; the encoder then keeps the bytes. */
function text(bytes: Uint8Array, start: number, end: number): string {
  return UTF8.decode(bytes.subarray(start, end));
}

function stringText(bytes: Uint8Array, valueStart: number): string {
  return text(
    bytes,
    valueStart + 4,
    valueStart + 4 + int32At(bytes, valueStart) - 1,
  );
}

/** bson's canonical Double text: '-0.0', integers with '.0', else the shortest form. */
function doubleText(value: number): string {
  if (Object.is(value, -0)) return "-0.0";
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

function base64(bytes: Uint8Array, start: number, end: number): string {
  return Buffer.from(
    bytes.buffer,
    bytes.byteOffset + start,
    end - start,
  ).toString("base64");
}

function binaryText(bytes: Uint8Array, start: number): string {
  const length = int32At(bytes, start);
  const subtype = bytes[start + 4]!;
  let payload = start + 5;
  const end = payload + length;
  // Subtype 2 repeats its length inside the payload; bson strips it on read
  // and writes it back on serialize, so the text holds the inner bytes only.
  if (subtype === 2 && length >= 4 && int32At(bytes, payload) === length - 4) {
    payload += 4;
  }
  return `{"$binary":{"base64":${quote(base64(bytes, payload, end))},"subType":"${subtype
    .toString(16)
    .padStart(2, "0")}"}}`;
}

function writeElements(
  bytes: Uint8Array,
  elements: readonly BsonElement[],
  depth: number,
): string {
  const members = elements.map(
    (el) =>
      `${quote(text(bytes, el.nameStart, el.nameEnd))}:${writeValue(
        bytes,
        el.type,
        el.valueStart,
        el.valueEnd,
        depth,
      )}`,
  );
  return `{${members.join(",")}}`;
}

function writeValue(
  bytes: Uint8Array,
  type: number,
  start: number,
  end: number,
  depth: number,
): string {
  switch (type) {
    case BSON_TYPE.double: {
      const value = new DataView(
        bytes.buffer,
        bytes.byteOffset + start,
        8,
      ).getFloat64(0, true);
      return `{"$numberDouble":"${doubleText(value)}"}`;
    }
    case BSON_TYPE.string:
      return quote(stringText(bytes, start));
    case BSON_TYPE.object:
      return writeElements(
        bytes,
        walkDocument(bytes, start, depth + 1),
        depth + 1,
      );
    case BSON_TYPE.array: {
      const items = walkDocument(bytes, start, depth + 1).map((item) =>
        writeValue(bytes, item.type, item.valueStart, item.valueEnd, depth + 1),
      );
      return `[${items.join(",")}]`;
    }
    case BSON_TYPE.binData:
      return binaryText(bytes, start);
    case BSON_TYPE.undefined:
      return '{"$undefined":true}';
    case BSON_TYPE.objectId:
      return `{"$oid":"${hexAt(bytes, start, end)}"}`;
    case BSON_TYPE.bool:
      return bytes[start] === 1 ? "true" : "false";
    case BSON_TYPE.date:
      return `{"$date":{"$numberLong":"${int64At(bytes, start)}"}}`;
    case BSON_TYPE.null:
      return "null";
    case BSON_TYPE.regex: {
      const patternEnd = cstringEnd(bytes, start);
      return `{"$regularExpression":{"pattern":${quote(
        text(bytes, start, patternEnd),
      )},"options":${quote(text(bytes, patternEnd + 1, end - 1))}}}`;
    }
    case BSON_TYPE.dbPointer: {
      const idStart = end - 12;
      return `{"$dbPointer":{"$ref":${quote(stringText(bytes, start))},"$id":{"$oid":"${hexAt(
        bytes,
        idStart,
        end,
      )}"}}}`;
    }
    case BSON_TYPE.javascript:
      return `{"$code":${quote(stringText(bytes, start))}}`;
    case BSON_TYPE.symbol:
      return `{"$symbol":${quote(stringText(bytes, start))}}`;
    case BSON_TYPE.javascriptWithScope: {
      const scope = scopeStart(bytes, start);
      return `{"$code":${quote(stringText(bytes, start + 4))},"$scope":${writeElements(
        bytes,
        walkDocument(bytes, scope, depth + 1),
        depth + 1,
      )}}`;
    }
    case BSON_TYPE.int:
      return `{"$numberInt":"${int32At(bytes, start)}"}`;
    case BSON_TYPE.timestamp:
      return `{"$timestamp":{"t":${uint32At(bytes, start + 4)},"i":${uint32At(bytes, start)}}}`;
    case BSON_TYPE.long:
      return `{"$numberLong":"${int64At(bytes, start)}"}`;
    case BSON_TYPE.decimal:
      return `{"$numberDecimal":${quote(
        new Decimal128(bytes.slice(start, start + 16)).toString(),
      )}}`;
    case BSON_TYPE.minKey:
      return '{"$minKey":1}';
    case BSON_TYPE.maxKey:
      return '{"$maxKey":1}';
    default:
      throw new TransformFidelityError("unwritable-value");
  }
}

// --- Decoding. ---

function assertCell(cell: FidelityCell): void {
  if ((cell.ejson === null) === (cell.bson === null)) {
    throw new TransformFidelityError("bad-cell");
  }
}

function parseText(ejson: string): unknown {
  try {
    return EJSON.parse(ejson, { relaxed: false });
  } catch {
    // No cause: a parser message can quote the text.
    throw new TransformFidelityError("unparsable-ejson");
  }
}

function writable(value: unknown): BsonValueBytes {
  try {
    return wrapperValue(value);
  } catch {
    throw new TransformFidelityError("unwritable-value");
  }
}

/** A NUL or a lone surrogate in a parsed name has no faithful UTF-8 form. */
function writableName(name: string): Uint8Array {
  try {
    return nameBytes(name);
  } catch {
    throw new TransformFidelityError("unwritable-value");
  }
}

/**
 * Throws unless `write` reproduces `text` exactly. EJSON.parse accepts
 * spellings this codec never writes, and some change the value (an Int32 past
 * 2^31 wraps, '0x10' reads as 0, a $date past the JS range becomes epoch 0),
 * so only the canonical text of the decoded bytes is a valid cell. Equal text
 * then always means equal bytes.
 */
function assertCanonical(text: string, write: () => string): void {
  let rewritten: string | null = null;
  try {
    rewritten = write();
  } catch {
    // Handled below: text that cannot be rewritten is not canonical.
  }
  if (rewritten !== text) {
    throw new TransformFidelityError("non-canonical-ejson");
  }
}

function isPlainDocument(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  if (typeof (value as { _bsontype?: unknown })._bsontype === "string")
    return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** The type byte and value bytes held by a single-value cell. */
export function decodeValueFidelity(cell: FidelityCell): BsonValueBytes {
  assertCell(cell);
  if (cell.bson !== null) {
    const stored = cell.bson;
    validateDocument(stored);
    const elements = walkDocument(stored);
    const el = elements[0];
    if (
      elements.length !== 1 ||
      el === undefined ||
      el.nameEnd - el.nameStart !== 1 ||
      stored[el.nameStart] !== VALUE_NAME[0]
    ) {
      throw new TransformFidelityError("not-one-value");
    }
    return { type: el.type, value: stored.slice(el.valueStart, el.valueEnd) };
  }
  const text = cell.ejson!;
  const decoded = writable(parseText(text));
  const holder = documentBytes([
    elementBytes(decoded.type, VALUE_NAME, decoded.value),
  ]);
  assertCanonical(text, () => {
    const el = walkDocument(holder)[0]!;
    return writeValue(holder, el.type, el.valueStart, el.valueEnd, 0);
  });
  return decoded;
}

/** The whole elements held by an element-list cell, in stored order. */
export function decodeElementsFidelity(cell: FidelityCell): Uint8Array[] {
  assertCell(cell);
  if (cell.bson !== null) {
    const stored = cell.bson;
    validateDocument(stored);
    return walkDocument(stored).map((el) =>
      stored.slice(el.nameStart - 1, el.valueEnd),
    );
  }
  const text = cell.ejson!;
  const parsed = parseText(text);
  if (!isPlainDocument(parsed))
    throw new TransformFidelityError("not-a-document");
  const elements = Object.keys(parsed).map((name) => {
    const { type, value } = writable(parsed[name]);
    return elementBytes(type, writableName(name), value);
  });
  const holder = documentBytes(elements);
  assertCanonical(text, () => writeElements(holder, walkDocument(holder), 0));
  return elements;
}

// --- Encoding, with the self-verify. ---

/** Runs `attempt`; any error means the text cannot be used. */
function textOrNull(
  attempt: () => string,
  verify: (text: string) => boolean,
): string | null {
  try {
    const candidate = attempt();
    return verify(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

/** The cell for one element's value; its name is the column, not the cell's. */
export function encodeValueFidelity(
  bytes: Uint8Array,
  el: BsonElement,
): FidelityCell {
  const original = bytes.subarray(el.valueStart, el.valueEnd);
  if (!irregularValue(bytes, el.type, el.valueStart, el.valueEnd, 0)) {
    const ejson = textOrNull(
      () => writeValue(bytes, el.type, el.valueStart, el.valueEnd, 0),
      (candidate) => {
        const back = decodeValueFidelity({ ejson: candidate, bson: null });
        return back.type === el.type && sameBytes(back.value, original);
      },
    );
    if (ejson !== null) return { ejson, bson: null };
  }
  return {
    ejson: null,
    bson: documentBytes([elementBytes(el.type, VALUE_NAME, original)]),
  };
}

/** The cell for whole elements (names included), kept in the given order. */
export function encodeElementsFidelity(
  bytes: Uint8Array,
  elements: readonly BsonElement[],
): FidelityCell {
  const originals = elements.map((el) =>
    bytes.subarray(el.nameStart - 1, el.valueEnd),
  );
  if (!irregularElements(bytes, elements, 0)) {
    const ejson = textOrNull(
      () => writeElements(bytes, elements, 0),
      (candidate) => {
        const back = decodeElementsFidelity({ ejson: candidate, bson: null });
        return (
          back.length === originals.length &&
          back.every((element, i) => sameBytes(element, originals[i]!))
        );
      },
    );
    if (ejson !== null) return { ejson, bson: null };
  }
  return { ejson: null, bson: documentBytes(originals) };
}

/** The query-only jsonb text: the canonical text itself, or NULL for bytes. */
export function derivedJsonb(cell: FidelityCell): string | null {
  assertCell(cell);
  return cell.ejson;
}
