// The evidence records the D4 exit tracker reads from the bridge (#3020 S4;
// docs/migration/d4-production-runbook.md, "Evidence files").
//
// scripts/migration/d4-exit-status.mjs reads exactly these fields
// (EVIDENCE_FIELDS and COVERAGE_ROW_FIELDS) and ignores a whole file on an
// unknown or missing field, an invalid value, or a count that is not a
// non-negative safe integer. So each builder returns exactly the schema's
// fields, in the tracker's order, and refuses what the tracker would refuse
// rather than writing a file it would ignore:
//
// - d4-bridge-metrics/v1: environment, exported_at (strict ISO UTC ending in
//   Z), dead_letters, namespaces_without_images, unresolved_unmapped_events.
// - d4-coverage/v1 with source 'stream': one row per collection with its
//   insert, update, replace and delete counts. The collection is the
//   namespace minus its database. A name the tracker's pattern refuses
//   (^[A-Za-z0-9_.-]{1,120}$) is left out, and countSkippedNamespaces says
//   how many were, so the report can name the count without the names.
//
// A record holds names and counts only, never a document value or id. The
// coverage counts are cumulative since the store was initialised, and the
// tracker adds up every coverage file it reads, so the file is replaced on
// each export (fixed name, evidenceFileName), never kept beside older copies.

import type { ChangeOp } from "../../../../packages/data-model/src/index.ts";

export type EvidenceEnvironment = "preview" | "production";

const BRIDGE_METRICS_SCHEMA = "d4-bridge-metrics/v1";
const COVERAGE_SCHEMA = "d4-coverage/v1";

const ENVIRONMENTS: ReadonlySet<string> = new Set<EvidenceEnvironment>(["preview", "production"]);
const COVERAGE_OPS: readonly ChangeOp[] = ["insert", "update", "replace", "delete"];
/** The tracker's COLLECTION_NAME. */
const COLLECTION_NAME = /^[A-Za-z0-9_.-]{1,120}$/;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
/** The tracker's ISO_UTC accepts four-digit years from 1970 on. */
const LAST_EXPORT_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

export type EvidenceErrorCode =
  | "environment-invalid"
  | "exported-at-invalid"
  | "count-invalid"
  | "op-invalid"
  | "name-unprintable"
  | "too-large"
  | "scan-malformed";

/** A record or file the tracker would refuse. The message is the code only. */
export class EvidenceError extends Error {
  // A plain field, not a parameter property: Node's type stripping runs this file.
  readonly code: EvidenceErrorCode;

  constructor(code: EvidenceErrorCode) {
    super(code);
    this.name = "EvidenceError";
    this.code = code;
  }
}

/** A count as Postgres (bigint) or the caller (number) holds it. */
export type Count = number | bigint;

export interface BridgeMetricsRecord {
  readonly schema: typeof BRIDGE_METRICS_SCHEMA;
  readonly environment: EvidenceEnvironment;
  readonly exported_at: string;
  readonly dead_letters: number;
  readonly namespaces_without_images: number;
  readonly unresolved_unmapped_events: number;
}

export interface CoverageRow {
  readonly collection: string;
  readonly insert: number;
  readonly update: number;
  readonly replace: number;
  readonly delete: number;
}

export interface CoverageRecord {
  readonly schema: typeof COVERAGE_SCHEMA;
  readonly environment: EvidenceEnvironment;
  readonly source: "stream";
  readonly collections: readonly CoverageRow[];
}

/** One sync.stream_counts row: the CRUD events of one type the stream delivered for one namespace. */
export interface StreamCount {
  readonly ns: string;
  readonly op: ChangeOp;
  readonly events: Count;
}

function environmentOf(value: string): EvidenceEnvironment {
  if (!ENVIRONMENTS.has(value)) throw new EvidenceError("environment-invalid");
  return value as EvidenceEnvironment;
}

/**
 * A non-negative safe integer. A bigint past the largest safe integer is
 * capped there, as the tracker's own sums saturate; it still reads as
 * nonzero and as above any coverage minimum.
 */
