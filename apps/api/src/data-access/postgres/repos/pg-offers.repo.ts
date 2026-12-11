import type { TransactionToken } from '../../transaction.port';
import {
  pgRaw,
  pgSql,
  pgTable,
  type PgQueryExecutor,
  type PgRawSql,
} from '../pg-sql';
import {
  executorFor,
  insertWithDuplicateOutcome,
  patchById,
  type ColumnSpec,
} from './repo-helpers';

/** Row shape of `offers` from `0033_offers.sql`. */
export interface PgOfferRow extends Record<string, unknown> {
  id: string;
  offer_id: string | number | bigint | null;
  merchant_id: string | number | bigint | null;
  offer_name: string | null;
  description: string | null;
  preview_url: string | null;
  merchant_domains: string[] | null;
  shop_now_url: string | null;
  allows_deep_linking: boolean | null;
  is_require_approval: number | null;
  currency: string | null;
  cap_currency: string | null;
  logo: string | null;
  logo_asset: unknown;
  lookup_value: string | null;
  validation_terms: string | null;
  payment_terms: string | null;
  tracking_period_mode: string | null;
  tracking_mode: string | null;
  confirm_mode: string | null;
  tracking_days: string | null;
  confirm_days: string | null;
  flow_type: string | null;
  tracking_subtitle: string | null;
  confirm_subtitle: string | null;
  datetime_updated: Date | null;
  datetime_created: Date | null;
  marketplace_store_offer: boolean | null;
  categories: string | null;
  categories_normalized: string | null;
  countries: string | null;
  countries_iso: unknown;
  commissions: unknown;
  special_commissions: unknown;
  tracking_link: string | null;
  provider_offer_id: string | number | bigint | null;
  provider_merchant_id: string | number | bigint | null;
  manual_policy_reserved_by_offer_id: string | number | bigint | null;
  commission_tracking: string | null;
  tracking_type: string | null;
  directory_page: string | null;
  logo_desktop: string | null;
  logo_mobile: string | null;
  offer_name_display: string | null;
  brand_color: string | null;
  banner: string | null;
  banner_asset: unknown;
  logo_circle: string | null;
  disabled: boolean | null;
  commission_store: string | null;
  fee_mode: string | null;
  competitor_rates: unknown;
  max_cap: string | null;
  banner_mobile: string | null;
  type: string | null;
  extra_store: boolean | null;
  extra_store_sort: number | null;
  extra_point: string | null;
  product_type: unknown;
  all_product_types: boolean | null;
  upsize_start_date: string | null;
  upsize_end_date: string | null;
  upsize_start_time: string | null;
  upsize_end_time: string | null;
  upsize_special_commission: string | null;
  upsize_max_cap: string | null;
  partner_currency_held: unknown;
  upsize_all_product_types: boolean | null;
  upsize_product_types: unknown;
  source: string | null;
  sync_mode: string | null;
  provider_external_id: string | null;
  partner_display_name: string | null;
  partner_description: string | null;
  partner_availability: string | null;
  partner_last_synced_at: Date | null;
  partner_last_sync_state: string | null;
  partner_last_sync_error: string | null;
  partner_hidden_reason: string | null;
  partner_hidden_at: Date | null;
  partner_hidden_by_type: string | null;
  partner_hidden_by_id: string | null;
  partner_hidden_by_label: string | null;
  partner_hidden_was_live: boolean | null;
  tracking_hop_class: string | null;
  tracking_hop_probed_at: Date | null;
  tracking_hop_status: number | null;
  tracking_hop_host: string | null;
  tracking_hop_error: string | null;
  tracking_hop_remap_previous_offer_id: string | number | bigint | null;
  tracking_hop_remap_next_offer_id: string | number | bigint | null;
  tracking_relinked_at: Date | null;
  tracking_relink_from_offer_id: string | number | bigint | null;
  tracking_relink_to_offer_id: string | number | bigint | null;
  tracking_liveness_applied_by_type: string | null;
  tracking_liveness_applied_by_id: string | null;
  tracking_liveness_applied_by_label: string | null;
  tracking_liveness_applied_at: Date | null;
  tracking_liveness_unhide_override_reason: string | null;
  tracking_liveness_skip_auto_hide: boolean | null;
  cashback_allowed: boolean | null;
  consecutive_mint_failures: number | null;
  mint_circuit_last_failure_at: Date | null;
  mint_circuit_updated_at: Date | null;
  affiliate_network_id: string | null;
  deeplink_store_id: string | null;
  status: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  rejection_reason: string | null;
  ops_alerted_at: Date | null;
  brand_id: string | null;
  is_global: boolean | null;
  is_platform: boolean | null;
  default_country: string | null;
  policy_category_id: string | null;
  custom_terms: string | null;
  note_to_user: string | null;
  app_deeplink: string | null;
  offer_display_tags: unknown;
  created_at: Date | null;
  updated_at: Date | null;
}

