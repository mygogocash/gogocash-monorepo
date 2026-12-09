import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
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
  describeOfferDeletePortContract,
  type OfferDeleteCollection,
  type OfferDeleteHarness,
} from './offer-delete.port.contract';
import { PostgresOfferDeleteAdapter } from './offer-delete.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[offer-delete postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const HEX_24 = /^[0-9a-f]{24}$/i;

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
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS ${qSchema};
    CREATE VIEW ${qSchema}.offers AS
    SELECT (1 / 0)::text AS id,
           NULL::bigint AS offer_id, NULL::text AS offer_id_kind, NULL::jsonb AS offer_id_raw,
           NULL::bigint AS merchant_id, NULL::text AS offer_name,
           NULL::text AS description, NULL::text AS preview_url,
           NULL::text[] AS merchant_domains, NULL::text AS shop_now_url,
           NULL::boolean AS allows_deep_linking, NULL::integer AS is_require_approval,
           NULL::text AS currency, NULL::text AS cap_currency,
           NULL::text AS logo, NULL::jsonb AS logo_asset, NULL::text AS lookup_value,
           NULL::numeric AS validation_terms, NULL::numeric AS payment_terms,
           NULL::text AS tracking_period_mode, NULL::text AS tracking_mode,
           NULL::text AS confirm_mode, NULL::numeric AS tracking_days,
           NULL::numeric AS confirm_days, NULL::text AS flow_type,
           NULL::text AS tracking_subtitle, NULL::text AS confirm_subtitle,
           NULL::timestamptz AS datetime_updated, NULL::timestamptz AS datetime_created,
           NULL::boolean AS marketplace_store_offer, NULL::text AS categories,
           NULL::text AS categories_normalized,
           NULL::text AS countries, NULL::text AS countries_kind, NULL::jsonb AS countries_raw,
           NULL::jsonb AS countries_iso, NULL::jsonb AS commissions,
           NULL::jsonb AS special_commissions, NULL::text AS tracking_link,
           NULL::bigint AS provider_offer_id, NULL::text AS provider_offer_id_kind, NULL::jsonb AS provider_offer_id_raw,
           NULL::bigint AS provider_merchant_id, NULL::text AS provider_merchant_id_kind, NULL::jsonb AS provider_merchant_id_raw,
           NULL::bigint AS manual_policy_reserved_by_offer_id,
           NULL::text AS commission_tracking, NULL::text AS tracking_type,
           NULL::text AS directory_page, NULL::text AS logo_desktop, NULL::text AS logo_mobile,
           NULL::text AS offer_name_display, NULL::text AS brand_color,
           NULL::text AS banner, NULL::jsonb AS banner_asset, NULL::text AS logo_circle,
           NULL::boolean AS disabled, NULL::text AS disabled_text,
           NULL::numeric AS commission_store, NULL::text AS fee_mode,
           NULL::jsonb AS competitor_rates, NULL::numeric AS max_cap,
           NULL::text AS banner_mobile, NULL::text AS "type",
           NULL::boolean AS extra_store, NULL::integer AS extra_store_sort,
           NULL::numeric AS extra_point, NULL::jsonb AS product_type,
           NULL::boolean AS all_product_types,
           NULL::text AS upsize_start_date, NULL::text AS upsize_end_date,
           NULL::text AS upsize_start_time, NULL::text AS upsize_end_time,
           NULL::numeric AS upsize_special_commission, NULL::numeric AS upsize_max_cap,
           NULL::jsonb AS partner_currency_held, NULL::boolean AS upsize_all_product_types,
           NULL::jsonb AS upsize_product_types,
           NULL::text AS source, NULL::text AS source_kind,
           NULL::text AS sync_mode, NULL::text AS provider_external_id,
           NULL::text AS partner_display_name, NULL::text AS partner_description,
           NULL::text AS partner_availability, NULL::timestamptz AS partner_last_synced_at,
           NULL::text AS partner_last_sync_state, NULL::text AS partner_last_sync_error,
           NULL::text AS partner_hidden_reason, NULL::timestamptz AS partner_hidden_at,
           NULL::text AS partner_hidden_by_type, NULL::text AS partner_hidden_by_id,
           NULL::text AS partner_hidden_by_label, NULL::boolean AS partner_hidden_was_live,
           NULL::text AS tracking_hop_class, NULL::timestamptz AS tracking_hop_probed_at,
           NULL::integer AS tracking_hop_status, NULL::text AS tracking_hop_host,
           NULL::text AS tracking_hop_error,
           NULL::bigint AS tracking_hop_remap_previous_offer_id,
           NULL::bigint AS tracking_hop_remap_next_offer_id,
           NULL::timestamptz AS tracking_relinked_at,
           NULL::bigint AS tracking_relink_from_offer_id,
           NULL::bigint AS tracking_relink_to_offer_id,
           NULL::text AS tracking_liveness_applied_by_type,
           NULL::text AS tracking_liveness_applied_by_id,
           NULL::text AS tracking_liveness_applied_by_label,
           NULL::timestamptz AS tracking_liveness_applied_at,
           NULL::text AS tracking_liveness_unhide_override_reason,
           NULL::boolean AS tracking_liveness_skip_auto_hide,
           NULL::boolean AS cashback_allowed, NULL::integer AS consecutive_mint_failures,
           NULL::timestamptz AS mint_circuit_last_failure_at,
           NULL::timestamptz AS mint_circuit_updated_at,
           NULL::text AS affiliate_network_id, NULL::text AS deeplink_store_id,
           NULL::text AS status, NULL::text AS reviewed_by,
           NULL::timestamptz AS reviewed_at, NULL::text AS rejection_reason,
           NULL::timestamptz AS ops_alerted_at,
           NULL::text AS brand_id, NULL::text AS brand_id_kind, NULL::jsonb AS brand_id_raw,
           NULL::boolean AS is_global, NULL::boolean AS is_platform,
           NULL::text AS default_country, NULL::text AS policy_category_id,
           NULL::text AS custom_terms, NULL::text AS note_to_user,
           NULL::text AS app_deeplink, NULL::jsonb AS offer_display_tags,
           NULL::jsonb AS terms, NULL::jsonb AS extra, NULL::integer AS version,
           NULL::text[] AS stored_null_keys,
           NULL::timestamptz AS created_at, NULL::timestamptz AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.favorite_offers AS
    SELECT (1 / 0)::text AS id, NULL::text AS offer_id,
           'objectid'::text AS offer_id_kind, true AS offer_id_present
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.top_brand_configs AS
    SELECT (1 / 0)::text AS id, 0::bigint AS seq,
           NULL::jsonb AS brands, NULL::jsonb AS brands_desktop, NULL::jsonb AS brands_mobile
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.search_boost_rules AS
    SELECT (1 / 0)::text AS id, ''::text AS offer_id, NULL::jsonb AS extra
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.conversions AS
    SELECT (1 / 0)::text AS id, 0::bigint AS offer_id, NULL::jsonb AS offer_id_raw,
           NULL::text[] AS stored_absent_keys, NULL::text AS source,
           NULL::text AS catalog_offer_source, NULL::bigint AS catalog_offer_id,
           NULL::jsonb AS extra
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.tracking_taps AS
    SELECT (1 / 0)::text AS id, 0::double precision AS offer_id,
           NULL::text AS partner, NULL::jsonb AS extra
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.deeplinks AS
    SELECT (1 / 0)::text AS id, 0::bigint AS offer_id,
           NULL::text AS offer_id_kind, NULL::text AS source
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.mission_orders AS
    SELECT (1 / 0)::text AS id, NULL::text AS offer_id, NULL::text AS offer_id_kind
    WHERE (1 / 0) = 0;
  `);
}

function encodeJsonValue(value: unknown): unknown {
  if (value instanceof Types.ObjectId) {
    return { $oid: value.toHexString() };
  }
  if (Array.isArray(value)) {
    return value.map(encodeJsonValue);
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = encodeJsonValue(v);
    }
    return out;
  }
  return value;
}

function decodeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(decodeJsonValue);
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (
      keys.length === 1 &&
      keys[0] === '$oid' &&
      typeof record.$oid === 'string' &&
      HEX_24.test(record.$oid)
    ) {
      return new Types.ObjectId(record.$oid);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      out[k] = decodeJsonValue(v);
    }
    return out;
  }
  return value;
}

function encodeNumId(val: unknown): {
  num: number | null;
  kind: string | null;
  raw: string | null;
} {
  if (val === undefined) return { num: null, kind: null, raw: null };
  if (val === null) return { num: null, kind: null, raw: null };
  if (typeof val === 'number' && Number.isSafeInteger(val)) {
    return { num: val, kind: 'number', raw: null };
  }
  if (typeof val === 'string') {
    return { num: null, kind: 'raw', raw: JSON.stringify(val) };
  }
  return { num: null, kind: 'raw', raw: JSON.stringify(val) };
}

function harness(
  getPool: () => Pool,
  schema: string,
  brokenSchema: string,
): OfferDeleteHarness {
  const offersTable = pgTable('offers', schema);
  const favoritesTable = pgTable('favorite_offers', schema);
  const topBrandsTable = pgTable('top_brand_configs', schema);
  const boostsTable = pgTable('search_boost_rules', schema);
  const conversionsTable = pgTable('conversions', schema);
  const tapsTable = pgTable('tracking_taps', schema);
  const deeplinksTable = pgTable('deeplinks', schema);
  const claimsTable = pgTable('mission_orders', schema);
  const exec = () => toPgPoolExecutor(getPool());

  let conversionSeq = 0;

  return {
    port: () => new PostgresOfferDeleteAdapter(getPool(), schema),
    brokenPort: () => new PostgresOfferDeleteAdapter(getPool(), brokenSchema),
    transactions: () =>
      new DirectPgTransactionAdapter(getPool(), {
        isolationLevel: 'REPEATABLE READ',
      }),
    idOf: (hex: string) => new Types.ObjectId(hex),
    reset: async () => {
      conversionSeq = 0;
      await exec().execute(
        pgSql`TRUNCATE TABLE ${offersTable}, ${favoritesTable}, ${topBrandsTable}, ${boostsTable}, ${conversionsTable}, ${tapsTable}, ${deeplinksTable}, ${claimsTable} RESTART IDENTITY`,
      );
    },
    insert: async (collection: OfferDeleteCollection, rows) => {
      for (const row of rows) {
        const idHex =
          row._id instanceof Types.ObjectId
            ? row._id.toHexString()
            : String(row._id).toLowerCase();

        if (collection === 'offers') {
          const nullKeys = Object.entries(row)
            .filter(([, v]) => v === null)
            .map(([k]) => k);
          const offerId = encodeNumId(row.offer_id);
          const provOfferId = encodeNumId(row.provider_offer_id);
          const provMerchId = encodeNumId(row.provider_merchant_id);

          const sourceStr = typeof row.source === 'string' ? row.source : null;
          const sourceKind =
            row.source !== undefined &&
            row.source !== null &&
            sourceStr === null
              ? 'raw'
              : null;

          const extra: Record<string, unknown> = {};
          const known = new Set([
            '_id',
            'offer_name',
            'source',
            'offer_id',
            'provider_offer_id',
            'provider_merchant_id',
            'countries_iso',
            'countries',
            'logo_asset',
          ]);
          for (const [k, v] of Object.entries(row)) {
            if (!known.has(k) && v !== undefined) {
              extra[k] = encodeJsonValue(v);
            }
          }

          await exec().execute(pgSql`
            INSERT INTO ${offersTable} (
              id, offer_name, source, source_kind,
              offer_id, offer_id_kind, offer_id_raw,
              provider_offer_id, provider_offer_id_kind, provider_offer_id_raw,
              provider_merchant_id, provider_merchant_id_kind, provider_merchant_id_raw,
              countries_iso, countries, logo_asset, extra, stored_null_keys
            ) VALUES (
              ${idHex},
              ${typeof row.offer_name === 'string' ? row.offer_name : null},
              ${sourceStr},
              ${sourceKind},
              ${offerId.num}::bigint,
              ${offerId.kind},
              ${offerId.raw}::jsonb,
              ${provOfferId.num}::bigint,
              ${provOfferId.kind},
              ${provOfferId.raw}::jsonb,
              ${provMerchId.num}::bigint,
              ${provMerchId.kind},
              ${provMerchId.raw}::jsonb,
              ${row.countries_iso !== undefined && row.countries_iso !== null ? JSON.stringify(row.countries_iso) : null}::jsonb,
              ${typeof row.countries === 'string' ? row.countries : null},
              ${row.logo_asset !== undefined && row.logo_asset !== null ? JSON.stringify(row.logo_asset) : null}::jsonb,
              ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb,
              ${nullKeys.length > 0 ? nullKeys : null}
            )
          `);
        } else if (collection === 'favoriteoffers') {
          const isObj = row.offer_id instanceof Types.ObjectId;
          const offerHex = isObj
            ? (row.offer_id as Types.ObjectId).toHexString()
            : typeof row.offer_id === 'string' && HEX_24.test(row.offer_id)
              ? row.offer_id.toLowerCase()
              : null;
          const offerKind = isObj
            ? 'objectid'
            : typeof row.offer_id === 'string'
              ? 'string'
              : null;

          await exec().execute(pgSql`
            INSERT INTO ${favoritesTable} (
              id, offer_id, offer_id_present, offer_id_kind
            ) VALUES (
              ${idHex},
              ${offerHex},
              ${Object.prototype.hasOwnProperty.call(row, 'offer_id')},
              ${offerKind}
            )
          `);
        } else if (collection === 'topbrandconfigs') {
          await exec().execute(pgSql`
            INSERT INTO ${topBrandsTable} (
              id, brands, brands_desktop, brands_mobile
            ) VALUES (
              ${idHex},
              ${row.brands !== undefined ? JSON.stringify(encodeJsonValue(row.brands)) : null}::jsonb,
              ${row.brandsDesktop !== undefined ? JSON.stringify(encodeJsonValue(row.brandsDesktop)) : null}::jsonb,
              ${row.brandsMobile !== undefined ? JSON.stringify(encodeJsonValue(row.brandsMobile)) : null}::jsonb
            )
          `);
        } else if (collection === 'searchboostrules') {
          const isObj = row.offer_id instanceof Types.ObjectId;
          const offerStr = isObj
            ? (row.offer_id as Types.ObjectId).toHexString()
            : String(row.offer_id);
          const extra = isObj
            ? JSON.stringify({ offer_id_kind: 'objectid' })
            : null;

          await exec().execute(pgSql`
            INSERT INTO ${boostsTable} (
              id, offer_id, keywords, extra
            ) VALUES (
              ${idHex},
              ${offerStr},
              ${Array.isArray(row.keywords) ? (row.keywords as string[]) : null},
              ${extra}::jsonb
            )
          `);
        } else if (collection === 'conversions') {
          conversionSeq += 1;
          const hasOfferId = Object.prototype.hasOwnProperty.call(
            row,
            'offer_id',
          );
          const validOfferInt =
            typeof row.offer_id === 'number' &&
            Number.isSafeInteger(row.offer_id)
              ? row.offer_id
              : null;
          const offerRaw =
            hasOfferId && validOfferInt === null
              ? JSON.stringify(
                  typeof row.offer_id === 'number'
                    ? String(row.offer_id)
                    : row.offer_id,
                )
              : null;
          const absentKeys = hasOfferId ? null : ['offer_id'];

          const validCatalogInt =
            typeof row.catalog_offer_id === 'number' &&
            Number.isSafeInteger(row.catalog_offer_id)
              ? row.catalog_offer_id
              : null;
          const extra =
            row.catalog_offer_id !== undefined && validCatalogInt === null
              ? JSON.stringify({ catalog_offer_id: row.catalog_offer_id })
              : null;

          await exec().execute(pgSql`
            INSERT INTO ${conversionsTable} (
              id, conversion_id, offer_id, offer_id_raw, stored_absent_keys,
              offer_name, merchant_id, source,
              catalog_offer_source, catalog_offer_id,
              conversion_status, datetime_conversion, currency, sale_amount, payout,
              extra
            ) VALUES (
              ${idHex},
              ${conversionSeq}::bigint,
              ${validOfferInt ?? 0}::bigint,
              ${offerRaw}::jsonb,
              ${absentKeys},
              '',
              0::bigint,
              ${typeof row.source === 'string' ? row.source : null},
              ${typeof row.catalog_offer_source === 'string' ? row.catalog_offer_source : null},
              ${validCatalogInt}::bigint,
              'pending',
              NOW(),
              'THB',
              0::numeric,
              0::numeric,
              ${extra}::jsonb
            )
          `);
        } else if (collection === 'tracking_taps') {
          const validTapNum =
            typeof row.offer_id === 'number' && Number.isFinite(row.offer_id)
              ? row.offer_id
              : null;
          const extra =
            row.offer_id !== undefined && validTapNum === null
              ? JSON.stringify({
                  offer_id:
                    typeof row.offer_id === 'number'
                      ? String(row.offer_id)
                      : row.offer_id,
                })
              : null;

          await exec().execute(pgSql`
            INSERT INTO ${tapsTable} (id, offer_id, partner, extra)
            VALUES (
              ${idHex},
              ${validTapNum}::double precision,
              ${typeof row.partner === 'string' ? row.partner : null},
              ${extra}::jsonb
            )
          `);
        } else if (collection === 'deeplinks') {
          const hasOfferId = Object.prototype.hasOwnProperty.call(
            row,
            'offer_id',
          );
          const validNum =
            typeof row.offer_id === 'number' &&
            Number.isSafeInteger(row.offer_id)
              ? row.offer_id
              : null;
          const kind = !hasOfferId
            ? null
            : row.offer_id === null
              ? 'null'
              : validNum !== null
                ? 'number'
                : 'string';
          const textVal = kind === 'string' ? String(row.offer_id) : null;

          const hasSource = Object.prototype.hasOwnProperty.call(row, 'source');
          const sourceKind = !hasSource
            ? null
            : row.source === null
              ? 'null'
              : typeof row.source === 'string'
                ? 'string'
                : 'number';

          await exec().execute(pgSql`
            INSERT INTO ${deeplinksTable} (
              id, offer_id, offer_id_text, offer_id_kind, source, source_kind
            ) VALUES (
              ${idHex},
              ${validNum}::bigint,
              ${textVal},
              ${kind},
              ${typeof row.source === 'string' ? row.source : null},
              ${sourceKind}
            )
          `);
        } else if (collection === 'missionorders') {
          const isObj = row.offer_id instanceof Types.ObjectId;
          const offerStr = isObj
            ? (row.offer_id as Types.ObjectId).toHexString()
            : typeof row.offer_id === 'string'
              ? row.offer_id
              : null;
          const offerKind = isObj
            ? 'objectid'
            : typeof row.offer_id === 'string'
              ? 'string'
              : null;

          await exec().execute(pgSql`
            INSERT INTO ${claimsTable} (
              id, offer_id, offer_id_kind, order_id
            ) VALUES (
              ${idHex},
              ${offerStr},
              ${offerKind},
              ${typeof row.orderId === 'string' ? row.orderId : null}
            )
          `);
        }
      }
    },
    stored: async (collection: OfferDeleteCollection) => {
      if (collection === 'offers') {
        const rows = await exec().query<{ id: string }>(
          pgSql`SELECT id FROM ${offersTable} ORDER BY seq ASC`,
        );
        return rows.map((row) => ({ _id: row.id }));
      }
      if (collection === 'favoriteoffers') {
        const rows = await exec().query<{ id: string }>(
          pgSql`SELECT id FROM ${favoritesTable} ORDER BY seq ASC`,
        );
        return rows.map((row) => ({ _id: row.id }));
      }
      if (collection === 'topbrandconfigs') {
        const rows = await exec().query<{
          id: string;
          brands: unknown;
          brands_desktop: unknown;
          brands_mobile: unknown;
        }>(
          pgSql`SELECT id, brands, brands_desktop, brands_mobile FROM ${topBrandsTable} ORDER BY seq ASC`,
        );
        return rows.map((row) => ({
          _id: row.id,
          ...(row.brands !== null
            ? { brands: decodeJsonValue(row.brands) }
            : {}),
          ...(row.brands_desktop !== null
            ? { brandsDesktop: decodeJsonValue(row.brands_desktop) }
            : {}),
          ...(row.brands_mobile !== null
            ? { brandsMobile: decodeJsonValue(row.brands_mobile) }
            : {}),
        }));
      }
      if (collection === 'searchboostrules') {
        const rows = await exec().query<{ id: string }>(
          pgSql`SELECT id FROM ${boostsTable} ORDER BY id ASC`,
        );
        return rows.map((row) => ({ _id: row.id }));
      }
      return [];
    },
    isStoreDownError: (error) => {
      if (!(error instanceof Error)) return false;
      const code = (error as { code?: unknown }).code;
      return (
        code === '22012' ||
        code === '55000' ||
        code === '42P01' ||
        error.message.startsWith('a statement on the test database failed:')
      );
    },
  };
}

describePostgres(
  'PostgresOfferDeleteAdapter contract on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    const schema = `offer_delete_pg_${process.pid}_${randomBytes(4).toString('hex')}`;
    const brokenSchema = `${schema}_broken`;
    let pg: TestPostgres;
    let pool: Pool;

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool(4);
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      await applyAllMigrations(pool, schema);
      // Contract seeds omit offer_id across offers with the same source,
      // matching Mongo offer-delete.port.contract.mongo.spec.ts (no unique index).
      await pool.query(`DROP INDEX IF EXISTS "${schema}".source_1_offer_id_1`);
      await createBrokenView(pool, brokenSchema);
    });

    afterAll(async () => {
      await pool?.end().catch(() => undefined);
      await pg?.stop().catch(() => undefined);
    });

    describeOfferDeletePortContract('postgres', () =>
      harness(() => pool, schema, brokenSchema),
    );

    describeZones(`in TimeZone=${ZONE}`, () => {
      let tzPool: PgConnection;
      beforeAll(() => {
        tzPool = makeSchemaPool(pool, schema, ZONE);
      });

      it('preserves UTC Date values on findOffer regardless of session TimeZone', async () => {
        const idHex = '0000000000000000646317aa';
        const stamp = new Date('2026-07-04T18:15:30.123Z');
        await pool.query(`TRUNCATE TABLE "${schema}".offers RESTART IDENTITY`);
        await pool.query(
          `INSERT INTO "${schema}".offers (id, offer_name, created_at, updated_at) VALUES ($1, $2, $3::timestamptz, $4::timestamptz)`,
          [idHex, 'TZ Offer', stamp.toISOString(), stamp.toISOString()],
        );

        const adapter = new PostgresOfferDeleteAdapter(tzPool, schema);
        const found = await adapter.findOffer(idHex);
        expect(found).not.toBeNull();
        expect(found!.createdAt).toEqual(stamp);
        expect(found!.updatedAt).toEqual(stamp);
      });
    });
  },
);
