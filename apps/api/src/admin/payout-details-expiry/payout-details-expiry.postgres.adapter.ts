import { ConflictException } from '@nestjs/common';
import type { ClientSession } from 'mongoose';
import { Types } from 'mongoose';

import { currentWriteFence } from 'src/common/scheduler-lock/scheduler-fence';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import { assertWithdrawalsEnabledForJob } from 'src/withdraw/withdraw-gate';
import { PAYOUT_DETAILS_EXPIRED_REJECTION_CODE } from 'src/withdraw/withdraw-rejection-code';
import {
  AWAITING_PAYOUT_DETAILS,
  canonicalWithdrawStatus,
  isReleasedWithdrawStatus,
  isReservedWithdrawStatus,
} from 'src/withdraw/withdraw-status';

import {
  insertPgAdminActivity,
  pgNullableDate,
  pgNum,
  pgObjectId,
  pgRunTransaction,
  pgStripRowMarkersSql,
} from '../admin-3e2c-pg.helpers';
import { requireObjectIdHex, toIsoParam, utcCol } from '../admin-b2-pg.helpers';
import { shouldRestoreWithdrawFeeCoupon } from '../restore-withdraw-fee-coupon';
import {
  type AccountFields,
  type ExpiryWrite,
  PayoutDetailsExpiryBlockedError,
  PayoutDetailsExpiryPort,
  type PayoutRow,
} from './payout-details-expiry.port';

const DEFAULT_BATCH_LIMIT = 500;

const WITHDRAW_FILTER_COLUMNS: Readonly<Record<string, string>> = {
  status: 'status',
  method: 'method',
  parent_withdraw_id: 'parent_withdraw_id',
  user_id: 'user_id',
  payout_correction_expires_at: 'payout_correction_expires_at',
  payout_correction_noticed_at: 'payout_correction_noticed_at',
  payout_correction_reminded_at: 'payout_correction_reminded_at',
  payout_correction_requested_at: 'payout_correction_requested_at',
};

const WITHDRAW_DATE_COLUMNS = new Set([
  'payout_correction_expires_at',
  'payout_correction_noticed_at',
  'payout_correction_reminded_at',
  'payout_correction_requested_at',
]);

const WITHDRAW_SORT_COLUMNS: Readonly<Record<string, string>> = {
  createdAt: 'created_at',
  created_at: 'created_at',
  payout_correction_expires_at: 'payout_correction_expires_at',
  _id: 'id',
};

type PgPayoutRow = {
  id: string;
  user_id: string | null;
  status: string | null;
  rejection_code: string | null;
  currency: string | null;
  method: string | null;
  amount_total: string | number | null;
  withdraw_fee_final: string | number | null;
  coupon_id: string | null;
  payout_correction_requested_at: string | null;
  payout_correction_expires_at: string | null;
  payout_correction_noticed_at: string | null;
  payout_correction_reminded_at: string | null;
};

const PAYOUT_ROW_COLUMNS = pgSql`
  id,
  user_id,
  status,
  rejection_code,
  currency,
  method,
  amount_total,
  withdraw_fee_final,
  coupon_id,
  ${utcCol('payout_correction_requested_at')},
  ${utcCol('payout_correction_expires_at')},
  ${utcCol('payout_correction_noticed_at')},
  ${utcCol('payout_correction_reminded_at')}
`;

function toHexList(values: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const v of values) {
    if (v instanceof Types.ObjectId) {
      out.push(v.toHexString().toLowerCase());
    } else if (typeof v === 'string' && v.trim()) {
      out.push(v.trim().toLowerCase());
    }
  }
  return out;
}

function nullableTsMatch(col: string, value: Date | null): PgSqlFragment {
  const colRaw = pgRaw(col);
  if (value === null) return pgSql`${colRaw} IS NULL`;
  return pgSql`${colRaw} = ${toIsoParam(value)}::timestamptz`;
}

