import { Injectable } from '@nestjs/common';
import { Types, type ClientSession } from 'mongoose';
import type { Pool } from 'pg';

import type { AdminV2MaxCapCurrency } from '@gogocash/contracts';
import type { BrandMainLink } from 'src/brand/schemas/brand.schema';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  BRAND_MINT_CIRCUIT_COOLDOWN_MS,
  BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
} from 'src/involve/brand-mint-circuit';
import {
  trackingHopPersistFields,
  type InvolveTrackingHopObservation,
} from 'src/involve/involve-tracking-hop';
import { appliedByFields } from 'src/involve/involve-tracking-liveness-persist';
import {
  manualFeeFlagBefore,
  manualFeeFlagPercent,
} from 'src/offer/program-fee-mode';
import type { PartnerHiddenReason } from 'src/offer/schemas/offer.schema';

import {
  AffiliateCataloguePort,
  type AutoLiveCandidateRow,
  type AutoReturnCandidateRow,
  type AutoReturnStampRow,
  type BackupLinkRow,
  type BrandLogoRow,
  type CapCurrencyProgramRow,
  type CatalogueSweepRow,
  type HeldCurrencyMark,
  type HeldCurrencyRecord,
  type MintTargetRow,
} from './affiliate-catalogue.port';
import type { AutoReturnNetwork } from './catalogue-auto-return.service';
import {
  isFeedRefused,
  partnerHiddenFields,
  type CatalogueActor,
  type CatalogueSweepSource,
  type FeedVerdict,
} from './catalogue-visibility';
import type { MultiLinkCandidate } from './multi-link-brands';

const HEX_OBJECT_ID = /^[0-9a-f]{24}$/i;

function utcCol(col: string, alias = col): PgRawSql {
  return pgRaw(
    `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${alias}`,
  );
}

const ACTIVE_OFFER_SQL = pgRaw(`(
  disabled IS DISTINCT FROM true
  AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
  AND partner_availability IS DISTINCT FROM 'unavailable'
  AND cashback_allowed IS DISTINCT FROM false
)`);

const WAITING_ROW_SQL = pgRaw(`(
  source = 'involve'
  AND sync_mode = 'managed'
  AND status = 'pending_review'
  AND disabled IS TRUE
  AND reviewed_at IS NULL
)`);

function liveRowSql(network: AutoReturnNetwork): PgRawSql {
  return network === 'involve'
    ? pgRaw(`(
        (source = 'involve' OR source IS NULL)
        AND disabled IS DISTINCT FROM true
        AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
        AND cashback_allowed IS DISTINCT FROM false
      )`)
    : pgRaw(`(
        source = 'optimise'
        AND disabled IS DISTINCT FROM true
        AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
        AND cashback_allowed IS DISTINCT FROM false
      )`);
}

function mintCircuitNotOpenSql(now: Date): PgSqlFragment {
  const cutoffIso = new Date(
    now.getTime() - BRAND_MINT_CIRCUIT_COOLDOWN_MS,
  ).toISOString();
  return pgSql`(
    consecutive_mint_failures IS NULL
    OR consecutive_mint_failures < ${BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD}
    OR mint_circuit_last_failure_at <= ${cutoffIso}::timestamptz
  )`;
}

function objectIdHex(id: unknown): string | null {
  if (id instanceof Types.ObjectId) return id.toHexString();
  if (typeof id === 'string' && HEX_OBJECT_ID.test(id)) {
    return id.toLowerCase();
  }
  return null;
}

function toObjectId(id: unknown): Types.ObjectId {
  if (id instanceof Types.ObjectId) return id;
  return new Types.ObjectId(String(id));
}

function parseNum(
  value: string | number | null | undefined,
): number | undefined {
  if (value === null || value === undefined) return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function parseUtcDate(value: string | null | undefined): Date | undefined {
  if (value === null || value === undefined) return undefined;
  return new Date(value);
}

function setIfPresent(
  out: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (value !== null && value !== undefined) {
    out[key] = value;
  }
}

function reviveHeldRecord(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return raw;
  }
  const rec = { ...(raw as Record<string, unknown>) };
  for (const field of ['since', 'entry_at', 'reported_at'] as const) {
    const val = rec[field];
    if (typeof val === 'string') {
      const d = new Date(val);
      if (!Number.isNaN(d.getTime())) rec[field] = d;
    }
  }
  return rec;
}

function reviveMainLinks(raw: unknown): BrandMainLink[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.map((entry) => {
    if (entry === null || typeof entry !== 'object') {
      return entry as BrandMainLink;
    }
    const item = { ...(entry as Record<string, unknown>) };
    if (
      typeof item.offer_id === 'string' &&
      HEX_OBJECT_ID.test(item.offer_id)
    ) {
      item.offer_id = new Types.ObjectId(item.offer_id);
    }
    if (typeof item.set_at === 'string') {
      const d = new Date(item.set_at);
      if (!Number.isNaN(d.getTime())) item.set_at = d;
    }
    return item as unknown as BrandMainLink;
  });
}

type OfferColumnType =
  'text' | 'bigint' | 'boolean' | 'decimal' | 'timestamptz';

const OFFER_FILTER_COLUMNS: Readonly<
  Record<string, { col: PgRawSql; type: OfferColumnType }>
> = {
  _id: { col: pgRaw('id'), type: 'text' },
  id: { col: pgRaw('id'), type: 'text' },
  source: { col: pgRaw('source'), type: 'text' },
  offer_id: { col: pgRaw('offer_id'), type: 'bigint' },
  merchant_id: { col: pgRaw('merchant_id'), type: 'bigint' },
  provider_offer_id: { col: pgRaw('provider_offer_id'), type: 'bigint' },
  provider_merchant_id: { col: pgRaw('provider_merchant_id'), type: 'bigint' },
  brand_id: { col: pgRaw('brand_id'), type: 'text' },
  status: { col: pgRaw('status'), type: 'text' },
  disabled: { col: pgRaw('disabled'), type: 'boolean' },
  cashback_allowed: { col: pgRaw('cashback_allowed'), type: 'boolean' },
  partner_availability: { col: pgRaw('partner_availability'), type: 'text' },
  sync_mode: { col: pgRaw('sync_mode'), type: 'text' },
  tracking_liveness_skip_auto_hide: {
    col: pgRaw('tracking_liveness_skip_auto_hide'),
    type: 'boolean',
  },
  partner_hidden_reason: { col: pgRaw('partner_hidden_reason'), type: 'text' },
  fee_mode: { col: pgRaw('fee_mode'), type: 'text' },
};

function normalizeFilterScalar(value: unknown, type: OfferColumnType): unknown {
  if (type === 'text' && value instanceof Types.ObjectId) {
    return value.toHexString();
  }
  return value;
}

