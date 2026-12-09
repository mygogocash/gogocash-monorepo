import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  escapeLikeLiteral,
  fromUtcIso,
  newObjectIdHex,
  requireObjectIdHex,
  resolvePgExecutor,
  rethrowPgDuplicate,
  toIsoParam,
  utcCol,
} from 'src/admin/admin-b2-pg.helpers';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from 'src/admin/summary/admin-v2-summary';
import {
  pgSql,
  pgTable,
  wrapPgPool,
  type PgConnection,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  WITHDRAW_FEE_DISCOUNT_MODES,
  type WithdrawFeeDiscountMode,
} from 'src/withdraw/schemas/withdraw-fee-coupon.schema';

import {
  type NewWithdrawFeeCoupon,
  type WithdrawFeeCouponEdit,
  type WithdrawFeeCouponRecord,
  WithdrawFeeCouponsPort,
  type WithdrawFeeCouponStatusRow,
  type WithdrawFeeCouponUseRow,
  type WithdrawFeeCouponWithdrawalRow,
} from './withdraw-fee-coupons.port';

export interface PostgresWithdrawFeeCouponsOptions {
  readonly schema?: string;
}

type RawCouponRow = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  discount_mode: string;
  discount_value: string | number;
  currency: string;
  start_at: string | null;
  end_at: string | null;
  disabled: boolean | null;
  quantity: number | null;
  quantity_used: number;
  unlimited_quantity: boolean | null;
  usage_per_user: number;
  applies_to: string[] | null;
  min_withdraw_amount: string | number | null;
  created_at: string | null;
  updated_at: string | null;
  version: number | null;
  extra: Record<string, unknown> | null;
};

type RawUseRow = {
  id: string;
  coupon_id: string;
  withdraw_id: string;
  discount_amount: string | number | null;
  discount_amount_kind: string | null;
  discount_amount_raw: unknown;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  created_at: string | null;
};

type RawWithdrawalCurrencyRow = {
  id: string;
  currency: string;
  currency_kind: string | null;
  currency_raw: unknown;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
};

const VALIDATION_ERROR = 'ValidationError';

function validationError(message: string): Error {
  const err = new Error(message);
  err.name = VALIDATION_ERROR;
  return err;
}

function searchTerms(search?: string): {
  readonly trimmed: string;
  readonly pattern: string;
} | null {
  const trimmed = search?.trim().slice(0, 100) ?? '';
  if (!trimmed) return null;
  return {
    trimmed,
    pattern: `%${escapeLikeLiteral(trimmed)}%`,
  };
}

function couponWhere(search?: string): PgSqlFragment {
  const q = searchTerms(search);
  if (!q) return pgSql`TRUE`;
  return pgSql`(code ILIKE ${q.pattern} ESCAPE '\\' OR name ILIKE ${q.pattern} ESCAPE '\\')`;
}

function nullKeysOf(extra: Record<string, unknown> | null): Set<string> {
  const raw = extra?.__null_keys;
  return new Set(
    Array.isArray(raw)
      ? raw.filter((v): v is string => typeof v === 'string')
      : [],
  );
}

function absentKeysOf(extra: Record<string, unknown> | null): Set<string> {
  const raw = extra?.__absent_keys;
  return new Set(
    Array.isArray(raw)
      ? raw.filter((v): v is string => typeof v === 'string')
      : [],
  );
}

function mapNullableField(
  out: Record<string, unknown>,
  key: string,
  val: unknown,
  nullKeys: Set<string>,
  absentKeys: Set<string>,
): void {
  if (absentKeys.has(key)) return;
  if (val === null || val === undefined) {
    if (nullKeys.has(key)) out[key] = null;
    return;
  }
  out[key] = val;
}