function compileExprClause(expr: Record<string, unknown>): PgSqlFragment {
  const gteArgs = expr.$gte;
  if (
    Array.isArray(gteArgs) &&
    gteArgs.length === 2 &&
    typeof gteArgs[0] === 'string' &&
    gteArgs[0].startsWith('$') &&
    typeof gteArgs[1] === 'object' &&
    gteArgs[1] !== null
  ) {
    const lhsField = gteArgs[0].slice(1);
    const addArgs = (gteArgs[1] as { $add?: unknown }).$add;
    if (
      WITHDRAW_DATE_COLUMNS.has(lhsField) &&
      Array.isArray(addArgs) &&
      addArgs.length === 2 &&
      typeof addArgs[0] === 'string' &&
      addArgs[0].startsWith('$') &&
      typeof addArgs[1] === 'number' &&
      Number.isFinite(addArgs[1])
    ) {
      const rhsField = addArgs[0].slice(1);
      if (WITHDRAW_DATE_COLUMNS.has(rhsField)) {
        const lhs = pgRaw(lhsField);
        const rhs = pgRaw(rhsField);
        return pgSql`(${lhs} IS NOT NULL AND ${rhs} IS NOT NULL AND ${lhs} >= (${rhs} + (${addArgs[1]} * interval '1 millisecond')))`;
      }
    }
  }
  throw new Error(
    `Unsupported payout expiry $expr filter: ${JSON.stringify(Object.keys(expr))}`,
  );
}

function compileFieldClause(field: string, cond: unknown): PgSqlFragment {
  const colName = WITHDRAW_FILTER_COLUMNS[field];
  if (!colName) {
    throw new Error(`Unsupported payout expiry filter field: ${field}`);
  }
  const col = pgRaw(colName);
  if (cond === null) {
    return pgSql`${col} IS NULL`;
  }
  if (
    typeof cond === 'string' ||
    typeof cond === 'number' ||
    typeof cond === 'boolean'
  ) {
    return pgSql`${col} = ${cond}`;
  }
  if (cond instanceof Date) {
    return pgSql`${col} = ${cond.toISOString()}::timestamptz`;
  }
  if (cond instanceof Types.ObjectId) {
    return pgSql`${col} = ${cond.toHexString().toLowerCase()}`;
  }
  if (typeof cond !== 'object') {
    throw new Error(`Unsupported filter condition for ${field}`);
  }

  const ops = cond as Record<string, unknown>;
  const parts: PgSqlFragment[] = [];

  if ('$ne' in ops) {
    if (ops.$ne === null) parts.push(pgSql`${col} IS NOT NULL`);
    else parts.push(pgSql`(${col} IS NULL OR ${col} <> ${ops.$ne as string})`);
  }
  if ('$in' in ops) {
    const list = Array.isArray(ops.$in) ? ops.$in : [];
    const hex = field === 'user_id' ? toHexList(list) : (list as string[]);
    if (hex.length === 0) {
      parts.push(pgSql`FALSE`);
    } else {
      parts.push(pgSql`${col} = ANY(${hex}::text[])`);
    }
  }
  if ('$nin' in ops) {
    const list = Array.isArray(ops.$nin) ? ops.$nin : [];
    const hex = field === 'user_id' ? toHexList(list) : (list as string[]);
    if (hex.length > 0) {
      parts.push(pgSql`(${col} IS NULL OR NOT (${col} = ANY(${hex}::text[])))`);
    }
  }
  if ('$gt' in ops) {
    const val =
      ops.$gt instanceof Date ? ops.$gt.toISOString() : String(ops.$gt);
    parts.push(pgSql`${col} > ${val}::timestamptz`);
  }
  if ('$gte' in ops) {
    const val =
      ops.$gte instanceof Date ? ops.$gte.toISOString() : String(ops.$gte);
    parts.push(pgSql`${col} >= ${val}::timestamptz`);
  }
  if ('$lt' in ops) {
    const val =
      ops.$lt instanceof Date ? ops.$lt.toISOString() : String(ops.$lt);
    parts.push(pgSql`${col} < ${val}::timestamptz`);
  }
  if ('$lte' in ops) {
    const val =
      ops.$lte instanceof Date ? ops.$lte.toISOString() : String(ops.$lte);
    parts.push(pgSql`${col} <= ${val}::timestamptz`);
  }

  if (parts.length === 0) {
    throw new Error(
      `Unsupported operators on ${field}: ${Object.keys(ops).join(',')}`,
    );
  }
  return pgJoin(parts, ' AND ');
}

