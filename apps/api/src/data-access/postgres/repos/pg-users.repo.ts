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

/** Row shape of `users` from `0005_core_users.sql`. */
export interface PgUserRow extends Record<string, unknown> {
  id: string;
  withdraw_lock_seq: string | number | bigint | null;
  quest_task_award_lock_seq: string | number | bigint | null;
  session_version: string | number | bigint | null;
  sessions_revoked_at: Date | null;
  address: string | null;
  id_crossmint: string | null;
  id_firebase: string;
  email: string | null;
  username: string | null;
  id_twitter: string | null;
  country: string | null;
  market: string | null;
  locale: string | null;
  privilege: string | null;
  mobile: string | null;
  phone: string | null;
  wallet_address: string | null;
  verified_phone_e164: string | null;
  birthdate: string | null;
  gender: string | null;
  provider: string | null;
  disabled: boolean | null;
  id_telegram: string | null;
  wallet_frozen: boolean | null;
  wallet_frozen_at: Date | null;
  wallet_frozen_by: string | null;
  referred_by: string | null;
  referral_window_days: number | null;
  referral_bonus_eligible: boolean | null;
  referral_code: string | null;
  credit_score: string | null;
  credit_tier: string | null;
  revenuecat_app_user_id: string | null;
  membership_tier: string | null;
  id_line: string | null;
  id_google: string | null;
  id_facebook: string | null;
  id_password: string | null;
  retired_password_uids: string[] | null;
  firebase_phone_uids: string[] | null;
  email_verified: boolean | null;
  email_linked_at: Date | null;
  email_undeliverable_at: Date | null;
  email_undeliverable_reason: string | null;
  email_undeliverable_fingerprint: string | null;
  email_undeliverable_cleared_at: Date | null;
  legal_address: string | null;
  state: string | null;
  city: string | null;
  zip: string | null;
  email_mcb: string | null;
  mycashback_linked_at: Date | null;
  mycashback_linked_by: string | null;
  mycashback_link_released_at: Date | null;
  avatar_url: string | null;
  consent: unknown;
  age_attested_at: Date | null;
  terms_version_accepted: string | null;
  terms_content_sha256_accepted: string | null;
  terms_accepted_at: Date | null;
  deletion_requested_at: Date | null;
  deletion_scheduled_for: Date | null;
  anonymized_at: Date | null;
  merged_into_user_id: string | null;
  merged_account_ids: string[] | null;
  deletion_follows_user_id: string | null;
  firebase_uid_pending_delete: string | null;
  firebase_uids_pending_delete: string[] | null;
  firebase_phones_pending_lookup: string[] | null;
  created_at: Date | null;
  updated_at: Date | null;
}

export type NewPgUserRow = Pick<PgUserRow, 'id' | 'id_firebase'> &
  Partial<Omit<PgUserRow, 'id' | 'id_firebase'>>;

export type PgUserPatch = Partial<Omit<PgUserRow, 'id'>>;

