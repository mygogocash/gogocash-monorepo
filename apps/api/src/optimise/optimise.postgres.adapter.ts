import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import type {
  AffiliateCataloguePort,
  HeldCurrencyMark,
  HeldCurrencyRecord,
} from 'src/affiliate/affiliate-catalogue.port';
import {
  reportHeldCapCurrencies,
  type CapCurrencyPlan,
  type HeldCapCurrency,
} from 'src/affiliate/cap-currency-guard';
import {
  type CatalogueActivityWriter,
  type CatalogueActor,
  type FeedVerdict,
  catalogueRowName,
  isFeedRefused,
  partnerHiddenFields,
} from 'src/affiliate/catalogue-visibility';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { resolveMemberRateFeePercent } from 'src/offer/member-rate-rule';
import { isProgramManualFeeEnabled } from 'src/offer/program-fee-mode';
import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';

import {
  OptimisePort,
  type OptimiseCachedLink,
  type OptimiseDeeplinkIdentity,
  type OptimiseDeeplinkInsert,
  type OptimiseFeedBaseline,
  type OptimiseHideRow,
  type OptimiseOfferRow,
  type OptimiseSyncUpdate,
} from './optimise.port';

const SOURCE = 'optimise';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const logger = new Logger('PostgresOptimiseAdapter');

type OfferColKind =
  | 'text'
  | 'bigint'
  | 'exact_decimal'
  | 'integer'
  | 'boolean'
  | 'timestamptz'
  | 'text[]'
  | 'jsonb';

type OfferColSpec = {
  column: string;
  kind: OfferColKind;
};

