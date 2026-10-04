// The reverse mirror's RUNNING or HALTED state (#3016 V3; plan section 8.1
// "Rejections", ADR-0002 "Rejections and the HALTED state"): the state
// columns of the one-row sync.mirror_consumer, which every batch reads right
// after its lock (./consumer.ts) and the runner marks on a halt
// (./runner.ts).
//
// - Value-free. The row holds a ReverseError code, a halt kind, a namespace
//   and a detail (a number, a SQLSTATE, a group or class name), each under a
//   CHECK of its shape (./schema.ts). A namespace or detail outside its shape
//   is stored as NULL rather than refused, so a halt is never lost to the
//   shape of its evidence.
// - The first cause is kept. A mark is a compare-and-set from RUNNING, so a
//   second halt while HALTED changes nothing.
// - No skip. Clearing is a compare-and-set from HALTED with the stored code,
//   after the cause is fixed; the kept outbox rows are then mirrored in
//   order (plan §8.1 and §15). Nothing here deletes an outbox row.

import type { SqlClient, SqlQueryable } from "../sql/client.ts";
import type { ReverseHaltKind } from "./classify.ts";

export type ReverseState = "RUNNING" | "HALTED";

/** sync.mirror_consumer's row. Every text field is a code, a namespace or an operator name. */
export interface ReverseStateRow {
  readonly state: ReverseState;
  readonly haltCode: string | null;
  readonly haltKind: ReverseHaltKind | null;
  readonly haltNs: string | null;
  readonly haltDetail: string | null;
  readonly haltedAt: Date | null;
  readonly clearedAt: Date | null;
  readonly clearedReason: string | null;
  readonly clearedBy: string | null;
  readonly updatedAt: Date;
}

/** One halt's value-free cause, as a ReverseError and its classification carry it. */
export interface ReverseHalt {
  /** A ReverseError code. */
  readonly code: string;
  readonly kind: ReverseHaltKind;
  readonly ns: string | null;
  readonly detail: number | string | null;
}

export type ReverseStateErrorCode =
  /** clearReverseHalt found no HALTED row with the expected code. */
  | "halt-changed"
  /** A halt code or kind, or a clear reason, outside its shape. */
  | "bad-reason"
  /** An operator that is not a lowercase name ([a-z0-9._-], at most 64). */
  | "bad-operator"
  /** sync.mirror_consumer has no row: the reverse schema is not installed. */
  | "not-installed"
  /** A stored row this module did not write. */
  | "bad-row";

export class ReverseStateError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly code: ReverseStateErrorCode;

  constructor(code: ReverseStateErrorCode) {
    super(code);
    this.name = "ReverseStateError";
    this.code = code;
  }
}

/** A ReverseError code, and so a halt code or clear reason. */
const CODE = /^[a-z][a-z0-9-]{0,63}$/;
/** A detail: a number, a SQLSTATE, a group or class name. The pager's code shape. */
const DETAIL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** `db.collection`, the pager's namespace shape. */
const NAMESPACE = /^[A-Za-z0-9_-]{1,63}\.[A-Za-z0-9_.-]{1,200}$/;
/** The operator shape of src/config.ts, the forward store and the ledger. */
const OPERATOR = /^[a-z0-9._-]{1,64}$/;
const KINDS: readonly string[] = ["rejection", "refusal", "transient", "unexpected"];
/** A mark or clear waits at most this long behind a consumer's batch lock. */
const LOCK_TIMEOUT = "SET LOCAL lock_timeout = '5s'";

interface Row extends Record<string, unknown> {
  readonly state: string;
  readonly halt_code: string | null;
  readonly halt_kind: string | null;
  readonly halt_ns: string | null;
  readonly halt_detail: string | null;
  readonly halted_ms: bigint | null;
  readonly cleared_ms: bigint | null;
  readonly cleared_reason: string | null;
  readonly cleared_by: string | null;
  readonly updated_ms: bigint | null;
}

const ms = (column: string, as: string) => `floor(extract(epoch FROM ${column}) * 1000)::int8 AS ${as}`;

const SELECT_ROW = `SELECT state, halt_code, halt_kind, halt_ns, halt_detail,
  ${ms("halted_at", "halted_ms")}, ${ms("cleared_at", "cleared_ms")},
  cleared_reason, cleared_by, ${ms("updated_at", "updated_ms")}
FROM sync.mirror_consumer WHERE id = 1`;

const dateOf = (value: bigint | null) => (value === null ? null : new Date(Number(value)));