function toCouponRecord(raw: RawCouponRow): WithdrawFeeCouponRecord {
  const nullKeys = nullKeysOf(raw.extra);
  const absentKeys = absentKeysOf(raw.extra);
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(raw.id),
    code: raw.code,
    name: raw.name,
  };
  mapNullableField(out, 'description', raw.description, nullKeys, absentKeys);
  out.discount_mode = raw.discount_mode as WithdrawFeeDiscountMode;
  out.discount_value = Number(raw.discount_value);
  out.currency = raw.currency;
  out.start_at = fromUtcIso(raw.start_at)!;
  out.end_at = fromUtcIso(raw.end_at)!;
  mapNullableField(out, 'disabled', raw.disabled, nullKeys, absentKeys);
  mapNullableField(out, 'quantity', raw.quantity, nullKeys, absentKeys);
  out.quantity_used = Number(raw.quantity_used);
  mapNullableField(
    out,
    'unlimited_quantity',
    raw.unlimited_quantity,
    nullKeys,
    absentKeys,
  );
  out.usage_per_user = Number(raw.usage_per_user);
  mapNullableField(out, 'applies_to', raw.applies_to, nullKeys, absentKeys);
  mapNullableField(
    out,
    'min_withdraw_amount',
    raw.min_withdraw_amount === null ? null : Number(raw.min_withdraw_amount),
    nullKeys,
    absentKeys,
  );
  const createdAt = fromUtcIso(raw.created_at);
  if (createdAt !== undefined && !absentKeys.has('createdAt')) {
    out.createdAt = createdAt;
  }
  const updatedAt = fromUtcIso(raw.updated_at);
  if (updatedAt !== undefined && !absentKeys.has('updatedAt')) {
    out.updatedAt = updatedAt;
  }
  if (
    raw.version !== null &&
    raw.version !== undefined &&
    !absentKeys.has('__v')
  ) {
    out.__v = Number(raw.version);
  }
  if (raw.extra) {
    for (const [key, val] of Object.entries(raw.extra)) {
      if (key === '__null_keys' || key === '__absent_keys') continue;
      if (!(key in out)) out[key] = val;
    }
  }
  return out as unknown as WithdrawFeeCouponRecord;
}

function toStatusRow(raw: RawCouponRow): WithdrawFeeCouponStatusRow {
  const nullKeys = nullKeysOf(raw.extra);
  const absentKeys = absentKeysOf(raw.extra);
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(raw.id),
  };
  mapNullableField(out, 'disabled', raw.disabled, nullKeys, absentKeys);
  out.start_at = fromUtcIso(raw.start_at)!;
  out.end_at = fromUtcIso(raw.end_at)!;
  mapNullableField(out, 'quantity', raw.quantity, nullKeys, absentKeys);
  out.quantity_used = Number(raw.quantity_used);
  mapNullableField(
    out,
    'unlimited_quantity',
    raw.unlimited_quantity,
    nullKeys,
    absentKeys,
  );
  return out as unknown as WithdrawFeeCouponStatusRow;
}

function validateCouponValues(input: {
  code: string;
  name: string;
  discount_mode: unknown;
  discount_value: unknown;
  currency: string;
  start_at: unknown;
  end_at: unknown;
  quantity?: unknown;
  quantity_used: unknown;
  usage_per_user: unknown;
  min_withdraw_amount?: unknown;
}): void {
  if (!input.code) throw validationError('code is required');
  if (!input.name) throw validationError('name is required');
  if (
    typeof input.discount_mode !== 'string' ||
    !(WITHDRAW_FEE_DISCOUNT_MODES as readonly string[]).includes(
      input.discount_mode,
    )
  ) {
    throw validationError('discount_mode is invalid');
  }
  if (
    typeof input.discount_value !== 'number' ||
    !Number.isFinite(input.discount_value) ||
    input.discount_value < 0
  ) {
    throw validationError('discount_value must be >= 0');
  }
  if (input.currency.length < 3 || input.currency.length > 8) {
    throw validationError('currency must be 3..8 characters');
  }
  if (
    !(input.start_at instanceof Date) ||
    Number.isNaN(input.start_at.getTime())
  ) {
    throw validationError('start_at must be a Date');
  }
  if (!(input.end_at instanceof Date) || Number.isNaN(input.end_at.getTime())) {
    throw validationError('end_at must be a Date');
  }
  if (input.quantity !== undefined && input.quantity !== null) {
    if (
      typeof input.quantity !== 'number' ||
      !Number.isInteger(input.quantity) ||
      input.quantity < 1
    ) {
      throw validationError('quantity must be an integer >= 1');
    }
  }
  if (
    typeof input.quantity_used !== 'number' ||
    !Number.isFinite(input.quantity_used) ||
    input.quantity_used < 0
  ) {
    throw validationError('quantity_used must be >= 0');
  }
  if (
    typeof input.usage_per_user !== 'number' ||
    !Number.isInteger(input.usage_per_user) ||
    input.usage_per_user < 1
  ) {
    throw validationError('usage_per_user must be an integer >= 1');
  }
  if (
    input.min_withdraw_amount !== undefined &&
    input.min_withdraw_amount !== null
  ) {
    if (
      typeof input.min_withdraw_amount !== 'number' ||
      !Number.isFinite(input.min_withdraw_amount) ||
      input.min_withdraw_amount < 0
    ) {
      throw validationError('min_withdraw_amount must be >= 0');
    }
  }
}

