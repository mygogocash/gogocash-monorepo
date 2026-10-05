// The exact $v:2 oplog diff applier (#3017 K13).
//
// An update entry whose `o` is {$v: 2, diff: {...}} carries a delta, not the
// document: replaying it needs the pre-image. This module rebuilds the
// post-image from raw bytes, exactly as mongod 8.0.28 applies the entry
// during oplog application (src/mongo/db/update/document_diff_applier.cpp,
// applyDiff with the existence checks on, which oplog application uses for
// every collection that is not time-series):
//   - a document diff has sections d (delete), u (update), i (insert) and
//     s<name> (sub-diff), in that order, each at most once and every s last;
//   - the pre-image's fields are copied in order: a deleted field is dropped,
//     an updated one is replaced in place, an inserted one is dropped here and
//     appended after the copied fields in insert order (so a reordering
//     pipeline update moves it to the end), and a sub-diff is applied in place;
//   - an array diff is {a: true, l?, u<idx>?, s<idx>?}: the elements below the
//     new length l are kept, u<idx> replaces or appends an element, s<idx>
//     applies a sub-diff to one, and a gap up to the last index or l is padded
//     with null. Every element of a diffed array is written under its
//     canonical index name, as BSONArrayBuilder writes it.
// The result is then what UpdateStage stores (db/exec/update_stage.cpp and
// db/update/object_replace_executor.cpp): a post-image without a top-level
// _id keeps the pre-image's _id fields in front, and the first _id is moved
// to the front (update::ensureIdFieldIsFirst). The entry is logged before
// that move, so a pipeline update that reorders _id logs a diff, or a
// replacement `o`, whose _id is not first; idFirst() gives a replacement's
// stored form.
// The applier fails closed. mongod's applier tolerates a diff that does not
// fit its pre-image (a delete or sub-diff of a missing field is skipped, a
// sub-diff over another type or past an array's end writes null, an update of
// a missing field is appended), because a re-applied entry converges once
// later entries are applied. With the exact pre-image none of these occurs,
// so each one, an unknown or misordered section, a binary (BSONColumn)
// section, a diff at a name the pre-image repeats and a post-image past
// 16 MiB is refused with a V2DeltaError. The message is the code alone:
// never a name, a value or an offset.

import {
  BSON_TYPE,
  BsonWalkError,
  validateDocument,
  walkDocument,
  type BsonElement,
} from "../bson-walk.ts";

export type V2DeltaErrorCode =
  /** The pre-image or `o` is not well-formed BSON. */
  | "malformed"
  /** `o` is not exactly {$v: Int32 2, diff: {...}}. */
  | "not-delta"
  | "empty-diff"
  /** A section name the format does not have, out of order or repeated. */
  | "unknown-section"
  /** A section or sub-diff that is not a document, or a delete not false. */
  | "bad-section"
  | "binary-section"
  /** One field named twice across a diff's sections. */
  | "duplicate-field"
  | "bad-array-diff"
  /** A delete, update or sub-diff of a field the pre-image lacks. */
  | "missing-field"
  /** A sub-diff over a value that is not a document or array to match. */
  | "type-mismatch"
  /** An array sub-diff past the end of the pre-image's array. */
  | "index-out-of-range"
  /** A diff at a field name the pre-image holds more than once. */
  | "duplicate-name"
  | "too-large";

/** A delta the applier cannot replay exactly. The message is the code alone. */
export class V2DeltaError extends Error {
  readonly code: V2DeltaErrorCode;

  constructor(code: V2DeltaErrorCode) {
    super(code);
    this.name = "V2DeltaError";
    this.code = code;
  }
}

/** BSONObjMaxUserSize: no stored document, so no real post-image, is larger. */
const MAX_POST_IMAGE_BYTES = 16 * 1024 * 1024;
/** 'l' is an Int32, so no index of a real diff is larger. */
const MAX_INDEX = 0x7fff_ffff;
/** The smallest array element: type byte, a one-digit name and its NUL. */
const MIN_ELEMENT_BYTES = 3;

