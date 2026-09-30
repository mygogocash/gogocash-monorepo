// Hand-rolled BSON bytes for the relation v1 fixtures.
//
// The bson serializer cannot produce most of what these specs need: it writes
// a bare 5 as Int32 (so no Double 5.0), refuses NUL in names and patterns, and
// a JS object cannot hold two keys with the same name. Everything here is
// built byte by byte instead. Names are 7-bit ASCII strings or raw byte
// arrays, so duplicate, invalid-UTF-8 and NUL-bearing names are all possible.
//
// Payload bytes are synthetic and low-entropy on purpose: check:hidden-code
// and gitleaks scan this file too.

type Bytes = readonly number[] | Uint8Array;
type Name = string | Bytes;

const TYPE = {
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

/** 7-bit ASCII only: anything else must be spelled as raw bytes. */
export function ascii(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code > 0x7f) throw new Error(`fixture text must be ASCII (index ${i})`);
    out.push(code);
  }
  return out;
}

function concat(...parts: Bytes[]): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function nameBytes(name: Name): Bytes {
  return typeof name === "string" ? ascii(name) : name;
}

function int32Bytes(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, value, true);
  return out;
}

function int64Bytes(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, value, true);
  return out;
}

function lengthPrefixedString(value: string | Bytes): Uint8Array {
  const body = typeof value === "string" ? ascii(value) : value;
  return concat(int32Bytes(body.length + 1), body, [0]);
}

/** One element: type byte, name, NUL, value bytes. Nothing is validated. */
export function element(
  type: number,
  name: Name,
  value: Bytes = [],
): Uint8Array {
  return concat([type], nameBytes(name), [0], value);
}

/** A document: int32 total length, elements, 0x00 terminator. */
export function doc(...elements: Uint8Array[]): Uint8Array {
  const body = concat(...elements);
  return concat(int32Bytes(body.length + 5), body, [0]);
}

export const double = (name: Name, value: number): Uint8Array => {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value, true);
  return element(TYPE.double, name, bytes);
};

/** A double from its IEEE-754 bit pattern, for NaN payloads. */
export const doubleBits = (name: Name, bits: bigint): Uint8Array => {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, bits, true);
  return element(TYPE.double, name, bytes);
};

export const int32 = (name: Name, value: number): Uint8Array =>
  element(TYPE.int, name, int32Bytes(value));

export const int64 = (name: Name, value: bigint): Uint8Array =>
  element(TYPE.long, name, int64Bytes(value));

export const str = (name: Name, value: string | Bytes): Uint8Array =>
  element(TYPE.string, name, lengthPrefixedString(value));

export const symbol = (name: Name, value: string | Bytes): Uint8Array =>
  element(TYPE.symbol, name, lengthPrefixedString(value));

export const code = (name: Name, value: string | Bytes): Uint8Array =>
  element(TYPE.javascript, name, lengthPrefixedString(value));

export const codeWithScope = (
  name: Name,
  source: string,
  scope: Uint8Array,
): Uint8Array => {
  const body = concat(lengthPrefixedString(source), scope);
  return element(
    TYPE.javascriptWithScope,
    name,
    concat(int32Bytes(body.length + 4), body),
  );
};

export const binary = (name: Name, subtype: number, bytes: Bytes): Uint8Array =>
  element(
    TYPE.binData,
    name,
    concat(int32Bytes(bytes.length), [subtype], bytes),
  );

export const regex = (
  name: Name,
  pattern: string | Bytes,
  flags: string,
): Uint8Array =>
  element(
    TYPE.regex,
    name,
    concat(
      typeof pattern === "string" ? ascii(pattern) : pattern,
      [0],
      ascii(flags),
      [0],
    ),
  );

export const objectId = (name: Name, bytes: Bytes): Uint8Array =>
  element(TYPE.objectId, name, bytes);

export const dbPointer = (
  name: Name,
  namespace: string,
  id: Bytes,
): Uint8Array =>
  element(TYPE.dbPointer, name, concat(lengthPrefixedString(namespace), id));

export const decimal128 = (name: Name, bytes: Bytes): Uint8Array =>
  element(TYPE.decimal, name, bytes);

export const date = (name: Name, millis: bigint): Uint8Array =>
  element(TYPE.date, name, int64Bytes(millis));

export const timestamp = (name: Name, value: bigint): Uint8Array =>
  element(TYPE.timestamp, name, int64Bytes(value));

export const bool = (name: Name, byte: number): Uint8Array =>
  element(TYPE.bool, name, [byte]);

export const nul = (name: Name): Uint8Array => element(TYPE.null, name);

export const undef = (name: Name): Uint8Array => element(TYPE.undefined, name);

export const minKey = (name: Name): Uint8Array => element(TYPE.minKey, name);

export const maxKey = (name: Name): Uint8Array => element(TYPE.maxKey, name);

export const sub = (name: Name, ...elements: Uint8Array[]): Uint8Array =>
  element(TYPE.object, name, doc(...elements));

/** Items are named '0', '1', ... as BSON arrays require. */
export const arr = (
  name: Name,
  ...items: ((index: string) => Uint8Array)[]
): Uint8Array =>
  element(
    TYPE.array,
    name,
    doc(...items.map((item, index) => item(String(index)))),
  );

/** Overwrite `bytes.length` bytes at `offset` of a copy: for malformed fixtures. */
export function patch(
  source: Uint8Array,
  offset: number,
  bytes: Bytes,
): Uint8Array {
  const out = Uint8Array.from(source);
  out.set(bytes, offset);
  return out;
}

/** Write an int32 LE at `offset` of a copy: for malformed length prefixes. */
export function patchInt32(
  source: Uint8Array,
  offset: number,
  value: number,
): Uint8Array {
  return patch(source, offset, int32Bytes(value));
}

export { concat };
