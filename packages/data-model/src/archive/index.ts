// @gogocash/data-model/archive: the mongodump archive reader (#3046, plan §6.1).

import { EJSON } from "bson";

export { archiveSource } from "./source.ts";
export { readArchive, OPLOG_COLLECTION, OPLOG_DB } from "./read-archive.ts";
export type {
  ArchiveEvent,
  NamespaceMetadata,
  Prelude,
} from "./read-archive.ts";
export {
  compareG0aFingerprints,
  fingerprintG0a,
  formatG0aLine,
  G0A_FIELDS,
  G0A_NS,
  parseG0aFingerprint,
} from "./g0a-fingerprint.ts";
export type { G0aCompare, G0aFingerprint } from "./g0a-fingerprint.ts";
export { observeOplog, summarizeArchive } from "./summary.ts";
export type {
  ArchiveSummary,
  NamespaceSummary,
  OplogSummary,
} from "./summary.ts";
export { compareTs, oplogMarkers } from "./oplog.ts";
export type { OplogMarkers, OplogTs } from "./oplog.ts";
export { ArchiveError, ARCHIVE_MAGIC, MAX_FRAME } from "./format.ts";
export type { ArchiveErrorCode } from "./format.ts";

/** A namespace's options and indexes, in canonical EJSON so no type is lost. */
export function parseNamespaceMetadata(metadata: string): unknown {
  return EJSON.parse(metadata, { relaxed: false });
}
