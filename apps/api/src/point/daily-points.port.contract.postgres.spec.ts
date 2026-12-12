import { randomBytes } from 'node:crypto';

import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';
import { legacyPurchasePointKey } from 'src/tasks/legacy-reward-identity';
import { OfferMaxCapIndexMissingError } from 'src/withdraw/conversion-offer-identity.util';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';

import {
  CONVERSION_SELECT_COLUMNS,
  HEX_24_RE,
  coerceDate,
  parsePgNumber,
  rowToConversion,
  rowToReferralPayout,
  rowToWalletAdjustment,
  type PgRow,
} from './daily-points-pg.helpers';
import {
  PgDailyLegacyPurchasePort,
  PostgresDailyPointsAdapter,
} from './daily-points.postgres.adapter';
import {
  describeDailyPointsPortContract,
  type DailyPointsContractHarness,
} from './daily-points.port.contract';
import { referralBonusPayoutKey } from './referral-bonus';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[daily-points postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

/**
 * One fee row field as MongoDB keeps it, in the columns `0034_fee_rates.sql`
 * gives it: a field left out is not stored, a null is a stored null, a number
 * is a number, and anything else is text, kept as its characters with the
 * number left null.
 */
function feeRateField(
  row: Row,
  key: string,
): {
  value: string | null;
  stored: true | null;
  kind: 'number' | 'null' | 'text' | null;
  raw: string | null;
} {
  const value = row[key];
  if (value === undefined) {
    return { value: null, stored: null, kind: null, raw: null };
  }
  if (typeof value === 'number') {
    return { value: String(value), stored: true, kind: 'number', raw: null };
  }
  if (value === null) {
    return { value: null, stored: true, kind: 'null', raw: null };
  }
  return { value: null, stored: true, kind: 'text', raw: String(value) };
}

const TABLES = [
  'conversions',
  'users',
  'fee_rates',
  'referralpayouts',
  'offers',
  'wallet_adjustments',
  'payout_records',
] as const;

let absentConvSeq = -8_000_000;

async function createBrokenDailyPointsViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  const stmts = TABLES.map(
    (name) => `
      CREATE VIEW "${brokenSchema}".${name} AS
      SELECT t.* FROM "${schema}".${name} AS t, (VALUES (0)) AS _v(n)
      WHERE (1 / _v.n) = 1;
    `,
  ).join('\n');
  await pool.query(stmts);
}

const NATIVE_CONVERSION_KEYS = new Set<string>([
  '_id',
  'conversion_id',
  'provider_conversion_id',
  'provider_account',
  'offer_id',
  'catalog_offer_id',
  'catalog_offer_source',
  'catalog_max_cap',
  'catalog_currency',
  'catalog_policy_version',
  'offer_name',
  'market',
  'merchant_id',
  'source',
  'network_account',
  'aff_sub1',
  'aff_sub2',
  'aff_sub3',
  'aff_sub4',
  'aff_sub5',
  'tap_id',
  'tap_occurred_at',
  'tap_partner',
  'tap_flow',
  'tap_client_platform',
  'tap_client_version',
  'user_id',
  'merged_from_user_id',
  'attribution_source',
  'activation_event_id',
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
  'order_number_keys',
  'provider_shop_id',
  'provider_shop_type',
  'provider_same_shop',
  'conversion_status',
  'partner_status',
  'partner_paid_at',
  'partner_approved_at',
  'partner_reversal_open_at',
  'partner_reversal_count',
  'datetime_conversion',
  'upsize_window_matched',
  'upsize_max_cap_snapshot',
  'upsize_snapshot_at',
  'terms_fee_percent',
  'terms_max_cap',
  'terms_member_rate',
  'terms_snapshot_at',
  'locked_cashback',
  'locked_payout',
  'locked_at',
  'affiliate_remarks',
  'rejection_reason_type',
  'currency',
  'sale_amount',
  'payout',
  'base_payout',
  'bonus_payout',
  'original_currency',
  'original_sale_amount',
  'original_payout',
  'original_base_payout',
  'original_bonus_payout',
  'ingest_fx_rate',
  'ingest_fx_at',
  'ingest_fx_pending',
  'ingest_fx_source',
  'ingest_fx_bot_day',
  'ingest_fx_last_good',
  'raw',
  'add_point',
  'flagged',
  'flag_reason',
  'admin_flag_reason',
  'flag_source',
  'admin_flag_reason_flagged',
  'hold_release',
  'hold_keep',
  'programme_cashback_held_at',
  'cap_currency_held_at',
  'lifecycle_transition_version',
  'lifecycle_transition_id',
  'lifecycle_occurred_at',
  'lifecycle_ordering_key',
  'lifecycle_payload_hash',
  'quest_synthetic_reward',
  'reward_idempotency_key',
  'reward_idempotency_effect_hash',
  'reward_idempotency_actor_id',
  'admin_manual_effect_hash',
  'quest_payout_key',
  'referral_bonus_payout_key',
  'referral_bonus_source_conversion_id',
  'referral_bonus_settled_at',
  'referral_bonus_void_reason',
  'referral_bonus_slot_freed_at',
  'referral_bonus_reversal_open_at',
  'referral_bonus_reversal_count',
  'referral_bonus_reversal_final_at',
  'referral_bonus_dispatch_status',
  'referral_bonus_dispatch_outcome',
  'referral_bonus_dispatch_settled_at',
  'referral_bonus_dispatch_attempts',
  'referral_bonus_dispatch_last_error',
  'referral_bonus_dispatch_next_attempt_at',
  'referral_bonus_dispatch_percent',
  'legacy_point_reconciliation_status',
  'legacy_point_reconciliation_version',
  'legacy_point_payout_key',
  'legacy_point_amount',
  'legacy_point_reconciled_at',
  'legacy_point_completed_at',
  'legacy_point_reversal_key',
  'legacy_point_reversed_at',
  'legacy_point_balance_only',
  'purchase_points_held_at',
  'purchase_points_hold_reason',
  'createdAt',
  'updatedAt',
]);

