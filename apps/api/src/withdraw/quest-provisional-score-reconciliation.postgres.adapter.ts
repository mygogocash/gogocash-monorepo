import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  QuestProvisionalScoreReconciliationPort,
  RECONCILIATION_LEASE_KEY,
  type QuestProvisionalScoreReconciliationLease,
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

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable('quest_provisional_score_leases', schema);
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
}