function couponSelectCols(): PgSqlFragment {
  return pgSql`
    id, code, name, description, discount_mode, discount_value::text AS discount_value,
    currency, ${utcCol('start_at')}, ${utcCol('end_at')}, disabled,
    quantity, quantity_used, unlimited_quantity, usage_per_user, applies_to,
    min_withdraw_amount::text AS min_withdraw_amount,
    ${utcCol('created_at')}, ${utcCol('updated_at')}, version, extra
  `;
}

/**
 * Direct-`pg` implementation of {@link WithdrawFeeCouponsPort} over
 * `withdraw_fee_coupons`, `withdraw_fee_coupon_redemptions`, and `withdraws`.
 */
@Injectable()
export class PostgresWithdrawFeeCouponsAdapter extends WithdrawFeeCouponsPort {
  private readonly couponsTable;
  private readonly usesTable;
  private readonly withdrawsTable;

  constructor(
    private readonly connection: PgConnection,
    options: PostgresWithdrawFeeCouponsOptions = {},
  ) {
    super();
    this.couponsTable = pgTable('withdraw_fee_coupons', options.schema);
    this.usesTable = pgTable('withdraw_fee_coupon_redemptions', options.schema);
    this.withdrawsTable = pgTable('withdraws', options.schema);
  }

  private runWithSummaryTimeout<T>(
    fn: (exec: PgQueryExecutor) => Promise<T>,
  ): Promise<T> {
    if (
      'connect' in this.connection &&
      typeof this.connection.connect === 'function'
    ) {
      return wrapPgPool(
        this.connection as Pick<Pool, 'query' | 'connect'>,
      ).runWithStatementTimeout(`${ADMIN_V2_SUMMARY_MAX_TIME_MS}ms`, fn);
    }
    return fn(resolvePgExecutor(this.connection));
  }

  async listNewestFirst(
    search: string | undefined,
    skip: number,
    limit: number,
  ): Promise<WithdrawFeeCouponRecord[]> {
    const exec = resolvePgExecutor(this.connection);
    const rows = await exec.query<RawCouponRow>(pgSql`
      SELECT ${couponSelectCols()}
      FROM ${this.couponsTable}
      WHERE ${couponWhere(search)}
      ORDER BY created_at DESC NULLS LAST, seq ASC NULLS LAST, id ASC
      OFFSET ${Math.trunc(skip)}
      LIMIT ${Math.trunc(limit)}
    `);
    return rows.map(toCouponRecord);
  }

  async count(search: string | undefined): Promise<number> {
    const exec = resolvePgExecutor(this.connection);
    const row = await exec.queryOne<{ total: string | number }>(pgSql`
      SELECT COUNT(*)::text AS total
      FROM ${this.couponsTable}
      WHERE ${couponWhere(search)}
    `);
    return Number(row?.total ?? 0);
  }

