import { Injectable } from '@nestjs/common';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import {
  ACTIVE_OFFER_SQL,
  findBrandTokenOfferInPg,
} from 'src/golink/golink.postgres.adapter';
import type { CompetitorRate } from 'src/offer/competitor-rates';

import {
  ComparePort,
  type CompareFeeRow,
  type CompareOfferRow,
} from './compare.port';

const COMPARE_OFFER_SELECT_COLS = pgRaw(
  `id, offer_id, merchant_id, source, offer_name, offer_name_display,
   lookup_value, commission_store, product_type, max_cap, upsize_max_cap,
   upsize_start_date, upsize_end_date, upsize_start_time, upsize_end_time,
   competitor_rates`,
);

const FEE_RATE_SELECT_COLS = pgRaw(
  `id,
   system, system_stored, system_kind, system_raw,
   store, store_kind, store_raw,
   minimum_withdraw, minimum_withdraw_kind, minimum_withdraw_raw,
   minimum_withdraw_thb, minimum_withdraw_thb_kind, minimum_withdraw_thb_raw,
   minimum_withdraw_usd, minimum_withdraw_usd_kind, minimum_withdraw_usd_raw,
   fee_withdraw_thb, fee_withdraw_thb_kind, fee_withdraw_thb_raw,
   fee_withdraw_usd, fee_withdraw_usd_kind, fee_withdraw_usd_raw,
   max_cap, max_cap_stored, max_cap_kind, max_cap_raw,
   withdraw_regions,
   global_max_cap_mode,
   global_max_cap_percent, global_max_cap_percent_kind, global_max_cap_percent_raw,
   global_max_cap_amount, global_max_cap_amount_kind, global_max_cap_amount_raw,
   global_max_cap_currency,
   global_withdraw_fee, global_withdraw_fee_kind, global_withdraw_fee_raw,
   global_minimum_withdraw, global_minimum_withdraw_kind, global_minimum_withdraw_raw,
   global_withdraw_currency,
   withdraw_processing_days_min, withdraw_processing_days_max,
   referral_bonus_percent, referral_bonus_percent_stored, referral_bonus_percent_kind, referral_bonus_percent_raw,
   to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
   to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
   extra`,
);

type CompareOfferSqlRow = {
  id: string;
  offer_id: string | null;
  merchant_id: string | null;
  source: string | null;
  offer_name: string | null;
  offer_name_display: string | null;
  lookup_value: string | null;
  commission_store: string | null;
  product_type: unknown;
  max_cap: string | null;
  upsize_max_cap: string | null;
  upsize_start_date: string | null;
  upsize_end_date: string | null;
  upsize_start_time: string | null;
  upsize_end_time: string | null;
  competitor_rates: unknown;
};

type FeeRateSqlRow = {
  id: string;
  system: string | null;
  system_stored: boolean | null;
  system_kind: string | null;
  system_raw: string | null;
  store: string | null;
  store_kind: string | null;
  store_raw: string | null;
  minimum_withdraw: string | null;
  minimum_withdraw_kind: string | null;
  minimum_withdraw_raw: string | null;
  minimum_withdraw_thb: string | null;
  minimum_withdraw_thb_kind: string | null;
  minimum_withdraw_thb_raw: string | null;
  minimum_withdraw_usd: string | null;
  minimum_withdraw_usd_kind: string | null;
  minimum_withdraw_usd_raw: string | null;
  fee_withdraw_thb: string | null;
  fee_withdraw_thb_kind: string | null;
  fee_withdraw_thb_raw: string | null;
  fee_withdraw_usd: string | null;
  fee_withdraw_usd_kind: string | null;
  fee_withdraw_usd_raw: string | null;
  max_cap: string | null;
  max_cap_stored: boolean | null;
  max_cap_kind: string | null;
  max_cap_raw: string | null;
  withdraw_regions: unknown;
  global_max_cap_mode: string | null;
  global_max_cap_percent: string | null;
  global_max_cap_percent_kind: string | null;
  global_max_cap_percent_raw: string | null;
  global_max_cap_amount: string | null;
  global_max_cap_amount_kind: string | null;
  global_max_cap_amount_raw: string | null;
  global_max_cap_currency: string | null;
  global_withdraw_fee: string | null;
  global_withdraw_fee_kind: string | null;
  global_withdraw_fee_raw: string | null;
  global_minimum_withdraw: string | null;
  global_minimum_withdraw_kind: string | null;
  global_minimum_withdraw_raw: string | null;
  global_withdraw_currency: string | null;
  withdraw_processing_days_min: number | null;
  withdraw_processing_days_max: number | null;
  referral_bonus_percent: string | null;
  referral_bonus_percent_stored: boolean | null;
  referral_bonus_percent_kind: string | null;
  referral_bonus_percent_raw: string | null;
  created_at: string | null;
  updated_at: string | null;
  extra: unknown;
};