/** The state row; throws ReverseStateError not-installed without one, bad-row for one it cannot read. */
export async function loadReverseState(q: SqlQueryable): Promise<ReverseStateRow> {
  const { rows } = await q.query<Row>(SELECT_ROW);
  const row = rows[0];
  if (row === undefined) throw new ReverseStateError("not-installed");
  if (row.state !== "RUNNING" && row.state !== "HALTED") throw new ReverseStateError("bad-row");
  if (row.halt_kind !== null && !KINDS.includes(row.halt_kind)) throw new ReverseStateError("bad-row");
  if (row.updated_ms === null) throw new ReverseStateError("bad-row");
  return {
    state: row.state,
    haltCode: row.halt_code,
    haltKind: row.halt_kind as ReverseHaltKind | null,
    haltNs: row.halt_ns,
    haltDetail: row.halt_detail,
    haltedAt: dateOf(row.halted_ms),
    clearedAt: dateOf(row.cleared_ms),
    clearedReason: row.cleared_reason,
    clearedBy: row.cleared_by,
    updatedAt: dateOf(row.updated_ms)!,
  };
}

function detailOf(detail: number | string | null): string | null {
  if (typeof detail === "number") return Number.isInteger(detail) && DETAIL.test(String(detail)) ? String(detail) : null;
  return typeof detail === "string" && DETAIL.test(detail) ? detail : null;
}

/**
 * Marks the row HALTED with `halt`, unless it already is: the first cause is
 * kept. Resolves true when this call marked it, false when it was already
 * HALTED. Throws ReverseStateError bad-reason for a code or kind outside its
 * shape, not-installed without a row, or the SqlError of a failed statement
 * (42501 without SELECT and UPDATE on the table; 55P03 after 5 s behind a
 * consumer's batch lock).
 */
export async function markReverseHalted(sql: SqlClient, halt: ReverseHalt): Promise<boolean> {
  const { code, kind } = halt;
  if (typeof code !== "string" || !CODE.test(code)) throw new ReverseStateError("bad-reason");
  if (typeof kind !== "string" || !KINDS.includes(kind)) throw new ReverseStateError("bad-reason");
  const ns = typeof halt.ns === "string" && NAMESPACE.test(halt.ns) ? halt.ns : null;
  const detail = detailOf(halt.detail);
  return sql.transaction(async (tx) => {
    await tx.query(LOCK_TIMEOUT);
    const { rows } = await tx.query(
      `UPDATE sync.mirror_consumer SET
         state = 'HALTED', halt_code = $1::text, halt_kind = $2::text, halt_ns = $3::text, halt_detail = $4::text,
         halted_at = now(), updated_at = now()
       WHERE id = 1 AND state = 'RUNNING'
       RETURNING id`,
      [code, kind, ns, detail],
    );
    if (rows.length === 1) return true;
    const present = await tx.query("SELECT 1 FROM sync.mirror_consumer WHERE id = 1");
    if (present.rows.length === 0) throw new ReverseStateError("not-installed");
    return false;
  });
}

/**
 * HALTED with exactly `reason` (the stored halt code) back to RUNNING,
 * recording who cleared it, when and why. A compare-and-set: a RUNNING row or
 * a different halt matches nothing and throws ReverseStateError
 * halt-changed. It writes only this row; the kept outbox rows are mirrored
 * by the next batch. Production use needs the founder's approval (the wiring
 * slice adds the command).
 */
export async function clearReverseHalt(
  sql: SqlClient,
  clear: { readonly reason: string; readonly operator: string },
): Promise<void> {
  const { reason, operator } = clear;
  if (typeof reason !== "string" || !CODE.test(reason)) throw new ReverseStateError("bad-reason");
  if (typeof operator !== "string" || !OPERATOR.test(operator)) throw new ReverseStateError("bad-operator");
  const cleared = await sql.transaction(async (tx) => {
    await tx.query(LOCK_TIMEOUT);
    const { rows } = await tx.query(
      `UPDATE sync.mirror_consumer SET
         state = 'RUNNING', halt_code = NULL, halt_kind = NULL, halt_ns = NULL, halt_detail = NULL, halted_at = NULL,
         cleared_at = now(), cleared_reason = $1::text, cleared_by = $2::text, updated_at = now()
       WHERE id = 1 AND state = 'HALTED' AND halt_code = $1::text
       RETURNING id`,
      [reason, operator],
    );
    return rows.length === 1;
  });
  if (!cleared) throw new ReverseStateError("halt-changed");
}
