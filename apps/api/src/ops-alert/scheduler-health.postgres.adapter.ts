import { raw, sqltag as sql } from '@prisma/client/runtime/client';

import {
  isPostgresUniqueViolation,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';

import {
  SchedulerHealthPort,
  type FlowHealthStamp,
  type HeartbeatBeat,
  type HeartbeatBeatResult,
  type StoredFlowHealth,
  type StoredHeartbeat,
} from './scheduler-health.port';
import type { ScheduledFlowKey } from './schemas/scheduled-flow-health.schema';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/** The Prisma client members the adapter uses. */
export type SchedulerHealthPrisma = Pick<
  PostgresTransactionClient,
  '$queryRaw' | '$executeRaw'
>;

/** A heartbeat as the raw read returns it. */
interface HeartbeatRow {
  _id: string;
  owner_token: string;
  beat_at: Date;
  boot_at: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** A flow row as the raw read returns it. `last_ok_at` is null when unset. */
interface FlowRow {
  _id: string;
  last_run_at: Date;
  last_outcome: 'ok' | 'failed';
  last_ok_at: Date | null;
  last_error: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * `SchedulerHealthPort` on PostgreSQL through Prisma's raw client (#6416
 * Part 1c), from `data-access/postgres/migrations/0013_scheduler_health.sql`.
 * It does the same as `MongoSchedulerHealthAdapter`: one statement for each
 * call, every value a bound parameter. Today only tests build it: no module
 * provides it.
 *
 * `schema` is the schema to read and write when it is not the connection's
 * default. It is written into each statement as a quoted identifier, after it
 * matches `SCHEMA_NAME` (the one place an identifier is built into SQL here).
 *
 * Instants are bound as `toISOString()::timestamptz` and read as
 * `<column> AT TIME ZONE 'UTC'`. `@prisma/adapter-pg` 7.10.1 sends a bound
 * `Date` as wall time with no offset, and gives a `timestamptz` back with its
 * offset overwritten. `created_at` and `updated_at` are the store clock, as
 * Mongoose `timestamps: true` is. A heartbeat conflict does not move
 * `created_at`. A flow conflict keeps `last_ok_at` unless the new outcome is
 * `ok`. Both conflicts are `ON CONFLICT ... DO UPDATE` with no `WHERE`: the
 * last write wins, including an equal or earlier `updated_at`.
 *
 * `listHeartbeats` and `listFlows` have no predicate. `ORDER BY seq` is the
 * insertion order, which is the order MongoDB's natural order gives the
 * contract. The id and the flow are selected, so a read that ignored the id
 * would return one id for every row.
 */
export class PostgresSchedulerHealthAdapter extends SchedulerHealthPort {
  private readonly heartbeats: ReturnType<typeof raw>;
  private readonly flows: ReturnType<typeof raw>;

  constructor(
    private readonly prisma: SchedulerHealthPrisma,
    schema?: string,
  ) {
    super();
    if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
      throw new Error('a schema name is lowercase letters, digits and _');
    }
    this.heartbeats = raw(
      schema ? `"${schema}".scheduler_heartbeats` : 'scheduler_heartbeats',
    );
    this.flows = raw(
      schema ? `"${schema}".scheduled_flow_health` : 'scheduled_flow_health',
    );
  }

  /**
   * `INSERT ... ON CONFLICT (id) DO UPDATE` with no `WHERE`. Sets
   * `owner_token`, `beat_at`, `boot_at` and `updated_at`, as the Mongo `$set`
   * does, and adds the row when the id has none. A unique violation
   * (SQLSTATE 23505, or Prisma `P2002`) is `'duplicate'` and leaves the
   * stored row. `ON CONFLICT (id)` absorbs a second insert of the same id,
   * so this branch is the answer when another unique key is the one that
   * conflicts. Any other store failure throws. The stub in the PostgreSQL
   * contract spec pins both answers.
   */
  async recordBeat(beat: HeartbeatBeat): Promise<HeartbeatBeatResult> {
    const now = new Date().toISOString();
    try {
      await this.prisma.$executeRaw(
        sql`INSERT INTO ${this.heartbeats}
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
      if (isPostgresUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  /** Every heartbeat, in the order the rows were stored. */
  async listHeartbeats(): Promise<StoredHeartbeat[]> {
    const rows = await this.prisma.$queryRaw<HeartbeatRow[]>(
      sql`SELECT id AS "_id", owner_token,
                 beat_at AT TIME ZONE 'UTC' AS beat_at,
                 boot_at AT TIME ZONE 'UTC' AS boot_at,
                 created_at AT TIME ZONE 'UTC' AS "createdAt",
                 updated_at AT TIME ZONE 'UTC' AS "updatedAt"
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
    await this.prisma.$executeRaw(
      sql`INSERT INTO ${this.flows}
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
    const rows = await this.prisma.$queryRaw<FlowRow[]>(
      sql`SELECT flow AS "_id",
                 last_run_at AT TIME ZONE 'UTC' AS last_run_at,
                 last_outcome,
                 last_ok_at AT TIME ZONE 'UTC' AS last_ok_at,
                 last_error,
                 created_at AT TIME ZONE 'UTC' AS "createdAt",
                 updated_at AT TIME ZONE 'UTC' AS "updatedAt"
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