function assignFeeNumericField(
  out: Record<string, unknown>,
  key: string,
  val: string | null,
  kind: string | null,
  raw: string | null,
): void {
  if (kind === 'null') {
    out[key] = null;
  } else if (kind === 'text') {
    out[key] = raw;
  } else if (val !== null) {
    out[key] = Number(val);
  }
}

function mapFeeRow(row: FeeRateSqlRow): CompareFeeRow {
  const out: Record<string, unknown> = { _id: row.id };
  assignFeeNumericField(
    out,
    'system',
    row.system,
    row.system_kind,
    row.system_raw,
  );
  assignFeeNumericField(out, 'store', row.store, row.store_kind, row.store_raw);
  assignFeeNumericField(
    out,
    'minimum_withdraw',
    row.minimum_withdraw,
    row.minimum_withdraw_kind,
    row.minimum_withdraw_raw,
  );
  assignFeeNumericField(
    out,
    'minimum_withdraw_thb',
    row.minimum_withdraw_thb,
    row.minimum_withdraw_thb_kind,
    row.minimum_withdraw_thb_raw,
  );
  assignFeeNumericField(
    out,
    'minimum_withdraw_usd',
    row.minimum_withdraw_usd,
    row.minimum_withdraw_usd_kind,
    row.minimum_withdraw_usd_raw,
  );
  assignFeeNumericField(
    out,
    'fee_withdraw_thb',
    row.fee_withdraw_thb,
    row.fee_withdraw_thb_kind,
    row.fee_withdraw_thb_raw,
  );
  assignFeeNumericField(
    out,
    'fee_withdraw_usd',
    row.fee_withdraw_usd,
    row.fee_withdraw_usd_kind,
    row.fee_withdraw_usd_raw,
  );
  assignFeeNumericField(
    out,
    'max_cap',
    row.max_cap,
    row.max_cap_kind,
    row.max_cap_raw,
  );
  if (row.withdraw_regions !== null)
    out.withdraw_regions = row.withdraw_regions;
  if (row.global_max_cap_mode !== null) {
    out.global_max_cap_mode = row.global_max_cap_mode;
  }
  assignFeeNumericField(
    out,
    'global_max_cap_percent',
    row.global_max_cap_percent,
    row.global_max_cap_percent_kind,
    row.global_max_cap_percent_raw,
  );
  assignFeeNumericField(
    out,
    'global_max_cap_amount',
    row.global_max_cap_amount,
    row.global_max_cap_amount_kind,
    row.global_max_cap_amount_raw,
  );
  if (row.global_max_cap_currency !== null) {
    out.global_max_cap_currency = row.global_max_cap_currency;
  }
  assignFeeNumericField(
    out,
    'global_withdraw_fee',
    row.global_withdraw_fee,
    row.global_withdraw_fee_kind,
    row.global_withdraw_fee_raw,
  );
  assignFeeNumericField(
    out,
    'global_minimum_withdraw',
    row.global_minimum_withdraw,
    row.global_minimum_withdraw_kind,
    row.global_minimum_withdraw_raw,
  );
  if (row.global_withdraw_currency !== null) {
    out.global_withdraw_currency = row.global_withdraw_currency;
  }
  if (row.withdraw_processing_days_min !== null) {
    out.withdraw_processing_days_min = Number(row.withdraw_processing_days_min);
  }
  if (row.withdraw_processing_days_max !== null) {
    out.withdraw_processing_days_max = Number(row.withdraw_processing_days_max);
  }
  assignFeeNumericField(
    out,
    'referral_bonus_percent',
    row.referral_bonus_percent,
    row.referral_bonus_percent_kind,
    row.referral_bonus_percent_raw,
  );
  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    Object.assign(out, row.extra);
  }
  return out as CompareFeeRow;
}