const OFFER_COLUMNS: Record<string, OfferColSpec> = {
  offer_id: { column: 'offer_id', kind: 'bigint' },
  merchant_id: { column: 'merchant_id', kind: 'bigint' },
  offer_name: { column: 'offer_name', kind: 'text' },
  description: { column: 'description', kind: 'text' },
  preview_url: { column: 'preview_url', kind: 'text' },
  merchant_domains: { column: 'merchant_domains', kind: 'text[]' },
  shop_now_url: { column: 'shop_now_url', kind: 'text' },
  allows_deep_linking: { column: 'allows_deep_linking', kind: 'boolean' },
  is_require_approval: { column: 'is_require_approval', kind: 'integer' },
  currency: { column: 'currency', kind: 'text' },
  cap_currency: { column: 'cap_currency', kind: 'text' },
  logo: { column: 'logo', kind: 'text' },
  logo_asset: { column: 'logo_asset', kind: 'jsonb' },
  lookup_value: { column: 'lookup_value', kind: 'text' },
  validation_terms: { column: 'validation_terms', kind: 'exact_decimal' },
  payment_terms: { column: 'payment_terms', kind: 'exact_decimal' },
  tracking_period_mode: { column: 'tracking_period_mode', kind: 'text' },
  tracking_mode: { column: 'tracking_mode', kind: 'text' },
  confirm_mode: { column: 'confirm_mode', kind: 'text' },
  tracking_days: { column: 'tracking_days', kind: 'exact_decimal' },
  confirm_days: { column: 'confirm_days', kind: 'exact_decimal' },
  flow_type: { column: 'flow_type', kind: 'text' },
  tracking_subtitle: { column: 'tracking_subtitle', kind: 'text' },
  confirm_subtitle: { column: 'confirm_subtitle', kind: 'text' },
  datetime_updated: { column: 'datetime_updated', kind: 'timestamptz' },
  datetime_created: { column: 'datetime_created', kind: 'timestamptz' },
  marketplace_store_offer: {
    column: 'marketplace_store_offer',
    kind: 'boolean',
  },
  categories: { column: 'categories', kind: 'text' },
  categories_normalized: { column: 'categories_normalized', kind: 'text' },
  countries: { column: 'countries', kind: 'text' },
  countries_iso: { column: 'countries_iso', kind: 'jsonb' },
  commissions: { column: 'commissions', kind: 'jsonb' },
  special_commissions: { column: 'special_commissions', kind: 'jsonb' },
  tracking_link: { column: 'tracking_link', kind: 'text' },
  provider_offer_id: { column: 'provider_offer_id', kind: 'bigint' },
  provider_merchant_id: { column: 'provider_merchant_id', kind: 'bigint' },
  manual_policy_reserved_by_offer_id: {
    column: 'manual_policy_reserved_by_offer_id',
    kind: 'bigint',
  },
  commission_tracking: { column: 'commission_tracking', kind: 'text' },
  tracking_type: { column: 'tracking_type', kind: 'text' },
  directory_page: { column: 'directory_page', kind: 'text' },
  logo_desktop: { column: 'logo_desktop', kind: 'text' },
  logo_mobile: { column: 'logo_mobile', kind: 'text' },
  offer_name_display: { column: 'offer_name_display', kind: 'text' },
  brand_color: { column: 'brand_color', kind: 'text' },
  banner: { column: 'banner', kind: 'text' },
  banner_asset: { column: 'banner_asset', kind: 'jsonb' },
  logo_circle: { column: 'logo_circle', kind: 'text' },
  disabled: { column: 'disabled', kind: 'boolean' },
  commission_store: { column: 'commission_store', kind: 'exact_decimal' },
  fee_mode: { column: 'fee_mode', kind: 'text' },
  competitor_rates: { column: 'competitor_rates', kind: 'jsonb' },
  max_cap: { column: 'max_cap', kind: 'exact_decimal' },
  banner_mobile: { column: 'banner_mobile', kind: 'text' },
  type: { column: 'type', kind: 'text' },
  extra_store: { column: 'extra_store', kind: 'boolean' },
  extra_store_sort: { column: 'extra_store_sort', kind: 'integer' },
  extra_point: { column: 'extra_point', kind: 'exact_decimal' },
  product_type: { column: 'product_type', kind: 'jsonb' },
  all_product_types: { column: 'all_product_types', kind: 'boolean' },
  upsize_start_date: { column: 'upsize_start_date', kind: 'text' },
  upsize_end_date: { column: 'upsize_end_date', kind: 'text' },
  upsize_start_time: { column: 'upsize_start_time', kind: 'text' },
  upsize_end_time: { column: 'upsize_end_time', kind: 'text' },
  upsize_special_commission: {
    column: 'upsize_special_commission',
    kind: 'exact_decimal',
  },
  upsize_max_cap: { column: 'upsize_max_cap', kind: 'exact_decimal' },
  partner_currency_held: { column: 'partner_currency_held', kind: 'jsonb' },
  upsize_all_product_types: {
    column: 'upsize_all_product_types',
    kind: 'boolean',
  },
  upsize_product_types: { column: 'upsize_product_types', kind: 'jsonb' },
  source: { column: 'source', kind: 'text' },
  sync_mode: { column: 'sync_mode', kind: 'text' },
  provider_external_id: { column: 'provider_external_id', kind: 'text' },
  partner_display_name: { column: 'partner_display_name', kind: 'text' },
  partner_description: { column: 'partner_description', kind: 'text' },
  partner_availability: { column: 'partner_availability', kind: 'text' },
  partner_last_synced_at: {
    column: 'partner_last_synced_at',
    kind: 'timestamptz',
  },
  partner_last_sync_state: {
    column: 'partner_last_sync_state',
    kind: 'text',
  },
  partner_last_sync_error: {
    column: 'partner_last_sync_error',
    kind: 'text',
  },
  partner_hidden_reason: { column: 'partner_hidden_reason', kind: 'text' },
  partner_hidden_at: { column: 'partner_hidden_at', kind: 'timestamptz' },
  partner_hidden_by_type: { column: 'partner_hidden_by_type', kind: 'text' },
  partner_hidden_by_id: { column: 'partner_hidden_by_id', kind: 'text' },
  partner_hidden_by_label: { column: 'partner_hidden_by_label', kind: 'text' },
  partner_hidden_was_live: {
    column: 'partner_hidden_was_live',
    kind: 'boolean',
  },
  tracking_hop_class: { column: 'tracking_hop_class', kind: 'text' },
  tracking_hop_probed_at: {
    column: 'tracking_hop_probed_at',
    kind: 'timestamptz',
  },
  tracking_hop_status: { column: 'tracking_hop_status', kind: 'integer' },
  tracking_hop_host: { column: 'tracking_hop_host', kind: 'text' },
  tracking_hop_error: { column: 'tracking_hop_error', kind: 'text' },
  tracking_hop_remap_previous_offer_id: {
    column: 'tracking_hop_remap_previous_offer_id',
    kind: 'bigint',
  },
  tracking_hop_remap_next_offer_id: {
    column: 'tracking_hop_remap_next_offer_id',
    kind: 'bigint',
  },
  tracking_relinked_at: {
    column: 'tracking_relinked_at',
    kind: 'timestamptz',
  },
  tracking_relink_from_offer_id: {
    column: 'tracking_relink_from_offer_id',
    kind: 'bigint',
  },
  tracking_relink_to_offer_id: {
    column: 'tracking_relink_to_offer_id',
    kind: 'bigint',
  },
  tracking_liveness_applied_by_type: {
    column: 'tracking_liveness_applied_by_type',
    kind: 'text',
  },
  tracking_liveness_applied_by_id: {
    column: 'tracking_liveness_applied_by_id',
    kind: 'text',
  },
  tracking_liveness_applied_by_label: {
    column: 'tracking_liveness_applied_by_label',
    kind: 'text',
  },
  tracking_liveness_applied_at: {
    column: 'tracking_liveness_applied_at',
    kind: 'timestamptz',
  },
  tracking_liveness_unhide_override_reason: {
    column: 'tracking_liveness_unhide_override_reason',
    kind: 'text',
  },
  tracking_liveness_skip_auto_hide: {
    column: 'tracking_liveness_skip_auto_hide',
    kind: 'boolean',
  },
  cashback_allowed: { column: 'cashback_allowed', kind: 'boolean' },
  consecutive_mint_failures: {
    column: 'consecutive_mint_failures',
    kind: 'integer',
  },
  mint_circuit_last_failure_at: {
    column: 'mint_circuit_last_failure_at',
    kind: 'timestamptz',
  },
  mint_circuit_updated_at: {
    column: 'mint_circuit_updated_at',
    kind: 'timestamptz',
  },
  affiliate_network_id: { column: 'affiliate_network_id', kind: 'text' },
  deeplink_store_id: { column: 'deeplink_store_id', kind: 'text' },
  status: { column: 'status', kind: 'text' },
  reviewed_by: { column: 'reviewed_by', kind: 'text' },
  reviewed_at: { column: 'reviewed_at', kind: 'timestamptz' },
  rejection_reason: { column: 'rejection_reason', kind: 'text' },
  ops_alerted_at: { column: 'ops_alerted_at', kind: 'timestamptz' },
  brand_id: { column: 'brand_id', kind: 'text' },
  is_global: { column: 'is_global', kind: 'boolean' },
  is_platform: { column: 'is_platform', kind: 'boolean' },
  default_country: { column: 'default_country', kind: 'text' },
  policy_category_id: { column: 'policy_category_id', kind: 'text' },
  custom_terms: { column: 'custom_terms', kind: 'text' },
  note_to_user: { column: 'note_to_user', kind: 'text' },
  app_deeplink: { column: 'app_deeplink', kind: 'text' },
  offer_display_tags: { column: 'offer_display_tags', kind: 'jsonb' },
  createdAt: { column: 'created_at', kind: 'timestamptz' },
  updatedAt: { column: 'updated_at', kind: 'timestamptz' },
};

