// Order-preserving BSON element walker for relation v1 (ADR-0001).
//
// It reads raw bytes only: no bson import, no decoder, no Buffer. Names and
// strings are located, never decoded, so duplicate names, invalid UTF-8 and
// interior NUL bytes survive exactly as stored. Every length prefix and
// terminator is checked here, against the enclosing document: bson's
// experimental onDemand parser validates less (it never checks a string's
// terminator, and measures lengths against the whole document rather than the
// bytes left), so it serves as a test oracle and never as the integrity check.

/** BSON type bytes, named with the Mongo `$type` aliases. */
export const BSON_TYPE = {
  double: 0x01,
  string: 0x02,
  object: 0x03,
  array: 0x04,
  binData: 0x05,
  undefined: 0x06,
  objectId: 0x07,
  bool: 0x08,
  date: 0x09,
  null: 0x0a,
  regex: 0x0b,
  dbPointer: 0x0c,
  javascript: 0x0d,
  symbol: 0x0e,
  javascriptWithScope: 0x0f,
  int: 0x10,
  timestamp: 0x11,
  long: 0x12,
  decimal: 0x13,
  minKey: 0xff,
  maxKey: 0x7f,
} as const;

/** Nesting below the root document; deeper input is rejected, not walked. */
export const MAX_DEPTH = 256;

export type BsonWalkErrorCode =
  /** Fewer bytes than the document's own length prefix says. */
  | "truncated"
  /** A document, binary or code-with-scope length prefix that cannot be right. */
  | "bad-length"
  | "missing-terminator"
  /** A 0x00 type byte before the document's last byte. */
  | "early-terminator"
  | "unknown-type"
  | "name-not-terminated"
  | "bad-string-length"
  | "string-not-terminated"
  | "bad-boolean"
  /** A value that runs past the end of its enclosing document. */
  | "value-overflow"
  /** Bytes after the top-level document. */
  | "trailing-bytes"
  | "depth-exceeded";

/**
 * One element, as byte offsets into the walked buffer. The name is
 * `[nameStart, nameEnd)` with its NUL at `nameEnd`; the value is
 * `[valueStart, valueEnd)`, which for a string includes its int32 length and
 * NUL, and for an object or array is the whole embedded document.
 */
export interface BsonElement {
  readonly type: number;
  readonly nameStart: number;
  readonly nameEnd: number;
  readonly valueStart: number;
  readonly valueEnd: number;
}

/** The message carries the code and a byte offset only, never input bytes. */
export class BsonWalkError extends Error {
  // Plain fields, not parameter properties, so Node's type stripping can run
  // this file directly (the archive CLI imports it).
  readonly code: BsonWalkErrorCode;
  readonly offset: number;

  constructor(code: BsonWalkErrorCode, offset: number) {
    super(`${code} at ${offset}`);
    this.name = "BsonWalkError";
    this.code = code;
    this.offset = offset;
  }
}

const FIXED_SIZE: Readonly<Record<number, number>> = {
  [BSON_TYPE.double]: 8,
  [BSON_TYPE.long]: 8,
  [BSON_TYPE.date]: 8,
  [BSON_TYPE.timestamp]: 8,
  [BSON_TYPE.int]: 4,
  [BSON_TYPE.objectId]: 12,
  [BSON_TYPE.decimal]: 16,
  [BSON_TYPE.bool]: 1,
  [BSON_TYPE.null]: 0,
  [BSON_TYPE.undefined]: 0,
  [BSON_TYPE.minKey]: 0,
  [BSON_TYPE.maxKey]: 0,
};

function readInt32(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset]! |
    (bytes[offset + 1]! << 8) |
    (bytes[offset + 2]! << 16) |
    (bytes[offset + 3]! << 24)
  );
}

/** An int32 prefix at `offset`, which must end at or before `limit`. */
function lengthPrefix(
  bytes: Uint8Array,
  offset: number,
  limit: number,
): number {
  if (offset + 4 > limit) throw new BsonWalkError("value-overflow", offset);
  return readInt32(bytes, offset);
}

/** A BSON string (int32 length, bytes, NUL) at `offset`; returns its end. */
function stringEnd(bytes: Uint8Array, offset: number, limit: number): number {
  const length = lengthPrefix(bytes, offset, limit);
  if (length < 1) throw new BsonWalkError("bad-string-length", offset);
  const end = offset + 4 + length;
  if (end > limit) throw new BsonWalkError("value-overflow", offset);
  if (bytes[end - 1] !== 0x00)
    throw new BsonWalkError("string-not-terminated", end - 1);
  return end;
}

/** A cstring at `offset` whose NUL must sit before `limit`; returns its end. */
function cstringEnd(bytes: Uint8Array, offset: number, limit: number): number {
  let cursor = offset;
  while (cursor < limit && bytes[cursor] !== 0x00) cursor += 1;
  if (cursor >= limit) throw new BsonWalkError("string-not-terminated", offset);
  return cursor + 1;
}

/** Where a code-with-scope element's scope document starts. */
function scopeStart(bytes: Uint8Array, el: BsonElement): number {
  return el.valueStart + 8 + readInt32(bytes, el.valueStart + 4);
}

