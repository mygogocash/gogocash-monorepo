import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  StablecoinWithdrawFeeSeedPort,
  type StablecoinFeeRateRow,
  type StablecoinUsdRegionRule,
} from './stablecoin-withdraw-fee-seed.port';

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
  created_at: Date | null;
  updated_at: Date | null;
  extra: Record<string, unknown> | null;
};

function assignDecimalField(
  target: Record<string, unknown>,
  key: string,
  value: string | null,
  kind: string | null,
  rawValue: string | null,
  stored?: boolean | null,
): void {
  if ((stored === true && kind === 'null') || kind === 'null') {
    target[key] = null;
    return;
  }
  if (kind === 'text' && rawValue !== null) {
    target[key] = rawValue;
    return;
  }
  if (value !== null) {
    target[key] = Number(value);
  }
}

function mapFeeRateRow(row: FeeRateSqlRow): StablecoinFeeRateRow {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };

  assignDecimalField(
    out,
    'system',
    row.system,
    row.system_kind,
    row.system_raw,
    row.system_stored,
  );
  assignDecimalField(out, 'store', row.store, row.store_kind, row.store_raw);
  assignDecimalField(
    out,
    'minimum_withdraw',
    row.minimum_withdraw,
    row.minimum_withdraw_kind,
    row.minimum_withdraw_raw,
  );
  assignDecimalField(
    out,
    'minimum_withdraw_thb',
    row.minimum_withdraw_thb,
    row.minimum_withdraw_thb_kind,
    row.minimum_withdraw_thb_raw,
  );
  assignDecimalField(
    out,
    'minimum_withdraw_usd',
    row.minimum_withdraw_usd,
    row.minimum_withdraw_usd_kind,
    row.minimum_withdraw_usd_raw,
  );
  assignDecimalField(
    out,
    'fee_withdraw_thb',
    row.fee_withdraw_thb,
    row.fee_withdraw_thb_kind,
    row.fee_withdraw_thb_raw,
  );
  assignDecimalField(
    out,
    'fee_withdraw_usd',
    row.fee_withdraw_usd,
    row.fee_withdraw_usd_kind,
    row.fee_withdraw_usd_raw,
  );
  assignDecimalField(
    out,
    'max_cap',
    row.max_cap,
    row.max_cap_kind,
    row.max_cap_raw,
    row.max_cap_stored,
  );
  if (row.withdraw_regions !== null) {
    out.withdraw_regions = row.withdraw_regions;
  }
  if (row.global_max_cap_mode !== null) {
    out.global_max_cap_mode = row.global_max_cap_mode;
  }
  assignDecimalField(
    out,
    'global_max_cap_percent',
    row.global_max_cap_percent,
    row.global_max_cap_percent_kind,
    row.global_max_cap_percent_raw,
  );
  assignDecimalField(
    out,
    'global_max_cap_amount',
    row.global_max_cap_amount,
    row.global_max_cap_amount_kind,
    row.global_max_cap_amount_raw,
  );
  if (row.global_max_cap_currency !== null) {
    out.global_max_cap_currency = row.global_max_cap_currency;
  }
  assignDecimalField(
    out,
    'global_withdraw_fee',
    row.global_withdraw_fee,
    row.global_withdraw_fee_kind,
    row.global_withdraw_fee_raw,
  );
  assignDecimalField(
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
    out.withdraw_processing_days_min = row.withdraw_processing_days_min;
  }
  if (row.withdraw_processing_days_max !== null) {
    out.withdraw_processing_days_max = row.withdraw_processing_days_max;
  }
  assignDecimalField(
    out,
    'referral_bonus_percent',
    row.referral_bonus_percent,
    row.referral_bonus_percent_kind,
    row.referral_bonus_percent_raw,
    row.referral_bonus_percent_stored,
  );
  if (row.created_at !== null) out.createdAt = row.created_at;
  if (row.updated_at !== null) out.updatedAt = row.updated_at;
  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    Object.assign(out, row.extra);
  }
  return out as StablecoinFeeRateRow;
}

/**
 * `StablecoinWithdrawFeeSeedPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `fee_rates` (`0034_fee_rates.sql`).
 */
@Injectable()
export class PostgresStablecoinWithdrawFeeSeedAdapter extends StablecoinWithdrawFeeSeedPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable('fee_rates', schema);
  }

  async firstFeeRate(): Promise<StablecoinFeeRateRow | null> {
    const row = await this.db.queryOne<FeeRateSqlRow>(
      pgSql`SELECT id, system, system_stored, system_kind, system_raw,
                   store, store_kind, store_raw,
                   minimum_withdraw, minimum_withdraw_kind, minimum_withdraw_raw,
                   minimum_withdraw_thb, minimum_withdraw_thb_kind, minimum_withdraw_thb_raw,
                   minimum_withdraw_usd, minimum_withdraw_usd_kind, minimum_withdraw_usd_raw,
                   fee_withdraw_thb, fee_withdraw_thb_kind, fee_withdraw_thb_raw,
                   fee_withdraw_usd, fee_withdraw_usd_kind, fee_withdraw_usd_raw,
                   max_cap, max_cap_stored, max_cap_kind, max_cap_raw,
                   withdraw_regions, global_max_cap_mode,
                   global_max_cap_percent, global_max_cap_percent_kind, global_max_cap_percent_raw,
                   global_max_cap_amount, global_max_cap_amount_kind, global_max_cap_amount_raw,
                   global_max_cap_currency,
                   global_withdraw_fee, global_withdraw_fee_kind, global_withdraw_fee_raw,
                   global_minimum_withdraw, global_minimum_withdraw_kind, global_minimum_withdraw_raw,
                   global_withdraw_currency,
                   withdraw_processing_days_min, withdraw_processing_days_max,
                   referral_bonus_percent, referral_bonus_percent_stored,
                   referral_bonus_percent_kind, referral_bonus_percent_raw,
                   created_at, updated_at, extra
            FROM ${this.table}
            ORDER BY row_id ASC
            LIMIT 1`,
    );
    return row ? mapFeeRateRow(row) : null;
  }

  async pushUsdRegion(
    feeRateId: Types.ObjectId,
    countryCode: string,
    rule: StablecoinUsdRegionRule,
  ): Promise<boolean> {
    const updated = await this.db.execute(
      pgSql`UPDATE ${this.table}
            SET withdraw_regions = COALESCE(withdraw_regions, '[]'::jsonb) || ${JSON.stringify([rule])}::jsonb,
                updated_at = now()
            WHERE id = ${feeRateId.toHexString()}
              AND NOT EXISTS (
                SELECT 1
                FROM jsonb_array_elements(COALESCE(withdraw_regions, '[]'::jsonb)) AS elem
                WHERE elem->>'countryCode' = ${countryCode}
                  AND elem->>'currency' = 'USD'
              )`,
    );
    return updated > 0;
  }
}