function filterArraySql(
  col: PgRawSql,
  type: OfferColumnType,
  values: readonly unknown[],
): PgSqlFragment {
  const nonNull = values
    .filter((v) => v !== null && v !== undefined)
    .map((v) => normalizeFilterScalar(v, type));
  const hasNull = values.some((v) => v === null);

  if (nonNull.length === 0) {
    return hasNull ? pgSql`${col} IS NULL` : pgSql`FALSE`;
  }
  const typedArray =
    type === 'bigint'
      ? pgSql`${nonNull.map(Number)}::bigint[]`
      : type === 'boolean'
        ? pgSql`${nonNull.map(Boolean)}::boolean[]`
        : pgSql`${nonNull.map(String)}::text[]`;

  return hasNull
    ? pgSql`(${col} IS NULL OR ${col} = ANY(${typedArray}))`
    : pgSql`${col} = ANY(${typedArray})`;
}

function fieldConditionToSql(key: string, cond: unknown): PgSqlFragment {
  const spec = OFFER_FILTER_COLUMNS[key];
  if (!spec) {
    throw new Error(`Unsupported offer filter field: ${key}`);
  }
  const { col, type } = spec;

  if (cond === null) {
    return pgSql`${col} IS NULL`;
  }
  if (
    typeof cond === 'string' ||
    typeof cond === 'number' ||
    typeof cond === 'boolean' ||
    cond instanceof Types.ObjectId
  ) {
    return pgSql`${col} = ${normalizeFilterScalar(cond, type)}`;
  }
  if (typeof cond === 'object' && cond !== null && !Array.isArray(cond)) {
    const ops = cond as Record<string, unknown>;
    const parts: PgSqlFragment[] = [];
    for (const [op, val] of Object.entries(ops)) {
      if (op === '$in' && Array.isArray(val)) {
        parts.push(filterArraySql(col, type, val));
      } else if (op === '$nin' && Array.isArray(val)) {
        parts.push(
          pgSql`(${col} IS NULL OR NOT (${filterArraySql(col, type, val)}))`,
        );
      } else if (op === '$ne') {
        if (val === null) {
          parts.push(pgSql`${col} IS NOT NULL`);
        } else {
          parts.push(
            pgSql`${col} IS DISTINCT FROM ${normalizeFilterScalar(val, type)}`,
          );
        }
      } else if (op === '$exists') {
        parts.push(val ? pgSql`${col} IS NOT NULL` : pgSql`${col} IS NULL`);
      } else {
        throw new Error(`Unsupported offer filter operator: ${op}`);
      }
    }
    return parts.length > 0 ? pgJoin(parts, ' AND ') : pgSql`TRUE`;
  }
  throw new Error(`Unsupported offer filter value for ${key}`);
}

function offerFilterToSql(filter: Record<string, unknown>): PgSqlFragment {
  const clauses: PgSqlFragment[] = [];
  for (const [key, value] of Object.entries(filter)) {
    if (key === '$and' && Array.isArray(value)) {
      const sub = value.map((item) =>
        offerFilterToSql(item as Record<string, unknown>),
      );
      clauses.push(sub.length > 0 ? pgJoin(sub, ' AND ') : pgSql`TRUE`);
    } else if (key === '$or' && Array.isArray(value)) {
      const sub = value.map((item) =>
        offerFilterToSql(item as Record<string, unknown>),
      );
      clauses.push(
        sub.length > 0 ? pgSql`(${pgJoin(sub, ' OR ')})` : pgSql`FALSE`,
      );
    } else if (key === '$nor' && Array.isArray(value)) {
      const sub = value.map((item) =>
        offerFilterToSql(item as Record<string, unknown>),
      );
      clauses.push(
        sub.length > 0
          ? pgSql`(${pgJoin(sub, ' OR ')}) IS NOT TRUE`
          : pgSql`TRUE`,
      );
    } else {
      clauses.push(fieldConditionToSql(key, value));
    }
  }
  return clauses.length > 0 ? pgJoin(clauses, ' AND ') : pgSql`TRUE`;
}

type PatchValueKind =
  | 'text'
  | 'boolean'
  | 'bigint'
  | 'integer'
  | 'decimal'
  | 'timestamptz'
  | 'jsonb'
  | 'text[]';

const OFFER_PATCH_COLUMNS: Readonly<
  Record<string, { col: PgRawSql; kind: PatchValueKind }>
> = {
  offer_name: { col: pgRaw('offer_name'), kind: 'text' },
  offer_name_display: { col: pgRaw('offer_name_display'), kind: 'text' },
  description: { col: pgRaw('description'), kind: 'text' },
  preview_url: { col: pgRaw('preview_url'), kind: 'text' },
  tracking_link: { col: pgRaw('tracking_link'), kind: 'text' },
  currency: { col: pgRaw('currency'), kind: 'text' },
  cap_currency: { col: pgRaw('cap_currency'), kind: 'text' },
  commissions: { col: pgRaw('commissions'), kind: 'jsonb' },
  special_commissions: { col: pgRaw('special_commissions'), kind: 'jsonb' },
  commission_store: { col: pgRaw('commission_store'), kind: 'decimal' },
  max_cap: { col: pgRaw('max_cap'), kind: 'decimal' },
  product_type: { col: pgRaw('product_type'), kind: 'jsonb' },
  all_product_types: { col: pgRaw('all_product_types'), kind: 'boolean' },
  upsize_start_date: { col: pgRaw('upsize_start_date'), kind: 'text' },
  upsize_end_date: { col: pgRaw('upsize_end_date'), kind: 'text' },
  upsize_start_time: { col: pgRaw('upsize_start_time'), kind: 'text' },
  upsize_end_time: { col: pgRaw('upsize_end_time'), kind: 'text' },
  upsize_special_commission: {
    col: pgRaw('upsize_special_commission'),
    kind: 'decimal',
  },
  upsize_max_cap: { col: pgRaw('upsize_max_cap'), kind: 'decimal' },
  upsize_all_product_types: {
    col: pgRaw('upsize_all_product_types'),
    kind: 'boolean',
  },
  upsize_product_types: { col: pgRaw('upsize_product_types'), kind: 'jsonb' },
  tracking_days: { col: pgRaw('tracking_days'), kind: 'decimal' },
  fee_mode: { col: pgRaw('fee_mode'), kind: 'text' },
  disabled: { col: pgRaw('disabled'), kind: 'boolean' },
  status: { col: pgRaw('status'), kind: 'text' },
  cashback_allowed: { col: pgRaw('cashback_allowed'), kind: 'boolean' },
  partner_availability: { col: pgRaw('partner_availability'), kind: 'text' },
  partner_last_synced_at: {
    col: pgRaw('partner_last_synced_at'),
    kind: 'timestamptz',
  },
  partner_last_sync_state: {
    col: pgRaw('partner_last_sync_state'),
    kind: 'text',
  },
  partner_last_sync_error: {
    col: pgRaw('partner_last_sync_error'),
    kind: 'text',
  },
  partner_hidden_reason: { col: pgRaw('partner_hidden_reason'), kind: 'text' },
  partner_hidden_at: { col: pgRaw('partner_hidden_at'), kind: 'timestamptz' },
  partner_hidden_by_type: {
    col: pgRaw('partner_hidden_by_type'),
    kind: 'text',
  },
  partner_hidden_by_id: { col: pgRaw('partner_hidden_by_id'), kind: 'text' },
  partner_hidden_by_label: {
    col: pgRaw('partner_hidden_by_label'),
    kind: 'text',
  },
  partner_hidden_was_live: {
    col: pgRaw('partner_hidden_was_live'),
    kind: 'boolean',
  },
  tracking_hop_class: { col: pgRaw('tracking_hop_class'), kind: 'text' },
  tracking_hop_probed_at: {
    col: pgRaw('tracking_hop_probed_at'),
    kind: 'timestamptz',
  },
  tracking_hop_status: { col: pgRaw('tracking_hop_status'), kind: 'integer' },
  tracking_hop_host: { col: pgRaw('tracking_hop_host'), kind: 'text' },
  tracking_hop_error: { col: pgRaw('tracking_hop_error'), kind: 'text' },
  tracking_hop_remap_previous_offer_id: {
    col: pgRaw('tracking_hop_remap_previous_offer_id'),
    kind: 'bigint',
  },
  tracking_hop_remap_next_offer_id: {
    col: pgRaw('tracking_hop_remap_next_offer_id'),
    kind: 'bigint',
  },
  tracking_liveness_applied_by_type: {
    col: pgRaw('tracking_liveness_applied_by_type'),
    kind: 'text',
  },
  tracking_liveness_applied_by_id: {
    col: pgRaw('tracking_liveness_applied_by_id'),
    kind: 'text',
  },
  tracking_liveness_applied_by_label: {
    col: pgRaw('tracking_liveness_applied_by_label'),
    kind: 'text',
  },
  tracking_liveness_applied_at: {
    col: pgRaw('tracking_liveness_applied_at'),
    kind: 'timestamptz',
  },
  countries: { col: pgRaw('countries'), kind: 'text' },
  countries_iso: { col: pgRaw('countries_iso'), kind: 'jsonb' },
  is_global: { col: pgRaw('is_global'), kind: 'boolean' },
  merchant_domains: { col: pgRaw('merchant_domains'), kind: 'text[]' },
};

