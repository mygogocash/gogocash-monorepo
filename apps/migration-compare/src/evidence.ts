// K7 (#3017): the night's D4 exit evidence, d4-compare-night/v1, the schema
// the exit tracker counts nights from (scripts/migration/d4-exit-status.mjs,
// EVIDENCE_FIELDS.compareNight; docs/migration/d4-production-runbook.md).
// The compare's own outcome (migration-compare-night/v1, src/main.ts) keeps
// its full record; this file carries only the ten fields the tracker
// accepts, so it holds no archive key, no database name, no HMAC id, no
// snapshot id and no value. Its one identifier is the run id the operator
// supplies.
//
// COUNTING is EXACT, FAIL is DIFF and VOID is INCOMPLETE. The canary counts
// and the unplanned diffs come from the verdict, the compared documents from
// the report (`checked`), and the sha256 from the manifest bytes the night
// verified. Only a recorded verdict has evidence; a WAIT or REFUSED night
// has none (src/main.ts). Anything the tracker would ignore is refused here,
// before a file is written, including an EXACT whose counts it would read as
// inconsistent.

import { createHash } from "node:crypto";

import type { Verdict, VerdictKind } from "./canary/verdict.ts";
import type { CompareReport } from "./compare/run-compare.ts";

export const EVIDENCE_SCHEMA = "d4-compare-night/v1";

export type EvidenceEnvironment = "production" | "preview";
export type EvidenceVerdict = "EXACT" | "DIFF" | "INCOMPLETE";

export type EvidenceErrorCode =
  | "environment-invalid"
  | "run-id-invalid"
  | "night-invalid"
  | "count-invalid"
  | "manifest-unreadable"
  | "verdict-inconsistent";

/** A value-free refusal: the message is the code alone. */
export class EvidenceError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly code: EvidenceErrorCode;

  constructor(code: EvidenceErrorCode) {
    super(code);
    this.name = "EvidenceError";
    this.code = code;
  }
}

/** The tracker's fields, in its order. */
export interface CompareNightEvidence {
  readonly schema: typeof EVIDENCE_SCHEMA;
  readonly environment: EvidenceEnvironment;
  readonly night: string;
  readonly run_id: string;
  readonly documents_compared: number;
  readonly unplanned_diffs: number;
  readonly canaries_planted: number;
  readonly canaries_found: number;
  readonly canary_manifest_sha256: string;
  readonly verdict: EvidenceVerdict;
}

const VERDICTS: Readonly<Record<VerdictKind, EvidenceVerdict>> = Object.freeze({
  COUNTING: "EXACT",
  FAIL: "DIFF",
  VOID: "INCOMPLETE",
});

/** scripts/migration/d4-exit-status.mjs RUN_ID. */
const RUN_ID = /^[A-Za-z0-9._-]{1,128}$/;
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isEvidenceEnvironment(value: unknown): value is EvidenceEnvironment {
  return value === "production" || value === "preview";
}

/** True for a run id the tracker accepts: 1 to 128 of A-Z a-z 0-9 . _ - */
export function isRunId(value: unknown): value is string {
  return typeof value === "string" && RUN_ID.test(value);
}

/** True for a real `YYYY-MM-DD` calendar date: the tracker's `night`. */
export function isCalendarDate(value: string): boolean {
  const match = CALENDAR_DATE.exec(value);
  if (match === null) return false;
  const [year, month, day] = match.slice(1).map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1970 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function count(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new EvidenceError("count-invalid");
  return value;
}

/**
 * The evidence of one recorded verdict, or an EvidenceError naming the first
 * field the tracker would refuse.
 */
export function compareNightEvidence(input: {
  readonly environment: EvidenceEnvironment;
  /** The archive key's stamp date, as the outcome records it. */
  readonly night: string;
  readonly runId: string;
  /** The exact manifest bytes the night verified; null when it could not read them. */
  readonly manifestBytes: Uint8Array | null;
  readonly verdict: Verdict;
  readonly report: Pick<CompareReport, "checked">;
}): CompareNightEvidence {
  const { verdict } = input;
  if (!isEvidenceEnvironment(input.environment)) throw new EvidenceError("environment-invalid");
  if (!isRunId(input.runId)) throw new EvidenceError("run-id-invalid");
  if (!isCalendarDate(input.night)) throw new EvidenceError("night-invalid");
  if (input.manifestBytes === null) throw new EvidenceError("manifest-unreadable");
  const evidence: CompareNightEvidence = {
    schema: EVIDENCE_SCHEMA,
    environment: input.environment,
    night: input.night,
    run_id: input.runId,
    documents_compared: count(input.report.checked),
    unplanned_diffs: count(verdict.unplanned),
    canaries_planted: count(verdict.planned),
    canaries_found: count(verdict.found),
    canary_manifest_sha256: createHash("sha256").update(input.manifestBytes).digest("hex"),
    verdict: VERDICTS[verdict.kind],
  };
  // The tracker's isExactNight: an EXACT it would not count is never written.
  if (
    evidence.verdict === "EXACT" &&
    !(evidence.unplanned_diffs === 0 && evidence.canaries_planted >= 1 && evidence.canaries_found === evidence.canaries_planted)
  ) {
    throw new EvidenceError("verdict-inconsistent");
  }
  return evidence;
}
