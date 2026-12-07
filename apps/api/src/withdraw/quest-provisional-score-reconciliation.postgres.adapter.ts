import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  pgDirectExecutorOf,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  QuestProvisionalScoreReconciliationPort,
  RECONCILIATION_LEASE_KEY,
  type QuestProvisionalScoreReconciliationLease,
  type ReconciliationCandidate,
  type ReconciliationCandidateFilter,
  type ReconciliationFailureUpdate,
  type ReconciliationScopeQuery,
} from './quest-provisional-score-reconciliation.port';

type LeaseSqlRow = {
  id: string;
  lease_key: string | null;
  owner_token: string | null;
  expires_at: Date | null;
  expires_at_stored: boolean;
  reconciliation_cursor_id: string | null;
  reconciliation_high_water_id: string | null;
  last_reconciliation_at: Date | null;
  backoff_until: Date | null;
  backoff_attempts: number | null;
  last_error_code: string | null;
  fenced_writes: number | null;
  created_at: Date | null;
  updated_at: Date | null;
};

function mapLeaseRow(
  row: LeaseSqlRow,
): QuestProvisionalScoreReconciliationLease {
  const mapped: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  if (row.lease_key !== null) mapped.lease_key = row.lease_key;
  if (row.owner_token !== null) mapped.owner_token = row.owner_token;
  if (row.expires_at !== null) {
    mapped.expires_at = row.expires_at;
  } else if (row.expires_at_stored) {
    mapped.expires_at = null;
  }
  if (row.reconciliation_cursor_id !== null) {
    mapped.reconciliation_cursor_id = new Types.ObjectId(
      row.reconciliation_cursor_id,
    );
  }
  if (row.reconciliation_high_water_id !== null) {
    mapped.reconciliation_high_water_id = new Types.ObjectId(
      row.reconciliation_high_water_id,
    );
  }
  if (row.last_reconciliation_at !== null) {
    mapped.last_reconciliation_at = row.last_reconciliation_at;
  }
  if (row.backoff_until !== null) {
    mapped.backoff_until = row.backoff_until;
  }
  if (row.backoff_attempts !== null) {
    mapped.backoff_attempts = Number(row.backoff_attempts);
  }
  if (row.last_error_code !== null) {
    mapped.last_error_code = row.last_error_code;
  }
  if (row.fenced_writes !== null) {
    mapped.fenced_writes = Number(row.fenced_writes);
  }
  if (row.created_at !== null) mapped.createdAt = row.created_at;
  if (row.updated_at !== null) mapped.updatedAt = row.updated_at;
  return mapped as QuestProvisionalScoreReconciliationLease;
}

/**
 * `QuestProvisionalScoreReconciliationPort` on PostgreSQL via direct `pg`
 * (`pg-sql.ts`), backed by `quest_provisional_score_leases`
 * (`0018_quest_provisional_score.sql`).
 *
 * Uses the application clock (`new Date()`) for `created_at`/`updated_at` so
 * Mongoose `timestamps: true` idempotency tests (with fixed `Date`) match
 * byte-for-byte, and uses a single atomic `INSERT ... ON CONFLICT (lease_key)
 * DO UPDATE ... WHERE ...` for race-safe `takeLease`.
 */
