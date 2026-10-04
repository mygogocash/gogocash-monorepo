// The delta rebuild of a missing post-image (#3020 S4; plan §7.1, "Missing
// post-image").
//
// With fullDocument 'whenAvailable', an update on a collection without
// changeStreamPreAndPostImages carries no post-image. The image is rebuilt
// here from a base (an earlier post-image of the same group, or the raw.docs
// row) and each update's raw updateDescription, in stream order. Each
// description is applied as: removedFields, then truncatedArrays, then
// updatedFields in stored order, which is the order the server applies its
// own diff in.
//
// It works on bytes only, through the order-preserving walker and the byte
// builders of @gogocash/data-model. A container is parsed only when a path
// enters it; every other element, and every value written, is copied
// verbatim, so types, field order and duplicate names elsewhere survive.
//
// Rules:
// - Path components come from disambiguatedPaths[path] when present (a
//   string is a field name, an int is an array index), else path.split('.').
//   Under an array a component must be a canonical non-negative integer.
// - An existing field or element is replaced in place. A new field is
//   appended to its parent document. An index equal to the array's length
//   appends.
// - A description or base this replay cannot apply halts with a RebuildError
//   whose message is its code only.
//
// Known limit, observed on mongod 8.0.28: a pipeline update that moves a field
// to the end of its document (for example [{$unset: 'a'}, {$set: {a: 5}}] or
// $replaceWith over $mergeObjects) is logged as an insert, which appends it,
// but the change stream reports it in updatedFields exactly as an in-place
// $set, so the replay keeps the field where it was: the same fields and
// values in another order. No description shows this, so this module cannot
// refuse it. The applier therefore checks every rebuilt image against the
// source's document at the group's clusterTime (../capture/image-read.ts)
// and halts on any difference (image-rebuild-mismatch) before writing it;
// test/rs0/delta.rs0.test.ts pins the case.

import { BSON_TYPE, walkDocument, type BsonElement } from "../../../../packages/data-model/src/bson-walk.ts";
import {
  documentBytes,
  elementBytes,
  int64At,
  nameBytes,
} from "../../../../packages/data-model/src/transform/bson-bytes.ts";

export type RebuildErrorCode =
  /** A description or base the rebuild cannot read, or a field it does not know. */
  | "image-rebuild-malformed"
  /** A removed field, an intermediate container or a truncation target that is not in the base. */
  | "image-rebuild-path-missing"
  /** A non-container on the path, or a component its container cannot take. */
  | "image-rebuild-path-conflict"
  /** An array index past the array's length. */
  | "image-rebuild-array-gap"
  /** A truncation size past the length or negative, or a target that is not an array. */
  | "image-rebuild-truncate"
  /** The base holds a path's field name more than once. */
  | "image-rebuild-duplicate-field";

/** A rebuild that cannot be exact. The message is the code only, never a value, name or path. */
export class RebuildError extends Error {
  // A plain field, not a parameter property: Node's type stripping runs this file.
  readonly code: RebuildErrorCode;

  constructor(code: RebuildErrorCode) {
    super(code);
    this.name = "RebuildError";
    this.code = code;
  }
}

const fail = (code: RebuildErrorCode): RebuildError => new RebuildError(code);

/** One element of a container being rebuilt; `child` replaces `value` once the path enters it. */
interface Entry {
  name: Uint8Array;
  type: number;
  value: Uint8Array;
  child: Container | null;
}

interface Container {
  readonly array: boolean;
  readonly entries: Entry[];
}

type Component =
  /** A field name from disambiguatedPaths. */
  | { readonly kind: "name"; readonly bytes: Uint8Array }
  /** An array index from disambiguatedPaths. */
  | { readonly kind: "index"; readonly index: number }
  /** A component of path.split('.'): a field name or an array index, by container. */
  | { readonly kind: "split"; readonly text: string; readonly bytes: Uint8Array };

interface Truncation {
  readonly path: readonly Component[];
  readonly newSize: number;
}