const CHAR = {
  a: 0x61,
  b: 0x62,
  d: 0x64,
  i: 0x69,
  l: 0x6c,
  s: 0x73,
  u: 0x75,
  zero: 0x30,
  nine: 0x39,
} as const;
const encoder = new TextEncoder();
const NAME_V = encoder.encode("$v");
const NAME_DIFF = encoder.encode("diff");
const NAME_ID = encoder.encode("_id");

/** The order of a document diff's sections; every sub-diff comes last. */
const SECTION_RANK = { d: 1, u: 2, i: 3, b: 4, s: 5 } as const;

type Diff = DocumentDiff | ArrayDiff;

/** A document diff, read whole before it is applied. */
interface DocumentDiff {
  readonly kind: "document";
  /** Field name (one char per byte) to its modification. */
  readonly fields: ReadonlyMap<string, FieldModification>;
  /** The i section's elements, in diff order. */
  readonly inserts: readonly BsonElement[];
}

type FieldModification =
  | { readonly kind: "delete" }
  | { readonly kind: "update"; readonly el: BsonElement }
  | { readonly kind: "insert" }
  | { readonly kind: "sub"; readonly diff: Diff };

interface ArrayDiff {
  readonly kind: "array";
  /** The new length from 'l', or null when the diff has none. */
  readonly newSize: number | null;
  /** Strictly increasing indexes, each below newSize when there is one. */
  readonly entries: readonly ArrayEntry[];
}

type ArrayEntry =
  | { readonly index: number; readonly update: BsonElement }
  | { readonly index: number; readonly sub: Diff };

function nameIs(bytes: Uint8Array, el: BsonElement, name: Uint8Array): boolean {
  if (el.nameEnd - el.nameStart !== name.length) return false;
  for (let k = 0; k < name.length; k += 1) {
    if (bytes[el.nameStart + k] !== name[k]) return false;
  }
  return true;
}

/** A lossless map key for name bytes: one UTF-16 unit per byte, never decoded. */
function nameKey(bytes: Uint8Array, start: number, end: number): string {
  let key = "";
  for (let k = start; k < end; k += 4096) {
    key += String.fromCharCode(...bytes.subarray(k, Math.min(end, k + 4096)));
  }
  return key;
}

function readInt32(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset]! |
    (bytes[offset + 1]! << 8) |
    (bytes[offset + 2]! << 16) |
    (bytes[offset + 3]! << 24)
  );
}

/** A canonical decimal index (no sign, no leading zero) up to MAX_INDEX. */
function indexOf(bytes: Uint8Array, start: number, end: number): number | null {
  if (end <= start || end - start > 10) return null;
  if (bytes[start] === CHAR.zero && end - start > 1) return null;
  let value = 0;
  for (let k = start; k < end; k += 1) {
    const byte = bytes[k]!;
    if (byte < CHAR.zero || byte > CHAR.nine) return null;
    value = value * 10 + (byte - CHAR.zero);
  }
  return value <= MAX_INDEX ? value : null;
}

/** The section a document diff's element opens, by its exact name. */
function sectionOf(
  o: Uint8Array,
  el: BsonElement,
): keyof typeof SECTION_RANK | null {
  const length = el.nameEnd - el.nameStart;
  if (length === 0) return null;
  const first = o[el.nameStart];
  if (first === CHAR.s) return "s";
  if (length !== 1) return null;
  if (first === CHAR.d) return "d";
  if (first === CHAR.u) return "u";
  if (first === CHAR.i) return "i";
  if (first === CHAR.b) return "b";
  return null;
}

