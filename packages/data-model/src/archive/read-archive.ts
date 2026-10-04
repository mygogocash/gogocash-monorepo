// Demuxes a mongodump archive into the prelude, raw documents per namespace,
// oplog entries and namespace EOFs, in stream order. User documents and oplog
// entries are handed over as raw bytes and never decoded; only the small
// tool-written header documents are parsed.

import { BSON } from "bson";

import { FrameReader } from "./frames.ts";
import { ARCHIVE_MAGIC, ArchiveError } from "./format.ts";
import { oplogMarkers, type OplogMarkers } from "./oplog.ts";

export interface NamespaceMetadata {
  readonly db: string;
  readonly collection: string;
  /** "collection", "view", "timeseries", ... as mongodump records it. */
  readonly type: string;
  /** The tool's metadata text (options, indexes); see parseNamespaceMetadata. */
  readonly metadata: string;
}

export interface Prelude {
  readonly formatVersion: string;
  readonly serverVersion: string;
  readonly toolVersion: string;
  readonly concurrentCollections: number;
  readonly namespaces: readonly NamespaceMetadata[];
}

export type ArchiveEvent =
  | { readonly kind: "prelude"; readonly prelude: Prelude }
  | {
      readonly kind: "document";
      readonly db: string;
      readonly collection: string;
      readonly offset: number;
      readonly bytes: Uint8Array;
    }
  | {
      readonly kind: "oplog";
      readonly offset: number;
      readonly bytes: Uint8Array;
      readonly markers: OplogMarkers;
    }
  | {
      readonly kind: "namespace-eof";
      readonly db: string;
      readonly collection: string;
      readonly crcPresent: boolean;
    };

/**
 * mongodump writes the --oplog entries as this namespace (verified on mongod
 * 8.0.28 / database tools 100.17.0 by archive-reader-rs0.yml, 2026-10-04;
 * docs/migration/archive-reader.md keeps the run ids).
 */
export const OPLOG_DB = "";
export const OPLOG_COLLECTION = "oplog";

const key = (db: string, collection: string) => `${db}.${collection}`;

function toolDocument(
  bytes: Uint8Array,
  offset: number,
): Record<string, unknown> {
  try {
    return BSON.deserialize(bytes) as Record<string, unknown>;
  } catch {
    throw new ArchiveError("bad-header", offset);
  }
}

function text(
  doc: Record<string, unknown>,
  field: string,
  offset: number,
): string {
  const value = doc[field];
  if (typeof value !== "string") throw new ArchiveError("bad-header", offset);
  return value;
}

async function readPrelude(reader: FrameReader): Promise<Prelude> {
  const magic = await reader.readInt32();
  if (magic >>> 0 !== ARCHIVE_MAGIC) throw new ArchiveError("bad-magic", 0);
  const header = await reader.readFrame();
  if (header.terminator)
    throw new ArchiveError("terminator-without-header", header.offset);
  const doc = toolDocument(header.bytes, header.offset);
  const namespaces: NamespaceMetadata[] = [];
  for (;;) {
    const frame = await reader.readFrame();
    if (frame.terminator) break;
    const meta = toolDocument(frame.bytes, frame.offset);
    namespaces.push({
      db: text(meta, "db", frame.offset),
      collection: text(meta, "collection", frame.offset),
      type: typeof meta.type === "string" ? meta.type : "collection",
      metadata: typeof meta.metadata === "string" ? meta.metadata : "",
    });
  }
  const concurrent = doc.concurrent_collections;
  return {
    formatVersion: text(doc, "version", header.offset),
    serverVersion: text(doc, "server_version", header.offset),
    toolVersion: text(doc, "tool_version", header.offset),
    concurrentCollections: typeof concurrent === "number" ? concurrent : 0,
    namespaces,
  };
}

/**
 * Every event of the archive in `source` (already decompressed; see
 * archiveSource). Fails loudly on any framing error and never skips a frame.
 */
export async function* readArchive(
  source: AsyncIterable<Uint8Array>,
): AsyncGenerator<ArchiveEvent> {
  const reader = new FrameReader(source);
  const prelude = await readPrelude(reader);
  yield { kind: "prelude", prelude };

  // Views carry metadata only and get no body. Every other namespace must
  // close with an EOF header, empty collections included (verified on mongod
  // 8.0.28 / database tools 100.17.0 by archive-reader-rs0.yml, 2026-10-04;
  // docs/migration/archive-reader.md keeps the run ids).
  const open = new Set(
    prelude.namespaces
      .filter((ns) => ns.type !== "view")
      .map((ns) => key(ns.db, ns.collection)),
  );
  const closed = new Set<string>();

  while (!(await reader.atEnd())) {
    const header = await reader.readFrame();
    if (header.terminator)
      throw new ArchiveError("terminator-without-header", header.offset);
    const doc = toolDocument(header.bytes, header.offset);
    const db = text(doc, "db", header.offset);
    const collection = text(doc, "collection", header.offset);
    const ns = key(db, collection);
    // No database is named "", so a db "" namespace is mongodump's oplog
    // section. Under any other collection name it would be read as user
    // documents and the oplog as empty, which plan §6.1 treats as the
    // empty-oplog T0 fallback: refuse it, with the code and offset only.
    if (db === OPLOG_DB && collection !== OPLOG_COLLECTION)
      throw new ArchiveError("bad-header", header.offset);
    if (closed.has(ns))
      throw new ArchiveError("data-after-eof", header.offset, ns);

    if (doc.EOF === true) {
      const end = await reader.readFrame();
      if (!end.terminator)
        throw new ArchiveError("missing-terminator", end.offset, ns);
      open.delete(ns);
      closed.add(ns);
      yield {
        kind: "namespace-eof",
        db,
        collection,
        crcPresent: doc.CRC !== undefined,
      };
      continue;
    }

    open.add(ns);
    const isOplog = db === OPLOG_DB && collection === OPLOG_COLLECTION;
    for (;;) {
      const frame = await reader.readFrame();
      if (frame.terminator) break;
      if (isOplog) {
        yield {
          kind: "oplog",
          offset: frame.offset,
          bytes: frame.bytes,
          markers: oplogMarkers(frame.bytes, frame.offset),
        };
      } else {
        yield {
          kind: "document",
          db,
          collection,
          offset: frame.offset,
          bytes: frame.bytes,
        };
      }
    }
  }

  const unfinished = [...open].sort()[0];
  if (unfinished !== undefined)
    throw new ArchiveError("missing-eof", reader.offset, unfinished);
}
