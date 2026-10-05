// K1 (#3017): read the slice of sync.checkpoint_history that the compare
// point needs. The table is written by the #3020 bridge (one row per applied
// group, in order); test/support/sync-schema.sql mirrors its DDL.
//
// Three reads, each a primary-key-ordered LIMIT 1, so the cost does not grow
// with the table: the first row (to tell "T0 before the history" from "no
// row at or before T0"), the last row at or before T0, and the row after it.
// The window cannot prove that the whole table is ordered by clusterTime;
// that is the bridge's invariant (#3020, plan section 7.1), and the restored
// seq guard (provider.ts) aborts a night whose restore point is wrong.

import type { OplogTs } from "../../../../packages/data-model/src/archive/index.ts";
import type { SqlQueryable } from "../sql/session.ts";

export interface CheckpointHistoryRow {
  readonly seq: bigint;
  /** The group's highest clusterTime, as oplogTsKey encodes it. */
  readonly groupMaxClusterTime: bigint;
  /** pg_lsn as Postgres prints it, for example `0/3B10`. */
  readonly lsnBefore: string;
  /** committed_at in microseconds since the epoch (the transaction start time). */
  readonly committedAtUs: bigint;
}

const UINT32_MAX = 0xffff_ffff;

function isUint32(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= UINT32_MAX;
}

/**
 * A BSON Timestamp as one integer that orders as the timestamp does:
 * (t << 32) | i, the bridge's group_max_cluster_time encoding. Throws a
 * RangeError, naming no value, unless t and i are both uint32.
 *
 * The column is int8, so a key whose t is 2^31 or more (after 2038) does not
 * fit in it; such a key fails the SQL bind rather than wrapping.
 */
export function oplogTsKey(ts: OplogTs): bigint {
  if (!isUint32(ts.t) || !isUint32(ts.i)) {
    throw new RangeError("oplog timestamp t and i must be uint32");
  }
  return (BigInt(ts.t) << 32n) | BigInt(ts.i);
}

const COLUMNS = `seq, group_max_cluster_time, lsn_before::text AS lsn_before,
       (extract(epoch FROM committed_at) * 1000000)::bigint AS committed_at_us`;

const FIRST = `SELECT ${COLUMNS}
  FROM sync.checkpoint_history
 ORDER BY seq ASC LIMIT 1`;

const AT_OR_BEFORE = `SELECT ${COLUMNS}
  FROM sync.checkpoint_history
 WHERE group_max_cluster_time <= $1 ORDER BY seq DESC LIMIT 1`;

const NEXT = `SELECT ${COLUMNS}
  FROM sync.checkpoint_history
 WHERE seq > $1 ORDER BY seq ASC LIMIT 1`;

interface HistoryRecord extends Record<string, unknown> {
  readonly seq: unknown;
  readonly group_max_cluster_time: unknown;
  readonly lsn_before: unknown;
  readonly committed_at_us: unknown;
}

function bigintColumn(value: unknown, column: string): bigint {
  // The adapter contract makes every int8 a bigint; a number here means an
  // adapter without the int8 parser, whose large values would be rounded.
  if (typeof value !== "bigint") throw new TypeError(`${column} is not an int8 bigint`);
  return value;
}

function toRow(record: HistoryRecord): CheckpointHistoryRow {
  if (typeof record.lsn_before !== "string") throw new TypeError("lsn_before is not text");
  return {
    seq: bigintColumn(record.seq, "seq"),
    groupMaxClusterTime: bigintColumn(record.group_max_cluster_time, "group_max_cluster_time"),
    lsnBefore: record.lsn_before,
    committedAtUs: bigintColumn(record.committed_at_us, "committed_at_us"),
  };
}

async function one(session: SqlQueryable, text: string, param?: bigint): Promise<CheckpointHistoryRow | null> {
  const { rows } = await session.query<HistoryRecord>(text, param === undefined ? [] : [param]);
  return rows.length === 0 ? null : toRow(rows[0]!);
}

/**
 * The rows selectComparePoint needs for T0, deduped and ascending by seq:
 * the first row, the last row whose group_max_cluster_time is at or before
 * t0Key, and the row after that one. An empty table gives an empty window.
 */
export async function readHistoryWindow(session: SqlQueryable, t0Key: bigint): Promise<CheckpointHistoryRow[]> {
  const window: CheckpointHistoryRow[] = [];
  const add = (row: CheckpointHistoryRow | null) => {
    if (row !== null && !window.some((kept) => kept.seq === row.seq)) window.push(row);
  };

  add(await one(session, FIRST));
  const atOrBefore = await one(session, AT_OR_BEFORE, t0Key);
  add(atOrBefore);
  if (atOrBefore !== null) add(await one(session, NEXT, atOrBefore.seq));

  return window.sort((a, b) => (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0));
}