  async findStatusRows(
    search: string | undefined,
  ): Promise<WithdrawFeeCouponStatusRow[]> {
    return this.runWithSummaryTimeout(async (exec) => {
      const rows = await exec.query<RawCouponRow>(pgSql`
        SELECT
          id, disabled, ${utcCol('start_at')}, ${utcCol('end_at')},
          quantity, quantity_used, unlimited_quantity, extra
        FROM ${this.couponsTable}
        WHERE ${couponWhere(search)}
        ORDER BY seq ASC NULLS LAST, id ASC
      `);
      return rows.map(toStatusRow);
    });
  }

  async findUses(
    couponIds: readonly Types.ObjectId[],
  ): Promise<WithdrawFeeCouponUseRow[]> {
    if (couponIds.length === 0) return [];
    const ids = couponIds.map((id) => id.toHexString().toLowerCase());
    return this.runWithSummaryTimeout(async (exec) => {
      const rows = await exec.query<RawUseRow>(pgSql`
        SELECT
          id, coupon_id, withdraw_id,
          discount_amount::text AS discount_amount,
          discount_amount_kind, discount_amount_raw,
          stored_absent_keys, stored_null_keys,
          ${utcCol('created_at')}
        FROM ${this.usesTable}
        WHERE coupon_id = ANY(${ids}::text[])
        ORDER BY seq ASC NULLS LAST, id ASC
      `);
      return rows.map((row): WithdrawFeeCouponUseRow => {
        const absent = new Set(row.stored_absent_keys ?? []);
        const nulls = new Set(row.stored_null_keys ?? []);
        const out: WithdrawFeeCouponUseRow = {
          _id: new Types.ObjectId(row.id),
          coupon_id: new Types.ObjectId(row.coupon_id),
          withdraw_id: new Types.ObjectId(row.withdraw_id),
          createdAt: fromUtcIso(row.created_at)!,
        };
        if (!absent.has('discount_amount')) {
          if (nulls.has('discount_amount')) {
            out.discount_amount = null;
          } else if (
            row.discount_amount_kind === 'text' ||
            row.discount_amount_kind === 'other' ||
            row.discount_amount_kind === 'string'
          ) {
            out.discount_amount = row.discount_amount_raw;
          } else if (row.discount_amount !== null) {
            out.discount_amount = Number(row.discount_amount);
          }
        }
        return out;
      });
    });
  }

  async findWithdrawalCurrencies(
    withdrawIds: readonly Types.ObjectId[],
  ): Promise<WithdrawFeeCouponWithdrawalRow[]> {
    if (withdrawIds.length === 0) return [];
    const ids = withdrawIds.map((id) => id.toHexString().toLowerCase());
    return this.runWithSummaryTimeout(async (exec) => {
      const rows = await exec.query<RawWithdrawalCurrencyRow>(pgSql`
        SELECT
          id, currency, currency_kind, currency_raw,
          stored_absent_keys, stored_null_keys
        FROM ${this.withdrawsTable}
        WHERE id = ANY(${ids}::text[])
        ORDER BY seq ASC NULLS LAST, id ASC
      `);
      return rows.map((row): WithdrawFeeCouponWithdrawalRow => {
        const absent = new Set(row.stored_absent_keys ?? []);
        const nulls = new Set(row.stored_null_keys ?? []);
        const out: WithdrawFeeCouponWithdrawalRow = {
          _id: new Types.ObjectId(row.id),
        };
        if (!absent.has('currency')) {
          if (nulls.has('currency')) {
            out.currency = null;
          } else if (row.currency_kind && row.currency_kind !== 'string') {
            out.currency = row.currency_raw;
          } else {
            out.currency = row.currency;
          }
        }
        return out;
      });
    });
  }

