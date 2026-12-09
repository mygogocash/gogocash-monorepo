import { Types } from 'mongoose';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { toPgExecutor } from 'src/data-access/postgres/pg-sql';
import {
  PgOffersRepo,
  type NewPgOfferRow,
} from 'src/data-access/postgres/repos/pg-offers.repo';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeCommissionManagementPortContract,
  type CommissionManagementContractHarness,
} from './commission-management.port.contract';
import { PostgresCommissionManagementAdapter } from './commission-management.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[commission-management postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const utcCol = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${col}`;

const STORED_OFFER_COLS = [
  'id',
  'offer_id',
  'merchant_id',
  'offer_name',
  'description',
  'preview_url',
  'merchant_domains',
  'shop_now_url',
  'allows_deep_linking',
  'is_require_approval',
  'currency',
  'cap_currency',
  'logo',
  'logo_asset',
  'lookup_value',
  'validation_terms',
  'payment_terms',
  'tracking_period_mode',
  'tracking_mode',
  'confirm_mode',
  'tracking_days',
  'confirm_days',
  'flow_type',
  'tracking_subtitle',
  'confirm_subtitle',
  utcCol('datetime_updated'),
  utcCol('datetime_created'),
  'marketplace_store_offer',
  'categories',
  'categories_normalized',
  'countries',
  'countries_iso',
  'commissions',
  'special_commissions',
  'tracking_link',
  'provider_offer_id',
  'provider_merchant_id',
  'manual_policy_reserved_by_offer_id',
  'commission_tracking',
  'tracking_type',
  'directory_page',
  'logo_desktop',
  'logo_mobile',
  'offer_name_display',
  'brand_color',
  'banner',
  'banner_asset',
  'logo_circle',
  'disabled',
  'commission_store',
  'fee_mode',
  'competitor_rates',
  'max_cap',
  'banner_mobile',
  '"type"',
  'extra_store',
  'extra_store_sort',
  'extra_point',
  'product_type',
  'all_product_types',
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
  'upsize_special_commission',
  'upsize_max_cap',
  'partner_currency_held',
  'upsize_all_product_types',
  'upsize_product_types',
  'source',
  'sync_mode',
  'provider_external_id',
  'partner_display_name',
  'partner_description',
  'partner_availability',
  utcCol('partner_last_synced_at'),
  'partner_last_sync_state',
  'partner_last_sync_error',
  'partner_hidden_reason',
  utcCol('partner_hidden_at'),
  'partner_hidden_by_type',
  'partner_hidden_by_id',
  'partner_hidden_by_label',
  'partner_hidden_was_live',
  'tracking_hop_class',
  utcCol('tracking_hop_probed_at'),
  'tracking_hop_status',
  'tracking_hop_host',
  'tracking_hop_error',
  'tracking_hop_remap_previous_offer_id',
  'tracking_hop_remap_next_offer_id',
  utcCol('tracking_relinked_at'),
  'tracking_relink_from_offer_id',
  'tracking_relink_to_offer_id',
  'tracking_liveness_applied_by_type',
  'tracking_liveness_applied_by_id',
  'tracking_liveness_applied_by_label',
  utcCol('tracking_liveness_applied_at'),
  'tracking_liveness_unhide_override_reason',
  'tracking_liveness_skip_auto_hide',
  'cashback_allowed',
  'consecutive_mint_failures',
  utcCol('mint_circuit_last_failure_at'),
  utcCol('mint_circuit_updated_at'),
  'affiliate_network_id',
  'deeplink_store_id',
  'status',
  'reviewed_by',
  utcCol('reviewed_at'),
  'rejection_reason',
  utcCol('ops_alerted_at'),
  'brand_id',
  'is_global',
  'is_platform',
  'default_country',
  'policy_category_id',
  'custom_terms',
  'note_to_user',
  'app_deeplink',
  'offer_display_tags',
  utcCol('created_at'),
  utcCol('updated_at'),
].join(', ');

const NUMERIC_FIELDS = new Set([
  'offer_id',
  'merchant_id',
  'validation_terms',
  'payment_terms',
  'tracking_days',
  'confirm_days',
  'provider_offer_id',
  'provider_merchant_id',
  'manual_policy_reserved_by_offer_id',
  'commission_store',
  'max_cap',
  'extra_point',
  'upsize_special_commission',
  'upsize_max_cap',
  'tracking_hop_remap_previous_offer_id',
  'tracking_hop_remap_next_offer_id',
  'tracking_relink_from_offer_id',
  'tracking_relink_to_offer_id',
]);

const TIMESTAMP_FIELDS = new Map<string, string>([
  ['datetime_updated', 'datetime_updated'],
  ['datetime_created', 'datetime_created'],
  ['partner_last_synced_at', 'partner_last_synced_at'],
  ['partner_hidden_at', 'partner_hidden_at'],
  ['tracking_hop_probed_at', 'tracking_hop_probed_at'],
  ['tracking_relinked_at', 'tracking_relinked_at'],
  ['tracking_liveness_applied_at', 'tracking_liveness_applied_at'],
  ['mint_circuit_last_failure_at', 'mint_circuit_last_failure_at'],
  ['mint_circuit_updated_at', 'mint_circuit_updated_at'],
  ['reviewed_at', 'reviewed_at'],
  ['ops_alerted_at', 'ops_alerted_at'],
  ['created_at', 'createdAt'],
  ['updated_at', 'updatedAt'],
]);