function readDocumentDiff(
  o: Uint8Array,
  sections: readonly BsonElement[],
  depth: number,
): DocumentDiff {
  const fields = new Map<string, FieldModification>();
  const inserts: BsonElement[] = [];
  const add = (key: string, modification: FieldModification) => {
    if (fields.has(key)) throw new V2DeltaError("duplicate-field");
    fields.set(key, modification);
  };
  let rank = 0;
  for (const section of sections) {
    const name = sectionOf(o, section);
    if (name === null) throw new V2DeltaError("unknown-section");
    const next = SECTION_RANK[name];
    if (next < rank || (next === rank && name !== "s")) {
      throw new V2DeltaError("unknown-section");
    }
    rank = next;
    if (section.type !== BSON_TYPE.object)
      throw new V2DeltaError("bad-section");
    if (name === "b") throw new V2DeltaError("binary-section");
    if (name === "s") {
      add(nameKey(o, section.nameStart + 1, section.nameEnd), {
        kind: "sub",
        diff: readSubDiff(o, section.valueStart, depth + 1),
      });
      continue;
    }
    for (const el of walkDocument(o, section.valueStart, depth + 1)) {
      const key = nameKey(o, el.nameStart, el.nameEnd);
      if (name === "d") {
        if (el.type !== BSON_TYPE.bool || o[el.valueStart] !== 0) {
          throw new V2DeltaError("bad-section");
        }
        add(key, { kind: "delete" });
      } else if (name === "u") {
        add(key, { kind: "update", el });
      } else {
        add(key, { kind: "insert" });
        inserts.push(el);
      }
    }
  }
  return { kind: "document", fields, inserts };
}

function readArrayDiff(
  o: Uint8Array,
  elements: readonly BsonElement[],
  depth: number,
): ArrayDiff {
  const header = elements[0]!;
  if (header.type !== BSON_TYPE.bool || o[header.valueStart] !== 1) {
    throw new V2DeltaError("bad-array-diff");
  }
  let at = 1;
  let newSize: number | null = null;
  const resize = elements[1];
  if (
    resize !== undefined &&
    resize.nameEnd - resize.nameStart === 1 &&
    o[resize.nameStart] === CHAR.l
  ) {
    if (resize.type !== BSON_TYPE.int) throw new V2DeltaError("bad-array-diff");
    newSize = readInt32(o, resize.valueStart);
    if (newSize < 0) throw new V2DeltaError("bad-array-diff");
    at = 2;
  }
  const entries: ArrayEntry[] = [];
  let last = -1;
  for (; at < elements.length; at += 1) {
    const el = elements[at]!;
    const index = indexOf(o, el.nameStart + 1, el.nameEnd);
    if (
      index === null ||
      index <= last ||
      (newSize !== null && index >= newSize)
    ) {
      throw new V2DeltaError("bad-array-diff");
    }
    const tag = o[el.nameStart];
    if (tag === CHAR.u) {
      entries.push({ index, update: el });
    } else if (tag === CHAR.s && el.type === BSON_TYPE.object) {
      entries.push({ index, sub: readSubDiff(o, el.valueStart, depth + 1) });
    } else {
      throw new V2DeltaError("bad-array-diff");
    }
    last = index;
  }
  if (newSize === null && entries.length === 0) {
    throw new V2DeltaError("bad-array-diff");
  }
  return { kind: "array", newSize, entries };
}

/** A sub-diff is an array diff when its first name is exactly 'a'. */
function readSubDiff(o: Uint8Array, start: number, depth: number): Diff {
  const elements = walkDocument(o, start, depth);
  const first = elements[0];
  if (first === undefined) throw new V2DeltaError("empty-diff");
  if (first.nameEnd - first.nameStart === 1 && o[first.nameStart] === CHAR.a) {
    return readArrayDiff(o, elements, depth);
  }
  return readDocumentDiff(o, elements, depth);
}

/** The post-image under construction, refused once it would pass 16 MiB. */
class Writer {
  private buffer = new Uint8Array(1024);
  private length = 0;

  get size(): number {
    return this.length;
  }