function patchAssignment(key: string, value: unknown): PgSqlFragment {
  const spec = OFFER_PATCH_COLUMNS[key];
  if (!spec) {
    throw new Error(`Unsupported offer patch column: ${key}`);
  }
  const { col, kind } = spec;
  if (value === null) {
    return pgSql`${col} = NULL`;
  }
  switch (kind) {
    case 'timestamptz': {
      const iso = value instanceof Date ? value.toISOString() : String(value);
      return pgSql`${col} = ${iso}::timestamptz`;
    }
    case 'decimal': {
      const num = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(num)) {
        throw new Error(`Non-finite decimal value for ${key}`);
      }
      return pgSql`${col} = ${String(num)}::numeric`;
    }
    case 'jsonb':
      return pgSql`${col} = ${JSON.stringify(value)}::jsonb`;
    case 'bigint':
      return pgSql`${col} = ${Number(value)}::bigint`;
    case 'integer':
      return pgSql`${col} = ${Math.trunc(Number(value))}::integer`;
    case 'boolean':
      return pgSql`${col} = ${Boolean(value)}`;
    case 'text[]':
      return pgSql`${col} = ${(value as string[]).map(String)}::text[]`;
    case 'text':
      return pgSql`${col} = ${String(value)}`;
  }
}

function buildPatchSetSql(patch: Record<string, unknown>): PgSqlFragment {
  const assignments = Object.entries(patch)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => patchAssignment(key, value));
  if (assignments.length === 0) {
    throw new Error('Empty offer patch');
  }
  return pgJoin(assignments, ', ');
}

const FULL_OFFER_COLUMNS_SQL = pgSql`
  id,
  offer_id::text AS offer_id,
  merchant_id::text AS merchant_id,
  offer_name, description, preview_url, merchant_domains, shop_now_url,
  allows_deep_linking, is_require_approval, currency, cap_currency,
  logo, logo_asset, lookup_value,
  validation_terms::text AS validation_terms,
  payment_terms::text AS payment_terms,
  tracking_period_mode, tracking_mode, confirm_mode,
  tracking_days::text AS tracking_days,
  confirm_days::text AS confirm_days,
  flow_type, tracking_subtitle, confirm_subtitle,
  ${utcCol('datetime_updated')}, ${utcCol('datetime_created')},
  marketplace_store_offer, categories, categories_normalized,
  countries, countries_iso, commissions, special_commissions, tracking_link,
  provider_offer_id::text AS provider_offer_id,
  provider_merchant_id::text AS provider_merchant_id,
  manual_policy_reserved_by_offer_id::text AS manual_policy_reserved_by_offer_id,
  commission_tracking, tracking_type, directory_page,
  logo_desktop, logo_mobile, offer_name_display, brand_color,
  banner, banner_asset, logo_circle, disabled,
  commission_store::text AS commission_store,
  fee_mode, competitor_rates,
  max_cap::text AS max_cap,
  banner_mobile, "type", extra_store, extra_store_sort,
  extra_point::text AS extra_point,
  product_type, all_product_types,
  upsize_start_date, upsize_end_date, upsize_start_time, upsize_end_time,
  upsize_special_commission::text AS upsize_special_commission,
  upsize_max_cap::text AS upsize_max_cap,
  partner_currency_held, upsize_all_product_types, upsize_product_types,
  source, sync_mode, provider_external_id,
  partner_display_name, partner_description, partner_availability,
  ${utcCol('partner_last_synced_at')},
  partner_last_sync_state, partner_last_sync_error,
  partner_hidden_reason,
  ${utcCol('partner_hidden_at')},
  partner_hidden_by_type, partner_hidden_by_id, partner_hidden_by_label,
  partner_hidden_was_live,
  tracking_hop_class,
  ${utcCol('tracking_hop_probed_at')},
  tracking_hop_status, tracking_hop_host, tracking_hop_error,
  tracking_hop_remap_previous_offer_id::text AS tracking_hop_remap_previous_offer_id,
  tracking_hop_remap_next_offer_id::text AS tracking_hop_remap_next_offer_id,
  ${utcCol('tracking_relinked_at')},
  tracking_relink_from_offer_id::text AS tracking_relink_from_offer_id,
  tracking_relink_to_offer_id::text AS tracking_relink_to_offer_id,
  tracking_liveness_applied_by_type, tracking_liveness_applied_by_id,
  tracking_liveness_applied_by_label,
  ${utcCol('tracking_liveness_applied_at')},
  tracking_liveness_unhide_override_reason, tracking_liveness_skip_auto_hide,
  cashback_allowed, consecutive_mint_failures,
  ${utcCol('mint_circuit_last_failure_at')},
  ${utcCol('mint_circuit_updated_at')},
  affiliate_network_id, deeplink_store_id, status, reviewed_by,
  ${utcCol('reviewed_at')},
  rejection_reason,
  ${utcCol('ops_alerted_at')},
  brand_id, is_global, is_platform, default_country, policy_category_id,
  custom_terms, note_to_user, app_deeplink, offer_display_tags,
  ${utcCol('created_at')}, ${utcCol('updated_at')}
`;

function mapFullOfferRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id as string),
  };
  const bigintKeys = [
    'offer_id',
    'merchant_id',
    'provider_offer_id',
    'provider_merchant_id',
    'manual_policy_reserved_by_offer_id',
    'tracking_hop_remap_previous_offer_id',
    'tracking_hop_remap_next_offer_id',
    'tracking_relink_from_offer_id',
    'tracking_relink_to_offer_id',
  ] as const;
  const decimalKeys = [
    'validation_terms',
    'payment_terms',
    'tracking_days',
    'confirm_days',
    'commission_store',
    'max_cap',
    'extra_point',
    'upsize_special_commission',
    'upsize_max_cap',
  ] as const;
  const dateKeys = [
    'datetime_updated',
    'datetime_created',
    'partner_last_synced_at',
    'partner_hidden_at',
    'tracking_hop_probed_at',
    'tracking_relinked_at',
    'tracking_liveness_applied_at',
    'mint_circuit_last_failure_at',
    'mint_circuit_updated_at',
    'reviewed_at',
    'ops_alerted_at',
  ] as const;
  const skip = new Set<string>([
    'id',
    'brand_id',
    'partner_currency_held',
    'created_at',
    'updated_at',
    ...bigintKeys,
    ...decimalKeys,
    ...dateKeys,
  ]);

  if (typeof row.brand_id === 'string') {
    out.brand_id = new Types.ObjectId(row.brand_id);
  }
  for (const k of bigintKeys) {
    setIfPresent(out, k, parseNum(row[k] as string | null));
  }
  for (const k of decimalKeys) {
    setIfPresent(out, k, parseNum(row[k] as string | null));
  }
  for (const k of dateKeys) {
    setIfPresent(out, k, parseUtcDate(row[k] as string | null));
  }
  if (
    row.partner_currency_held !== null &&
    row.partner_currency_held !== undefined
  ) {
    out.partner_currency_held = reviveHeldRecord(row.partner_currency_held);
  }
  setIfPresent(out, 'createdAt', parseUtcDate(row.created_at as string | null));
  setIfPresent(out, 'updatedAt', parseUtcDate(row.updated_at as string | null));

  for (const [k, v] of Object.entries(row)) {
    if (!skip.has(k)) {
      setIfPresent(out, k, v);
    }
  }
  return out;
}

/** Direct-`pg` implementation of {@link AffiliateCataloguePort}. */
@Injectable()
export class PostgresAffiliateCatalogueAdapter extends AffiliateCataloguePort {
  private readonly poolExecutor: PgPoolExecutor;
  private readonly offersTable: PgRawSql;
  private readonly brandsTable: PgRawSql;
  private readonly baselinesTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;

  constructor(
    pool: Pool,
    schema?: string,
    private readonly hasFeeRates = true,
  ) {
    super();
    this.poolExecutor = toPgPoolExecutor(pool);
    this.offersTable = pgTable('offers', schema);
    this.brandsTable = pgTable('brands', schema);
    this.baselinesTable = pgTable('partner_feed_baselines', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
  }

  private executorFor(
    session?: ClientSession | TransactionToken,
  ): PgQueryExecutor {
    if (!session) return this.poolExecutor;
    return postgresExecutorOf(session as unknown as TransactionToken);
  }

  async readFeedBaseline(source: CatalogueSweepSource): Promise<unknown> {
    const row = await this.poolExecutor.queryOne<{
      last_good_count: number | null;
    }>(pgSql`
      SELECT last_good_count
      FROM ${this.baselinesTable}
      WHERE id = ${source}
    `);
    return row && row.last_good_count !== null
      ? row.last_good_count
      : undefined;
  }

  async recordFeedVerdict(
    source: CatalogueSweepSource,
    verdict: FeedVerdict,
    now: Date,
  ): Promise<void> {
    if (isFeedRefused(verdict) && verdict.why === 'baseline_unavailable') {
      return;
    }
    const nowIso = now.toISOString();
    if (isFeedRefused(verdict)) {
      await this.poolExecutor.execute(pgSql`
        INSERT INTO ${this.baselinesTable} (
          id, last_refused_count, last_refused_at, last_refused_why, created_at, updated_at
        ) VALUES (
          ${source},
          ${verdict.feedCount},
          ${nowIso}::timestamptz,
          ${verdict.why},
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
        ON CONFLICT (id) DO UPDATE SET
          last_refused_count = EXCLUDED.last_refused_count,
          last_refused_at = EXCLUDED.last_refused_at,
          last_refused_why = EXCLUDED.last_refused_why,
          updated_at = EXCLUDED.updated_at
      `);
      return;
    }
    await this.poolExecutor.execute(pgSql`
      INSERT INTO ${this.baselinesTable} (
        id, last_good_count, last_good_at, created_at, updated_at
      ) VALUES (
        ${source},
        ${verdict.feedCount},
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      ON CONFLICT (id) DO UPDATE SET
        last_good_count = EXCLUDED.last_good_count,
        last_good_at = EXCLUDED.last_good_at,
        updated_at = EXCLUDED.updated_at
    `);
  }

  async hideProgrammesMissingFromFeed(input: {
    filter: Record<string, unknown>;
    patch: Record<string, unknown>;
    actor: CatalogueActor;
    now: Date;
    session?: ClientSession | TransactionToken;
  }): Promise<CatalogueSweepRow[]> {
    const db = this.executorFor(input.session);
    const filterSql = offerFilterToSql(input.filter);

    const rows = await db.query<{
      id: string;
      offer_id: string | null;
      source: string | null;
      brand_id: string | null;
      offer_name: string | null;
      offer_name_display: string | null;
      status: string | null;
      disabled: boolean | null;
      cashback_allowed: boolean | null;
    }>(pgSql`
      SELECT id, offer_id::text AS offer_id, source, brand_id, offer_name,
             offer_name_display, status, disabled, cashback_allowed
      FROM ${this.offersTable}
      WHERE (${filterSql})
        AND partner_availability IS DISTINCT FROM 'unavailable'
    `);

    if (rows.length > 0) {
      const ids = rows.map((row) => row.id);
      const liveSet = buildPatchSetSql({
        ...input.patch,
        ...partnerHiddenFields('partner_dropped', input.actor, input.now, true),
      });
      await db.execute(pgSql`
        UPDATE ${this.offersTable}
        SET ${liveSet}
        WHERE id = ANY(${ids}::text[])
          AND ${ACTIVE_OFFER_SQL}
      `);

      const nonLiveSet = buildPatchSetSql({
        ...input.patch,
        ...partnerHiddenFields(
          'partner_dropped',
          input.actor,
          input.now,
          false,
        ),
      });
      await db.execute(pgSql`
        UPDATE ${this.offersTable}
        SET ${nonLiveSet}
        WHERE id = ANY(${ids}::text[])
          AND partner_availability IS DISTINCT FROM 'unavailable'
      `);
    }

    const finalSet = buildPatchSetSql(input.patch);
    await db.execute(pgSql`
      UPDATE ${this.offersTable}
      SET ${finalSet}
      WHERE ${filterSql}
    `);

    return rows.map((row) => {
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(row.id),
      };
      setIfPresent(out, 'offer_id', parseNum(row.offer_id));
      setIfPresent(out, 'source', row.source);
      if (row.brand_id !== null) {
        out.brand_id = new Types.ObjectId(row.brand_id);
      }
      setIfPresent(out, 'offer_name', row.offer_name);
      setIfPresent(out, 'offer_name_display', row.offer_name_display);
      setIfPresent(out, 'status', row.status);
      setIfPresent(out, 'disabled', row.disabled);
      setIfPresent(out, 'cashback_allowed', row.cashback_allowed);
      return out as CatalogueSweepRow;
    });
  }

