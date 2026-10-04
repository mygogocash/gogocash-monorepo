// The keyed paths hash of the reverse mirror's write ledger (#3016 V4a; plan
// section 8.1 "Echoes" and §11.2). A reverse write records, per (namespace,
// document, field group), a hash of what it writes to the group's top-level
// paths; the forward stream later hashes the same paths of the write's change
// event, and an equal hash marks the write as echoed (./ledger.ts).
//
// - One function for both sides. hash() takes either the consumer's MongoOp
//   (as projectOp built it) or a forward event's raw post-image or delete,
//   reduces it to one entry per path of the group, and MACs the entries. The
//   two sides cannot drift apart.
// - Exact. An entry is the path and one of: the value's BSON type byte and
//   value bytes as Mongo stores them, absent, or deleted. So an explicit null
//   and an $unset differ, as do Int32 1 and Double 1, 0 and -0, and two
//   orders of one subdocument's fields. The op side serializes its $set or
//   document with the same BSON library the driver sends it with; the event
//   side walks the post-image's raw bytes (packages/data-model bson-walk),
//   never a decoded copy. Fields outside the group's paths, and the order of
//   the top-level fields, do not count.
// - Keyed. HMAC-SHA-256, because a plain hash of a low-entropy value (an
//   email, a boolean) is reversed by trying values, and §11.2 allows the
//   ledger hashes only. The MAC also covers the namespace, the document key
//   and the group, so two documents holding one value do not share a hash.
//   The key is injected (its custody is founder item 3016-FD-KEYS): at least
//   32 bytes, copied into a KeyObject at construction, never logged.
// - Fail closed. A target, an op or an image that cannot be hashed exactly
//   (a bad shape, an update that does not write every path of the group, a
//   path both set and unset, malformed BSON, a path stored twice) throws an
//   EchoError carrying its code and a namespace only, never a value.
//
// Entries cover the group's declared top-level paths. An extras-owning
// group's undeclared keys are not among them (the consumer refuses such a
// group under partial ownership, ADR-0002), so a change to one of those keys
// alone does not change the group's hash.

import { createHmac, createSecretKey, type Hmac, type KeyObject } from "node:crypto";

import { BSON } from "mongodb";

import { walkDocument, type BsonElement } from "../../../../../packages/data-model/src/bson-walk.ts";
import type { MongoOp } from "../project.ts";

export type EchoErrorCode =
  /** The HMAC key is not a Uint8Array of at least 32 bytes. */
  | "key-invalid"
  /** A namespace, document key, group, path list or hash outside its shape. */
  | "target-invalid"
  /** The op names another namespace than the target. */
  | "op-mismatch"
  /** An update that neither sets nor unsets one of the group's paths: it does not write the group. */
  | "op-path-missing"
  /** An update that both sets and unsets one of the group's paths. */
  | "op-path-conflict"
  /** Bytes that are not one well-formed BSON document, or an op the BSON library cannot serialize. */
  | "image-malformed"
  /** A document that stores one of the group's paths more than once. */
  | "image-ambiguous"
  /** recordIntent was given one (namespace, document, group) twice. */
  | "intent-duplicate"
  /** findLost's limit is not an integer from 1 to 10_000. */
  | "limit-invalid";

/** A value-free echo failure: the code and, when it is shaped like one, a namespace. */
export class EchoError extends Error {
  // Plain fields, not parameter properties, so Node's type stripping can run
  // this file directly.
  readonly code: EchoErrorCode;
  readonly ns: string | null;

  constructor(code: EchoErrorCode, ns: string | null = null) {
    const shown = ns !== null && NAMESPACE.test(ns) ? ns : null;
    super(shown === null ? code : `${code} ${shown}`);
    this.name = "EchoError";
    this.code = code;
    this.ns = shown;
  }
}

/** `db.collection`, the pager's and sync.mirror_consumer's namespace shape. */
const NAMESPACE = /^[A-Za-z0-9_-]{1,63}\.[A-Za-z0-9_.-]{1,200}$/;
/**
 * A document key's text, as the outbox's doc_id holds it: an ObjectId's hex,
 * a number or a plain ASCII key. A key holding anything else (a space, an @,
 * non-ASCII) is refused, so free text cannot reach the ledger through it. A
 * plain ASCII key that is itself a value (a username, a phone number) still
 * passes, as it does in the outbox.
 */
