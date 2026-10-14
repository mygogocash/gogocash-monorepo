// The bridge's checkpoint (#3020 S2 and S4; plan sections 6.1, 7, 7.1, 7.3
// and 7.4): one row in sync.checkpoint holding the state, the reason code,
// the last committed resume token and the start bounds, plus the control
// columns (start mode, halt kind, the Route C stale mark, the last
// clear-halt and the writer epoch), and the idempotent DDL that creates them
// (./sync-schema.sql, then ./control-schema.sql), run only when one of its
// objects is missing, so a role without CREATE can init. The applier
// advances the token inside each group's transaction and the writer lock
// claims the epoch (./writer-lock.ts); this store only initialises, reads,
// marks and clears the state, and a `run` mark carries the epoch as a fence.
//
// It also writes the caught-up heartbeat (W1 S4a): `run` attests, under its
// fence and only while STREAMING, that it is caught up with Mongo through a
// cluster time, stamped with the database clock of that one statement. Every
// change of state clears it in the same UPDATE, so a halted, re-seeding or
// newly cleared bridge attests nothing until it is caught up again, and one
// that stopped or crashed stops renewing it: the admin session snapshot ages
// the stamp on the database clock alone (packages/db
// src/ddl/admin-session.ts).
//
// Reasons and operator names are value-free. The stored token embeds
// document ids, so it is never printed.

import { readFileSync } from "node:fs";

import {
  compareTs,
  type OplogTs,
} from "../../../../packages/data-model/src/archive/oplog.ts";
import type { SqlClient, SqlParam, SqlQueryable } from "../sql/client.ts";

export type BridgeState = "STREAMING" | "HALTED" | "RESEED_REQUIRED";

/** How init derived the start (plan §6.1); the same union as src/config.ts. */
export type StartMode = "archive-oplog" | "empty-oplog-fallback";

/**
 * Where a halt came from: a pre-open verdict, a MongoServerError, a
 * CaptureError, a HaltError from the applier, or anything else. clear-halt
 * reads it to decide what the probe must show.
 */
export type HaltKind = "pre-open" | "server" | "capture" | "apply" | "unexpected";

export interface ControlState {
  readonly startMode: StartMode;
  /** Null unless HALTED by a mark that named its kind. */
  readonly haltKind: HaltKind | null;
  /** The group_max_cluster_time of the last checkpoint_history row; null before the first group. */
  readonly resumeAt: OplogTs | null;
  /** When the first RESEED_REQUIRED marked Route C readers stale; null until then. */
  readonly routeCStaleSince: Date | null;
}

export interface ResumePoint {
  readonly state: BridgeState;
  readonly reason: string | null;
  /** The last committed group's resume token; null before the first group. */
  readonly token: Uint8Array | null;
  readonly startAt: OplogTs;
  readonly t0: OplogTs;
}