interface Update {
  readonly path: readonly Component[];
  readonly type: number;
  readonly value: Uint8Array;
}

interface Delta {
  readonly removed: readonly (readonly Component[])[];
  readonly truncated: readonly Truncation[];
  readonly updated: readonly Update[];
}

const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** Any run of digits: a split component like this under an object is an array index to the server. */
const DIGITS = /^[0-9]+$/;
/** A canonical array index. */
const INDEX = /^(?:0|[1-9][0-9]*)$/;

function uint32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0
  );
}

function elementsOf(bytes: Uint8Array, depth: number): BsonElement[] {
  try {
    return walkDocument(bytes, 0, depth);
  } catch {
    throw fail("image-rebuild-malformed");
  }
}

function text(bytes: Uint8Array): string {
  try {
    return DECODER.decode(bytes);
  } catch {
    throw fail("image-rebuild-malformed");
  }
}

function encoded(name: string): Uint8Array {
  try {
    return nameBytes(name);
  } catch {
    throw fail("image-rebuild-malformed");
  }
}

const nameOf = (bytes: Uint8Array, el: BsonElement): string => text(bytes.subarray(el.nameStart, el.nameEnd));

const valueOf = (bytes: Uint8Array, el: BsonElement): Uint8Array => bytes.subarray(el.valueStart, el.valueEnd);

function stringOf(bytes: Uint8Array, el: BsonElement): string {
  if (el.type !== BSON_TYPE.string) throw fail("image-rebuild-malformed");
  return text(bytes.subarray(el.valueStart + 4, el.valueEnd - 1));
}