const ACTIVE_OFFER_SQL = pgRaw(`
  disabled IS NOT TRUE
  AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
  AND partner_availability IS DISTINCT FROM 'unavailable'
  AND cashback_allowed IS NOT FALSE
`);

function quotedCol(column: string): string {
  return column === 'type' ? '"type"' : column;
}

function encodeOfferValue(kind: OfferColKind, value: unknown): PgSqlFragment {
  if (value === null) {
    switch (kind) {
      case 'text':
        return pgSql`${null}::text`;
      case 'bigint':
        return pgSql`${null}::bigint`;
      case 'exact_decimal':
        return pgSql`${null}::numeric`;
      case 'integer':
        return pgSql`${null}::integer`;
      case 'boolean':
        return pgSql`${null}::boolean`;
      case 'timestamptz':
        return pgSql`${null}::timestamptz`;
      case 'text[]':
        return pgSql`${null}::text[]`;
      case 'jsonb':
        return pgSql`${null}::jsonb`;
    }
  }
  switch (kind) {
    case 'text':
      return pgSql`${String(value)}::text`;
    case 'bigint':
      return pgSql`${typeof value === 'number' || typeof value === 'bigint' ? String(value) : String(value)}::bigint`;
    case 'exact_decimal':
      return pgSql`${String(value)}::numeric`;
    case 'integer':
      return pgSql`${Number(value)}::integer`;
    case 'boolean':
      return pgSql`${Boolean(value)}::boolean`;
    case 'timestamptz': {
      const iso =
        value instanceof Date
          ? value.toISOString()
          : new Date(String(value)).toISOString();
      return pgSql`${iso}::timestamptz`;
    }
    case 'text[]':
      return pgSql`${Array.isArray(value) ? value.map(String) : []}::text[]`;
    case 'jsonb':
      return pgSql`${JSON.stringify(value)}::jsonb`;
  }
}

function reviveHeldCurrencyJson(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  for (const dateKey of ['since', 'entry_at', 'reported_at']) {
    const val = obj[dateKey];
    if (typeof val === 'string') {
      const parsed = new Date(val);
      if (!Number.isNaN(parsed.getTime())) obj[dateKey] = parsed;
    }
  }
  return obj;
}