export interface CheckpointStore {
  /**
   * Creates the STREAMING row, recording the start mode (archive-oplog by
   * default); throws StoreError('already-initialised') when one exists.
   */
  init(bounds: {
    readonly startAt: OplogTs;
    readonly t0: OplogTs;
    readonly mode?: StartMode;
  }): Promise<void>;
  load(): Promise<ResumePoint | null>;
  /** The control columns and the resume point; null when never initialised. */
  loadControl(): Promise<ControlState | null>;
  /**
   * Sets RESEED_REQUIRED and, in the same UPDATE, the Route C stale mark,
   * which keeps its first time and reason. With a fence, only while the
   * writer epoch is the fence's (StoreError writer-epoch-fenced otherwise).
   */
  markReseedRequired(code: string, fence?: WriterFence): Promise<void>;
  /**
   * Sets HALTED with its kind, except over RESEED_REQUIRED, which a halt never
   * downgrades. With a fence, only while the writer epoch is the fence's.
   */
  markHalted(code: string, kind?: HaltKind, fence?: WriterFence): Promise<void>;
  /**
   * HALTED with exactly `reason` back to STREAMING, recording the clear.
   * Throws StoreError('halt-changed') when the row is not HALTED with that
   * reason, so it never acts over RESEED_REQUIRED.
   */
  clearHalt(clear: { readonly reason: string; readonly operator: string }): Promise<void>;
  /**
   * A finished re-seed (plan §7.3): RESEED_REQUIRED back to STREAMING on a
   * fresh archive-derived start, with the Route C stale mark and resume
   * token cleared. Throws StoreError('not-reseed-required') when the row is
   * not RESEED_REQUIRED. Checkpoint history is left as evidence; the next
   * stream starts at the new bounds with no token.
   */
  completeReseed(bounds: {
    readonly startAt: OplogTs;
    readonly t0: OplogTs;
    readonly mode?: StartMode;
    readonly operator: string;
  }): Promise<void>;
  /**
   * The caught-up heartbeat (W1 S4a): sets caught_up_at to the database
   * clock (statement_timestamp() of this one statement, run on its own,
   * outside any group transaction) and caught_up_through to `through`, only
   * while the row is STREAMING, the writer epoch is the fence's and `through`
   * is not before the stored mark. True when it wrote. False, never an
   * error, when the row is not STREAMING, another epoch holds the lock, the
   * mark would move back, or there is no row. A `through` the int64 column
   * cannot order rejects (ts-out-of-range), as does a SQL failure. Leaves
   * updated_at alone, which keeps meaning that the state or the token changed.
   */
  markCaughtUp(through: OplogTs, fence: WriterFence): Promise<boolean>;
  /**
   * Clears the heartbeat stamp (caught_up_at) this writer wrote at exactly
   * `through`, keeping the mark (W1 S4a security review L1). The bridge uses
   * it when a markCaughtUp finished after its evidence went stale, so a stamp
   * never rests on stale evidence. True when it cleared; false, writing
   * nothing, for another writer epoch or another mark (a newer stamp stands).
   */
  clearCaughtUp(through: OplogTs, fence: WriterFence): Promise<boolean>;
}

/**
 * The writer epoch a `run` process claimed with its lock (#3020, #3012;
 * ./writer-lock.ts): a fenced mark lands only while it is still current, so a
 * process whose lock was taken over never marks the holder's store.
 */
export interface WriterFence {
  readonly epoch: bigint;
}

