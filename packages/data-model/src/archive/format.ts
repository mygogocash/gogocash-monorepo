// The mongodump --archive container (mongo-tools common/archive), as far as
// this reader relies on it. Plan §6.1: the archive is the only source of T0,
// because the backup records no oplog position and the drill restores into a
// standalone node.
//
//   magic        int32 LE 0x8199e26d
//   prelude      one block: the tool header document, then one collection
//                metadata document per namespace, then a terminator
//   body         blocks until end of stream: a namespace header document,
//                then that namespace's documents, then a terminator. A header
//                with EOF: true (and a CRC) ends its namespace and is followed
//                directly by a terminator.
//   terminator   int32 -1 (0xffffffff) where a document length would be
//
// With --gzip the whole stream is gzipped. With --oplog the oplog entries are
// the namespace db "" / collection "oplog". Both were verified on mongod
// 8.0.28 / database tools 100.17.0 by .depot/workflows/archive-reader-rs0.yml,
// the rs0 tier against a real mongodump (2026-10-04);
// docs/migration/archive-reader.md keeps the run ids and the status of each
// format assumption.

export const ARCHIVE_MAGIC = 0x8199e26d;
export const TERMINATOR = -1;
/** The server's internal BSON limit: 16 MiB plus 16 KiB of command headroom. */
export const MAX_FRAME = 16 * 1024 * 1024 + 16 * 1024;
export const MIN_DOCUMENT = 5;

export type ArchiveErrorCode =
  | "bad-magic"
  /** The stream ended inside a frame, a block or the prelude. */
  | "truncated"
  | "bad-length"
  | "frame-too-large"
  | "missing-terminator"
  | "bad-header"
  | "terminator-without-header"
  | "data-after-eof"
  | "missing-eof"
  | "oplog-not-monotonic"
  | "oplog-entry-without-ts"
  | "gzip";

/** The message carries the code, a byte offset and at most a namespace. */
export class ArchiveError extends Error {
  // Plain fields, not parameter properties: Node's type stripping runs the
  // CLI with no build step, and it accepts erasable syntax only.
  readonly code: ArchiveErrorCode;
  readonly offset: number;
  readonly namespace?: string;

  constructor(code: ArchiveErrorCode, offset: number, namespace?: string) {
    super(
      namespace === undefined
        ? `${code} at ${offset}`
        : `${code} at ${offset} in ${namespace}`,
    );
    this.name = "ArchiveError";
    this.code = code;
    this.offset = offset;
    this.namespace = namespace;
  }
}