async function seedConversion(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const exec = toPgExecutor(pool);
  const id =
    typeof row._id === 'string' && HEX_24_RE.test(row._id)
      ? row._id.toLowerCase()
      : randomBytes(12).toString('hex');

  const nullKeys: string[] = [];
  const absentKeys: string[] = [];
  const extra: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (!NATIVE_CONVERSION_KEYS.has(k)) {
      extra[k] = v;
    }
  }

  for (const key of [
    'conversion_id',
    'offer_id',
    'offer_name',
    'merchant_id',
    'conversion_status',
    'datetime_conversion',
    'currency',
    'sale_amount',
    'payout',
    'user_id',
    'aff_sub1',
    'lifecycle_occurred_at',
    'add_point',
    'legacy_point_reconciliation_status',
    'legacy_point_reconciliation_version',
    'legacy_point_payout_key',
    'legacy_point_amount',
    'legacy_point_completed_at',
    'referral_bonus_dispatch_status',
    'referral_bonus_dispatch_attempts',
    'referral_bonus_dispatch_next_attempt_at',
    'purchase_points_held_at',
    'purchase_points_hold_reason',
    'createdAt',
    'updatedAt',
  ]) {
    if (!(key in row)) {
      absentKeys.push(key);
    } else if (row[key] === null) {
      nullKeys.push(key);
    }
  }

  // Type decoy overrides
  let payoutVal = '0';
  let payoutKind: string | null = null;
  let payoutRaw: unknown = null;
  if ('payout' in row && row.payout !== null && row.payout !== undefined) {
    if (typeof row.payout === 'number') {
      payoutVal = String(row.payout);
    } else {
      payoutVal = '0';
      payoutKind = typeof row.payout === 'string' ? 'text' : 'other';
      payoutRaw = row.payout;
    }
  }

  let saleAmountVal = '0';
  let saleAmountKind: string | null = null;
  let saleAmountRaw: unknown = null;
  if (
    'sale_amount' in row &&
    row.sale_amount !== null &&
    row.sale_amount !== undefined
  ) {
    if (typeof row.sale_amount === 'number') {
      saleAmountVal = String(row.sale_amount);
    } else {
      saleAmountKind = typeof row.sale_amount === 'string' ? 'text' : 'other';
      saleAmountRaw = row.sale_amount;
    }
  }

  let addPointVal: boolean | null = null;
  let addPointRaw: unknown = null;
  if (
    'add_point' in row &&
    row.add_point !== null &&
    row.add_point !== undefined
  ) {
    if (typeof row.add_point === 'boolean') {
      addPointVal = row.add_point;
    } else {
      addPointRaw = row.add_point;
    }
  }

  let legacyKey: string | null = null;
  if (
    'legacy_point_payout_key' in row &&
    row.legacy_point_payout_key !== null &&
    row.legacy_point_payout_key !== undefined
  ) {
    if (typeof row.legacy_point_payout_key === 'string') {
      legacyKey = row.legacy_point_payout_key;
    } else {
      extra.legacy_point_payout_key = row.legacy_point_payout_key;
    }
  }

  let attemptsVal: number | null = null;
  if (
    'referral_bonus_dispatch_attempts' in row &&
    row.referral_bonus_dispatch_attempts !== null &&
    row.referral_bonus_dispatch_attempts !== undefined
  ) {
    if (
      typeof row.referral_bonus_dispatch_attempts === 'number' &&
      Number.isInteger(row.referral_bonus_dispatch_attempts)
    ) {
      attemptsVal = row.referral_bonus_dispatch_attempts;
    } else {
      extra.referral_bonus_dispatch_attempts =
        row.referral_bonus_dispatch_attempts;
    }
  }

  const dtConv =
    'datetime_conversion' in row && row.datetime_conversion
      ? (coerceDate(row.datetime_conversion)?.toISOString() ??
        new Date(0).toISOString())
      : new Date(0).toISOString();

  const userIdVal =
    typeof row.user_id === 'string' && HEX_24_RE.test(row.user_id)
      ? row.user_id.toLowerCase()
      : null;

  const convId =
    typeof row.conversion_id === 'number' ||
    typeof row.conversion_id === 'bigint'
      ? String(row.conversion_id)
      : String(absentConvSeq--);

  await exec.execute(pgSql`
    INSERT INTO ${pgTable('conversions', schema)} (
      id, conversion_id, provider_conversion_id, provider_account,
      offer_id, catalog_offer_id, catalog_offer_source, offer_name,
      merchant_id, source, user_id, user_id_kind, aff_sub1, adv_sub1,
      conversion_status, partner_status, partner_paid_at, partner_approved_at,
      partner_reversal_open_at, partner_reversal_count,
      datetime_conversion, lifecycle_occurred_at, currency,
      sale_amount, sale_amount_kind, sale_amount_raw,
      payout, payout_kind, payout_raw,
      add_point, add_point_raw, quest_synthetic_reward,
      legacy_point_reconciliation_status, legacy_point_reconciliation_version,
      legacy_point_payout_key, legacy_point_amount, legacy_point_reconciled_at,
      legacy_point_completed_at, legacy_point_balance_only,
      purchase_points_held_at, purchase_points_hold_reason,
      referral_bonus_payout_key, referral_bonus_source_conversion_id,
      referral_bonus_settled_at, referral_bonus_void_reason,
      referral_bonus_slot_freed_at, referral_bonus_reversal_open_at,
      referral_bonus_reversal_count, referral_bonus_reversal_final_at,
      referral_bonus_dispatch_status, referral_bonus_dispatch_outcome,
      referral_bonus_dispatch_settled_at, referral_bonus_dispatch_attempts,
      referral_bonus_dispatch_last_error, referral_bonus_dispatch_next_attempt_at,
      referral_bonus_dispatch_percent, terms_fee_percent, terms_max_cap,
      created_at, updated_at, stored_null_keys, stored_absent_keys, extra
    ) VALUES (
      ${id},
      ${convId}::bigint,
      ${row.provider_conversion_id === undefined || row.provider_conversion_id === null ? null : String(row.provider_conversion_id)},
      ${row.provider_account === undefined || row.provider_account === null ? null : String(row.provider_account)},
      ${typeof row.offer_id === 'number' ? String(row.offer_id) : '0'}::bigint,
      ${typeof row.catalog_offer_id === 'number' ? String(row.catalog_offer_id) : null}::bigint,
      ${row.catalog_offer_source === undefined || row.catalog_offer_source === null ? null : String(row.catalog_offer_source)},
      ${typeof row.offer_name === 'string' ? row.offer_name : ''},
      ${typeof row.merchant_id === 'number' ? String(row.merchant_id) : '0'}::bigint,
      ${row.source === undefined || row.source === null ? null : String(row.source)},
      ${userIdVal},
      ${userIdVal ? 'objectid' : null},
      ${row.aff_sub1 === undefined || row.aff_sub1 === null ? null : String(row.aff_sub1)},
      ${row.adv_sub1 === undefined || row.adv_sub1 === null ? null : String(row.adv_sub1)},
      ${typeof row.conversion_status === 'string' ? row.conversion_status : ''},
      ${row.partner_status === undefined || row.partner_status === null ? null : String(row.partner_status)},
      ${coerceDate(row.partner_paid_at)?.toISOString() ?? null}::timestamptz,
      ${coerceDate(row.partner_approved_at)?.toISOString() ?? null}::timestamptz,
      ${coerceDate(row.partner_reversal_open_at)?.toISOString() ?? null}::timestamptz,
      ${typeof row.partner_reversal_count === 'number' ? row.partner_reversal_count : null},
      ${dtConv}::timestamptz,
      ${coerceDate(row.lifecycle_occurred_at)?.toISOString() ?? null}::timestamptz,
      ${typeof row.currency === 'string' ? row.currency : ''},
      ${saleAmountVal}::numeric,
      ${saleAmountKind},
      ${saleAmountRaw === null ? null : JSON.stringify(saleAmountRaw)}::jsonb,
      ${payoutVal}::numeric,
      ${payoutKind},
      ${payoutRaw === null ? null : JSON.stringify(payoutRaw)}::jsonb,
      ${addPointVal},
      ${addPointRaw === null ? null : JSON.stringify(addPointRaw)}::jsonb,
      ${typeof row.quest_synthetic_reward === 'boolean' ? row.quest_synthetic_reward : null},
      ${row.legacy_point_reconciliation_status === undefined || row.legacy_point_reconciliation_status === null ? null : String(row.legacy_point_reconciliation_status)},
      ${typeof row.legacy_point_reconciliation_version === 'number' ? row.legacy_point_reconciliation_version : null},
      ${legacyKey},
      ${typeof row.legacy_point_amount === 'number' ? String(row.legacy_point_amount) : null}::numeric,
      ${coerceDate(row.legacy_point_reconciled_at)?.toISOString() ?? null}::timestamptz,
      ${coerceDate(row.legacy_point_completed_at)?.toISOString() ?? null}::timestamptz,
      ${typeof row.legacy_point_balance_only === 'boolean' ? row.legacy_point_balance_only : null},
      ${coerceDate(row.purchase_points_held_at)?.toISOString() ?? null}::timestamptz,
      ${row.purchase_points_hold_reason === undefined || row.purchase_points_hold_reason === null ? null : String(row.purchase_points_hold_reason)},
      ${row.referral_bonus_payout_key === undefined || row.referral_bonus_payout_key === null ? null : String(row.referral_bonus_payout_key)},
      ${typeof row.referral_bonus_source_conversion_id === 'number' ? String(row.referral_bonus_source_conversion_id) : null}::bigint,
      ${coerceDate(row.referral_bonus_settled_at)?.toISOString() ?? null}::timestamptz,
      ${row.referral_bonus_void_reason === undefined || row.referral_bonus_void_reason === null ? null : String(row.referral_bonus_void_reason)},
      ${coerceDate(row.referral_bonus_slot_freed_at)?.toISOString() ?? null}::timestamptz,
      ${coerceDate(row.referral_bonus_reversal_open_at)?.toISOString() ?? null}::timestamptz,
      ${typeof row.referral_bonus_reversal_count === 'number' ? row.referral_bonus_reversal_count : null},
      ${coerceDate(row.referral_bonus_reversal_final_at)?.toISOString() ?? null}::timestamptz,
      ${row.referral_bonus_dispatch_status === undefined || row.referral_bonus_dispatch_status === null ? null : String(row.referral_bonus_dispatch_status)},
      ${row.referral_bonus_dispatch_outcome === undefined || row.referral_bonus_dispatch_outcome === null ? null : String(row.referral_bonus_dispatch_outcome)},
      ${coerceDate(row.referral_bonus_dispatch_settled_at)?.toISOString() ?? null}::timestamptz,
      ${attemptsVal},
      ${row.referral_bonus_dispatch_last_error === undefined || row.referral_bonus_dispatch_last_error === null ? null : String(row.referral_bonus_dispatch_last_error)},
      ${coerceDate(row.referral_bonus_dispatch_next_attempt_at)?.toISOString() ?? null}::timestamptz,
      ${typeof row.referral_bonus_dispatch_percent === 'number' ? String(row.referral_bonus_dispatch_percent) : null}::numeric,
      ${typeof row.terms_fee_percent === 'number' ? String(row.terms_fee_percent) : null}::numeric,
      ${typeof row.terms_max_cap === 'number' ? String(row.terms_max_cap) : null}::numeric,
      ${coerceDate(row.createdAt)?.toISOString() ?? null}::timestamptz,
      ${coerceDate(row.updatedAt)?.toISOString() ?? null}::timestamptz,
      ${nullKeys.length > 0 ? nullKeys : null}::text[],
      ${absentKeys.length > 0 ? absentKeys : null}::text[],
      ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
    )
  `);
}

