import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  isPgUniqueViolation,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeOfferCreatePortContract,
  type OfferCreateHarness,
} from './offer-create.port.contract';
import { PostgresOfferCreateAdapter } from './offer-create.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[offer-create postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const DATE_COLS = new Set([
  'datetime_created',
  'datetime_updated',
  'createdAt',
  'updatedAt',
]);
const NUM_COLS = new Set([
  'offer_id',
  'merchant_id',
  'validation_terms',
  'payment_terms',
  'commission_store',
  'extra_point',
  'max_cap',
  'is_require_approval',
  'upsize_special_commission',
  'upsize_max_cap',
]);
const TEXT_COLS = [
  'offer_name',
  'offer_name_display',
  'description',
  'preview_url',
  'currency',
  'logo',
  'lookup_value',
  'tracking_period_mode',
  'flow_type',
  'categories',
  'categories_normalized',
  'countries',
  'tracking_link',
  'commission_tracking',
  'tracking_type',
  'directory_page',
  'banner',
  'source',
  'status',
  'custom_terms',
  'partner_availability',
  'partner_last_sync_state',
] as const;

const BOOL_COLS = [
  'marketplace_store_offer',
  'disabled',
  'extra_store',
  'is_global',
  'is_platform',
] as const;

const JSONB_COLS = [
  'countries_iso',
  'commissions',
  'special_commissions',
  'product_type',
  'competitor_rates',
] as const;

