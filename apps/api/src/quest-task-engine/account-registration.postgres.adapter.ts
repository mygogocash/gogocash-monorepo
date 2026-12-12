import { randomInt } from 'node:crypto';
import type { Pool } from 'pg';

import { normalizeReferralCode } from 'src/common/referral-code';
import { MERGE_CHAIN_MAX_HOPS } from 'src/user/merged-account';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { isPostgresUniqueViolation } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  AccountRegistrationPort,
  type RegistrationDecisionWrite,
  type RegistrationOutboxWrite,
  type RegistrationTermsKey,
  type RegistrationTermsWrite,
  type RegistrationTransitionWrite,
  type RegistrationUserRow,
  type RegistrationUserWrite,
} from './account-registration.port';
import {
  duplicateKeyWithCode11000,
  execFor,
  newObjectIdHex,
  parseUtcDate,
  toObjectIdHex,
  utcDateBind,
  utcDateOrNullBind,
  utcIsoSelect,
} from './quest-task-engine.postgres.helpers';

type ColumnKind =
  | 'text'
  | 'boolean'
  | 'int'
  | 'bigint'
  | 'decimal'
  | 'date'
  | 'text_array'
  | 'jsonb';

interface UserColumnSpec {
  readonly prop: string;
  readonly col: string;
  readonly kind: ColumnKind;
}