function decodeOfferValue(
  key: string,
  kind: OfferColKind,
  raw: unknown,
): unknown {
  if (raw === null || raw === undefined) return undefined;
  switch (kind) {
    case 'bigint':
    case 'exact_decimal':
      return Number(raw);
    case 'timestamptz':
      return new Date(String(raw));
    case 'jsonb':
      return key === 'partner_currency_held'
        ? reviveHeldCurrencyJson(raw)
        : raw;
    default:
      return raw;
  }
}

function parseUserObjectId(userId: string): string {
  if (!OBJECT_ID_HEX.test(userId)) {
    throw new Error(`Invalid ObjectId user_id: ${userId}`);
  }
  return userId.toLowerCase();
}

function wholeCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

export type PostgresOptimiseAdapterOptions = {
  schema?: string;
  offerPool?: Pool;
  deeplinkPool?: Pool;
  feeRatePool?: Pool | null;
  baselinePool?: Pool | null;
};

type FeeRateSqlRow = {
  system: string | null;
  system_kind: string | null;
  system_raw: string | null;
};

type DeeplinkSqlRow = {
  id: string;
  deeplink: string | null;
};

type BaselineSqlRow = {
  last_good_count: number | null;
};

/**
 * `OptimisePort` on PostgreSQL (`0033_offers.sql`, `0027_deeplinks.sql`,
 * `0034_fee_rates.sql`, `0036_partner_feed_baselines.sql`).
 */
export class PostgresOptimiseAdapter extends OptimisePort {
  private readonly offersDb: ReturnType<typeof toPgPoolExecutor>;
  private readonly deeplinksDb: ReturnType<typeof toPgPoolExecutor>;
  private readonly feeRatesDb: ReturnType<typeof toPgPoolExecutor> | null;
  private readonly baselinesDb: ReturnType<typeof toPgPoolExecutor> | null;
  private readonly offersTable: ReturnType<typeof pgTable>;
  private readonly deeplinksTable: ReturnType<typeof pgTable>;
  private readonly feeRatesTable: ReturnType<typeof pgTable>;
  private readonly baselinesTable: ReturnType<typeof pgTable>;

  constructor(pool: Pool, options: PostgresOptimiseAdapterOptions = {}) {
    super();
    this.offersDb = toPgPoolExecutor(options.offerPool ?? pool);
    this.deeplinksDb = toPgPoolExecutor(options.deeplinkPool ?? pool);
    this.feeRatesDb =
      options.feeRatePool === null
        ? null
        : toPgPoolExecutor(options.feeRatePool ?? pool);
    this.baselinesDb =
      options.baselinePool === null
        ? null
        : toPgPoolExecutor(options.baselinePool ?? pool);
    this.offersTable = pgTable('offers', options.schema);
    this.deeplinksTable = pgTable('deeplinks', options.schema);
    this.feeRatesTable = pgTable('fee_rates', options.schema);
    this.baselinesTable = pgTable('partner_feed_baselines', options.schema);
  }

  async manualFeePercent(): Promise<number | undefined> {
    if (!isProgramManualFeeEnabled()) return undefined;
    if (!this.feeRatesDb) {
      logger.error('manual_fee_flag_skipped reason=no_fee_structure_model');
      return undefined;
    }
    try {
      const rows = await this.feeRatesDb.query<FeeRateSqlRow>(pgSql`
        SELECT system, system_kind, system_raw
          FROM ${this.feeRatesTable}
         ORDER BY row_id ASC
         LIMIT 1
      `);
      const row = rows[0];
      if (!row) return resolveMemberRateFeePercent(undefined);
      const systemValue =
        row.system_kind === 'text'
          ? row.system_raw
          : row.system !== null
            ? Number(row.system)
            : null;
      return resolveMemberRateFeePercent(systemValue);
    } catch (error) {
      logger.error(
        `manual_fee_flag_skipped reason=fee_read_failed (${
          error instanceof Error ? error.name : 'UnknownError'
        })`,
      );
      return undefined;
    }
  }