@Injectable()
export class PostgresQuestProvisionalScoreReconciliationAdapter extends QuestProvisionalScoreReconciliationPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;
  private readonly questsTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable('quest_provisional_score_leases', schema);
    this.questsTable = pgTable('quests', schema);
    this.conversionsTable = pgTable('conversions', schema);
  }

  async takeLease(
    ownerToken: string,
    now: Date,
    expiresAt: Date,
    cycleCutoff: Date,
  ): Promise<QuestProvisionalScoreReconciliationLease | null> {
    const id = new Types.ObjectId().toHexString();
    const clockIso = new Date().toISOString();
    const row = await this.db.queryOne<LeaseSqlRow>(
      pgSql`INSERT INTO ${this.table} (
              id, lease_key, owner_token, expires_at, expires_at_stored,
              last_completed_at_stored, backoff_attempts, created_at, updated_at
            ) VALUES (
              ${id},
              ${RECONCILIATION_LEASE_KEY},
              ${ownerToken},
              ${expiresAt.toISOString()}::timestamptz,
              TRUE,
              FALSE,
              0,
              ${clockIso}::timestamptz,
              ${clockIso}::timestamptz
            )
            ON CONFLICT (lease_key) DO UPDATE SET
              owner_token = EXCLUDED.owner_token,
              expires_at = EXCLUDED.expires_at,
              expires_at_stored = TRUE,
              updated_at = EXCLUDED.updated_at
            WHERE (
              ${this.table}.expires_at <= ${now.toISOString()}::timestamptz
              OR ${this.table}.expires_at IS NULL
            )
            AND (
              ${this.table}.backoff_until <= ${now.toISOString()}::timestamptz
              OR ${this.table}.backoff_until IS NULL
            )
            AND (
              ${this.table}.reconciliation_high_water_id IS NOT NULL
              OR ${this.table}.last_reconciliation_at <= ${cycleCutoff.toISOString()}::timestamptz
              OR ${this.table}.last_reconciliation_at IS NULL
            )
            RETURNING id, lease_key, owner_token, expires_at, expires_at_stored,
                      reconciliation_cursor_id, reconciliation_high_water_id,
                      last_reconciliation_at, backoff_until, backoff_attempts,
                      last_error_code, fenced_writes, created_at, updated_at`,
    );
    return row ? mapLeaseRow(row) : null;
  }

  async startCycle(
    ownerToken: string,
    highWater: Types.ObjectId,
    expiresAt: Date,
  ): Promise<boolean> {
    const clockIso = new Date().toISOString();
    const matched = await this.db.execute(
      pgSql`UPDATE ${this.table}
            SET reconciliation_high_water_id = ${highWater.toHexString()},
                expires_at = ${expiresAt.toISOString()}::timestamptz,
                expires_at_stored = TRUE,
                backoff_attempts = 0,
                reconciliation_cursor_id = NULL,
                backoff_until = NULL,
                last_error_code = NULL,
                updated_at = ${clockIso}::timestamptz
            WHERE lease_key = ${RECONCILIATION_LEASE_KEY}
              AND owner_token = ${ownerToken}`,
    );
    return matched === 1;
  }

  async renewLease(
    ownerToken: string,
    now: Date,
    expiresAt: Date,
  ): Promise<boolean> {
    const clockIso = new Date().toISOString();
    const matched = await this.db.execute(
      pgSql`UPDATE ${this.table}
            SET expires_at = ${expiresAt.toISOString()}::timestamptz,
                expires_at_stored = TRUE,
                updated_at = ${clockIso}::timestamptz
            WHERE lease_key = ${RECONCILIATION_LEASE_KEY}
              AND owner_token = ${ownerToken}
              AND expires_at > ${now.toISOString()}::timestamptz`,
    );
    return matched === 1;
  }

  async checkpoint(
    ownerToken: string,
    cursor: Types.ObjectId,
    expiresAt: Date,
  ): Promise<boolean> {
    const clockIso = new Date().toISOString();
    const matched = await this.db.execute(
      pgSql`UPDATE ${this.table}
            SET reconciliation_cursor_id = ${cursor.toHexString()},
                expires_at = ${expiresAt.toISOString()}::timestamptz,
                expires_at_stored = TRUE,
                backoff_attempts = 0,
                backoff_until = NULL,
                last_error_code = NULL,
                updated_at = ${clockIso}::timestamptz
            WHERE lease_key = ${RECONCILIATION_LEASE_KEY}
              AND owner_token = ${ownerToken}`,
    );
    return matched === 1;
  }

  async completeCycle(ownerToken: string, now: Date): Promise<void> {
    const nowIso = now.toISOString();
    const clockIso = new Date().toISOString();
    await this.db.execute(
      pgSql`UPDATE ${this.table}
            SET last_reconciliation_at = ${nowIso}::timestamptz,
                expires_at = ${nowIso}::timestamptz,
                expires_at_stored = TRUE,
                backoff_attempts = 0,
                reconciliation_cursor_id = NULL,
                reconciliation_high_water_id = NULL,
                backoff_until = NULL,
                last_error_code = NULL,
                updated_at = ${clockIso}::timestamptz
            WHERE lease_key = ${RECONCILIATION_LEASE_KEY}
              AND owner_token = ${ownerToken}`,
    );
  }

  async releaseLease(ownerToken: string, now: Date): Promise<void> {
    const clockIso = new Date().toISOString();
    await this.db.execute(
      pgSql`UPDATE ${this.table}
            SET expires_at = ${now.toISOString()}::timestamptz,
                expires_at_stored = TRUE,
                updated_at = ${clockIso}::timestamptz
            WHERE lease_key = ${RECONCILIATION_LEASE_KEY}
              AND owner_token = ${ownerToken}`,
    );
  }

  async markGraceClosedIncomplete(
    ownerToken: string,
    now: Date,
  ): Promise<void> {
    const clockIso = new Date().toISOString();
    await this.db.execute(
      pgSql`UPDATE ${this.table}
            SET expires_at = ${now.toISOString()}::timestamptz,
                expires_at_stored = TRUE,
                last_error_code = 'grace_closed_incomplete',
                updated_at = ${clockIso}::timestamptz
            WHERE lease_key = ${RECONCILIATION_LEASE_KEY}
              AND owner_token = ${ownerToken}`,
    );
  }

  async isScopeQuestEligible(
    scope: ReconciliationScopeQuery,
  ): Promise<boolean> {
    const questHex = String(scope.questId).toLowerCase();
    const row = await this.db.queryOne<{ id: string }>(
      pgSql`SELECT id
            FROM ${this.questsTable}
            WHERE id = ${questHex}
              AND provisional_scoring_policy = ${scope.policy}
              AND provisional_scoring_state = ANY(${[...scope.states]}::text[])
              AND provisional_scoring_projection_version = ${scope.projectionVersion}
              AND provisional_scoring_window_start_at = ${scope.windowStartAt.toISOString()}::timestamptz
              AND provisional_scoring_window_end_exclusive_at = ${scope.windowEndExclusiveAt.toISOString()}::timestamptz
              AND provisional_scoring_arrival_grace_end_at = ${scope.arrivalGraceEndAt.toISOString()}::timestamptz
              AND provisional_scoring_frozen_at IS NULL
            LIMIT 1`,
    );
    return row !== null;
  }

  async latestCandidate(
    filter: ReconciliationCandidateFilter,
  ): Promise<ReconciliationCandidate | null> {
    const row = await this.db.queryOne<{
      id: string;
      conversion_id: string | number;
    }>(
      pgSql`SELECT id, conversion_id
            FROM ${this.conversionsTable}
            WHERE datetime_conversion >= ${filter.windowStart.toISOString()}::timestamptz
              AND datetime_conversion < ${filter.windowEnd.toISOString()}::timestamptz
              AND conversion_id >= 1
              AND conversion_status = ANY(${[...filter.statuses]}::text[])
              AND quest_synthetic_reward IS DISTINCT FROM TRUE
              AND (source = 'involve' OR source IS NULL)
            ORDER BY id DESC
            LIMIT 1`,
    );
    return row
      ? {
          _id: new Types.ObjectId(row.id),
          conversion_id: Number(row.conversion_id),
        }
      : null;
  }

  async candidates(
    filter: ReconciliationCandidateFilter,
    highWater: Types.ObjectId,
    cursor?: Types.ObjectId,
    limit: number = 10,
  ): Promise<ReconciliationCandidate[]> {
    const highWaterHex = highWater.toHexString();
    const cursorClause = cursor
      ? pgSql`AND id > ${cursor.toHexString()}`
      : pgSql``;
    const rows = await this.db.query<{
      id: string;
      conversion_id: string | number;
    }>(
      pgSql`SELECT id, conversion_id
            FROM ${this.conversionsTable}
            WHERE datetime_conversion >= ${filter.windowStart.toISOString()}::timestamptz
              AND datetime_conversion < ${filter.windowEnd.toISOString()}::timestamptz
              AND conversion_id >= 1
              AND conversion_status = ANY(${[...filter.statuses]}::text[])
              AND quest_synthetic_reward IS DISTINCT FROM TRUE
              AND (source = 'involve' OR source IS NULL)
              ${cursorClause}
              AND id <= ${highWaterHex}
            ORDER BY id ASC
            LIMIT ${limit}`,
    );
    return rows.map((row) => ({
      _id: new Types.ObjectId(row.id),
      conversion_id: Number(row.conversion_id),
    }));
  }

  async assertLeaseFenceInRun(
    ownerToken: string,
    expiresAt: Date,
    sessionOrTx: unknown,
  ): Promise<boolean> {
    if (!sessionOrTx || typeof sessionOrTx !== 'object') {
      throw new Error('A write fence check needs an open transaction.');
    }
    let txDb: PgQueryExecutor;
    try {
      txDb = pgDirectExecutorOf(sessionOrTx as TransactionToken);
    } catch {
      try {
        txDb = postgresExecutorOf(sessionOrTx as TransactionToken);
      } catch {
        throw new Error('A write fence check needs an open transaction.');
      }
    }
    const clockIso = new Date().toISOString();
    const matched = await txDb.execute(
      pgSql`UPDATE ${this.table}
            SET expires_at = ${expiresAt.toISOString()}::timestamptz,
                expires_at_stored = TRUE,
                fenced_writes = COALESCE(fenced_writes, 0) + 1,
                updated_at = ${clockIso}::timestamptz
            WHERE lease_key = ${RECONCILIATION_LEASE_KEY}
              AND owner_token = ${ownerToken}`,
    );
    return matched === 1;
  }

  async assertLeaseFenceHeld(ownerToken: string): Promise<boolean> {
    const row = await this.db.queryOne<{ one: number }>(
      pgSql`SELECT 1 AS one
            FROM ${this.table}
            WHERE lease_key = ${RECONCILIATION_LEASE_KEY}
              AND owner_token = ${ownerToken}
            LIMIT 1`,
    );
    return row !== null;
  }

  async persistFailure(
    ownerToken: string,
    update: ReconciliationFailureUpdate,
  ): Promise<void> {
    const clockIso = new Date().toISOString();
    await this.db.execute(
      pgSql`UPDATE ${this.table}
            SET expires_at = ${update.expiresAt.toISOString()}::timestamptz,
                expires_at_stored = TRUE,
                backoff_until = ${update.backoffUntil.toISOString()}::timestamptz,
                backoff_attempts = ${update.backoffAttempts},
                last_error_code = ${update.lastErrorCode},
                updated_at = ${clockIso}::timestamptz
            WHERE lease_key = ${RECONCILIATION_LEASE_KEY}
              AND owner_token = ${ownerToken}`,
    );
  }
}