const USER_COLUMNS: readonly UserColumnSpec[] = [
  { prop: 'withdraw_lock_seq', col: 'withdraw_lock_seq', kind: 'bigint' },
  {
    prop: 'quest_task_award_lock_seq',
    col: 'quest_task_award_lock_seq',
    kind: 'bigint',
  },
  { prop: 'session_version', col: 'session_version', kind: 'bigint' },
  { prop: 'sessions_revoked_at', col: 'sessions_revoked_at', kind: 'date' },
  { prop: 'address', col: 'address', kind: 'text' },
  { prop: 'id_crossmint', col: 'id_crossmint', kind: 'text' },
  { prop: 'id_firebase', col: 'id_firebase', kind: 'text' },
  { prop: 'email', col: 'email', kind: 'text' },
  { prop: 'username', col: 'username', kind: 'text' },
  { prop: 'id_twitter', col: 'id_twitter', kind: 'text' },
  { prop: 'country', col: 'country', kind: 'text' },
  { prop: 'market', col: 'market', kind: 'text' },
  { prop: 'locale', col: 'locale', kind: 'text' },
  { prop: 'privilege', col: 'privilege', kind: 'text' },
  { prop: 'mobile', col: 'mobile', kind: 'text' },
  { prop: 'phone', col: 'phone', kind: 'text' },
  { prop: 'wallet_address', col: 'wallet_address', kind: 'text' },
  { prop: 'verified_phone_e164', col: 'verified_phone_e164', kind: 'text' },
  { prop: 'birthdate', col: 'birthdate', kind: 'text' },
  { prop: 'gender', col: 'gender', kind: 'text' },
  { prop: 'provider', col: 'provider', kind: 'text' },
  { prop: 'disabled', col: 'disabled', kind: 'boolean' },
  { prop: 'id_telegram', col: 'id_telegram', kind: 'text' },
  { prop: 'wallet_frozen', col: 'wallet_frozen', kind: 'boolean' },
  { prop: 'wallet_frozen_at', col: 'wallet_frozen_at', kind: 'date' },
  { prop: 'wallet_frozen_by', col: 'wallet_frozen_by', kind: 'text' },
  { prop: 'referred_by', col: 'referred_by', kind: 'text' },
  { prop: 'referral_window_days', col: 'referral_window_days', kind: 'int' },
  {
    prop: 'referral_bonus_eligible',
    col: 'referral_bonus_eligible',
    kind: 'boolean',
  },
  { prop: 'referral_code', col: 'referral_code', kind: 'text' },
  { prop: 'credit_score', col: 'credit_score', kind: 'decimal' },
  { prop: 'credit_tier', col: 'credit_tier', kind: 'text' },
  {
    prop: 'revenuecat_app_user_id',
    col: 'revenuecat_app_user_id',
    kind: 'text',
  },
  { prop: 'membership_tier', col: 'membership_tier', kind: 'text' },
  { prop: 'id_line', col: 'id_line', kind: 'text' },
  { prop: 'id_google', col: 'id_google', kind: 'text' },
  { prop: 'id_facebook', col: 'id_facebook', kind: 'text' },
  { prop: 'id_password', col: 'id_password', kind: 'text' },
  {
    prop: 'retired_password_uids',
    col: 'retired_password_uids',
    kind: 'text_array',
  },
  {
    prop: 'firebase_phone_uids',
    col: 'firebase_phone_uids',
    kind: 'text_array',
  },
  { prop: 'email_verified', col: 'email_verified', kind: 'boolean' },
  { prop: 'email_linked_at', col: 'email_linked_at', kind: 'date' },
  {
    prop: 'email_undeliverable_at',
    col: 'email_undeliverable_at',
    kind: 'date',
  },
  {
    prop: 'email_undeliverable_reason',
    col: 'email_undeliverable_reason',
    kind: 'text',
  },
  {
    prop: 'email_undeliverable_fingerprint',
    col: 'email_undeliverable_fingerprint',
    kind: 'text',
  },
  {
    prop: 'email_undeliverable_cleared_at',
    col: 'email_undeliverable_cleared_at',
    kind: 'date',
  },
  { prop: 'legal_address', col: 'legal_address', kind: 'text' },
  { prop: 'state', col: 'state', kind: 'text' },
  { prop: 'city', col: 'city', kind: 'text' },
  { prop: 'zip', col: 'zip', kind: 'text' },
  { prop: 'email_mcb', col: 'email_mcb', kind: 'text' },
  { prop: 'mycashback_linked_at', col: 'mycashback_linked_at', kind: 'date' },
  { prop: 'mycashback_linked_by', col: 'mycashback_linked_by', kind: 'text' },
  {
    prop: 'mycashback_link_released_at',
    col: 'mycashback_link_released_at',
    kind: 'date',
  },
  { prop: 'avatar_url', col: 'avatar_url', kind: 'text' },
  { prop: 'consent', col: 'consent', kind: 'jsonb' },
  { prop: 'age_attested_at', col: 'age_attested_at', kind: 'date' },
  {
    prop: 'terms_version_accepted',
    col: 'terms_version_accepted',
    kind: 'text',
  },
  {
    prop: 'terms_content_sha256_accepted',
    col: 'terms_content_sha256_accepted',
    kind: 'text',
  },
  { prop: 'terms_accepted_at', col: 'terms_accepted_at', kind: 'date' },
  { prop: 'deletion_requested_at', col: 'deletion_requested_at', kind: 'date' },
  {
    prop: 'deletion_scheduled_for',
    col: 'deletion_scheduled_for',
    kind: 'date',
  },
  { prop: 'anonymized_at', col: 'anonymized_at', kind: 'date' },
  { prop: 'merged_into_user_id', col: 'merged_into_user_id', kind: 'text' },
  { prop: 'merged_account_ids', col: 'merged_account_ids', kind: 'text_array' },
  {
    prop: 'deletion_follows_user_id',
    col: 'deletion_follows_user_id',
    kind: 'text',
  },
  {
    prop: 'firebase_uid_pending_delete',
    col: 'firebase_uid_pending_delete',
    kind: 'text',
  },
  {
    prop: 'firebase_uids_pending_delete',
    col: 'firebase_uids_pending_delete',
    kind: 'text_array',
  },
  {
    prop: 'firebase_phones_pending_lookup',
    col: 'firebase_phones_pending_lookup',
    kind: 'text_array',
  },
  { prop: 'createdAt', col: 'created_at', kind: 'date' },
  { prop: 'updatedAt', col: 'updated_at', kind: 'date' },
];

