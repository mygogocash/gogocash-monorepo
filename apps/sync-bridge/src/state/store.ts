// The bridge's checkpoint (#3020 S2; plan sections 7.1 and 7.4): one row in
// sync.checkpoint holding the state, the reason code, the last committed
// resume token and the start bounds, plus the idempotent DDL that creates it
// (./sync-schema.sql). The applier advances the token inside each group's
// transaction; this store only initialises, reads and marks the state.
//
// Reasons are value-free codes. The stored token embeds document ids, so it
// is never printed.

import { readFileSync } from "node:fs";

import {
  compareTs,
  type OplogTs,
} from "../../../../packages/data-model/src/archive/oplog.ts";
import type { SqlClient } from "../sql/client.ts";

export type BridgeState = "STREAMING" | "HALTED" | "RESEED_REQUIRED";

export interface ResumePoint {
  readonly state: BridgeState;
  readonly reason: string | null;
  /** The last committed group's resume token; null before the first group. */
  readonly token: Uint8Array | null;
  readonly startAt: OplogTs;
  readonly t0: OplogTs;
}

export interface CheckpointStore {
  /** Creates the STREAMING row; throws StoreError('already-initialised') when one exists. */
  init(bounds: { readonly startAt: OplogTs; readonly t0: OplogTs }): Promise<void>;
  load(): Promise<ResumePoint | null>;
  markReseedRequired(code: string): Promise<void>;
  /** Sets HALTED, except over RESEED_REQUIRED, which a halt never downgrades. */
  markHalted(code: string): Promise<void>;
}

export type StoreErrorCode =
  | "already-initialised"
  | "not-initialised"
  /** startAt after t0. */
  | "bad-bounds"
  /** A reason that is not a short code (letters, digits, '.', '_' and '-'). */
  | "bad-reason"
  /** A timestamp the int64 column cannot order (t past 2^31 - 1, in 2038). */
  | "ts-out-of-range"
  /** A stored row the store did not write. */
  | "bad-row";

export class StoreError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly code: StoreErrorCode;

  constructor(code: StoreErrorCode) {
    super(code);
    this.name = "StoreError";
    this.code = code;
  }
}

const UINT32_MAX = 0xffff_ffff;
/** The high word stays below the sign bit, so the bigint orders as the timestamp. */
const T_MAX = 0x7fff_ffff;
const LOW_WORD = 0xffff_ffffn;

/** An OplogTs as the int64 the sync tables hold: (t << 32) | i. */
export function tsToInt64(ts: OplogTs): bigint {
  const { t, i } = ts;
  if (
    !Number.isInteger(t) ||
    !Number.isInteger(i) ||
    t < 0 ||
    t > T_MAX ||
    i < 0 ||
    i > UINT32_MAX
  ) {
    throw new StoreError("ts-out-of-range");
  }
  return (BigInt(t) << 32n) | BigInt(i);
}

export function int64ToTs(value: bigint): OplogTs {
  if (value < 0n) throw new StoreError("ts-out-of-range");
  return { t: Number(value >> 32n), i: Number(value & LOW_WORD) };
}

/**
 * The code shape src/main.ts prints and stores: a pre-open code such as
 * START_BEFORE_OPLOG, a server codeName such as ChangeStreamHistoryLost, or a
 * halt code such as src-ts-regressed. No spaces, quotes or @, so a value
 * cannot pass for a code.
 */
const REASON = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function reasonOf(code: string): string {
  if (typeof code !== "string" || !REASON.test(code)) {
    throw new StoreError("bad-reason");
  }
  return code;
}

const SCHEMA_FILE = new URL("./sync-schema.sql", import.meta.url);

/** The DDL's statements: comment lines dropped, split at a line-final `;`. */
function statements(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*$/m)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
}

/** Creates the sync and raw schemas and tables that do not exist yet; safe to repeat. */
export async function applySyncSchema(sql: SqlClient): Promise<void> {
  const ddl = statements(readFileSync(SCHEMA_FILE, "utf8"));
  await sql.transaction(async (tx) => {
    for (const statement of ddl) await tx.query(statement);
  });
}

const STATES: readonly string[] = ["STREAMING", "HALTED", "RESEED_REQUIRED"];

export function createCheckpointStore(sql: SqlClient): CheckpointStore {
  const mark = async (state: BridgeState, code: string, guard: string) => {
    const reason = reasonOf(code);
    const { rows } = await sql.query(
      `UPDATE sync.checkpoint SET state = $1, reason = $2, updated_at = now()
       WHERE id = 1 ${guard} RETURNING id`,
      [state, reason],
    );
    if (rows.length === 1) return;
    const exists = await sql.query("SELECT 1 FROM sync.checkpoint WHERE id = 1");
    if (exists.rows.length === 0) throw new StoreError("not-initialised");
  };

  return {
    async init({ startAt, t0 }) {
      const start = tsToInt64(startAt);
      const end = tsToInt64(t0);
      if (compareTs(startAt, t0) > 0) throw new StoreError("bad-bounds");
      const { rows } = await sql.query(
        `INSERT INTO sync.checkpoint (id, state, reason, resume_token, start_at, t0, last_seq)
         VALUES (1, 'STREAMING', NULL, NULL, $1, $2, NULL)
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [start, end],
      );
      if (rows.length !== 1) throw new StoreError("already-initialised");
    },

    async load() {
      const { rows } = await sql.query<Record<string, unknown>>(
        `SELECT state, reason, resume_token, start_at, t0
         FROM sync.checkpoint WHERE id = 1`,
      );
      const row = rows[0];
      if (row === undefined) return null;
      const { state, reason, resume_token: token, start_at: startAt, t0 } = row;
      if (
        typeof state !== "string" ||
        !STATES.includes(state) ||
        (reason !== null && typeof reason !== "string") ||
        (token !== null && !(token instanceof Uint8Array)) ||
        typeof startAt !== "bigint" ||
        typeof t0 !== "bigint"
      ) {
        throw new StoreError("bad-row");
      }
      return {
        state: state as BridgeState,
        reason: reason as string | null,
        token: token === null ? null : new Uint8Array(token as Uint8Array),
        startAt: int64ToTs(startAt),
        t0: int64ToTs(t0),
      };
    },

    markReseedRequired: (code) => mark("RESEED_REQUIRED", code, ""),

    // Over RESEED_REQUIRED the update matches no row and the row stays as it is.
    markHalted: (code) => mark("HALTED", code, "AND state <> 'RESEED_REQUIRED'"),
  };
}
