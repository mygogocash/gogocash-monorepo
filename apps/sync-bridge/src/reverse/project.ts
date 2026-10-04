// The reverse consumer's projection (#3016 V2; plan section 8.1, ADR-0002):
// one document, as the codec rebuilds it from Postgres, to the one Mongo
// write that makes Mongo hold what Postgres holds for the PG-owned paths.
//
// - Gone row: deleteOne. Every group PG-owned: replaceOne with the whole
//   document. Otherwise: updateOne over the owned groups' top-level paths, a
//   path the document holds in $set (an explicit null included) and a path it
//   lacks in $unset. Empty operators are omitted and _id is never set. Both
//   writes upsert, so a PG-native INSERT reaches Mongo.
// - Fail closed on bytes a JS object cannot carry. The driver serializes JS
//   objects, so the document must survive BSON.deserialize with every value
//   kept as its BSON wrapper, then BSON.serialize, byte for byte. That
//   refuses duplicate names, invalid UTF-8 names, integer-like keys that a JS
//   object moves first, and dates outside the JS range, which would otherwise
//   reach Mongo changed.
// - The document's own _id must be the one the outbox doc_id names.
//
// ReverseError lives here because every reverse module raises it. Its message
// is the code, the namespace and a value-free detail (a number, a SQLSTATE,
// a group name or an error class name), never a value or a driver message.

import { BSON, type Document } from "mongodb";

export type ReverseErrorCode =
  /** Another consumer holds sync.mirror_consumer (55P03 on LOCK ... NOWAIT). */
  | "consumer-busy"
  /** sync.mirror_consumer is HALTED (V3); detail is the stored halt code. Nothing was read. */
  | "consumer-halted"
  /** sync.mirror_consumer has no row: the reverse schema is not installed (V3). */
  | "consumer-state-missing"
  /** An outbox row names a namespace the consumer has no configuration for. */
  | "ns-unconfigured"
  /** An outbox row names a group the namespace's spec does not define. */
  | "group-unknown"
  /** An outbox row's group is not PG-owned in the batch's snapshot; detail is the group. */
  | "group-not-pg-owned"
  /** An extras-owning group would be written under partial ownership; detail is the group. */
  | "extras-group-partial"
  /** The document's bytes do not survive a JS roundtrip. */
  | "document-not-projectable"
  /** The doc_id text names no _id the codec can build. */
  | "key-invalid"
  /** The doc_id text does not name exactly the document's own _id. */
  | "key-ambiguous"
  /** The codec failed; detail is a data-model error code or a SQLSTATE. */
  | "codec-failed"
  /**
   * Mongo refused or did not acknowledge a write; detail is the server's
   * numeric code, a driver error class name, 'unacknowledged', or null.
   */
  | "mongo-write-failed"
  /** The outbox DELETE removed a different number of rows than the batch read. */
  | "outbox-changed"
  /**
   * A consumer statement, or a codec read whose connection was lost (with
   * the namespace), failed; detail is the SQLSTATE, the transport code of a
   * failure that did not come from the server (ECONNRESET,
   * CERT_HAS_EXPIRED), or null.
   */
  | "sql-failed"
  /** Anything else; detail is the error's class name. */
  | "consumer-failed";

/** A value-free reverse-mirror failure: the code, the namespace and a detail. */
export class ReverseError extends Error {
  // Plain fields, not parameter properties, so Node's type stripping can run
  // this file directly.
  readonly code: ReverseErrorCode;
  readonly ns: string | null;
  readonly detail: number | string | null;

  constructor(code: ReverseErrorCode, ns: string | null = null, detail: number | string | null = null) {
    super([code, ns, detail].filter((part) => part !== null).join(" "));
    this.name = "ReverseError";
    this.code = code;
    this.ns = ns;
    this.detail = detail;
  }
}

/** A Mongo update document with its empty operators left out. */
export interface MongoUpdate {
  readonly $set?: Readonly<Record<string, unknown>>;
  readonly $unset?: Readonly<Record<string, "">>;
}

/** One document's reverse write. `key` is the _id; update and replace upsert. */
export type MongoOp =
  | { readonly kind: "update"; readonly ns: string; readonly key: unknown; readonly update: MongoUpdate }
  | { readonly kind: "replace"; readonly ns: string; readonly key: unknown; readonly document: Document }
  | { readonly kind: "delete"; readonly ns: string; readonly key: unknown };

/**
 * Every value as its BSON wrapper (Int32, Double, Long, Binary, BSONRegExp),
 * so serializing the result writes the same types.
 */
const RAW = {
  promoteValues: false,
  promoteBuffers: false,
  promoteLongs: false,
  bsonRegExp: true,
} as const;

/** An own, enumerable property even for a name like __proto__, which plain assignment would not create. */
function own(target: Record<string, unknown>, name: string, value: unknown): void {
  Object.defineProperty(target, name, { value, enumerable: true, writable: true, configurable: true });
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

/** The document as a JS object that serializes back to exactly `bytes`; throws document-not-projectable. */
function projectable(ns: string, bytes: Uint8Array): Document {
  let doc: Document;
  let again: Uint8Array;
  try {
    doc = BSON.deserialize(bytes, RAW);
    again = BSON.serialize(doc);
  } catch {
    throw new ReverseError("document-not-projectable", ns);
  }
  if (!sameBytes(again, bytes)) throw new ReverseError("document-not-projectable", ns);
  return doc;
}

export interface ProjectInput {
  readonly ns: string;
  /** The _id the outbox doc_id names (ReverseCodec.key). */
  readonly key: unknown;
  /** The codec's document, or null when the row is gone. */
  readonly bytes: Uint8Array | null;
  /** The top-level paths to write, or "all" when every group is PG-owned. */
  readonly paths: readonly string[] | "all";
}

/** The one Mongo write for a document. Throws a ReverseError; writes nothing itself. */
export function projectOp(input: ProjectInput): MongoOp {
  const { ns, key, bytes, paths } = input;
  if (bytes === null) return { kind: "delete", ns, key };

  const doc = projectable(ns, bytes);
  if (!Object.hasOwn(doc, "_id") || !sameBytes(BSON.serialize({ _id: doc._id }), BSON.serialize({ _id: key }))) {
    throw new ReverseError("key-ambiguous", ns);
  }
  if (paths === "all") return { kind: "replace", ns, key, document: doc };

  const set: Record<string, unknown> = {};
  const unset: Record<string, ""> = {};
  for (const path of paths) {
    if (Object.hasOwn(doc, path)) own(set, path, doc[path]);
    else own(unset, path, "");
  }
  const update: { $set?: Record<string, unknown>; $unset?: Record<string, ""> } = {};
  if (Object.keys(set).length > 0) update.$set = set;
  if (Object.keys(unset).length > 0) update.$unset = unset;
  return { kind: "update", ns, key, update };
}