function compilePayoutFilter(filter: Record<string, unknown>): PgSqlFragment {
  const clauses: PgSqlFragment[] = [pgSql`TRUE`];
  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined) continue;
    if (key === '$or') {
      const branches = Array.isArray(value) ? value : [];
      if (branches.length === 0) {
        clauses.push(pgSql`FALSE`);
      } else {
        const compiled = branches.map((branch) =>
          compilePayoutFilter(branch as Record<string, unknown>),
        );
        clauses.push(pgSql`(${pgJoin(compiled, ' OR ')})`);
      }
      continue;
    }
    if (key === '$expr' && typeof value === 'object' && value !== null) {
      clauses.push(compileExprClause(value as Record<string, unknown>));
      continue;
    }
    clauses.push(compileFieldClause(key, value));
  }
  return pgJoin(clauses, ' AND ');
}

function compilePayoutOrderBy(sort: Record<string, 1 | -1>): PgRawSql {
  const entries = Object.entries(sort);
  if (entries.length === 0) return pgRaw('id ASC');
  const mapped = entries.map(([field, dir]) => {
    const col = WITHDRAW_SORT_COLUMNS[field];
    if (!col) {
      throw new Error(`Unsupported payout expiry sort field: ${field}`);
    }
    return dir === -1 ? `${col} DESC NULLS LAST` : `${col} ASC NULLS FIRST`;
  });
  return pgRaw(mapped.join(', '));
}

function decodePayoutRow(row: PgPayoutRow): PayoutRow {
  const out: PayoutRow = {
    _id: new Types.ObjectId(row.id),
    payout_correction_requested_at: pgNullableDate(
      row.payout_correction_requested_at,
    ),
    payout_correction_expires_at: pgNullableDate(
      row.payout_correction_expires_at,
    ),
    payout_correction_noticed_at: pgNullableDate(
      row.payout_correction_noticed_at,
    ),
    payout_correction_reminded_at: pgNullableDate(
      row.payout_correction_reminded_at,
    ),
  };
  const uid = pgObjectId(row.user_id);
  if (uid) out.user_id = uid;
  if (row.status !== null) out.status = row.status;
  if (row.rejection_code !== null) out.rejection_code = row.rejection_code;
  if (row.currency !== null) out.currency = row.currency;
  if (row.method !== null) out.method = row.method;
  const amountTotal = pgNum(row.amount_total);
  if (amountTotal !== undefined) out.amount_total = amountTotal;
  const withdrawFee = pgNum(row.withdraw_fee_final);
  if (withdrawFee !== undefined) out.withdraw_fee_final = withdrawFee;
  if (row.coupon_id !== null) out.coupon_id = row.coupon_id;
  return out;
}

/**
 * Direct-`pg` PostgreSQL adapter for {@link PayoutDetailsExpiryPort} (#3473),
 * backed by `withdraws` (`0007`), `users` (`0005`),
 * `gogopass_benefit_redemptions` (`0007`), `withdraw_fee_coupon_redemptions`
 * (`0007`), `withdraw_fee_coupons` (`0007`), `admin_activity_events` (`0052`),
 * and `scheduler_locks` (`0051` via {@link currentWriteFence}).
 */
