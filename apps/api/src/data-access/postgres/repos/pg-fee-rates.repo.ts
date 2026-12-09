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

/** Row shape of `fee_rates` from `0034_fee_rates.sql`. */
export interface PgFeeRateRow extends Record<string, unknown> {
  row_id: string | number | bigint;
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
  extra: unknown;
}

/** `row_id` is `GENERATED ALWAYS AS IDENTITY` and cannot be written directly. */
export type PgFeeRateInsert = Pick<PgFeeRateRow, 'id'> &
  Partial<Omit<PgFeeRateRow, 'id' | 'row_id'>>;

export type PgFeeRatePatch = Partial<Omit<PgFeeRateRow, 'id' | 'row_id'>>;

const FEE_RATE_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'system', kind: 'decimal' },
  { column: 'system_stored', kind: 'scalar' },
  { column: 'system_kind', kind: 'scalar' },
  { column: 'system_raw', kind: 'scalar' },
  { column: 'store', kind: 'decimal' },
  { column: 'store_kind', kind: 'scalar' },
  { column: 'store_raw', kind: 'scalar' },
  { column: 'minimum_withdraw', kind: 'decimal' },
  { column: 'minimum_withdraw_kind', kind: 'scalar' },
  { column: 'minimum_withdraw_raw', kind: 'scalar' },
  { column: 'minimum_withdraw_thb', kind: 'decimal' },
  { column: 'minimum_withdraw_thb_kind', kind: 'scalar' },
  { column: 'minimum_withdraw_thb_raw', kind: 'scalar' },
  { column: 'minimum_withdraw_usd', kind: 'decimal' },
  { column: 'minimum_withdraw_usd_kind', kind: 'scalar' },
  { column: 'minimum_withdraw_usd_raw', kind: 'scalar' },
  { column: 'fee_withdraw_thb', kind: 'decimal' },
  { column: 'fee_withdraw_thb_kind', kind: 'scalar' },
  { column: 'fee_withdraw_thb_raw', kind: 'scalar' },
  { column: 'fee_withdraw_usd', kind: 'decimal' },
  { column: 'fee_withdraw_usd_kind', kind: 'scalar' },
  { column: 'fee_withdraw_usd_raw', kind: 'scalar' },
  { column: 'max_cap', kind: 'decimal' },
  { column: 'max_cap_stored', kind: 'scalar' },
  { column: 'max_cap_kind', kind: 'scalar' },
  { column: 'max_cap_raw', kind: 'scalar' },
  { column: 'withdraw_regions', kind: 'jsonb' },
  { column: 'global_max_cap_mode', kind: 'scalar' },
  { column: 'global_max_cap_percent', kind: 'decimal' },
  { column: 'global_max_cap_percent_kind', kind: 'scalar' },
  { column: 'global_max_cap_percent_raw', kind: 'scalar' },
  { column: 'global_max_cap_amount', kind: 'decimal' },
  { column: 'global_max_cap_amount_kind', kind: 'scalar' },
  { column: 'global_max_cap_amount_raw', kind: 'scalar' },
  { column: 'global_max_cap_currency', kind: 'scalar' },
  { column: 'global_withdraw_fee', kind: 'decimal' },
  { column: 'global_withdraw_fee_kind', kind: 'scalar' },
  { column: 'global_withdraw_fee_raw', kind: 'scalar' },
  { column: 'global_minimum_withdraw', kind: 'decimal' },
  { column: 'global_minimum_withdraw_kind', kind: 'scalar' },
  { column: 'global_minimum_withdraw_raw', kind: 'scalar' },
  { column: 'global_withdraw_currency', kind: 'scalar' },
  { column: 'withdraw_processing_days_min', kind: 'scalar' },
  { column: 'withdraw_processing_days_max', kind: 'scalar' },
  { column: 'referral_bonus_percent', kind: 'decimal' },
  { column: 'referral_bonus_percent_stored', kind: 'scalar' },
  { column: 'referral_bonus_percent_kind', kind: 'scalar' },
  { column: 'referral_bonus_percent_raw', kind: 'scalar' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
  { column: 'extra', kind: 'jsonb' },
];

const SELECT_FEE_RATE_COLS = pgRaw(
  ['"row_id"', ...FEE_RATE_COLUMNS.map((c) => `"${c.column}"`)].join(', '),
);

/**
 * Canonical shared Postgres repository for `fee_rates` (`0034_fee_rates.sql`,
 * decision `2A`). `findSingleton` orders by write order (`row_id ASC LIMIT 1`),
 * matching MongoDB's bare `findOne()` natural order.
 */
export class PgFeeRatesRepo {
  private readonly feeRatesTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.feeRatesTable = pgTable('fee_rates', schema);
  }

  async findSingleton(
    tx?: TransactionToken | null,
  ): Promise<PgFeeRateRow | null> {
    return executorFor(this.db, tx).queryOne<PgFeeRateRow>(
      pgSql`SELECT ${SELECT_FEE_RATE_COLS} FROM ${this.feeRatesTable}
        ORDER BY row_id ASC
        LIMIT 1`,
    );
  }

  async findAll(tx?: TransactionToken | null): Promise<PgFeeRateRow[]> {
    return executorFor(this.db, tx).query<PgFeeRateRow>(
      pgSql`SELECT ${SELECT_FEE_RATE_COLS} FROM ${this.feeRatesTable}
        ORDER BY row_id ASC`,
    );
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgFeeRateRow | null> {
    return executorFor(this.db, tx).queryOne<PgFeeRateRow>(
      pgSql`SELECT ${SELECT_FEE_RATE_COLS} FROM ${this.feeRatesTable} WHERE id = ${id}`,
    );
  }

  async insert(
    row: PgFeeRateInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.feeRatesTable,
      FEE_RATE_COLUMNS,
      row,
      tx,
    );
  }

  async updateFields(
    id: string,
    patch: PgFeeRatePatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    return patchById(
      this.db,
      this.feeRatesTable,
      id,
      FEE_RATE_COLUMNS,
      patch,
      tx,
    );
  }
}