function countOf(value: Count): number {
  if (typeof value === "bigint") {
    if (value < 0n) throw new EvidenceError("count-invalid");
    return Number(value > MAX_SAFE ? MAX_SAFE : value);
  }
  if (!Number.isSafeInteger(value) || value < 0) throw new EvidenceError("count-invalid");
  return value;
}

/** Saturating, like the tracker's saturatingAdd. */
const add = (a: number, b: number): number => Math.min(a + b, Number.MAX_SAFE_INTEGER);

/** The collection of a namespace, or null when the tracker could not print it. */
function collectionOf(ns: string): string | null {
  const dot = ns.indexOf(".");
  if (dot <= 0) return null;
  const collection = ns.slice(dot + 1);
  return COLLECTION_NAME.test(collection) ? collection : null;
}

/** Code-unit order, so the output never depends on the locale. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function buildBridgeMetrics(input: {
  readonly environment: EvidenceEnvironment;
  readonly exportedAt: Date;
  readonly deadLetters: Count;
  readonly namespacesWithoutImages: Count;
  readonly unresolvedUnmappedEvents: Count;
}): BridgeMetricsRecord {
  const environment = environmentOf(input.environment);
  const time = input.exportedAt instanceof Date ? input.exportedAt.getTime() : Number.NaN;
  if (!Number.isFinite(time) || time < 0 || time > LAST_EXPORT_MS) {
    throw new EvidenceError("exported-at-invalid");
  }
  return {
    schema: BRIDGE_METRICS_SCHEMA,
    environment,
    // YYYY-MM-DDTHH:MM:SS.mmmZ, which the tracker's ISO_UTC accepts.
    exported_at: new Date(time).toISOString(),
    dead_letters: countOf(input.deadLetters),
    namespaces_without_images: countOf(input.namespacesWithoutImages),
    unresolved_unmapped_events: countOf(input.unresolvedUnmappedEvents),
  };
}

/**
 * The stream coverage, one row per collection, sorted by name. A namespace
 * whose collection the tracker could not print is left out (see
 * countSkippedNamespaces). The same collection under two databases is summed
 * into one row, because the tracker ignores a file that lists a collection
 * twice; the bridge streams one database, so in practice there is one.
 */
export function buildCoverage(input: {
  readonly environment: EvidenceEnvironment;
  readonly counts: readonly StreamCount[];
}): CoverageRecord {
  const environment = environmentOf(input.environment);
  const rows = new Map<string, Record<ChangeOp, number>>();
  for (const { ns, op, events } of input.counts) {
    if (!COVERAGE_OPS.includes(op)) throw new EvidenceError("op-invalid");
    const count = countOf(events);
    const collection = collectionOf(ns);
    if (collection === null) continue;
    let row = rows.get(collection);
    if (row === undefined) {
      row = { insert: 0, update: 0, replace: 0, delete: 0 };
      rows.set(collection, row);
    }
    row[op] = add(row[op], count);
  }
  return {
    schema: COVERAGE_SCHEMA,
    environment,
    source: "stream",
    collections: [...rows.keys()].sort(byCodeUnit).map((collection) => {
      const row = rows.get(collection)!;
      return { collection, insert: row.insert, update: row.update, replace: row.replace, delete: row.delete };
    }),
  };
}

/** How many distinct namespaces buildCoverage leaves out because the tracker could not print them. */
export function countSkippedNamespaces(counts: readonly StreamCount[]): number {
  return new Set(counts.filter(({ ns }) => collectionOf(ns) === null).map(({ ns }) => ns)).size;
}

/**
 * The fixed file name of each export. Fixed, so each export replaces the
 * last: the coverage counts are cumulative and the tracker sums every file.
 */
export function evidenceFileName(kind: "bridgeMetrics" | "coverage", environment: EvidenceEnvironment): string {
  const env = environmentOf(environment);
  return kind === "bridgeMetrics" ? `bridge-metrics-${env}.json` : `coverage-stream-${env}.json`;
}
