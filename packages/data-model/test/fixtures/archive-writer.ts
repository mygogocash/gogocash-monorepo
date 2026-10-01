// Writes synthetic mongodump archives in the container format the reader
// expects (src/archive/format.ts). Tool documents are serialized with bson;
// user documents and oplog entries come from raw-bson-writer, so tests control
// every byte. Nothing here is a real dump: the rs0 tier (test/rs0) checks the
// reader against mongodump itself.

import { gzipSync } from "node:zlib";

import { BSON, Int32, Long } from "bson";

import { concat, doc, int32, sub, timestamp, str } from "./raw-bson-writer.ts";

export const MAGIC = 0x8199e26d;

export function int32le(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, value, true);
  return out;
}

export const TERMINATOR = int32le(-1);

export interface ArchiveNamespace {
  readonly db: string;
  readonly collection: string;
  readonly type?: string;
  readonly metadata?: string;
}

export type ArchiveBlock =
  | {
      readonly db: string;
      readonly collection: string;
      readonly docs: readonly Uint8Array[];
    }
  | { readonly db: string; readonly collection: string; readonly eof: true };

export interface ArchiveSpec {
  readonly serverVersion?: string;
  readonly namespaces: readonly ArchiveNamespace[];
  readonly blocks: readonly ArchiveBlock[];
}

export function preludeBytes(
  spec: Pick<ArchiveSpec, "serverVersion" | "namespaces">,
): Uint8Array {
  const header = BSON.serialize({
    concurrent_collections: new Int32(4),
    version: "0.1",
    server_version: spec.serverVersion ?? "8.0.28",
    tool_version: "100.17.0",
  });
  const metadata = spec.namespaces.map((ns) =>
    BSON.serialize({
      db: ns.db,
      collection: ns.collection,
      metadata: ns.metadata ?? '{"options":{},"indexes":[]}',
      size: new Int32(0),
      type: ns.type ?? "collection",
    }),
  );
  return concat(int32le(MAGIC), header, ...metadata, TERMINATOR);
}

export function blockBytes(block: ArchiveBlock): Uint8Array {
  if ("eof" in block) {
    const header = BSON.serialize({
      db: block.db,
      collection: block.collection,
      EOF: true,
      CRC: Long.fromNumber(0),
    });
    return concat(header, TERMINATOR);
  }
  const header = BSON.serialize({
    db: block.db,
    collection: block.collection,
    EOF: false,
  });
  return concat(header, ...block.docs, TERMINATOR);
}

export function archiveBytes(spec: ArchiveSpec): Uint8Array {
  return concat(preludeBytes(spec), ...spec.blocks.map(blockBytes));
}

export const gzip = (bytes: Uint8Array): Uint8Array =>
  new Uint8Array(gzipSync(bytes));

/** The bytes as a stream of `size`-byte chunks, so frames straddle chunks. */
export async function* stream(
  bytes: Uint8Array,
  size = 7,
): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += size)
    yield bytes.subarray(at, at + size);
}

/** An oplog entry with `ts` = (t, i) and any extra raw elements. */
export function oplogEntry(
  t: number,
  i: number,
  ...elements: Uint8Array[]
): Uint8Array {
  return doc(
    timestamp("ts", (BigInt(t) << 32n) | BigInt(i)),
    str("op", "i"),
    str("ns", "app.users"),
    ...elements,
  );
}

/** One entry of a multi-entry transaction: an applyOps command, partialTxn set. */
export function partialTxnEntry(t: number, i: number): Uint8Array {
  return doc(
    timestamp("ts", (BigInt(t) << 32n) | BigInt(i)),
    str("op", "c"),
    str("ns", "admin.$cmd"),
    sub("o", sub("applyOps"), int32("partialTxn", 1)),
    int32("partialTxn", 1),
  );
}

/** A user document padded with a binary field to exactly `total` bytes. */
export function sizedDocument(total: number, fill = 0x41): Uint8Array {
  // doc overhead: int32 length + terminator; element: type, "p\0", int32, subtype.
  const payload = total - 4 - 1 - (1 + 2 + 4 + 1);
  const element = new Uint8Array(1 + 2 + 4 + 1 + payload);
  element[0] = 0x05;
  element[1] = 0x70; // "p"
  element[2] = 0x00;
  new DataView(element.buffer).setInt32(3, payload, true);
  element[7] = 0x00;
  element.fill(fill, 8);
  return doc(element);
}
