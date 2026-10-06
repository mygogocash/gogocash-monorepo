// The per-document codec behind toPg and toMongo (D2, plan section 4).
//
// One BSON (sub)document is read with the order-preserving walker and spread
// over a list of slots (the declared fields of one table). Every typed cell is
// self-verifying: it is decoded back to BSON value bytes and compared with the
// source, and on any difference the whole element moves to the row's fidelity
// columns instead. Nothing is ever parsed into a JS object, so duplicate names,
// invalid UTF-8 and Int32 against Double survive as stored.
//
// Errors carry a code and a value-free path built from declared names and
// array positions only.

import {
  Binary,
  BSONRegExp,
  Decimal128,
  Double,
  Int32,
  Long,
  ObjectId,
  Timestamp,
} from "bson";
import { toShortestDecimal } from "../../../money/src/index.ts";
import { BSON_TYPE, walkDocument, type BsonElement } from "../bson-walk.ts";
import {
  documentBytes,
  elementBytes,
  nameBytes,
  wrapperValue,
} from "./bson-bytes.ts";
import {
  decodeElementsFidelity,
  decodeValueFidelity,
  derivedJsonb,
  encodeElementsFidelity,
  encodeValueFidelity,
  type FidelityCell,
} from "./fidelity.ts";
import {
  EXTRA_BSON,
  negZeroCell,
  subtypeCell,
  type ChildModel,
  type MoneyRule,
  type SlotModel,
  type SqlClass,
} from "./model.ts";
import { moneyDouble, moneyScale, type MoneyAnomaly } from "./money.ts";
import { TransformError, type PgCell, type PgRow } from "./rows.ts";
import { cellToDateMillis, dateCell } from "./time.ts";

/** One BSON value: its type byte and value bytes, as bson-bytes builds them. */
export interface BsonValue {
  readonly type: number;
  readonly value: Uint8Array;
}

export const NULL_PRESENT = "_null_present";
export const EXTRA_EJSON = "_extra_ejson";
/** The parent row's derived jsonb of the extras (toMongo ignores it). */
export const EXTRA_JSONB = "_extra";

const NULL_VALUE: BsonValue = {
  type: BSON_TYPE.null,
  value: new Uint8Array(0),
};

const NUMERIC_TYPES: ReadonlySet<number> = new Set([
  BSON_TYPE.double,
  BSON_TYPE.int,
  BSON_TYPE.long,
  BSON_TYPE.decimal,
]);

const STRING_LIKE: ReadonlySet<number> = new Set([
  BSON_TYPE.string,
  BSON_TYPE.symbol,
  BSON_TYPE.javascript,
]);

const INTEGER_TEXT = /^-?(?:0|[1-9]\d*)$/;
/** PG numeric_out text: plain digits, an optional fraction, never an exponent. */
const NUMERIC_OUT = /^-?\d+(?:\.\d+)?$/;
/** The shortest-decimal canon (packages/money): no exponent, no trailing zeros. */
const CANONICAL_DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/;
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/;
const CANONICAL_NAN = 0x7ff8000000000000n;
const HEX = /^(?:[0-9a-f]{2})*$/;
const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;
const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// ---------------------------------------------------------------- raw reads

export interface Source {
  readonly bytes: Uint8Array;
  readonly view: DataView;
}

export function source(bytes: Uint8Array): Source {
  return {
    bytes,
    view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
  };
}

function valueOf(s: Source, el: BsonElement): Uint8Array {
  return s.bytes.subarray(el.valueStart, el.valueEnd);
}