export type NewPgOfferRow = Pick<PgOfferRow, 'id'> &
  Partial<Omit<PgOfferRow, 'id'>>;

export type PgOfferPatch = Partial<Omit<PgOfferRow, 'id'>>;

const OFFER_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'offer_id', kind: 'bigint' },
  { column: 'merchant_id', kind: 'bigint' },
  { column: 'offer_name', kind: 'scalar' },
  { column: 'description', kind: 'scalar' },
  { column: 'preview_url', kind: 'scalar' },
  { column: 'merchant_domains', kind: 'text[]' },
  { column: 'shop_now_url', kind: 'scalar' },
  { column: 'allows_deep_linking', kind: 'scalar' },
  { column: 'is_require_approval', kind: 'scalar' },
  { column: 'currency', kind: 'scalar' },
  { column: 'cap_currency', kind: 'scalar' },
  { column: 'logo', kind: 'scalar' },
  { column: 'logo_asset', kind: 'jsonb' },
  { column: 'lookup_value', kind: 'scalar' },
  { column: 'validation_terms', kind: 'decimal' },
  { column: 'payment_terms', kind: 'decimal' },
  { column: 'tracking_period_mode', kind: 'scalar' },
  { column: 'tracking_mode', kind: 'scalar' },
  { column: 'confirm_mode', kind: 'scalar' },
  { column: 'tracking_days', kind: 'decimal' },
  { column: 'confirm_days', kind: 'decimal' },
  { column: 'flow_type', kind: 'scalar' },
  { column: 'tracking_subtitle', kind: 'scalar' },
  { column: 'confirm_subtitle', kind: 'scalar' },
  { column: 'datetime_updated', kind: 'timestamptz' },
  { column: 'datetime_created', kind: 'timestamptz' },
  { column: 'marketplace_store_offer', kind: 'scalar' },
  { column: 'categories', kind: 'scalar' },
  { column: 'categories_normalized', kind: 'scalar' },
  { column: 'countries', kind: 'scalar' },
  { column: 'countries_iso', kind: 'jsonb' },
  { column: 'commissions', kind: 'jsonb' },
  { column: 'special_commissions', kind: 'jsonb' },
  { column: 'tracking_link', kind: 'scalar' },
  { column: 'provider_offer_id', kind: 'bigint' },
  { column: 'provider_merchant_id', kind: 'bigint' },
  { column: 'manual_policy_reserved_by_offer_id', kind: 'bigint' },
  { column: 'commission_tracking', kind: 'scalar' },
  { column: 'tracking_type', kind: 'scalar' },
  { column: 'directory_page', kind: 'scalar' },
  { column: 'logo_desktop', kind: 'scalar' },
  { column: 'logo_mobile', kind: 'scalar' },
  { column: 'offer_name_display', kind: 'scalar' },
  { column: 'brand_color', kind: 'scalar' },
  { column: 'banner', kind: 'scalar' },
  { column: 'banner_asset', kind: 'jsonb' },
  { column: 'logo_circle', kind: 'scalar' },
  { column: 'disabled', kind: 'scalar' },
  { column: 'commission_store', kind: 'decimal' },
  { column: 'fee_mode', kind: 'scalar' },
  { column: 'competitor_rates', kind: 'jsonb' },
  { column: 'max_cap', kind: 'decimal' },
  { column: 'banner_mobile', kind: 'scalar' },
  { column: 'type', kind: 'scalar' },
  { column: 'extra_store', kind: 'scalar' },
  { column: 'extra_store_sort', kind: 'scalar' },
  { column: 'extra_point', kind: 'decimal' },
  { column: 'product_type', kind: 'jsonb' },
  { column: 'all_product_types', kind: 'scalar' },
  { column: 'upsize_start_date', kind: 'scalar' },
  { column: 'upsize_end_date', kind: 'scalar' },
  { column: 'upsize_start_time', kind: 'scalar' },
  { column: 'upsize_end_time', kind: 'scalar' },
  { column: 'upsize_special_commission', kind: 'decimal' },
  { column: 'upsize_max_cap', kind: 'decimal' },
  { column: 'partner_currency_held', kind: 'jsonb' },
  { column: 'upsize_all_product_types', kind: 'scalar' },
  { column: 'upsize_product_types', kind: 'jsonb' },
  { column: 'source', kind: 'scalar' },
  { column: 'sync_mode', kind: 'scalar' },
  { column: 'provider_external_id', kind: 'scalar' },
  { column: 'partner_display_name', kind: 'scalar' },
  { column: 'partner_description', kind: 'scalar' },
  { column: 'partner_availability', kind: 'scalar' },
  { column: 'partner_last_synced_at', kind: 'timestamptz' },
  { column: 'partner_last_sync_state', kind: 'scalar' },
  { column: 'partner_last_sync_error', kind: 'scalar' },
  { column: 'partner_hidden_reason', kind: 'scalar' },
  { column: 'partner_hidden_at', kind: 'timestamptz' },
  { column: 'partner_hidden_by_type', kind: 'scalar' },
  { column: 'partner_hidden_by_id', kind: 'scalar' },
  { column: 'partner_hidden_by_label', kind: 'scalar' },
  { column: 'partner_hidden_was_live', kind: 'scalar' },
  { column: 'tracking_hop_class', kind: 'scalar' },
  { column: 'tracking_hop_probed_at', kind: 'timestamptz' },
  { column: 'tracking_hop_status', kind: 'scalar' },
  { column: 'tracking_hop_host', kind: 'scalar' },
  { column: 'tracking_hop_error', kind: 'scalar' },
  { column: 'tracking_hop_remap_previous_offer_id', kind: 'bigint' },
  { column: 'tracking_hop_remap_next_offer_id', kind: 'bigint' },
  { column: 'tracking_relinked_at', kind: 'timestamptz' },
  { column: 'tracking_relink_from_offer_id', kind: 'bigint' },
  { column: 'tracking_relink_to_offer_id', kind: 'bigint' },
  { column: 'tracking_liveness_applied_by_type', kind: 'scalar' },
  { column: 'tracking_liveness_applied_by_id', kind: 'scalar' },
  { column: 'tracking_liveness_applied_by_label', kind: 'scalar' },
  { column: 'tracking_liveness_applied_at', kind: 'timestamptz' },
  { column: 'tracking_liveness_unhide_override_reason', kind: 'scalar' },
  { column: 'tracking_liveness_skip_auto_hide', kind: 'scalar' },
  { column: 'cashback_allowed', kind: 'scalar' },
  { column: 'consecutive_mint_failures', kind: 'scalar' },
  { column: 'mint_circuit_last_failure_at', kind: 'timestamptz' },
  { column: 'mint_circuit_updated_at', kind: 'timestamptz' },
  { column: 'affiliate_network_id', kind: 'scalar' },
  { column: 'deeplink_store_id', kind: 'scalar' },
  { column: 'status', kind: 'scalar' },
  { column: 'reviewed_by', kind: 'scalar' },
  { column: 'reviewed_at', kind: 'timestamptz' },
  { column: 'rejection_reason', kind: 'scalar' },
  { column: 'ops_alerted_at', kind: 'timestamptz' },
  { column: 'brand_id', kind: 'scalar' },
  { column: 'is_global', kind: 'scalar' },
  { column: 'is_platform', kind: 'scalar' },
  { column: 'default_country', kind: 'scalar' },
  { column: 'policy_category_id', kind: 'scalar' },
  { column: 'custom_terms', kind: 'scalar' },
  { column: 'note_to_user', kind: 'scalar' },
  { column: 'app_deeplink', kind: 'scalar' },
  { column: 'offer_display_tags', kind: 'jsonb' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_OFFER_COLS = pgRaw(
  OFFER_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

/**
 * Canonical shared Postgres repository for `offers` (`0033_offers.sql`).
 * Module ports delegate to this repository instead of duplicating `offers` SQL
 * across 34 module folders (decision `2A`).
 */
export class PgOffersRepo {
  private readonly offersTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.offersTable = pgTable('offers', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgOfferRow | null> {
    return executorFor(this.db, tx).queryOne<PgOfferRow>(
      pgSql`SELECT ${SELECT_OFFER_COLS} FROM ${this.offersTable} WHERE id = ${id}`,
    );
  }

  async findByIds(
    ids: readonly string[],
    tx?: TransactionToken | null,
  ): Promise<PgOfferRow[]> {
    if (ids.length === 0) return [];
    return executorFor(this.db, tx).query<PgOfferRow>(
      pgSql`SELECT ${SELECT_OFFER_COLS} FROM ${this.offersTable} WHERE id = ANY(${ids}::text[])`,
    );
  }

  /**
   * Matches `source_1_offer_id_1 NULLS NOT DISTINCT` so `null` source/offer_id
   * compares equal to `NULL`.
   */
  async findBySourceAndOfferId(
    source: string | null,
    offerId: number | string | bigint | null,
    tx?: TransactionToken | null,
  ): Promise<PgOfferRow | null> {
    const boundOfferId =
      offerId === null
        ? null
        : typeof offerId === 'bigint'
          ? offerId.toString()
          : offerId;
    return executorFor(this.db, tx).queryOne<PgOfferRow>(
      pgSql`SELECT ${SELECT_OFFER_COLS} FROM ${this.offersTable}
        WHERE source IS NOT DISTINCT FROM ${source}::text
          AND offer_id IS NOT DISTINCT FROM ${boundOfferId}::bigint`,
    );
  }

  async findByOfferIds(
    offerIds: readonly (number | string | bigint)[],
    tx?: TransactionToken | null,
  ): Promise<PgOfferRow[]> {
    if (offerIds.length === 0) return [];
    const bound = offerIds.map((v) =>
      typeof v === 'bigint' ? v.toString() : v,
    );
    return executorFor(this.db, tx).query<PgOfferRow>(
      pgSql`SELECT ${SELECT_OFFER_COLS} FROM ${this.offersTable}
        WHERE offer_id = ANY(${bound}::bigint[])`,
    );
  }

  async findByBrandId(
    brandId: string,
    tx?: TransactionToken | null,
  ): Promise<PgOfferRow[]> {
    return executorFor(this.db, tx).query<PgOfferRow>(
      pgSql`SELECT ${SELECT_OFFER_COLS} FROM ${this.offersTable}
        WHERE brand_id = ${brandId}
        ORDER BY id ASC`,
    );
  }

  async findBySourceAndExternalId(
    source: string | null,
    providerExternalId: string,
    tx?: TransactionToken | null,
  ): Promise<PgOfferRow | null> {
    return executorFor(this.db, tx).queryOne<PgOfferRow>(
      pgSql`SELECT ${SELECT_OFFER_COLS} FROM ${this.offersTable}
        WHERE source IS NOT DISTINCT FROM ${source}::text
          AND provider_external_id = ${providerExternalId}`,
    );
  }

  async insert(
    row: NewPgOfferRow,
    tx: TransactionToken | null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.offersTable,
      OFFER_COLUMNS,
      row,
      tx,
    );
  }

  async updateFields(
    id: string,
    patch: PgOfferPatch,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    return patchById(this.db, this.offersTable, id, OFFER_COLUMNS, patch, tx);
  }

  async deleteById(id: string, tx: TransactionToken | null): Promise<boolean> {
    const count = await executorFor(this.db, tx).execute(
      pgSql`DELETE FROM ${this.offersTable} WHERE id = ${id}`,
    );
    return count === 1;
  }
}