  async insertCoupon(
    coupon: NewWithdrawFeeCoupon,
    tx: TransactionToken,
  ): Promise<WithdrawFeeCouponRecord> {
    const exec = resolvePgExecutor(this.connection, tx);
    const id = newObjectIdHex();
    const now = new Date();
    const code = String(coupon.code ?? '')
      .trim()
      .toUpperCase();
    const name = String(coupon.name ?? '').trim();
    const description =
      coupon.description === undefined || coupon.description === null
        ? undefined
        : String(coupon.description).trim();
    const currency = String(coupon.currency ?? 'THB')
      .trim()
      .toUpperCase();
    const discountValue = coupon.discount_value ?? 0;
    const disabled = coupon.disabled ?? false;
    const quantityUsed = coupon.quantity_used ?? 0;
    const unlimitedQuantity = coupon.unlimited_quantity ?? true;
    const usagePerUser = coupon.usage_per_user ?? 1;
    const appliesTo = Array.isArray(coupon.applies_to)
      ? [...coupon.applies_to]
      : ['bank_transfer'];

    validateCouponValues({
      code,
      name,
      discount_mode: coupon.discount_mode,
      discount_value: discountValue,
      currency,
      start_at: coupon.start_at,
      end_at: coupon.end_at,
      quantity: coupon.quantity,
      quantity_used: quantityUsed,
      usage_per_user: usagePerUser,
      min_withdraw_amount: coupon.min_withdraw_amount,
    });

    const nullKeys: string[] = [];
    if (coupon.description === null) nullKeys.push('description');
    if (coupon.quantity === null) nullKeys.push('quantity');
    if (coupon.min_withdraw_amount === null) {
      nullKeys.push('min_withdraw_amount');
    }
    const extraJson =
      nullKeys.length > 0 ? JSON.stringify({ __null_keys: nullKeys }) : null;

    try {
      const inserted = await exec.queryOne<RawCouponRow>(pgSql`
        INSERT INTO ${this.couponsTable} (
          id, code, name, description, discount_mode, discount_value, currency,
          start_at, end_at, disabled, quantity, quantity_used,
          unlimited_quantity, usage_per_user, applies_to, min_withdraw_amount,
          created_at, updated_at, version, extra
        )
        VALUES (
          ${id}, ${code}, ${name}, ${description ?? null}, ${coupon.discount_mode},
          ${String(discountValue)}::numeric, ${currency},
          ${toIsoParam(coupon.start_at)}::timestamptz,
          ${toIsoParam(coupon.end_at)}::timestamptz,
          ${disabled}, ${coupon.quantity ?? null}, ${quantityUsed},
          ${unlimitedQuantity}, ${usagePerUser}, ${appliesTo}::text[],
          ${coupon.min_withdraw_amount === undefined || coupon.min_withdraw_amount === null ? null : String(coupon.min_withdraw_amount)}::numeric,
          ${toIsoParam(now)}::timestamptz,
          ${toIsoParam(now)}::timestamptz,
          ${0},
          ${extraJson}::jsonb
        )
        RETURNING ${couponSelectCols()}
      `);
      return toCouponRecord(inserted!);
    } catch (error) {
      return rethrowPgDuplicate(tx, error);
    }
  }

