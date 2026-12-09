import {
  isPgUniqueViolation,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  SchedulerHealthPort,
  type FlowHealthStamp,
  type HeartbeatBeat,
  type HeartbeatBeatResult,
  type StoredFlowHealth,
  type StoredHeartbeat,
} from './scheduler-health.port';
import type { ScheduledFlowKey } from './schemas/scheduled-flow-health.schema';

/** A heartbeat as the raw read returns it. */
type HeartbeatRow = {
  _id: string;
  owner_token: string;
  beat_at: Date;
  boot_at: Date;
  createdAt: Date;
  updatedAt: Date;
};

/** A flow row as the raw read returns it. `last_ok_at` is null when unset. */
type FlowRow = {
  _id: string;
  last_run_at: Date;
  last_outcome: 'ok' | 'failed';
  last_ok_at: Date | null;
  last_error: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * `SchedulerHealthPort` on PostgreSQL through direct `pg` (`pg-sql.ts`,
 * #6416 Part 1c, #6529 3A), from
 * `data-access/postgres/migrations/0013_scheduler_health.sql`.
 * It does the same as `MongoSchedulerHealthAdapter`: one statement for each
 * call, every value a bound parameter.
 *
 * Instants are bound as `toISOString()::timestamptz` and selected directly as
 * `timestamptz`, which `pg` decodes as exact UTC `Date` instances regardless
 * of session or process TimeZone.
 */
export class PostgresSchedulerHealthAdapter extends SchedulerHealthPort {
  private readonly db: PgQueryExecutor;
  private readonly heartbeats: PgRawSql;
  private readonly flows: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.heartbeats = pgTable('scheduler_heartbeats', schema);
    this.flows = pgTable('scheduled_flow_health', schema);
  }

  /**
   * `INSERT ... ON CONFLICT (id) DO UPDATE` with no `WHERE`. Sets
   * `owner_token`, `beat_at`, `boot_at` and `updated_at`, as the Mongo `$set`
   * does, and adds the row when the id has none. A unique violation
   * (SQLSTATE 23505) is `'duplicate'` and leaves the stored row.
   */
  async recordBeat(beat: HeartbeatBeat): Promise<HeartbeatBeatResult> {
    const now = new Date().toISOString();
    try {
      await this.db.execute(
        pgSql`INSERT INTO ${this.heartbeats}
                (id, owner_token, beat_at, boot_at, created_at, updated_at)
              VALUES (
                ${beat._id},
                ${beat.owner_token},
                ${beat.beat_at.toISOString()}::timestamptz,
                ${beat.boot_at.toISOString()}::timestamptz,
                ${now}::timestamptz,
                ${now}::timestamptz
              )
              ON CONFLICT (id) DO UPDATE SET
                owner_token = EXCLUDED.owner_token,
                beat_at = EXCLUDED.beat_at,
                boot_at = EXCLUDED.boot_at,
                updated_at = EXCLUDED.updated_at`,
      );
      return 'written';
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  /** Every heartbeat, in the order the rows were stored. */
  async listHeartbeats(): Promise<StoredHeartbeat[]> {
    const rows = await this.db.query<HeartbeatRow>(
      pgSql`SELECT id AS "_id", owner_token, beat_at, boot_at,
                   created_at AS "createdAt", updated_at AS "updatedAt"
            FROM ${this.heartbeats}
            ORDER BY seq`,
    );
    return rows.map(toHeartbeat);
  }

  /**
   * `INSERT ... ON CONFLICT (flow) DO UPDATE` with no `WHERE`. Sets the
   * stamp's fields. `last_ok_at` moves only when the new outcome is `ok`; a
   * `failed` stamp leaves the stored success. A duplicate key throws.
   */
  async stampFlow(id: ScheduledFlowKey, stamp: FlowHealthStamp): Promise<void> {
    const now = new Date().toISOString();
    const lastOk = lastOkAt(stamp);
    await this.db.execute(
      pgSql`INSERT INTO ${this.flows}
              (flow, last_run_at, last_outcome, last_ok_at, last_error,
               created_at, updated_at)
            VALUES (
              ${id},
              ${stamp.last_run_at.toISOString()}::timestamptz,
              ${stamp.last_outcome},
              ${lastOk}::timestamptz,
              ${lastError(stamp)},
              ${now}::timestamptz,
              ${now}::timestamptz
            )
            ON CONFLICT (flow) DO UPDATE SET
              last_run_at = EXCLUDED.last_run_at,
              last_outcome = EXCLUDED.last_outcome,
              last_error = EXCLUDED.last_error,
              last_ok_at = CASE
                WHEN EXCLUDED.last_outcome = 'ok' THEN EXCLUDED.last_ok_at
                ELSE scheduled_flow_health.last_ok_at
              END,
              updated_at = EXCLUDED.updated_at`,
    );
  }

  /** Every flow row, in the order the rows were stored. */
  async listFlows(): Promise<StoredFlowHealth[]> {
    const rows = await this.db.query<FlowRow>(
      pgSql`SELECT flow AS "_id", last_run_at, last_outcome, last_ok_at,
                   last_error, created_at AS "createdAt",
                   updated_at AS "updatedAt"
            FROM ${this.flows}
            ORDER BY seq`,
    );
    return rows.map(toFlow);
  }
}

function lastOkAt(stamp: FlowHealthStamp): string | null {
  switch (stamp.last_outcome) {
    case 'ok':
      return stamp.last_ok_at.toISOString();
    case 'failed':
      return null;
    default: {
      const neverStamp: never = stamp;
      return neverStamp;
    }
  }
}

function lastError(stamp: FlowHealthStamp): string | null {
  switch (stamp.last_outcome) {
    case 'ok':
      return null;
    case 'failed':
      return stamp.last_error;
    default: {
      const neverStamp: never = stamp;
      return neverStamp;
    }
  }
}

function toHeartbeat(row: HeartbeatRow): StoredHeartbeat {
  const stored = {
    _id: row._id,
    owner_token: row.owner_token,
    beat_at: row.beat_at,
    boot_at: row.boot_at,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  return stored;
}

function toFlow(row: FlowRow): StoredFlowHealth {
  const stored: Record<string, unknown> = {
    _id: row._id,
    last_run_at: row.last_run_at,
    last_outcome: row.last_outcome,
    last_error: row.last_error,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (row.last_ok_at !== null) stored.last_ok_at = row.last_ok_at;
  return stored as StoredFlowHealth;
}