const DOC_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
/** A field-group name, as V1's generator checks it. */
const GROUP = /^[a-z][a-z0-9_]{0,62}$/;
/** The length of a paths hash: one HMAC-SHA-256. */
export const PATHS_HASH_BYTES = 32;
/** The shortest HMAC key accepted, here and for the ledger's document reference (./ledger.ts). */
export const MIN_KEY_BYTES = 32;
/** Bound into every MAC, so this hash can never equal one made for another purpose with the same key. */
const DOMAIN = "gogocash/sync-bridge/mirror_writes/paths_hash/v1";

/** Which row a hash is for. */
export interface EchoKey {
  readonly ns: string;
  /** The outbox doc_id: the document key's text. */
  readonly docId: string;
  readonly group: string;
}

/** A row and the group's top-level Mongo paths (ReverseNamespace.paths[group]). */
export interface EchoTarget extends EchoKey {
  readonly paths: readonly string[];
}

/** What is hashed: the consumer's write, or what the forward stream saw. */
export type EchoSource =
  /** The reverse write, as projectOp built it. */
  | { readonly kind: "op"; readonly op: MongoOp }
  /** A forward insert, update or replace event's raw post-image (fullDocument). */
  | { readonly kind: "post-image"; readonly bytes: Uint8Array }
  /** A forward delete event. */
  | { readonly kind: "delete" };

export interface PathsHasher {
  /** The 32-byte keyed hash of `source` over `target`'s paths. Throws an EchoError. */
  hash(target: EchoTarget, source: EchoSource): Uint8Array;
}

const VALUE = 0x01;
const ABSENT = 0x02;
const DELETED = 0x03;

/** One path's state: a stored value (its type byte and value bytes), absent, or deleted. */
type Entry =
  | { readonly tag: typeof VALUE; readonly type: number; readonly bytes: Uint8Array }
  | { readonly tag: typeof ABSENT | typeof DELETED };

const UTF8 = new TextEncoder();
/** A lone surrogate, which UTF-8 cannot encode (a well-formed pair is one code point under /u). */
const LONE_SURROGATE = /\p{Cs}/u;
const NAMES = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** A top-level field the consumer may $set or $unset by name (the consumer's own rule). */
function validPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path !== "" &&
    path !== "_id" &&
    path !== "__proto__" &&
    !path.startsWith("$") &&
    !path.includes(".") &&
    !path.includes("\u0000") &&
    !LONE_SURROGATE.test(path)
  );
}

/** The row a hash, an intent or an echo is for; throws target-invalid for one outside its shape. */
export function checkKey(key: EchoKey): void {
  const { ns, docId, group } = key ?? ({} as Partial<EchoKey>);
  if (typeof ns !== "string" || !NAMESPACE.test(ns)) throw new EchoError("target-invalid");
  if (typeof docId !== "string" || !DOC_ID.test(docId)) throw new EchoError("target-invalid", ns);
  if (typeof group !== "string" || !GROUP.test(group)) throw new EchoError("target-invalid", ns);
}

/** The target's paths, checked, as [path, its UTF-8 bytes] in byte order. */
function sortedPaths(target: EchoTarget): (readonly [string, Uint8Array])[] {
  checkKey(target);
  const { paths, ns } = target;
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every(validPath) || new Set(paths).size !== paths.length) {
    throw new EchoError("target-invalid", ns);
  }
  return paths
    .map((path) => [path, UTF8.encode(path)] as const)
    .sort(([, a], [, b]) => Buffer.compare(a, b));
}

/**
 * Each wanted path's element in `bytes`, one well-formed BSON document. A
 * name that is not UTF-8 is never a path; a path stored twice is
 * image-ambiguous.
 */