/** One char per byte: a Map key that keeps every name byte distinct. */
function byteKey(bytes: Uint8Array, start = 0, end = bytes.length) {
  let out = "";
  for (let i = start; i < end; i += 1) out += String.fromCharCode(bytes[i]!);
  return out;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function hexOf(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function hexBytes(text: string): Uint8Array | null {
  if (!HEX.test(text)) return null;
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Valid UTF-8 without NUL, or null: text cells hold nothing else. */
function utf8(bytes: Uint8Array, start: number, end: number): string | null {
  let text: string;
  try {
    text = UTF8.decode(bytes.subarray(start, end));
  } catch {
    return null;
  }
  return text.includes("\u0000") ? null : text;
}

/** The content of a string, symbol or code value (length, bytes, NUL). */
function stringContent(s: Source, el: BsonElement): string | null {
  return utf8(s.bytes, el.valueStart + 4, el.valueEnd - 1);
}

function isEmpty(el: BsonElement): boolean {
  if (el.type === BSON_TYPE.string) return el.valueEnd - el.valueStart === 5;
  if (el.type === BSON_TYPE.object || el.type === BSON_TYPE.array) {
    return el.valueEnd - el.valueStart === 5;
  }
  return false;
}

/** The first element at a dotted path, entering embedded documents only. */
export function findElement(
  s: Source,
  start: number,
  depth: number,
  segments: readonly string[],
): BsonElement | undefined {
  const [head, ...rest] = segments;
  if (head === undefined) return undefined;
  const key = byteKey(nameBytes(head));
  for (const el of walkDocument(s.bytes, start, depth)) {
    if (byteKey(s.bytes, el.nameStart, el.nameEnd) !== key) continue;
    if (rest.length === 0) return el;
    if (el.type !== BSON_TYPE.object) return undefined;
    return findElement(s, el.valueStart, depth + 1, rest);
  }
  return undefined;
}

// --------------------------------------------------------- value <-> text

function doubleText(value: number): { text: string; negZero: boolean } {
  const { kind, text } = toShortestDecimal(value);
  if (kind === "nan") return { text: "NaN", negZero: false };
  if (kind === "pos_inf") return { text: "Infinity", negZero: false };
  if (kind === "neg_inf") return { text: "-Infinity", negZero: false };
  return { text: text!, negZero: kind === "neg_zero" };
}

/** Decimal128 as PG numeric text, or null when PG would print it otherwise. */
function decimalText(raw: Uint8Array): string | null {
  let text: string;
  try {
    text = new Decimal128(Uint8Array.from(raw)).toString();
  } catch {
    // Bytes bson cannot print are kept verbatim instead.
    return null;
  }
  if (text === "NaN" || text === "Infinity" || text === "-Infinity") {
    return text;
  }
  // PG numeric has no exponent form and no negative zero.
  if (!NUMERIC_OUT.test(text)) return null;
  if (text.startsWith("-") && !/[1-9]/.test(text)) return null;
  return text;
}

interface Text {
  readonly text: string;
  readonly negZero: boolean;
}

/** A numeric value as numeric text; null for any other type. */
function numericText(s: Source, el: BsonElement): Text | null {
  switch (el.type) {
    case BSON_TYPE.double:
      return doubleText(s.view.getFloat64(el.valueStart, true));
    case BSON_TYPE.int:
      return { text: String(s.view.getInt32(el.valueStart, true)), negZero: false };
    case BSON_TYPE.long:
      return {
        text: String(s.view.getBigInt64(el.valueStart, true)),
        negZero: false,
      };
    case BSON_TYPE.decimal: {
      const text = decimalText(valueOf(s, el));
      return text === null ? null : { text, negZero: false };
    }
    default:
      return null;
  }
}

/** The canonical text a tagged text column (or an _id) holds for a value. */
function textOf(s: Source, el: BsonElement): Text | null {
  if (STRING_LIKE.has(el.type)) {
    const text = stringContent(s, el);
    return text === null ? null : { text, negZero: false };
  }
  if (NUMERIC_TYPES.has(el.type)) return numericText(s, el);
  switch (el.type) {
    case BSON_TYPE.objectId:
      return { text: hexOf(valueOf(s, el)), negZero: false };
    case BSON_TYPE.bool:
      return { text: s.bytes[el.valueStart] === 1 ? "true" : "false", negZero: false };
    case BSON_TYPE.date:
      return {
        text: String(s.view.getBigInt64(el.valueStart, true)),
        negZero: false,
      };
    case BSON_TYPE.regex: {
      const flagsStart = s.bytes.indexOf(0x00, el.valueStart) + 1;
      const pattern = utf8(s.bytes, el.valueStart, flagsStart - 1);
      const flags = utf8(s.bytes, flagsStart, el.valueEnd - 1);
      if (pattern === null || flags === null) return null;
      return { text: `/${pattern}/${flags}`, negZero: false };
    }
    default:
      return null;
  }
}

function fail(code: string, at: string): never {
  throw new TransformError(code, at);
}

function int64Of(text: string, at: string): bigint {
  if (!INTEGER_TEXT.test(text)) fail("cell-value", at);
  const value = BigInt(text);
  if (value < INT64_MIN || value > INT64_MAX) fail("cell-value", at);
  return value;
}

/**
 * A BSON date's value bytes are its int64 milliseconds. They are written
 * through a Long so dates outside the JS Date range (still inside PG's
 * timestamptz range) keep their exact value.
 */
function dateValue(ms: bigint): BsonValue {
  return {
    type: BSON_TYPE.date,
    value: wrapperValue(Long.fromBigInt(ms)).value,
  };
}

function doubleOf(text: string, negZero: boolean, at: string): number {
  if (text === "NaN") return Number.NaN;
  if (text === "Infinity") return Number.POSITIVE_INFINITY;
  if (text === "-Infinity") return Number.NEGATIVE_INFINITY;
  if (!NUMERIC_OUT.test(text)) fail("cell-value", at);
  const value = Number(text);
  if (!Number.isFinite(value)) fail("cell-value", at);
  if (negZero) {
    if (value !== 0) fail("cell-value", at);
    return -0;
  }
  return value;
}

/** The BSON value a text cell holds, given its BSON type. */
function valueFromText(
  type: number,
  text: string,
  negZero: boolean,
  at: string,
): BsonValue {
  if (negZero && type !== BSON_TYPE.double) fail("cell-value", at);
  switch (type) {
    case BSON_TYPE.string:
      return wrapperValue(text);
    case BSON_TYPE.symbol:
    case BSON_TYPE.javascript:
      // Same value bytes as a string (int32 length, UTF-8, NUL).
      return { type, value: wrapperValue(text).value };
    case BSON_TYPE.objectId:
      if (!OBJECT_ID_HEX.test(text)) fail("cell-value", at);
      return wrapperValue(ObjectId.createFromHexString(text));
    case BSON_TYPE.bool:
      if (text !== "true" && text !== "false") fail("cell-value", at);
      return wrapperValue(text === "true");
    case BSON_TYPE.double:
      return wrapperValue(new Double(doubleOf(text, negZero, at)));
    case BSON_TYPE.int: {
      if (!INTEGER_TEXT.test(text)) fail("cell-value", at);
      const value = Number(text);
      if (value < INT32_MIN || value > INT32_MAX) fail("cell-value", at);
      return wrapperValue(new Int32(value));
    }
    case BSON_TYPE.long:
      return wrapperValue(Long.fromBigInt(int64Of(text, at)));
    case BSON_TYPE.decimal:
      if (!NUMERIC_OUT.test(text) && !/^-?Infinity$|^NaN$/.test(text)) {
        fail("cell-value", at);
      }
      return wrapperValue(Decimal128.fromString(text));
    case BSON_TYPE.date:
      return dateValue(int64Of(text, at));
    case BSON_TYPE.regex: {
      const slash = text.lastIndexOf("/");
      if (!text.startsWith("/") || slash < 1) fail("cell-value", at);
      return wrapperValue(
        new BSONRegExp(text.slice(1, slash), text.slice(slash + 1)),
      );
    }
    default:
      return fail("cell-type", at);
  }
}

// ------------------------------------------------------------ typed cells

interface Typed {
  readonly cell: PgCell;
  readonly negZero: boolean;
  readonly subtype: number;
}

/** A single-typed column's cell for a value of its own type, or null. */
function typedCell(sql: SqlClass, s: Source, el: BsonElement): Typed | null {
  const plain = (cell: PgCell): Typed => ({ cell, negZero: false, subtype: 0 });
  switch (sql) {
    case "objectId":
      return plain(hexOf(valueOf(s, el)));
    case "text": {
      const text = textOf(s, el);
      return text === null ? null : plain(text.text);
    }
    case "integer":
      return plain(s.view.getInt32(el.valueStart, true));
    case "bigint":
      return plain(s.view.getBigInt64(el.valueStart, true));
    case "double": {
      // PG float8 has one NaN; another payload is kept verbatim instead.
      const bits = s.view.getBigUint64(el.valueStart, true);
      const value = s.view.getFloat64(el.valueStart, true);
      return Number.isNaN(value) && bits !== CANONICAL_NAN ? null : plain(value);
    }
    case "numeric": {
      const text = numericText(s, el);
      return text === null
        ? null
        : { cell: text.text, negZero: text.negZero, subtype: 0 };
    }
    case "boolean":
      return plain(s.bytes[el.valueStart] === 1);
    case "timestamptz": {
      const micros = dateCell(s.view.getBigInt64(el.valueStart, true));
      return micros === null ? null : plain(micros);
    }
    case "bytea":
      return {
        cell: s.bytes.slice(el.valueStart + 5, el.valueEnd),
        negZero: false,
        subtype: s.bytes[el.valueStart + 4]!,
      };
  }
}

function checked<T>(ok: boolean, value: T, at: string): T {
  if (!ok) fail("cell-type", at);
  return value;
}

/** The BSON value of a single-typed column's cell. */
function valueFromTyped(
  sql: SqlClass,
  type: number,
  cell: PgCell,
  negZero: boolean,
  subtype: number,
  at: string,
): BsonValue {
  switch (sql) {
    case "objectId":
    case "text":
    case "numeric":
      return valueFromText(
        type,
        checked(typeof cell === "string", cell as string, at),
        negZero,
        at,
      );
    case "integer": {
      const value = checked(typeof cell === "number", cell as number, at);
      if (!Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) {
        fail("cell-value", at);
      }
      return wrapperValue(new Int32(value));
    }
    case "bigint": {
      const value = checked(typeof cell === "bigint", cell as bigint, at);
      if (value < INT64_MIN || value > INT64_MAX) fail("cell-value", at);
      return type === BSON_TYPE.timestamp
        ? wrapperValue(new Timestamp(BigInt.asUintN(64, value)))
        : wrapperValue(Long.fromBigInt(value));
    }
    case "double":
      return wrapperValue(
        new Double(checked(typeof cell === "number", cell as number, at)),
      );
    case "boolean":
      return wrapperValue(checked(typeof cell === "boolean", cell as boolean, at));
    case "timestamptz":
      return dateValue(millisOf(cell, at));
    case "bytea":
      return wrapperValue(
        new Binary(
          checked(cell instanceof Uint8Array, cell as Uint8Array, at),
          subtype,
        ),
      );
  }
}

/** A timestamptz cell (epoch µs) as whole milliseconds; refuses a fraction. */
function millisOf(cell: PgCell, at: string): bigint {
  const micros = checked(typeof cell === "bigint", cell as bigint, at);
  try {
    return cellToDateMillis(micros);
  } catch (error) {
    if (
      error instanceof Error &&
      (error as Error & { code?: unknown }).code === "sub-millisecond"
    ) {
      fail("sub-millisecond", at);
    }
    throw error;
  }
}

// --------------------------------------------------------------- envelope

/**
 * The _extra_bson envelope: a BSON document of binary fields, each present
 * only when needed.
 *   o  the stored element order (uint32 LE tokens: 0 = next extra, k = slot k-1)
 *   x  the irregular extras, verbatim (FidelityCell.bson)
 *   i  the _id value (type byte, value bytes) when its key cells cannot carry it
 *   v  a child array element (type byte, value bytes) that is not a document
 */
export interface Envelope {
  order?: readonly number[];
  extras?: Uint8Array;
  id?: BsonValue;
  value?: BsonValue;
}

const ENVELOPE_NAMES = { order: "o", extras: "x", id: "i", value: "v" } as const;

function binaryValue(payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(payload.length + 5);
  new DataView(out.buffer).setInt32(0, payload.length, true);
  out[4] = 0x00;
  out.set(payload, 5);
  return out;
}

function taggedBytes(v: BsonValue): Uint8Array {
  const out = new Uint8Array(v.value.length + 1);
  out[0] = v.type;
  out.set(v.value, 1);
  return out;
}

function orderBytes(order: readonly number[]): Uint8Array {
  const out = new Uint8Array(order.length * 4);
  const view = new DataView(out.buffer);
  order.forEach((token, index) => view.setUint32(index * 4, token, true));
  return out;
}

/** The envelope's bytes, or null when it has nothing to hold. */
export function envelopeBytes(envelope: Envelope): Uint8Array | null {
  const fields: Uint8Array[] = [];
  const add = (name: string, payload: Uint8Array) =>
    fields.push(
      elementBytes(BSON_TYPE.binData, nameBytes(name), binaryValue(payload)),
    );
  if (envelope.order !== undefined) {
    add(ENVELOPE_NAMES.order, orderBytes(envelope.order));
  }
  if (envelope.extras !== undefined) {
    add(ENVELOPE_NAMES.extras, envelope.extras);
  }
  if (envelope.id !== undefined) add(ENVELOPE_NAMES.id, taggedBytes(envelope.id));
  if (envelope.value !== undefined) {
    add(ENVELOPE_NAMES.value, taggedBytes(envelope.value));
  }
  return fields.length === 0 ? null : documentBytes(fields);
}

export function readEnvelope(cell: PgCell | undefined, at: string): Envelope {
  if (cell === null || cell === undefined) return {};
  if (!(cell instanceof Uint8Array)) fail("cell-type", at);
  let elements: BsonElement[];
  try {
    elements = walkDocument(cell);
  } catch {
    return fail("bad-envelope", at);
  }
  const envelope: Envelope = {};
  for (const el of elements) {
    if (el.type !== BSON_TYPE.binData || cell[el.valueStart + 4] !== 0) {
      fail("bad-envelope", at);
    }
    const payload = cell.subarray(el.valueStart + 5, el.valueEnd);
    const name = byteKey(cell, el.nameStart, el.nameEnd);
    const tagged = (): BsonValue => {
      if (payload.length < 1) fail("bad-envelope", at);
      return { type: payload[0]!, value: payload.subarray(1) };
    };
    if (name === ENVELOPE_NAMES.order && envelope.order === undefined) {
      if (payload.length % 4 !== 0) fail("bad-envelope", at);
      const view = new DataView(
        payload.buffer,
        payload.byteOffset,
        payload.byteLength,
      );
      envelope.order = Array.from({ length: payload.length / 4 }, (_, i) =>
        view.getUint32(i * 4, true),
      );
    } else if (name === ENVELOPE_NAMES.extras && envelope.extras === undefined) {
      envelope.extras = payload;
    } else if (name === ENVELOPE_NAMES.id && envelope.id === undefined) {
      envelope.id = tagged();
    } else if (name === ENVELOPE_NAMES.value && envelope.value === undefined) {
      envelope.value = tagged();
    } else {
      fail("bad-envelope", at);
    }
  }
  return envelope;
}

// ------------------------------------------------------------------ slots

/** Child rows for one array field; implemented in ./children.ts. */
export interface ChildCodec {
  /** Rows for an array whose keys are '0'..'n-1', or null if they are not. */
  encode(
    context: EncodeContext,
    child: ChildModel,
    el: BsonElement,
    depth: number,
    at: string,
  ): PgRow[] | null;
  decode(
    child: ChildModel,
    rows: readonly PgRow[],
    parentId: string,
    at: string,
  ): BsonValue;
}

export interface EncodeContext {
  readonly s: Source;
  readonly collection: string;
  /** The parent's id cell text: anomalies and child rows reference it. */
  readonly idText: string;
  readonly anomalies: MoneyAnomaly[];
  /** Child rows of the fields encoded so far (verified before they land). */
  readonly children: PgRow[];
  readonly childCodec: ChildCodec;
}

export interface DecodeContext {
  /** Child rows by table. */
  readonly children: ReadonlyMap<string, readonly PgRow[]>;
  readonly parentId: string;
  readonly childCodec: ChildCodec;
  /** The _id value from the envelope, when the key cells cannot carry it. */
  readonly id: BsonValue | undefined;
}

/** A value-free path; a scalar array element ('*') is its own position. */
const pathOf = (at: string, name: string) =>
  name === "*" ? at : at === "" ? name : `${at}.${name}`;

/** _id types whose key text is their canonical text; every other type keys as hex. */
const TEXT_KEYED: ReadonlySet<number> = new Set([
  ...STRING_LIKE,
  ...NUMERIC_TYPES,
  BSON_TYPE.objectId,
  BSON_TYPE.bool,
  BSON_TYPE.date,
  BSON_TYPE.regex,
]);

/**
 * The id cell text of an _id value: its canonical text, or the hex of its
 * value bytes for a type keyed as hex. Null for a value of a text-keyed type
 * with no canonical text (invalid UTF-8, an interior NUL, a Decimal128 PG
 * would print otherwise): hex there would share the canonical keyspace, so a
 * different _id whose text is that hex would get the same row key.
 */
export function idTextOf(s: Source, el: BsonElement): string | null {
  const text = textOf(s, el);
  if (text !== null) return text.text;
  return TEXT_KEYED.has(el.type) ? null : hexOf(valueOf(s, el));
}

function idValue(type: number, text: string, at: string): BsonValue {
  if (TEXT_KEYED.has(type)) return valueFromText(type, text, false, at);
  const value = hexBytes(text);
  if (value === null) fail("cell-value", at);
  return { type, value };
}

function cellString(cells: Readonly<Record<string, PgCell>>, name: string, at: string): string | null {
  const cell = cells[name] ?? null;
  if (cell !== null && typeof cell !== "string") fail("cell-type", at);
  return cell;
}

function tagOf(
  cells: Readonly<Record<string, PgCell>>,
  name: string,
  at: string,
): number {
  const tag = cells[name] ?? null;
  if (typeof tag !== "number" || !Number.isInteger(tag) || tag < 0 || tag > 255) {
    fail("cell-type", at);
  }
  return tag;
}

const ID_NAME = nameBytes("_id");

/**
 * The envelope's _id must be the one the key cells name: the cells toPg would
 * write for it. A row whose key was changed while the envelope kept the old
 * _id is refused instead of writing the old _id back.
 */
function carriedIdMatches(
  id: BsonValue,
  text: string,
  tag: number | null,
  at: string,
): void {
  const bytes = documentBytes([elementBytes(id.type, ID_NAME, id.value)]);
  let el: BsonElement | undefined;
  try {
    el = walkDocument(bytes)[0];
  } catch {
    el = undefined;
  }
  if (el === undefined) fail("bad-envelope", at);
  const carried = idTextOf(source(bytes), el);
  if (carried === null) fail("id-unrepresentable", at);
  if (carried !== text || (tag !== null && tag !== id.type)) {
    fail("id-mismatch", at);
  }
}

/**
 * Any other error from a wrapper class or the fidelity codec, as a
 * TransformError with the path of the cell that caused it: their own messages
 * are not promised to be value-free.
 */
function asTransformError(error: unknown, at: string): TransformError {
  if (error instanceof TransformError) return error;
  const code = (error as { name?: unknown; code?: unknown }) ?? {};
  return new TransformError(
    code.name === "TransformFidelityError" && typeof code.code === "string"
      ? `fidelity-${code.code}`
      : "cell-value",
    at,
  );
}

/** A type-tagged slot with its value cell NULL: an explicit null is tagged null. */
function taggedNull(
  cells: Readonly<Record<string, PgCell>>,
  tag: string,
  nulls: ReadonlySet<string>,
  name: string,
  at: string,
): BsonValue | null {
  if (!nulls.has(name)) return null;
  if ((cells[tag] ?? null) !== BSON_TYPE.null) fail("presence-mismatch", at);
  return NULL_VALUE;
}

/**
 * The value a slot's cells hold, or null when the slot holds nothing here (the
 * field is missing, or its element sits in the row's fidelity columns).
 */
export function decodeSlot(
  slot: SlotModel,
  cells: Readonly<Record<string, PgCell>>,
  nulls: ReadonlySet<string>,
  context: DecodeContext,
  at: string,
): BsonValue | null {
  try {
    return decodeSlotCells(slot, cells, nulls, context, at);
  } catch (error) {
    throw asTransformError(error, pathOf(at, slot.name));
  }
}

function decodeSlotCells(
  slot: SlotModel,
  cells: Readonly<Record<string, PgCell>>,
  nulls: ReadonlySet<string>,
  context: DecodeContext,
  at: string,
): BsonValue | null {
  const shape = slot.shape;
  const here = pathOf(at, slot.name);
  const flag = (column: string) => cells[negZeroCell(column)] === true;
  switch (shape.kind) {
    case "id": {
      const text = cellString(cells, shape.column, here);
      if (text === null) return fail("id-missing", here);
      if (context.id !== undefined) {
        const tag = shape.tag === null ? null : tagOf(cells, shape.tag, here);
        carriedIdMatches(context.id, text, tag, here);
        return context.id;
      }
      return shape.tag === null
        ? valueFromText(shape.declared!, text, false, here)
        : idValue(tagOf(cells, shape.tag, here), text, here);
    }
    case "scalar": {
      const cell = cells[shape.column] ?? null;
      if (cell === null) return nulls.has(slot.name) ? NULL_VALUE : null;
      const subtype = cells[subtypeCell(shape.column)] ?? 0;
      if (typeof subtype !== "number") fail("cell-type", here);
      return valueFromTyped(
        shape.sql,
        shape.type,
        cell,
        flag(shape.column),
        subtype,
        here,
      );
    }
    case "tagged": {
      const text = cellString(cells, shape.column, here);
      if (text === null) return taggedNull(cells, shape.tag, nulls, slot.name, here);
      const type = tagOf(cells, shape.tag, here);
      if (shape.numeric && !NUMERIC_TYPES.has(type)) fail("cell-type", here);
      return valueFromText(type, text, flag(shape.column), here);
    }
    case "money-text": {
      const text = cellString(cells, shape.text, here);
      if (text === null) {
        return shape.tag === null
          ? nulls.has(slot.name)
            ? NULL_VALUE
            : null
          : taggedNull(cells, shape.tag, nulls, slot.name, here);
      }
      const type =
        shape.tag === null ? BSON_TYPE.string : tagOf(cells, shape.tag, here);
      return valueFromText(type, text, flag(shape.text), here);
    }
    case "structured": {
      const ejson = cellString(cells, shape.ejson, here);
      if (shape.state !== null) {
        const state = cellString(cells, shape.state, here);
        if (state === "missing" || state === "null") {
          // Nothing may sit beside an absent or null field.
          if (ejson !== null) fail("presence-mismatch", here);
          return state === "null" ? NULL_VALUE : null;
        }
        if (state !== "empty" && state !== "value") fail("cell-value", here);
      } else if (ejson === null) {
        return nulls.has(slot.name) ? NULL_VALUE : null;
      }
      // 'empty' or 'value' with no ejson: the element sits in the row's
      // extras, which decodeFields checks.
      return ejson === null
        ? null
        : decodeValueFidelity({ ejson, bson: null } satisfies FidelityCell);
    }
    case "children": {
      const state = cellString(cells, shape.state, here);
      const rows = context.children.get(shape.child.table) ?? [];
      if (state === "missing" || state === "null") {
        if (rows.length > 0) fail("presence-mismatch", here);
        return state === "null" ? NULL_VALUE : null;
      }
      if (state === "empty") {
        if (rows.length > 0) fail("cell-value", here);
        return context.childCodec.decode(shape.child, [], context.parentId, here);
      }
      if (state !== "value") return fail("cell-value", here);
      // 'value' with no rows: the field sits in the row's extras, which
      // decodeFields checks.
      return rows.length === 0
        ? null
        : context.childCodec.decode(shape.child, rows, context.parentId, here);
    }
  }
}

function sameValue(s: Source, el: BsonElement, v: BsonValue | null): boolean {
  return v !== null && v.type === el.type && sameBytes(valueOf(s, el), v.value);
}

/** Writes the cells of a slot whose field is absent from the document. */
function writeAbsent(slot: SlotModel, cells: Record<string, PgCell>): void {
  for (const column of slot.columns) cells[column] = null;
  const shape = slot.shape;
  if (shape.kind === "structured" && shape.state !== null) {
    cells[shape.state] = "missing";
  } else if (shape.kind === "children") {
    cells[shape.state] = "missing";
  }
}

function currencyOf(
  context: EncodeContext,
  rule: MoneyRule,
  scope: number,
  depth: number,
): string | null {
  if (rule.currency === null) return null;
  const el = rule.currencyFromRoot
    ? findElement(context.s, 0, 0, rule.currency)
    : findElement(context.s, scope, depth, rule.currency);
  if (el === undefined || el.type !== BSON_TYPE.string) return null;
  return stringContent(context.s, el);
}

/** Registers a money double that is not exact at its asset scale. */
function registerMoney(
  context: EncodeContext,
  rule: MoneyRule,
  el: BsonElement,
  scope: number,
  depth: number,
  path: string,
): void {
  if (el.type !== BSON_TYPE.double) return;
  // The raw bit pattern: only a bigint is sure to keep a NaN payload.
  const bits = context.s.view.getBigUint64(el.valueStart, true);
  const scale = moneyScale(rule.money, currencyOf(context, rule, scope, depth));
  const { anomaly } = moneyDouble(bits, scale);
  if (anomaly === null) return;
  context.anomalies.push({
    collection: context.collection,
    _id: context.idText,
    path,
    ...anomaly,
  });
}

/** A money text cell's derived numeric: only from a canonical plain decimal. */
function derivedNumeric(text: string, integerOnly: boolean): string | null {
  if (!CANONICAL_DECIMAL.test(text) || text === "-0") return null;
  if (integerOnly && (text.includes(".") || text.replace("-", "").length > 78)) {
    return null;
  }
  return text;
}

export interface SlotScope {
  /** The start of the document holding the slot, and its depth. */
  readonly start: number;
  readonly depth: number;
  /** Value-free path of that document: '' at the root, 'balance.3' below. */
  readonly at: string;
}

/**
 * Encodes one present element into its slot's cells. Returns false when the
 * element must go to the row's fidelity columns instead; the slot's cells
 * then hold only presence (a __t tag or a <f>_state), never a value.
 */
export function encodeSlot(
  context: EncodeContext,
  slot: SlotModel,
  el: BsonElement,
  cells: Record<string, PgCell>,
  nulls: string[],
  scope: SlotScope,
  envelope: Envelope,
): boolean {
  const s = context.s;
  const shape = slot.shape;
  const here = pathOf(scope.at, slot.name);
  writeAbsent(slot, cells);
  if (shape.kind === "structured" && shape.state !== null) {
    cells[shape.state] = null;
  }
  const isNull = el.type === BSON_TYPE.null;
  const money = slot.money;
  if (money !== null && shape.kind !== "structured" && shape.kind !== "children") {
    registerMoney(context, money, el, scope.start, scope.depth, here);
  }

  const verified = (extra: readonly string[] = []): boolean => {
    let decoded: BsonValue | null;
    try {
      decoded = decodeSlot(
        slot,
        cells,
        new Set(isNull ? [slot.name] : []),
        {
          children: new Map(),
          parentId: context.idText,
          childCodec: context.childCodec,
          id: envelope.id,
        },
        scope.at,
      );
    } catch {
      decoded = null;
    }
    if (sameValue(s, el, decoded)) return true;
    // Keep presence only: the tag (set by the caller) and the state.
    for (const column of [...extra]) delete cells[column];
    return false;
  };

  switch (shape.kind) {
    case "id": {
      const key = idTextOf(s, el);
      if (key === null) fail("id-unrepresentable", here);
      if (shape.tag !== null) cells[shape.tag] = el.type;
      cells[shape.column] = key;
      const decoded = (() => {
        try {
          return decodeSlot(
            slot,
            cells,
            new Set(),
            {
              children: new Map(),
              parentId: "",
              childCodec: context.childCodec,
              id: undefined,
            },
            scope.at,
          );
        } catch {
          return null;
        }
      })();
      if (!sameValue(s, el, decoded)) {
        // A scalar key holds one declared BSON type. An _id of another type
        // whose key text that type could hold too (a 24-hex string in an
        // ObjectId table, anything in a string table) would share a row key
        // with the _id of that text, which Mongo keeps apart: refuse it.
        if (shape.tag === null && decoded !== null && decoded.type !== el.type) {
          fail("id-ambiguous", here);
        }
        envelope.id = { type: el.type, value: s.bytes.slice(el.valueStart, el.valueEnd) };
      }
      return true;
    }
    case "scalar": {
      if (isNull) {
        nulls.push(slot.name);
        return true;
      }
      if (el.type !== shape.type) return false;
      const typed = typedCell(shape.sql, s, el);
      if (typed === null) return false;
      cells[shape.column] = typed.cell;
      const extra: string[] = [];
      if (typed.negZero) extra.push(negZeroCell(shape.column));
      if (typed.subtype !== 0) extra.push(subtypeCell(shape.column));
      if (typed.negZero) cells[negZeroCell(shape.column)] = true;
      if (typed.subtype !== 0) cells[subtypeCell(shape.column)] = typed.subtype;
      if (verified(extra)) return true;
      cells[shape.column] = null;
      return false;
    }
    case "tagged": {
      cells[shape.tag] = el.type;
      if (isNull) {
        nulls.push(slot.name);
        return true;
      }
      const text = shape.numeric ? numericText(s, el) : textOf(s, el);
      if (text === null) return false;
      cells[shape.column] = text.text;
      const extra = text.negZero ? [negZeroCell(shape.column)] : [];
      if (text.negZero) cells[negZeroCell(shape.column)] = true;
      if (verified(extra)) return true;
      cells[shape.column] = null;
      return false;
    }
    case "money-text": {
      if (shape.tag !== null) cells[shape.tag] = el.type;
      if (isNull) {
        nulls.push(slot.name);
        return true;
      }
      let text: Text | null = null;
      if (el.type === BSON_TYPE.string) {
        const content = stringContent(s, el);
        text = content === null ? null : { text: content, negZero: false };
      } else if (shape.tag !== null && NUMERIC_TYPES.has(el.type)) {
        text = numericText(s, el);
      }
      if (text === null) return false;
      cells[shape.text] = text.text;
      cells[shape.numeric] = derivedNumeric(text.text, shape.integerOnly);
      const extra = text.negZero ? [negZeroCell(shape.text)] : [];
      if (text.negZero) cells[negZeroCell(shape.text)] = true;
      if (verified(extra)) return true;
      cells[shape.text] = null;
      cells[shape.numeric] = null;
      return false;
    }
    case "structured": {
      if (isNull) {
        if (shape.state === null) nulls.push(slot.name);
        else cells[shape.state] = "null";
        return true;
      }
      const cell = encodeValueFidelity(s.bytes, el);
      if (shape.state !== null) {
        cells[shape.state] = isEmpty(el) ? "empty" : "value";
      }
      if (shape.jsonb !== null) cells[shape.jsonb] = derivedJsonb(cell);
      for (const copy of shape.copies) {
        // A copy of the slot's own value (a Mixed money leaf in a child
        // table) is registered under the value's path with its currency read
        // beside it; a subdocument's copy under its contract path, with its
        // currency read from the root document.
        const self = copy.below.length === 0;
        if (!self && el.type !== BSON_TYPE.object) continue;
        const found = self
          ? el
          : findElement(s, el.valueStart, scope.depth + 1, copy.below);
        if (found === undefined) continue;
        cells[copy.column] = numericText(s, found)?.text ?? null;
        if (self) {
          registerMoney(context, copy.rule, found, scope.start, scope.depth, here);
        } else {
          registerMoney(context, copy.rule, found, 0, 0, copy.mongoPath);
        }
      }
      if (cell.ejson === null) return false;
      cells[shape.ejson] = cell.ejson;
      if (verified()) return true;
      cells[shape.ejson] = null;
      return false;
    }
    case "children": {
      if (isNull) {
        cells[shape.state] = "null";
        return true;
      }
      cells[shape.state] = "value";
      if (el.type !== BSON_TYPE.array) return false;
      const rows = context.childCodec.encode(
        context,
        shape.child,
        el,
        scope.depth + 1,
        here,
      );
      if (rows === null) return false;
      if (rows.length === 0) cells[shape.state] = "empty";
      let decoded: BsonValue | null;
      try {
        decoded = context.childCodec.decode(shape.child, rows, context.idText, here);
      } catch {
        decoded = null;
      }
      if (!sameValue(s, el, decoded)) {
        cells[shape.state] = "value";
        return false;
      }
      context.children.push(...rows);
      return true;
    }
  }
}

const slotKeys = new WeakMap<readonly SlotModel[], Map<string, number>>();

function keysOf(slots: readonly SlotModel[]): Map<string, number> {
  let keys = slotKeys.get(slots);
  if (keys === undefined) {
    keys = new Map(slots.map((slot, index) => [byteKey(slot.nameBytes), index]));
    slotKeys.set(slots, keys);
  }
  return keys;
}

export interface FieldsResult {
  readonly extraEjson: string | null;
  /** derivedJsonb of the extras, for the parent's _extra column. */
  readonly extraJsonb: string | null;
}

/**
 * Spreads one (sub)document over `slots`, writing every slot column, the
 * _null_present list and the extras, and fills `envelope` with what the
 * columns cannot carry. A name that occurs more than once goes to the extras
 * with all its occurrences, except the first _id, which is the row key.
 */
export function encodeFields(
  context: EncodeContext,
  slots: readonly SlotModel[],
  cells: Record<string, PgCell>,
  scope: SlotScope,
  envelope: Envelope,
): FieldsResult {
  const s = context.s;
  const elements = walkDocument(s.bytes, scope.start, scope.depth);
  const names = elements.map((el) => byteKey(s.bytes, el.nameStart, el.nameEnd));
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);

  const keys = keysOf(slots);
  const claimed = new Set<number>();
  const tokens: number[] = [];
  const extras: BsonElement[] = [];
  const nulls: string[] = [];
  elements.forEach((el, position) => {
    const index = keys.get(names[position]!);
    const slot = index === undefined ? undefined : slots[index]!;
    const own =
      slot !== undefined &&
      !claimed.has(index!) &&
      (counts.get(names[position]!) === 1 || slot.shape.kind === "id");
    if (own) {
      claimed.add(index!);
      if (encodeSlot(context, slot, el, cells, nulls, scope, envelope)) {
        tokens.push(index! + 1);
        return;
      }
    }
    tokens.push(0);
    extras.push(el);
  });
  slots.forEach((slot, index) => {
    if (!claimed.has(index)) writeAbsent(slot, cells);
  });
  cells[NULL_PRESENT] = nulls;

  let extraEjson: string | null = null;
  let extraJsonb: string | null = null;
  if (extras.length > 0) {
    const cell = encodeElementsFidelity(s.bytes, extras);
    extraJsonb = derivedJsonb(cell);
    if (cell.ejson !== null) extraEjson = cell.ejson;
    else envelope.extras = cell.bson!;
  }
  // R4: the default order is the typed slots in slot order, then the extras.
  const typed = tokens.filter((token) => token !== 0).sort((a, b) => a - b);
  const expected = [...typed, ...extras.map(() => 0)];
  if (expected.some((token, index) => token !== tokens[index])) {
    envelope.order = tokens;
  }
  return { extraEjson, extraJsonb };
}

/** The extras' whole elements, from _extra_ejson or the envelope. */
export function decodeExtras(
  ejson: PgCell | undefined,
  envelope: Envelope,
  at: string,
): Uint8Array[] {
  const text = ejson ?? null;
  if (text !== null && typeof text !== "string") fail("cell-type", at);
  if (text !== null && envelope.extras !== undefined) fail("bad-envelope", at);
  try {
    if (text !== null) {
      return decodeElementsFidelity({ ejson: text, bson: null });
    }
    if (envelope.extras !== undefined) {
      return decodeElementsFidelity({ ejson: null, bson: envelope.extras });
    }
  } catch (error) {
    throw asTransformError(error, at);
  }
  return [];
}

/** The value column an explicit null leaves NULL; null when presence lives elsewhere. */
function nullTrackedColumn(slot: SlotModel): string | null {
  const shape = slot.shape;
  switch (shape.kind) {
    case "scalar":
    case "tagged":
      return shape.column;
    case "money-text":
      return shape.text;
    case "structured":
      return shape.state === null ? shape.ejson : null;
    default:
      return null;
  }
}

/**
 * The row's _null_present list. Each name must be a field whose presence the
 * list records, listed once, with its value column NULL (the invariant the D1
 * write trigger keeps); anything else is refused rather than ignored.
 */
export function nullsOf(
  slots: readonly SlotModel[],
  cells: Readonly<Record<string, PgCell>>,
  at: string,
): ReadonlySet<string> {
  const here = pathOf(at, NULL_PRESENT);
  const present = cells[NULL_PRESENT] ?? [];
  if (!Array.isArray(present)) fail("cell-type", here);
  const nulls = new Set<string>();
  for (const name of present as readonly unknown[]) {
    if (typeof name !== "string") fail("cell-type", here);
    const slot = slots.find((candidate) => candidate.name === name);
    const column = slot === undefined ? null : nullTrackedColumn(slot);
    if (column === null || nulls.has(name) || (cells[column] ?? null) !== null) {
      fail("null-present", here);
    }
    nulls.add(name);
  }
  return nulls;
}

/**
 * Whether a slot's presence cells say its element sits in the row's extras:
 * a type tag, or a <f>_state of 'empty' or 'value', with no value in the
 * slot's own cells. toPg leaves exactly that when it routes the element to
 * fidelity.
 */
function presentInExtras(
  slot: SlotModel,
  cells: Readonly<Record<string, PgCell>>,
  nulls: ReadonlySet<string>,
  context: DecodeContext,
): boolean {
  const shape = slot.shape;
  const isSet = (column: string) => (cells[column] ?? null) !== null;
  switch (shape.kind) {
    case "tagged":
      return isSet(shape.tag) && !isSet(shape.column) && !nulls.has(slot.name);
    case "money-text":
      return (
        shape.tag !== null &&
        isSet(shape.tag) &&
        !isSet(shape.text) &&
        !nulls.has(slot.name)
      );
    case "structured": {
      const state = shape.state === null ? null : cells[shape.state];
      return (state === "empty" || state === "value") && !isSet(shape.ejson);
    }
    case "children":
      return (
        cells[shape.state] === "value" &&
        (context.children.get(shape.child.table) ?? []).length === 0
      );
    default:
      return false;
  }
}

/**
 * Every element sits in one place. toPg claims a slot only for a name stored
 * once (and for the first _id), so a slot that holds a value has no extra of
 * its name beside it, except later _id occurrences beside the key, and a slot
 * whose presence cells point at the extras has exactly one there. Anything
 * else would drop a value or write a name twice: refused, not repaired.
 */
function checkExtras(
  slots: readonly SlotModel[],
  cells: Readonly<Record<string, PgCell>>,
  nulls: ReadonlySet<string>,
  typed: readonly (Uint8Array | null)[],
  extras: readonly Uint8Array[],
  context: DecodeContext,
  at: string,
): void {
  const counts = new Map<string, number>();
  for (const extra of extras) {
    // A whole element: its type byte, then its name up to the NUL.
    const name = byteKey(extra, 1, extra.indexOf(0x00, 1));
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  slots.forEach((slot, index) => {
    const count = counts.get(byteKey(slot.nameBytes)) ?? 0;
    const holdsValue = typed[index] !== null;
    if (
      (holdsValue && count > 0 && slot.shape.kind !== "id") ||
      (!holdsValue && count !== 1 && presentInExtras(slot, cells, nulls, context))
    ) {
      fail("presence-mismatch", pathOf(at, slot.name));
    }
  });
}

/** The document's elements, in stored order, from its slot cells and extras. */
export function decodeFields(
  slots: readonly SlotModel[],
  cells: Readonly<Record<string, PgCell>>,
  extras: readonly Uint8Array[],
  order: readonly number[] | undefined,
  context: DecodeContext,
  at: string,
): Uint8Array[] {
  const nulls = nullsOf(slots, cells, at);
  const typed = slots.map((slot) => {
    const value = decodeSlot(slot, cells, nulls, context, at);
    return value === null
      ? null
      : elementBytes(value.type, slot.nameBytes, value.value);
  });
  checkExtras(slots, cells, nulls, typed, extras, context, at);
  if (order === undefined) {
    return [...typed.filter((el): el is Uint8Array => el !== null), ...extras];
  }
  const out: Uint8Array[] = [];
  const used = new Set<number>();
  let next = 0;
  for (const token of order) {
    if (token === 0) {
      const extra = extras[next];
      if (extra === undefined) fail("order-mismatch", at);
      out.push(extra);
      next += 1;
      continue;
    }
    const el = typed[token - 1];
    if (el === undefined || el === null || used.has(token)) {
      fail("order-mismatch", at);
    }
    used.add(token);
    out.push(el);
  }
  const typedCount = typed.filter((el) => el !== null).length;
  if (next !== extras.length || used.size !== typedCount) {
    fail("order-mismatch", at);
  }
  return out;
}
