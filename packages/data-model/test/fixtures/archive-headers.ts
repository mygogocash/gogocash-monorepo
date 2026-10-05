// The rs0 tier's format observations (assumptions 2 and 3 of src/archive),
// taken from a scan of the archive's header documents in test code, apart
// from the reader. The reader stops at the first header it refuses, and the
// oplog section comes last, so observations built from what the reader
// yielded would report a refused or cut-short read as "no oplog namespace" or
// "no EOF". The scan sees every header of a whole archive, and says
// "unscanned" when the bytes are not one; it then reports nothing as absent.
//
// Only the tool-written header documents are decoded. User documents and
// oplog entries are skipped by their length, and only namespace names and
// statuses leave this module.

import { BSON } from "bson";

import { ARCHIVE_MAGIC } from "../../src/archive/index.ts";

export type OplogNamespaceObservation =
  | {
      readonly status: "seen";
      readonly db: string;
      readonly collection: string;
    }
  | { readonly status: "absent" | "unscanned" };

/** Whether a namespace's EOF header is in the archive, or the scan failed. */
export type EofObservation = "seen" | "absent" | "unscanned";

export interface FormatObservations {
  readonly oplog_namespace: OplogNamespaceObservation;
  readonly empty_collection_eof: EofObservation;
}

interface Namespace {
  readonly db: string;
  readonly collection: string;
}

interface HeaderScan {
  /** Every body namespace, once each, in the order of its first header. */
  readonly namespaces: readonly Namespace[];
  /** `db.collection` of every namespace that has an EOF header. */
  readonly eofs: ReadonlySet<string>;
}

const nsKey = (ns: Namespace) => `${ns.db}.${ns.collection}`;

/**
 * The body headers of one uncompressed archive, or null when the bytes are
 * not one whole archive: a wrong magic, a frame that runs past the end, or a
 * header that is not a tool document with string db and collection.
 */
function scanHeaders(bytes: Uint8Array): HeaderScan | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const int32At = (at: number): number | null =>
    at + 4 <= bytes.length ? view.getInt32(at, true) : null;
  /** The length of a whole frame at `at`, or null. */
  const frameAt = (at: number): number | null => {
    const length = int32At(at);
    return length !== null && length >= 5 && at + length <= bytes.length
      ? length
      : null;
  };
  const magic = int32At(0);
  if (magic === null || magic >>> 0 !== ARCHIVE_MAGIC) return null;
  let at = 4;
  /** Skips frames through the next terminator; false when the bytes end first. */
  const skipToTerminator = (): boolean => {
    for (;;) {
      if (int32At(at) === -1) {
        at += 4;
        return true;
      }
      const length = frameAt(at);
      if (length === null) return false;
      at += length;
    }
  };
  // The prelude: the tool header and the namespace metadata documents.
  if (!skipToTerminator()) return null;

  const namespaces: Namespace[] = [];
  const keys = new Set<string>();
  const eofs = new Set<string>();
  while (at < bytes.length) {
    const length = frameAt(at);
    if (length === null) return null;
    let header: Record<string, unknown>;
    try {
      header = BSON.deserialize(bytes.subarray(at, at + length));
    } catch {
      return null;
    }
    at += length;
    const { db, collection } = header;
    if (typeof db !== "string" || typeof collection !== "string") return null;
    const ns = { db, collection };
    if (!keys.has(nsKey(ns))) {
      keys.add(nsKey(ns));
      namespaces.push(ns);
    }
    if (header.EOF === true) eofs.add(nsKey(ns));
    // A block's documents, or an EOF header's lone terminator.
    if (!skipToTerminator()) return null;
  }
  return { namespaces, eofs };
}

/**
 * A namespace that holds oplog entries under any name: mongodump's db ""
 * section, the server's local oplog, or any collection named oplog.
 */
const oplogLike = (ns: Namespace) =>
  ns.db === "" || ns.db === "local" || /^oplog(?:\.|$)/.test(ns.collection);

/**
 * Assumptions 2 and 3 as observed in `bytes` (the whole uncompressed archive,
 * or null when it could not be inflated): the first oplog-like body
 * namespace, and whether `emptyNamespace` (`db.collection`) has an EOF header.
 */
export function formatObservations(
  bytes: Uint8Array | null,
  emptyNamespace: string,
): FormatObservations {
  const scan = bytes === null ? null : scanHeaders(bytes);
  if (scan === null)
    return {
      oplog_namespace: { status: "unscanned" },
      empty_collection_eof: "unscanned",
    };
  const oplog = scan.namespaces.find(oplogLike);
  return {
    oplog_namespace:
      oplog === undefined
        ? { status: "absent" }
        : { status: "seen", db: oplog.db, collection: oplog.collection },
    empty_collection_eof: scan.eofs.has(emptyNamespace) ? "seen" : "absent",
  };
}
