import type { TransactionToken } from '../../transaction.port';
import {
  isPgUniqueViolation,
  pgDirectDuplicateIn,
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

/** Row shape of `user_mycashbacks` from `0026_user_mycashbacks.sql`. */
export interface PgUserMyCashbackRow extends Record<string, unknown> {
  id: string;
  buyer_id: string | null;
  buyer_token: string | null;
  phone_number: string | null;
  email: string | null;
  publisher_id: string | null;
  balance_stored: boolean;
  binded: boolean | null;
  first_name: string | null;
  last_name: string | null;
  facebook_identity: string | null;
  instagram_identity: string | null;
  twitter_identity: string | null;
  line_identity: string | null;
  metadata_current_language: string | null;
  metadata_first_time_bonus_amount: string | null;
  metadata_got_first_time_bonus: boolean | null;
  metadata_joined_stair_sequence_bonus: boolean | null;
  metadata_joined_stair_sequence_bonus_at: Date | null;
  metadata_joined_vip_bonus: boolean | null;
  metadata_joined_vip_bonus_at: Date | null;
  rating: string | null;
  address: string | null;
  city: string | null;
  zip_code: string | null;
  banned: boolean | null;
  banned_stored: boolean;
  banned_note: string | null;
  note: string | null;
  gender: string | null;
  credit_score_type: string | null;
  is_re_seller: boolean | null;
  date_of_birth: Date | null;
  email_verified: boolean | null;
  phone_number_verified: boolean | null;
  flags_has_request_tngd_token: boolean | null;
  flags_is_redirected_from_browser: boolean | null;
  picture_profile: string | null;
  withdrawal_password: string | null;
  created_at: Date | null;
  updated_at: Date | null;
}

export type PgUserMyCashbackInsert = Pick<
  PgUserMyCashbackRow,
  'id' | 'balance_stored' | 'banned_stored'
> &
  Partial<Omit<PgUserMyCashbackRow, 'id' | 'balance_stored' | 'banned_stored'>>;

export type PgUserMyCashbackPatch = Partial<Omit<PgUserMyCashbackRow, 'id'>>;

/** Row shape of `user_mycashback_balances` from `0026_user_mycashbacks.sql`. */
export interface PgUserMyCashbackBalanceRow extends Record<string, unknown> {
  user_mycashback_id: string;
  balance_stored: boolean;
  array_index: number;
  entry_id: string | null;
  amount: string | null;
  currency: string | null;
  last_updated: Date | null;
  created_at: Date | null;
  updated_at: Date | null;
}

export type PgUserMyCashbackBalanceEntry = Omit<
  PgUserMyCashbackBalanceRow,
  'user_mycashback_id' | 'balance_stored' | 'array_index'
>;

const USER_MYCASHBACK_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'buyer_id', kind: 'scalar' },
  { column: 'buyer_token', kind: 'scalar' },
  { column: 'phone_number', kind: 'scalar' },
  { column: 'email', kind: 'scalar' },
  { column: 'publisher_id', kind: 'scalar' },
  { column: 'balance_stored', kind: 'scalar' },
  { column: 'binded', kind: 'scalar' },
  { column: 'first_name', kind: 'scalar' },
  { column: 'last_name', kind: 'scalar' },
  { column: 'facebook_identity', kind: 'scalar' },
  { column: 'instagram_identity', kind: 'scalar' },
  { column: 'twitter_identity', kind: 'scalar' },
  { column: 'line_identity', kind: 'scalar' },
  { column: 'metadata_current_language', kind: 'scalar' },
  { column: 'metadata_first_time_bonus_amount', kind: 'decimal' },
  { column: 'metadata_got_first_time_bonus', kind: 'scalar' },
  { column: 'metadata_joined_stair_sequence_bonus', kind: 'scalar' },
  { column: 'metadata_joined_stair_sequence_bonus_at', kind: 'timestamptz' },
  { column: 'metadata_joined_vip_bonus', kind: 'scalar' },
  { column: 'metadata_joined_vip_bonus_at', kind: 'timestamptz' },
  { column: 'rating', kind: 'decimal' },
  { column: 'address', kind: 'scalar' },
  { column: 'city', kind: 'scalar' },
  { column: 'zip_code', kind: 'scalar' },
  { column: 'banned', kind: 'scalar' },
  { column: 'banned_stored', kind: 'scalar' },
  { column: 'banned_note', kind: 'scalar' },
  { column: 'note', kind: 'scalar' },
  { column: 'gender', kind: 'scalar' },
  { column: 'credit_score_type', kind: 'decimal' },
  { column: 'is_re_seller', kind: 'scalar' },
  { column: 'date_of_birth', kind: 'timestamptz' },
  { column: 'email_verified', kind: 'scalar' },
  { column: 'phone_number_verified', kind: 'scalar' },
  { column: 'flags_has_request_tngd_token', kind: 'scalar' },
  { column: 'flags_is_redirected_from_browser', kind: 'scalar' },
  { column: 'picture_profile', kind: 'scalar' },
  { column: 'withdrawal_password', kind: 'scalar' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_UMCB_COLS = pgRaw(
  USER_MYCASHBACK_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

const SELECT_BALANCE_COLS = pgRaw(
  [
    '"user_mycashback_id"',
    '"balance_stored"',
    '"array_index"',
    '"entry_id"',
    '"amount"',
    '"currency"',
    '"last_updated"',
    '"created_at"',
    '"updated_at"',
  ].join(', '),
);

/**
 * Canonical shared Postgres repository for `user_mycashbacks` and
 * `user_mycashback_balances` (`0026_user_mycashbacks.sql`, decision `2A`).
 */
export class PgUserMyCashbacksRepo {
  private readonly accountsTable: PgRawSql;
  private readonly balancesTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.accountsTable = pgTable('user_mycashbacks', schema);
    this.balancesTable = pgTable('user_mycashback_balances', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgUserMyCashbackRow | null> {
    return executorFor(this.db, tx).queryOne<PgUserMyCashbackRow>(
      pgSql`SELECT ${SELECT_UMCB_COLS} FROM ${this.accountsTable} WHERE id = ${id}`,
    );
  }

  async findByIds(
    ids: readonly string[],
    tx?: TransactionToken | null,
  ): Promise<PgUserMyCashbackRow[]> {
    if (ids.length === 0) return [];
    return executorFor(this.db, tx).query<PgUserMyCashbackRow>(
      pgSql`SELECT ${SELECT_UMCB_COLS} FROM ${this.accountsTable} WHERE id = ANY(${ids}::text[])`,
    );
  }

  async findByBuyerId(
    buyerId: string | null,
    tx?: TransactionToken | null,
  ): Promise<PgUserMyCashbackRow | null> {
    return executorFor(this.db, tx).queryOne<PgUserMyCashbackRow>(
      pgSql`SELECT ${SELECT_UMCB_COLS} FROM ${this.accountsTable}
        WHERE buyer_id IS NOT DISTINCT FROM ${buyerId}::text`,
    );
  }

  async findByEmails(
    emails: readonly string[],
    tx?: TransactionToken | null,
  ): Promise<PgUserMyCashbackRow[]> {
    if (emails.length === 0) return [];
    return executorFor(this.db, tx).query<PgUserMyCashbackRow>(
      pgSql`SELECT ${SELECT_UMCB_COLS} FROM ${this.accountsTable}
        WHERE email = ANY(${[...emails]}::text[])`,
    );
  }

  async findByPhoneNumbers(
    phones: readonly string[],
    tx?: TransactionToken | null,
  ): Promise<PgUserMyCashbackRow[]> {
    if (phones.length === 0) return [];
    return executorFor(this.db, tx).query<PgUserMyCashbackRow>(
      pgSql`SELECT ${SELECT_UMCB_COLS} FROM ${this.accountsTable}
        WHERE phone_number = ANY(${[...phones]}::text[])`,
    );
  }

  async insert(
    row: PgUserMyCashbackInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.accountsTable,
      USER_MYCASHBACK_COLUMNS,
      row,
      tx,
    );
  }

  async updateFields(
    id: string,
    patch: PgUserMyCashbackPatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    return patchById(
      this.db,
      this.accountsTable,
      id,
      USER_MYCASHBACK_COLUMNS,
      patch,
      tx,
    );
  }

  async deleteById(
    id: string,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    const count = await executorFor(this.db, tx).execute(
      pgSql`DELETE FROM ${this.accountsTable} WHERE id = ${id}`,
    );
    return count === 1;
  }

  async listBalancesByAccountId(
    accountId: string,
    tx?: TransactionToken | null,
  ): Promise<PgUserMyCashbackBalanceRow[]> {
    return executorFor(this.db, tx).query<PgUserMyCashbackBalanceRow>(
      pgSql`SELECT ${SELECT_BALANCE_COLS} FROM ${this.balancesTable}
        WHERE user_mycashback_id = ${accountId}
        ORDER BY array_index ASC`,
    );
  }

  async listBalancesByAccountIds(
    accountIds: readonly string[],
    tx?: TransactionToken | null,
  ): Promise<PgUserMyCashbackBalanceRow[]> {
    if (accountIds.length === 0) return [];
    return executorFor(this.db, tx).query<PgUserMyCashbackBalanceRow>(
      pgSql`SELECT ${SELECT_BALANCE_COLS} FROM ${this.balancesTable}
        WHERE user_mycashback_id = ANY(${[...accountIds]}::text[])
        ORDER BY user_mycashback_id ASC, array_index ASC`,
    );
  }

  /**
   * Replaces ordered `user_mycashback_balances` rows inside `tx`. Requires the
   * parent row to hold `balance_stored = true` (enforced by foreign key
   * `user_mycashback_balances_user_mycashback_id_fkey`).
   */
  async replaceBalances(
    accountId: string,
    entries: readonly PgUserMyCashbackBalanceEntry[],
    tx: TransactionToken,
  ): Promise<void> {
    const exec = executorFor(this.db, tx);
    await exec.execute(
      pgSql`DELETE FROM ${this.balancesTable} WHERE user_mycashback_id = ${accountId}`,
    );
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index];
      const amountVal =
        entry.amount === null || entry.amount === undefined
          ? null
          : entry.amount;
      const lastUpdated =
        entry.last_updated instanceof Date
          ? entry.last_updated.toISOString()
          : (entry.last_updated ?? null);
      const createdAt =
        entry.created_at instanceof Date
          ? entry.created_at.toISOString()
          : (entry.created_at ?? null);
      const updatedAt =
        entry.updated_at instanceof Date
          ? entry.updated_at.toISOString()
          : (entry.updated_at ?? null);
      try {
        await exec.execute(
          pgSql`INSERT INTO ${this.balancesTable} (
              user_mycashback_id, balance_stored, array_index, entry_id,
              amount, currency, last_updated, created_at, updated_at
            ) VALUES (
              ${accountId}, ${true}, ${index}, ${entry.entry_id ?? null},
              ${amountVal}::numeric, ${entry.currency ?? null},
              ${lastUpdated}::timestamptz, ${createdAt}::timestamptz,
              ${updatedAt}::timestamptz
            )`,
        );
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          throw pgDirectDuplicateIn(tx, error);
        }
        throw error;
      }
    }
  }
}
