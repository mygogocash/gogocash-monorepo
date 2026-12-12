import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  isPgUniqueViolation,
  pgDirectExecutorOf,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  RewardedAdPermitPort,
  type ConsumeDoubleResult,
  type DailyBonusReceipt,
  type DoubleReceipt,
  type NewRewardedAdPermit,
  type PermitSettledReason,
  type PermitSettleMark,
  type StoredRewardedAdPermit,
  type UnsettledCursor,
  PAID_SETTLED_REASON,
  UNSETTLED_READ_MAX_MS,
} from './rewarded-ad-permit.port';
import type { RewardedAdPermitStatus } from './schemas/rewarded-ad-permit.schema';

type PermitSqlRow = {
  id: string;
  permit_id: string;
  user_id: string;
  placement_id: string;
  status: RewardedAdPermitStatus;
  day_key: string;
  expires_at: Date;
  ssv_transaction_id: string | null;
  point_idempotency_key: string | null;
  grant_source: 'daily_checkin' | 'quest_task_v2' | null;
  grant_key: string | null;
  reward_points: string | null;
  created_at: Date | null;
  updated_at: Date | null;
};

/**
 * Every column a `PermitSqlRow` reads, in one place. Never
 * `points_settled_at` or `points_settled_reason`: only `markSettled` and
 * `findUnsettled` touch them by name, so every other method (the SSV
 * callback's included) runs on a database that migration 0067 has not
 * reached yet. `findLastGranted` and `findSettledReason` read them through
 * `SETTLE_FIELDS`, which a database without them also answers.
 */
const PERMIT_COLUMNS = pgRaw(
  `id, permit_id, user_id, placement_id, status, day_key, expires_at,
   ssv_transaction_id, point_idempotency_key, grant_source, grant_key,
   reward_points, created_at, updated_at`,
);

/**
 * The row of the permit aliased `p` as JSON (#9095). A column the database
 * does not have yet is simply no key in it, so a read of the settle mark
 * through it answers on a database before migration 0067 too, where no mark
 * can be stored, instead of failing with undefined_column (42703).
 */
const SETTLE_FIELDS_SQL = 'to_jsonb(p)';
const SETTLE_FIELDS = pgRaw(SETTLE_FIELDS_SQL);

/**
 * A permit (aliased `p`) whose points were written: a settle mark with no
 * reason or with `PAID_SETTLED_REASON` (the port's `findLastGranted`). On a
 * database with no settle columns (before migration 0067) no mark exists,
 * and every consumed permit counts, as before.
 */
const POINTS_WRITTEN = pgRaw(
  `(NOT (${SETTLE_FIELDS_SQL} ? 'points_settled_at')
    OR (${SETTLE_FIELDS_SQL} ->> 'points_settled_at' IS NOT NULL
        AND COALESCE(${SETTLE_FIELDS_SQL} ->> 'points_settled_reason',
                     '${PAID_SETTLED_REASON}') = '${PAID_SETTLED_REASON}'))`,
);

type CountSqlRow = {
  count: number;
};

function mapPermitRow(row: PermitSqlRow): StoredRewardedAdPermit {
  const mapped: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    permit_id: row.permit_id,
    user_id: new Types.ObjectId(row.user_id),
    placement_id: row.placement_id,
    status: row.status,
    day_key: row.day_key,
    expires_at: row.expires_at,
  };
  if (row.ssv_transaction_id !== null) {
    mapped.ssv_transaction_id = row.ssv_transaction_id;
  }
  if (row.point_idempotency_key !== null) {
    mapped.point_idempotency_key = row.point_idempotency_key;
  }
  if (row.grant_source !== null) {
    mapped.grant_source = row.grant_source;
  }
  if (row.grant_key !== null) {
    mapped.grant_key = row.grant_key;
  }
  if (row.reward_points !== null) {
    mapped.reward_points = Number(row.reward_points);
  }
  if (row.created_at !== null) {
    mapped.createdAt = row.created_at;
  }
  if (row.updated_at !== null) {
    mapped.updatedAt = row.updated_at;
  }
  return mapped as StoredRewardedAdPermit;
}

/**
 * `RewardedAdPermitPort` on PostgreSQL via direct `pg` (`pg-sql.ts`), backed
 * by `rewarded_ad_permits` (`0051_platform_ops_and_misc_tables.sql`).
 */