  async editCoupon(
    id: string,
    decide: (
      coupon: Readonly<WithdrawFeeCouponRecord>,
    ) => WithdrawFeeCouponEdit,
    tx: TransactionToken,
  ): Promise<WithdrawFeeCouponRecord | null> {
    const idHex = requireObjectIdHex(id, 'id');
    const exec = resolvePgExecutor(this.connection, tx);
    const existingRaw = await exec.queryOne<RawCouponRow>(pgSql`
      SELECT ${couponSelectCols()}
      FROM ${this.couponsTable}
      WHERE id = ${idHex}
      FOR UPDATE
    `);
    if (!existingRaw) return null;

    const current = toCouponRecord(existingRaw);
    const edit = decide(current);
    if (Object.keys(edit).length === 0) {
      return current;
    }

    const next: Record<string, unknown> = { ...current };
    for (const [key, value] of Object.entries(edit)) {
      if (value === undefined) {
        delete next[key];
      } else {
        next[key] = value;
      }
    }

    const code = String(next.code ?? '')
      .trim()
      .toUpperCase();
    const name = String(next.name ?? '').trim();
    const description =
      next.description === undefined || next.description === null
        ? next.description
        : String(next.description).trim();
    const currency = String(next.currency ?? 'THB')
      .trim()
      .toUpperCase();
    const discountValue = Number(next.discount_value ?? 0);
    const disabled = next.disabled as boolean | null | undefined;
    const quantity = next.quantity as number | null | undefined;
    const quantityUsed = Number(next.quantity_used ?? 0);
    const unlimitedQuantity = next.unlimited_quantity as
      boolean | null | undefined;
    const usagePerUser = Number(next.usage_per_user ?? 1);
    const appliesTo = Array.isArray(next.applies_to)
      ? next.applies_to.map(String)
      : next.applies_to === null
        ? null
        : ['bank_transfer'];
    const minWithdrawAmount = next.min_withdraw_amount as
      number | null | undefined;

    validateCouponValues({
      code,
      name,
      discount_mode: next.discount_mode,
      discount_value: discountValue,
      currency,
      start_at: next.start_at,
      end_at: next.end_at,
      quantity,
      quantity_used: quantityUsed,
      usage_per_user: usagePerUser,
      min_withdraw_amount: minWithdrawAmount,
    });

    const nullKeys = new Set(nullKeysOf(existingRaw.extra));
    const absentKeys = new Set(absentKeysOf(existingRaw.extra));
    const bumpVersion =
      Object.prototype.hasOwnProperty.call(edit, 'applies_to') ||
      absentKeys.has('applies_to');
    absentKeys.delete('applies_to');
    if (bumpVersion) {
      absentKeys.delete('__v');
    }
    for (const optKey of [
      'description',
      'disabled',
      'quantity',
      'unlimited_quantity',
      'applies_to',
      'min_withdraw_amount',
    ] as const) {
      if (Object.prototype.hasOwnProperty.call(edit, optKey)) {
        const val = (edit as Record<string, unknown>)[optKey];
        if (val === undefined) {
          nullKeys.delete(optKey);
          absentKeys.delete(optKey);
        } else if (val === null) {
          nullKeys.add(optKey);
          absentKeys.delete(optKey);
        } else {
          nullKeys.delete(optKey);
          absentKeys.delete(optKey);
        }
      }
    }

    const nextExtra: Record<string, unknown> = { ...(existingRaw.extra ?? {}) };
    delete nextExtra.__null_keys;
    delete nextExtra.__absent_keys;
    if (nullKeys.size > 0) nextExtra.__null_keys = [...nullKeys];
    if (absentKeys.size > 0) nextExtra.__absent_keys = [...absentKeys];
    const extraJson =
      Object.keys(nextExtra).length > 0 ? JSON.stringify(nextExtra) : null;

    const updatedAt = new Date();
    try {
      const updated = await exec.queryOne<RawCouponRow>(pgSql`
        UPDATE ${this.couponsTable}
        SET
          code = ${code},
          name = ${name},
          description = ${typeof description === 'string' ? description : null},
          discount_mode = ${String(next.discount_mode)},
          discount_value = ${String(discountValue)}::numeric,
          currency = ${currency},
          start_at = ${toIsoParam(next.start_at as Date)}::timestamptz,
          end_at = ${toIsoParam(next.end_at as Date)}::timestamptz,
          disabled = ${disabled ?? null},
          quantity = ${quantity ?? null},
          quantity_used = ${quantityUsed},
          unlimited_quantity = ${unlimitedQuantity ?? null},
          usage_per_user = ${usagePerUser},
          applies_to = ${appliesTo}::text[],
          min_withdraw_amount = ${minWithdrawAmount === undefined || minWithdrawAmount === null ? null : String(minWithdrawAmount)}::numeric,
          updated_at = ${toIsoParam(updatedAt)}::timestamptz,
          version = ${bumpVersion ? ((current as { __v?: number }).__v ?? 0) + 1 : ((current as { __v?: number }).__v ?? null)},
          extra = ${extraJson}::jsonb
        WHERE id = ${idHex}
        RETURNING ${couponSelectCols()}
      `);
      return updated ? toCouponRecord(updated) : null;
    } catch (error) {
      return rethrowPgDuplicate(tx, error);
    }
  }
}