const USER_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'withdraw_lock_seq', kind: 'bigint' },
  { column: 'quest_task_award_lock_seq', kind: 'bigint' },
  { column: 'session_version', kind: 'bigint' },
  { column: 'sessions_revoked_at', kind: 'timestamptz' },
  { column: 'address', kind: 'scalar' },
  { column: 'id_crossmint', kind: 'scalar' },
  { column: 'id_firebase', kind: 'scalar' },
  { column: 'email', kind: 'scalar' },
  { column: 'username', kind: 'scalar' },
  { column: 'id_twitter', kind: 'scalar' },
  { column: 'country', kind: 'scalar' },
  { column: 'market', kind: 'scalar' },
  { column: 'locale', kind: 'scalar' },
  { column: 'privilege', kind: 'scalar' },
  { column: 'mobile', kind: 'scalar' },
  { column: 'phone', kind: 'scalar' },
  { column: 'wallet_address', kind: 'scalar' },
  { column: 'verified_phone_e164', kind: 'scalar' },
  { column: 'birthdate', kind: 'scalar' },
  { column: 'gender', kind: 'scalar' },
  { column: 'provider', kind: 'scalar' },
  { column: 'disabled', kind: 'scalar' },
  { column: 'id_telegram', kind: 'scalar' },
  { column: 'wallet_frozen', kind: 'scalar' },
  { column: 'wallet_frozen_at', kind: 'timestamptz' },
  { column: 'wallet_frozen_by', kind: 'scalar' },
  { column: 'referred_by', kind: 'scalar' },
  { column: 'referral_window_days', kind: 'scalar' },
  { column: 'referral_bonus_eligible', kind: 'scalar' },
  { column: 'referral_code', kind: 'scalar' },
  { column: 'credit_score', kind: 'decimal' },
  { column: 'credit_tier', kind: 'scalar' },
  { column: 'revenuecat_app_user_id', kind: 'scalar' },
  { column: 'membership_tier', kind: 'scalar' },
  { column: 'id_line', kind: 'scalar' },
  { column: 'id_google', kind: 'scalar' },
  { column: 'id_facebook', kind: 'scalar' },
  { column: 'id_password', kind: 'scalar' },
  { column: 'retired_password_uids', kind: 'text[]' },
  { column: 'firebase_phone_uids', kind: 'text[]' },
  { column: 'email_verified', kind: 'scalar' },
  { column: 'email_linked_at', kind: 'timestamptz' },
  { column: 'email_undeliverable_at', kind: 'timestamptz' },
  { column: 'email_undeliverable_reason', kind: 'scalar' },
  { column: 'email_undeliverable_fingerprint', kind: 'scalar' },
  { column: 'email_undeliverable_cleared_at', kind: 'timestamptz' },
  { column: 'legal_address', kind: 'scalar' },
  { column: 'state', kind: 'scalar' },
  { column: 'city', kind: 'scalar' },
  { column: 'zip', kind: 'scalar' },
  { column: 'email_mcb', kind: 'scalar' },
  { column: 'mycashback_linked_at', kind: 'timestamptz' },
  { column: 'mycashback_linked_by', kind: 'scalar' },
  { column: 'mycashback_link_released_at', kind: 'timestamptz' },
  { column: 'avatar_url', kind: 'scalar' },
  { column: 'consent', kind: 'jsonb' },
  { column: 'age_attested_at', kind: 'timestamptz' },
  { column: 'terms_version_accepted', kind: 'scalar' },
  { column: 'terms_content_sha256_accepted', kind: 'scalar' },
  { column: 'terms_accepted_at', kind: 'timestamptz' },
  { column: 'deletion_requested_at', kind: 'timestamptz' },
  { column: 'deletion_scheduled_for', kind: 'timestamptz' },
  { column: 'anonymized_at', kind: 'timestamptz' },
  { column: 'merged_into_user_id', kind: 'scalar' },
  { column: 'merged_account_ids', kind: 'text[]' },
  { column: 'deletion_follows_user_id', kind: 'scalar' },
  { column: 'firebase_uid_pending_delete', kind: 'scalar' },
  { column: 'firebase_uids_pending_delete', kind: 'text[]' },
  { column: 'firebase_phones_pending_lookup', kind: 'text[]' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_USER_COLS = pgRaw(
  USER_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

/**
 * Canonical shared Postgres repository for `users` and `user_mycashback_links`
 * (`0005_core_users.sql`). Module ports delegate to this repository instead of
 * duplicating `users` SQL per module folder (decision `2A`).
 */
export class PgUsersRepo {
  private readonly usersTable: PgRawSql;
  private readonly linksTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.usersTable = pgTable('users', schema);
    this.linksTable = pgTable('user_mycashback_links', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgUserRow | null> {
    return executorFor(this.db, tx).queryOne<PgUserRow>(
      pgSql`SELECT ${SELECT_USER_COLS} FROM ${this.usersTable} WHERE id = ${id}`,
    );
  }

  async findByIds(
    ids: readonly string[],
    tx?: TransactionToken | null,
  ): Promise<PgUserRow[]> {
    if (ids.length === 0) return [];
    return executorFor(this.db, tx).query<PgUserRow>(
      pgSql`SELECT ${SELECT_USER_COLS} FROM ${this.usersTable} WHERE id = ANY(${ids}::text[])`,
    );
  }

  async findByFirebaseId(
    idFirebase: string,
    tx?: TransactionToken | null,
  ): Promise<PgUserRow | null> {
    return executorFor(this.db, tx).queryOne<PgUserRow>(
      pgSql`SELECT ${SELECT_USER_COLS} FROM ${this.usersTable} WHERE id_firebase = ${idFirebase}`,
    );
  }

  async findByEmail(
    email: string,
    tx?: TransactionToken | null,
  ): Promise<PgUserRow | null> {
    return executorFor(this.db, tx).queryOne<PgUserRow>(
      pgSql`SELECT ${SELECT_USER_COLS} FROM ${this.usersTable} WHERE email = ${email}`,
    );
  }

  async findByMobile(
    mobile: string,
    tx?: TransactionToken | null,
  ): Promise<PgUserRow | null> {
    return executorFor(this.db, tx).queryOne<PgUserRow>(
      pgSql`SELECT ${SELECT_USER_COLS} FROM ${this.usersTable} WHERE mobile = ${mobile}`,
    );
  }

  async findByReferralCode(
    referralCode: string,
    tx?: TransactionToken | null,
  ): Promise<PgUserRow | null> {
    return executorFor(this.db, tx).queryOne<PgUserRow>(
      pgSql`SELECT ${SELECT_USER_COLS} FROM ${this.usersTable} WHERE referral_code = ${referralCode}`,
    );
  }

  async insert(
    row: NewPgUserRow,
    tx: TransactionToken | null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.usersTable,
      USER_COLUMNS,
      row,
      tx,
    );
  }

  async updateFields(
    id: string,
    patch: PgUserPatch,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    return patchById(this.db, this.usersTable, id, USER_COLUMNS, patch, tx);
  }

  /**
   * Acquires the per-member withdrawal lock inside `tx`, matching MongoDB's
   * `$inc: { withdraw_lock_seq: 1 }` with `merged_into_user_id IS NULL`.
   * Returns `null` when the user does not exist or has been merged.
   */
  async acquireWithdrawLock(
    userId: string,
    tx: TransactionToken,
  ): Promise<{ seq: bigint } | null> {
    const row = await executorFor(this.db, tx).queryOne<{
      withdraw_lock_seq: string | number | bigint;
    }>(
      pgSql`UPDATE ${this.usersTable}
        SET withdraw_lock_seq = coalesce(withdraw_lock_seq, 0) + 1
        WHERE id = ${userId} AND merged_into_user_id IS NULL
        RETURNING withdraw_lock_seq`,
    );
    return row ? { seq: BigInt(row.withdraw_lock_seq) } : null;
  }

  /**
   * Acquires the per-member quest-task award lock inside `tx`, matching
   * MongoDB's `$inc: { quest_task_award_lock_seq: 1 }` with `NOT_MERGED`.
   */
  async acquireQuestTaskAwardLock(
    userId: string,
    tx: TransactionToken,
  ): Promise<{ seq: bigint } | null> {
    const row = await executorFor(this.db, tx).queryOne<{
      quest_task_award_lock_seq: string | number | bigint;
    }>(
      pgSql`UPDATE ${this.usersTable}
        SET quest_task_award_lock_seq = coalesce(quest_task_award_lock_seq, 0) + 1
        WHERE id = ${userId} AND merged_into_user_id IS NULL
        RETURNING quest_task_award_lock_seq`,
    );
    return row ? { seq: BigInt(row.quest_task_award_lock_seq) } : null;
  }

  async listLinkedMyCashbackIds(
    userId: string,
    tx?: TransactionToken | null,
  ): Promise<string[]> {
    const rows = await executorFor(this.db, tx).query<{
      mycashback_id: string;
    }>(
      pgSql`SELECT mycashback_id FROM ${this.linksTable} WHERE user_id = ${userId} ORDER BY array_index ASC`,
    );
    return rows.map((r) => r.mycashback_id);
  }

  /**
   * Replaces a member's ordered `user_mycashback_links` inside `tx`.
   * Poisons `tx` with `DuplicateKeyError` if a MyCashBack account is already
   * linked to another user (`uniq_user_mycashback_linked_id`).
   */
  async replaceLinkedMyCashbackIds(
    userId: string,
    myCashbackIds: readonly string[],
    tx: TransactionToken,
  ): Promise<void> {
    const exec = executorFor(this.db, tx);
    await exec.execute(
      pgSql`DELETE FROM ${this.linksTable} WHERE user_id = ${userId}`,
    );
    for (let index = 0; index < myCashbackIds.length; index++) {
      try {
        await exec.execute(
          pgSql`INSERT INTO ${this.linksTable} (user_id, array_index, mycashback_id)
            VALUES (${userId}, ${index}, ${myCashbackIds[index]})`,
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