const NULL_DEFAULT_COLS = [
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
  'upsize_special_commission',
  'upsize_max_cap',
  'affiliate_network_id',
  'deeplink_store_id',
] as const;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
  txMode: 'direct' | 'adapter' = 'direct',
): OfferCreateHarness {
  return {
    port: () => new PostgresOfferCreateAdapter(pool, schema),
    transactions: () =>
      txMode === 'direct'
        ? new DirectPgTransactionAdapter(pool)
        : new PostgresTransactionAdapter(pool),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".offers`);
    },
    insert: async (rows) => {
      for (const row of rows) {
        const nullKeys: string[] = [];
        for (const key of [
          'max_cap',
          ...NULL_DEFAULT_COLS,
          ...TEXT_COLS,
          ...BOOL_COLS,
        ]) {
          if (
            Object.prototype.hasOwnProperty.call(row, key) &&
            row[key] === null
          ) {
            nullKeys.push(key);
          }
        }
        const isoOrNull = (v: unknown) =>
          v instanceof Date ? v.toISOString() : v ? String(v) : null;
        await pool.query(
          `INSERT INTO "${schema}".offers (
             id, offer_id, merchant_id, offer_name, offer_name_display,
             description, preview_url, currency, logo, lookup_value,
             validation_terms, payment_terms, tracking_period_mode, flow_type,
             datetime_updated, datetime_created,
             marketplace_store_offer, categories, categories_normalized, countries,
             countries_iso, commissions, special_commissions, tracking_link,
             commission_tracking, tracking_type, directory_page, banner,
             disabled, commission_store, max_cap, extra_store, extra_point,
             product_type, source, status, is_global, is_platform,
             custom_terms, partner_availability, partner_last_sync_state,
             is_require_approval, merchant_domains, competitor_rates,
             stored_null_keys, version, created_at, updated_at
           ) VALUES (
             $1, $2::bigint, $3::bigint, $4, $5,
             $6, $7, $8, $9, $10,
             $11::numeric, $12::numeric, $13, $14,
             $15::timestamptz, $16::timestamptz,
             $17, $18, $19, $20,
             $21::jsonb, $22::jsonb, $23::jsonb, $24,
             $25, $26, $27, $28,
             $29, $30::numeric, $31::numeric, $32, $33::numeric,
             $34::jsonb, $35, $36, $37, $38,
             $39, $40, $41,
             $42::integer, $43::text[], $44::jsonb,
             $45::text[], $46::integer, $47::timestamptz, $48::timestamptz
           )`,
          [
            String(row._id),
            row.offer_id != null ? String(row.offer_id) : null,
            row.merchant_id != null ? String(row.merchant_id) : null,
            (row.offer_name as string) ?? null,
            (row.offer_name_display as string) ?? null,
            (row.description as string) ?? null,
            (row.preview_url as string) ?? null,
            (row.currency as string) ?? null,
            (row.logo as string) ?? null,
            (row.lookup_value as string) ?? null,
            row.validation_terms != null ? String(row.validation_terms) : null,
            row.payment_terms != null ? String(row.payment_terms) : null,
            (row.tracking_period_mode as string) ?? null,
            (row.flow_type as string) ?? null,
            isoOrNull(row.datetime_updated),
            isoOrNull(row.datetime_created),
            typeof row.marketplace_store_offer === 'boolean'
              ? row.marketplace_store_offer
              : null,
            (row.categories as string) ?? null,
            (row.categories_normalized as string) ?? null,
            (row.countries as string) ?? null,
            row.countries_iso !== undefined
              ? JSON.stringify(row.countries_iso)
              : null,
            row.commissions !== undefined
              ? JSON.stringify(row.commissions)
              : null,
            row.special_commissions !== undefined
              ? JSON.stringify(row.special_commissions)
              : null,
            (row.tracking_link as string) ?? null,
            (row.commission_tracking as string) ?? null,
            (row.tracking_type as string) ?? null,
            (row.directory_page as string) ?? null,
            (row.banner as string) ?? null,
            typeof row.disabled === 'boolean' ? row.disabled : null,
            row.commission_store != null ? String(row.commission_store) : null,
            row.max_cap != null ? String(row.max_cap) : null,
            typeof row.extra_store === 'boolean' ? row.extra_store : null,
            row.extra_point != null ? String(row.extra_point) : null,
            row.product_type !== undefined
              ? JSON.stringify(row.product_type)
              : null,
            (row.source as string) ?? null,
            (row.status as string) ?? null,
            typeof row.is_global === 'boolean' ? row.is_global : null,
            typeof row.is_platform === 'boolean' ? row.is_platform : null,
            (row.custom_terms as string) ?? null,
            (row.partner_availability as string) ?? null,
            (row.partner_last_sync_state as string) ?? null,
            row.is_require_approval != null
              ? Math.trunc(Number(row.is_require_approval))
              : null,
            Array.isArray(row.merchant_domains) ? row.merchant_domains : null,
            row.competitor_rates !== undefined
              ? JSON.stringify(row.competitor_rates)
              : null,
            nullKeys.length > 0 ? nullKeys : null,
            typeof row.__v === 'number' ? row.__v : null,
            isoOrNull(row.createdAt),
            isoOrNull(row.updatedAt),
          ],
        );
      }
    },
    stored: async () => {
      const result = await pool.query<Record<string, unknown>>(
        `SELECT id, offer_id::text, merchant_id::text, offer_name, offer_name_display,
                description, preview_url, currency, logo, lookup_value,
                validation_terms::text, payment_terms::text, tracking_period_mode,
                flow_type,
                to_char(datetime_updated AT TIME ZONE 'UTC', ${UTC_FMT}) AS datetime_updated,
                to_char(datetime_created AT TIME ZONE 'UTC', ${UTC_FMT}) AS datetime_created,
                marketplace_store_offer, categories, categories_normalized, countries,
                countries_iso, commissions, special_commissions, tracking_link,
                commission_tracking, tracking_type, directory_page, banner,
                disabled, commission_store::text, max_cap::text, extra_store,
                extra_point::text, product_type, source, status, is_global,
                is_platform, custom_terms, partner_availability,
                partner_last_sync_state, is_require_approval, merchant_domains,
                competitor_rates,
                upsize_start_date, upsize_end_date, upsize_start_time,
                upsize_end_time, upsize_special_commission::text, upsize_max_cap::text,
                affiliate_network_id, deeplink_store_id,
                stored_null_keys, version,
                to_char(created_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS "createdAt",
                to_char(updated_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS "updatedAt"
         FROM "${schema}".offers
         ORDER BY id COLLATE "C" ASC`,
      );
      return result.rows.map((r) => {
        const nullKeys = new Set(
          Array.isArray(r.stored_null_keys)
            ? (r.stored_null_keys as string[])
            : [],
        );
        const out: Record<string, unknown> = { _id: r.id };
        for (const col of [
          ...TEXT_COLS,
          ...BOOL_COLS,
          ...JSONB_COLS,
          ...NULL_DEFAULT_COLS,
          'merchant_domains',
          ...DATE_COLS,
          ...NUM_COLS,
        ]) {
          const val = r[col];
          if (val === null || val === undefined) {
            if (nullKeys.has(col)) out[col] = null;
            continue;
          }
          if (DATE_COLS.has(col)) out[col] = new Date(String(val));
          else if (NUM_COLS.has(col)) out[col] = Number(val);
          else out[col] = val;
        }
        if (r.version !== null && r.version !== undefined) {
          out.__v = Number(r.version);
        }
        return out;
      });
    },
    idOf: (hex) => hex,
    brokenPort: () =>
      new PostgresOfferCreateAdapter(
        pool as unknown as PgConnection,
        brokenSchema,
      ),
    isStoreDownError: (error) =>
      error instanceof Error &&
      (sqlStateOf(error) === '22012' ||
        sqlStateOf(error) === '55000' ||
        sqlStateOf(error) === '42P01'),
    isStoreDuplicate: (error) => isPgUniqueViolation(error),
  };
}

describePostgres('PostgresOfferCreateAdapter on PostgreSQL', () => {
  jest.setTimeout(60_000);
  let server: TestPostgres;
  let pool: Pool;
  const schema = `offer_create_${process.pid}_${Date.now()}`;
  const brokenSchema = `${schema}_broken`;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool();
    await pool.query(`CREATE SCHEMA "${schema}"`);
    await applyAllMigrations(pool, schema);
    await pool.query(`CREATE SCHEMA "${brokenSchema}"`);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".offers AS
       SELECT * FROM "${schema}".offers WHERE (1 / 0) = 0 LIMIT 9223372036854775807`,
    );
  });

  afterAll(async () => {
    await pool
      ?.query(`DROP SCHEMA IF EXISTS "${brokenSchema}" CASCADE`)
      .catch(() => undefined);
    await pool
      ?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
      .catch(() => undefined);
    await server?.stop();
  });

  describeOfferCreatePortContract('PostgreSQL (DirectPg)', () =>
    harness(pool, schema, brokenSchema, 'direct'),
  );

  describeOfferCreatePortContract(
    'PostgreSQL (PostgresTransactionAdapter)',
    () => harness(pool, schema, brokenSchema, 'adapter'),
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

    describeOfferCreatePortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema, 'direct'),
    );
  });
});
