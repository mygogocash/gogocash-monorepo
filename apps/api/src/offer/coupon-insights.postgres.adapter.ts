import { randomBytes } from 'node:crypto';

import { utcColSql } from 'src/common/pg-row-decoders';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  CouponInsightsPort,
  type CouponActivityKind,
  type CouponInsightsRow,
  type CouponOfferScopeRow,
  type EngagementFact,
  type InsightsOffer,
  type OfferCountries,
  type RecordedAnswer,
  type RedemptionFact,
  type RedemptionPage,
  type RedemptionRow,
} from './coupon-insights.port';

const HEX_OBJECT_ID = /^[0-9a-f]{24}$/i;

const REDEMPTION_COLUMNS = pgRaw(
  `id,
   coupon_id,
   event_type,
   dedupe_key,
   reference_id,
   user_id,
   user_email,
   recorded_by_admin_id,
   recorded_by_admin_email,
   ${utcColSql('occurred_at', 'occurred_at_utc')},
   ${utcColSql('created_at', 'created_at_utc')},
   ${utcColSql('updated_at', 'updated_at_utc')}`,
);

type ExistsRow = { found: number };
type CountRow = { total: number };
type IdRow = { id: string };

type CouponScopeJoinSqlRow = {
  id: string;
  offer_id: string | null;
  offer_id_present: boolean;
  matched_offer_id: string | null;
  offer_countries_iso: unknown;
  offer_countries: string | null;
};

type OfferScopeSqlRow = {
  id: string;
  countries_iso: unknown;
  countries: string | null;
};

type CouponInsightsJoinSqlRow = CouponScopeJoinSqlRow & {
  name: string | null;
  code: string | null;
  discount: string | null;
  quantity_used: number | null;
  offer_name: string | null;
  offer_name_display: string | null;
};

type OfferInsightsSqlRow = OfferScopeSqlRow & {
  offer_name: string | null;
  offer_name_display: string | null;
};

type RedemptionSqlRow = {
  id: string;
  coupon_id: string;
  event_type: string;
  dedupe_key: string | null;
  reference_id: string | null;
  user_id: string | null;
  user_email: string | null;
  recorded_by_admin_id: string | null;
  recorded_by_admin_email: string | null;
  occurred_at_utc: string;
  created_at_utc: string | null;
  updated_at_utc: string | null;
};

function assertObjectIdHex(id: string): string {
  if (!HEX_OBJECT_ID.test(id)) {
    throw new Error(`Invalid 24-hex ObjectId: ${id}`);
  }
  return id.toLowerCase();
}

