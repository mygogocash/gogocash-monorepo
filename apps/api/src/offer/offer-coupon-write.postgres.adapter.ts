import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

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
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  OfferCouponWritePort,
  type CouponArchiveFields,
  type CouponOfferIdRow,
  type CouponWriteFields,
  type OfferCountriesRow,
  type StoredCouponRow,
} from './offer-coupon-write.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

type CouponColKind = 'text' | 'bool' | 'int' | 'decimal' | 'date';

const COUPON_FIELD_SPECS: Readonly<Record<string, CouponColKind>> = {
  name: 'text',
  description: 'text',
  code: 'text',
  code_enabled: 'bool',
  start_date: 'text',
  end_date: 'text',
  start_time: 'text',
  end_time: 'text',
  eligibility: 'text',
  min_spend: 'text',
  min_spend_currency: 'text',
  max_cap: 'decimal',
  max_cap_enabled: 'bool',
  max_cap_currency: 'text',
  discount: 'decimal',
  discount_type: 'text',
  discount_currency: 'text',
  quantity: 'decimal',
  unlimited_amount_enabled: 'bool',
  one_time_use_enabled: 'bool',
  usage_per_user: 'decimal',
  quantity_used: 'int',
  disabled: 'bool',
  archived_by_admin_id: 'text',
  archived_by_admin_email: 'text',
  link: 'text',
  terms_and_conditions: 'text',
};

const COUPON_SELECT_COLUMNS = pgRaw(
  [
    'id',
    'offer_id',
    'offer_id_present',
    'offer_id_kind',
    'offer_id_raw',
    ...Object.keys(COUPON_FIELD_SPECS),
    `to_char(archived_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS archived_at`,
    'archived_at_present',
    'extra',
    'version',
    `to_char(created_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS created_at`,
    `to_char(updated_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS updated_at`,
  ].join(', '),
);