function hexOf(id: unknown): string {
  return id instanceof Types.ObjectId
    ? id.toHexString()
    : String(id).toLowerCase();
}

function toInsertRow(row: Row): NewPgOfferRow {
  const out: Record<string, unknown> = { id: hexOf(row._id) };
  for (const [k, v] of Object.entries(row)) {
    if (k === '_id' || v === undefined) continue;
    if (k === 'createdAt') out.created_at = v;
    else if (k === 'updatedAt') out.updated_at = v;
    else if (k === 'brand_id' && v !== null) out.brand_id = hexOf(v);
    else out[k] = v;
  }
  return out as NewPgOfferRow;
}

function toStoredRow(raw: Record<string, unknown>): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || v === undefined) continue;
    if (k === 'id') {
      out._id = new Types.ObjectId(String(v));
      continue;
    }
    const ts = TIMESTAMP_FIELDS.get(k);
    if (ts !== undefined) {
      out[ts] = new Date(String(v));
      continue;
    }
    if (NUMERIC_FIELDS.has(k)) {
      out[k] = typeof v === 'number' ? v : Number(v);
      continue;
    }
    out[k] = v;
  }
  return out;
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

describePostgres('CommissionManagementPort on real PostgreSQL', () => {
  let pg: TestPostgres;
  let pool: Pool;
  let nyPool: Pool;
  let schema: string;
  let nySchema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    pg = await startTestPostgres();
    pool = pg.newPool(4);
    schema = await pg.createSchema('main');
    nySchema = await pg.createSchema('ny');
    await applyAllMigrations(pool, schema);
    await applyAllMigrations(pool, nySchema);

    brokenSchema = await pg.createSchema('broken');
    for (const tbl of ['offers', 'fee_rates']) {
      await pool.query(
        `CREATE VIEW "${brokenSchema}"."${tbl}" AS SELECT * FROM "${schema}"."${tbl}" WHERE 1 / 0 = 0`,
      );
    }
  }, 60_000);

  afterAll(async () => {
    await nyPool?.end();
    await pool?.end();
    await pg?.stop();
  });

  function makeHarness(
    activePool: () => Pool,
    activeSchema: () => string,
  ): CommissionManagementContractHarness {
    return {
      port: () =>
        new PostgresCommissionManagementAdapter(activePool(), activeSchema()),
      brokenPort: () =>
        new PostgresCommissionManagementAdapter(activePool(), brokenSchema),
      portWithoutFeeStructure: () =>
        new PostgresCommissionManagementAdapter(activePool(), activeSchema(), {
          feeRatesAvailable: false,
        }),
      async reset() {
        await activePool().query(
          `TRUNCATE TABLE "${activeSchema()}"."offers", "${activeSchema()}"."fee_rates" CASCADE`,
        );
      },
      async storeProgrammes(...rows) {
        const repo = new PgOffersRepo(
          toPgExecutor(activePool()),
          activeSchema(),
        );
        for (const row of rows) {
          await repo.insert(toInsertRow(row), null);
        }
      },
      async storeFeeRates(...rows) {
        for (const row of rows) {
          const id = hexOf(row._id);
          const hasSystem = 'system' in row && row.system !== undefined;
          const sysNum =
            hasSystem && typeof row.system === 'number'
              ? String(row.system)
              : null;
          const sysKind =
            hasSystem && row.system === null
              ? 'null'
              : typeof row.system === 'number'
                ? 'number'
                : typeof row.system === 'string'
                  ? 'text'
                  : null;
          const sysRaw = typeof row.system === 'string' ? row.system : null;
          await activePool().query(
            `INSERT INTO "${activeSchema()}"."fee_rates" (
              id, system, system_stored, system_kind, system_raw
            ) VALUES ($1, $2::numeric, $3, $4, $5)`,
            [id, sysNum, hasSystem ? true : null, sysKind, sysRaw],
          );
        }
      },
      async storedProgramme(id: Types.ObjectId) {
        const res = await activePool().query<Record<string, unknown>>(
          `SELECT ${STORED_OFFER_COLS} FROM "${activeSchema()}"."offers" WHERE id = $1 LIMIT 1`,
          [id.toHexString()],
        );
        return res.rows[0] ? toStoredRow(res.rows[0]) : null;
      },
    };
  }

  describeCommissionManagementPortContract(
    'PostgresCommissionManagementAdapter (UTC)',
    () =>
      makeHarness(
        () => pool,
        () => schema,
      ),
  );

  describeZones('with America/New_York TimeZone', () => {
    beforeAll(async () => {
      await pool.query(
        `ALTER DATABASE postgres SET TimeZone = 'America/New_York'`,
      );
      nyPool = pg.newPool(4);
    });

    afterAll(async () => {
      await pool.query(`ALTER DATABASE postgres RESET TimeZone`);
    });

    describeCommissionManagementPortContract(
      'PostgresCommissionManagementAdapter (America/New_York)',
      () =>
        makeHarness(
          () => nyPool,
          () => nySchema,
        ),
    );
  });
});