  async clearPartnerCurrencyHeld(
    programId: unknown,
    session?: ClientSession | TransactionToken,
  ): Promise<void> {
    const idHex = objectIdHex(programId);
    if (!idHex) return;
    await this.executorFor(session).execute(pgSql`
      UPDATE ${this.offersTable}
      SET partner_currency_held = NULL
      WHERE id = ${idHex}
    `);
  }

  async writeGuardedCurrency(
    programId: unknown,
    partnerCurrency: unknown,
    session?: ClientSession | TransactionToken,
  ): Promise<boolean> {
    const idHex = objectIdHex(programId);
    if (!idHex) return false;
    const currencyVal =
      partnerCurrency === null || partnerCurrency === undefined
        ? null
        : String(partnerCurrency);
    const affected = await this.executorFor(session).execute(pgSql`
      UPDATE ${this.offersTable}
      SET currency = ${currencyVal},
          cap_currency = NULL,
          partner_currency_held = NULL
      WHERE id = ${idHex}
        AND (max_cap IS NULL OR max_cap <= 0)
        AND (upsize_max_cap IS NULL OR upsize_max_cap <= 0)
    `);
    return affected > 0;
  }

  async recordCapCurrency(
    programId: unknown,
    capCurrency: AdminV2MaxCapCurrency,
    session?: ClientSession | TransactionToken,
  ): Promise<boolean> {
    const idHex = objectIdHex(programId);
    if (!idHex) return false;
    const affected = await this.executorFor(session).execute(pgSql`
      UPDATE ${this.offersTable}
      SET cap_currency = ${capCurrency}
      WHERE id = ${idHex}
        AND cap_currency IS NULL
    `);
    return affected > 0;
  }

  async recordPartnerCurrencyHeld(
    input: {
      programId: unknown;
      storedCurrency: unknown;
      currency: string;
      kept: string;
    },
    session?: ClientSession | TransactionToken,
  ): Promise<boolean> {
    const idHex = objectIdHex(input.programId);
    if (!idHex) return false;
    const currencyFilter =
      input.storedCurrency === undefined || input.storedCurrency === null
        ? pgSql`currency IS NULL`
        : pgSql`currency = ${String(input.storedCurrency)}`;
    const nowIso = new Date().toISOString();
    const heldJson = JSON.stringify({
      currency: input.currency,
      kept: input.kept,
      since: nowIso,
    });
    const affected = await this.executorFor(session).execute(pgSql`
      UPDATE ${this.offersTable}
      SET partner_currency_held = ${heldJson}::jsonb
      WHERE id = ${idHex}
        AND ${currencyFilter}
        AND NOT (
          partner_currency_held IS NOT NULL
          AND partner_currency_held ->> 'currency' = ${input.currency}
          AND partner_currency_held ->> 'kept' = ${input.kept}
        )
    `);
    return affected > 0;
  }

  async findCapPrograms(input: {
    offerId: number;
    sources: readonly (string | null)[];
  }): Promise<CapCurrencyProgramRow[]> {
    const sourceFilter = filterArraySql(pgRaw('source'), 'text', input.sources);
    const rows = await this.poolExecutor.query<{
      id: string;
      currency: string | null;
      cap_currency: string | null;
      max_cap: string | null;
      upsize_max_cap: string | null;
    }>(pgSql`
      SELECT id, currency, cap_currency,
             max_cap::text AS max_cap,
             upsize_max_cap::text AS upsize_max_cap
      FROM ${this.offersTable}
      WHERE offer_id = ${input.offerId}
        AND ${sourceFilter}
    `);

    return rows.map((row) => {
      const out: CapCurrencyProgramRow = {
        _id: new Types.ObjectId(row.id),
      };
      setIfPresent(out, 'currency', row.currency);
      setIfPresent(out, 'cap_currency', row.cap_currency);
      setIfPresent(out, 'max_cap', parseNum(row.max_cap));
      setIfPresent(out, 'upsize_max_cap', parseNum(row.upsize_max_cap));
      return out;
    });
  }

  async claimHeldMark(
    record: HeldCurrencyRecord,
    mark: HeldCurrencyMark,
    at: Date,
  ): Promise<boolean> {
    const idHex = objectIdHex(record.programId);
    if (!idHex || record.currency === undefined || record.kept === undefined) {
      return false;
    }
    const markKey = mark === 'entry_at' ? 'entry_at' : 'reported_at';
    const affected = await this.poolExecutor.execute(pgSql`
      UPDATE ${this.offersTable}
      SET partner_currency_held = partner_currency_held || jsonb_build_object(${markKey}::text, ${at.toISOString()}::text)
      WHERE id = ${idHex}
        AND partner_currency_held IS NOT NULL
        AND partner_currency_held ->> 'currency' = ${record.currency}
        AND partner_currency_held ->> 'kept' = ${record.kept}
        AND (
          (partner_currency_held -> ${markKey}::text) IS NULL
          OR jsonb_typeof(partner_currency_held -> ${markKey}::text) = 'null'
        )
    `);
    return affected > 0;
  }

  async releaseHeldMark(
    record: HeldCurrencyRecord,
    mark: HeldCurrencyMark,
    at: Date,
  ): Promise<void> {
    const idHex = objectIdHex(record.programId);
    if (!idHex || record.currency === undefined || record.kept === undefined) {
      return;
    }
    const markKey = mark === 'entry_at' ? 'entry_at' : 'reported_at';
    await this.poolExecutor.execute(pgSql`
      UPDATE ${this.offersTable}
      SET partner_currency_held = partner_currency_held - ${markKey}::text
      WHERE id = ${idHex}
        AND partner_currency_held IS NOT NULL
        AND partner_currency_held ->> 'currency' = ${record.currency}
        AND partner_currency_held ->> 'kept' = ${record.kept}
        AND (partner_currency_held ->> ${markKey}::text) IS NOT NULL
        AND (partner_currency_held ->> ${markKey}::text)::timestamptz = ${at.toISOString()}::timestamptz
    `);
  }