function newObjectIdHex(): string {
  return randomBytes(12).toString('hex');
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

function parseExactNumber(value: string | null): number | undefined {
  if (value === null) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function mapOfferCountries(row: OfferScopeSqlRow): OfferCountries {
  const out: OfferCountries = { _id: row.id };
  setIfNonNull(out, 'countries_iso', row.countries_iso);
  setIfNonNull(out, 'countries', row.countries);
  return out;
}

function mapInsightsOffer(row: OfferInsightsSqlRow): InsightsOffer {
  const out: InsightsOffer = mapOfferCountries(row);
  setIfNonNull(out, 'offer_name', row.offer_name);
  setIfNonNull(out, 'offer_name_display', row.offer_name_display);
  return out;
}

function mapRedemptionRow(row: RedemptionSqlRow): RedemptionRow {
  const out: RedemptionRow = {
    _id: row.id,
    coupon_id: row.coupon_id,
    event_type: row.event_type,
    occurred_at: new Date(row.occurred_at_utc),
  };
  setIfNonNull(out, 'dedupe_key', row.dedupe_key);
  setIfNonNull(out, 'reference_id', row.reference_id);
  setIfNonNull(out, 'user_id', row.user_id);
  setIfNonNull(out, 'user_email', row.user_email);
  setIfNonNull(out, 'recorded_by_admin_id', row.recorded_by_admin_id);
  setIfNonNull(out, 'recorded_by_admin_email', row.recorded_by_admin_email);
  if (row.created_at_utc !== null) {
    out.createdAt = new Date(row.created_at_utc);
  }
  if (row.updated_at_utc !== null) {
    out.updatedAt = new Date(row.updated_at_utc);
  }
  return out;
}

/**
 * Direct-`pg` PostgreSQL adapter for `CouponInsightsPort`
 * (`0028_coupons.sql`, `0033_offers.sql`, `0050_involve_offer_support_and_billing_gaps.sql`).
 */
export class PostgresCouponInsightsAdapter extends CouponInsightsPort {
  private readonly db: PgQueryExecutor;
  private readonly couponsTable: PgRawSql;
  private readonly activitiesTable: PgRawSql;
  private readonly offersTable: PgRawSql;

  constructor(pool: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(pool);
    this.couponsTable = pgTable('coupons', schema);
    this.activitiesTable = pgTable('coupon_activities', schema);
    this.offersTable = pgTable('offers', schema);
  }

  async couponExists(couponId: string): Promise<boolean> {
    const id = assertObjectIdHex(couponId);
    const rows = await this.db.query<ExistsRow>(pgSql`
      SELECT 1 AS found
      FROM ${this.couponsTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    return rows.length > 0;
  }

  async findCouponOfferScope(
    couponId: string,
  ): Promise<CouponOfferScopeRow | null> {
    const id = assertObjectIdHex(couponId);
    const coupon = await this.db.queryOne<CouponScopeJoinSqlRow>(pgSql`
      SELECT
        c.id,
        c.offer_id,
        c.offer_id_present,
        o.id AS matched_offer_id,
        o.countries_iso AS offer_countries_iso,
        o.countries AS offer_countries
      FROM ${this.couponsTable} c
      LEFT JOIN ${this.offersTable} o
        ON c.offer_id_present IS TRUE
       AND o.id = c.offer_id
      WHERE c.id = ${id}
      LIMIT 1
    `);
    if (!coupon) return null;

    const out: CouponOfferScopeRow = { _id: coupon.id };
    if (!coupon.offer_id_present) {
      return out;
    }
    if (coupon.offer_id === null || coupon.matched_offer_id === null) {
      out.offer_id = null;
      return out;
    }

    out.offer_id = mapOfferCountries({
      id: coupon.matched_offer_id,
      countries_iso: coupon.offer_countries_iso,
      countries: coupon.offer_countries,
    });
    return out;
  }

  async findCouponForInsights(
    couponId: string,
  ): Promise<CouponInsightsRow | null> {
    const id = assertObjectIdHex(couponId);
    const coupon = await this.db.queryOne<CouponInsightsJoinSqlRow>(pgSql`
      SELECT
        c.id,
        c.name,
        c.code,
        c.discount,
        c.quantity_used,
        c.offer_id,
        c.offer_id_present,
        o.id AS matched_offer_id,
        o.offer_name AS offer_name,
        o.offer_name_display AS offer_name_display,
        o.countries_iso AS offer_countries_iso,
        o.countries AS offer_countries
      FROM ${this.couponsTable} c
      LEFT JOIN ${this.offersTable} o
        ON c.offer_id_present IS TRUE
       AND o.id = c.offer_id
      WHERE c.id = ${id}
      LIMIT 1
    `);
    if (!coupon) return null;

    const out: Record<string, unknown> = { _id: coupon.id };
    setIfNonNull(out, 'name', coupon.name);
    setIfNonNull(out, 'code', coupon.code);
    setIfNonNull(out, 'discount', parseExactNumber(coupon.discount));
    setIfNonNull(out, 'quantity_used', coupon.quantity_used);

    if (coupon.offer_id_present) {
      out.offer_id =
        coupon.offer_id !== null && coupon.matched_offer_id !== null
          ? mapInsightsOffer({
              id: coupon.matched_offer_id,
              offer_name: coupon.offer_name,
              offer_name_display: coupon.offer_name_display,
              countries_iso: coupon.offer_countries_iso,
              countries: coupon.offer_countries,
            })
          : null;
    }

    return out as CouponInsightsRow;
  }

  async recordEngagementOnce(fact: EngagementFact): Promise<RecordedAnswer> {
    const couponId = assertObjectIdHex(fact.couponId);
    const id = newObjectIdHex();
    const occurredAt = fact.occurredAt.toISOString();
    const rows = await this.db.query<IdRow>(pgSql`
      INSERT INTO ${this.activitiesTable} (
        id,
        coupon_id,
        event_type,
        dedupe_key,
        occurred_at
      ) VALUES (
        ${id},
        ${couponId},
        ${fact.eventType},
        ${fact.dedupeKey},
        ${occurredAt}::timestamptz
      )
      ON CONFLICT (dedupe_key) DO NOTHING
      RETURNING id
    `);
    return { recorded: rows.length === 1 };
  }

  async recordRedemptionOnce(fact: RedemptionFact): Promise<RecordedAnswer> {
    const couponId = assertObjectIdHex(fact.couponId);
    const id = newObjectIdHex();
    const occurredAt = fact.occurredAt.toISOString();
    const rows = await this.db.query<IdRow>(pgSql`
      INSERT INTO ${this.activitiesTable} (
        id,
        coupon_id,
        event_type,
        dedupe_key,
        occurred_at,
        reference_id,
        recorded_by_admin_email,
        recorded_by_admin_id,
        user_email,
        user_id
      ) VALUES (
        ${id},
        ${couponId},
        'redemption',
        ${fact.dedupeKey},
        ${occurredAt}::timestamptz,
        ${fact.referenceId},
        ${fact.recordedByAdminEmail ?? null},
        ${fact.recordedByAdminId},
        ${fact.userEmail ?? null},
        ${fact.userId ?? null}
      )
      ON CONFLICT (dedupe_key) DO NOTHING
      RETURNING id
    `);
    return { recorded: rows.length === 1 };
  }

  async countActivities(
    couponId: string,
    kind: CouponActivityKind,
  ): Promise<number> {
    const id = assertObjectIdHex(couponId);
    const rows = await this.db.query<CountRow>(pgSql`
      SELECT COUNT(*)::int AS total
      FROM ${this.activitiesTable}
      WHERE coupon_id = ${id}
        AND event_type = ${kind}
    `);
    return rows[0]?.total ?? 0;
  }

  async listRedemptions(
    couponId: string,
    page: RedemptionPage,
  ): Promise<RedemptionRow[]> {
    const id = assertObjectIdHex(couponId);
    const rows = await this.db.query<RedemptionSqlRow>(pgSql`
      SELECT ${REDEMPTION_COLUMNS}
      FROM ${this.activitiesTable}
      WHERE coupon_id = ${id}
        AND event_type = 'redemption'
      ORDER BY occurred_at DESC, id DESC
      LIMIT ${page.limit}
      OFFSET ${page.skip}
    `);
    return rows.map(mapRedemptionRow);
  }

  async raiseQuantityUsed(couponId: string, atLeast: number): Promise<void> {
    const id = assertObjectIdHex(couponId);
    if (!Number.isFinite(atLeast)) {
      throw new Error(`Invalid quantity_used floor: ${String(atLeast)}`);
    }
    const floor = Math.max(0, Math.floor(atLeast));
    const nowIso = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.couponsTable}
      SET quantity_used = GREATEST(COALESCE(quantity_used, 0), ${floor}::int),
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${id}
    `);
  }
}
