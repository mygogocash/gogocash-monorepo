import { randomBytes } from 'node:crypto';

import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeOfferPublicCmsReadPortContract,
  type OfferPublicCmsReadContractHarness,
  type PublicCmsCollection,
} from './offer-public-cms-read.port.contract';
import { PostgresOfferPublicCmsReadAdapter } from './offer-public-cms-read.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[offer-public-cms-read postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const HEX_24 = /^[0-9a-f]{24}$/i;

function idAt(n: number): string {
  return n.toString(16).padStart(24, '0');
}

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): PgConnection {
  const setupSql = timeZone
    ? `SET search_path TO "${schema}"; SET TIME ZONE '${timeZone}';`
    : `SET search_path TO "${schema}";`;
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
  };
}

async function createBrokenView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  const qSchema = `"${brokenSchema}"`;
  const bannerCols = `
    SELECT (1 / 0)::text AS id,
           NULL::text AS start_date,
           NULL::text AS end_date,
           NULL::text AS link_1, NULL::text AS link_2, NULL::text AS link_3,
           NULL::text AS link_4, NULL::text AS link_5,
           NULL::text AS link_kind_1, NULL::text AS link_kind_2, NULL::text AS link_kind_3,
           NULL::text AS link_kind_4, NULL::text AS link_kind_5,
           NULL::text AS image_1, NULL::text AS image_2, NULL::text AS image_3,
           NULL::text AS image_4, NULL::text AS image_5,
           NULL::boolean AS enabled_1, NULL::boolean AS enabled_2, NULL::boolean AS enabled_3,
           NULL::boolean AS enabled_4, NULL::boolean AS enabled_5,
           NULL::text AS start_date_1, NULL::text AS start_date_2, NULL::text AS start_date_3,
           NULL::text AS start_date_4, NULL::text AS start_date_5,
           NULL::text AS end_date_1, NULL::text AS end_date_2, NULL::text AS end_date_3,
           NULL::text AS end_date_4, NULL::text AS end_date_5,
           NULL::text AS market,
           NULL::text AS market_kind,
           NULL::text[] AS null_fields,
           NULL::jsonb AS extra,
           NULL::integer AS version,
           NULL::timestamptz AS created_at,
           NULL::timestamptz AS updated_at,
           0::bigint AS seq
    WHERE (1 / 0) = 0
  `;
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS ${qSchema};
    CREATE VIEW ${qSchema}.banners AS ${bannerCols};
    CREATE VIEW ${qSchema}.all_brand_banners AS ${bannerCols};
    CREATE VIEW ${qSchema}.specific_page_banners AS
    SELECT (1 / 0)::text AS id,
           'all-shops'::text AS target,
           NULL::text AS start_date, NULL::text AS end_date,
           NULL::text AS link_1, NULL::text AS link_2, NULL::text AS link_3,
           NULL::text AS link_4, NULL::text AS link_5,
           NULL::text AS link_kind_1, NULL::text AS link_kind_2, NULL::text AS link_kind_3,
           NULL::text AS link_kind_4, NULL::text AS link_kind_5,
           NULL::text AS image_1, NULL::text AS image_2, NULL::text AS image_3,
           NULL::text AS image_4, NULL::text AS image_5,
           NULL::boolean AS enabled_1, NULL::boolean AS enabled_2, NULL::boolean AS enabled_3,
           NULL::boolean AS enabled_4, NULL::boolean AS enabled_5,
           NULL::text AS start_date_1, NULL::text AS start_date_2, NULL::text AS start_date_3,
           NULL::text AS start_date_4, NULL::text AS start_date_5,
           NULL::text AS end_date_1, NULL::text AS end_date_2, NULL::text AS end_date_3,
           NULL::text AS end_date_4, NULL::text AS end_date_5,
           NULL::text AS market,
           NULL::text AS market_kind,
           NULL::text[] AS null_fields,
           NULL::jsonb AS extra,
           NULL::integer AS version,
           NULL::timestamptz AS created_at,
           NULL::timestamptz AS updated_at,
           0::bigint AS seq
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.top_brand_configs AS
    SELECT (1 / 0)::text AS id,
           NULL::text AS market,
           false AS market_is_null,
           NULL::jsonb AS brands,
           NULL::jsonb AS brands_desktop,
           NULL::jsonb AS brands_mobile,
           NULL::jsonb AS extra,
           NULL::integer AS version,
           NULL::timestamptz AS created_at,
           NULL::timestamptz AS updated_at,
           0::bigint AS seq
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.landing_rail_configs AS
    SELECT (1 / 0)::text AS id,
           ''::text AS rail_id,
           NULL::text AS market,
           NULL::text AS market_kind,
           NULL::text AS title,
           NULL::text AS emoji,
           NULL::text AS link,
           NULL::text AS card_variant,
           NULL::double precision AS position,
           NULL::text AS position_text,
           NULL::text AS position_kind,
           true AS enabled,
           NULL::text AS enabled_text,
           NULL::text AS enabled_kind,
           NULL::jsonb AS brands,
           NULL::jsonb AS brands_desktop,
           NULL::jsonb AS brands_mobile,
           NULL::text[] AS null_fields,
           NULL::jsonb AS extra,
           NULL::integer AS version,
           NULL::timestamptz AS created_at,
           NULL::timestamptz AS updated_at,
           0::bigint AS seq
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.offers AS
    SELECT (1 / 0)::text AS id,
           NULL::text AS brand_id, NULL::text AS brand_id_kind, NULL::jsonb AS brand_id_raw,
           NULL::bigint AS offer_id, NULL::text AS offer_id_kind, NULL::jsonb AS offer_id_raw,
           NULL::text AS offer_name, NULL::text AS offer_name_display,
           NULL::text AS logo, NULL::text AS logo_desktop, NULL::text AS logo_mobile,
           NULL::text AS logo_circle, NULL::text AS banner, NULL::text AS banner_mobile,
           NULL::numeric AS commission_store, NULL::text AS commission_store_kind,
           NULL::jsonb AS commission_store_raw,
           NULL::jsonb AS product_type,
           false AS disabled, 'approved'::text AS status,
           'available'::text AS partner_availability,
           true AS cashback_allowed,
           NULL::text[] AS stored_null_keys
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.brands AS
    SELECT (1 / 0)::text AS id,
           NULL::text AS brand_name,
           NULL::text AS logo, NULL::jsonb AS logo_raw,
           NULL::jsonb AS logo_asset, NULL::jsonb AS logo_asset_raw,
           NULL::text AS logo_circle,
           NULL::jsonb AS logo_circle_asset, NULL::jsonb AS logo_circle_asset_raw,
           NULL::text AS banner,
           NULL::jsonb AS banner_asset, NULL::jsonb AS banner_asset_raw,
           false AS disabled,
           NULL::text[] AS stored_null_keys
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.conversions AS
    SELECT (1 / 0)::text AS id,
           0::bigint AS offer_id,
           NULL::jsonb AS offer_id_raw,
           'approved'::text AS conversion_status,
           NOW() AS datetime_conversion
    WHERE (1 / 0) = 0;
  `);
}

const BANNER_KNOWN = new Set([
  '_id',
  'target',
  'market',
  '__v',
  'createdAt',
  'updatedAt',
  'start_date',
  'end_date',
  'link_1',
  'link_2',
  'link_3',
  'link_4',
  'link_5',
  'link_kind_1',
  'link_kind_2',
  'link_kind_3',
  'link_kind_4',
  'link_kind_5',
  'image_1',
  'image_2',
  'image_3',
  'image_4',
  'image_5',
  'enabled_1',
  'enabled_2',
  'enabled_3',
  'enabled_4',
  'enabled_5',
  'start_date_1',
  'start_date_2',
  'start_date_3',
  'start_date_4',
  'start_date_5',
  'end_date_1',
  'end_date_2',
  'end_date_3',
  'end_date_4',
  'end_date_5',
]);

const BANNER_NULLABLE_SLOTS = new Set([
  'start_date',
  'end_date',
  'link_1',
  'link_2',
  'link_3',
  'link_4',
  'link_5',
  'link_kind_1',
  'link_kind_2',
  'link_kind_3',
  'link_kind_4',
  'link_kind_5',
  'image_1',
  'image_2',
  'image_3',
  'image_4',
  'image_5',
  'enabled_1',
  'enabled_2',
  'enabled_3',
  'enabled_4',
  'enabled_5',
  'start_date_1',
  'start_date_2',
  'start_date_3',
  'start_date_4',
  'start_date_5',
  'end_date_1',
  'end_date_2',
  'end_date_3',
  'end_date_4',
  'end_date_5',
]);

function harness(
  getPool: () => Pool,
  schema: string,
  brokenSchema: string,
): OfferPublicCmsReadContractHarness {
  const bannersTable = pgTable('banners', schema);
  const allBrandBannersTable = pgTable('all_brand_banners', schema);
  const pageBannersTable = pgTable('specific_page_banners', schema);
  const topBrandsTable = pgTable('top_brand_configs', schema);
  const landingRailsTable = pgTable('landing_rail_configs', schema);
  const offersTable = pgTable('offers', schema);
  const brandsTable = pgTable('brands', schema);
  const conversionsTable = pgTable('conversions', schema);
  const exec = () => toPgPoolExecutor(getPool());

  let conversionSeq = 0;

  const insertBannerLike = async (
    table: ReturnType<typeof pgTable>,
    doc: Record<string, unknown>,
    includeTarget: boolean,
  ) => {
    const nullFields: string[] = [];
    for (const k of BANNER_NULLABLE_SLOTS) {
      if (doc[k] === null) nullFields.push(k);
    }
    const hasMarket = Object.prototype.hasOwnProperty.call(doc, 'market');
    const market = typeof doc.market === 'string' ? doc.market : null;
    const marketKind = !hasMarket
      ? null
      : doc.market === null
        ? 'null'
        : 'string';
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(doc)) {
      if (!BANNER_KNOWN.has(k)) extra[k] = v;
    }
    const createdAt =
      doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null;
    const updatedAt =
      doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : null;

    if (includeTarget) {
      await exec().execute(pgSql`
        INSERT INTO ${table} (
          id, target, start_date, end_date,
          link_1, link_2, link_3, link_4, link_5,
          link_kind_1, link_kind_2, link_kind_3, link_kind_4, link_kind_5,
          image_1, image_2, image_3, image_4, image_5,
          enabled_1, enabled_2, enabled_3, enabled_4, enabled_5,
          start_date_1, start_date_2, start_date_3, start_date_4, start_date_5,
          end_date_1, end_date_2, end_date_3, end_date_4, end_date_5,
          market, market_kind, null_fields, extra, version, created_at, updated_at
        ) VALUES (
          ${String(doc._id).toLowerCase()},
          ${String(doc.target)},
          ${(doc.start_date as string | undefined) ?? null},
          ${(doc.end_date as string | undefined) ?? null},
          ${(doc.link_1 as string | undefined) ?? null},
          ${(doc.link_2 as string | undefined) ?? null},
          ${(doc.link_3 as string | undefined) ?? null},
          ${(doc.link_4 as string | undefined) ?? null},
          ${(doc.link_5 as string | undefined) ?? null},
          ${(doc.link_kind_1 as string | undefined) ?? null},
          ${(doc.link_kind_2 as string | undefined) ?? null},
          ${(doc.link_kind_3 as string | undefined) ?? null},
          ${(doc.link_kind_4 as string | undefined) ?? null},
          ${(doc.link_kind_5 as string | undefined) ?? null},
          ${(doc.image_1 as string | undefined) ?? null},
          ${(doc.image_2 as string | undefined) ?? null},
          ${(doc.image_3 as string | undefined) ?? null},
          ${(doc.image_4 as string | undefined) ?? null},
          ${(doc.image_5 as string | undefined) ?? null},
          ${typeof doc.enabled_1 === 'boolean' ? doc.enabled_1 : null},
          ${typeof doc.enabled_2 === 'boolean' ? doc.enabled_2 : null},
          ${typeof doc.enabled_3 === 'boolean' ? doc.enabled_3 : null},
          ${typeof doc.enabled_4 === 'boolean' ? doc.enabled_4 : null},
          ${typeof doc.enabled_5 === 'boolean' ? doc.enabled_5 : null},
          ${(doc.start_date_1 as string | undefined) ?? null},
          ${(doc.start_date_2 as string | undefined) ?? null},
          ${(doc.start_date_3 as string | undefined) ?? null},
          ${(doc.start_date_4 as string | undefined) ?? null},
          ${(doc.start_date_5 as string | undefined) ?? null},
          ${(doc.end_date_1 as string | undefined) ?? null},
          ${(doc.end_date_2 as string | undefined) ?? null},
          ${(doc.end_date_3 as string | undefined) ?? null},
          ${(doc.end_date_4 as string | undefined) ?? null},
          ${(doc.end_date_5 as string | undefined) ?? null},
          ${market},
          ${marketKind},
          ${nullFields.length > 0 ? nullFields : null},
          ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb,
          ${typeof doc.__v === 'number' ? doc.__v : null}::integer,
          ${createdAt}::timestamptz,
          ${updatedAt}::timestamptz
        )
      `);
    } else {
      await exec().execute(pgSql`
        INSERT INTO ${table} (
          id, start_date, end_date,
          link_1, link_2, link_3, link_4, link_5,
          link_kind_1, link_kind_2, link_kind_3, link_kind_4, link_kind_5,
          image_1, image_2, image_3, image_4, image_5,
          enabled_1, enabled_2, enabled_3, enabled_4, enabled_5,
          start_date_1, start_date_2, start_date_3, start_date_4, start_date_5,
          end_date_1, end_date_2, end_date_3, end_date_4, end_date_5,
          market, market_kind, null_fields, extra, version, created_at, updated_at
        ) VALUES (
          ${String(doc._id).toLowerCase()},
          ${(doc.start_date as string | undefined) ?? null},
          ${(doc.end_date as string | undefined) ?? null},
          ${(doc.link_1 as string | undefined) ?? null},
          ${(doc.link_2 as string | undefined) ?? null},
          ${(doc.link_3 as string | undefined) ?? null},
          ${(doc.link_4 as string | undefined) ?? null},
          ${(doc.link_5 as string | undefined) ?? null},
          ${(doc.link_kind_1 as string | undefined) ?? null},
          ${(doc.link_kind_2 as string | undefined) ?? null},
          ${(doc.link_kind_3 as string | undefined) ?? null},
          ${(doc.link_kind_4 as string | undefined) ?? null},
          ${(doc.link_kind_5 as string | undefined) ?? null},
          ${(doc.image_1 as string | undefined) ?? null},
          ${(doc.image_2 as string | undefined) ?? null},
          ${(doc.image_3 as string | undefined) ?? null},
          ${(doc.image_4 as string | undefined) ?? null},
          ${(doc.image_5 as string | undefined) ?? null},
          ${typeof doc.enabled_1 === 'boolean' ? doc.enabled_1 : null},
          ${typeof doc.enabled_2 === 'boolean' ? doc.enabled_2 : null},
          ${typeof doc.enabled_3 === 'boolean' ? doc.enabled_3 : null},
          ${typeof doc.enabled_4 === 'boolean' ? doc.enabled_4 : null},
          ${typeof doc.enabled_5 === 'boolean' ? doc.enabled_5 : null},
          ${(doc.start_date_1 as string | undefined) ?? null},
          ${(doc.start_date_2 as string | undefined) ?? null},
          ${(doc.start_date_3 as string | undefined) ?? null},
          ${(doc.start_date_4 as string | undefined) ?? null},
          ${(doc.start_date_5 as string | undefined) ?? null},
          ${(doc.end_date_1 as string | undefined) ?? null},
          ${(doc.end_date_2 as string | undefined) ?? null},
          ${(doc.end_date_3 as string | undefined) ?? null},
          ${(doc.end_date_4 as string | undefined) ?? null},
          ${(doc.end_date_5 as string | undefined) ?? null},
          ${market},
          ${marketKind},
          ${nullFields.length > 0 ? nullFields : null},
          ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb,
          ${typeof doc.__v === 'number' ? doc.__v : null}::integer,
          ${createdAt}::timestamptz,
          ${updatedAt}::timestamptz
        )
      `);
    }
  };

  return {
    port: () => new PostgresOfferPublicCmsReadAdapter(getPool(), schema),
    brokenPort: () =>
      new PostgresOfferPublicCmsReadAdapter(getPool(), brokenSchema),
    idAt,
    reset: async () => {
      conversionSeq = 0;
      await exec().execute(
        pgSql`TRUNCATE TABLE ${bannersTable}, ${allBrandBannersTable}, ${pageBannersTable}, ${topBrandsTable}, ${landingRailsTable}, ${offersTable}, ${brandsTable}, ${conversionsTable} RESTART IDENTITY`,
      );
    },
    insert: async (collection: PublicCmsCollection, docs) => {
      for (const doc of docs) {
        if (collection === 'banners') {
          await insertBannerLike(bannersTable, doc, false);
        } else if (collection === 'all_brand_banners') {
          await insertBannerLike(allBrandBannersTable, doc, false);
        } else if (collection === 'specific_page_banners') {
          await insertBannerLike(pageBannersTable, doc, true);
        } else if (collection === 'topbrandconfigs') {
          const hasMarket = Object.prototype.hasOwnProperty.call(doc, 'market');
          const market = typeof doc.market === 'string' ? doc.market : null;
          const marketIsNull = hasMarket && doc.market === null;
          await exec().execute(pgSql`
            INSERT INTO ${topBrandsTable} (
              id, market, market_is_null, brands, brands_desktop, brands_mobile,
              version, created_at, updated_at
            ) VALUES (
              ${String(doc._id).toLowerCase()},
              ${market},
              ${marketIsNull ? true : null},
              ${doc.brands !== undefined ? JSON.stringify(doc.brands) : null}::jsonb,
              ${doc.brandsDesktop !== undefined ? JSON.stringify(doc.brandsDesktop) : null}::jsonb,
              ${doc.brandsMobile !== undefined ? JSON.stringify(doc.brandsMobile) : null}::jsonb,
              ${typeof doc.__v === 'number' ? doc.__v : null}::integer,
              ${doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null}::timestamptz,
              ${doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : null}::timestamptz
            )
          `);
        } else if (collection === 'landingrailconfigs') {
          const hasMarket = Object.prototype.hasOwnProperty.call(doc, 'market');
          const market = typeof doc.market === 'string' ? doc.market : null;
          const marketKind = !hasMarket
            ? null
            : doc.market === null
              ? 'null'
              : 'string';

          const posVal = doc.position;
          const posKind =
            posVal === undefined
              ? null
              : posVal === null
                ? 'null'
                : typeof posVal === 'number'
                  ? 'number'
                  : 'string';

          const enVal = doc.enabled;
          const enKind =
            enVal === undefined
              ? null
              : enVal === null
                ? 'null'
                : typeof enVal === 'boolean'
                  ? 'boolean'
                  : 'string';

          const nullFields: string[] = [];
          for (const [k, col] of [
            ['title', 'title'],
            ['emoji', 'emoji'],
            ['link', 'link'],
            ['cardVariant', 'card_variant'],
            ['brands', 'brands'],
            ['brandsDesktop', 'brands_desktop'],
            ['brandsMobile', 'brands_mobile'],
          ] as const) {
            if (doc[k] === null) nullFields.push(col);
          }

          await exec().execute(pgSql`
            INSERT INTO ${landingRailsTable} (
              id, rail_id, market, market_kind, title, emoji, link,
              card_variant, position, position_text, position_kind,
              enabled, enabled_text, enabled_kind,
              brands, brands_desktop, brands_mobile, null_fields,
              version, created_at, updated_at
            ) VALUES (
              ${String(doc._id).toLowerCase()},
              ${String(doc.railId)},
              ${market},
              ${marketKind},
              ${typeof doc.title === 'string' ? doc.title : null},
              ${typeof doc.emoji === 'string' ? doc.emoji : null},
              ${typeof doc.link === 'string' ? doc.link : null},
              ${typeof doc.cardVariant === 'string' ? doc.cardVariant : null},
              ${posKind === 'number' ? (posVal as number) : null}::double precision,
              ${posKind === 'string' ? String(posVal) : null},
              ${posKind},
              ${enKind === 'boolean' ? (enVal as boolean) : null},
              ${enKind === 'string' ? String(enVal) : null},
              ${enKind},
              ${doc.brands !== undefined && doc.brands !== null ? JSON.stringify(doc.brands) : null}::jsonb,
              ${doc.brandsDesktop !== undefined && doc.brandsDesktop !== null ? JSON.stringify(doc.brandsDesktop) : null}::jsonb,
              ${doc.brandsMobile !== undefined && doc.brandsMobile !== null ? JSON.stringify(doc.brandsMobile) : null}::jsonb,
              ${nullFields.length > 0 ? nullFields : null},
              ${typeof doc.__v === 'number' ? doc.__v : null}::integer,
              ${doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null}::timestamptz,
              ${doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : null}::timestamptz
            )
          `);
        } else if (collection === 'offers') {
          const nullKeys = Object.entries(doc)
            .filter(([, v]) => v === null)
            .map(([k]) => k);
          const brandIdStr =
            typeof doc.brand_id === 'string' && HEX_24.test(doc.brand_id)
              ? doc.brand_id.toLowerCase()
              : null;
          const brandIdKind =
            doc.brand_id !== undefined &&
            doc.brand_id !== null &&
            brandIdStr === null
              ? 'raw'
              : null;
          const offerIdNum =
            typeof doc.offer_id === 'number' &&
            Number.isSafeInteger(doc.offer_id)
              ? doc.offer_id
              : null;
          const offerIdKind =
            doc.offer_id !== undefined &&
            doc.offer_id !== null &&
            offerIdNum === null
              ? 'raw'
              : null;

          await exec().execute(pgSql`
            INSERT INTO ${offersTable} (
              id, brand_id, brand_id_kind, brand_id_raw,
              offer_id, offer_id_kind, offer_id_raw,
              offer_name, offer_name_display, source, status, disabled,
              partner_availability, cashback_allowed,
              logo, logo_desktop, logo_mobile, logo_circle,
              banner, banner_mobile, commission_store, product_type,
              tracking_link, commissions, countries_iso, stored_null_keys
            ) VALUES (
              ${String(doc._id).toLowerCase()},
              ${brandIdStr},
              ${brandIdKind},
              ${brandIdKind === 'raw' ? JSON.stringify(doc.brand_id) : null}::jsonb,
              ${offerIdNum}::bigint,
              ${offerIdKind},
              ${offerIdKind === 'raw' ? JSON.stringify(doc.offer_id) : null}::jsonb,
              ${(doc.offer_name as string | null | undefined) ?? null},
              ${(doc.offer_name_display as string | null | undefined) ?? null},
              ${(doc.source as string | null | undefined) ?? null},
              ${(doc.status as string | null | undefined) ?? null},
              ${typeof doc.disabled === 'boolean' ? doc.disabled : null},
              ${(doc.partner_availability as string | null | undefined) ?? null},
              ${typeof doc.cashback_allowed === 'boolean' ? doc.cashback_allowed : null},
              ${(doc.logo as string | null | undefined) ?? null},
              ${(doc.logo_desktop as string | null | undefined) ?? null},
              ${(doc.logo_mobile as string | null | undefined) ?? null},
              ${(doc.logo_circle as string | null | undefined) ?? null},
              ${(doc.banner as string | null | undefined) ?? null},
              ${(doc.banner_mobile as string | null | undefined) ?? null},
              ${doc.commission_store !== undefined && doc.commission_store !== null ? String(doc.commission_store) : null}::numeric,
              ${doc.product_type !== undefined && doc.product_type !== null ? JSON.stringify(doc.product_type) : null}::jsonb,
              ${(doc.tracking_link as string | null | undefined) ?? null},
              ${doc.commissions !== undefined && doc.commissions !== null ? JSON.stringify(doc.commissions) : null}::jsonb,
              ${doc.countries_iso !== undefined && doc.countries_iso !== null ? JSON.stringify(doc.countries_iso) : null}::jsonb,
              ${nullKeys.length > 0 ? nullKeys : null}
            )
          `);
        } else if (collection === 'brands') {
          const nullKeys = Object.entries(doc)
            .filter(([, v]) => v === null)
            .map(([k]) => k);
          await exec().execute(pgSql`
            INSERT INTO ${brandsTable} (
              id, brand_name, logo, logo_asset, logo_circle,
              logo_circle_asset, banner, banner_asset, disabled,
              stored_null_keys
            ) VALUES (
              ${String(doc._id).toLowerCase()},
              ${typeof doc.brand_name === 'string' ? doc.brand_name : null},
              ${typeof doc.logo === 'string' ? doc.logo : null},
              ${doc.logo_asset !== undefined && doc.logo_asset !== null ? JSON.stringify(doc.logo_asset) : null}::jsonb,
              ${typeof doc.logo_circle === 'string' ? doc.logo_circle : null},
              ${doc.logo_circle_asset !== undefined && doc.logo_circle_asset !== null ? JSON.stringify(doc.logo_circle_asset) : null}::jsonb,
              ${typeof doc.banner === 'string' ? doc.banner : null},
              ${doc.banner_asset !== undefined && doc.banner_asset !== null ? JSON.stringify(doc.banner_asset) : null}::jsonb,
              ${typeof doc.disabled === 'boolean' ? doc.disabled : null},
              ${nullKeys.length > 0 ? nullKeys : null}
            )
          `);
        } else if (collection === 'conversions') {
          conversionSeq += 1;
          const id =
            typeof doc._id === 'string' && HEX_24.test(doc._id)
              ? doc._id.toLowerCase()
              : idAt(500_000 + conversionSeq);
          const offerIdNum =
            typeof doc.offer_id === 'number' &&
            Number.isSafeInteger(doc.offer_id)
              ? doc.offer_id
              : null;
          const offerIdRaw =
            offerIdNum === null && doc.offer_id !== undefined
              ? JSON.stringify(doc.offer_id)
              : null;
          const dt =
            doc.datetime_conversion instanceof Date
              ? doc.datetime_conversion.toISOString()
              : '2026-11-14T05:00:00.000Z';

          const userIdHex =
            typeof doc.user_id === 'string' && HEX_24.test(doc.user_id)
              ? doc.user_id.toLowerCase()
              : null;
          const userIdRaw =
            userIdHex === null && doc.user_id !== undefined
              ? JSON.stringify(doc.user_id)
              : null;

          await exec().execute(pgSql`
            INSERT INTO ${conversionsTable} (
              id, conversion_id, conversion_id_kind, conversion_id_raw,
              offer_id, offer_id_raw, offer_name, merchant_id,
              user_id, user_id_kind, user_id_raw,
              conversion_status, datetime_conversion, currency, sale_amount, payout
            ) VALUES (
              ${id},
              ${typeof doc.conversion_id === 'number' ? doc.conversion_id : conversionSeq}::bigint,
              ${typeof doc.conversion_id === 'string' ? 'raw' : null},
              ${typeof doc.conversion_id === 'string' ? JSON.stringify(doc.conversion_id) : null}::jsonb,
              ${offerIdNum ?? 0}::bigint,
              ${offerIdRaw}::jsonb,
              '',
              ${typeof doc.merchant_id === 'number' ? doc.merchant_id : 0}::bigint,
              ${userIdHex},
              ${userIdRaw !== null ? 'raw' : null},
              ${userIdRaw}::jsonb,
              ${typeof doc.conversion_status === 'string' ? doc.conversion_status : 'approved'},
              ${dt}::timestamptz,
              'THB',
              0::numeric,
              0::numeric
            )
          `);
        }
      }
    },
  };
}

describePostgres(
  'PostgresOfferPublicCmsReadAdapter contract on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    const schema = `offer_cms_pg_${process.pid}_${randomBytes(4).toString('hex')}`;
    const brokenSchema = `${schema}_broken`;
    let pg: TestPostgres;
    let pool: Pool;

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool(4);
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      await applyAllMigrations(pool, schema);
      await createBrokenView(pool, brokenSchema);
    });

    afterAll(async () => {
      await pool?.end().catch(() => undefined);
      await pg?.stop().catch(() => undefined);
    });

    describeOfferPublicCmsReadPortContract('postgres', () =>
      harness(() => pool, schema, brokenSchema),
    );

    describeZones(`in TimeZone=${ZONE}`, () => {
      let tzPool: PgConnection;
      beforeAll(() => {
        tzPool = makeSchemaPool(pool, schema, ZONE);
      });

      it('evaluates rankApprovedConversionOfferIds since boundary in UTC across session TimeZone', async () => {
        const h = harness(() => pool, schema, brokenSchema);
        await h.reset();
        const since = new Date('2026-08-17T05:00:00.000Z');
        const beforeSince = new Date(since.getTime() - 1);
        await h.insert('conversions', [
          {
            offer_id: 901,
            conversion_status: 'approved',
            datetime_conversion: beforeSince,
          },
          {
            offer_id: 902,
            conversion_status: 'approved',
            datetime_conversion: since,
          },
        ]);

        const adapter = new PostgresOfferPublicCmsReadAdapter(tzPool, schema);
        await expect(
          adapter.rankApprovedConversionOfferIds(since, 50),
        ).resolves.toEqual([902]);
      });
    });
  },
);