/** An int32 or int64 element as a number; null for any other type. */
function integerOf(bytes: Uint8Array, el: BsonElement): number | null {
  if (el.type === BSON_TYPE.int) return uint32(bytes, el.valueStart) | 0;
  if (el.type === BSON_TYPE.long) {
    const value = int64At(bytes, el.valueStart);
    if (value < BigInt(Number.MIN_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw fail("image-rebuild-malformed");
    }
    return Number(value);
  }
  return null;
}

function documentOf(bytes: Uint8Array, el: BsonElement, type: number): Uint8Array {
  if (el.type !== type) throw fail("image-rebuild-malformed");
  return valueOf(bytes, el);
}

/** The elements of an embedded document or array, with distinct names. */
function distinctElements(bytes: Uint8Array, depth: number): Array<{ name: string; el: BsonElement }> {
  const seen = new Set<string>();
  return elementsOf(bytes, depth).map((el) => {
    const name = nameOf(bytes, el);
    if (seen.has(name)) throw fail("image-rebuild-malformed");
    seen.add(name);
    return { name, el };
  });
}

function splitPath(path: string): Component[] {
  const parts = path.split(".");
  if (parts.some((part) => part === "")) throw fail("image-rebuild-malformed");
  return parts.map((part) => ({ kind: "split", text: part, bytes: encoded(part) }));
}

function disambiguated(bytes: Uint8Array): Map<string, Component[]> {
  const paths = new Map<string, Component[]>();
  for (const { name, el } of distinctElements(bytes, 1)) {
    const list = documentOf(bytes, el, BSON_TYPE.array);
    const components: Component[] = [];
    const rendered: string[] = [];
    for (const { el: part } of distinctElements(list, 2)) {
      if (part.type === BSON_TYPE.string) {
        const field = stringOf(list, part);
        components.push({ kind: "name", bytes: encoded(field) });
        rendered.push(field);
        continue;
      }
      const index = integerOf(list, part);
      if (index === null || index < 0) throw fail("image-rebuild-malformed");
      components.push({ kind: "index", index });
      rendered.push(String(index));
    }
    // The components must spell the path they disambiguate.
    if (components.length === 0 || rendered.join(".") !== name) throw fail("image-rebuild-malformed");
    paths.set(name, components);
  }
  return paths;
}

/** One updateDescription, read strictly. Throws RebuildError. */
function parseDelta(bytes: Uint8Array): Delta {
  const top = elementsOf(bytes, 0);
  if (uint32(bytes, 0) !== bytes.length) throw fail("image-rebuild-malformed");
  let updatedBytes: Uint8Array | null = null;
  let removedBytes: Uint8Array | null = null;
  let truncatedBytes: Uint8Array | null = null;
  let paths = new Map<string, Component[]>();
  const seen = new Set<string>();
  for (const el of top) {
    const name = nameOf(bytes, el);
    if (seen.has(name)) throw fail("image-rebuild-malformed");
    seen.add(name);
    switch (name) {
      case "updatedFields":
        updatedBytes = documentOf(bytes, el, BSON_TYPE.object);
        break;
      case "removedFields":
        removedBytes = documentOf(bytes, el, BSON_TYPE.array);
        break;
      case "truncatedArrays":
        truncatedBytes = documentOf(bytes, el, BSON_TYPE.array);
        break;
      case "disambiguatedPaths":
        paths = disambiguated(documentOf(bytes, el, BSON_TYPE.object));
        break;
      default:
        // A field this rebuild does not know may change the image in a way it cannot reproduce.
        throw fail("image-rebuild-malformed");
    }
  }
  const pathOf = (path: string): Component[] => paths.get(path) ?? splitPath(path);

  const removed =
    removedBytes === null
      ? []
      : distinctElements(removedBytes, 1).map(({ el }) => pathOf(stringOf(removedBytes!, el)));
  const truncated: Truncation[] = [];
  if (truncatedBytes !== null) {
    for (const { el } of distinctElements(truncatedBytes, 1)) {
      const entry = documentOf(truncatedBytes, el, BSON_TYPE.object);
      let field: string | null = null;
      let newSize: number | null = null;
      for (const { name, el: inner } of distinctElements(entry, 2)) {
        if (name === "field") field = stringOf(entry, inner);
        else if (name === "newSize") newSize = integerOf(entry, inner);
        else throw fail("image-rebuild-malformed");
      }
      if (field === null || newSize === null) throw fail("image-rebuild-malformed");
      truncated.push({ path: pathOf(field), newSize });
    }
  }
  const updated =
    updatedBytes === null
      ? []
      : distinctElements(updatedBytes, 1).map(({ name, el }) => ({
          path: pathOf(name),
          type: el.type,
          value: valueOf(updatedBytes!, el),
        }));
  return { removed, truncated, updated };
}

function parseContainer(bytes: Uint8Array, depth: number, array: boolean): Container {
  const entries = elementsOf(bytes, depth).map((el) => ({
    name: bytes.subarray(el.nameStart, el.nameEnd),
    type: el.type,
    value: valueOf(bytes, el),
    child: null,
  }));
  if (array) {
    // Positions are what an index means; names must agree with them.
    entries.forEach((entry, position) => {
      if (text(entry.name) !== String(position)) throw fail("image-rebuild-malformed");
    });
  }
  return { array, entries };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k += 1) if (a[k] !== b[k]) return false;
  return true;
}

/**
 * Where `component` points in `container`: an existing position, or a
 * position at or past the end when there is no such field or element. Throws
 * a RebuildError when the container cannot take the component.
 */
function positionOf(container: Container, component: Component): number {
  const { entries } = container;
  if (container.array) {
    let index: number;
    if (component.kind === "index") index = component.index;
    else if (component.kind === "split" && INDEX.test(component.text)) index = Number(component.text);
    else throw fail("image-rebuild-path-conflict");
    if (!Number.isSafeInteger(index)) throw fail("image-rebuild-path-conflict");
    return index;
  }
  if (component.kind === "index") throw fail("image-rebuild-path-conflict");
  // The server disambiguates a numeric field name under a document, so a
  // numeric split component here means the base is not the source's shape.
  if (component.kind === "split" && DIGITS.test(component.text)) throw fail("image-rebuild-path-conflict");
  let found = entries.length;
  for (let position = 0; position < entries.length; position += 1) {
    if (!sameBytes(entries[position]!.name, component.bytes)) continue;
    if (found !== entries.length) throw fail("image-rebuild-duplicate-field");
    found = position;
  }
  return found;
}