@Injectable()
export class PostgresRewardedAdPermitAdapter extends RewardedAdPermitPort {
  private readonly db: PgPoolExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.table = pgTable('rewarded_ad_permits', schema);
  }

  /** The caller's transaction when it passes one, else the pool. */
  private executorFor(
    tx: TransactionToken | null | undefined,
  ): PgQueryExecutor {
    return tx ? pgDirectExecutorOf(tx) : this.db;
  }

  async issue(permit: NewRewardedAdPermit): Promise<'issued' | 'duplicate'> {
    const id = new Types.ObjectId().toHexString();
    const rewardPoints =
      permit.reward_points !== undefined ? String(permit.reward_points) : null;
    try {
      await this.db.execute(
        pgSql`INSERT INTO ${this.table} (
                id, permit_id, user_id, placement_id, status, day_key,
                expires_at, grant_source, grant_key, reward_points,
                created_at, updated_at
              ) VALUES (
                ${id},
                ${permit.permit_id},
                ${permit.user_id.toHexString()},
                ${permit.placement_id},
                ${permit.status},
                ${permit.day_key},
                ${permit.expires_at.toISOString()}::timestamptz,
                ${permit.grant_source ?? null},
                ${permit.grant_key ?? null},
                ${rewardPoints}::numeric,
                now(),
                now()
              )`,
      );
      return 'issued';
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async findOutstanding(
    userId: Types.ObjectId,
    now: Date,
  ): Promise<StoredRewardedAdPermit | null> {
    const row = await this.db.queryOne<PermitSqlRow>(
      pgSql`SELECT ${PERMIT_COLUMNS}
            FROM ${this.table}
            WHERE user_id = ${userId.toHexString()}
              AND status = 'issued'
              AND expires_at > ${now.toISOString()}::timestamptz
            LIMIT 1`,
    );
    return row ? mapPermitRow(row) : null;
  }

  async findByPermitId(
    permitId: string,
  ): Promise<StoredRewardedAdPermit | null> {
    const row = await this.db.queryOne<PermitSqlRow>(
      pgSql`SELECT ${PERMIT_COLUMNS}
            FROM ${this.table}
            WHERE permit_id = ${permitId}
            LIMIT 1`,
    );
    return row ? mapPermitRow(row) : null;
  }

  async findLastGranted(
    userId: Types.ObjectId,
  ): Promise<StoredRewardedAdPermit | null> {
    const row = await this.db.queryOne<PermitSqlRow>(
      pgSql`SELECT ${PERMIT_COLUMNS}
            FROM ${this.table} AS p
            WHERE user_id = ${userId.toHexString()}
              AND status = 'consumed'
              AND ${POINTS_WRITTEN}
            ORDER BY updated_at DESC NULLS LAST, seq DESC
            LIMIT 1`,
    );
    return row ? mapPermitRow(row) : null;
  }

  async countConsumedOnDay(
    userId: Types.ObjectId,
    dayKey: string,
  ): Promise<number> {
    const row = await this.db.queryOne<CountSqlRow>(
      pgSql`SELECT count(*)::int AS count
            FROM ${this.table}
            WHERE user_id = ${userId.toHexString()}
              AND status = 'consumed'
              AND day_key = ${dayKey}`,
    );
    return Number(row?.count ?? 0);
  }

  async expire(permitId: string): Promise<void> {
    await this.db.execute(
      pgSql`UPDATE ${this.table}
            SET status = 'expired',
                updated_at = now()
            WHERE permit_id = ${permitId}
              AND status = 'issued'`,
    );
  }

  async expireStale(userId: Types.ObjectId, now: Date): Promise<void> {
    await this.db.execute(
      pgSql`UPDATE ${this.table}
            SET status = 'expired',
                updated_at = now()
            WHERE user_id = ${userId.toHexString()}
              AND status = 'issued'
              AND expires_at <= ${now.toISOString()}::timestamptz`,
    );
  }

  async consumeDailyBonus(
    permitId: string,
    now: Date,
    receipt: DailyBonusReceipt,
  ): Promise<StoredRewardedAdPermit | null> {
    const row = await this.db.queryOne<PermitSqlRow>(
      pgSql`UPDATE ${this.table}
            SET status = 'consumed',
                ssv_transaction_id = ${receipt.ssvTransactionId},
                point_idempotency_key = ${receipt.pointIdempotencyKey},
                reward_points = ${String(receipt.rewardPoints)}::numeric,
                updated_at = now()
            WHERE permit_id = ${permitId}
              AND status = 'issued'
              AND expires_at > ${now.toISOString()}::timestamptz
            RETURNING ${PERMIT_COLUMNS}`,
    );
    return row ? mapPermitRow(row) : null;
  }

  async consumeDouble(
    permitId: string,
    now: Date,
    receipt: DoubleReceipt,
  ): Promise<ConsumeDoubleResult> {
    let row: PermitSqlRow | null;
    try {
      row = await this.db.queryOne<PermitSqlRow>(
        pgSql`UPDATE ${this.table}
              SET status = 'consumed',
                  ssv_transaction_id = ${receipt.ssvTransactionId},
                  point_idempotency_key = ${receipt.pointIdempotencyKey},
                  reward_points = ${String(receipt.rewardPoints)}::numeric,
                  updated_at = now()
              WHERE permit_id = ${permitId}
                AND status = 'issued'
                AND expires_at > ${now.toISOString()}::timestamptz
              RETURNING ${PERMIT_COLUMNS}`,
      );
    } catch (error) {
      if (isPgUniqueViolation(error)) return { outcome: 'duplicate' };
      throw error;
    }
    return row
      ? { outcome: 'consumed', permit: mapPermitRow(row) }
      : { outcome: 'not_issued' };
  }

  async isGrantConsumed(grantKey: string): Promise<boolean> {
    const row = await this.db.queryOne<Record<string, unknown>>(
      pgSql`SELECT 1
            FROM ${this.table}
            WHERE grant_key = ${grantKey}
              AND status = 'consumed'
            LIMIT 1`,
    );
    return row !== null;
  }

  async findSettledReason(
    permitId: string,
  ): Promise<PermitSettledReason | null> {
    const row = await this.db.queryOne<{ reason: string | null }>(
      pgSql`SELECT ${SETTLE_FIELDS} ->> 'points_settled_reason' AS reason
            FROM ${this.table} AS p
            WHERE permit_id = ${permitId}
            LIMIT 1`,
    );
    return typeof row?.reason === 'string'
      ? (row.reason as PermitSettledReason)
      : null;
  }

  async findSettleMark(
    permitId: string,
    tx: TransactionToken | null,
  ): Promise<PermitSettleMark> {
    // Through SETTLE_FIELDS: a database before migration 0067 answers too,
    // with no mark and no column to hold one.
    const row = await this.executorFor(tx).queryOne<{
      markable: boolean;
      reason: string | null;
    }>(
      pgSql`SELECT ${SETTLE_FIELDS} ? 'points_settled_at' AS markable,
                   ${SETTLE_FIELDS} ->> 'points_settled_reason' AS reason
            FROM ${this.table} AS p
            WHERE permit_id = ${permitId}
            LIMIT 1`,
    );
    return {
      reason:
        typeof row?.reason === 'string'
          ? (row.reason as PermitSettledReason)
          : null,
      markable: row?.markable === true,
    };
  }

  async markSettled(
    permitId: string,
    at: Date,
    reason?: PermitSettledReason,
    tx?: TransactionToken | null,
  ): Promise<void> {
    // updated_at stays the consume time, the member's last grant time.
    await this.executorFor(tx).execute(
      pgSql`UPDATE ${this.table}
            SET points_settled_at = ${at.toISOString()}::timestamptz,
                points_settled_reason = ${reason ?? null}::text
            WHERE permit_id = ${permitId}
              AND status = 'consumed'
              AND points_settled_at IS NULL`,
    );
  }

  async findUnsettled(
    after: UnsettledCursor,
    before: Date,
    limit: number,
  ): Promise<StoredRewardedAdPermit[]> {
    // The MongoDB adapter's limit of 0 would mean no limit: both answer none.
    if (!Number.isSafeInteger(limit) || limit < 1) return [];
    // permit_id is COLLATE "C" (byte order, as MongoDB compares strings), so
    // both stores walk one order; idx_rewarded_ad_permits_unsettled serves it.
    // The cursor's time is its permit's own stored updated_at: the column
    // keeps microseconds (the consume writes now()) and a Date only
    // milliseconds, so the cursor's copy can sit before the stored time and
    // read the permit again. A cursor with no stored permit (the start) uses
    // its own time. A consumed permit's updated_at never changes.
    // statement_timeout ends a read the database never answers (#9046
    // review): the sweep then fails this run and the next tick retries.
    const rows = await this.db.runWithStatementTimeout(
      `${UNSETTLED_READ_MAX_MS}ms`,
      (tx) =>
        tx.query<PermitSqlRow>(
          pgSql`SELECT ${PERMIT_COLUMNS}
            FROM ${this.table}
            WHERE status = 'consumed'
              AND points_settled_at IS NULL
              AND point_idempotency_key <> ''
              AND (updated_at, permit_id) > (
                COALESCE(
                  (SELECT cursor_permit.updated_at
                   FROM ${this.table} AS cursor_permit
                   WHERE cursor_permit.permit_id = ${after.permitId}::text),
                  ${after.updatedAt.toISOString()}::timestamptz
                ),
                ${after.permitId}::text
              )
              AND updated_at < ${before.toISOString()}::timestamptz
            ORDER BY updated_at ASC, permit_id ASC
            LIMIT ${limit}`,
        ),
    );
    return rows.map(mapPermitRow);
  }
}
