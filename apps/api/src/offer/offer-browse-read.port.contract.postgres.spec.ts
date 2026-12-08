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

import { describeOfferBrowseReadPortContract } from './offer-browse-read.port.contract';
import { PostgresOfferBrowseReadAdapter } from './offer-browse-read.postgres.adapter';

/**
 * The browse read port on PostgreSQL 19, running the shared contract against
 * `0033_offers.sql`, plus TimeZone pins.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[offer-browse-read postgres spec] skipped: ${skipReason}`);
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

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

async function seedOffers(
  pool: Pool,
  schema: string,
  docs: Record<string, unknown>[],
): Promise<void> {
  for (const doc of docs) {
    await pool.query(
      `INSERT INTO "${schema}".offers (
         id, offer_id, merchant_id, source, offer_name, offer_name_display,
         description, preview_url, shop_now_url, currency, lookup_value,
         validation_terms, payment_terms, tracking_period_mode, tracking_mode,
         confirm_mode, tracking_days, confirm_days, flow_type,
         tracking_subtitle, confirm_subtitle, datetime_created,
         categories, countries, countries_iso, commissions,
         commission_tracking, tracking_type, logo, logo_desktop, logo_mobile,
         logo_circle, banner, banner_mobile, logo_asset, banner_asset,
         disabled, commission_store, competitor_rates, max_cap, extra_store,
         extra_point, product_type, all_product_types,
         upsize_start_date, upsize_end_date, upsize_start_time,
         upsize_end_time, upsize_special_commission, upsize_max_cap,
         partner_currency_held, upsize_all_product_types, upsize_product_types,
         partner_description, partner_availability, cashback_allowed,
         consecutive_mint_failures, mint_circuit_last_failure_at,
         reviewed_by, status, brand_id, is_global, is_platform,
         default_country, policy_category_id, custom_terms, note_to_user,
         offer_display_tags, partner_display_name, tracking_link
       ) VALUES (
         $1, $2::bigint, $3::bigint, $4, $5, $6,
         $7, $8, $9, $10, $11,
         $12::numeric, $13::numeric, $14, $15,
         $16, $17::numeric, $18::numeric, $19,
         $20, $21, $22::timestamptz,
         $23, $24, $25::jsonb, $26::jsonb,
         $27, $28, $29, $30, $31,
         $32, $33, $34, $35::jsonb, $36::jsonb,
         $37, $38::numeric, $39::jsonb, $40::numeric, $41,
         $42::numeric, $43::jsonb, $44,
         $45, $46, $47,
         $48, $49::numeric, $50::numeric,
         $51::jsonb, $52, $53::jsonb,
         $54, $55, $56,
         $57, $58::timestamptz,
         $59, $60, $61, $62, $63,
         $64, $65, $66, $67,
         $68::jsonb, $69, $70
       )`,
      [
        oidHex(doc._id),
        numStr(doc.offer_id),
        numStr(doc.merchant_id),
        doc.source ?? null,
        doc.offer_name ?? null,
        doc.offer_name_display ?? null,
        doc.description ?? null,
        doc.preview_url ?? null,
        doc.shop_now_url ?? null,
        doc.currency ?? null,
        doc.lookup_value ?? null,
        numStr(doc.validation_terms),
        numStr(doc.payment_terms),
        doc.tracking_period_mode ?? null,
        doc.tracking_mode ?? null,
        doc.confirm_mode ?? null,
        numStr(doc.tracking_days),
        numStr(doc.confirm_days),
        doc.flow_type ?? null,
        doc.tracking_subtitle ?? null,
        doc.confirm_subtitle ?? null,
        isoOrNull(doc.datetime_created),
        doc.categories ?? null,
        doc.countries ?? null,
        doc.countries_iso === undefined
          ? null
          : JSON.stringify(doc.countries_iso),
        doc.commissions === undefined ? null : JSON.stringify(doc.commissions),
        doc.commission_tracking ?? null,
        doc.tracking_type ?? null,
        doc.logo ?? null,
        doc.logo_desktop ?? null,
        doc.logo_mobile ?? null,
        doc.logo_circle ?? null,
        doc.banner ?? null,
        doc.banner_mobile ?? null,
        doc.logo_asset === undefined ? null : JSON.stringify(doc.logo_asset),
        doc.banner_asset === undefined
          ? null
          : JSON.stringify(doc.banner_asset),
        doc.disabled ?? null,
        numStr(doc.commission_store),
        doc.competitor_rates === undefined
          ? null
          : JSON.stringify(doc.competitor_rates),
        numStr(doc.max_cap),
        doc.extra_store ?? null,
        numStr(doc.extra_point),
        doc.product_type === undefined
          ? null
          : JSON.stringify(doc.product_type),
        doc.all_product_types ?? null,
        doc.upsize_start_date ?? null,
        doc.upsize_end_date ?? null,
        doc.upsize_start_time ?? null,
        doc.upsize_end_time ?? null,
        numStr(doc.upsize_special_commission),
        numStr(doc.upsize_max_cap),
        doc.partner_currency_held === undefined
          ? null
          : JSON.stringify(doc.partner_currency_held),
        doc.upsize_all_product_types ?? null,
        doc.upsize_product_types === undefined
          ? null
          : JSON.stringify(doc.upsize_product_types),
        doc.partner_description ?? null,
        doc.partner_availability ?? null,
        doc.cashback_allowed ?? null,
        doc.consecutive_mint_failures ?? null,
        isoOrNull(doc.mint_circuit_last_failure_at),
        doc.reviewed_by ?? null,
        doc.status ?? null,
        doc.brand_id ?? null,
        doc.is_global ?? null,
        doc.is_platform ?? null,
        doc.default_country ?? null,
        doc.policy_category_id ?? null,
        doc.custom_terms ?? null,
        doc.note_to_user ?? null,
        doc.offer_display_tags === undefined
          ? null
          : JSON.stringify(doc.offer_display_tags),
        doc.partner_display_name ?? null,
        doc.tracking_link ?? null,
      ],
    );
  }
}

async function createBrokenView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".offers AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::bigint AS offer_id,
           (1 / 0)::bigint AS merchant_id,
           (1 / 0)::text AS source,
           (1 / 0)::text AS offer_name,
           (1 / 0)::text AS offer_name_display,
           (1 / 0)::text AS description,
           (1 / 0)::text AS preview_url,
           ARRAY[]::text[] AS merchant_domains,
           (1 / 0)::text AS shop_now_url,
           ((1 / 0) = 0) AS allows_deep_linking,
           0::int AS is_require_approval,
           (1 / 0)::text AS currency,
           (1 / 0)::text AS cap_currency,
           (1 / 0)::text AS logo,
           '{}'::jsonb AS logo_asset,
           (1 / 0)::text AS lookup_value,
           (1 / 0)::numeric AS validation_terms,
           (1 / 0)::numeric AS payment_terms,
           (1 / 0)::text AS tracking_period_mode,
           (1 / 0)::text AS tracking_mode,
           (1 / 0)::text AS confirm_mode,
           (1 / 0)::numeric AS tracking_days,
           (1 / 0)::numeric AS confirm_days,
           (1 / 0)::text AS flow_type,
           (1 / 0)::text AS tracking_subtitle,
           (1 / 0)::text AS confirm_subtitle,
           now() AS datetime_updated,
           now() AS datetime_created,
           ((1 / 0) = 0) AS marketplace_store_offer,
           (1 / 0)::text AS categories,
           (1 / 0)::text AS categories_normalized,
           (1 / 0)::text AS countries,
           NULL::jsonb AS countries_raw,
           '[]'::jsonb AS countries_iso,
           '[]'::jsonb AS commissions,
           '[]'::jsonb AS special_commissions,
           (1 / 0)::text AS tracking_link,
           (1 / 0)::bigint AS provider_offer_id,
           (1 / 0)::bigint AS provider_merchant_id,
           (1 / 0)::bigint AS manual_policy_reserved_by_offer_id,
           (1 / 0)::text AS commission_tracking,
           (1 / 0)::text AS tracking_type,
           (1 / 0)::text AS directory_page,
           (1 / 0)::text AS logo_desktop,
           (1 / 0)::text AS logo_mobile,
           (1 / 0)::text AS brand_color,
           (1 / 0)::text AS banner,
           '{}'::jsonb AS banner_asset,
           (1 / 0)::text AS logo_circle,
           ((1 / 0) = 0) AS disabled,
           (1 / 0)::numeric AS commission_store,
           (1 / 0)::text AS fee_mode,
           '[]'::jsonb AS competitor_rates,
           (1 / 0)::numeric AS max_cap,
           (1 / 0)::text AS banner_mobile,
           (1 / 0)::text AS "type",
           ((1 / 0) = 0) AS extra_store,
           0::int AS extra_store_sort,
           (1 / 0)::numeric AS extra_point,
           '[]'::jsonb AS product_type,
           ((1 / 0) = 0) AS all_product_types,
           (1 / 0)::text AS upsize_start_date,
           (1 / 0)::text AS upsize_end_date,
           (1 / 0)::text AS upsize_start_time,
           (1 / 0)::text AS upsize_end_time,
           (1 / 0)::numeric AS upsize_special_commission,
           (1 / 0)::numeric AS upsize_max_cap,
           '{}'::jsonb AS partner_currency_held,
           ((1 / 0) = 0) AS upsize_all_product_types,
           '[]'::jsonb AS upsize_product_types,
           (1 / 0)::text AS sync_mode,
           (1 / 0)::text AS provider_external_id,
           (1 / 0)::text AS partner_display_name,
           (1 / 0)::text AS partner_description,
           (1 / 0)::text AS partner_availability,
           now() AS partner_last_synced_at,
           (1 / 0)::text AS partner_last_sync_state,
           (1 / 0)::text AS partner_last_sync_error,
           (1 / 0)::text AS partner_hidden_reason,
           now() AS partner_hidden_at,
           (1 / 0)::text AS partner_hidden_by_type,
           (1 / 0)::text AS partner_hidden_by_id,
           (1 / 0)::text AS partner_hidden_by_label,
           ((1 / 0) = 0) AS partner_hidden_was_live,
           (1 / 0)::text AS tracking_hop_class,
           now() AS tracking_hop_probed_at,
           0::int AS tracking_hop_status,
           (1 / 0)::text AS tracking_hop_host,
           (1 / 0)::text AS tracking_hop_error,
           (1 / 0)::bigint AS tracking_hop_remap_previous_offer_id,
           (1 / 0)::bigint AS tracking_hop_remap_next_offer_id,
           now() AS tracking_relinked_at,
           (1 / 0)::bigint AS tracking_relink_from_offer_id,
           (1 / 0)::bigint AS tracking_relink_to_offer_id,
           (1 / 0)::text AS tracking_liveness_applied_by_type,
           (1 / 0)::text AS tracking_liveness_applied_by_id,
           (1 / 0)::text AS tracking_liveness_applied_by_label,
           now() AS tracking_liveness_applied_at,
           (1 / 0)::text AS tracking_liveness_unhide_override_reason,
           ((1 / 0) = 0) AS tracking_liveness_skip_auto_hide,
           ((1 / 0) = 0) AS cashback_allowed,
           0::int AS consecutive_mint_failures,
           now() AS mint_circuit_last_failure_at,
           now() AS mint_circuit_updated_at,
           (1 / 0)::text AS affiliate_network_id,
           (1 / 0)::text AS deeplink_store_id,
           (1 / 0)::text AS status,
           (1 / 0)::text AS reviewed_by,
           now() AS reviewed_at,
           (1 / 0)::text AS rejection_reason,
           now() AS ops_alerted_at,
           (1 / 0)::text AS brand_id,
           ((1 / 0) = 0) AS is_global,
           ((1 / 0) = 0) AS is_platform,
           (1 / 0)::text AS default_country,
           (1 / 0)::text AS policy_category_id,
           (1 / 0)::text AS custom_terms,
           (1 / 0)::text AS note_to_user,
           (1 / 0)::text AS app_deeplink,
           '{}'::jsonb AS offer_display_tags,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0
  `);
}

describe('PostgresOfferBrowseReadAdapter (no server)', () => {
  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const conn = {} as PgConnection;
    expect(() => new PostgresOfferBrowseReadAdapter(conn, 'a"; DROP')).toThrow(
      /schema name/,
    );
  });
});

describePostgres('PostgresOfferBrowseReadAdapter on PostgreSQL 19', () => {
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
    await createBrokenView(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const makeHarness = () => ({
    port: () => new PostgresOfferBrowseReadAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".offers`);
    },
    insertOffers: (docs: Record<string, unknown>[]) =>
      seedOffers(pool, schema, docs),
    idAt: (n: number) => n.toString(16).padStart(24, '0'),
    brokenPort: () => new PostgresOfferBrowseReadAdapter(pool, brokenSchema),
    fillsSchemaDefaults: false,
    omitStringNumericIdProbes: true,
  });

  describeOfferBrowseReadPortContract('PostgreSQL', makeHarness);

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    beforeAll(async () => {
      await pool.query(`ALTER DATABASE postgres SET TimeZone = '${ZONE}'`);
    });

    afterAll(async () => {
      await pool.query(`ALTER DATABASE postgres RESET TimeZone`);
    });

    describeOfferBrowseReadPortContract(`PostgreSQL, ${ZONE}`, makeHarness);
  });
});
