import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeOfferCatalogueReadPortContract,
  type OfferCatalogueReadContractHarness,
} from './offer-catalogue-read.port.contract';
import { PostgresOfferCatalogueReadAdapter } from './offer-catalogue-read.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[offer-catalogue-read postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function encodeQuestDate(value: unknown): {
  at: string | null;
  kind: string | null;
  raw: string | null;
} {
  if (value === undefined) return { at: null, kind: null, raw: null };
  if (value === null) return { at: null, kind: 'null', raw: null };
  if (value instanceof Date) {
    return { at: value.toISOString(), kind: 'date', raw: null };
  }
  return { at: null, kind: 'raw', raw: JSON.stringify(value) };
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
  slowSchema: string,
): OfferCatalogueReadContractHarness {
  let seedOfferCounter = 10_000;
  return {
    port: () =>
      new PostgresOfferCatalogueReadAdapter(
        pool as unknown as PgPoolConnection,
        schema,
      ),
    reset: async () => {
      seedOfferCounter = 10_000;
      await pool.query(
        `TRUNCATE "${schema}".offers, "${schema}".quests, "${schema}".deeplinks`,
      );
    },
    insertOffers: async (docs) => {
      for (const doc of docs) {
        const fallbackIdx = seedOfferCounter++;
        const sourceVal = Object.prototype.hasOwnProperty.call(doc, 'source')
          ? (doc.source as string | null)
          : `seed-${fallbackIdx}`;
        const offerIdVal =
          typeof doc.offer_id === 'number'
            ? String(doc.offer_id)
            : String(fallbackIdx);
        const countriesIsArray = Array.isArray(doc.countries);
        const countriesText =
          !countriesIsArray && typeof doc.countries === 'string'
            ? doc.countries
            : null;
        const countriesKind = countriesIsArray ? 'array' : null;
        const countriesRaw = countriesIsArray
          ? JSON.stringify(doc.countries)
          : null;

        await pool.query(
          `INSERT INTO "${schema}".offers (
             id, offer_id, merchant_id, source, offer_name, offer_name_display,
             lookup_value, categories, countries, countries_kind, countries_raw,
             countries_iso, commissions, competitor_rates,
             is_global, is_platform, offer_display_tags, commission_store,
             product_type, logo, logo_desktop, logo_mobile, logo_circle,
             banner, banner_mobile, logo_asset, banner_asset,
             extra_store, extra_store_sort, extra_point,
             disabled, status, brand_id, partner_availability,
             cashback_allowed, policy_category_id, custom_terms,
             tracking_link, preview_url,
             upsize_start_date, upsize_end_date, upsize_start_time,
             upsize_end_time, upsize_special_commission, upsize_max_cap,
             upsize_all_product_types, upsize_product_types
           ) VALUES (
             $1, $2::bigint, $3::bigint, $4, $5, $6,
             $7, $8, $9, $10, $11::jsonb,
             $12::jsonb, $13::jsonb, $14::jsonb,
             $15, $16, $17::jsonb, $18::numeric,
             $19::jsonb, $20, $21, $22, $23,
             $24, $25, $26::jsonb, $27::jsonb,
             $28, $29::integer, $30::numeric,
             $31, $32, $33, $34,
             $35, $36, $37,
             $38, $39,
             $40, $41, $42,
             $43, $44::numeric, $45::numeric,
             $46, $47::jsonb
           )`,
          [
            String(doc._id),
            offerIdVal,
            typeof doc.merchant_id === 'number'
              ? String(doc.merchant_id)
              : null,
            sourceVal ?? null,
            (doc.offer_name as string) ?? null,
            (doc.offer_name_display as string) ?? null,
            (doc.lookup_value as string) ?? null,
            (doc.categories as string) ?? null,
            countriesText,
            countriesKind,
            countriesRaw,
            doc.countries_iso !== undefined
              ? JSON.stringify(doc.countries_iso)
              : null,
            doc.commissions !== undefined
              ? JSON.stringify(doc.commissions)
              : null,
            doc.competitor_rates !== undefined
              ? JSON.stringify(doc.competitor_rates)
              : null,
            typeof doc.is_global === 'boolean' ? doc.is_global : null,
            typeof doc.is_platform === 'boolean' ? doc.is_platform : null,
            doc.offer_display_tags !== undefined
              ? JSON.stringify(doc.offer_display_tags)
              : null,
            doc.commission_store != null ? String(doc.commission_store) : null,
            doc.product_type !== undefined
              ? JSON.stringify(doc.product_type)
              : null,
            (doc.logo as string) ?? null,
            (doc.logo_desktop as string) ?? null,
            (doc.logo_mobile as string) ?? null,
            (doc.logo_circle as string) ?? null,
            (doc.banner as string) ?? null,
            (doc.banner_mobile as string) ?? null,
            doc.logo_asset !== undefined
              ? JSON.stringify(doc.logo_asset)
              : null,
            doc.banner_asset !== undefined
              ? JSON.stringify(doc.banner_asset)
              : null,
            typeof doc.extra_store === 'boolean' ? doc.extra_store : null,
            typeof doc.extra_store_sort === 'number'
              ? doc.extra_store_sort
              : null,
            doc.extra_point != null ? String(doc.extra_point) : null,
            typeof doc.disabled === 'boolean' ? doc.disabled : null,
            (doc.status as string) ?? null,
            (doc.brand_id as string) ?? null,
            (doc.partner_availability as string) ?? null,
            typeof doc.cashback_allowed === 'boolean'
              ? doc.cashback_allowed
              : null,
            (doc.policy_category_id as string) ?? null,
            (doc.custom_terms as string) ?? null,
            (doc.tracking_link as string) ?? null,
            (doc.preview_url as string) ?? null,
            (doc.upsize_start_date as string) ?? null,
            (doc.upsize_end_date as string) ?? null,
            (doc.upsize_start_time as string) ?? null,
            (doc.upsize_end_time as string) ?? null,
            doc.upsize_special_commission != null
              ? String(doc.upsize_special_commission)
              : null,
            doc.upsize_max_cap != null ? String(doc.upsize_max_cap) : null,
            typeof doc.upsize_all_product_types === 'boolean'
              ? doc.upsize_all_product_types
              : null,
            doc.upsize_product_types !== undefined
              ? JSON.stringify(doc.upsize_product_types)
              : null,
          ],
        );
      }
    },
    insertQuests: async (docs) => {
      for (const doc of docs) {
        const start = encodeQuestDate(doc.start_date);
        const end = encodeQuestDate(doc.end_date);
        await pool.query(
          `INSERT INTO "${schema}".quests (
             id, name, quest_type, publication_status, status,
             start_date, start_date_kind, start_date_raw,
             end_date, end_date_kind, end_date_raw,
             reward_model, banner_assets, tasks, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6::timestamptz, $7, $8::jsonb,
             $9::timestamptz, $10, $11::jsonb,
             $12, $13::jsonb, $14::jsonb, $15::timestamptz, $16::timestamptz
           )`,
          [
            String(doc._id),
            (doc.name as string) ?? null,
            (doc.quest_type as string) ?? null,
            (doc.publication_status as string) ?? null,
            (doc.status as string) ?? null,
            start.at,
            start.kind,
            start.raw,
            end.at,
            end.kind,
            end.raw,
            (doc.reward_model as string) ?? null,
            doc.banner_assets !== undefined
              ? JSON.stringify(doc.banner_assets)
              : null,
            doc.tasks !== undefined ? JSON.stringify(doc.tasks) : null,
            isoOrNull(doc.createdAt),
            isoOrNull(doc.updatedAt),
          ],
        );
      }
    },
    insertLinks: async (docs) => {
      for (const doc of docs) {
        const hasSource = Object.prototype.hasOwnProperty.call(doc, 'source');
        const hasDest = Object.prototype.hasOwnProperty.call(
          doc,
          'destination_url',
        );
        const hasHash = Object.prototype.hasOwnProperty.call(
          doc,
          'destination_hash',
        );
        await pool.query(
          `INSERT INTO "${schema}".deeplinks (
             id, user_id, user_id_kind, offer_id, offer_id_kind, merchant_id,
             source, source_kind, deeplink,
             destination_url, destination_url_kind,
             destination_hash, destination_hash_kind,
             share, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4::bigint, $5, $6::bigint,
             $7, $8, $9,
             $10, $11,
             $12, $13,
             $14::jsonb, $15::timestamptz, $16::timestamptz
           )`,
          [
            String(doc._id),
            (doc.user_id as string) ?? null,
            doc.user_id !== undefined ? 'objectid' : null,
            typeof doc.offer_id === 'number' ? String(doc.offer_id) : null,
            typeof doc.offer_id === 'number' ? 'number' : null,
            typeof doc.merchant_id === 'number'
              ? String(doc.merchant_id)
              : null,
            typeof doc.source === 'string' ? doc.source : null,
            !hasSource ? null : doc.source === null ? 'null' : 'string',
            (doc.deeplink as string) ?? null,
            typeof doc.destination_url === 'string'
              ? doc.destination_url
              : null,
            !hasDest ? null : doc.destination_url === null ? 'null' : 'string',
            typeof doc.destination_hash === 'string'
              ? doc.destination_hash
              : null,
            !hasHash ? null : doc.destination_hash === null ? 'null' : 'string',
            doc.share !== undefined ? JSON.stringify(doc.share) : null,
            isoOrNull(doc.createdAt),
            isoOrNull(doc.updatedAt),
          ],
        );
      }
    },
    idAt: (n) => `646309c0ffee000000${String(n).padStart(6, '0')}`,
    brokenPort: () =>
      new PostgresOfferCatalogueReadAdapter(
        pool as unknown as PgPoolConnection,
        brokenSchema,
      ),
    slowPort: () =>
      new PostgresOfferCatalogueReadAdapter(
        pool as unknown as PgPoolConnection,
        slowSchema,
      ),
    isTimeLimitError: (error) => sqlStateOf(error) === '57014',
  };
}

describePostgres('PostgresOfferCatalogueReadAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  const schema = `catalogue_read_${process.pid}_${Date.now()}`;
  const brokenSchema = `${schema}_broken`;
  const slowSchema = `${schema}_slow`;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool();
    await pool.query(`CREATE SCHEMA "${schema}"`);
    await applyAllMigrations(pool, schema);
    await pool.query(`CREATE SCHEMA "${brokenSchema}"`);
    await pool.query(`CREATE SCHEMA "${slowSchema}"`);

    for (const table of ['offers', 'quests', 'deeplinks']) {
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${table} AS
         SELECT * FROM "${schema}".${table} WHERE (1 / 0) = 0`,
      );
    }

    await pool.query(
      `CREATE TABLE "${slowSchema}".offers_slow_rows (LIKE "${schema}".offers)`,
    );
    await pool.query(
      `INSERT INTO "${slowSchema}".offers_slow_rows (id, offer_id, source, categories, policy_category_id, disabled, status)
       VALUES ('646309c0ffee000000999001', 999001, 'involve', 'Food', '646309c0ffee000000000001', false, 'approved')`,
    );
    await pool.query(`
      CREATE VIEW "${slowSchema}".offers AS
      SELECT CASE WHEN pg_sleep(6.0) IS NOT NULL THEN id END AS id,
             offer_id, merchant_id, source, offer_name, offer_name_display,
             lookup_value, categories, countries, countries_kind, countries_raw,
             countries_iso, commissions, competitor_rates,
             is_global, is_platform, offer_display_tags, commission_store,
             product_type, logo, logo_desktop, logo_mobile, logo_circle,
             banner, banner_mobile, logo_asset, banner_asset,
             extra_store, extra_store_sort, extra_point,
             disabled, status, brand_id, partner_availability,
             cashback_allowed, policy_category_id, custom_terms,
             tracking_link, preview_url,
             upsize_start_date, upsize_end_date, upsize_start_time,
             upsize_end_time, upsize_special_commission, upsize_max_cap,
             upsize_all_product_types, upsize_product_types
      FROM "${slowSchema}".offers_slow_rows
    `);
  });

  afterAll(async () => {
    for (const s of [slowSchema, brokenSchema, schema]) {
      await pool
        ?.query(`DROP SCHEMA IF EXISTS "${s}" CASCADE`)
        .catch(() => undefined);
    }
    await server?.stop();
  });

  describeOfferCatalogueReadPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema, slowSchema),
  );

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool();
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeOfferCatalogueReadPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema, slowSchema),
    );
  });
});