  private reserve(bytes: number): void {
    const needed = this.length + bytes;
    if (needed > MAX_POST_IMAGE_BYTES) throw new V2DeltaError("too-large");
    if (needed <= this.buffer.length) return;
    let capacity = this.buffer.length * 2;
    while (capacity < needed) capacity *= 2;
    const grown = new Uint8Array(Math.min(capacity, MAX_POST_IMAGE_BYTES));
    grown.set(this.buffer.subarray(0, this.length));
    this.buffer = grown;
  }

  byte(value: number): void {
    this.reserve(1);
    this.buffer[this.length] = value;
    this.length += 1;
  }

  copy(source: Uint8Array, start: number, end: number): void {
    this.reserve(end - start);
    this.buffer.set(source.subarray(start, end), this.length);
    this.length += end - start;
  }

  /** An array index as its name: ASCII digits, then NUL. */
  indexName(index: number): void {
    const digits = String(index);
    this.reserve(digits.length + 1);
    for (let k = 0; k < digits.length; k += 1) {
      this.buffer[this.length + k] = digits.charCodeAt(k);
    }
    this.buffer[this.length + digits.length] = 0x00;
    this.length += digits.length + 1;
  }

  /** Opens an embedded document; close() writes its terminator and length. */
  open(): number {
    const at = this.length;
    this.reserve(4);
    this.length += 4;
    return at;
  }

  close(at: number): void {
    this.byte(0x00);
    new DataView(this.buffer.buffer).setInt32(at, this.length - at, true);
  }

  result(): Uint8Array {
    return this.buffer.slice(0, this.length);
  }
}

function applyDiff(
  w: Writer,
  pre: Uint8Array,
  o: Uint8Array,
  value: BsonElement,
  diff: Diff,
  depth: number,
): void {
  const expected =
    diff.kind === "document" ? BSON_TYPE.object : BSON_TYPE.array;
  if (value.type !== expected) throw new V2DeltaError("type-mismatch");
  if (diff.kind === "document") {
    applyDocument(w, pre, o, value.valueStart, diff, depth);
  } else {
    applyArray(w, pre, o, value.valueStart, diff, depth);
  }
}

function applyDocument(
  w: Writer,
  pre: Uint8Array,
  o: Uint8Array,
  start: number,
  diff: DocumentDiff,
  depth: number,
): void {
  const at = w.open();
  const seen = new Set<string>();
  for (const el of walkDocument(pre, start, depth)) {
    const key = nameKey(pre, el.nameStart, el.nameEnd);
    const modification = diff.fields.get(key);
    if (modification === undefined) {
      w.copy(pre, el.nameStart - 1, el.valueEnd);
      continue;
    }
    if (seen.has(key)) throw new V2DeltaError("duplicate-name");
    seen.add(key);
    switch (modification.kind) {
      case "delete":
      case "insert":
        break;
      case "update":
        w.copy(o, modification.el.nameStart - 1, modification.el.valueEnd);
        break;
      case "sub":
        // The type byte and name stay; the value is rebuilt.
        w.copy(pre, el.nameStart - 1, el.nameEnd + 1);
        applyDiff(w, pre, o, el, modification.diff, depth + 1);
        break;
    }
  }
  for (const [key, modification] of diff.fields) {
    if (modification.kind !== "insert" && !seen.has(key)) {
      throw new V2DeltaError("missing-field");
    }
  }
  for (const el of diff.inserts) w.copy(o, el.nameStart - 1, el.valueEnd);
  w.close(at);
}

