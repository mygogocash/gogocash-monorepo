import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { toIsoParam } from 'src/admin/admin-b2-pg.helpers';
import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';

import {
  insertPgAdminAccount,
  insertPgAdminRegion,
  insertPgAdminRole,
} from './admin-f5-pg-recording-kit';

type Row = Record<string, unknown>;

const PLACEHOLDER_HEX = '000000000000000000000000';
const HEX_24 = /^[0-9a-f]{24}$/i;

export async function insertPgWithdrawFeeCoupons(
  pool: Pool,
  schema: string,
  rows: Row[],
): Promise<void> {
  const exec = toPgExecutor(pool);
  const table = pgTable('withdraw_fee_coupons', schema);
  for (const row of rows) {
    const nullKeys: string[] = [];
    const absentKeys: string[] = [];
    for (const opt of [
      'description',
      'disabled',
      'quantity',
      'unlimited_quantity',
      'applies_to',
      'min_withdraw_amount',
    ]) {
      if (!Object.prototype.hasOwnProperty.call(row, opt)) {
        absentKeys.push(opt);
      } else if (row[opt] === null) {
        nullKeys.push(opt);
      }
    }
    if (!Object.prototype.hasOwnProperty.call(row, '__v')) {
      absentKeys.push('__v');
    }
    const extra: Row = {};
    if (nullKeys.length > 0) extra.__null_keys = nullKeys;
    if (absentKeys.length > 0) extra.__absent_keys = absentKeys;

    await exec.execute(pgSql`
      INSERT INTO ${table} (
        id, code, name, description, discount_mode, discount_value, currency,
        start_at, end_at, disabled, quantity, quantity_used,
        unlimited_quantity, usage_per_user, applies_to, min_withdraw_amount,
        created_at, updated_at, version, extra
      ) VALUES (
        ${String(row._id).toLowerCase()},
        ${String(row.code)},
        ${String(row.name)},
        ${typeof row.description === 'string' ? row.description : null},
        ${String(row.discount_mode)},
        ${String(row.discount_value)}::numeric,
        ${String(row.currency)},
        ${toIsoParam(row.start_at as Date)}::timestamptz,
        ${toIsoParam(row.end_at as Date)}::timestamptz,
        ${typeof row.disabled === 'boolean' ? row.disabled : null},
        ${typeof row.quantity === 'number' ? row.quantity : null},
        ${Number(row.quantity_used ?? 0)},
        ${typeof row.unlimited_quantity === 'boolean' ? row.unlimited_quantity : null},
        ${Number(row.usage_per_user ?? 1)},
        ${Array.isArray(row.applies_to) ? (row.applies_to as string[]) : null}::text[],
        ${typeof row.min_withdraw_amount === 'number' ? String(row.min_withdraw_amount) : null}::numeric,
        ${toIsoParam(row.createdAt as Date | undefined)}::timestamptz,
        ${toIsoParam(row.updatedAt as Date | undefined)}::timestamptz,
        ${typeof row.__v === 'number' ? row.__v : null},
        ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
      )
    `);
  }
}

export async function insertPgWithdrawFeeCouponUses(
  pool: Pool,
  schema: string,
  rows: Row[],
): Promise<void> {
  const exec = toPgExecutor(pool);
  const table = pgTable('withdraw_fee_coupon_redemptions', schema);
  for (const row of rows) {
    const absentKeys: string[] = [];
    const nullKeys: string[] = [];
    let discountVal: string | null = null;
    let discountKind: string | null = null;
    let discountRaw: string | null = null;
    if (!Object.prototype.hasOwnProperty.call(row, 'discount_amount')) {
      absentKeys.push('discount_amount');
      discountVal = '0';
    } else if (row.discount_amount === null) {
      nullKeys.push('discount_amount');
      discountVal = '0';
      discountKind = 'null';
    } else if (typeof row.discount_amount === 'number') {
      discountVal = String(row.discount_amount);
      discountKind = 'number';
    } else {
      discountVal = '0';
      discountKind = 'text';
      discountRaw = JSON.stringify(row.discount_amount);
    }

    const rawUserId = row.user_id;
    const userIdHex =
      rawUserId instanceof Types.ObjectId
        ? rawUserId.toHexString().toLowerCase()
        : typeof rawUserId === 'string' && HEX_24.test(rawUserId)
          ? rawUserId.toLowerCase()
          : PLACEHOLDER_HEX;

    const rawId: unknown = row._id;
    await exec.execute(pgSql`
      INSERT INTO ${table} (
        id, coupon_id, user_id, withdraw_id, code_snapshot,
        base_fee, discount_amount, final_fee,
        discount_amount_kind, discount_amount_raw,
        stored_absent_keys, stored_null_keys,
        created_at, updated_at, version
      ) VALUES (
        ${rawId instanceof Types.ObjectId ? rawId.toHexString().toLowerCase() : String(rawId).toLowerCase()},
        ${row.coupon_id instanceof Types.ObjectId ? row.coupon_id.toHexString().toLowerCase() : String(row.coupon_id).toLowerCase()},
        ${userIdHex},
        ${row.withdraw_id instanceof Types.ObjectId ? row.withdraw_id.toHexString().toLowerCase() : String(row.withdraw_id).toLowerCase()},
        ${String(row.code_snapshot ?? row.code ?? 'COUPON')},
        ${String(typeof row.base_fee === 'number' ? row.base_fee : 0)}::numeric,
        ${discountVal}::numeric,
        ${String(typeof row.final_fee === 'number' ? row.final_fee : 0)}::numeric,
        ${discountKind},
        ${discountRaw}::jsonb,
        ${absentKeys.length > 0 ? absentKeys : null}::text[],
        ${nullKeys.length > 0 ? nullKeys : null}::text[],
        ${toIsoParam(row.createdAt as Date | undefined)}::timestamptz,
        ${toIsoParam(row.updatedAt as Date | undefined)}::timestamptz,
        ${0}
      )
    `);
  }
}

