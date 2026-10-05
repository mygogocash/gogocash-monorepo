// K2 (#3017): how the compare reads Postgres at a compare point. A provider
// opens a read session whose data is the database as of the point; the
// compare then refuses to run unless the restored copy of
// sync.checkpoint_history ends at the expected seq (Amendment A1.4, 'Nightly
// compare redesign'), so a wrong restore point aborts the night instead of
// producing false diffs.
//
// Two providers exist: local-snapshot.ts (an exported snapshot on the same
// server, the stand-in for a restore in tests and local runs) and
// planetscale.ts (a point-in-time restore to a new branch, an interface whose
// capabilities are all UNVERIFIED).

import type { SqlQueryable } from "../sql/session.ts";
import type { ComparePoint } from "./select.ts";

export interface OpenedPoint {
  /** A read-only session that sees the database as of the point. */
  readonly session: SqlQueryable;
  /** A value-free name for logs: the provider kind and a branch or snapshot name. */
  readonly label: string;
  /** Releases everything open() created. Idempotent. */
  close(): Promise<void>;
}

export interface ComparePointProvider {
  readonly kind: "local-snapshot" | "planetscale-pitr";
  open(point: ComparePoint): Promise<OpenedPoint>;
}

export type ComparePointErrorCode =
  | "SEQ_MISMATCH"
  | "HISTORY_EMPTY"
  | "SNAPSHOT_ID_INVALID"
  | "OPEN_FAILED"
  | "CLOSE_FAILED"
  | "BRANCH_DELETE_FAILED";

/**
 * A value-free failure to open, guard or close a compare point. The message
 * is the code, optionally followed by seq numbers (`expected=3 restored=2`)
 * or a branch name (`branch=compare-2-...`); never a row value, password,
 * snapshot text that failed validation, or connection string.
 */
export class ComparePointError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly code: ComparePointErrorCode;

  constructor(code: ComparePointErrorCode, detail?: string, options?: { readonly cause?: unknown }) {
    super(detail === undefined ? code : `${code} ${detail}`, options);
    this.name = "ComparePointError";
    this.code = code;
  }
}

/**
 * Refuses unless the highest seq in the opened copy of
 * sync.checkpoint_history is `expectedSeq`: HISTORY_EMPTY when the table has
 * no row, SEQ_MISMATCH when it ends elsewhere.
 */
export async function assertRestoredSeq(session: SqlQueryable, expectedSeq: bigint): Promise<void> {
  const { rows } = await session.query<{ seq: unknown }>("SELECT max(seq) AS seq FROM sync.checkpoint_history");
  const restored = rows[0]?.seq ?? null;
  if (restored === null) throw new ComparePointError("HISTORY_EMPTY", `expected=${expectedSeq}`);
  if (typeof restored !== "bigint") throw new TypeError("max(seq) is not an int8 bigint");
  if (restored !== expectedSeq) {
    throw new ComparePointError("SEQ_MISMATCH", `expected=${expectedSeq} restored=${restored}`);
  }
}

/** Attaches `cause` to `error` unless it already has one or cannot take one. */
function attachCause(error: unknown, cause: unknown): void {
  if (typeof error !== "object" || error === null || "cause" in error || !Object.isExtensible(error)) return;
  Object.defineProperty(error, "cause", { value: cause, writable: true, configurable: true, enumerable: false });
}

/**
 * Opens the point, checks the restored seq, runs `fn` on the session and
 * always closes. A close failure after success throws CLOSE_FAILED with the
 * close error as its cause; after a failure, the original error is rethrown
 * and the close error becomes its cause (unless it already had one).
 */
export async function withComparePoint<T>(
  provider: ComparePointProvider,
  point: ComparePoint,
  fn: (session: SqlQueryable) => Promise<T>,
): Promise<T> {
  const opened = await provider.open(point);
  let result: T;
  try {
    await assertRestoredSeq(opened.session, point.expectedSeq);
    result = await fn(opened.session);
  } catch (error) {
    try {
      await opened.close();
    } catch (closeError) {
      attachCause(error, closeError);
    }
    throw error;
  }
  try {
    await opened.close();
  } catch (closeError) {
    throw new ComparePointError("CLOSE_FAILED", undefined, { cause: closeError });
  }
  return result;
}