function applyArray(
  w: Writer,
  pre: Uint8Array,
  o: Uint8Array,
  start: number,
  diff: ArrayDiff,
  depth: number,
): void {
  const at = w.open();
  const elements = walkDocument(pre, start, depth);
  const { newSize, entries } = diff;
  const kept =
    newSize === null ? elements.length : Math.min(elements.length, newSize);
  const lastEntry = entries[entries.length - 1];
  const end =
    newSize ??
    Math.max(kept, lastEntry === undefined ? 0 : lastEntry.index + 1);
  if (w.size + (end - kept) * MIN_ELEMENT_BYTES > MAX_POST_IMAGE_BYTES) {
    throw new V2DeltaError("too-large");
  }
  let next = 0;
  for (let index = 0; index < end; index += 1) {
    const entry = entries[next];
    const el = index < kept ? elements[index]! : null;
    if (entry === undefined || entry.index !== index) {
      // Kept as it is but renamed, or a gap padded with null.
      w.byte(el === null ? BSON_TYPE.null : el.type);
      w.indexName(index);
      if (el !== null) w.copy(pre, el.valueStart, el.valueEnd);
      continue;
    }
    next += 1;
    if ("update" in entry) {
      w.byte(o[entry.update.nameStart - 1]!);
      w.indexName(index);
      w.copy(o, entry.update.valueStart, entry.update.valueEnd);
    } else {
      if (el === null) throw new V2DeltaError("index-out-of-range");
      w.byte(el.type);
      w.indexName(index);
      applyDiff(w, pre, o, el, entry.sub, depth + 1);
    }
  }
  w.close(at);
}

/**
 * The post-image of `pre` after the $v:2 update entry whose `o` is `o`, as
 * a new buffer; neither input is written. Throws a V2DeltaError when the
 * delta cannot be replayed exactly.
 */
export function applyV2Delta(pre: Uint8Array, o: Uint8Array): Uint8Array {
  try {
    validateDocument(pre);
    validateDocument(o);
  } catch (error) {
    if (error instanceof BsonWalkError) throw new V2DeltaError("malformed");
    throw error;
  }
  const top = walkDocument(o);
  const version = top[0];
  const body = top[1];
  if (
    top.length !== 2 ||
    version === undefined ||
    body === undefined ||
    !nameIs(o, version, NAME_V) ||
    version.type !== BSON_TYPE.int ||
    readInt32(o, version.valueStart) !== 2 ||
    !nameIs(o, body, NAME_DIFF) ||
    body.type !== BSON_TYPE.object
  ) {
    throw new V2DeltaError("not-delta");
  }
  const sections = walkDocument(o, body.valueStart, 1);
  if (sections.length === 0) throw new V2DeltaError("empty-diff");
  const diff = readDocumentDiff(o, sections, 1);
  const w = new Writer();
  applyDocument(w, pre, o, 0, diff, 0);
  const post = w.result();
  if (walkDocument(post).some((el) => nameIs(post, el, NAME_ID))) {
    return idFirst(post)!;
  }
  // ObjectReplaceExecutor keeps every _id field of the pre-image, in front.
  const ids = walkDocument(pre).filter((el) => nameIs(pre, el, NAME_ID));
  const kept = new Writer();
  const at = kept.open();
  for (const el of ids) kept.copy(pre, el.nameStart - 1, el.valueEnd);
  kept.copy(post, 4, post.length - 1);
  kept.close(at);
  return kept.result();
}

/**
 * `doc` as UpdateStage stores it: its first top-level _id moved to the
 * front, every other field in order (a new buffer, or `doc` itself when the
 * _id is already first). Null when `doc` has no top-level _id. `doc` must be
 * one well-formed document; a BsonWalkError is thrown otherwise.
 */
export function idFirst(doc: Uint8Array): Uint8Array | null {
  const elements = walkDocument(doc);
  const at = elements.findIndex((el) => nameIs(doc, el, NAME_ID));
  if (at < 0) return null;
  if (at === 0) return doc;
  const id = elements[at]!;
  const out = new Uint8Array(doc.length);
  out.set(doc.subarray(0, 4));
  let offset = 4;
  const put = (start: number, end: number) => {
    out.set(doc.subarray(start, end), offset);
    offset += end - start;
  };
  put(id.nameStart - 1, id.valueEnd);
  put(4, id.nameStart - 1);
  put(id.valueEnd, doc.length);
  return out;
}