async function insertPgWithdrawFeeCouponWithdrawals(
  pool: Pool,
  schema: string,
  rows: Row[],
): Promise<void> {
  const exec = toPgExecutor(pool);
  const table = pgTable('withdraws', schema);
  for (const row of rows) {
    const absentKeys: string[] = [];
    const nullKeys: string[] = [];
    let currency = 'THB';
    let currencyKind: string | null = 'string';
    let currencyRaw: string | null = null;
    if (!Object.prototype.hasOwnProperty.call(row, 'currency')) {
      absentKeys.push('currency');
    } else if (row.currency === null) {
      nullKeys.push('currency');
      currencyKind = 'null';
    } else if (typeof row.currency === 'string') {
      currency = row.currency;
    } else {
      currencyKind = 'other';
      currencyRaw = JSON.stringify(row.currency);
    }

    const extra: Row = {};
    if (typeof row.amount === 'number') extra.amount = row.amount;

    const rawId: unknown = row._id;
    await exec.execute(pgSql`
      INSERT INTO ${table} (
        id, amount_total, amount_net, percent_fee, status, method,
        user_id, conversion_id, currency, currency_kind, currency_raw,
        stored_absent_keys, stored_null_keys, created_at, extra
      ) VALUES (
        ${rawId instanceof Types.ObjectId ? rawId.toHexString().toLowerCase() : String(rawId).toLowerCase()},
        ${String(typeof row.amount === 'number' ? row.amount : 0)}::numeric,
        ${'0'}::numeric,
        ${'0'}::numeric,
        ${String(row.status ?? 'pending')},
        ${String(row.method ?? 'bank_transfer')},
        ${row.user_id instanceof Types.ObjectId ? row.user_id.toHexString().toLowerCase() : PLACEHOLDER_HEX},
        ${'{}'}::bigint[],
        ${currency},
        ${currencyKind},
        ${currencyRaw}::jsonb,
        ${absentKeys.length > 0 ? absentKeys : null}::text[],
        ${nullKeys.length > 0 ? nullKeys : null}::text[],
        ${toIsoParam(row.createdAt as Date | undefined)}::timestamptz,
        ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
      )
    `);
  }
}

export async function replacePgWithdrawFeeCouponSeeds(
  pool: Pool,
  schema: string,
  seeds: {
    coupons: Row[];
    uses: Row[];
    withdrawals: Row[];
    admins: Row[];
    regions: Row[];
    roles: Row[];
  },
): Promise<void> {
  await pool.query(
    `TRUNCATE TABLE "${schema}".withdraw_fee_coupon_redemptions, "${schema}".withdraw_fee_coupons, "${schema}".withdraws, "${schema}".user_admins, "${schema}".admin_regions, "${schema}".admin_roles, "${schema}".admin_activity_events CASCADE`,
  );
  await insertPgWithdrawFeeCoupons(pool, schema, seeds.coupons);
  await insertPgWithdrawFeeCouponUses(pool, schema, seeds.uses);
  await insertPgWithdrawFeeCouponWithdrawals(pool, schema, seeds.withdrawals);
  for (const row of seeds.admins) {
    await insertPgAdminAccount(pool, schema, row);
  }
  for (const row of seeds.regions) {
    await insertPgAdminRegion(pool, schema, row);
  }
  for (const row of seeds.roles) {
    await insertPgAdminRole(pool, schema, row);
  }
}