  async readOfferForSync(
    offerId: number,
    select: string,
  ): Promise<OptimiseOfferRow | null> {
    const requestedKeys = select.split(/\s+/).filter(Boolean);
    const selectParts: PgSqlFragment[] = [];
    const selectedSpecs: Array<{
      key: string;
      col: string;
      kind: OfferColKind;
    }> = [];

    for (const key of requestedKeys) {
      if (key === '_id') {
        selectParts.push(pgSql`id`);
        continue;
      }
      const spec = OFFER_COLUMNS[key];
      if (!spec) continue;
      const col = quotedCol(spec.column);
      if (spec.kind === 'timestamptz') {
        selectParts.push(
          pgSql`${pgRaw(`to_char(${col} AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS ${col}`)}`,
        );
      } else {
        selectParts.push(pgSql`${pgRaw(col)}`);
      }
      selectedSpecs.push({ key, col: spec.column, kind: spec.kind });
    }

    if (selectParts.length === 0) {
      selectParts.push(pgSql`id`);
    }

    const rows = await this.offersDb.query<Record<string, unknown>>(pgSql`
      SELECT ${pgJoin(selectParts, ', ')}
        FROM ${this.offersTable}
       WHERE source = ${SOURCE}
         AND offer_id = ${String(offerId)}::bigint
       LIMIT 1
    `);
    const row = rows[0];
    if (!row) return null;

    const plain: Record<string, unknown> = {};
    if (
      requestedKeys.includes('_id') &&
      row.id !== null &&
      row.id !== undefined
    ) {
      plain._id = String(row.id);
    }
    for (const { key, col, kind } of selectedSpecs) {
      const decoded = decodeOfferValue(key, kind, row[col]);
      if (decoded !== undefined) plain[key] = decoded;
    }
    return plain as OptimiseOfferRow;
  }

  async upsertCampaign(
    offerId: number,
    update: OptimiseSyncUpdate,
  ): Promise<{ inserted: boolean }> {
    const nowIso = new Date().toISOString();
    const setEntries = Object.entries(update.$set).filter(
      ([, value]) => value !== undefined,
    );

    const assignments: PgSqlFragment[] = [];
    for (const [key, value] of setEntries) {
      const spec = OFFER_COLUMNS[key];
      if (!spec) throw new Error(`Unsupported offer column: ${key}`);
      assignments.push(
        pgSql`${pgRaw(quotedCol(spec.column))} = ${encodeOfferValue(spec.kind, value)}`,
      );
    }
    if (!setEntries.some(([key]) => key === 'updatedAt')) {
      assignments.push(pgSql`updated_at = ${nowIso}::timestamptz`);
    }

    const insertMap = new Map<string, unknown>();
    insertMap.set('source', SOURCE);
    insertMap.set('offer_id', offerId);
    for (const [key, value] of Object.entries(update.$setOnInsert)) {
      if (value !== undefined) insertMap.set(key, value);
    }
    for (const [key, value] of setEntries) {
      insertMap.set(key, value);
    }

    const cols: PgSqlFragment[] = [pgSql`id`];
    const vals: PgSqlFragment[] = [
      pgSql`${new Types.ObjectId().toHexString()}`,
    ];
    for (const [key, value] of insertMap.entries()) {
      const spec = OFFER_COLUMNS[key];
      if (!spec) throw new Error(`Unsupported offer column: ${key}`);
      cols.push(pgSql`${pgRaw(quotedCol(spec.column))}`);
      vals.push(encodeOfferValue(spec.kind, value));
    }
    if (!insertMap.has('createdAt')) {
      cols.push(pgSql`created_at`);
      vals.push(pgSql`${nowIso}::timestamptz`);
    }
    if (!insertMap.has('updatedAt')) {
      cols.push(pgSql`updated_at`);
      vals.push(pgSql`${nowIso}::timestamptz`);
    }

    const rows = await this.offersDb.query<{ inserted: boolean }>(pgSql`
      INSERT INTO ${this.offersTable} (${pgJoin(cols, ', ')})
      VALUES (${pgJoin(vals, ', ')})
      ON CONFLICT (source, offer_id)
      DO UPDATE SET ${pgJoin(assignments, ', ')}
      RETURNING (xmax = 0) AS inserted
    `);
    return { inserted: rows[0]?.inserted === true };
  }

  async settleHeldCurrency(
    plan: CapCurrencyPlan,
    before: Record<string, unknown>,
    held: HeldCapCurrency[],
  ): Promise<Record<string, unknown>> {
    const programId = String(before._id).toLowerCase();
    const program = { ...before, ...plan.$set };
    const nowIso = new Date().toISOString();

    if (plan.clearHeld) {
      await this.offersDb.execute(pgSql`
        UPDATE ${this.offersTable}
           SET partner_currency_held = NULL,
               updated_at = ${nowIso}::timestamptz
         WHERE id = ${programId}
      `);
    }

    const recordCapCurrency = async (capCurrency: string): Promise<boolean> => {
      const count = await this.offersDb.execute(pgSql`
        UPDATE ${this.offersTable}
           SET cap_currency = ${capCurrency},
               updated_at = ${nowIso}::timestamptz
         WHERE id = ${programId}
           AND cap_currency IS NULL
      `);
      return count > 0;
    };

    if (plan.wouldHold) {
      const first = await recordCapCurrency(plan.wouldHold.capCurrency);
      if (plan.wouldHold.from !== plan.wouldHold.to || first) {
        held.push({ mode: 'dry-run', program, change: plan.wouldHold });
      }
      return {};
    }

    if (!plan.guarded) return {};

    const writtenCount = await this.offersDb.execute(pgSql`
      UPDATE ${this.offersTable}
         SET currency = ${String(plan.guarded.partnerCurrency)},
             cap_currency = NULL,
             partner_currency_held = NULL,
             updated_at = ${nowIso}::timestamptz
       WHERE id = ${programId}
         AND (max_cap IS NULL OR max_cap <= 0)
         AND (upsize_max_cap IS NULL OR upsize_max_cap <= 0)
    `);
    if (writtenCount > 0) {
      return { currency: plan.guarded.partnerCurrency };
    }

    const first = await recordCapCurrency(plan.guarded.capCurrency);
    const { from, to } = plan.guarded;
    if (
      held.some(
        (entry) => String(entry.program._id ?? '') === String(before._id ?? ''),
      )
    ) {
      return {};
    }
    if (from === to) {
      if (first) held.push({ mode: 'on', program, change: plan.guarded });
      return {};
    }

    const currencyCond =
      before.currency == null
        ? pgSql`currency IS NULL`
        : pgSql`currency = ${String(before.currency)}`;
    const heldPayload = JSON.stringify({
      currency: to,
      kept: from,
      since: nowIso,
    });
    const recordedCount = await this.offersDb.execute(pgSql`
      UPDATE ${this.offersTable}
         SET partner_currency_held = ${heldPayload}::jsonb,
             updated_at = ${nowIso}::timestamptz
       WHERE id = ${programId}
         AND ${currencyCond}
         AND NOT (
           partner_currency_held IS NOT NULL
           AND partner_currency_held ->> 'currency' = ${to}
           AND partner_currency_held ->> 'kept' = ${from}
         )
    `);

    const stored = before.partner_currency_held as
      Record<string, unknown> | null | undefined;
    const isNew = recordedCount > 0;
    const sameRecord =
      stored != null && stored.currency === to && stored.kept === from;
    const entryDone = !isNew && sameRecord && stored.entry_at != null;
    const emailDone = !isNew && sameRecord && stored.reported_at != null;
    if (isNew || (sameRecord && !(entryDone && emailDone))) {
      held.push({
        mode: 'on',
        program,
        change: plan.guarded,
        record: { currency: to, kept: from, entryDone, emailDone },
      });
    }
    return {};
  }

  reportHeldCurrencies(
    activity: CatalogueActivityWriter | undefined,
    alerts: OpsAlertService | undefined,
    input: {
      actor: CatalogueActor;
      held: readonly HeldCapCurrency[];
      now: Date;
    },
  ): Promise<void> {
    const catalogueMarks = {
      claimHeldMark: async (
        record: HeldCurrencyRecord,
        mark: HeldCurrencyMark,
        at: Date,
      ): Promise<boolean> => {
        const id = String(record.programId).toLowerCase();
        const atIso = at.toISOString();
        const conds: PgSqlFragment[] = [
          pgSql`id = ${id}`,
          pgSql`partner_currency_held IS NOT NULL`,
          pgSql`partner_currency_held -> ${mark} IS NULL`,
        ];
        if (record.currency !== undefined) {
          conds.push(
            pgSql`partner_currency_held ->> 'currency' = ${record.currency}`,
          );
        }
        if (record.kept !== undefined) {
          conds.push(pgSql`partner_currency_held ->> 'kept' = ${record.kept}`);
        }
        const count = await this.offersDb.execute(pgSql`
          UPDATE ${this.offersTable}
             SET partner_currency_held = jsonb_set(
               partner_currency_held,
               ARRAY[${mark}]::text[],
               to_jsonb(${atIso}::text),
               true
             )
           WHERE ${pgJoin(conds, ' AND ')}
        `);
        return count > 0;
      },
      releaseHeldMark: async (
        record: HeldCurrencyRecord,
        mark: HeldCurrencyMark,
        at: Date,
      ): Promise<void> => {
        const id = String(record.programId).toLowerCase();
        const atIso = at.toISOString();
        const conds: PgSqlFragment[] = [
          pgSql`id = ${id}`,
          pgSql`partner_currency_held IS NOT NULL`,
          pgSql`partner_currency_held ->> ${mark} = ${atIso}`,
        ];
        if (record.currency !== undefined) {
          conds.push(
            pgSql`partner_currency_held ->> 'currency' = ${record.currency}`,
          );
        }
        if (record.kept !== undefined) {
          conds.push(pgSql`partner_currency_held ->> 'kept' = ${record.kept}`);
        }
        await this.offersDb.execute(pgSql`
          UPDATE ${this.offersTable}
             SET partner_currency_held = partner_currency_held - ${mark}
           WHERE ${pgJoin(conds, ' AND ')}
        `);
      },
    } as unknown as AffiliateCataloguePort;

    return reportHeldCapCurrencies(activity, alerts, {
      source: SOURCE,
      actor: input.actor,
      held: input.held,
      now: input.now,
      catalogue: catalogueMarks,
    });
  }

  async readFeedBaseline(): Promise<OptimiseFeedBaseline> {
    if (!this.baselinesDb) {
      return { count: null, unavailable: true };
    }
    try {
      const rows = await this.baselinesDb.query<BaselineSqlRow>(pgSql`
        SELECT last_good_count
          FROM ${this.baselinesTable}
         WHERE id = ${SOURCE}
         LIMIT 1
      `);
      return {
        count: wholeCount(rows[0]?.last_good_count),
        unavailable: false,
      };
    } catch (error) {
      logger.error(
        `Short-list guard: could not read the optimise baseline: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return { count: null, unavailable: true };
    }
  }

  async recordFeedVerdict(verdict: FeedVerdict, now: Date): Promise<void> {
    if (isFeedRefused(verdict) && verdict.why === 'baseline_unavailable') {
      return;
    }
    if (!this.baselinesDb) return;
    const nowIso = now.toISOString();
    try {
      if (isFeedRefused(verdict)) {
        await this.baselinesDb.execute(pgSql`
          INSERT INTO ${this.baselinesTable} (
            id, last_refused_count, last_refused_at, last_refused_why,
            created_at, updated_at, version
          ) VALUES (
            ${SOURCE}, ${verdict.feedCount}, ${nowIso}::timestamptz, ${verdict.why},
            ${nowIso}::timestamptz, ${nowIso}::timestamptz, 0
          )
          ON CONFLICT (id) DO UPDATE SET
            last_refused_count = EXCLUDED.last_refused_count,
            last_refused_at = EXCLUDED.last_refused_at,
            last_refused_why = EXCLUDED.last_refused_why,
            updated_at = EXCLUDED.updated_at
        `);
      } else {
        await this.baselinesDb.execute(pgSql`
          INSERT INTO ${this.baselinesTable} (
            id, last_good_count, last_good_at,
            created_at, updated_at, version
          ) VALUES (
            ${SOURCE}, ${verdict.feedCount}, ${nowIso}::timestamptz,
            ${nowIso}::timestamptz, ${nowIso}::timestamptz, 0
          )
          ON CONFLICT (id) DO UPDATE SET
            last_good_count = EXCLUDED.last_good_count,
            last_good_at = EXCLUDED.last_good_at,
            updated_at = EXCLUDED.updated_at
        `);
      }
    } catch (error) {
      logger.error(
        `Short-list guard: could not save the optimise run: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async hideMissing(
    ids: readonly number[],
    patch: Record<string, unknown>,
    actor: CatalogueActor,
    now: Date,
  ): Promise<OptimiseHideRow[]> {
    const idExclusion =
      ids.length > 0
        ? pgSql`AND (offer_id IS NULL OR NOT (offer_id = ANY(${ids.map(String)}::bigint[])))`
        : pgSql``;

    const newlyHidden = await this.offersDb.query<{
      id: string;
      offer_id: string | null;
      source: string | null;
      brand_id: string | null;
      offer_name: string | null;
      offer_name_display: string | null;
      disabled: boolean | null;
      status: string | null;
      cashback_allowed: boolean | null;
    }>(pgSql`
      SELECT id, offer_id, source, brand_id, offer_name, offer_name_display,
             disabled, status, cashback_allowed
        FROM ${this.offersTable}
       WHERE source = ${SOURCE}
         ${idExclusion}
         AND partner_availability IS DISTINCT FROM 'unavailable'
    `);

    const buildPatchAssignments = (fields: Record<string, unknown>) => {
      const parts: PgSqlFragment[] = [];
      for (const [key, value] of Object.entries(fields)) {
        if (value === undefined) continue;
        const spec = OFFER_COLUMNS[key];
        if (!spec) throw new Error(`Unsupported offer column: ${key}`);
        parts.push(
          pgSql`${pgRaw(quotedCol(spec.column))} = ${encodeOfferValue(spec.kind, value)}`,
        );
      }
      if (!Object.prototype.hasOwnProperty.call(fields, 'updatedAt')) {
        parts.push(pgSql`updated_at = ${now.toISOString()}::timestamptz`);
      }
      return parts;
    };

    if (newlyHidden.length > 0) {
      const targetIds = newlyHidden.map((row) => row.id);
      const liveSet = buildPatchAssignments({
        ...patch,
        ...partnerHiddenFields('partner_dropped', actor, now, true),
      });
      await this.offersDb.execute(pgSql`
        UPDATE ${this.offersTable}
           SET ${pgJoin(liveSet, ', ')}
         WHERE id = ANY(${targetIds}::text[])
           AND ${ACTIVE_OFFER_SQL}
      `);

      const nonLiveSet = buildPatchAssignments({
        ...patch,
        ...partnerHiddenFields('partner_dropped', actor, now, false),
      });
      await this.offersDb.execute(pgSql`
        UPDATE ${this.offersTable}
           SET ${pgJoin(nonLiveSet, ', ')}
         WHERE id = ANY(${targetIds}::text[])
           AND partner_availability IS DISTINCT FROM 'unavailable'
      `);
    }

    const stampSet = buildPatchAssignments(patch);
    await this.offersDb.execute(pgSql`
      UPDATE ${this.offersTable}
         SET ${pgJoin(stampSet, ', ')}
       WHERE source = ${SOURCE}
         ${idExclusion}
    `);

    return newlyHidden.map((row) => {
      const offerId = row.offer_id === null ? undefined : Number(row.offer_id);
      const live =
        row.disabled !== true &&
        row.status !== 'pending_review' &&
        row.status !== 'rejected' &&
        row.cashback_allowed !== false;
      return {
        _id: row.id,
        ...(offerId === undefined ? {} : { offer_id: offerId }),
        source: row.source ?? null,
        brand_id: row.brand_id ?? null,
        name: catalogueRowName({
          offer_name: row.offer_name,
          offer_name_display: row.offer_name_display,
          offer_id: offerId,
        }),
        live,
      };
    });
  }

  async findDeeplink(
    identity: OptimiseDeeplinkIdentity,
  ): Promise<OptimiseCachedLink | null> {
    const userId = parseUserObjectId(identity.userId);
    const rows = await this.deeplinksDb.query<DeeplinkSqlRow>(pgSql`
      SELECT id, deeplink
        FROM ${this.deeplinksTable}
       WHERE source = ${SOURCE}
         AND source_kind = 'string'
         AND user_id = ${userId}
         AND user_id_kind = 'objectid'
         AND offer_id = ${String(identity.offerId)}::bigint
         AND offer_id_kind = 'number'
         AND merchant_id = ${String(identity.merchantId)}::bigint
         AND destination_hash = ${identity.destinationHash}
         AND destination_hash_kind = 'string'
       LIMIT 1
    `);
    const row = rows[0];
    if (!row?.deeplink) return null;
    return { id: row.id, deeplink: row.deeplink };
  }

  async insertDeeplink(
    doc: OptimiseDeeplinkInsert,
  ): Promise<{ deeplink: string }> {
    const userId = parseUserObjectId(doc.userId);
    const id = new Types.ObjectId().toHexString();
    const nowIso = new Date().toISOString();
    const hasDestination = Boolean(doc.destinationUrl);

    await this.deeplinksDb.execute(pgSql`
      INSERT INTO ${this.deeplinksTable} (
        id,
        source, source_kind,
        user_id, user_id_kind,
        offer_id, offer_id_kind,
        merchant_id,
        destination_hash, destination_hash_kind,
        deeplink,
        destination_url, destination_url_kind,
        click_date, click_date_kind,
        created_at, updated_at
      ) VALUES (
        ${id},
        ${SOURCE}, 'string',
        ${userId}, 'objectid',
        ${String(doc.offerId)}::bigint, 'number',
        ${String(doc.merchantId)}::bigint,
        ${doc.destinationHash}, 'string',
        ${doc.deeplink},
        ${hasDestination ? doc.destinationUrl! : null},
        ${hasDestination ? 'string' : null},
        ARRAY[${nowIso}]::timestamptz[], 'array',
        ${nowIso}::timestamptz, ${nowIso}::timestamptz
      )
    `);
    return { deeplink: doc.deeplink };
  }

  async appendTap(id: string): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.deeplinksDb.execute(pgSql`
      UPDATE ${this.deeplinksTable}
         SET click_date = array_append(
               COALESCE(click_date, ARRAY[]::timestamptz[]),
               ${nowIso}::timestamptz
             ),
             click_date_kind = 'array',
             updated_at = ${nowIso}::timestamptz
       WHERE id = ${id.toLowerCase()}
    `);
  }
}
