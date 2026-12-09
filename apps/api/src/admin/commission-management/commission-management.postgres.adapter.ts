import { Logger } from '@nestjs/common';

import {
  isEmptyCountryAssignment,
  type AdminCountrySet,
} from 'src/admin/scope/admin-geo-scope';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  PgOffersRepo,
  type PgOfferPatch,
} from 'src/data-access/postgres/repos/pg-offers.repo';
import { resolveMemberRateFeePercent } from 'src/offer/member-rate-rule';
import { isProgramManualFeeEnabled } from 'src/offer/program-fee-mode';

import {
  CommissionManagementPort,
  type CommissionProgrammeRow,
} from './commission-management.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

const ALL_OFFER_COLUMNS = pgRaw(
  `id, offer_id, merchant_id, offer_name, description, preview_url,
   merchant_domains, shop_now_url, allows_deep_linking, is_require_approval,
   currency, cap_currency, logo, logo_asset, lookup_value, validation_terms,
   payment_terms, tracking_period_mode, tracking_mode, confirm_mode,
   tracking_days, confirm_days, flow_type, tracking_subtitle,
   confirm_subtitle, ${utcCol('datetime_updated')}, ${utcCol('datetime_created')},
   marketplace_store_offer, categories, categories_normalized, countries,
   countries_iso, commissions, special_commissions, tracking_link,
   provider_offer_id, provider_merchant_id,
   manual_policy_reserved_by_offer_id, commission_tracking, tracking_type,
   directory_page, logo_desktop, logo_mobile, offer_name_display,
   brand_color, banner, banner_asset, logo_circle, disabled,
   commission_store, fee_mode, competitor_rates, max_cap, banner_mobile,
   "type", extra_store, extra_store_sort, extra_point, product_type,
   all_product_types, upsize_start_date, upsize_end_date, upsize_start_time,
   upsize_end_time, upsize_special_commission, upsize_max_cap,
   partner_currency_held, upsize_all_product_types, upsize_product_types,
   source, sync_mode, provider_external_id, partner_display_name,
   partner_description, partner_availability, ${utcCol('partner_last_synced_at')},
   partner_last_sync_state, partner_last_sync_error, partner_hidden_reason,
   ${utcCol('partner_hidden_at')}, partner_hidden_by_type, partner_hidden_by_id,
   partner_hidden_by_label, partner_hidden_was_live, tracking_hop_class,
   ${utcCol('tracking_hop_probed_at')}, tracking_hop_status, tracking_hop_host,
   tracking_hop_error, tracking_hop_remap_previous_offer_id,
   tracking_hop_remap_next_offer_id, ${utcCol('tracking_relinked_at')},
   tracking_relink_from_offer_id, tracking_relink_to_offer_id,
   tracking_liveness_applied_by_type, tracking_liveness_applied_by_id,
   tracking_liveness_applied_by_label, ${utcCol('tracking_liveness_applied_at')},
   tracking_liveness_unhide_override_reason, tracking_liveness_skip_auto_hide,
   cashback_allowed, consecutive_mint_failures,
   ${utcCol('mint_circuit_last_failure_at')}, ${utcCol('mint_circuit_updated_at')},
   affiliate_network_id, deeplink_store_id, status, reviewed_by,
   ${utcCol('reviewed_at')}, rejection_reason, ${utcCol('ops_alerted_at')},
   brand_id, is_global, is_platform, default_country, policy_category_id,
   custom_terms, note_to_user, app_deeplink, offer_display_tags,
   ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const MANUAL_FEE_BEFORE_COLUMNS = pgRaw(
  `id, brand_id, source, offer_id, fee_mode, commission_store, commissions,
   product_type, upsize_special_commission, upsize_product_types,
   countries_iso, countries`,
);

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

function revivePartnerCurrencyHeld(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.since !== 'string') return obj;
  const parsed = new Date(obj.since);
  if (Number.isNaN(parsed.getTime())) return obj;
  return { ...obj, since: parsed };
}

function mapOfferRow(raw: Record<string, unknown>): CommissionProgrammeRow {
  const row: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === null || value === undefined) continue;
    if (key === 'id') {
      row._id = value;
      continue;
    }
    const tsTarget = TIMESTAMP_FIELDS.get(key);
    if (tsTarget !== undefined) {
      row[tsTarget] = new Date(String(value));
      continue;
    }
    if (NUMERIC_FIELDS.has(key)) {
      row[key] = typeof value === 'number' ? value : Number(value);
      continue;
    }
    if (key === 'partner_currency_held') {
      row[key] = revivePartnerCurrencyHeld(value);
      continue;
    }
    row[key] = value;
  }
  return row as CommissionProgrammeRow;
}

const logger = new Logger('ProgramManualFee');

/**
 * `CommissionManagementPort` backed directly by PostgreSQL (`0033_offers.sql`,
 * `0034_fee_rates.sql`), delegating offer writes to `PgOffersRepo`.
 */
export class PostgresCommissionManagementAdapter extends CommissionManagementPort {
  private readonly db: PgQueryExecutor;
  private readonly offersTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;
  private readonly offersRepo: PgOffersRepo;
  private readonly feeRatesAvailable: boolean;

  constructor(
    pool: PgConnection,
    schema?: string,
    options?: { feeRatesAvailable?: boolean },
  ) {
    super();
    this.db = toPgExecutor(pool);
    this.offersTable = pgTable('offers', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
    this.offersRepo = new PgOffersRepo(this.db, schema);
    this.feeRatesAvailable = options?.feeRatesAvailable ?? true;
  }

  async findBrandRows(
    source: string | null,
    countrySet: AdminCountrySet,
  ): Promise<CommissionProgrammeRow[]> {
    if (isEmptyCountryAssignment(countrySet)) {
      return [];
    }

    const clauses: PgSqlFragment[] = [
      pgSql`disabled IS NOT TRUE`,
      pgSql`status IS DISTINCT FROM 'rejected'`,
      source
        ? pgSql`source = ${source}`
        : pgSql`source IN ('involve', 'optimise')`,
    ];

    if (countrySet !== 'all') {
      const tokens = Array.from(
        new Set([
          ...countrySet.map((c) => c.trim().toUpperCase()),
          'GLOBAL',
          'INTERNATIONAL',
        ]),
      );
      clauses.push(
        pgSql`(is_global IS TRUE OR (
          countries_iso IS NOT NULL
          AND jsonb_typeof(countries_iso) = 'array'
          AND jsonb_exists_any(countries_iso, ${tokens}::text[])
        ))`,
      );
    }

    const rows = await this.db.query<Record<string, unknown>>(pgSql`
      SELECT ${ALL_OFFER_COLUMNS}
      FROM ${this.offersTable}
      WHERE ${pgJoin(clauses, ' AND ')}
      ORDER BY offer_name_display COLLATE "C" ASC NULLS FIRST,
               offer_name COLLATE "C" ASC NULLS FIRST
      LIMIT 200
    `);

    return rows.map(mapOfferRow);
  }

  async findProgramme(id: string): Promise<CommissionProgrammeRow | null> {
    if (!OBJECT_ID_HEX.test(id)) return null;
    const row = await this.db.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${ALL_OFFER_COLUMNS}
      FROM ${this.offersTable}
      WHERE id = ${id.toLowerCase()}
      LIMIT 1
    `);
    return row ? mapOfferRow(row) : null;
  }

  async saveAppLink(id: string, deeplink: string): Promise<void> {
    if (!OBJECT_ID_HEX.test(id)) return;
    await this.offersRepo.updateFields(
      id.toLowerCase(),
      { app_deeplink: deeplink, updated_at: new Date() },
      null,
    );
  }

  async manualFeePercent(): Promise<number | undefined> {
    if (!isProgramManualFeeEnabled()) return undefined;
    if (!this.feeRatesAvailable) {
      logger.error('manual_fee_flag_skipped reason=no_fee_structure_model');
      return undefined;
    }
    try {
      const row = await this.db.queryOne<{
        system: string | number | null;
        system_kind: string | null;
        system_raw: string | null;
      }>(pgSql`
        SELECT system, system_kind, system_raw
        FROM ${this.feeRatesTable}
        ORDER BY row_id ASC
        LIMIT 1
      `);
      const value =
        row?.system_kind === 'text' ? row.system_raw : (row?.system ?? null);
      return resolveMemberRateFeePercent(value);
    } catch (error) {
      logger.error(
        `manual_fee_flag_skipped reason=fee_read_failed (${
          error instanceof Error ? error.name : 'UnknownError'
        })`,
      );
      return undefined;
    }
  }

  async manualFeeBefore(
    id: string,
    feePercent: number | undefined,
  ): Promise<Record<string, unknown> | null> {
    if (feePercent === undefined) return null;
    if (!OBJECT_ID_HEX.test(id)) return null;
    try {
      const row = await this.db.queryOne<Record<string, unknown>>(pgSql`
        SELECT ${MANUAL_FEE_BEFORE_COLUMNS}
        FROM ${this.offersTable}
        WHERE id = ${id.toLowerCase()}
        LIMIT 1
      `);
      return row ? mapOfferRow(row) : null;
    } catch (error) {
      logger.error(
        `manual_fee_flag_skipped reason=before_read_failed (${
          error instanceof Error ? error.name : 'UnknownError'
        })`,
      );
      return null;
    }
  }

  async savePartnerRefresh(
    id: string,
    patch: Record<string, unknown>,
  ): Promise<void> {
    if (!OBJECT_ID_HEX.test(id)) return;
    await this.offersRepo.updateFields(
      id.toLowerCase(),
      { ...(patch as PgOfferPatch), updated_at: new Date() },
      null,
    );
  }
}