/**
 * The elements of the document at `start`, in stored order, one level deep.
 * Embedded documents are bounds-checked here but not entered: pass
 * `el.valueStart` and `depth + 1` to walk one.
 */
export function walkDocument(
  bytes: Uint8Array,
  start = 0,
  depth = 0,
): BsonElement[] {
  if (depth > MAX_DEPTH) throw new BsonWalkError("depth-exceeded", start);
  if (bytes.length - start < 5) throw new BsonWalkError("truncated", start);
  const size = readInt32(bytes, start);
  if (size < 5) throw new BsonWalkError("bad-length", start);
  if (size > bytes.length - start) throw new BsonWalkError("truncated", start);
  // Every value must end at or before the terminator, so `offset` never leaves
  // the document and each element is bounded by this one, not the buffer.
  const last = start + size - 1;
  if (bytes[last] !== 0x00) throw new BsonWalkError("missing-terminator", last);

  const elements: BsonElement[] = [];
  let offset = start + 4;
  for (;;) {
    const type = bytes[offset]!;
    if (type === 0x00) {
      if (offset !== last) throw new BsonWalkError("early-terminator", offset);
      return elements;
    }
    const nameStart = offset + 1;
    let nameEnd = nameStart;
    while (nameEnd < last && bytes[nameEnd] !== 0x00) nameEnd += 1;
    if (nameEnd >= last)
      throw new BsonWalkError("name-not-terminated", nameStart);
    const valueStart = nameEnd + 1;
    const valueEnd = valueEndOf(bytes, type, offset, valueStart, last);
    elements.push({ type, nameStart, nameEnd, valueStart, valueEnd });
    offset = valueEnd;
  }
}

function valueEndOf(
  bytes: Uint8Array,
  type: number,
  typeOffset: number,
  valueStart: number,
  limit: number,
): number {
  const fixed = FIXED_SIZE[type];
  if (fixed !== undefined) {
    const end = valueStart + fixed;
    if (end > limit) throw new BsonWalkError("value-overflow", valueStart);
    if (type === BSON_TYPE.bool && bytes[valueStart]! > 1) {
      throw new BsonWalkError("bad-boolean", valueStart);
    }
    return end;
  }
  switch (type) {
    case BSON_TYPE.string:
    case BSON_TYPE.javascript:
    case BSON_TYPE.symbol:
      return stringEnd(bytes, valueStart, limit);
    case BSON_TYPE.object:
    case BSON_TYPE.array: {
      const size = lengthPrefix(bytes, valueStart, limit);
      if (size < 5) throw new BsonWalkError("bad-length", valueStart);
      const end = valueStart + size;
      if (end > limit) throw new BsonWalkError("value-overflow", valueStart);
      return end;
    }
    case BSON_TYPE.binData: {
      const size = lengthPrefix(bytes, valueStart, limit);
      if (size < 0) throw new BsonWalkError("bad-length", valueStart);
      // int32 length, subtype byte, payload. Subtype 2's inner length is part
      // of the payload and is compared as bytes, not interpreted.
      const end = valueStart + 5 + size;
      if (end > limit) throw new BsonWalkError("value-overflow", valueStart);
      return end;
    }
    case BSON_TYPE.regex:
      return cstringEnd(bytes, cstringEnd(bytes, valueStart, limit), limit);
    case BSON_TYPE.dbPointer: {
      const end = stringEnd(bytes, valueStart, limit) + 12;
      if (end > limit) throw new BsonWalkError("value-overflow", valueStart);
      return end;
    }
    case BSON_TYPE.javascriptWithScope: {
      // int32 total, then a string, then the scope document, filling the total
      // exactly.
      const total = lengthPrefix(bytes, valueStart, limit);
      if (total < 14) throw new BsonWalkError("bad-length", valueStart);
      const end = valueStart + total;
      if (end > limit) throw new BsonWalkError("value-overflow", valueStart);
      const scope = stringEnd(bytes, valueStart + 4, end);
      if (lengthPrefix(bytes, scope, end) !== end - scope) {
        throw new BsonWalkError("bad-length", scope);
      }
      return end;
    }
    default:
      throw new BsonWalkError("unknown-type", typeOffset);
  }
}

function validateAt(bytes: Uint8Array, start: number, depth: number): void {
  for (const el of walkDocument(bytes, start, depth)) {
    if (el.type === BSON_TYPE.object || el.type === BSON_TYPE.array) {
      validateAt(bytes, el.valueStart, depth + 1);
    } else if (el.type === BSON_TYPE.javascriptWithScope) {
      validateAt(bytes, scopeStart(bytes, el), depth + 1);
    }
  }
}

/**
 * Throws a BsonWalkError unless `bytes` is exactly one well-formed document,
 * checked at every depth: embedded documents, arrays and code-with-scope
 * scopes included.
 */
export function validateDocument(bytes: Uint8Array): void {
  validateAt(bytes, 0, 0);
  const size = readInt32(bytes, 0);
  if (size !== bytes.length) throw new BsonWalkError("trailing-bytes", size);
}
