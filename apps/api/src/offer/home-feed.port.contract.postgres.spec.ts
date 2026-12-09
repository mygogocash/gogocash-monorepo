import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeHomeFeedPortContract } from './home-feed.port.contract';
import { PostgresHomeFeedAdapter } from './home-feed.postgres.adapter';

/**
 * The home-feed port on PostgreSQL 19, running the shared contract across
 * `offers`, `brands`, `coupons`, and `involve_campaigns`, plus TimeZone pins.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[home-feed postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function oidHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  return new Types.ObjectId().toHexString();
}

function numStr(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return String(value);
}

async function seedOffers(
  pool: Pool,
  schema: string,
  docs: Record<string, unknown>[],
): Promise<void> {
  for (const doc of docs) {
    await pool.query(
      `INSERT INTO "${schema}".offers (
         id, brand_id, offer_id, merchant_id, offer_name, offer_name_display,
         source, status, disabled, partner_availability, cashback_allowed,
         is_global, countries_iso, commission_store, product_type,
         logo, logo_desktop, logo_mobile, logo_circle, logo_asset,
         banner, banner_mobile, banner_asset,
         tracking_link, commissions, competitor_rates
       ) VALUES (
         $1, $2, $3::bigint, $4::bigint, $5, $6,
         $7, $8, $9, $10, $11,
         $12, $13::jsonb, $14::numeric, $15::jsonb,
         $16, $17, $18, $19, $20::jsonb,
         $21, $22, $23::jsonb,
         $24, $25::jsonb, $26::jsonb
       )`,
      [
        oidHex(doc._id),
        doc.brand_id ?? null,
        numStr(doc.offer_id),
        numStr(doc.merchant_id),
        doc.offer_name ?? null,
        doc.offer_name_display ?? null,
        doc.source ?? null,
        doc.status ?? null,
        doc.disabled ?? null,
        doc.partner_availability ?? null,
        doc.cashback_allowed ?? null,
        doc.is_global ?? null,
        doc.countries_iso === undefined
          ? null
          : JSON.stringify(doc.countries_iso),
        numStr(doc.commission_store),
        doc.product_type === undefined
          ? null
          : JSON.stringify(doc.product_type),
        doc.logo ?? null,
        doc.logo_desktop ?? null,
        doc.logo_mobile ?? null,
        doc.logo_circle ?? null,
        doc.logo_asset === undefined ? null : JSON.stringify(doc.logo_asset),
        doc.banner ?? null,
        doc.banner_mobile ?? null,
        doc.banner_asset === undefined
          ? null
          : JSON.stringify(doc.banner_asset),
        doc.tracking_link ?? null,
        doc.commissions === undefined ? null : JSON.stringify(doc.commissions),
        doc.competitor_rates === undefined
          ? null
          : JSON.stringify(doc.competitor_rates),
      ],
    );
  }
}

async function seedBrands(
  pool: Pool,
  schema: string,
  docs: Record<string, unknown>[],
): Promise<void> {
  for (const doc of docs) {
    await pool.query(
      `INSERT INTO "${schema}".brands (
         id, brand_name, logo, logo_asset, logo_circle, logo_circle_asset,
         banner, banner_asset, disabled
       ) VALUES (
         $1, $2, $3, $4::jsonb, $5, $6::jsonb,
         $7, $8::jsonb, $9
       )`,
      [
        oidHex(doc._id),
        doc.brand_name ?? null,
        doc.logo ?? null,
        doc.logo_asset === undefined ? null : JSON.stringify(doc.logo_asset),
        doc.logo_circle ?? null,
        doc.logo_circle_asset === undefined
          ? null
          : JSON.stringify(doc.logo_circle_asset),
        doc.banner ?? null,
        doc.banner_asset === undefined
          ? null
          : JSON.stringify(doc.banner_asset),
        doc.disabled ?? null,
      ],
    );
  }
}

async function seedCoupons(
  pool: Pool,
  schema: string,
  docs: Record<string, unknown>[],
): Promise<void> {
  for (const doc of docs) {
    const has = (k: string) => Object.prototype.hasOwnProperty.call(doc, k);
    const hasOfferId = has('offer_id') && doc.offer_id !== undefined;
    const hasArchivedAt = has('archived_at') && doc.archived_at !== undefined;
    await pool.query(
      `INSERT INTO "${schema}".coupons (
         id, name, offer_id, offer_id_present, code, code_enabled,
         start_date, end_date, start_time, end_time,
         min_spend, min_spend_currency, discount, discount_type,
         discount_currency, quantity, quantity_used,
         unlimited_amount_enabled, disabled,
         archived_at, archived_at_present, link
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10,
         $11, $12, $13::numeric, $14,
         $15, $16::numeric, $17,
         $18, $19,
         $20::timestamptz, $21, $22
       )`,
      [
        oidHex(doc._id),
        doc.name ?? null,
        hasOfferId && doc.offer_id !== null ? oidHex(doc.offer_id) : null,
        hasOfferId,
        doc.code ?? null,
        doc.code_enabled ?? null,
        doc.start_date ?? null,
        doc.end_date ?? null,
        doc.start_time ?? null,
        doc.end_time ?? null,
        doc.min_spend ?? null,
        doc.min_spend_currency ?? null,
        numStr(doc.discount),
        doc.discount_type ?? null,
        doc.discount_currency ?? null,
        numStr(doc.quantity),
        doc.quantity_used ?? null,
        doc.unlimited_amount_enabled ?? null,
        doc.disabled ?? null,
        doc.archived_at instanceof Date ? doc.archived_at.toISOString() : null,
        hasArchivedAt,
        doc.link ?? null,
      ],
    );
  }
}

async function seedDeals(
  pool: Pool,
  schema: string,
  docs: Record<string, unknown>[],
): Promise<void> {
  for (const doc of docs) {
    const has = (k: string) => Object.prototype.hasOwnProperty.call(doc, k);

    const offerVal = has('offerId') ? doc.offerId : undefined;
    const offerId = typeof offerVal === 'string' ? oidHex(offerVal) : null;
    const offerIdKind =
      offerVal === undefined ? null : offerVal === null ? 'null' : 'objectid';

    const startVal = has('dateStart') ? doc.dateStart : undefined;
    const dateStart = startVal instanceof Date ? startVal.toISOString() : null;
    const dateStartKind =
      startVal === undefined ? null : startVal === null ? 'null' : 'instant';

    const endVal = has('dateEnd') ? doc.dateEnd : undefined;
    const dateEnd = endVal instanceof Date ? endVal.toISOString() : null;
    const dateEndKind =
      endVal === undefined ? null : endVal === null ? 'null' : 'instant';

    await pool.query(
      `INSERT INTO "${schema}".involve_campaigns (
         id, source, campaign_banner_id, country, active,
         offer_id, offer_id_kind,
         campaign_name, voucher_code, banner_image_url,
         date_start, date_start_kind,
         date_end, date_end_kind,
         tracking_link
       ) VALUES (
         $1, $2, $3::bigint, $4, $5,
         $6, $7,
         $8, $9, $10,
         $11::timestamptz, $12,
         $13::timestamptz, $14,
         $15
       )`,
      [
        oidHex(doc._id),
        doc.source ?? null,
        numStr(doc.campaignBannerId),
        doc.country ?? null,
        doc.active ?? null,
        offerId,
        offerIdKind,
        doc.campaignName ?? null,
        doc.voucherCode ?? null,
        doc.bannerImageUrl ?? null,
        dateStart,
        dateStartKind,
        dateEnd,
        dateEndKind,
        doc.trackingLink ?? null,
      ],
    );
  }
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".offers AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS brand_id,
           (1 / 0)::bigint AS offer_id,
           (1 / 0)::bigint AS merchant_id,
           (1 / 0)::text AS offer_name,
           (1 / 0)::text AS offer_name_display,
           (1 / 0)::text AS source,
           (1 / 0)::text AS status,
           ((1 / 0) = 0) AS disabled,
           (1 / 0)::text AS partner_availability,
           ((1 / 0) = 0) AS cashback_allowed,
           ((1 / 0) = 0) AS is_global,
           '[]'::jsonb AS countries_iso,
           (1 / 0)::numeric AS commission_store,
           '[]'::jsonb AS product_type,
           (1 / 0)::text AS logo,
           (1 / 0)::text AS logo_desktop,
           (1 / 0)::text AS logo_mobile,
           (1 / 0)::text AS logo_circle,
           '{}'::jsonb AS logo_asset,
           (1 / 0)::text AS banner,
           (1 / 0)::text AS banner_mobile,
           '{}'::jsonb AS banner_asset
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".brands AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS brand_name,
           (1 / 0)::text AS logo,
           '{}'::jsonb AS logo_asset,
           (1 / 0)::text AS logo_circle,
           '{}'::jsonb AS logo_circle_asset,
           (1 / 0)::text AS banner,
           '{}'::jsonb AS banner_asset,
           ((1 / 0) = 0) AS disabled
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".coupons AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS name,
           (1 / 0)::text AS offer_id,
           false AS offer_id_present,
           (1 / 0)::text AS code,
           ((1 / 0) = 0) AS code_enabled,
           (1 / 0)::text AS start_date,
           (1 / 0)::text AS end_date,
           (1 / 0)::text AS start_time,
           (1 / 0)::text AS end_time,
           (1 / 0)::text AS min_spend,
           (1 / 0)::text AS min_spend_currency,
           (1 / 0)::numeric AS discount,
           (1 / 0)::text AS discount_type,
           (1 / 0)::text AS discount_currency,
           (1 / 0)::numeric AS quantity,
           0::int AS quantity_used,
           ((1 / 0) = 0) AS unlimited_amount_enabled,
           ((1 / 0) = 0) AS disabled,
           false AS archived_at_present
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".involve_campaigns AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS source,
           (1 / 0)::text AS country,
           ((1 / 0) = 0) AS active,
           (1 / 0)::text AS offer_id,
           (1 / 0)::text AS offer_id_kind,
           (1 / 0)::text AS campaign_name,
           (1 / 0)::text AS voucher_code,
           (1 / 0)::text AS banner_image_url,
           now() AS date_start,
           (1 / 0)::text AS date_start_kind,
           now() AS date_end,
           (1 / 0)::text AS date_end_kind
    WHERE (1 / 0) = 0;
  `);
}

describe('PostgresHomeFeedAdapter (no server)', () => {
  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const conn = {} as PgConnection;
    expect(() => new PostgresHomeFeedAdapter(conn, 'a"; DROP')).toThrow(
      /schema name/,
    );
  });
});

describePostgres('PostgresHomeFeedAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const makeHarness = () => ({
    port: () => new PostgresHomeFeedAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".offers, "${schema}".brands, "${schema}".coupons, "${schema}".involve_campaigns`,
      );
    },
    insertOffers: (docs: Record<string, unknown>[]) =>
      seedOffers(pool, schema, docs),
    insertBrands: (docs: Record<string, unknown>[]) =>
      seedBrands(pool, schema, docs),
    insertCoupons: (docs: Record<string, unknown>[]) =>
      seedCoupons(pool, schema, docs),
    insertDeals: (docs: Record<string, unknown>[]) =>
      seedDeals(pool, schema, docs),
    idAt: (n: number) => n.toString(16).padStart(24, '0'),
    brokenPort: () => new PostgresHomeFeedAdapter(pool, brokenSchema),
  });

  describeHomeFeedPortContract('PostgreSQL', makeHarness);

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    beforeAll(async () => {
      await pool.query(`ALTER DATABASE postgres SET TimeZone = '${ZONE}'`);
    });

    afterAll(async () => {
      await pool.query(`ALTER DATABASE postgres RESET TimeZone`);
    });

    describeHomeFeedPortContract(`PostgreSQL, ${ZONE}`, makeHarness);
  });
});
