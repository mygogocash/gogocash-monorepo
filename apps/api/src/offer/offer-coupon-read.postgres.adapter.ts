import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';

import type { AdminCountrySet } from 'src/admin/scope/admin-geo-scope';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import {
  BROWSE_COUPON_OFFER_FIELDS,
  OfferCouponReadPort,
  PUBLIC_COUPON_READ_FIELDS,
  SHOP_COUPON_OFFER_FIELDS,
  type CouponListOffer,
  type CouponListQuery,
  type CouponPage,
  type CouponRow,
  type CouponWithOfferRow,
  type PublicCouponOffer,
  type PublicCouponRow,
} from './offer-coupon-read.port';

const HEX_OBJECT_ID = /^[0-9a-f]{24}$/i;

const UTC_CREATED_AT_SQL = pgRaw(
  `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc`,
);
const UTC_UPDATED_AT_SQL = pgRaw(
  `to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc`,
);
const UTC_ARCHIVED_AT_SQL = pgRaw(
  `to_char(archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS archived_at_utc`,
);

type CouponSqlRow = {
  id: string;
  name: string | null;
  description: string | null;
  code: string | null;
  code_enabled: boolean | null;
  offer_id: string | null;
  offer_id_present: boolean;
  offer_id_kind?: string | null;
  start_date: string | null;
  end_date: string | null;
  start_time: string | null;
  end_time: string | null;
  eligibility: string | null;
  min_spend: string | null;
  min_spend_currency: string | null;
  max_cap: string | null;
  max_cap_enabled: boolean | null;
  max_cap_currency: string | null;
  discount: string | null;
  discount_type: string | null;
  discount_currency: string | null;
  quantity: string | null;
  unlimited_amount_enabled: boolean | null;
  one_time_use_enabled: boolean | null;
  usage_per_user: string | null;
  quantity_used: number | null;
  disabled: boolean | null;
  archived_at_utc: string | null;
  archived_at_present: boolean;
  archived_by_admin_id: string | null;
  archived_by_admin_email: string | null;
  link: string | null;
  terms_and_conditions: string | null;
  created_at_utc: string | null;
  updated_at_utc: string | null;
  extra?: Record<string, unknown> | null;
};

type OfferSqlRow = {
  id: string;
  offer_name: string | null;
  offer_name_display: string | null;
  tracking_link: string | null;
  logo_circle: string | null;
  brand_id: string | null;
};

function assertObjectIdHex(id: string): string {
  if (!HEX_OBJECT_ID.test(id)) {
    throw new Error(`Invalid 24-hex ObjectId: ${id}`);
  }
  return id.toLowerCase();
}