const KNOWN_USER_PROPS = new Set<string>([
  '_id',
  '__v',
  ...USER_COLUMNS.map((c) => c.prop),
]);

const USER_SELECT_FRAGMENT = pgJoin(
  [
    pgSql`id`,
    ...USER_COLUMNS.map((c) =>
      c.kind === 'date' ? utcIsoSelect(c.col, c.col) : pgSql`${pgRaw(c.col)}`,
    ),
    pgSql`extra`,
  ],
  ', ',
);

function bindUserValue(kind: ColumnKind, raw: unknown): PgSqlFragment {
  if (raw === null || raw === undefined) {
    switch (kind) {
      case 'date':
        return pgSql`NULL::timestamptz`;
      case 'boolean':
        return pgSql`NULL::boolean`;
      case 'int':
        return pgSql`NULL::integer`;
      case 'bigint':
        return pgSql`NULL::bigint`;
      case 'decimal':
        return pgSql`NULL::numeric`;
      case 'text_array':
        return pgSql`NULL::text[]`;
      case 'jsonb':
        return pgSql`NULL::jsonb`;
      default:
        return pgSql`NULL::text`;
    }
  }
  switch (kind) {
    case 'date':
      return utcDateBind(raw as Date | string | number);
    case 'boolean':
      return pgSql`${Boolean(raw)}::boolean`;
    case 'int':
      return pgSql`${Number(raw)}::integer`;
    case 'bigint':
      return pgSql`${Number(raw)}::bigint`;
    case 'decimal':
      return pgSql`${String(raw)}::numeric`;
    case 'text_array':
      return pgSql`${(raw as string[]).map(String)}::text[]`;
    case 'jsonb':
      return pgSql`${JSON.stringify(raw)}::jsonb`;
    default:
      return pgSql`${String(raw)}`;
  }
}

function mapUserRow(row: Record<string, unknown>): RegistrationUserRow {
  const out: RegistrationUserRow = { _id: String(row.id) };
  for (const spec of USER_COLUMNS) {
    const val = row[spec.col];
    if (val === null || val === undefined) continue;
    if (spec.kind === 'date') {
      const parsed = parseUtcDate(val);
      if (parsed) out[spec.prop] = parsed;
    } else if (spec.kind === 'bigint' || spec.kind === 'decimal') {
      out[spec.prop] = Number(val);
    } else {
      out[spec.prop] = val;
    }
  }
  if (row.extra && typeof row.extra === 'object') {
    for (const [k, v] of Object.entries(row.extra as Record<string, unknown>)) {
      if (v !== null && v !== undefined && !(k in out)) {
        out[k] = v;
      }
    }
  }
  return out;
}

function extractExtra(
  document: RegistrationUserWrite,
): Record<string, unknown> | null {
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(document)) {
    if (!KNOWN_USER_PROPS.has(key) && value !== undefined) {
      extra[key] = value;
    }
  }
  return Object.keys(extra).length > 0 ? extra : null;
}

/**
 * Direct-`pg` implementation of {@link AccountRegistrationPort} backed by
 * `users`, `terms_acceptances`, `terms_decisions`, `quest_account_transitions`,
 * and `quest_outbox` (`0005`, `0043`, `0044`, `0048`).
 */
export class PostgresAccountRegistrationAdapter extends AccountRegistrationPort {
  private readonly usersTable;
  private readonly termsAcceptancesTable;
  private readonly termsDecisionsTable;
  private readonly accountTransitionsTable;
  private readonly outboxTable;

  constructor(
    private readonly pool: Pool,
    schema?: string,
  ) {
    super();
    this.usersTable = pgTable('users', schema);
    this.termsAcceptancesTable = pgTable('terms_acceptances', schema);
    this.termsDecisionsTable = pgTable('terms_decisions', schema);
    this.accountTransitionsTable = pgTable('quest_account_transitions', schema);
    this.outboxTable = pgTable('quest_outbox', schema);
  }