describePostgres('PostgresDailyPointsAdapter on PostgreSQL', () => {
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
    await createBrokenDailyPointsViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const reset = async () => {
    const exec = toPgExecutor(pool);
    for (const table of [
      'payout_records',
      'wallet_adjustments',
      'referralpayouts',
      'conversions',
      'offers',
      'fee_rates',
      'users',
    ]) {
      await exec.execute(pgSql`DELETE FROM ${pgTable(table, schema)}`);
    }
  };

  const harness = (): DailyPointsContractHarness => ({
    port: () => new PostgresDailyPointsAdapter(pool, schema),
    portWithoutOffers: () =>
      new PostgresDailyPointsAdapter(pool, schema, { hasOffers: false }),
    portWithoutWalletLines: () =>
      new PostgresDailyPointsAdapter(pool, schema, { hasWalletLines: false }),
    brokenPort: () => new PostgresDailyPointsAdapter(pool, brokenSchema),
    reset,
    storeConversions: async (rows) => {
      for (const row of rows) {
        await seedConversion(pool, schema, row);
      }
    },
    storedConversion: async (hexId) => {
      const exec = toPgExecutor(pool);
      const row = await exec.queryOne<PgRow>(pgSql`
        SELECT ${CONVERSION_SELECT_COLUMNS}
        FROM ${pgTable('conversions', schema)}
        WHERE id = ${hexId.toLowerCase()}
        LIMIT 1
      `);
      return row ? rowToConversion(row) : null;
    },
    storedConversions: async () => {
      const exec = toPgExecutor(pool);
      const rows = await exec.query<PgRow>(pgSql`
        SELECT ${CONVERSION_SELECT_COLUMNS}
        FROM ${pgTable('conversions', schema)}
        ORDER BY seq ASC NULLS LAST, id ASC
      `);
      return rows.map((row) => rowToConversion(row));
    },
    changeConversion: async (hexId, fields) => {
      const exec = toPgExecutor(pool);
      const id = hexId.toLowerCase();
      if ('add_point' in fields) {
        await exec.execute(
          pgSql`UPDATE ${pgTable('conversions', schema)}
                SET add_point = ${Boolean(fields.add_point)},
                    add_point_raw = NULL,
                    stored_absent_keys = array_remove(COALESCE(stored_absent_keys, ARRAY[]::text[]), 'add_point')
                WHERE id = ${id}`,
        );
      }
      if ('legacy_point_reconciliation_status' in fields) {
        await exec.execute(
          pgSql`UPDATE ${pgTable('conversions', schema)}
                SET legacy_point_reconciliation_status = ${fields.legacy_point_reconciliation_status === null ? null : String(fields.legacy_point_reconciliation_status)},
                    stored_absent_keys = array_remove(COALESCE(stored_absent_keys, ARRAY[]::text[]), 'legacy_point_reconciliation_status')
                WHERE id = ${id}`,
        );
      }
      if ('partner_reversal_open_at' in fields) {
        const dt = coerceDate(fields.partner_reversal_open_at);
        await exec.execute(
          pgSql`UPDATE ${pgTable('conversions', schema)}
                SET partner_reversal_open_at = ${dt ? dt.toISOString() : null}::timestamptz
                WHERE id = ${id}`,
        );
      }
    },
    storeMembers: async (rows) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const id = String(row._id).toLowerCase();
        await exec.execute(pgSql`
          INSERT INTO ${pgTable('users', schema)} (
            id, id_firebase, username, wallet_frozen, disabled,
            anonymized_at, deletion_scheduled_for, referred_by,
            referral_bonus_eligible, merged_into_user_id, created_at, updated_at
          ) VALUES (
            ${id},
            ${String(row.id_firebase ?? `fb-${id}`)},
            ${row.username === undefined || row.username === null ? null : String(row.username)},
            ${typeof row.wallet_frozen === 'boolean' ? row.wallet_frozen : null},
            ${typeof row.disabled === 'boolean' ? row.disabled : null},
            ${coerceDate(row.anonymized_at)?.toISOString() ?? null}::timestamptz,
            ${coerceDate(row.deletion_scheduled_for)?.toISOString() ?? null}::timestamptz,
            ${row.referred_by === undefined || row.referred_by === null ? null : String(row.referred_by)},
            ${typeof row.referral_bonus_eligible === 'boolean' ? row.referral_bonus_eligible : null},
            ${row.merged_into_user_id === undefined || row.merged_into_user_id === null ? null : String(row.merged_into_user_id)},
            ${coerceDate(row.createdAt)?.toISOString() ?? null}::timestamptz,
            ${coerceDate(row.updatedAt)?.toISOString() ?? null}::timestamptz
          )
          ON CONFLICT (id) DO NOTHING
        `);
      }
    },
    storeOffers: async (rows) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const id =
          typeof row._id === 'string' && HEX_24_RE.test(row._id)
            ? row._id.toLowerCase()
            : randomBytes(12).toString('hex');
        await exec.execute(pgSql`
          INSERT INTO ${pgTable('offers', schema)} (
            id, offer_id, source, offer_name, max_cap, upsize_max_cap
          ) VALUES (
            ${id},
            ${typeof row.offer_id === 'number' ? String(row.offer_id) : null}::bigint,
            ${row.source === undefined || row.source === null ? null : String(row.source)},
            ${row.offer_name === undefined || row.offer_name === null ? null : String(row.offer_name)},
            ${typeof row.max_cap === 'number' ? String(row.max_cap) : null}::numeric,
            ${typeof row.upsize_max_cap === 'number' ? String(row.upsize_max_cap) : null}::numeric
          )
        `);
      }
    },
    storeFeeRates: async (rows) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const id = randomBytes(12).toString('hex');
        const system = feeRateField(row, 'system');
        const maxCap = feeRateField(row, 'max_cap');
        const refPct = feeRateField(row, 'referral_bonus_percent');
        await exec.execute(pgSql`
          INSERT INTO ${pgTable('fee_rates', schema)} (
            id,
            system, system_stored, system_kind, system_raw,
            max_cap, max_cap_stored, max_cap_kind, max_cap_raw,
            referral_bonus_percent, referral_bonus_percent_stored,
            referral_bonus_percent_kind, referral_bonus_percent_raw
          ) VALUES (
            ${id},
            ${system.value}::numeric, ${system.stored}, ${system.kind},
            ${system.raw},
            ${maxCap.value}::numeric, ${maxCap.stored}, ${maxCap.kind},
            ${maxCap.raw},
            ${refPct.value}::numeric, ${refPct.stored}, ${refPct.kind},
            ${refPct.raw}
          )
        `);
      }
    },
    storedReferralPayouts: async () => {
      const exec = toPgExecutor(pool);
      const rows = await exec.query<PgRow>(pgSql`
        SELECT id, referrer_id, referee_id, source_conversion_id,
               source_payout_key, source_amount, source_net_cashback,
               percent, bonus_amount, idempotency_key,
               voided_at, paid_at, created_at, updated_at, extra
        FROM ${pgTable('referralpayouts', schema)}
        ORDER BY created_at ASC NULLS LAST, id ASC
      `);
      return rows.map((row) => rowToReferralPayout(row));
    },
    buildPayoutRecordIndex: async () => {
      // `uniq_payout_record_origin` is built by `0009` migrations.
    },
    storedPayoutRecords: async () => {
      const exec = toPgExecutor(pool);
      const rows = await exec.query<PgRow>(pgSql`
        SELECT id, record_type, kind, user_id, amount, currency, status,
               occurred_at, origin_collection, origin_id, origin_key,
               source_conversion_id
        FROM ${pgTable('payout_records', schema)}
        ORDER BY occurred_at ASC, id ASC
      `);
      return rows.map((row) => ({
        _id: row.id,
        record_type: row.record_type,
        kind: row.kind,
        user_id: row.user_id,
        amount: parsePgNumber(row.amount) ?? row.amount,
        currency: row.currency,
        status: row.status,
        occurred_at: coerceDate(row.occurred_at),
        origin_collection: row.origin_collection,
        origin_id: row.origin_id,
        origin_key: row.origin_key,
        source_conversion_id: parsePgNumber(row.source_conversion_id),
      }));
    },
    idOf: (hexId) => hexId.toLowerCase(),
    updateStampField: 'updatedAt',
    isStoreFailure: (error) =>
      error instanceof Error &&
      typeof (error as { code?: unknown }).code === 'string',
    storeFailureKind: 'Error',
    storeReferralPayouts: async (rows) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const id =
          typeof row._id === 'string' && HEX_24_RE.test(row._id)
            ? row._id.toLowerCase()
            : randomBytes(12).toString('hex');
        await exec.execute(pgSql`
          INSERT INTO ${pgTable('referralpayouts', schema)} (
            id, referrer_id, referee_id, source_conversion_id,
            source_payout_key, source_amount, source_net_cashback,
            percent, bonus_amount, idempotency_key,
            voided_at, paid_at, created_at, updated_at
          ) VALUES (
            ${id},
            ${String(row.referrer_id).toLowerCase()},
            ${String(row.referee_id).toLowerCase()},
            ${String(row.source_conversion_id)}::bigint,
            ${String(row.source_payout_key)},
            ${String(row.source_amount)}::numeric,
            ${row.source_net_cashback === undefined || row.source_net_cashback === null ? null : String(row.source_net_cashback)}::numeric,
            ${String(row.percent)}::numeric,
            ${String(row.bonus_amount)}::numeric,
            ${String(row.idempotency_key)},
            ${coerceDate(row.voided_at)?.toISOString() ?? null}::timestamptz,
            ${coerceDate(row.paid_at)?.toISOString() ?? null}::timestamptz,
            ${coerceDate(row.createdAt)?.toISOString() ?? null}::timestamptz,
            ${coerceDate(row.updatedAt)?.toISOString() ?? null}::timestamptz
          )
        `);
      }
    },
    storedWalletLines: async () => {
      const exec = toPgExecutor(pool);
      const rows = await exec.query<PgRow>(pgSql`
        SELECT id, user_id, type, amount, currency, reason, reward_kind,
               reference, partner_reversal_kind,
               partner_reversal_conversion_object_id,
               partner_reversal_conversion_id, partner_reversal_source,
               partner_reversal_episode, partner_reversal_partner_status,
               partner_reversal_brand, partner_reversal_subject,
               partner_reversal_bonus_conversion_object_id,
               partner_reversal_final, partner_reversal_reason_type,
               admin_id, admin_name, idempotency_key,
               idempotency_effect_hash, created_at, updated_at,
               stored_null_keys, extra
        FROM ${pgTable('wallet_adjustments', schema)}
        ORDER BY created_at ASC NULLS LAST, id ASC
      `);
      return rows.map((row) => rowToWalletAdjustment(row));
    },
  });

  describeDailyPointsPortContract('PostgreSQL', harness, { clawback: true });

  describe('the fee row the inviter bonus reads (#9115)', () => {
    const FRIEND = '6561d0000000000000000951';
    const INVITER = '6561d0000000000000000952';
    const BOUGHT = new Date('2026-12-01T05:00:00.000Z');

    /**
     * Two fee rows, then a write to the first. The update puts the first
     * row's new version after the second row, so a read with no order now
     * meets the second row first; the check below proves it does.
     */
    async function storeTwoFeeRowsFirstRewritten(): Promise<void> {
      await harness().storeFeeRates([
        { system: 30, max_cap: 500, referral_bonus_percent: 15 },
        { system: 50, max_cap: 500, referral_bonus_percent: 25 },
      ]);
      await pool.query(
        `UPDATE "${schema}".fee_rates SET updated_at = now()
         WHERE row_id = (SELECT min(row_id) FROM "${schema}".fee_rates)`,
      );
      const unordered = await pool.query<{ system: string }>(
        `SELECT system::text AS system FROM "${schema}".fee_rates LIMIT 1`,
      );
      expect(unordered.rows[0]?.system).toBe('50');
    }

    it("pins the first fee row's referral rate, as MongoDB findOne() does, after a later write moved it", async () => {
      await reset();
      await storeTwoFeeRowsFirstRewritten();

      await expect(
        new PostgresDailyPointsAdapter(pool, schema).referralBonusPercent(
          undefined,
        )(),
      ).resolves.toBe(15);
    });

    it('reads the first fee row stored, as MongoDB findOne() does, after a later write moved it', async () => {
      await reset();
      const h = harness();
      await storeTwoFeeRowsFirstRewritten();
      await h.storeMembers([
        { _id: INVITER, username: 'inviter' },
        {
          _id: FRIEND,
          username: 'friend',
          referred_by: INVITER,
          referral_bonus_eligible: true,
        },
      ]);

      const result = await new PostgresDailyPointsAdapter(
        pool,
        schema,
      ).referralBonusHook({
        rewardSettings: undefined,
        notify: undefined,
        onAttributed: undefined,
      })({
        refereeUserId: FRIEND,
        refereeSameAs: [FRIEND],
        sourceRawPayout: 20,
        sourceMaxCap: () => null,
        sourceDatetimeConversion: BOUGHT,
        sourceFirstStoredAt: BOUGHT,
        sourcePurchaseTerms: null,
        sourceCurrency: 'THB',
        sourceConversionId: 8151,
        sourcePayoutKey: 'legacy:purchase:conversion:involve:th:p-8151',
        sourceApprovedAt: BOUGHT,
      } as never);

      expect(result).toMatchObject({ status: 'paid' });
      // 30% off 20 leaves the friend 14; the second row's 50% would leave 10.
      expect(await h.storedReferralPayouts()).toEqual([
        expect.objectContaining({ source_net_cashback: 14, bonus_amount: 2.1 }),
      ]);
    });
  });

  /*
   * #9116: the hook asks for the shop's cap only when the formula uses it. A
   * locked purchase pays its locked cashback, so it never needs the cap, even
   * with no saved fee share. The lock writer refuses a purchase with no saved
   * terms, so only a row written another way gets here, and MongoDB's hook
   * still asks for the cap on it: the shared contract cannot pin this.
   */
  describe('the shop cap the inviter bonus asks for (#9116)', () => {
    const FRIEND = '6561d0000000000000000961';
    const INVITER = '6561d0000000000000000962';
    const BOUGHT = new Date('2026-12-01T05:00:00.000Z');
    const previousLock = process.env.CASHBACK_LOCK_ENABLED;

    afterEach(() => {
      if (previousLock === undefined) delete process.env.CASHBACK_LOCK_ENABLED;
      else process.env.CASHBACK_LOCK_ENABLED = previousLock;
    });

    /** The offers read failed, so asking for a partner shop's cap throws. */
    const failedOffersRead = () =>
      jest.fn((): number | null => {
        throw new OfferMaxCapIndexMissingError();
      });

    /**
     * The friend's partner purchase, locked at `locked` with a saved Max cap
     * of 100 and no saved fee share, under a 15% referral rate.
     */
    async function lockedPurchase(locked: number, askCap: () => number | null) {
      await reset();
      const h = harness();
      await h.storeFeeRates([
        { system: 30, max_cap: 500, referral_bonus_percent: 15 },
      ]);
      await h.storeMembers([
        { _id: INVITER, username: 'inviter' },
        {
          _id: FRIEND,
          username: 'friend',
          referred_by: INVITER,
          referral_bonus_eligible: true,
        },
      ]);
      const pay = () =>
        new PostgresDailyPointsAdapter(pool, schema).referralBonusHook({
          rewardSettings: undefined,
          notify: undefined,
          onAttributed: undefined,
        })({
          refereeUserId: FRIEND,
          refereeSameAs: [FRIEND],
          sourceRawPayout: 20,
          sourceMaxCap: askCap,
          sourceDatetimeConversion: BOUGHT,
          sourceFirstStoredAt: BOUGHT,
          sourcePurchaseTerms: { terms_max_cap: 100, locked_cashback: locked },
          sourceCurrency: 'THB',
          sourceConversionId: 8161,
          sourcePayoutKey: 'legacy:purchase:conversion:involve:th:p-8161',
          sourceApprovedAt: BOUGHT,
        } as never);
      return { h, pay };
    }

    it('pays the inviter 15% of the locked cashback without asking for the cap', async () => {
      process.env.CASHBACK_LOCK_ENABLED = '1';
      const askCap = failedOffersRead();
      const { h, pay } = await lockedPurchase(5, askCap);

      await expect(pay()).resolves.toMatchObject({ status: 'paid' });
      expect(askCap).not.toHaveBeenCalled();
      expect(await h.storedReferralPayouts()).toEqual([
        expect.objectContaining({
          source_net_cashback: 5,
          percent: 15,
          bonus_amount: 0.75,
        }),
      ]);
    });

    it('settles a purchase locked at 0 as zero_bonus without asking for the cap', async () => {
      process.env.CASHBACK_LOCK_ENABLED = '1';
      const askCap = failedOffersRead();
      const { h, pay } = await lockedPurchase(0, askCap);

      await expect(pay()).resolves.toEqual({ status: 'zero_bonus' });
      expect(askCap).not.toHaveBeenCalled();
      expect(await h.storedReferralPayouts()).toEqual([]);
    });

    it('with the lock switched off, asks for the cap, so the failed offers read leaves the bonus to the sweep', async () => {
      delete process.env.CASHBACK_LOCK_ENABLED;
      const askCap = failedOffersRead();
      const { h, pay } = await lockedPurchase(5, askCap);

      await expect(pay()).rejects.toThrow(OfferMaxCapIndexMissingError);
      expect(askCap).toHaveBeenCalledTimes(1);
      expect(await h.storedReferralPayouts()).toEqual([]);
    });
  });

  describe('PostgreSQL concurrency & timezone invariants', () => {
    it('allows only one freeze/completion under concurrent awardPurchasePoints calls', async () => {
      await reset();
      const memberId = '6561d0000000000000000901';
      const convId = '6561d0000000000000000902';
      await harness().storeMembers([
        { _id: memberId, wallet_frozen: false, disabled: false },
      ]);
      const baseRow = {
        _id: convId,
        conversion_id: 9901,
        offer_id: 101,
        offer_name: 'Shop Alpha',
        merchant_id: 1,
        user_id: memberId,
        aff_sub1: `user_id:${memberId}`,
        conversion_status: 'approved',
        currency: 'THB',
        sale_amount: 500,
        payout: 50,
        datetime_conversion: new Date('2026-10-15T05:00:00.000Z'),
      };
      const expectedKey = legacyPurchasePointKey(baseRow);
      const row = {
        ...baseRow,
        legacy_point_reconciliation_status: 'ready',
        legacy_point_reconciliation_version: 1,
        legacy_point_payout_key: expectedKey,
        legacy_point_amount: 500,
      };
      await harness().storeConversions([row]);

      const credited = new Map<string, number>();
      const pointService = {
        hasOtherPurchaseCredit: async () => false,
        addPointsToUser: async (
          _u: string,
          pts: number,
          _c: number,
          _a: unknown,
          key: string,
        ) => {
          if (!credited.has(key)) credited.set(key, pts);
          return {};
        },
      };

      const portA = new PostgresDailyPointsAdapter(pool, schema);
      const portB = new PostgresDailyPointsAdapter(pool, schema);
      const [resA, resB] = await Promise.all([
        portA.awardPurchasePoints(row as never, {
          pointService: pointService as never,
          thbPerUsd: 35,
        }),
        portB.awardPurchasePoints(row as never, {
          pointService: pointService as never,
          thbPerUsd: 35,
        }),
      ]);

      expect(resA).toEqual({
        payout_key: expectedKey,
        amount: 500,
      });
      expect(resB).toEqual({
        payout_key: expectedKey,
        amount: 500,
      });
      expect(credited.get(expectedKey)).toBe(500);
    });

    describeZones('UTC parity under America/New_York', () => {
      it('evaluates repair window cutoffs in UTC under America/New_York', async () => {
        await reset();
        const now = new Date('2026-10-15T05:00:00.000Z');
        const convId = '6561d0000000000000000903';
        await seedConversion(pool, schema, {
          _id: convId,
          conversion_id: 9903,
          offer_id: 101,
          offer_name: 'Shop Alpha',
          merchant_id: 1,
          user_id: '6561d0000000000000000901',
          conversion_status: 'approved',
          currency: 'THB',
          sale_amount: 100,
          payout: 10,
          datetime_conversion: new Date(now.getTime() - 1),
        });

        const rows = await withSessionTimeZone('America/New_York', async () => {
          const tzPool = server.newPool(1);
          try {
            return await new PostgresDailyPointsAdapter(
              tzPool,
              schema,
            ).purchasesToMakePayable({ now, windowDays: 1 });
          } finally {
            await tzPool.end();
          }
        });
        expect(rows).toHaveLength(1);
        expect(String(rows[0]._id)).toBe(convId);
      });
    });

    it('matches offers with source IS NULL and honors catalog_offer_source + first-match in offerMaxCaps', async () => {
      await reset();
      await harness().storeOffers([
        { offer_id: 501, source: null, max_cap: 75 },
        { offer_id: 501, source: 'involve', max_cap: 999 },
        { offer_id: 502, source: 'accesstrade', max_cap: 120 },
      ]);
      const warnings: string[] = [];
      const caps = await new PostgresDailyPointsAdapter(
        pool,
        schema,
      ).offerMaxCaps(
        [
          { offer_id: 501 },
          {
            source: 'involve',
            catalog_offer_id: 502,
            catalog_offer_source: 'accesstrade',
          },
        ],
        (msg) => warnings.push(msg),
      );

      expect(warnings).toEqual([]);
      expect(caps?.get('involve\u0000501')).toEqual({ max_cap: 75 });
      expect(caps?.get('accesstrade\u0000502')).toEqual({ max_cap: 120 });
    });

    it('strips stored_null_keys, stored_absent_keys, and extra on claimReversal', async () => {
      await reset();
      const convId = '6561d0000000000000000904';
      const reversedAt = new Date('2026-10-16T02:00:00.000Z');
      await seedConversion(pool, schema, {
        _id: convId,
        conversion_id: 9904,
        offer_id: 101,
        offer_name: 'Shop Alpha',
        merchant_id: 1,
        user_id: '6561d0000000000000000901',
        conversion_status: 'rejected',
        add_point: true,
        currency: 'THB',
        sale_amount: 100,
        payout: 10,
        datetime_conversion: new Date('2026-10-15T05:00:00.000Z'),
        legacy_point_reconciliation_status: 'completed',
        legacy_point_payout_key: 'legacy:purchase:9904',
        legacy_point_amount: 100,
      });
      await pool.query(
        `UPDATE "${schema}".conversions
         SET stored_null_keys = ARRAY['legacy_point_reversal_key', 'legacy_point_reversed_at'],
             stored_absent_keys = ARRAY['legacy_point_reversal_key', 'legacy_point_reversed_at', 'updatedAt'],
             extra = jsonb_build_object(
               'legacy_point_reconciliation_status', 'completed',
               'legacy_point_reversed_at', 'stale-marker',
               'updatedAt', 'stale-marker'
             )
         WHERE id = $1`,
        [convId],
      );

      const legacyPort = new PgDailyLegacyPurchasePort(
        toPgExecutor(pool),
        pgTable('conversions', schema),
        pgTable('users', schema),
      );
      const verdict = await legacyPort.claimReversal({
        id: convId,
        conversionStatus: 'rejected',
        payoutKey: 'legacy:purchase:9904',
        amount: 100,
        reversalKey: 'rev:9904',
        reversedAt,
      });
      expect(verdict).toBe('claimed');

      const [updated] = await harness().storedConversions();
      expect(updated.legacy_point_reconciliation_status).toBe('quarantined');
      expect(updated.legacy_point_reversal_key).toBe('rev:9904');
      expect(updated.legacy_point_reversed_at).toEqual(reversedAt);
    });

    it('strips stored_null_keys, stored_absent_keys, and extra on settleReferralBonuses and clawBackReferralBonuses', async () => {
      await reset();
      const inviterId = '6561d0000000000000000910';
      const friendId = '6561d0000000000000000911';
      await harness().storeMembers([
        { _id: inviterId, wallet_frozen: false, disabled: false },
        { _id: friendId, wallet_frozen: false, disabled: false },
      ]);

      const promoteFriendId = '6561d0000000000000000912';
      const promoteBonusId = '6561d0000000000000000913';
      const voidFriendId = '6561d0000000000000000914';
      const voidBonusId = '6561d0000000000000000915';
      const restoreFriendId = '6561d0000000000000000916';
      const restoreBonusId = '6561d0000000000000000917';
      const takeBackFriendId = '6561d0000000000000000918';
      const takeBackBonusId = '6561d0000000000000000919';

      await seedConversion(pool, schema, {
        _id: promoteFriendId,
        conversion_id: 9912,
        offer_id: 101,
        offer_name: 'Shop Alpha',
        merchant_id: 1,
        user_id: friendId,
        conversion_status: 'approved',
        partner_status: 'paid',
        partner_paid_at: new Date('2026-10-14T00:00:00.000Z'),
        currency: 'THB',
        sale_amount: 100,
        payout: 10,
        datetime_conversion: new Date('2026-10-13T00:00:00.000Z'),
        legacy_point_payout_key: 'legacy:purchase:9912',
        referral_bonus_dispatch_status: 'paid',
      });
      await seedConversion(pool, schema, {
        _id: promoteBonusId,
        conversion_id: 9913,
        offer_id: 101,
        offer_name: REFERRAL_BONUS_OFFER_NAME,
        merchant_id: 1,
        user_id: inviterId,
        conversion_status: 'pending',
        currency: 'THB',
        sale_amount: 0,
        payout: 15,
        datetime_conversion: new Date('2026-10-13T00:01:00.000Z'),
        referral_bonus_source_conversion_id: 9912,
        referral_bonus_payout_key: referralBonusPayoutKey(
          'legacy:purchase:9912',
        ),
      });
      await pool.query(
        `UPDATE "${schema}".conversions
         SET stored_null_keys = ARRAY['referral_bonus_settled_at'],
             stored_absent_keys = ARRAY['referral_bonus_settled_at', 'updatedAt'],
             extra = jsonb_build_object(
               'conversion_status', 'pending',
               'referral_bonus_settled_at', NULL
             )
         WHERE id = $1`,
        [promoteBonusId],
      );

      await seedConversion(pool, schema, {
        _id: voidFriendId,
        conversion_id: 9914,
        offer_id: 101,
        offer_name: 'Shop Alpha',
        merchant_id: 1,
        user_id: friendId,
        conversion_status: 'rejected',
        currency: 'THB',
        sale_amount: 100,
        payout: 10,
        datetime_conversion: new Date('2026-10-13T00:02:00.000Z'),
        legacy_point_payout_key: 'legacy:purchase:9914',
      });
      await seedConversion(pool, schema, {
        _id: voidBonusId,
        conversion_id: 9915,
        offer_id: 101,
        offer_name: REFERRAL_BONUS_OFFER_NAME,
        merchant_id: 1,
        user_id: inviterId,
        conversion_status: 'pending',
        currency: 'THB',
        sale_amount: 0,
        payout: 12,
        datetime_conversion: new Date('2026-10-13T00:03:00.000Z'),
        referral_bonus_source_conversion_id: 9914,
        referral_bonus_payout_key: referralBonusPayoutKey(
          'legacy:purchase:9914',
        ),
      });
      await pool.query(
        `UPDATE "${schema}".conversions
         SET stored_null_keys = ARRAY['referral_bonus_void_reason', 'referral_bonus_slot_freed_at'],
             stored_absent_keys = ARRAY['referral_bonus_void_reason', 'referral_bonus_slot_freed_at'],
             extra = jsonb_build_object(
               'conversion_status', 'pending',
               'referral_bonus_void_reason', NULL
             )
         WHERE id = $1`,
        [voidBonusId],
      );

      const now = new Date('2026-10-15T05:00:00.000Z');
      const adapter = new PostgresDailyPointsAdapter(pool, schema);
      const settleReport = await adapter.settleReferralBonuses(
        {},
        { now, mode: 'apply' },
      );
      expect(settleReport.promoted).toBe(1);
      expect(settleReport.voided).toBe(1);

      const afterSettle = new Map(
        (await harness().storedConversions()).map((doc) => [
          String(doc._id),
          doc,
        ]),
      );
      expect(afterSettle.get(promoteBonusId)?.conversion_status).toBe(
        'approved',
      );
      expect(
        afterSettle.get(promoteBonusId)?.referral_bonus_settled_at,
      ).toEqual(now);
      expect(afterSettle.get(voidBonusId)?.conversion_status).toBe('rejected');
      expect(afterSettle.get(voidBonusId)?.referral_bonus_void_reason).toBe(
        'source_rejected',
      );
      expect(
        afterSettle.get(voidBonusId)?.referral_bonus_slot_freed_at,
      ).toEqual(now);

      // Now verify clawBackReferralBonuses (restore + take_back) marker cleanup
      await seedConversion(pool, schema, {
        _id: restoreFriendId,
        conversion_id: 9916,
        offer_id: 101,
        offer_name: 'Shop Alpha',
        merchant_id: 1,
        user_id: friendId,
        conversion_status: 'approved',
        partner_status: 'paid',
        partner_paid_at: new Date('2026-10-14T00:00:00.000Z'),
        currency: 'THB',
        sale_amount: 100,
        payout: 10,
        datetime_conversion: new Date('2026-10-13T00:04:00.000Z'),
        legacy_point_payout_key: 'legacy:purchase:9916',
      });
      await seedConversion(pool, schema, {
        _id: restoreBonusId,
        conversion_id: 9917,
        offer_id: 101,
        offer_name: REFERRAL_BONUS_OFFER_NAME,
        merchant_id: 1,
        user_id: inviterId,
        conversion_status: 'approved',
        currency: 'THB',
        sale_amount: 0,
        payout: 15,
        datetime_conversion: new Date('2026-10-13T00:05:00.000Z'),
        referral_bonus_source_conversion_id: 9916,
        referral_bonus_payout_key: referralBonusPayoutKey(
          'legacy:purchase:9916',
        ),
        referral_bonus_reversal_open_at: new Date('2026-10-14T12:00:00.000Z'),
        referral_bonus_reversal_count: 1,
      });
      await pool.query(
        `UPDATE "${schema}".conversions
         SET extra = jsonb_build_object(
           'referral_bonus_reversal_open_at', '2026-10-14T12:00:00.000Z'
         )
         WHERE id = $1`,
        [restoreBonusId],
      );
      await pool.query(
        `INSERT INTO "${schema}".wallet_adjustments (
           id, user_id, type, amount, currency, reason,
           partner_reversal_kind, partner_reversal_subject,
           partner_reversal_conversion_object_id,
           partner_reversal_bonus_conversion_object_id,
           partner_reversal_conversion_id, partner_reversal_source,
           partner_reversal_episode, partner_reversal_partner_status,
           partner_reversal_brand, partner_reversal_final,
           admin_id, admin_name, idempotency_key,
           idempotency_effect_hash, created_at, updated_at
         ) VALUES (
           '6561d0000000000000009917',
           $1, 'debit', '15', 'THB', 'Seeded take-back line',
           'take_back', 'referral_bonus', $2, $3, '9916', 'involve',
           1, 'reversed', 'Referral bonus', false,
           'system:referral-bonus-reversal',
           'Referral bonus clawback (automatic)',
           $4, 'seed-hash',
           '2026-10-14T12:00:00.000Z'::timestamptz,
           '2026-10-14T12:00:00.000Z'::timestamptz
         )`,
        [
          inviterId,
          restoreFriendId,
          restoreBonusId,
          `referral-bonus-reversal:${restoreBonusId}:1:take_back`,
        ],
      );

      await seedConversion(pool, schema, {
        _id: takeBackFriendId,
        conversion_id: 9918,
        offer_id: 101,
        offer_name: 'Shop Alpha',
        merchant_id: 1,
        user_id: friendId,
        conversion_status: 'rejected',
        currency: 'THB',
        sale_amount: 100,
        payout: 10,
        datetime_conversion: new Date('2026-10-13T00:06:00.000Z'),
        legacy_point_payout_key: 'legacy:purchase:9918',
      });
      await seedConversion(pool, schema, {
        _id: takeBackBonusId,
        conversion_id: 9919,
        offer_id: 101,
        offer_name: REFERRAL_BONUS_OFFER_NAME,
        merchant_id: 1,
        user_id: inviterId,
        conversion_status: 'approved',
        currency: 'THB',
        sale_amount: 0,
        payout: 15,
        datetime_conversion: new Date('2026-10-13T00:07:00.000Z'),
        referral_bonus_source_conversion_id: 9918,
        referral_bonus_payout_key: referralBonusPayoutKey(
          'legacy:purchase:9918',
        ),
      });
      await pool.query(
        `UPDATE "${schema}".conversions
         SET stored_null_keys = ARRAY['referral_bonus_reversal_count', 'referral_bonus_reversal_open_at', 'referral_bonus_reversal_final_at'],
             stored_absent_keys = ARRAY['referral_bonus_reversal_count', 'referral_bonus_reversal_open_at', 'referral_bonus_reversal_final_at'],
             extra = jsonb_build_object(
               'referral_bonus_reversal_count', 'stale',
               'referral_bonus_reversal_open_at', NULL
             )
         WHERE id = $1`,
        [takeBackBonusId],
      );

      const clawbackAt = new Date('2026-10-16T05:00:00.000Z');
      const clawReport = await adapter.clawBackReferralBonuses(
        {},
        { now: clawbackAt, mode: 'apply' },
      );
      expect(clawReport.restored).toBe(1);
      expect(clawReport.tookBack).toBe(1);

      const afterClaw = new Map(
        (await harness().storedConversions()).map((doc) => [
          String(doc._id),
          doc,
        ]),
      );
      expect(
        afterClaw.get(restoreBonusId)?.referral_bonus_reversal_open_at,
      ).toBeUndefined();
      expect(
        afterClaw.get(takeBackBonusId)?.referral_bonus_reversal_count,
      ).toBe(1);
      expect(
        afterClaw.get(takeBackBonusId)?.referral_bonus_reversal_open_at,
      ).toEqual(clawbackAt);
      expect(
        afterClaw.get(takeBackBonusId)?.referral_bonus_reversal_final_at,
      ).toEqual(clawbackAt);
    });
  });
});
