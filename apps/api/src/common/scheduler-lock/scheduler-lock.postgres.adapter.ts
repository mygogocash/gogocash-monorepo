import { randomUUID } from 'node:crypto';

import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  WriteFenceLostError,
  type HeldSchedulerLock,
  type WriteFence,
} from './scheduler-fence';
import {
  SchedulerLockPort,
  type SchedulerLockSnapshot,
  type SchedulerLockWrite,
} from './scheduler-lock.port';

const EPOCH_ISO = '1970-01-01T00:00:00.000Z';

type LockSnapshotSqlRow = {
  owner_token: string;
  counter: number;
  incarnation: string | null;
};

/**
 * `SchedulerLockPort` on PostgreSQL through direct `pg` (`pg-sql.ts`), backed
 * by `scheduler_locks` (`0051_platform_ops_and_misc_tables.sql`).
 *
 * Pool calls honor `callTimeoutMs` via `SET LOCAL statement_timeout`, and expiry
 * comparisons/updates use the PostgreSQL server clock (`clock_timestamp()`) so
 * hosts with skewed clocks agree.
 */
export class PostgresSchedulerLockAdapter extends SchedulerLockPort {
  private readonly db: PgPoolExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.table = pgTable('scheduler_locks', schema);
  }

  async compareAndTake(
    input: SchedulerLockWrite,
  ): Promise<SchedulerLockSnapshot | null> {
    const timeoutMs = Math.max(0, input.callTimeoutMs);
    const nextIncarnation = randomUUID();
    const row = await this.db.runWithStatementTimeout(`${timeoutMs}ms`, (tx) =>
      tx.queryOne<LockSnapshotSqlRow>(pgSql`
        UPDATE ${this.table}
        SET counter = CASE
              WHEN owner_token = ${input.ownerToken} THEN counter
              ELSE coalesce(counter, 0) + 1
            END,
            owner_token = ${input.ownerToken},
            expires_at = clock_timestamp() + (${input.ttlMs} * interval '1 millisecond'),
            incarnation = coalesce(incarnation, ${nextIncarnation})
        WHERE id = ${input.lockKey}
          AND (owner_token = ${input.ownerToken} OR expires_at <= clock_timestamp())
        RETURNING owner_token, counter, incarnation
      `),
    );
    return snapshot(row);
  }

  async recordExists(lockKey: string, callTimeoutMs: number): Promise<boolean> {
    const timeoutMs = Math.max(0, callTimeoutMs);
    const row = await this.db.runWithStatementTimeout(`${timeoutMs}ms`, (tx) =>
      tx.queryOne<{ found: number }>(pgSql`
        SELECT 1 AS found
        FROM ${this.table}
        WHERE id = ${lockKey}
        LIMIT 1
      `),
    );
    return row !== null;
  }

  async createIfAbsent(
    input: SchedulerLockWrite,
  ): Promise<SchedulerLockSnapshot | null | 'duplicate'> {
    const timeoutMs = Math.max(0, input.callTimeoutMs);
    const incarnation = randomUUID();
    const row = await this.db.runWithStatementTimeout(`${timeoutMs}ms`, (tx) =>
      tx.queryOne<LockSnapshotSqlRow>(pgSql`
        INSERT INTO ${this.table} (
          id, owner_token, counter, expires_at, incarnation
        ) VALUES (
          ${input.lockKey},
          ${input.ownerToken},
          1,
          clock_timestamp() + (${input.ttlMs} * interval '1 millisecond'),
          ${incarnation}
        )
        ON CONFLICT (id) DO NOTHING
        RETURNING owner_token, counter, incarnation
      `),
    );
    if (!row) return 'duplicate';
    return snapshot(row);
  }

  async renew(input: SchedulerLockWrite): Promise<boolean> {
    const timeoutMs = Math.max(0, input.callTimeoutMs);
    const count = await this.db.runWithStatementTimeout(
      `${timeoutMs}ms`,
      (tx) =>
        tx.execute(pgSql`
        UPDATE ${this.table}
        SET expires_at = clock_timestamp() + (${input.ttlMs} * interval '1 millisecond')
        WHERE id = ${input.lockKey}
          AND owner_token = ${input.ownerToken}
      `),
    );
    return count === 1;
  }

  async release(input: {
    lockKey: string;
    ownerToken: string;
    callTimeoutMs: number;
  }): Promise<boolean> {
    const timeoutMs = Math.max(0, input.callTimeoutMs);
    const count = await this.db.runWithStatementTimeout(
      `${timeoutMs}ms`,
      (tx) =>
        tx.execute(pgSql`
        UPDATE ${this.table}
        SET expires_at = ${EPOCH_ISO}::timestamptz
        WHERE id = ${input.lockKey}
          AND owner_token = ${input.ownerToken}
      `),
    );
    return count === 1;
  }

  heldFence(held: HeldSchedulerLock): WriteFence {
    const table = this.table;
    const db = this.db;
    const timeoutMs = Math.max(0, held.callTimeoutMs);
    return Object.freeze({
      async assertInSession(session: unknown): Promise<void> {
        if (!isTransactionToken(session)) {
          throw new Error('A write fence check needs an open transaction.');
        }
        const exec = postgresExecutorOf(session);
        const count = await exec.execute(pgSql`
          UPDATE ${table}
          SET fenced_writes = coalesce(fenced_writes, 0) + 1
          WHERE id = ${held.lockKey}
            AND owner_token = ${held.ownerToken}
            AND counter = ${held.counter}
            AND incarnation = ${held.incarnation}
        `);
        if (count !== 1) throw new WriteFenceLostError();
      },
      async assertInTransaction(tx: unknown): Promise<void> {
        return this.assertInSession(tx);
      },
      async assertHeld(): Promise<void> {
        const found = await db.runWithStatementTimeout(`${timeoutMs}ms`, (tx) =>
          tx.queryOne<{ found: number }>(pgSql`
            SELECT 1 AS found
            FROM ${table}
            WHERE id = ${held.lockKey}
              AND owner_token = ${held.ownerToken}
              AND counter = ${held.counter}
              AND incarnation = ${held.incarnation}
            LIMIT 1
          `),
        );
        if (found === null) throw new WriteFenceLostError();
      },
    });
  }
}

function isTransactionToken(value: unknown): value is TransactionToken {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'transaction-token'
  );
}

function snapshot(
  row: LockSnapshotSqlRow | null,
): SchedulerLockSnapshot | null {
  if (!row) return null;
  return {
    owner_token: row.owner_token,
    counter: Number(row.counter),
    incarnation: row.incarnation ?? null,
  };
}