  async findLiveMintTarget(input: {
    source: string;
    offerId: number;
    merchantId: number;
  }): Promise<MintTargetRow | null> {
    const sourceCond =
      input.source === 'involve'
        ? pgSql`(source = 'involve' OR source IS NULL)`
        : pgSql`source = ${input.source}`;
    const row = await this.poolExecutor.queryOne<{
      id: string;
      source: string | null;
      offer_id: string | null;
      merchant_id: string | null;
      preview_url: string | null;
      tracking_link: string | null;
      merchant_domains: string[] | null;
      shop_now_url: string | null;
    }>(pgSql`
      SELECT id, source, offer_id::text AS offer_id, merchant_id::text AS merchant_id,
             preview_url, tracking_link, merchant_domains, shop_now_url
      FROM ${this.offersTable}
      WHERE ${sourceCond}
        AND offer_id = ${input.offerId}
        AND merchant_id = ${input.merchantId}
        AND ${ACTIVE_OFFER_SQL}
      LIMIT 1
    `);
    if (!row) return null;
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
    };
    setIfPresent(out, 'source', row.source);
    setIfPresent(out, 'offer_id', parseNum(row.offer_id));
    setIfPresent(out, 'merchant_id', parseNum(row.merchant_id));
    setIfPresent(out, 'preview_url', row.preview_url);
    setIfPresent(out, 'tracking_link', row.tracking_link);
    setIfPresent(out, 'merchant_domains', row.merchant_domains);
    setIfPresent(out, 'shop_now_url', row.shop_now_url);
    return out as unknown as MintTargetRow;
  }

  async findMintTargetSource(input: {
    offerId: number;
    merchantId: number;
  }): Promise<{ _id?: unknown; source?: string | null } | null> {
    const row = await this.poolExecutor.queryOne<{
      id: string;
      source: string | null;
    }>(pgSql`
      SELECT id, source
      FROM ${this.offersTable}
      WHERE offer_id = ${input.offerId}
        AND merchant_id = ${input.merchantId}
      LIMIT 1
    `);
    if (!row) return null;
    const out: { _id: Types.ObjectId; source?: string | null } = {
      _id: new Types.ObjectId(row.id),
    };
    if (row.source !== null) out.source = row.source;
    return out;
  }

  async findAutoReturnCandidates(input: {
    network: AutoReturnNetwork;
    offerIds: readonly number[];
    reasons: readonly PartnerHiddenReason[];
    now: Date;
    limit: number;
  }): Promise<AutoReturnCandidateRow[]> {
    const offerIds = [...new Set(input.offerIds)];
    const reasons = [...new Set(input.reasons)];
    if (offerIds.length === 0 || reasons.length === 0 || input.limit <= 0) {
      return [];
    }
    const circuitCond =
      input.network === 'involve'
        ? pgSql`AND ${mintCircuitNotOpenSql(input.now)}`
        : pgSql``;

    const rows = await this.poolExecutor.query<{
      id: string;
      source: string | null;
      offer_id: string | null;
      offer_name: string | null;
      offer_name_display: string | null;
      tracking_link: string | null;
      cashback_allowed: boolean | null;
      commission_store: string | null;
      product_type: unknown;
      partner_hidden_reason: string | null;
      partner_hidden_was_live: boolean | null;
      consecutive_mint_failures: number | null;
      mint_circuit_last_failure_at: string | null;
    }>(pgSql`
      SELECT id, source, offer_id::text AS offer_id, offer_name,
             offer_name_display, tracking_link, cashback_allowed,
             commission_store::text AS commission_store, product_type,
             partner_hidden_reason, partner_hidden_was_live,
             consecutive_mint_failures,
             ${utcCol('mint_circuit_last_failure_at')}
      FROM ${this.offersTable}
      WHERE ${liveRowSql(input.network)}
        AND partner_availability = 'unavailable'
        AND tracking_link IS NOT NULL
        AND (offer_id = ANY(${offerIds}::bigint[]) OR provider_offer_id = ANY(${offerIds}::bigint[]))
        AND partner_hidden_reason = ANY(${reasons}::text[])
        ${circuitCond}
      ORDER BY tracking_hop_probed_at ASC NULLS FIRST, id COLLATE "C" ASC
      LIMIT ${Math.max(0, Math.trunc(input.limit))}
    `);

    return rows.map((row) => {
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(row.id),
      };
      setIfPresent(out, 'source', row.source);
      setIfPresent(out, 'offer_id', parseNum(row.offer_id));
      setIfPresent(out, 'offer_name', row.offer_name);
      setIfPresent(out, 'offer_name_display', row.offer_name_display);
      setIfPresent(out, 'tracking_link', row.tracking_link);
      setIfPresent(out, 'cashback_allowed', row.cashback_allowed);
      setIfPresent(out, 'commission_store', parseNum(row.commission_store));
      setIfPresent(out, 'product_type', row.product_type);
      setIfPresent(out, 'partner_hidden_reason', row.partner_hidden_reason);
      setIfPresent(out, 'partner_hidden_was_live', row.partner_hidden_was_live);
      setIfPresent(
        out,
        'consecutive_mint_failures',
        row.consecutive_mint_failures,
      );
      setIfPresent(
        out,
        'mint_circuit_last_failure_at',
        parseUtcDate(row.mint_circuit_last_failure_at),
      );
      return out as AutoReturnCandidateRow;
    });
  }

  async returnHiddenProgramme(input: {
    network: AutoReturnNetwork;
    id: Types.ObjectId;
    reason: PartnerHiddenReason;
    observation: InvolveTrackingHopObservation;
    actor: CatalogueActor;
    now: Date;
  }): Promise<boolean> {
    const hop = trackingHopPersistFields(input.observation, input.now);
    const applied = appliedByFields(input.actor, input.now);
    const setSql = buildPatchSetSql({
      partner_availability: 'available',
      partner_hidden_reason: null,
      partner_hidden_at: null,
      partner_hidden_by_type: null,
      partner_hidden_by_id: null,
      partner_hidden_by_label: null,
      partner_hidden_was_live: null,
      ...hop,
      ...applied,
    });
    const circuitCond =
      input.network === 'involve'
        ? pgSql`AND ${mintCircuitNotOpenSql(input.now)}`
        : pgSql``;

    const affected = await this.poolExecutor.execute(pgSql`
      UPDATE ${this.offersTable}
      SET ${setSql}
      WHERE id = ${input.id.toHexString()}
        AND ${liveRowSql(input.network)}
        AND partner_availability = 'unavailable'
        AND partner_hidden_reason = ${input.reason}
        ${circuitCond}
    `);
    return affected > 0;
  }

  async saveTrackingHopCheck(
    id: Types.ObjectId,
    observation: InvolveTrackingHopObservation,
    now: Date,
  ): Promise<void> {
    const setSql = buildPatchSetSql(trackingHopPersistFields(observation, now));
    await this.poolExecutor.execute(pgSql`
      UPDATE ${this.offersTable}
      SET ${setSql}
      WHERE id = ${id.toHexString()}
    `);
  }

  async readAutoReturnStamp(
    id: Types.ObjectId,
  ): Promise<AutoReturnStampRow | null> {
    const row = await this.poolExecutor.queryOne<{
      id: string;
      partner_availability: string | null;
      tracking_liveness_applied_by_id: string | null;
      tracking_liveness_applied_at: string | null;
    }>(pgSql`
      SELECT id, partner_availability, tracking_liveness_applied_by_id,
             ${utcCol('tracking_liveness_applied_at')}
      FROM ${this.offersTable}
      WHERE id = ${id.toHexString()}
    `);
    if (!row) return null;
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
    };
    setIfPresent(out, 'partner_availability', row.partner_availability);
    setIfPresent(
      out,
      'tracking_liveness_applied_by_id',
      row.tracking_liveness_applied_by_id,
    );
    setIfPresent(
      out,
      'tracking_liveness_applied_at',
      parseUtcDate(row.tracking_liveness_applied_at),
    );
    return out as AutoReturnStampRow;
  }

  async findBackupPrimary(input: {
    source: string;
    offerId: number;
    merchantId: number;
    maxTimeMs: number;
  }): Promise<BackupLinkRow | null> {
    const sourceCond =
      input.source === 'involve'
        ? pgSql`(source = 'involve' OR source IS NULL)`
        : pgSql`source = ${input.source}`;
    const timeout = `${Math.max(1, Math.trunc(input.maxTimeMs))}ms`;
    const row = await this.poolExecutor.runWithStatementTimeout(timeout, (tx) =>
      tx.queryOne<{
        id: string;
        brand_id: string | null;
        source: string | null;
        countries: string | null;
        countries_iso: unknown;
        is_global: boolean | null;
        tracking_link: string | null;
        provider_offer_id: string | null;
      }>(pgSql`
        SELECT id, brand_id, source, countries, countries_iso, is_global,
               tracking_link, provider_offer_id::text AS provider_offer_id
        FROM ${this.offersTable}
        WHERE ${sourceCond}
          AND offer_id = ${input.offerId}
          AND merchant_id = ${input.merchantId}
        LIMIT 1
      `),
    );
    if (!row) return null;
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
    };
    if (row.brand_id !== null) out.brand_id = new Types.ObjectId(row.brand_id);
    setIfPresent(out, 'source', row.source);
    setIfPresent(out, 'countries', row.countries);
    setIfPresent(out, 'countries_iso', row.countries_iso);
    setIfPresent(out, 'is_global', row.is_global);
    setIfPresent(out, 'tracking_link', row.tracking_link);
    setIfPresent(out, 'provider_offer_id', parseNum(row.provider_offer_id));
    return out as BackupLinkRow;
  }

  async anyRowRefusesCashback(input: {
    source: string;
    programmeIds: readonly number[];
    maxTimeMs: number;
  }): Promise<boolean> {
    const ids = [...new Set(input.programmeIds)];
    if (ids.length === 0) return false;
    const sourceCond =
      input.source === 'involve'
        ? pgSql`(source = 'involve' OR source IS NULL)`
        : pgSql`source = ${input.source}`;
    const timeout = `${Math.max(1, Math.trunc(input.maxTimeMs))}ms`;
    const row = await this.poolExecutor.runWithStatementTimeout(timeout, (tx) =>
      tx.queryOne<{ exists: boolean }>(pgSql`
        SELECT EXISTS (
          SELECT 1
          FROM ${this.offersTable}
          WHERE ${sourceCond}
            AND cashback_allowed IS FALSE
            AND (offer_id = ANY(${ids}::bigint[]) OR provider_offer_id = ANY(${ids}::bigint[]))
        ) AS exists
      `),
    );
    return Boolean(row?.exists);
  }

  async findBackupCandidates(input: {
    brandId: Types.ObjectId;
    excludeId: Types.ObjectId;
    sources: readonly string[];
    limit: number;
    maxTimeMs: number;
  }): Promise<BackupLinkRow[]> {
    const sources = [...input.sources];
    if (sources.length === 0 || input.limit <= 0) return [];
    const sourceCond = sources.includes('involve')
      ? pgSql`(source = ANY(${sources}::text[]) OR source IS NULL)`
      : pgSql`source = ANY(${sources}::text[])`;
    const timeout = `${Math.max(1, Math.trunc(input.maxTimeMs))}ms`;
    const rows = await this.poolExecutor.runWithStatementTimeout(
      timeout,
      (tx) =>
        tx.query<{
          id: string;
          source: string | null;
          offer_id: string | null;
          merchant_id: string | null;
          offer_name: string | null;
          countries: string | null;
          countries_iso: unknown;
          is_global: boolean | null;
        }>(pgSql`
          SELECT id, source, offer_id::text AS offer_id,
                 merchant_id::text AS merchant_id, offer_name,
                 countries, countries_iso, is_global
          FROM ${this.offersTable}
          WHERE brand_id = ${input.brandId.toHexString()}
            AND id <> ${input.excludeId.toHexString()}
            AND ${sourceCond}
            AND ${ACTIVE_OFFER_SQL}
          LIMIT ${Math.max(0, Math.trunc(input.limit))}
        `),
    );
    return rows.map((row) => {
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(row.id),
      };
      setIfPresent(out, 'source', row.source);
      setIfPresent(out, 'offer_id', parseNum(row.offer_id));
      setIfPresent(out, 'merchant_id', parseNum(row.merchant_id));
      setIfPresent(out, 'offer_name', row.offer_name);
      setIfPresent(out, 'countries', row.countries);
      setIfPresent(out, 'countries_iso', row.countries_iso);
      setIfPresent(out, 'is_global', row.is_global);
      return out as BackupLinkRow;
    });
  }

  async findBrandMainLinks(
    brandId: Types.ObjectId,
    maxTimeMs: number,
  ): Promise<{ _id?: unknown; main_links?: BrandMainLink[] } | null> {
    const timeout = `${Math.max(1, Math.trunc(maxTimeMs))}ms`;
    const row = await this.poolExecutor.runWithStatementTimeout(timeout, (tx) =>
      tx.queryOne<{ id: string; main_links: unknown }>(pgSql`
        SELECT id, main_links
        FROM ${this.brandsTable}
        WHERE id = ${brandId.toHexString()}
      `),
    );
    if (!row) return null;
    const out: { _id: Types.ObjectId; main_links?: BrandMainLink[] } = {
      _id: new Types.ObjectId(row.id),
    };
    const revived = reviveMainLinks(row.main_links);
    if (revived !== undefined) out.main_links = revived;
    return out;
  }

  async findWaitingInvolveProgrammes(
    offerIds: readonly number[],
  ): Promise<AutoLiveCandidateRow[]> {
    const ids = [...new Set(offerIds)];
    if (ids.length === 0) return [];
    const rows = await this.poolExecutor.query<{
      id: string;
      source: string | null;
      offer_id: string | null;
      brand_id: string | null;
      cashback_allowed: boolean | null;
      partner_availability: string | null;
      tracking_link: string | null;
      commission_store: string | null;
      product_type: unknown;
    }>(pgSql`
      SELECT id, source, offer_id::text AS offer_id, brand_id,
             cashback_allowed, partner_availability, tracking_link,
             commission_store::text AS commission_store, product_type
      FROM ${this.offersTable}
      WHERE ${WAITING_ROW_SQL}
        AND offer_id = ANY(${ids}::bigint[])
      ORDER BY id COLLATE "C" ASC
    `);
    return rows.map((row) => {
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(row.id),
      };
      setIfPresent(out, 'source', row.source);
      setIfPresent(out, 'offer_id', parseNum(row.offer_id));
      if (row.brand_id !== null) {
        out.brand_id = new Types.ObjectId(row.brand_id);
      }
      setIfPresent(out, 'cashback_allowed', row.cashback_allowed);
      setIfPresent(out, 'partner_availability', row.partner_availability);
      setIfPresent(out, 'tracking_link', row.tracking_link);
      setIfPresent(out, 'commission_store', parseNum(row.commission_store));
      setIfPresent(out, 'product_type', row.product_type);
      return out as AutoLiveCandidateRow;
    });
  }

  async takeWaitingProgrammeLive(id: Types.ObjectId): Promise<boolean> {
    const affected = await this.poolExecutor.execute(pgSql`
      UPDATE ${this.offersTable}
      SET status = 'approved',
          disabled = false
      WHERE id = ${id.toHexString()}
        AND ${WAITING_ROW_SQL}
    `);
    return affected > 0;
  }

  async findBrandLogos(ids: readonly string[]): Promise<BrandLogoRow[]> {
    const hexIds = [
      ...new Set([...ids].map((id) => toObjectId(id).toHexString())),
    ];
    if (hexIds.length === 0) return [];
    const rows = await this.poolExecutor.query<{
      id: string;
      disabled: boolean | null;
      logo: string | null;
      logo_asset: unknown;
      logo_circle: string | null;
      logo_circle_asset: unknown;
      banner: string | null;
      banner_asset: unknown;
    }>(pgSql`
      SELECT id, disabled, logo, logo_asset, logo_circle,
             logo_circle_asset, banner, banner_asset
      FROM ${this.brandsTable}
      WHERE id = ANY(${hexIds}::text[])
    `);
    return rows.map((row) => {
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(row.id),
      };
      setIfPresent(out, 'disabled', row.disabled);
      setIfPresent(out, 'logo', row.logo);
      setIfPresent(out, 'logo_asset', row.logo_asset);
      setIfPresent(out, 'logo_circle', row.logo_circle);
      setIfPresent(out, 'logo_circle_asset', row.logo_circle_asset);
      setIfPresent(out, 'banner', row.banner);
      setIfPresent(out, 'banner_asset', row.banner_asset);
      return out as BrandLogoRow;
    });
  }

  async findRateRefreshCandidates(
    sources: readonly string[],
  ): Promise<MultiLinkCandidate[]> {
    const list = [...sources];
    if (list.length === 0) return [];
    const rows = await this.poolExecutor.query<Record<string, unknown>>(pgSql`
      SELECT ${FULL_OFFER_COLUMNS_SQL}
      FROM ${this.offersTable}
      WHERE ${ACTIVE_OFFER_SQL}
        AND source = ANY(${list}::text[])
        AND brand_id IS NOT NULL
    `);
    return rows.map(
      (row) => mapFullOfferRow(row) as unknown as MultiLinkCandidate,
    );
  }

  async saveRateRefresh(
    id: unknown,
    patch: Record<string, unknown>,
  ): Promise<void> {
    const idHex = objectIdHex(id);
    if (!idHex) return;
    const setSql = buildPatchSetSql(patch);
    await this.poolExecutor.execute(pgSql`
      UPDATE ${this.offersTable}
      SET ${setSql}
      WHERE id = ${idHex}
    `);
  }

  rateRefreshFeePercent(): Promise<number | undefined> {
    const fees = this.hasFeeRates
      ? {
          findOne: () => ({
            lean: async () => {
              const row = await this.poolExecutor.queryOne<{
                system: string | null;
              }>(pgSql`
                SELECT system::text AS system
                FROM ${this.feeRatesTable}
                ORDER BY row_id ASC
                LIMIT 1
              `);
              if (!row) return null;
              const sys = parseNum(row.system);
              return sys !== undefined ? { system: sys } : {};
            },
          }),
        }
      : undefined;
    return manualFeeFlagPercent(fees);
  }

  readRateRefreshFeeBefore(
    id: unknown,
    feePercent: number | undefined,
  ): Promise<Record<string, unknown> | null> {
    const reader = {
      findOne: () => ({
        select: () => ({
          lean: async () => {
            const idHex = objectIdHex(id);
            if (!idHex) return null;
            const row = await this.poolExecutor.queryOne<{
              id: string;
              brand_id: string | null;
              source: string | null;
              offer_id: string | null;
              fee_mode: string | null;
              commission_store: string | null;
              commissions: unknown;
              product_type: unknown;
              upsize_special_commission: string | null;
              upsize_product_types: unknown;
              countries_iso: unknown;
              countries: string | null;
            }>(pgSql`
              SELECT id, brand_id, source, offer_id::text AS offer_id,
                     fee_mode, commission_store::text AS commission_store,
                     commissions, product_type,
                     upsize_special_commission::text AS upsize_special_commission,
                     upsize_product_types, countries_iso, countries
              FROM ${this.offersTable}
              WHERE id = ${idHex}
            `);
            if (!row) return null;
            const out: Record<string, unknown> = {
              _id: new Types.ObjectId(row.id),
            };
            if (row.brand_id !== null) {
              out.brand_id = new Types.ObjectId(row.brand_id);
            }
            setIfPresent(out, 'source', row.source);
            setIfPresent(out, 'offer_id', parseNum(row.offer_id));
            setIfPresent(out, 'fee_mode', row.fee_mode);
            setIfPresent(
              out,
              'commission_store',
              parseNum(row.commission_store),
            );
            setIfPresent(out, 'commissions', row.commissions);
            setIfPresent(out, 'product_type', row.product_type);
            setIfPresent(
              out,
              'upsize_special_commission',
              parseNum(row.upsize_special_commission),
            );
            setIfPresent(out, 'upsize_product_types', row.upsize_product_types);
            setIfPresent(out, 'countries_iso', row.countries_iso);
            setIfPresent(out, 'countries', row.countries);
            return out;
          },
        }),
      }),
    };
    return manualFeeFlagBefore(reader, { _id: id }, feePercent);
  }
}