function mapCompareOfferRow(row: CompareOfferSqlRow): CompareOfferRow {
  const out: Record<string, unknown> = { _id: row.id };
  if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
  if (row.merchant_id !== null) out.merchant_id = Number(row.merchant_id);
  if (row.source !== null) out.source = row.source;
  if (row.offer_name !== null) out.offer_name = row.offer_name;
  if (row.offer_name_display !== null) {
    out.offer_name_display = row.offer_name_display;
  }
  if (row.lookup_value !== null) out.lookup_value = row.lookup_value;
  if (row.commission_store !== null) {
    out.commission_store = Number(row.commission_store);
  }
  if (row.product_type !== null) out.product_type = row.product_type;
  if (row.max_cap !== null) out.max_cap = Number(row.max_cap);
  if (row.upsize_max_cap !== null) {
    out.upsize_max_cap = Number(row.upsize_max_cap);
  }
  if (row.upsize_start_date !== null) {
    out.upsize_start_date = row.upsize_start_date;
  }
  if (row.upsize_end_date !== null) out.upsize_end_date = row.upsize_end_date;
  if (row.upsize_start_time !== null) {
    out.upsize_start_time = row.upsize_start_time;
  }
  if (row.upsize_end_time !== null) out.upsize_end_time = row.upsize_end_time;
  if (row.competitor_rates !== null) {
    out.competitor_rates = row.competitor_rates as CompetitorRate[];
  }
  return out as CompareOfferRow;
}

export type ComparePostgresTableSchemas = {
  offersSchema?: string;
  feeRatesSchema?: string;
};

/**
 * `ComparePort` on PostgreSQL (`0033_offers.sql`, `0034_fee_rates.sql`).
 */
@Injectable()
export class PostgresCompareAdapter extends ComparePort {
  private readonly db: PgQueryExecutor;
  private readonly offersTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;

  constructor(
    connection: PgConnection,
    schema?: string,
    tableSchemas?: ComparePostgresTableSchemas,
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.offersTable = pgTable('offers', tableSchemas?.offersSchema ?? schema);
    this.feeRatesTable = pgTable(
      'fee_rates',
      tableSchemas?.feeRatesSchema ?? schema,
    );
  }

  async readFee(): Promise<CompareFeeRow | null> {
    const row = await this.db.queryOne<FeeRateSqlRow>(
      pgSql`SELECT ${FEE_RATE_SELECT_COLS}
            FROM ${this.feeRatesTable}
            ORDER BY row_id ASC
            LIMIT 1`,
    );
    return row ? mapFeeRow(row) : null;
  }

  async findOfferById(shopId: string): Promise<CompareOfferRow | null> {
    const row = await this.db.queryOne<CompareOfferSqlRow>(
      pgSql`SELECT ${COMPARE_OFFER_SELECT_COLS}
            FROM ${this.offersTable}
            WHERE ${pgJoin(
              [pgSql`id = ${shopId.toLowerCase()}`, pgSql`${ACTIVE_OFFER_SQL}`],
              ' AND ',
            )}`,
    );
    return row ? mapCompareOfferRow(row) : null;
  }

  findBrandTokenOffer(
    brandToken: string,
    country: string,
  ): Promise<CompareOfferRow | null> {
    return findBrandTokenOfferInPg(this.db, this.offersTable, {
      brandToken,
      country,
      selectCols: COMPARE_OFFER_SELECT_COLS,
      mapRow: mapCompareOfferRow,
    });
  }
}