export class PostgresPayoutDetailsExpiryAdapter extends PayoutDetailsExpiryPort {
  private readonly connection: PgConnection;
  private readonly db: PgQueryExecutor;
  private readonly withdrawsTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly goGoPassRedemptionsTable: PgRawSql;
  private readonly couponRedemptionsTable: PgRawSql;
  private readonly couponsTable: PgRawSql;
  private readonly activityTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.connection = connection;
    this.db = toPgExecutor(connection);
    this.withdrawsTable = pgTable('withdraws', schema);
    this.usersTable = pgTable('users', schema);
    this.goGoPassRedemptionsTable = pgTable(
      'gogopass_benefit_redemptions',
      schema,
    );
    this.couponRedemptionsTable = pgTable(
      'withdraw_fee_coupon_redemptions',
      schema,
    );
    this.couponsTable = pgTable('withdraw_fee_coupons', schema);
    this.activityTable = pgTable('admin_activity_events', schema);
  }

  async groupAwaitingByUser(
    filter: Record<string, unknown>,
  ): Promise<Array<{ _id: Types.ObjectId | null; requests: number }>> {
    const where = compilePayoutFilter(filter);
    const rows = await this.db.query<{
      user_id: string | null;
      requests: number;
    }>(pgSql`
      SELECT user_id, COUNT(*)::int AS requests
      FROM ${this.withdrawsTable}
      WHERE ${where}
      GROUP BY user_id
    `);
    return rows.map((row) => ({
      _id: pgObjectId(row.user_id) ?? null,
      requests: Number(row.requests),
    }));
  }

  async findAwaitingRows(
    filter: Record<string, unknown>,
    sort: Record<string, 1 | -1>,
    limit = DEFAULT_BATCH_LIMIT,
  ): Promise<PayoutRow[]> {
    const where = compilePayoutFilter(filter);
    const orderBy = compilePayoutOrderBy(sort);
    const rows = await this.db.query<PgPayoutRow>(pgSql`
      SELECT ${PAYOUT_ROW_COLUMNS}
      FROM ${this.withdrawsTable}
      WHERE ${where}
      ORDER BY ${orderBy}
      LIMIT ${limit}
    `);
    return rows.map(decodePayoutRow);
  }

  async countAwaitingRows(filter: Record<string, unknown>): Promise<number> {
    const where = compilePayoutFilter(filter);
    const row = await this.db.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.withdrawsTable}
      WHERE ${where}
    `);
    return Number(row?.count ?? 0);
  }

  async findAccountsByIds(
    userIds: readonly Types.ObjectId[],
  ): Promise<AccountFields[]> {
    if (userIds.length === 0) return [];
    const ids = userIds.map((id) => id.toHexString().toLowerCase());
    const rows = await this.db.query<{
      id: string;
      email: string | null;
      email_verified: boolean | null;
    }>(pgSql`
      SELECT id, email, email_verified
      FROM ${this.usersTable}
      WHERE id = ANY(${ids}::text[])
    `);
    return rows.map((row) => ({
      _id: new Types.ObjectId(row.id),
      ...(row.email !== null ? { email: row.email } : {}),
      ...(row.email_verified !== null
        ? { email_verified: row.email_verified }
        : {}),
    }));
  }

  async findLiveCompanions(parentIds: readonly Types.ObjectId[]): Promise<
    Array<{
      parent_withdraw_id?: Types.ObjectId | string;
      amount_total?: number;
    }>
  > {
    if (parentIds.length === 0) return [];
    const ids = parentIds.map((id) => id.toHexString().toLowerCase());
    const rows = await this.db.query<{
      parent_withdraw_id: string | null;
      amount_total: string | number | null;
    }>(pgSql`
      SELECT parent_withdraw_id, amount_total
      FROM ${this.withdrawsTable}
      WHERE parent_withdraw_id = ANY(${ids}::text[])
        AND mycashback_voided_at IS NULL
    `);
    return rows.map((row) => {
      const parentId = pgObjectId(row.parent_withdraw_id);
      const amount = pgNum(row.amount_total);
      return {
        ...(parentId
          ? { parent_withdraw_id: parentId }
          : row.parent_withdraw_id !== null
            ? { parent_withdraw_id: row.parent_withdraw_id }
            : {}),
        ...(amount !== undefined ? { amount_total: amount } : {}),
      };
    });
  }

  async compareAndSetStampDeadline(input: {
    id: Types.ObjectId;
    requestedAt: Date | null;
    expiresAt: Date;
  }): Promise<boolean> {
    const idHex = requireObjectIdHex(input.id, 'withdraw id');
    const count = await this.db.execute(pgSql`
      UPDATE ${this.withdrawsTable}
      SET payout_correction_expires_at = ${toIsoParam(input.expiresAt)}::timestamptz,
          updated_at = now(),
          updated_at_kind = NULL,
          updated_at_raw = NULL,
          ${pgStripRowMarkersSql(['payout_correction_expires_at', 'updatedAt', 'updated_at'])}
      WHERE id = ${idHex}
        AND status = ${AWAITING_PAYOUT_DETAILS}
        AND method = 'bank_transfer'
        AND payout_correction_expires_at IS NULL
        AND ${nullableTsMatch('payout_correction_requested_at', input.requestedAt)}
    `);
    return count === 1;
  }

  async compareAndSetRestartDeadline(input: {
    id: Types.ObjectId;
    previousExpiresAt: Date;
    requestedAt: Date | null;
    restarted: Date;
  }): Promise<boolean> {
    const idHex = requireObjectIdHex(input.id, 'withdraw id');
    const count = await this.db.execute(pgSql`
      UPDATE ${this.withdrawsTable}
      SET payout_correction_expires_at = ${toIsoParam(input.restarted)}::timestamptz,
          updated_at = now(),
          updated_at_kind = NULL,
          updated_at_raw = NULL,
          ${pgStripRowMarkersSql(['payout_correction_expires_at', 'updatedAt', 'updated_at'])}
      WHERE id = ${idHex}
        AND status = ${AWAITING_PAYOUT_DETAILS}
        AND method = 'bank_transfer'
        AND payout_correction_expires_at = ${toIsoParam(input.previousExpiresAt)}::timestamptz
        AND payout_correction_noticed_at IS NULL
        AND ${nullableTsMatch('payout_correction_requested_at', input.requestedAt)}
    `);
    return count === 1;
  }

  async recordDeadlineNoticeSent(input: {
    id: Types.ObjectId;
    expiresAt: Date;
    requestedAt: Date | null;
    noticedAt: Date;
  }): Promise<void> {
    const idHex = requireObjectIdHex(input.id, 'withdraw id');
    await this.db.execute(pgSql`
      UPDATE ${this.withdrawsTable}
      SET payout_correction_noticed_at = ${toIsoParam(input.noticedAt)}::timestamptz,
          updated_at = now(),
          updated_at_kind = NULL,
          updated_at_raw = NULL,
          ${pgStripRowMarkersSql(['payout_correction_noticed_at', 'updatedAt', 'updated_at'])}
      WHERE id = ${idHex}
        AND status = ${AWAITING_PAYOUT_DETAILS}
        AND method = 'bank_transfer'
        AND payout_correction_expires_at = ${toIsoParam(input.expiresAt)}::timestamptz
        AND ${nullableTsMatch('payout_correction_requested_at', input.requestedAt)}
    `);
  }

  async claimReminder(input: {
    id: Types.ObjectId;
    expiresAt: Date;
    requestedAt: Date | null;
    remindedAt: Date;
  }): Promise<boolean> {
    const idHex = requireObjectIdHex(input.id, 'withdraw id');
    const count = await this.db.execute(pgSql`
      UPDATE ${this.withdrawsTable}
      SET payout_correction_reminded_at = ${toIsoParam(input.remindedAt)}::timestamptz,
          updated_at = now(),
          updated_at_kind = NULL,
          updated_at_raw = NULL,
          ${pgStripRowMarkersSql(['payout_correction_reminded_at', 'updatedAt', 'updated_at'])}
      WHERE id = ${idHex}
        AND status = ${AWAITING_PAYOUT_DETAILS}
        AND method = 'bank_transfer'
        AND payout_correction_expires_at = ${toIsoParam(input.expiresAt)}::timestamptz
        AND payout_correction_noticed_at IS NOT NULL
        AND payout_correction_reminded_at IS NULL
        AND ${nullableTsMatch('payout_correction_requested_at', input.requestedAt)}
    `);
    return count === 1;
  }

  async clearHeldClock(input: {
    id: Types.ObjectId;
    expiresAt: Date | null;
    noticedAt: Date | null;
    requestedAt: Date | null;
  }): Promise<boolean> {
    const idHex = requireObjectIdHex(input.id, 'withdraw id');
    const count = await this.db.execute(pgSql`
      UPDATE ${this.withdrawsTable}
      SET payout_correction_expires_at = NULL,
          payout_correction_noticed_at = NULL,
          payout_correction_reminded_at = NULL,
          updated_at = now(),
          updated_at_kind = NULL,
          updated_at_raw = NULL,
          ${pgStripRowMarkersSql(['payout_correction_expires_at', 'payout_correction_noticed_at', 'payout_correction_reminded_at', 'updatedAt', 'updated_at'])}
      WHERE id = ${idHex}
        AND status = ${AWAITING_PAYOUT_DETAILS}
        AND method = 'bank_transfer'
        AND ${nullableTsMatch('payout_correction_expires_at', input.expiresAt)}
        AND ${nullableTsMatch('payout_correction_noticed_at', input.noticedAt)}
        AND ${nullableTsMatch('payout_correction_requested_at', input.requestedAt)}
    `);
    return count === 1;
  }

  async clearRefusedNotice(input: {
    id: Types.ObjectId;
    expiresAt: Date | null;
    noticedAt: Date | null;
    requestedAt: Date | null;
  }): Promise<boolean> {
    const idHex = requireObjectIdHex(input.id, 'withdraw id');
    const count = await this.db.execute(pgSql`
      UPDATE ${this.withdrawsTable}
      SET payout_correction_noticed_at = NULL,
          payout_correction_reminded_at = NULL,
          updated_at = now(),
          updated_at_kind = NULL,
          updated_at_raw = NULL,
          ${pgStripRowMarkersSql(['payout_correction_noticed_at', 'payout_correction_reminded_at', 'updatedAt', 'updated_at'])}
      WHERE id = ${idHex}
        AND status = ${AWAITING_PAYOUT_DETAILS}
        AND method = 'bank_transfer'
        AND ${nullableTsMatch('payout_correction_expires_at', input.expiresAt)}
        AND ${nullableTsMatch('payout_correction_noticed_at', input.noticedAt)}
        AND ${nullableTsMatch('payout_correction_requested_at', input.requestedAt)}
    `);
    return count === 1;
  }

  async readWithdrawPrimary(id: Types.ObjectId): Promise<PayoutRow | null> {
    const idHex = requireObjectIdHex(id, 'withdraw id');
    const row = await this.db.queryOne<PgPayoutRow>(pgSql`
      SELECT ${PAYOUT_ROW_COLUMNS}
      FROM ${this.withdrawsTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    return row ? decodePayoutRow(row) : null;
  }

  async expireOneInTransaction(input: {
    id: Types.ObjectId;
    requestedAt: Date | null;
    expiresAt: Date;
    actorId: string;
    rejectionReason: string;
    onFencePending: () => void;
    onFencePassed: () => void;
  }): Promise<ExpiryWrite> {
    const idHex = requireObjectIdHex(input.id, 'withdraw id');
    return pgRunTransaction(this.connection, async (tx) => {
      const exec = postgresExecutorOf(tx);
      input.onFencePending();
      await currentWriteFence()?.assertInSession(
        tx as unknown as ClientSession,
      );
      input.onFencePassed();

      const endedSql = await exec.queryOne<PgPayoutRow>(pgSql`
        UPDATE ${this.withdrawsTable}
        SET status = 'rejected',
            status_kind = NULL,
            status_raw = NULL,
            rejection_code = ${PAYOUT_DETAILS_EXPIRED_REJECTION_CODE},
            rejection_reason = ${input.rejectionReason},
            updated_at = now(),
            updated_at_kind = NULL,
            updated_at_raw = NULL,
            ${pgStripRowMarkersSql(['status', 'rejection_code', 'rejection_reason', 'updatedAt', 'updated_at'])}
        WHERE id = ${idHex}
          AND status = ${AWAITING_PAYOUT_DETAILS}
          AND method = 'bank_transfer'
          AND ${nullableTsMatch('payout_correction_requested_at', input.requestedAt)}
          AND payout_correction_expires_at = ${toIsoParam(input.expiresAt)}::timestamptz
        RETURNING ${PAYOUT_ROW_COLUMNS}
      `);
      if (!endedSql) return { kind: 'skipped' };
      const ended = decodePayoutRow(endedSql);

      const companions = await exec.query<{
        id: string;
        status: string | null;
        amount_total: string | number | null;
      }>(pgSql`
        SELECT id, status, amount_total
        FROM ${this.withdrawsTable}
        WHERE parent_withdraw_id = ${idHex}
          AND mycashback_voided_at IS NULL
      `);
      const reservedElsewhere = companions.some(
        (companion) =>
          isReservedWithdrawStatus(companion.status ?? undefined) &&
          canonicalWithdrawStatus(companion.status ?? undefined) !==
            AWAITING_PAYOUT_DETAILS,
      );
      if (reservedElsewhere) {
        throw new PayoutDetailsExpiryBlockedError('companion_reserved');
      }

      const awaitingCompanions = companions.filter(
        (companion) =>
          canonicalWithdrawStatus(companion.status ?? undefined) ===
          AWAITING_PAYOUT_DETAILS,
      ).length;
      let companionAmountTotal = 0;
      for (const companion of companions) {
        companionAmountTotal += pgNum(companion.amount_total) ?? 0;
      }

      const moved = await exec.execute(pgSql`
        UPDATE ${this.withdrawsTable}
        SET status = 'rejected',
            status_kind = NULL,
            status_raw = NULL,
            rejection_code = ${PAYOUT_DETAILS_EXPIRED_REJECTION_CODE},
            updated_at = now(),
            updated_at_kind = NULL,
            updated_at_raw = NULL,
            ${pgStripRowMarkersSql(['status', 'rejection_code', 'updatedAt', 'updated_at'])}
        WHERE parent_withdraw_id = ${idHex}
          AND mycashback_voided_at IS NULL
          AND status = ${AWAITING_PAYOUT_DETAILS}
      `);
      if (moved !== awaitingCompanions) {
        throw new PayoutDetailsExpiryBlockedError('companion_mismatch');
      }

      await this.releaseReservationInTx(
        exec,
        idHex,
        ended.coupon_id,
        input.actorId,
      );

      await insertPgAdminActivity(exec, this.activityTable, {
        actor_type: 'system',
        actor_id: input.actorId,
        action: 'withdraw.status_changed',
        entity_type: 'withdraw',
        entity_id: idHex,
        summary: `Withdraw status ${AWAITING_PAYOUT_DETAILS} → rejected: payout details not updated within 15 days`,
        metadata: {
          from: AWAITING_PAYOUT_DETAILS,
          to: 'rejected',
          rejection_code: PAYOUT_DETAILS_EXPIRED_REJECTION_CODE,
          requested_at: input.requestedAt,
          expires_at: input.expiresAt,
          companion_status_changes: awaitingCompanions,
        },
      });

      assertWithdrawalsEnabledForJob();
      return { kind: 'expired', ended, companionAmountTotal };
    });
  }

  private async releaseReservationInTx(
    exec: PgQueryExecutor,
    withdrawIdHex: string,
    couponId: unknown,
    actorId: string,
  ): Promise<void> {
    if (isReleasedWithdrawStatus('rejected')) {
      const goGoPass = await exec.queryOne<{
        id: string;
        membership_id: string;
        benefit_key: string;
        period_start: string;
        period_end: string;
        slot: number;
        discount_amount: string | number;
      }>(pgSql`
        DELETE FROM ${this.goGoPassRedemptionsTable}
        WHERE id = (
          SELECT id
          FROM ${this.goGoPassRedemptionsTable}
          WHERE withdraw_id = ${withdrawIdHex}
          LIMIT 1
        )
        RETURNING id,
                  membership_id,
                  benefit_key,
                  ${utcCol('period_start')},
                  ${utcCol('period_end')},
                  slot,
                  discount_amount
      `);
      if (goGoPass) {
        await insertPgAdminActivity(exec, this.activityTable, {
          actor_type: 'system',
          actor_id: actorId,
          action: 'withdraw.gogopass_benefit.released',
          entity_type: 'withdraw',
          entity_id: withdrawIdHex,
          summary: `Released GoGoPass benefit slot ${goGoPass.slot} after payout details expiry`,
          metadata: {
            redemption_id: goGoPass.id,
            membership_id: goGoPass.membership_id,
            benefit_key: goGoPass.benefit_key,
            period_start: pgNullableDate(goGoPass.period_start),
            period_end: pgNullableDate(goGoPass.period_end),
            slot: Number(goGoPass.slot),
            discount_amount: pgNum(goGoPass.discount_amount) ?? 0,
            previous_status: AWAITING_PAYOUT_DETAILS,
            next_status: 'rejected',
          },
        });
      }
    }

    if (
      shouldRestoreWithdrawFeeCoupon({
        previousStatus: AWAITING_PAYOUT_DETAILS,
        nextStatus: 'rejected',
        couponId,
      })
    ) {
      const couponRedemption = await exec.queryOne<{
        coupon_id: string;
        code_snapshot: string;
      }>(pgSql`
        DELETE FROM ${this.couponRedemptionsTable}
        WHERE id = (
          SELECT id
          FROM ${this.couponRedemptionsTable}
          WHERE withdraw_id = ${withdrawIdHex}
          LIMIT 1
        )
        RETURNING coupon_id, code_snapshot
      `);
      if (couponRedemption) {
        const decremented = await exec.execute(pgSql`
          UPDATE ${this.couponsTable}
          SET quantity_used = quantity_used - 1,
              updated_at = now()
          WHERE id = ${couponRedemption.coupon_id}
            AND quantity_used > 0
        `);
        if (decremented !== 1) {
          throw new ConflictException(
            'Coupon inventory could not be restored safely.',
          );
        }
        await insertPgAdminActivity(exec, this.activityTable, {
          actor_type: 'system',
          actor_id: actorId,
          action: 'withdraw.fee_coupon.restored',
          entity_type: 'withdraw',
          entity_id: withdrawIdHex,
          summary: `Restored fee coupon ${couponRedemption.code_snapshot ?? ''} after payout details expiry`,
          metadata: {
            coupon_id: couponRedemption.coupon_id,
            code: couponRedemption.code_snapshot,
            previous_status: AWAITING_PAYOUT_DETAILS,
            next_status: 'rejected',
          },
        });
      }
    }
  }
}