/** The container an existing entry holds, parsed on first entry. */
function enter(entry: Entry, depth: number): Container {
  if (entry.child !== null) return entry.child;
  if (entry.type !== BSON_TYPE.object && entry.type !== BSON_TYPE.array) {
    throw fail("image-rebuild-path-conflict");
  }
  entry.child = parseContainer(entry.value, depth, entry.type === BSON_TYPE.array);
  return entry.child;
}

/** The container holding the path's last component; every intermediate must exist. */
function parentOf(root: Container, path: readonly Component[]): Container {
  let container = root;
  for (let k = 0; k < path.length - 1; k += 1) {
    const position = positionOf(container, path[k]!);
    const entry = container.entries[position];
    if (entry === undefined) throw fail("image-rebuild-path-missing");
    container = enter(entry, k + 1);
  }
  return container;
}

function nameFor(container: Container, position: number, component: Component): Uint8Array {
  if (container.array) return encoded(String(position));
  if (component.kind === "index") throw fail("image-rebuild-path-conflict");
  return component.bytes;
}

function remove(root: Container, path: readonly Component[]): void {
  const container = parentOf(root, path);
  if (container.array) throw fail("image-rebuild-path-conflict");
  const position = positionOf(container, path.at(-1)!);
  if (position === container.entries.length) throw fail("image-rebuild-path-missing");
  container.entries.splice(position, 1);
}

function truncate(root: Container, { path, newSize }: Truncation): void {
  const container = parentOf(root, path);
  const entry = container.entries[positionOf(container, path.at(-1)!)];
  if (entry === undefined) throw fail("image-rebuild-path-missing");
  if (entry.type !== BSON_TYPE.array) throw fail("image-rebuild-truncate");
  const array = enter(entry, path.length);
  if (newSize < 0 || newSize > array.entries.length) throw fail("image-rebuild-truncate");
  array.entries.length = newSize;
}

function set(root: Container, { path, type, value }: Update): void {
  const container = parentOf(root, path);
  const last = path.at(-1)!;
  const position = positionOf(container, last);
  // The server pads with nulls and reports only the last index, so a gap
  // cannot be rebuilt from the description alone.
  if (position > container.entries.length) throw fail("image-rebuild-array-gap");
  const existing = container.entries[position];
  if (existing !== undefined) {
    existing.type = type;
    existing.value = value;
    existing.child = null;
    return;
  }
  container.entries.push({ name: nameFor(container, position, last), type, value, child: null });
}

function serialize(container: Container): Uint8Array {
  return documentBytes(
    container.entries.map((entry) =>
      elementBytes(entry.type, entry.name, entry.child === null ? entry.value : serialize(entry.child)),
    ),
  );
}

/**
 * The post-image rebuilt from `base` and each update's raw updateDescription,
 * in stream order. Pure; throws RebuildError when the result could not be
 * exact.
 */
export function rebuildImage(base: Uint8Array, deltas: readonly Uint8Array[]): Uint8Array {
  try {
    const root = parseContainer(base, 0, false);
    if (uint32(base, 0) !== base.length) throw fail("image-rebuild-malformed");
    for (const bytes of deltas) {
      const delta = parseDelta(bytes);
      for (const path of delta.removed) remove(root, path);
      for (const truncation of delta.truncated) truncate(root, truncation);
      for (const update of delta.updated) set(root, update);
    }
    return serialize(root);
  } catch (error) {
    if (error instanceof RebuildError) throw error;
    // A builder refusal (a size past int32, a name it cannot encode) carries no code of ours.
    throw fail("image-rebuild-malformed");
  }
}