export type StoreErrorCode =
  | "already-initialised"
  | "not-initialised"
  /** startAt after t0. */
  | "bad-bounds"
  /** A reason that is not a short code (letters, digits, '.', '_' and '-'). */
  | "bad-reason"
  /** An operator that is not a lowercase name ([a-z0-9._-], at most 64). */
  | "bad-operator"
  | "bad-start-mode"
  | "bad-halt-kind"
  /** clearHalt found no HALTED row with the expected reason. */
  | "halt-changed"
  /** completeReseed found no RESEED_REQUIRED row. */
  | "not-reseed-required"
  /** A fenced mark found another writer epoch: another process holds the writer lock. */
  | "writer-epoch-fenced"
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
 * The `_src_ts` of a snapshot row, and the raw.docs cluster_time the loader
 * (#3022) writes for it: the stream start. Under the empty-oplog fallback
 * every snapshot row gets the start (plan §6.1), so the first group, at a
 * clusterTime at or after the start, never trips the regression guard.
 */
export function snapshotSrcTs(bounds: { readonly startAt: OplogTs }): bigint {
  return tsToInt64(bounds.startAt);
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

/** The operator shape of src/config.ts and the ledger. */
const OPERATOR = /^[a-z0-9._-]{1,64}$/;

const START_MODES: readonly string[] = ["archive-oplog", "empty-oplog-fallback"];
const HALT_KINDS: readonly string[] = ["pre-open", "server", "capture", "apply", "unexpected"];

function oneOf<T extends string>(value: unknown, allowed: readonly string[], code: StoreErrorCode): T {
  if (typeof value !== "string" || !allowed.includes(value)) throw new StoreError(code);
  return value as T;
}

const SCHEMA_FILES = [
  new URL("./sync-schema.sql", import.meta.url),
  new URL("./control-schema.sql", import.meta.url),
];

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

/** What applySyncSchema did: ran the DDL, or found every object it creates and ran none. */
export type SchemaOutcome = "applied" | "present";

/** The object one DDL statement creates when it is missing: a schema, a table or a column. */
interface SchemaObject {
  readonly schema: string;
  readonly table: string | null;
  readonly column: string | null;
}

const IDENT = "([a-z_][a-z0-9_]*)";
const CREATE_SCHEMA = new RegExp(`^CREATE SCHEMA IF NOT EXISTS ${IDENT}$`);
const CREATE_TABLE = new RegExp(`^CREATE TABLE IF NOT EXISTS ${IDENT}\\.${IDENT} \\(`);
const ADD_COLUMN = new RegExp(`^ALTER TABLE ${IDENT}\\.${IDENT} ADD COLUMN IF NOT EXISTS ${IDENT} `);

/** The object `statement` creates, or null for a statement of another shape, whose effect cannot be checked. */
function objectOf(statement: string): SchemaObject | null {
  const schema = CREATE_SCHEMA.exec(statement);
  if (schema !== null) return { schema: schema[1]!, table: null, column: null };
  const table = CREATE_TABLE.exec(statement);
  if (table !== null) return { schema: table[1]!, table: table[2]!, column: null };
  const column = ADD_COLUMN.exec(statement);
  if (column !== null) return { schema: column[1]!, table: column[2]!, column: column[3]! };
  return null;
}

const objectKey = (schema: string, table: string | null, column: string | null) =>
  JSON.stringify([schema, table, column]);

/**
 * True when every statement is a CREATE SCHEMA, CREATE TABLE or ADD COLUMN
 * ... IF NOT EXISTS whose object already exists, so applying the DDL would
 * change nothing. A table counts as present under any relation kind and a
 * column under any type, as IF NOT EXISTS itself decides. One read of
 * pg_catalog, which PUBLIC may read, so it needs no grant.
 */
async function schemaPresent(sql: SqlQueryable, ddl: readonly string[]): Promise<boolean> {
  const objects = ddl.map(objectOf);
  if (objects.some((object) => object === null)) return false;
  const wanted = objects as SchemaObject[];
  const schemas = [...new Set(wanted.map((object) => object.schema))];
  const tables = [...new Set(wanted.flatMap((object) => (object.table === null ? [] : [object.table])))];
  const { rows } = await sql.query<{ schema_name: string; table_name: string | null; column_name: string | null }>(
    `SELECT n.nspname::text AS schema_name, c.relname::text AS table_name, a.attname::text AS column_name
     FROM pg_catalog.pg_namespace n
     LEFT JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = ANY($2::text[])
     LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE n.nspname = ANY($1::text[])`,
    [schemas, tables],
  );
  const found = new Set<string>();
  for (const row of rows) {
    found.add(objectKey(row.schema_name, null, null));
    if (row.table_name === null) continue;
    found.add(objectKey(row.schema_name, row.table_name, null));
    if (row.column_name !== null) found.add(objectKey(row.schema_name, row.table_name, row.column_name));
  }
  return wanted.every((object) => found.has(objectKey(object.schema, object.table, object.column)));
}

/**
 * Creates the sync and raw schemas and tables, then the control columns, that
 * do not exist yet, in one transaction; safe to repeat. When every one of
 * them exists it runs no DDL and returns "present", so `init` as a role that
 * may not create in those schemas, or own their tables (the least-privilege
 * bridge_rw, test/support/bridge-rw-grants.sql), records its bounds on a
 * schema the owner created. With any object missing it runs the whole DDL
 * and returns "applied"; for such a role that fails with SQLSTATE 42501,
 * because Postgres checks the CREATE privilege or the table's ownership
 * before it looks for an existing object, and the transaction rolls back.
 */
export async function applySyncSchema(sql: SqlClient): Promise<SchemaOutcome> {
  const ddl = SCHEMA_FILES.flatMap((file) => statements(readFileSync(file, "utf8")));
  if (await schemaPresent(sql, ddl)) return "present";
  await sql.transaction(async (tx) => {
    for (const statement of ddl) await tx.query(statement);
  });
  return "applied";
}

const STATES: readonly string[] = ["STREAMING", "HALTED", "RESEED_REQUIRED"];

/**
 * Every change of state sets these in its own UPDATE: the caught-up heartbeat
 * attests the state it was written in, so a new state must be attested again.
 */
const CLEAR_CAUGHT_UP = "caught_up_at = NULL, caught_up_through = NULL";

export function createCheckpointStore(sql: SqlClient): CheckpointStore {
  const mark = async (sets: string, params: readonly SqlParam[], guard: string, fence: WriterFence | undefined) => {
    const epochAt = params.length + 1;
    const { rows } = await sql.query(
      `UPDATE sync.checkpoint SET ${sets}, updated_at = now()
       WHERE id = 1 ${guard}${fence === undefined ? "" : ` AND writer_epoch = $${epochAt}::bigint`} RETURNING id`,
      fence === undefined ? params : [...params, fence.epoch],
    );
    if (rows.length === 1) return;
    const exists = await sql.query<{ writer_epoch: bigint }>("SELECT writer_epoch FROM sync.checkpoint WHERE id = 1");
    const row = exists.rows[0];
    if (row === undefined) throw new StoreError("not-initialised");
    if (fence !== undefined && row.writer_epoch !== fence.epoch) throw new StoreError("writer-epoch-fenced");
  };

  return {
    async init({ startAt, t0, mode = "archive-oplog" }) {
      const start = tsToInt64(startAt);
      const end = tsToInt64(t0);
      if (compareTs(startAt, t0) > 0) throw new StoreError("bad-bounds");
      const startMode = oneOf<StartMode>(mode, START_MODES, "bad-start-mode");
      const { rows } = await sql.query(
        `INSERT INTO sync.checkpoint (id, state, reason, resume_token, start_at, t0, last_seq, start_mode)
         VALUES (1, 'STREAMING', NULL, NULL, $1, $2, NULL, $3::text)
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [start, end, startMode],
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

    async loadControl() {
      // The stale time as whole epoch milliseconds, so both adapters read it
      // the same way whatever their timestamptz parser.
      const { rows } = await sql.query<Record<string, unknown>>(
        `SELECT c.start_mode, c.halt_kind,
                floor(extract(epoch FROM c.route_c_stale_since) * 1000)::bigint AS stale_ms,
                (SELECT h.group_max_cluster_time FROM sync.checkpoint_history h
                 ORDER BY h.seq DESC LIMIT 1) AS resume_at
         FROM sync.checkpoint c WHERE c.id = 1`,
      );
      const row = rows[0];
      if (row === undefined) return null;
      const { start_mode: startMode, halt_kind: haltKind, stale_ms: staleMs, resume_at: resumeAt } = row;
      if (
        typeof startMode !== "string" ||
        !START_MODES.includes(startMode) ||
        (haltKind !== null && (typeof haltKind !== "string" || !HALT_KINDS.includes(haltKind))) ||
        (staleMs !== null && typeof staleMs !== "bigint") ||
        (resumeAt !== null && typeof resumeAt !== "bigint")
      ) {
        throw new StoreError("bad-row");
      }
      return {
        startMode: startMode as StartMode,
        haltKind: haltKind as HaltKind | null,
        resumeAt: resumeAt === null ? null : int64ToTs(resumeAt as bigint),
        routeCStaleSince: staleMs === null ? null : new Date(Number(staleMs)),
      };
    },

    // One UPDATE: the state and the stale mark land together or not at all.
    // The mark keeps its first time and reason; only a re-seed's new
    // checkpoint starts without one.
    markReseedRequired: (code, fence) =>
      mark(
        `state = 'RESEED_REQUIRED', reason = $1, halt_kind = NULL,
         route_c_stale_since = COALESCE(route_c_stale_since, now()),
         route_c_stale_reason = COALESCE(route_c_stale_reason, $1),
         ${CLEAR_CAUGHT_UP}`,
        [reasonOf(code)],
        "",
        fence,
      ),

    // Over RESEED_REQUIRED the update matches no row and the row stays as it is.
    markHalted: async (code, kind, fence) => {
      const reason = reasonOf(code);
      const haltKind = kind === undefined ? null : oneOf<HaltKind>(kind, HALT_KINDS, "bad-halt-kind");
      await mark(
        `state = 'HALTED', reason = $1, halt_kind = $2::text, ${CLEAR_CAUGHT_UP}`,
        [reason, haltKind],
        "AND state <> 'RESEED_REQUIRED'",
        fence,
      );
    },

    async clearHalt({ reason, operator }) {
      const expected = reasonOf(reason);
      if (typeof operator !== "string" || !OPERATOR.test(operator)) throw new StoreError("bad-operator");
      // Compare-and-set: the halt the operator checked is the one cleared,
      // and RESEED_REQUIRED, STREAMING or a changed reason match no row.
      const { rows } = await sql.query(
        `UPDATE sync.checkpoint SET
           state = 'STREAMING', reason = NULL, halt_kind = NULL,
           cleared_at = now(), cleared_reason = $1, cleared_by = $2, updated_at = now(),
           ${CLEAR_CAUGHT_UP}
         WHERE id = 1 AND state = 'HALTED' AND reason = $1
         RETURNING id`,
        [expected, operator],
      );
      if (rows.length !== 1) throw new StoreError("halt-changed");
    },

    async completeReseed({ startAt, t0, mode = "archive-oplog", operator }) {
      if (typeof operator !== "string" || !OPERATOR.test(operator)) throw new StoreError("bad-operator");
      const start = tsToInt64(startAt);
      const end = tsToInt64(t0);
      if (compareTs(startAt, t0) > 0) throw new StoreError("bad-bounds");
      const startMode = oneOf<StartMode>(mode, START_MODES, "bad-start-mode");
      // Compare-and-set: only a RESEED_REQUIRED row becomes the fresh start.
      // History stays; the resume token and Route C stale mark do not.
      const { rows } = await sql.query(
        `UPDATE sync.checkpoint SET
           state = 'STREAMING', reason = NULL, halt_kind = NULL,
           resume_token = NULL, last_seq = NULL,
           start_at = $1, t0 = $2, start_mode = $3::text,
           route_c_stale_since = NULL, route_c_stale_reason = NULL,
           cleared_at = now(), cleared_reason = 'reseed-complete', cleared_by = $4,
           updated_at = now(),
           ${CLEAR_CAUGHT_UP}
         WHERE id = 1 AND state = 'RESEED_REQUIRED'
         RETURNING id`,
        [start, end, startMode, operator],
      );
      if (rows.length !== 1) {
        const exists = await sql.query("SELECT id FROM sync.checkpoint WHERE id = 1");
        if (exists.rows.length === 0) throw new StoreError("not-initialised");
        throw new StoreError("not-reseed-required");
      }
    },

    // One statement on its own, never inside a group's transaction, so
    // statement_timestamp() is when the attestation was made, never earlier
    // evidence. Only the bigint mark and the epoch are sent: no time crosses
    // from the bridge, so the admin gate compares the database clock with
    // itself. The guard makes a refused write a no-op, never an error.
    async markCaughtUp(through, fence) {
      const attested = tsToInt64(through);
      const { rows } = await sql.query(
        `UPDATE sync.checkpoint
            SET caught_up_at = statement_timestamp(), caught_up_through = $1::bigint
          WHERE id = 1 AND state = 'STREAMING' AND writer_epoch = $2::bigint
            AND (caught_up_through IS NULL OR caught_up_through <= $1::bigint)
          RETURNING id`,
        [attested, fence.epoch],
      );
      return rows.length === 1;
    },

    // Only the stamp: the mark stays, so it still never moves back, and the
    // snapshot reads no heartbeat until the next markCaughtUp stamps again.
    async clearCaughtUp(through, fence) {
      const { rows } = await sql.query(
        `UPDATE sync.checkpoint
            SET caught_up_at = NULL
          WHERE id = 1 AND writer_epoch = $2::bigint AND caught_up_through = $1::bigint
          RETURNING id`,
        [tsToInt64(through), fence.epoch],
      );
      return rows.length === 1;
    },
  };
}