  async findUserByFirebase(
    idFirebase: string,
    tx: TransactionToken | null,
  ): Promise<RegistrationUserRow | null> {
    const exec = execFor(this.pool, tx);
    const row = await exec.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${USER_SELECT_FRAGMENT}
      FROM ${this.usersTable}
      WHERE id_firebase = ${idFirebase}
      LIMIT 1
    `);
    return row ? mapUserRow(row) : null;
  }

  async findUserById(
    id: string,
    tx: TransactionToken | null,
  ): Promise<RegistrationUserRow | null> {
    const hex = toObjectIdHex(id);
    const exec = execFor(this.pool, tx);
    const row = await exec.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${USER_SELECT_FRAGMENT}
      FROM ${this.usersTable}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row ? mapUserRow(row) : null;
  }

  async createUser(
    document: RegistrationUserWrite,
    tx: TransactionToken | null,
  ): Promise<RegistrationUserRow | null> {
    const hex = toObjectIdHex(document._id);
    const now = new Date();
    const docWithStamps: RegistrationUserWrite = {
      ...document,
      createdAt: (document.createdAt as Date | undefined) ?? now,
      updatedAt: (document.updatedAt as Date | undefined) ?? now,
    };
    const extra = extractExtra(document);
    const exec = execFor(this.pool, tx);
    const colList = pgJoin(
      [
        pgSql`id`,
        ...USER_COLUMNS.map((c) => pgSql`${pgRaw(c.col)}`),
        pgSql`extra`,
      ],
      ', ',
    );
    const valList = pgJoin(
      [
        pgSql`${hex}`,
        ...USER_COLUMNS.map((c) =>
          bindUserValue(c.kind, docWithStamps[c.prop]),
        ),
        extra ? pgSql`${JSON.stringify(extra)}::jsonb` : pgSql`NULL::jsonb`,
      ],
      ', ',
    );
    try {
      const row = await exec.queryOne<Record<string, unknown>>(pgSql`
        INSERT INTO ${this.usersTable} (${colList})
        VALUES (${valList})
        RETURNING ${USER_SELECT_FRAGMENT}
      `);
      return row ? mapUserRow(row) : null;
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw duplicateKeyWithCode11000(error);
      }
      throw error;
    }
  }

  async upsertUserByFirebase(
    idFirebase: string,
    document: RegistrationUserWrite,
    tx: TransactionToken,
  ): Promise<RegistrationUserRow | null> {
    const docIdHex = toObjectIdHex(document._id);
    const now = new Date();
    const docWithStamps: RegistrationUserWrite = {
      ...document,
      id_firebase: idFirebase,
      createdAt: (document.createdAt as Date | undefined) ?? now,
      updatedAt: (document.updatedAt as Date | undefined) ?? now,
    };
    const extra = extractExtra(document);
    const exec = execFor(this.pool, tx);

    const colList = pgJoin(
      [
        pgSql`id`,
        ...USER_COLUMNS.map((c) => pgSql`${pgRaw(c.col)}`),
        pgSql`extra`,
      ],
      ', ',
    );
    const valList = pgJoin(
      [
        pgSql`${docIdHex}`,
        ...USER_COLUMNS.map((c) =>
          bindUserValue(c.kind, docWithStamps[c.prop]),
        ),
        extra ? pgSql`${JSON.stringify(extra)}::jsonb` : pgSql`NULL::jsonb`,
      ],
      ', ',
    );

    const updateAssignments: PgSqlFragment[] = [
      pgSql`updated_at = ${utcDateBind(docWithStamps.updatedAt as Date)}`,
    ];
    for (const spec of USER_COLUMNS) {
      if (spec.col === 'created_at' || spec.col === 'updated_at') continue;
      if (spec.prop in document && document[spec.prop] !== undefined) {
        updateAssignments.push(
          pgSql`${pgRaw(spec.col)} = EXCLUDED.${pgRaw(spec.col)}`,
        );
      }
    }
    if (extra) {
      updateAssignments.push(
        pgSql`extra = COALESCE(${this.usersTable}.extra, '{}'::jsonb) || EXCLUDED.extra`,
      );
    }

    // The predicate lets PostgreSQL infer id_firebase_1, which migration 0062
    // made partial (WHERE id_firebase IS NOT NULL). A bare (id_firebase)
    // target matches no unique index and fails with 42P10 (#9126).
    try {
      const row = await exec.queryOne<Record<string, unknown>>(pgSql`
        INSERT INTO ${this.usersTable} (${colList})
        VALUES (${valList})
        ON CONFLICT (id_firebase) WHERE id_firebase IS NOT NULL DO UPDATE
        SET ${pgJoin(updateAssignments, ', ')}
        WHERE ${this.usersTable}.id = ${docIdHex}
        RETURNING ${USER_SELECT_FRAGMENT}
      `);
      if (!row) {
        throw Object.assign(
          new Error('Updating the immutable field _id is not permitted'),
          { code: 66 },
        );
      }
      return mapUserRow(row);
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw duplicateKeyWithCode11000(error);
      }
      throw error;
    }
  }

  async upsertTermsAcceptance(
    row: RegistrationTermsWrite,
    tx: TransactionToken | null,
  ): Promise<void> {
    const exec = execFor(this.pool, tx);
    const id = newObjectIdHex();
    await exec.execute(pgSql`
      INSERT INTO ${this.termsAcceptancesTable} (
        id,
        user_id,
        version,
        content_sha256,
        accepted_at,
        source
      ) VALUES (
        ${id},
        ${toObjectIdHex(row.userId)},
        ${row.version},
        ${row.contentSha256},
        ${utcDateBind(row.acceptedAt)},
        'registration'
      )
      ON CONFLICT (user_id, version, content_sha256) DO NOTHING
    `);
  }

  async deleteRegistrationTerms(
    key: RegistrationTermsKey,
    tx: TransactionToken | null,
  ): Promise<void> {
    const exec = execFor(this.pool, tx);
    await exec.execute(pgSql`
      DELETE FROM ${this.termsAcceptancesTable}
      WHERE id = (
        SELECT id
        FROM ${this.termsAcceptancesTable}
        WHERE user_id = ${toObjectIdHex(key.userId)}
          AND version = ${key.version}
          AND content_sha256 = ${key.contentSha256}
          AND source = 'registration'
        LIMIT 1
      )
    `);
  }

  async insertTermsDecision(
    row: RegistrationDecisionWrite,
    tx: TransactionToken | null,
  ): Promise<void> {
    const exec = execFor(this.pool, tx);
    const id = newObjectIdHex();
    await exec.execute(pgSql`
      INSERT INTO ${this.termsDecisionsTable} (
        id,
        user_id,
        version,
        content_sha256,
        decision,
        decided_at,
        source
      ) VALUES (
        ${id},
        ${toObjectIdHex(row.userId)},
        ${row.version},
        ${row.contentSha256},
        'accepted',
        ${utcDateBind(row.acceptedAt)},
        'registration'
      )
    `);
  }

  async insertAccountTransition(
    row: RegistrationTransitionWrite,
    tx: TransactionToken,
  ): Promise<void> {
    const exec = execFor(this.pool, tx);
    const id = newObjectIdHex();
    const now = new Date();
    try {
      await exec.execute(pgSql`
        INSERT INTO ${this.accountTransitionsTable} (
          id,
          transition_id,
          user_id,
          version,
          registration_source,
          referrer_id,
          occurred_at,
          payload_hash,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${row.transition_id},
          ${toObjectIdHex(row.user_id)},
          ${row.version},
          ${row.registration_source},
          ${row.referrer_id ? toObjectIdHex(row.referrer_id) : null},
          ${utcDateBind(row.occurred_at)},
          ${row.payload_hash},
          ${utcDateBind(now)},
          ${utcDateBind(now)}
        )
      `);
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw duplicateKeyWithCode11000(error);
      }
      throw error;
    }
  }

  async insertAccountOutbox(
    row: RegistrationOutboxWrite,
    tx: TransactionToken,
  ): Promise<void> {
    const exec = execFor(this.pool, tx);
    const id = newObjectIdHex();
    const now = new Date();
    try {
      await exec.execute(pgSql`
        INSERT INTO ${this.outboxTable} (
          id,
          source_type,
          source_event_id,
          aggregate_id,
          event_type,
          transition_version,
          occurred_at,
          payload,
          status,
          attempts,
          available_at,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${row.source_type},
          ${row.source_event_id},
          ${row.aggregate_id},
          ${row.event_type},
          ${row.transition_version},
          ${utcDateBind(row.occurred_at)},
          ${JSON.stringify(row.payload)}::jsonb,
          ${row.status},
          ${row.attempts},
          ${utcDateOrNullBind(row.available_at)},
          ${utcDateBind(now)},
          ${utcDateBind(now)}
        )
      `);
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw duplicateKeyWithCode11000(error);
      }
      throw error;
    }
  }

  override async resolveReferralCodeToUserId(
    code: string,
    tx: TransactionToken | null,
  ): Promise<string | null> {
    const normalized = normalizeReferralCode(code);
    if (!normalized) return null;
    const exec = execFor(this.pool, tx);
    const row = await exec.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.usersTable}
      WHERE referral_code = ${normalized}
        AND (stored_null_keys IS NULL OR NOT ('referral_code' = ANY(stored_null_keys)))
      LIMIT 1
    `);
    if (!row) return null;
    return this.resolveKeptInviter(row.id, tx);
  }

  override async resolveKeptInviter(
    referrerId: string,
    tx: TransactionToken | null,
  ): Promise<string | null> {
    const exec = execFor(this.pool, tx);
    const visited = new Set<string>();
    let currentId = toObjectIdHex(referrerId);
    for (let hop = 0; hop <= MERGE_CHAIN_MAX_HOPS; hop += 1) {
      if (visited.has(currentId)) return null;
      visited.add(currentId);
      const row = await exec.queryOne<{
        id: string;
        merged_into_user_id: string | null;
        merged_into_user_id_raw: unknown;
        stored_null_keys: string[] | null;
      }>(pgSql`
        SELECT id, merged_into_user_id, merged_into_user_id_raw, stored_null_keys
        FROM ${this.usersTable}
        WHERE id = ${currentId}
        LIMIT 1
      `);
      if (!row) return null;
      const nulls = new Set(row.stored_null_keys ?? []);
      if (
        row.merged_into_user_id_raw !== null &&
        row.merged_into_user_id_raw !== undefined
      ) {
        return null;
      }
      if (nulls.has('merged_into_user_id') || !row.merged_into_user_id) {
        return row.id;
      }
      if (hop === MERGE_CHAIN_MAX_HOPS) return null;
      currentId = row.merged_into_user_id;
    }
    return null;
  }

  override async ensureReferralCode(userId: string): Promise<void> {
    const hexId = toObjectIdHex(userId);
    const exec = execFor(this.pool, null);
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 8; attempt += 1) {
      let code = '';
      for (let i = 0; i < 6; i += 1) {
        code += alphabet[randomInt(alphabet.length)];
      }
      try {
        const updated = await exec.query<{ id: string }>(pgSql`
          UPDATE ${this.usersTable}
          SET referral_code = ${code},
              updated_at = NOW(),
              stored_null_keys = NULLIF(
                array_remove(
                  array_remove(
                    array_remove(stored_null_keys, 'referral_code'),
                    'updatedAt'
                  ),
                  'updated_at'
                ),
                '{}'
              )
          WHERE id = ${hexId}
            AND (
              referral_code IS NULL
              OR referral_code = ''
              OR ('referral_code' = ANY(COALESCE(stored_null_keys, '{}'::text[])))
            )
          RETURNING id
        `);
        if (updated.length >= 0) return;
      } catch (error) {
        if (isPostgresUniqueViolation(error)) continue;
        return;
      }
    }
  }
}