function parseExactNumber(value: string | null): number | undefined {
  if (value === null) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseUtcDate(value: string | null): Date | undefined {
  return value === null ? undefined : new Date(value);
}

function setIfNonNull(
  out: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (value !== null && value !== undefined) {
    out[key] = value;
  }
}

function mapFullCouponRow(
  row: CouponSqlRow,
  applySchemaDefaults: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> =
    row.extra && typeof row.extra === 'object' ? { ...row.extra } : {};
  out._id = row.id;
  setIfNonNull(out, 'name', row.name);
  setIfNonNull(out, 'description', row.description);
  setIfNonNull(out, 'code', row.code);
  setIfNonNull(out, 'code_enabled', row.code_enabled);
  if (
    row.offer_id_present &&
    (row.offer_id !== null ||
      row.offer_id_kind === 'null' ||
      row.offer_id_kind === null ||
      row.offer_id_kind === undefined)
  ) {
    out.offer_id = row.offer_id;
  }
  setIfNonNull(out, 'start_date', row.start_date);
  setIfNonNull(out, 'end_date', row.end_date);
  setIfNonNull(out, 'start_time', row.start_time);
  setIfNonNull(out, 'end_time', row.end_time);
  setIfNonNull(out, 'eligibility', row.eligibility);
  setIfNonNull(out, 'min_spend', row.min_spend);
  setIfNonNull(out, 'min_spend_currency', row.min_spend_currency);
  setIfNonNull(out, 'max_cap', parseExactNumber(row.max_cap));
  setIfNonNull(out, 'max_cap_enabled', row.max_cap_enabled);
  setIfNonNull(out, 'max_cap_currency', row.max_cap_currency);
  setIfNonNull(out, 'discount', parseExactNumber(row.discount));
  setIfNonNull(out, 'discount_type', row.discount_type);
  setIfNonNull(out, 'discount_currency', row.discount_currency);
  setIfNonNull(out, 'quantity', parseExactNumber(row.quantity));
  setIfNonNull(out, 'unlimited_amount_enabled', row.unlimited_amount_enabled);
  setIfNonNull(out, 'one_time_use_enabled', row.one_time_use_enabled);
  setIfNonNull(out, 'usage_per_user', parseExactNumber(row.usage_per_user));
  if (applySchemaDefaults) {
    out.quantity_used = row.quantity_used ?? 0;
    out.disabled = row.disabled ?? false;
  } else {
    setIfNonNull(out, 'quantity_used', row.quantity_used);
    setIfNonNull(out, 'disabled', row.disabled);
  }
  if (row.archived_at_present) {
    out.archived_at = parseUtcDate(row.archived_at_utc) ?? null;
  }
  setIfNonNull(out, 'archived_by_admin_id', row.archived_by_admin_id);
  setIfNonNull(out, 'archived_by_admin_email', row.archived_by_admin_email);
  setIfNonNull(out, 'link', row.link);
  setIfNonNull(out, 'terms_and_conditions', row.terms_and_conditions);
  setIfNonNull(out, 'createdAt', parseUtcDate(row.created_at_utc));
  setIfNonNull(out, 'updatedAt', parseUtcDate(row.updated_at_utc));
  return out;
}

function mapPublicCouponFields(row: CouponSqlRow): Record<string, unknown> {
  const full = mapFullCouponRow(row, false);
  const out: Record<string, unknown> = { _id: row.id };
  for (const field of PUBLIC_COUPON_READ_FIELDS) {
    if (field === '_id') continue;
    if (Object.prototype.hasOwnProperty.call(full, field)) {
      out[field] = full[field];
    }
  }
  return out;
}

function pickOfferFields(
  offer: OfferSqlRow,
  fields: readonly string[],
): PublicCouponOffer {
  const out: PublicCouponOffer = { _id: offer.id };
  for (const field of fields) {
    const val = (offer as Record<string, unknown>)[field];
    if (val !== null && val !== undefined) {
      out[field] = val;
    }
  }
  return out;
}

function couponWhereClause(query: CouponListQuery): PgSqlFragment {
  const parts: PgSqlFragment[] = [pgSql`archived_at_present = false`];
  if (query.offerIds !== undefined) {
    const ids = query.offerIds.map(assertObjectIdHex);
    parts.push(
      pgSql`offer_id_present = true AND COALESCE(offer_id_kind, 'objectid') = 'objectid' AND offer_id = ANY(${ids})`,
    );
  }
  if (query.search !== undefined) {
    const searchLower = query.search.toLowerCase();
    parts.push(
      pgSql`(
        (name IS NOT NULL AND POSITION(${searchLower} IN LOWER(name)) > 0)
        OR (code IS NOT NULL AND POSITION(${searchLower} IN LOWER(code)) > 0)
      )`,
    );
  }
  return pgJoin(parts, ' AND ');
}

const FULL_COUPON_COLUMNS_SQL = pgSql`
  id, name, description, code, code_enabled, offer_id, offer_id_present,
  offer_id_kind,
  start_date, end_date, start_time, end_time, eligibility,
  min_spend, min_spend_currency, max_cap::text AS max_cap,
  max_cap_enabled, max_cap_currency, discount::text AS discount,
  discount_type, discount_currency, quantity::text AS quantity,
  unlimited_amount_enabled, one_time_use_enabled,
  usage_per_user::text AS usage_per_user, quantity_used, disabled,
  ${UTC_ARCHIVED_AT_SQL}, archived_at_present,
  archived_by_admin_id, archived_by_admin_email,
  link, terms_and_conditions, extra,
  ${UTC_CREATED_AT_SQL}, ${UTC_UPDATED_AT_SQL}
`;

const PUBLIC_COUPON_COLUMNS_SQL = pgSql`
  id, name, description, code, code_enabled, offer_id, offer_id_present,
  offer_id_kind,
  start_date, end_date, start_time, end_time, eligibility,
  min_spend, min_spend_currency, max_cap::text AS max_cap,
  max_cap_enabled, max_cap_currency, discount::text AS discount,
  discount_type, discount_currency, quantity::text AS quantity,
  unlimited_amount_enabled, one_time_use_enabled,
  usage_per_user::text AS usage_per_user, quantity_used, disabled,
  terms_and_conditions
`;

/** Direct-`pg` implementation of {@link OfferCouponReadPort}. */
@Injectable()
export class PostgresOfferCouponReadAdapter extends OfferCouponReadPort {
  private readonly executor: PgQueryExecutor;
  private readonly couponsTable: ReturnType<typeof pgTable>;
  private readonly offersTable: ReturnType<typeof pgTable>;

  constructor(pool: Pool, schema?: string) {
    super();
    this.executor = toPgPoolExecutor(pool);
    this.couponsTable = pgTable('coupons', schema);
    this.offersTable = pgTable('offers', schema);
  }

  async findOfferIdsInCountrySet(
    countrySet: AdminCountrySet,
  ): Promise<string[]> {
    if (countrySet === 'all') {
      const rows = await this.executor.query<{ id: string }>(
        pgSql`SELECT id FROM ${this.offersTable}`,
      );
      return rows.map((row) => row.id);
    }
    if (countrySet.length === 0) {
      return [];
    }
    const tokens = [...new Set([...countrySet, 'INTERNATIONAL', 'GLOBAL'])];
    const rows = await this.executor.query<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.offersTable}
      WHERE is_global IS TRUE
         OR (jsonb_typeof(countries_iso) = 'array' AND countries_iso ?| ${tokens})
    `);
    return rows.map((row) => row.id);
  }

  async listCoupons(
    query: CouponListQuery,
    page: CouponPage,
  ): Promise<CouponWithOfferRow[]> {
    if (query.offerIds !== undefined) {
      query.offerIds.forEach(assertObjectIdHex);
      if (query.offerIds.length === 0) return [];
    }

    const where = couponWhereClause(query);
    const offset = Number.isFinite(page.skip)
      ? Math.max(0, Math.trunc(page.skip))
      : 0;
    const limit = Number.isFinite(page.limit)
      ? Math.max(0, Math.trunc(page.limit))
      : 0;
    const limitSql =
      limit > 0
        ? pgSql`OFFSET ${offset} LIMIT ${limit}`
        : pgSql`OFFSET ${offset}`;

    const rows = await this.executor.query<CouponSqlRow>(pgSql`
      SELECT ${FULL_COUPON_COLUMNS_SQL}
      FROM ${this.couponsTable}
      WHERE ${where}
      ${limitSql}
    `);

    const offerIds = [
      ...new Set(
        rows
          .filter((row) => row.offer_id_present && row.offer_id !== null)
          .map((row) => row.offer_id as string),
      ),
    ];

    const offerById = await this.loadOffersMap(offerIds, ['offer_name']);

    return rows.map((row) => {
      const mapped = mapFullCouponRow(row, true);
      if (row.offer_id_present) {
        if (row.offer_id === null) {
          if (
            row.offer_id_kind === 'null' ||
            row.offer_id_kind === null ||
            row.offer_id_kind === undefined
          ) {
            mapped.offer_id = null;
          }
        } else {
          const offer = offerById.get(row.offer_id);
          mapped.offer_id = offer
            ? (pickOfferFields(offer, ['offer_name']) as CouponListOffer)
            : null;
        }
      }
      return mapped as CouponWithOfferRow;
    });
  }

  async countCoupons(query: CouponListQuery): Promise<number> {
    if (query.offerIds !== undefined) {
      query.offerIds.forEach(assertObjectIdHex);
      if (query.offerIds.length === 0) return 0;
    }

    const where = couponWhereClause(query);
    const row = await this.executor.queryOne<{ total: string }>(pgSql`
      SELECT COUNT(*)::text AS total
      FROM ${this.couponsTable}
      WHERE ${where}
    `);
    return row ? Number(row.total) : 0;
  }

  async findPublicCouponsOfOffer(offerId: string): Promise<PublicCouponRow[]> {
    const normalizedId = assertObjectIdHex(offerId);
    const rows = await this.executor.query<CouponSqlRow>(pgSql`
      SELECT ${PUBLIC_COUPON_COLUMNS_SQL}
      FROM ${this.couponsTable}
      WHERE archived_at_present = false
        AND offer_id_present = true
        AND COALESCE(offer_id_kind, 'objectid') = 'objectid'
        AND offer_id = ${normalizedId}
      ORDER BY end_date ASC NULLS FIRST, created_at DESC NULLS LAST
    `);

    return this.attachPublicOffers(rows, SHOP_COUPON_OFFER_FIELDS);
  }

  async findPublicCoupons(limit: number): Promise<PublicCouponRow[]> {
    const safeLimit = Math.max(0, Math.trunc(limit));
    const limitSql = safeLimit > 0 ? pgSql`LIMIT ${safeLimit}` : pgSql``;
    const rows = await this.executor.query<CouponSqlRow>(pgSql`
      SELECT ${PUBLIC_COUPON_COLUMNS_SQL}
      FROM ${this.couponsTable}
      WHERE archived_at_present = false
      ORDER BY end_date ASC NULLS FIRST, created_at DESC NULLS LAST
      ${limitSql}
    `);

    return this.attachPublicOffers(rows, BROWSE_COUPON_OFFER_FIELDS);
  }

  async findLiveCouponsOfOffers(
    offerIds: readonly string[],
  ): Promise<CouponRow[]> {
    const normalized = offerIds.map(assertObjectIdHex);
    if (normalized.length === 0) return [];

    const rows = await this.executor.query<CouponSqlRow>(pgSql`
      SELECT ${FULL_COUPON_COLUMNS_SQL}
      FROM ${this.couponsTable}
      WHERE archived_at_present = false
        AND offer_id_present = true
        AND COALESCE(offer_id_kind, 'objectid') = 'objectid'
        AND offer_id = ANY(${normalized})
    `);

    return rows.map((row) => mapFullCouponRow(row, false) as CouponRow);
  }

  private async attachPublicOffers(
    rows: readonly CouponSqlRow[],
    offerFields: readonly string[],
  ): Promise<PublicCouponRow[]> {
    const offerIds = [
      ...new Set(
        rows
          .filter((row) => row.offer_id_present && row.offer_id !== null)
          .map((row) => row.offer_id as string),
      ),
    ];

    const offerById = await this.loadOffersMap(offerIds, offerFields);

    return rows.map((row) => {
      const mapped = mapPublicCouponFields(row);
      if (row.offer_id_present) {
        if (row.offer_id === null) {
          mapped.offer_id = null;
        } else {
          const offer = offerById.get(row.offer_id);
          mapped.offer_id = offer ? pickOfferFields(offer, offerFields) : null;
        }
      }
      return mapped as PublicCouponRow;
    });
  }

  private async loadOffersMap(
    offerIds: readonly string[],
    fields: readonly string[],
  ): Promise<Map<string, OfferSqlRow>> {
    if (offerIds.length === 0) return new Map();

    const includeOfferName = fields.includes('offer_name');
    const includeDisplay = fields.includes('offer_name_display');
    const includeTrackingLink = fields.includes('tracking_link');
    const includeLogoCircle = fields.includes('logo_circle');
    const includeBrandId = fields.includes('brand_id');

    const rows = await this.executor.query<OfferSqlRow>(pgSql`
      SELECT
        id,
        ${includeOfferName ? pgRaw('offer_name') : pgRaw('NULL::text AS offer_name')},
        ${includeDisplay ? pgRaw('offer_name_display') : pgRaw('NULL::text AS offer_name_display')},
        ${includeTrackingLink ? pgRaw('tracking_link') : pgRaw('NULL::text AS tracking_link')},
        ${includeLogoCircle ? pgRaw('logo_circle') : pgRaw('NULL::text AS logo_circle')},
        ${includeBrandId ? pgRaw('brand_id') : pgRaw('NULL::text AS brand_id')}
      FROM ${this.offersTable}
      WHERE id = ANY(${[...offerIds]})
    `);

    return new Map(rows.map((offer) => [offer.id, offer] as const));
  }
}
