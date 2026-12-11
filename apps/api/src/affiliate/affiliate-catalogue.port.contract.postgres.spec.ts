import { Types, type ClientSession } from 'mongoose';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAffiliateCataloguePortContract,
  type AffiliateCatalogueContractHarness,
} from './affiliate-catalogue.port.contract';
import { PostgresAffiliateCatalogueAdapter } from './affiliate-catalogue.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[affiliate-catalogue postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

class RollbackSentinel extends Error {
  constructor() {
    super('contract rollback');
  }
}

const HEX_ID = /^[0-9a-f]{24}$/i;

function utcCol(col: string, alias = col) {
  return pgRaw(
    `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${alias}`,
  );
}

function asIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function toHexOrNull(value: unknown): string | null {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && HEX_ID.test(value)) {
    return value.toLowerCase();
  }
  return null;
}

function numOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

function decOrNull(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'string' && value.length > 0) return value;
  return null;
}

function serializeJson(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(serializeJson);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        serializeJson(v),
      ]),
    );
  }
  return value;
}

function reviveHeld(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const out = { ...(raw as Record<string, unknown>) };
  for (const field of ['since', 'entry_at', 'reported_at'] as const) {
    const val = out[field];
    if (typeof val === 'string') {
      const d = new Date(val);
      if (!Number.isNaN(d.getTime())) out[field] = d;
    }
  }
  return out;
}

function mapRawOffer(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id as string),
  };
  const bigintKeys = new Set([
    'offer_id',
    'merchant_id',
    'provider_offer_id',
    'provider_merchant_id',
    'tracking_hop_remap_previous_offer_id',
    'tracking_hop_remap_next_offer_id',
  ]);
  const decimalKeys = new Set([
    'commission_store',
    'max_cap',
    'upsize_special_commission',
    'upsize_max_cap',
  ]);
  const dateKeys = new Set([
    'partner_last_synced_at',
    'partner_hidden_at',
    'tracking_hop_probed_at',
    'tracking_liveness_applied_at',
    'mint_circuit_last_failure_at',
    'reviewed_at',
  ]);

  for (const [k, v] of Object.entries(row)) {
    if (k === 'id' || v === null || v === undefined) continue;
    if (k === 'brand_id') {
      out.brand_id = new Types.ObjectId(v as string);
    } else if (k === 'partner_currency_held') {
      out.partner_currency_held = reviveHeld(v);
    } else if (bigintKeys.has(k) || decimalKeys.has(k)) {
      const n = Number(v);
      if (Number.isFinite(n)) out[k] = n;
    } else if (dateKeys.has(k)) {
      out[k] = new Date(v as string);
    } else if (k === 'created_at') {
      out.createdAt = new Date(v as string);
    } else if (k === 'updated_at') {
      out.updatedAt = new Date(v as string);
    } else {
      out[k] = v;
    }
  }
  return out;
}