function requireHex(value: string, label: string): string {
  if (!OBJECT_ID_HEX.test(value)) {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  return value.toLowerCase();
}

function asIsoDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid Date: ${String(value)}`);
  }
  return parsed.toISOString();
}

function decodeOfferId(raw: Record<string, unknown>): {
  present: boolean;
  value: unknown;
} {
  if (!raw.offer_id_present) return { present: false, value: undefined };
  if (raw.offer_id_kind === 'null') return { present: true, value: null };
  if (raw.offer_id !== null && raw.offer_id !== undefined) {
    return { present: true, value: raw.offer_id };
  }
  if (raw.offer_id_raw !== null && raw.offer_id_raw !== undefined) {
    return { present: true, value: raw.offer_id_raw };
  }
  return { present: true, value: null };
}

function decodeCouponRow(raw: Record<string, unknown>): StoredCouponRow {
  const row: Record<string, unknown> = { _id: raw.id };
  const offerId = decodeOfferId(raw);
  if (offerId.present) {
    row.offer_id = offerId.value;
  }
  for (const [key, kind] of Object.entries(COUPON_FIELD_SPECS)) {
    const val = raw[key];
    if (val === null || val === undefined) continue;
    row[key] =
      kind === 'int' || kind === 'decimal'
        ? typeof val === 'number'
          ? val
          : Number(val)
        : val;
  }
  if (raw.archived_at !== null && raw.archived_at !== undefined) {
    row.archived_at = new Date(String(raw.archived_at));
  } else if (raw.archived_at_present) {
    row.archived_at = null;
  }
  if (
    raw.extra !== null &&
    typeof raw.extra === 'object' &&
    !Array.isArray(raw.extra)
  ) {
    Object.assign(row, raw.extra as Record<string, unknown>);
  }
  if (raw.created_at !== null && raw.created_at !== undefined) {
    row.createdAt = new Date(String(raw.created_at));
  }
  if (raw.updated_at !== null && raw.updated_at !== undefined) {
    row.updatedAt = new Date(String(raw.updated_at));
  }
  if (raw.version !== null && raw.version !== undefined) {
    row.__v = Number(raw.version);
  }
  return row as StoredCouponRow;
}

function couponFieldParam(kind: CouponColKind, value: unknown): PgSqlFragment {
  if (kind === 'bool') return pgSql`${Boolean(value)}`;
  if (kind === 'int') return pgSql`${Math.trunc(Number(value))}::integer`;
  if (kind === 'decimal') return pgSql`${String(value)}::numeric`;
  if (kind === 'date') return pgSql`${asIsoDate(value)}::timestamptz`;
  return pgSql`${String(value)}`;
}

function resolveOfferIdLookup(input: unknown): string[] {
  if (input instanceof Types.ObjectId) return [input.toHexString()];
  if (typeof input === 'string') {
    return [requireHex(input, 'offerId')];
  }
  if (Array.isArray(input)) {
    return input.flatMap((entry) => resolveOfferIdLookup(entry));
  }
  if (
    input !== null &&
    typeof input === 'object' &&
    '_id' in input &&
    (input as { _id?: unknown })._id !== undefined
  ) {
    return resolveOfferIdLookup((input as { _id: unknown })._id);
  }
  throw new Error(`Invalid offerId: ${String(input)}`);
}

/**
 * `OfferCouponWritePort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `coupons` (`0028_coupons.sql` + `0056`) and `offers` (`0033`).
 */
@Injectable()
export class PostgresOfferCouponWriteAdapter extends OfferCouponWritePort {
  private readonly poolDb: PgQueryExecutor;
  private readonly couponsTable: PgRawSql;
  private readonly offersTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.poolDb = toPgExecutor(connection);
    this.couponsTable = pgTable('coupons', schema);
    this.offersTable = pgTable('offers', schema);
  }

  async findCouponInRun(
    couponId: string,
    tx: TransactionToken,
  ): Promise<StoredCouponRow | null> {
    const id = requireHex(couponId, 'couponId');
    const row = await postgresExecutorOf(tx).queryOne<Record<string, unknown>>(
      pgSql`SELECT ${COUPON_SELECT_COLUMNS}
            FROM ${this.couponsTable}
            WHERE id = ${id}
            LIMIT 1`,
    );
    return row ? decodeCouponRow(row) : null;
  }

  async findOfferCountries(
    offerId: unknown,
    tx?: TransactionToken,
  ): Promise<OfferCountriesRow | null> {
    if (offerId === null || offerId === undefined) return null;
    const ids = resolveOfferIdLookup(offerId);
    if (ids.length === 0) return null;
    const db = tx ? postgresExecutorOf(tx) : this.poolDb;
    const row = await db.queryOne<{
      id: string;
      countries_iso: readonly string[] | null;
      countries: string | null;
    }>(pgSql`
      SELECT id, countries_iso, countries
      FROM ${this.offersTable}
      WHERE id = ANY(${ids}::text[])
      LIMIT 1
    `);
    if (!row) return null;
    return {
      _id: row.id,
      ...(row.countries_iso !== null
        ? { countries_iso: row.countries_iso }
        : {}),
      ...(row.countries !== null ? { countries: row.countries } : {}),
    };
  }

  async updateCoupon(
    couponId: string,
    fields: CouponWriteFields,
    tx: TransactionToken,
  ): Promise<StoredCouponRow | null> {
    const id = requireHex(couponId, 'couponId');
    const offerHex = requireHex(fields.offer_id, 'offer_id');
    const nowIso = new Date().toISOString();

    const sets: PgSqlFragment[] = [
      pgSql`offer_id = ${offerHex}`,
      pgSql`offer_id_present = true`,
      pgSql`offer_id_kind = 'objectid'`,
      pgSql`offer_id_raw = NULL`,
      pgSql`updated_at = ${nowIso}::timestamptz`,
    ];
    const extraUpdates: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(fields)) {
      if (key === 'offer_id' || key === '_id' || value === undefined) continue;
      if (key === 'archived_at') {
        if (value === null) {
          sets.push(
            pgSql`archived_at = NULL`,
            pgSql`archived_at_present = true`,
          );
        } else {
          sets.push(
            pgSql`archived_at = ${asIsoDate(value)}::timestamptz`,
            pgSql`archived_at_present = true`,
          );
        }
        continue;
      }
      const kind = COUPON_FIELD_SPECS[key];
      if (!kind) {
        extraUpdates[key] = value;
        continue;
      }
      const col = pgRaw(key);
      if (value === null) {
        sets.push(pgSql`${col} = NULL`);
      } else {
        sets.push(pgSql`${col} = ${couponFieldParam(kind, value)}`);
      }
    }

    if (Object.keys(extraUpdates).length > 0) {
      sets.push(
        pgSql`extra = COALESCE(extra, '{}'::jsonb) || ${JSON.stringify(extraUpdates)}::jsonb`,
      );
    }

    const row = await postgresExecutorOf(tx).queryOne<Record<string, unknown>>(
      pgSql`UPDATE ${this.couponsTable}
            SET ${pgJoin(sets, ', ')}
            WHERE id = ${id}
            RETURNING ${COUPON_SELECT_COLUMNS}`,
    );
    return row ? decodeCouponRow(row) : null;
  }

  async createCoupon(
    fields: CouponWriteFields,
    tx: TransactionToken,
  ): Promise<StoredCouponRow> {
    const id = new Types.ObjectId().toHexString();
    const offerHex = requireHex(fields.offer_id, 'offer_id');
    const nowIso = new Date().toISOString();

    const cols: PgSqlFragment[] = [
      pgSql`${pgRaw('id')}`,
      pgSql`${pgRaw('offer_id')}`,
      pgSql`${pgRaw('offer_id_present')}`,
      pgSql`${pgRaw('offer_id_kind')}`,
      pgSql`${pgRaw('quantity_used')}`,
      pgSql`${pgRaw('version')}`,
      pgSql`${pgRaw('created_at')}`,
      pgSql`${pgRaw('updated_at')}`,
    ];
    const vals: PgSqlFragment[] = [
      pgSql`${id}`,
      pgSql`${offerHex}`,
      pgSql`true`,
      pgSql`'objectid'`,
      pgSql`${fields.quantity_used !== undefined && fields.quantity_used !== null ? Math.trunc(Number(fields.quantity_used)) : 0}::integer`,
      pgSql`0`,
      pgSql`${nowIso}::timestamptz`,
      pgSql`${nowIso}::timestamptz`,
    ];

    const extraFields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) {
      if (
        key === 'offer_id' ||
        key === '_id' ||
        key === 'quantity_used' ||
        value === undefined
      ) {
        continue;
      }
      if (key === 'archived_at') {
        cols.push(
          pgSql`${pgRaw('archived_at')}`,
          pgSql`${pgRaw('archived_at_present')}`,
        );
        if (value === null) {
          vals.push(pgSql`NULL`, pgSql`true`);
        } else {
          vals.push(pgSql`${asIsoDate(value)}::timestamptz`, pgSql`true`);
        }
        continue;
      }
      const kind = COUPON_FIELD_SPECS[key];
      if (!kind) {
        extraFields[key] = value;
        continue;
      }
      if (value === null) continue;
      cols.push(pgSql`${pgRaw(key)}`);
      vals.push(couponFieldParam(kind, value));
    }

    if (Object.keys(extraFields).length > 0) {
      cols.push(pgSql`${pgRaw('extra')}`);
      vals.push(pgSql`${JSON.stringify(extraFields)}::jsonb`);
    }

    const row = await postgresExecutorOf(tx).queryOne<Record<string, unknown>>(
      pgSql`INSERT INTO ${this.couponsTable} (${pgJoin(cols, ', ')})
            VALUES (${pgJoin(vals, ', ')})
            RETURNING ${COUPON_SELECT_COLUMNS}`,
    );
    if (!row) {
      throw new Error('Coupon insert did not return a row.');
    }
    return decodeCouponRow(row);
  }

  async archiveIfLive(
    couponId: string,
    fields: CouponArchiveFields,
    tx: TransactionToken,
  ): Promise<boolean> {
    const id = requireHex(couponId, 'couponId');
    const nowIso = new Date().toISOString();
    const sets: PgSqlFragment[] = [pgSql`updated_at = ${nowIso}::timestamptz`];

    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      if (key === 'archived_at') {
        if (value === null) {
          sets.push(
            pgSql`archived_at = NULL`,
            pgSql`archived_at_present = true`,
          );
        } else {
          sets.push(
            pgSql`archived_at = ${asIsoDate(value)}::timestamptz`,
            pgSql`archived_at_present = true`,
          );
        }
        continue;
      }
      const kind = COUPON_FIELD_SPECS[key];
      if (!kind) continue;
      const col = pgRaw(key);
      if (value === null) sets.push(pgSql`${col} = NULL`);
      else sets.push(pgSql`${col} = ${couponFieldParam(kind, value)}`);
    }

    const updated = await postgresExecutorOf(tx).execute(
      pgSql`UPDATE ${this.couponsTable}
            SET ${pgJoin(sets, ', ')}
            WHERE id = ${id}
              AND archived_at IS NULL
              AND archived_at_present IS FALSE`,
    );
    return updated === 1;
  }

  async couponExists(couponId: string, tx: TransactionToken): Promise<boolean> {
    const id = requireHex(couponId, 'couponId');
    const row = await postgresExecutorOf(tx).queryOne<{ hit: number }>(
      pgSql`SELECT 1 AS hit
            FROM ${this.couponsTable}
            WHERE id = ${id}
            LIMIT 1`,
    );
    return row !== null;
  }

  async findCouponOfferId(couponId: string): Promise<CouponOfferIdRow | null> {
    const id = requireHex(couponId, 'couponId');
    const row = await this.poolDb.queryOne<{
      id: string;
      offer_id: string | null;
      offer_id_present: boolean;
      offer_id_kind: string | null;
      offer_id_raw: unknown;
    }>(pgSql`
      SELECT id, offer_id, offer_id_present, offer_id_kind, offer_id_raw
      FROM ${this.couponsTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    if (!row) return null;
    const offerId = decodeOfferId(row);
    return {
      _id: row.id,
      ...(offerId.present ? { offer_id: offerId.value } : {}),
    };
  }
}