function elementsByPath(bytes: Uint8Array, wanted: ReadonlySet<string>, ns: string): Map<string, BsonElement> {
  let elements: BsonElement[];
  try {
    if (!(bytes instanceof Uint8Array) || bytes.length < 5) throw new Error();
    if (new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0, true) !== bytes.length) throw new Error();
    elements = walkDocument(bytes);
  } catch {
    throw new EchoError("image-malformed", ns);
  }
  const found = new Map<string, BsonElement>();
  for (const el of elements) {
    let name: string;
    try {
      name = NAMES.decode(bytes.subarray(el.nameStart, el.nameEnd));
    } catch {
      continue;
    }
    if (!wanted.has(name)) continue;
    if (found.has(name)) throw new EchoError("image-ambiguous", ns);
    found.set(name, el);
  }
  return found;
}

/** `doc` as the driver would send it; image-malformed when the library refuses it. */
function serialized(doc: object, ns: string): Uint8Array {
  try {
    return BSON.serialize(doc);
  } catch {
    throw new EchoError("image-malformed", ns);
  }
}

const valueOf = (bytes: Uint8Array, el: BsonElement): Entry => ({
  tag: VALUE,
  type: el.type,
  bytes: bytes.subarray(el.valueStart, el.valueEnd),
});

/** Every path's state in a whole document (a post-image or a replace): its value, or absent. */
function documentEntries(bytes: Uint8Array, paths: readonly string[], ns: string): Entry[] {
  const found = elementsByPath(bytes, new Set(paths), ns);
  return paths.map((path) => {
    const el = found.get(path);
    return el === undefined ? { tag: ABSENT } : valueOf(bytes, el);
  });
}

function entriesOf(target: EchoTarget, paths: readonly string[], source: EchoSource): Entry[] {
  const { ns } = target;
  if (source.kind === "delete") return paths.map(() => ({ tag: DELETED }));
  if (source.kind === "post-image") return documentEntries(source.bytes, paths, ns);
  const { op } = source;
  if (op.ns !== ns) throw new EchoError("op-mismatch", ns);
  if (op.kind === "delete") return paths.map(() => ({ tag: DELETED }));
  if (op.kind === "replace") return documentEntries(serialized(op.document, ns), paths, ns);
  const setBytes = serialized(op.update.$set ?? {}, ns);
  const set = elementsByPath(setBytes, new Set(paths), ns);
  const unset = op.update.$unset ?? {};
  return paths.map((path) => {
    const el = set.get(path);
    const unsets = Object.hasOwn(unset, path);
    if (el !== undefined && unsets) throw new EchoError("op-path-conflict", ns);
    if (el !== undefined) return valueOf(setBytes, el);
    if (unsets) return { tag: ABSENT };
    throw new EchoError("op-path-missing", ns);
  });
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
}

/** Length-prefixed, so no two sequences of fields encode the same bytes. */
function frame(mac: Hmac, bytes: Uint8Array): void {
  mac.update(u32(bytes.length));
  mac.update(bytes);
}

/** A hasher holding `key`, at least 32 bytes, copied now; later changes to the caller's buffer do not reach it. */
export function createPathsHasher(key: Uint8Array): PathsHasher {
  if (!(key instanceof Uint8Array) || key.length < MIN_KEY_BYTES) throw new EchoError("key-invalid");
  // A KeyObject holds its own copy of the bytes.
  const secret: KeyObject = createSecretKey(key);
  return {
    hash(target, source) {
      const sorted = sortedPaths(target);
      const entries = entriesOf(
        target,
        sorted.map(([path]) => path),
        source,
      );
      const mac = createHmac("sha256", secret);
      frame(mac, UTF8.encode(DOMAIN));
      frame(mac, UTF8.encode(target.ns));
      frame(mac, UTF8.encode(target.docId));
      frame(mac, UTF8.encode(target.group));
      mac.update(u32(entries.length));
      for (const [i, entry] of entries.entries()) {
        frame(mac, sorted[i]![1]);
        mac.update(Uint8Array.of(entry.tag));
        if (entry.tag === VALUE) {
          mac.update(Uint8Array.of(entry.type));
          frame(mac, entry.bytes);
        }
      }
      return new Uint8Array(mac.digest());
    },
  };
}