const OFFER_SELECT_SQL = pgSql`
  id,
  offer_id::text AS offer_id,
  merchant_id::text AS merchant_id,
  provider_offer_id::text AS provider_offer_id,
  provider_merchant_id::text AS provider_merchant_id,
  source, sync_mode, brand_id, offer_name, offer_name_display,
  description, preview_url, merchant_domains, shop_now_url, tracking_link,
  currency, cap_currency,
  max_cap::text AS max_cap,
  upsize_max_cap::text AS upsize_max_cap,
  commission_store::text AS commission_store,
  upsize_special_commission::text AS upsize_special_commission,
  commissions, product_type, upsize_product_types,
  partner_currency_held, countries, countries_iso, is_global,
  status, disabled, cashback_allowed, partner_availability,
  fee_mode,
  ${utcCol('partner_last_synced_at')},
  partner_last_sync_state, partner_last_sync_error,
  partner_hidden_reason,
  ${utcCol('partner_hidden_at')},
  partner_hidden_by_type, partner_hidden_by_id, partner_hidden_by_label,
  partner_hidden_was_live,
  consecutive_mint_failures,
  ${utcCol('mint_circuit_last_failure_at')},
  tracking_hop_class,
  ${utcCol('tracking_hop_probed_at')},
  tracking_hop_status, tracking_hop_host, tracking_hop_error,
  tracking_hop_remap_previous_offer_id::text AS tracking_hop_remap_previous_offer_id,
  tracking_hop_remap_next_offer_id::text AS tracking_hop_remap_next_offer_id,
  tracking_liveness_applied_by_type, tracking_liveness_applied_by_id,
  tracking_liveness_applied_by_label,
  ${utcCol('tracking_liveness_applied_at')},
  tracking_liveness_skip_auto_hide,
  ${utcCol('reviewed_at')},
  ${utcCol('created_at')},
  ${utcCol('updated_at')}
`;

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): AffiliateCatalogueContractHarness {
  const offersTable = pgTable('offers', schema);
  const brandsTable = pgTable('brands', schema);
  const baselinesTable = pgTable('partner_feed_baselines', schema);
  const feeRatesTable = pgTable('fee_rates', schema);
  const poolExecutor = toPgPoolExecutor(pool);
  const txAdapter = new DirectPgTransactionAdapter(pool);

  const execFor = (session?: ClientSession): PgQueryExecutor =>
    session
      ? postgresExecutorOf(session as unknown as TransactionToken)
      : poolExecutor;

  return {
    port: () => new PostgresAffiliateCatalogueAdapter(pool, schema, true),
    broken: () =>
      new PostgresAffiliateCatalogueAdapter(pool, brokenSchema, true),
    noFeeStructure: () =>
      new PostgresAffiliateCatalogueAdapter(pool, schema, false),
    supportsDuplicateSourceOfferId: () => false,
    supportsNullSourceDistinction: () => false,
    supportsNonHexBrandId: () => false,
    supportsDuplicateBrandSlug: () => false,
    omitSqlNullOfferKeys: () => true,
    transactions: () => true,
    abortedTransaction: async (work) => {
      try {
        await txAdapter.run(async (tx) => {
          await work(tx as unknown as ClientSession);
          throw new RollbackSentinel();
        });
      } catch (error) {
        if (!(error instanceof RollbackSentinel)) throw error;
      }
    },
    reset: async () => {
      await poolExecutor.execute(
        pgSql`TRUNCATE TABLE ${offersTable}, ${brandsTable}, ${baselinesTable}, ${feeRatesTable} RESTART IDENTITY`,
      );
    },
    seedOffer: async (doc) => {
      await poolExecutor.execute(pgSql`
        INSERT INTO ${offersTable} (
          id, offer_id, merchant_id, provider_offer_id, provider_merchant_id,
          source, sync_mode, brand_id, offer_name, offer_name_display,
          description, preview_url, merchant_domains, shop_now_url, tracking_link,
          currency, cap_currency, max_cap, upsize_max_cap, commission_store,
          upsize_special_commission, commissions, product_type,
          upsize_product_types, partner_currency_held,
          countries, countries_iso, is_global, status, disabled,
          cashback_allowed, partner_availability, fee_mode,
          partner_last_synced_at, partner_last_sync_state, partner_last_sync_error,
          partner_hidden_reason, partner_hidden_at, partner_hidden_by_type,
          partner_hidden_by_id, partner_hidden_by_label, partner_hidden_was_live,
          consecutive_mint_failures, mint_circuit_last_failure_at,
          tracking_hop_class, tracking_hop_probed_at, tracking_hop_status,
          tracking_hop_host, tracking_hop_error,
          tracking_hop_remap_previous_offer_id, tracking_hop_remap_next_offer_id,
          tracking_liveness_applied_by_type, tracking_liveness_applied_by_id,
          tracking_liveness_applied_by_label, tracking_liveness_applied_at,
          tracking_liveness_skip_auto_hide, reviewed_at
        ) VALUES (
          ${toHexOrNull(doc._id)},
          ${numOrNull(doc.offer_id)},
          ${numOrNull(doc.merchant_id)},
          ${numOrNull(doc.provider_offer_id)},
          ${numOrNull(doc.provider_merchant_id)},
          ${(doc.source as string | null | undefined) ?? null},
          ${(doc.sync_mode as string | null | undefined) ?? null},
          ${toHexOrNull(doc.brand_id)},
          ${(doc.offer_name as string | null | undefined) ?? null},
          ${(doc.offer_name_display as string | null | undefined) ?? null},
          ${(doc.description as string | null | undefined) ?? null},
          ${(doc.preview_url as string | null | undefined) ?? null},
          ${Array.isArray(doc.merchant_domains) ? doc.merchant_domains.map(String) : null}::text[],
          ${(doc.shop_now_url as string | null | undefined) ?? null},
          ${(doc.tracking_link as string | null | undefined) ?? null},
          ${(doc.currency as string | null | undefined) ?? null},
          ${(doc.cap_currency as string | null | undefined) ?? null},
          ${decOrNull(doc.max_cap)}::numeric,
          ${decOrNull(doc.upsize_max_cap)}::numeric,
          ${decOrNull(doc.commission_store)}::numeric,
          ${decOrNull(doc.upsize_special_commission)}::numeric,
          ${doc.commissions !== undefined ? JSON.stringify(serializeJson(doc.commissions)) : null}::jsonb,
          ${doc.product_type !== undefined ? JSON.stringify(serializeJson(doc.product_type)) : null}::jsonb,
          ${doc.upsize_product_types !== undefined ? JSON.stringify(serializeJson(doc.upsize_product_types)) : null}::jsonb,
          ${doc.partner_currency_held !== undefined ? JSON.stringify(serializeJson(doc.partner_currency_held)) : null}::jsonb,
          ${(doc.countries as string | null | undefined) ?? null},
          ${doc.countries_iso !== undefined ? JSON.stringify(serializeJson(doc.countries_iso)) : null}::jsonb,
          ${typeof doc.is_global === 'boolean' ? doc.is_global : null},
          ${(doc.status as string | null | undefined) ?? null},
          ${typeof doc.disabled === 'boolean' ? doc.disabled : null},
          ${typeof doc.cashback_allowed === 'boolean' ? doc.cashback_allowed : null},
          ${(doc.partner_availability as string | null | undefined) ?? null},
          ${(doc.fee_mode as string | null | undefined) ?? null},
          ${asIso(doc.partner_last_synced_at)}::timestamptz,
          ${(doc.partner_last_sync_state as string | null | undefined) ?? null},
          ${(doc.partner_last_sync_error as string | null | undefined) ?? null},
          ${(doc.partner_hidden_reason as string | null | undefined) ?? null},
          ${asIso(doc.partner_hidden_at)}::timestamptz,
          ${(doc.partner_hidden_by_type as string | null | undefined) ?? null},
          ${(doc.partner_hidden_by_id as string | null | undefined) ?? null},
          ${(doc.partner_hidden_by_label as string | null | undefined) ?? null},
          ${typeof doc.partner_hidden_was_live === 'boolean' ? doc.partner_hidden_was_live : null},
          ${numOrNull(doc.consecutive_mint_failures)},
          ${asIso(doc.mint_circuit_last_failure_at)}::timestamptz,
          ${(doc.tracking_hop_class as string | null | undefined) ?? null},
          ${asIso(doc.tracking_hop_probed_at)}::timestamptz,
          ${numOrNull(doc.tracking_hop_status)},
          ${(doc.tracking_hop_host as string | null | undefined) ?? null},
          ${(doc.tracking_hop_error as string | null | undefined) ?? null},
          ${numOrNull(doc.tracking_hop_remap_previous_offer_id)},
          ${numOrNull(doc.tracking_hop_remap_next_offer_id)},
          ${(doc.tracking_liveness_applied_by_type as string | null | undefined) ?? null},
          ${(doc.tracking_liveness_applied_by_id as string | null | undefined) ?? null},
          ${(doc.tracking_liveness_applied_by_label as string | null | undefined) ?? null},
          ${asIso(doc.tracking_liveness_applied_at)}::timestamptz,
          ${typeof doc.tracking_liveness_skip_auto_hide === 'boolean' ? doc.tracking_liveness_skip_auto_hide : null},
          ${asIso(doc.reviewed_at)}::timestamptz
        )
      `);
    },
    seedBaseline: async (doc) => {
      await poolExecutor.execute(pgSql`
        INSERT INTO ${baselinesTable} (
          id, last_good_count, last_good_at,
          last_refused_count, last_refused_at, last_refused_why
        ) VALUES (
          ${String(doc._id)},
          ${numOrNull(doc.last_good_count)},
          ${asIso(doc.last_good_at)}::timestamptz,
          ${numOrNull(doc.last_refused_count)},
          ${asIso(doc.last_refused_at)}::timestamptz,
          ${(doc.last_refused_why as string | null | undefined) ?? null}
        )
      `);
    },
    seedBrand: async (doc) => {
      await poolExecutor.execute(pgSql`
        INSERT INTO ${brandsTable} (
          id, brand_name, brand_slug, disabled,
          logo, logo_asset, logo_circle, logo_circle_asset,
          banner, banner_asset, main_links
        ) VALUES (
          ${toHexOrNull(doc._id)},
          ${(doc.brand_name as string | null | undefined) ?? null},
          ${(doc.brand_slug as string | null | undefined) ?? null},
          ${typeof doc.disabled === 'boolean' ? doc.disabled : null},
          ${(doc.logo as string | null | undefined) ?? null},
          ${doc.logo_asset !== undefined ? JSON.stringify(serializeJson(doc.logo_asset)) : null}::jsonb,
          ${(doc.logo_circle as string | null | undefined) ?? null},
          ${doc.logo_circle_asset !== undefined ? JSON.stringify(serializeJson(doc.logo_circle_asset)) : null}::jsonb,
          ${(doc.banner as string | null | undefined) ?? null},
          ${doc.banner_asset !== undefined ? JSON.stringify(serializeJson(doc.banner_asset)) : null}::jsonb,
          ${doc.main_links !== undefined ? JSON.stringify(serializeJson(doc.main_links)) : null}::jsonb
        )
      `);
    },
    seedFee: async (doc) => {
      const sys = numOrNull(doc.system);
      await poolExecutor.execute(pgSql`
        INSERT INTO ${feeRatesTable} (
          id, system, system_stored, system_kind
        ) VALUES (
          ${toHexOrNull(doc._id)},
          ${sys !== null ? String(sys) : null}::numeric,
          ${sys !== null ? true : null},
          ${sys !== null ? 'number' : null}
        )
      `);
    },
    patchOffer: async (id, patch, session) => {
      const parts: PgSqlFragment[] = [];
      for (const [k, v] of Object.entries(patch)) {
        if (k === 'partner_availability') {
          parts.push(
            pgSql`partner_availability = ${(v as string | null) ?? null}`,
          );
        } else if (k === 'disabled') {
          parts.push(pgSql`disabled = ${Boolean(v)}`);
        } else {
          throw new Error(`Unsupported patchOffer key in PG spec: ${k}`);
        }
      }
      await execFor(session).execute(pgSql`
        UPDATE ${offersTable}
        SET ${pgJoin(parts, ', ')}
        WHERE id = ${id.toHexString()}
      `);
    },
    offers: async (session) => {
      const rows = await execFor(session).query<Record<string, unknown>>(pgSql`
        SELECT ${OFFER_SELECT_SQL}
        FROM ${offersTable}
      `);
      return rows.map(mapRawOffer);
    },
    baselines: async () => {
      const rows = await poolExecutor.query<Record<string, unknown>>(pgSql`
        SELECT id, last_good_count, ${utcCol('last_good_at')},
               last_refused_count, ${utcCol('last_refused_at')},
               last_refused_why,
               ${utcCol('created_at')}, ${utcCol('updated_at')}
        FROM ${baselinesTable}
      `);
      return rows.map((row) => {
        const out: Record<string, unknown> = { _id: row.id };
        if (row.last_good_count !== null) {
          out.last_good_count = row.last_good_count;
        }
        if (row.last_good_at !== null) {
          out.last_good_at = new Date(row.last_good_at as string);
        }
        if (row.last_refused_count !== null) {
          out.last_refused_count = row.last_refused_count;
        }
        if (row.last_refused_at !== null) {
          out.last_refused_at = new Date(row.last_refused_at as string);
        }
        if (row.last_refused_why !== null) {
          out.last_refused_why = row.last_refused_why;
        }
        if (row.created_at !== null) {
          out.createdAt = new Date(row.created_at as string);
        }
        if (row.updated_at !== null) {
          out.updatedAt = new Date(row.updated_at as string);
        }
        return out;
      });
    },
  };
}

describePostgres('PostgresAffiliateCatalogueAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('affcat');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    // Create failing views matching every table PostgresAffiliateCatalogueAdapter queries.
    await pool.query(`
      CREATE VIEW "${brokenSchema}".partner_feed_baselines AS
      SELECT (1 / 0)::text AS id,
             0::double precision AS last_good_count,
             now() AS last_good_at,
             0::double precision AS last_refused_count,
             now() AS last_refused_at,
             ''::text AS last_refused_why,
             now() AS created_at,
             now() AS updated_at
      WHERE (1 / 0) = 1
    `);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".fee_rates AS
      SELECT 0::bigint AS row_id,
             (1 / 0)::text AS id,
             0::numeric AS system
      WHERE (1 / 0) = 1
    `);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".brands AS
      SELECT (1 / 0)::text AS id,
             false AS disabled,
             ''::text AS logo,
             '{}'::jsonb AS logo_asset,
             ''::text AS logo_circle,
             '{}'::jsonb AS logo_circle_asset,
             ''::text AS banner,
             '{}'::jsonb AS banner_asset,
             '[]'::jsonb AS main_links
      WHERE (1 / 0) = 1
    `);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".offers AS
      SELECT (1 / 0)::text AS id,
             0::bigint AS offer_id,
             0::bigint AS merchant_id,
             ''::text AS offer_name,
             ''::text AS description,
             ''::text AS preview_url,
             ARRAY[]::text[] AS merchant_domains,
             ''::text AS shop_now_url,
             false AS allows_deep_linking,
             0::integer AS is_require_approval,
             ''::text AS currency,
             ''::text AS cap_currency,
             ''::text AS logo,
             '{}'::jsonb AS logo_asset,
             ''::text AS lookup_value,
             0::numeric AS validation_terms,
             0::numeric AS payment_terms,
             ''::text AS tracking_period_mode,
             ''::text AS tracking_mode,
             ''::text AS confirm_mode,
             0::numeric AS tracking_days,
             0::numeric AS confirm_days,
             ''::text AS flow_type,
             ''::text AS tracking_subtitle,
             ''::text AS confirm_subtitle,
             now() AS datetime_updated,
             now() AS datetime_created,
             false AS marketplace_store_offer,
             ''::text AS categories,
             ''::text AS categories_normalized,
             ''::text AS countries,
             '[]'::jsonb AS countries_iso,
             '[]'::jsonb AS commissions,
             '[]'::jsonb AS special_commissions,
             ''::text AS tracking_link,
             0::bigint AS provider_offer_id,
             0::bigint AS provider_merchant_id,
             0::bigint AS manual_policy_reserved_by_offer_id,
             ''::text AS commission_tracking,
             ''::text AS tracking_type,
             ''::text AS directory_page,
             ''::text AS logo_desktop,
             ''::text AS logo_mobile,
             ''::text AS offer_name_display,
             ''::text AS brand_color,
             ''::text AS banner,
             '{}'::jsonb AS banner_asset,
             ''::text AS logo_circle,
             false AS disabled,
             0::numeric AS commission_store,
             ''::text AS fee_mode,
             '{}'::jsonb AS competitor_rates,
             0::numeric AS max_cap,
             ''::text AS banner_mobile,
             ''::text AS "type",
             false AS extra_store,
             0::integer AS extra_store_sort,
             0::numeric AS extra_point,
             '{}'::jsonb AS product_type,
             false AS all_product_types,
             ''::text AS upsize_start_date,
             ''::text AS upsize_end_date,
             ''::text AS upsize_start_time,
             ''::text AS upsize_end_time,
             0::numeric AS upsize_special_commission,
             0::numeric AS upsize_max_cap,
             '{}'::jsonb AS partner_currency_held,
             false AS upsize_all_product_types,
             '{}'::jsonb AS upsize_product_types,
             ''::text AS source,
             ''::text AS sync_mode,
             ''::text AS provider_external_id,
             ''::text AS partner_display_name,
             ''::text AS partner_description,
             ''::text AS partner_availability,
             now() AS partner_last_synced_at,
             ''::text AS partner_last_sync_state,
             ''::text AS partner_last_sync_error,
             ''::text AS partner_hidden_reason,
             now() AS partner_hidden_at,
             ''::text AS partner_hidden_by_type,
             ''::text AS partner_hidden_by_id,
             ''::text AS partner_hidden_by_label,
             false AS partner_hidden_was_live,
             ''::text AS tracking_hop_class,
             now() AS tracking_hop_probed_at,
             0::integer AS tracking_hop_status,
             ''::text AS tracking_hop_host,
             ''::text AS tracking_hop_error,
             0::bigint AS tracking_hop_remap_previous_offer_id,
             0::bigint AS tracking_hop_remap_next_offer_id,
             now() AS tracking_relinked_at,
             0::bigint AS tracking_relink_from_offer_id,
             0::bigint AS tracking_relink_to_offer_id,
             ''::text AS tracking_liveness_applied_by_type,
             ''::text AS tracking_liveness_applied_by_id,
             ''::text AS tracking_liveness_applied_by_label,
             now() AS tracking_liveness_applied_at,
             ''::text AS tracking_liveness_unhide_override_reason,
             false AS tracking_liveness_skip_auto_hide,
             true AS cashback_allowed,
             0::integer AS consecutive_mint_failures,
             now() AS mint_circuit_last_failure_at,
             now() AS mint_circuit_updated_at,
             ''::text AS affiliate_network_id,
             ''::text AS deeplink_store_id,
             ''::text AS status,
             ''::text AS reviewed_by,
             now() AS reviewed_at,
             ''::text AS rejection_reason,
             now() AS ops_alerted_at,
             ''::text AS brand_id,
             false AS is_global,
             false AS is_platform,
             ''::text AS default_country,
             ''::text AS policy_category_id,
             ''::text AS custom_terms,
             ''::text AS note_to_user,
             ''::text AS app_deeplink,
             '[]'::jsonb AS offer_display_tags,
             now() AS created_at,
             now() AS updated_at
      WHERE (1 / 0) = 1
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAffiliateCataloguePortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  describe('PostgreSQL-specific guards and unique-index parity', () => {
    const oid = (n: number) =>
      new Types.ObjectId(n.toString(16).padStart(24, '0'));

    it('refuses a schema name outside [a-z_][a-z0-9_]*', () => {
      expect(
        () => new PostgresAffiliateCatalogueAdapter({} as Pool, 'bad"; DROP'),
      ).toThrow(/schema name/);
    });

    it('findLiveMintTarget refuses each non-live predicate individually across isolated seeds', async () => {
      const h = harness(pool, schema, brokenSchema);
      const base = {
        _id: oid(0x9a01),
        source: 'optimise',
        offer_id: 501,
        merchant_id: 9,
        offer_name: 'Target',
        preview_url: 'https://shop.example',
        tracking_link: 'https://track.example/501',
        merchant_domains: ['shop.example'],
        shop_now_url: 'https://shop.example/now',
        status: 'approved',
        disabled: false,
      };
      const nonLiveVariants = [
        { source: 'involve' },
        { merchant_id: 8 },
        { offer_id: 502 },
        { disabled: true },
        { status: 'pending_review' },
        { status: 'rejected' },
        { partner_availability: 'unavailable' },
        { cashback_allowed: false },
      ];
      for (const variant of nonLiveVariants) {
        await h.reset();
        await h.seedOffer({ ...base, ...variant });
        await expect(
          h.port().findLiveMintTarget({
            source: 'optimise',
            offerId: 501,
            merchantId: 9,
          }),
        ).resolves.toBeNull();
      }
      await h.reset();
      await h.seedOffer(base);
      const found = await h.port().findLiveMintTarget({
        source: 'optimise',
        offerId: 501,
        merchantId: 9,
      });
      expect(found?._id).toStrictEqual(base._id);
    });

    it('findBackupPrimary and anyRowRefusesCashback reject every decoy predicate under unique (source, offer_id)', async () => {
      const h = harness(pool, schema, brokenSchema);
      const primaryDecoys = [
        { source: 'involve', offer_id: 701, merchant_id: 9 },
        { source: 'optimise', offer_id: 701, merchant_id: 8 },
        { source: 'optimise', offer_id: 702, merchant_id: 9 },
      ];
      for (const decoy of primaryDecoys) {
        await h.reset();
        await h.seedOffer({ _id: oid(0x9b01), ...decoy });
        await expect(
          h.port().findBackupPrimary({
            source: 'optimise',
            offerId: 701,
            merchantId: 9,
            maxTimeMs: 800,
          }),
        ).resolves.toBeNull();
      }

      const cashbackDecoys = [
        { source: 'involve', offer_id: 801, cashback_allowed: false },
        { source: 'optimise', offer_id: 801, cashback_allowed: true },
        { source: 'optimise', offer_id: 801, cashback_allowed: null },
        { source: 'optimise', offer_id: 801 },
        { source: 'optimise', offer_id: 803, cashback_allowed: false },
      ];
      for (const decoy of cashbackDecoys) {
        await h.reset();
        await h.seedOffer({ _id: oid(0x9b02), ...decoy });
        await expect(
          h.port().anyRowRefusesCashback({
            source: 'optimise',
            programmeIds: [801],
            maxTimeMs: 800,
          }),
        ).resolves.toBe(false);
      }
    });

    it('findWaitingInvolveProgrammes rejects each non-waiting predicate and sorts matched rows by _id', async () => {
      const h = harness(pool, schema, brokenSchema);
      const base = {
        _id: oid(0x9c02),
        source: 'involve',
        sync_mode: 'managed',
        status: 'pending_review',
        disabled: true,
        offer_id: 900,
        brand_id: oid(0x7cb0),
        cashback_allowed: true,
        partner_availability: 'available',
        tracking_link: 'https://track.example/900',
        commission_store: 5,
        product_type: 'percent',
      };
      const nonWaiting = [
        { source: 'optimise' },
        { sync_mode: 'manual' },
        { status: 'approved' },
        { disabled: false },
        { reviewed_at: new Date('2026-10-01T00:00:00.000Z') },
        { offer_id: 999 },
      ];
      for (const variant of nonWaiting) {
        await h.reset();
        await h.seedOffer({ ...base, ...variant });
        await expect(
          h.port().findWaitingInvolveProgrammes([900]),
        ).resolves.toEqual([]);
      }
      await h.reset();
      const second = { ...base, _id: oid(0x9c09), offer_id: 901 };
      const first = { ...base, _id: oid(0x9c08), offer_id: 900 };
      await h.seedOffer(second);
      await h.seedOffer(first);
      const found = await h.port().findWaitingInvolveProgrammes([900, 901]);
      expect(found.map((row) => String(row._id))).toEqual([
        String(first._id),
        String(second._id),
      ]);
    });
  });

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
      if (database) {
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      }
    });

    describeAffiliateCataloguePortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
