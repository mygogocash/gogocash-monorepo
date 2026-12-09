import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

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
import { isPostgresUniqueViolation } from 'src/data-access/postgres/transaction.postgres.adapter';

import {
  CONTACT_SAVE_READ_FIELDS,
  UserContactOtpPort,
  type ContactOtpChannel,
  type ContactOtpMemberRow,
  type ContactSaveOutcome,
  type ContactSaveUpdate,
  type UserContactOtpSession,
} from './user-contact-otp.port';

type OtpHandle = { id: string };
const PG_OTP_HANDLES = new WeakMap<UserContactOtpSession, OtpHandle>();

function otpHandleOf(session: UserContactOtpSession): OtpHandle {
  const handle = PG_OTP_HANDLES.get(session);
  if (!handle) {
    throw new TypeError('not an OTP session this Postgres adapter read');
  }
  return handle;
}

type MemberSqlRow = {
  id: string;
  market: string | null;
  anonymized_at_utc: string | null;
  email: string | null;
  mobile: string | null;
  provider: string | null;
  id_firebase: string | null;
  id_google: string | null;
  id_facebook: string | null;
  id_password: string | null;
  verified_phone_e164: string | null;
  id_line: string | null;
  id_telegram: string | null;
  stored_null_keys: string[] | null;
};

type OtpSqlRow = {
  id: string;
  verified: boolean;
  otp_hash: string;
  expires_at_utc: string;
  attempts: number;
};

const USER_COLUMN_META: Record<
  string,
  { column: string; type: 'text' | 'boolean' | 'timestamptz' | 'text[]' }
> = {
  _id: { column: 'id', type: 'text' },
  market: { column: 'market', type: 'text' },
  anonymized_at: { column: 'anonymized_at', type: 'timestamptz' },
  email: { column: 'email', type: 'text' },
  email_verified: { column: 'email_verified', type: 'boolean' },
  mobile: { column: 'mobile', type: 'text' },
  provider: { column: 'provider', type: 'text' },
  id_firebase: { column: 'id_firebase', type: 'text' },
  id_google: { column: 'id_google', type: 'text' },
  id_facebook: { column: 'id_facebook', type: 'text' },
  id_password: { column: 'id_password', type: 'text' },
  verified_phone_e164: { column: 'verified_phone_e164', type: 'text' },
  id_line: { column: 'id_line', type: 'text' },
  id_telegram: { column: 'id_telegram', type: 'text' },
  username: { column: 'username', type: 'text' },
  gender: { column: 'gender', type: 'text' },
  birthdate: { column: 'birthdate', type: 'text' },
  email_undeliverable_at: {
    column: 'email_undeliverable_at',
    type: 'timestamptz',
  },
  email_undeliverable_reason: {
    column: 'email_undeliverable_reason',
    type: 'text',
  },
  email_undeliverable_fingerprint: {
    column: 'email_undeliverable_fingerprint',
    type: 'text',
  },
  email_undeliverable_cleared_at: {
    column: 'email_undeliverable_cleared_at',
    type: 'timestamptz',
  },
  firebase_uids_pending_delete: {
    column: 'firebase_uids_pending_delete',
    type: 'text[]',
  },
  retired_password_uids: {
    column: 'retired_password_uids',
    type: 'text[]',
  },
};

function toScalarParam(
  value: unknown,
  type: 'text' | 'boolean' | 'timestamptz' | 'text[]',
): unknown {
  if (value === null) return null;
  if (type === 'timestamptz') {
    return value instanceof Date ? value.toISOString() : String(value);
  }
  if (type === 'text' && value instanceof Types.ObjectId) {
    return value.toHexString();
  }
  return value;
}

function buildUserFilterCondition(
  filter: Record<string, unknown>,
): PgSqlFragment {
  const clauses: PgSqlFragment[] = [];
  for (const [key, rawVal] of Object.entries(filter)) {
    const meta = USER_COLUMN_META[key];
    if (!meta) {
      if (
        rawVal &&
        typeof rawVal === 'object' &&
        !Array.isArray(rawVal) &&
        '$exists' in rawVal &&
        (rawVal as { $exists: unknown }).$exists === false
      ) {
        clauses.push(pgSql`(extra IS NULL OR NOT (extra ? ${key}))`);
      } else if (rawVal === null) {
        clauses.push(pgSql`extra @> ${JSON.stringify({ [key]: null })}::jsonb`);
      } else {
        clauses.push(
          pgSql`extra @> ${JSON.stringify({ [key]: rawVal })}::jsonb`,
        );
      }
      continue;
    }

    const col = pgRaw(meta.column);
    if (
      rawVal &&
      typeof rawVal === 'object' &&
      !Array.isArray(rawVal) &&
      !(rawVal instanceof Date) &&
      !(rawVal instanceof Types.ObjectId)
    ) {
      const ops = rawVal as Record<string, unknown>;
      if ('$exists' in ops) {
        if (ops.$exists === false) {
          clauses.push(
            pgSql`(${col} IS NULL AND NOT (${key} = ANY(COALESCE(stored_null_keys, '{}'::text[]))))`,
          );
        } else {
          clauses.push(
            pgSql`(${col} IS NOT NULL OR ${key} = ANY(COALESCE(stored_null_keys, '{}'::text[])))`,
          );
        }
        continue;
      }
      if ('$ne' in ops) {
        const neVal = toScalarParam(ops.$ne, meta.type);
        if (neVal === null) {
          clauses.push(pgSql`${col} IS NOT NULL`);
        } else {
          clauses.push(pgSql`${col} IS DISTINCT FROM ${neVal}`);
        }
        continue;
      }
    }

    if (rawVal === null) {
      clauses.push(
        pgSql`(${col} IS NULL AND ${key} = ANY(COALESCE(stored_null_keys, '{}'::text[])))`,
      );
    } else if (rawVal === undefined) {
      clauses.push(
        pgSql`(${col} IS NULL AND NOT (${key} = ANY(COALESCE(stored_null_keys, '{}'::text[]))))`,
      );
    } else if (meta.type === 'timestamptz') {
      clauses.push(
        pgSql`${col} = ${toScalarParam(rawVal, meta.type)}::timestamptz`,
      );
    } else if (meta.type === 'boolean') {
      clauses.push(pgSql`${col} = ${Boolean(rawVal)}::boolean`);
    } else {
      clauses.push(pgSql`${col} = ${toScalarParam(rawVal, meta.type)}`);
    }
  }
  return clauses.length > 0 ? pgJoin(clauses, ' AND ') : pgSql`TRUE`;
}

function mapMemberRow(row: MemberSqlRow): ContactOtpMemberRow {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const out: ContactOtpMemberRow = {
    _id: new Types.ObjectId(row.id),
    market: row.market ?? 'TH',
  };
  if (row.anonymized_at_utc !== null) {
    out.anonymized_at = new Date(row.anonymized_at_utc);
  } else if (nullKeys.has('anonymized_at')) {
    out.anonymized_at = null;
  }

  for (const field of CONTACT_SAVE_READ_FIELDS) {
    const val = row[field];
    if (val !== null) {
      out[field] = val;
    } else if (nullKeys.has(field)) {
      out[field] = null;
    }
  }
  return out;
}

/**
 * `UserContactOtpPort` on PostgreSQL via direct `pg` (`pg-sql.ts`), backed by
 * `users` (`0005`/`0043`/`0055`), `user_contact_otps` (`0057`), and
 * `user_identities` (`0008`).
 */
@Injectable()
export class PostgresUserContactOtpAdapter extends UserContactOtpPort {
  private readonly db: PgQueryExecutor;
  private readonly usersTable: PgRawSql;
  private readonly otpTable: PgRawSql;
  private readonly identitiesTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.usersTable = pgTable('users', schema);
    this.otpTable = pgTable('user_contact_otps', schema);
    this.identitiesTable = pgTable('user_identities', schema);
  }

  async findMemberById(
    userId: Types.ObjectId,
  ): Promise<ContactOtpMemberRow | null> {
    const row = await this.db.queryOne<MemberSqlRow>(
      pgSql`SELECT
              id,
              market,
              to_char(anonymized_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS anonymized_at_utc,
              email,
              mobile,
              provider,
              id_firebase,
              id_google,
              id_facebook,
              id_password,
              verified_phone_e164,
              id_line,
              id_telegram,
              stored_null_keys
            FROM ${this.usersTable}
            WHERE id = ${userId.toHexString()}`,
    );
    return row ? mapMemberRow(row) : null;
  }

  async upsertOtpSession(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
    otpHash: string,
    expiresAt: Date,
  ): Promise<void> {
    const id = new Types.ObjectId().toHexString();
    const nowIso = new Date().toISOString();
    await this.db.execute(
      pgSql`INSERT INTO ${this.otpTable} (
              id, user_id, channel, target, otp_hash, expires_at,
              attempts, verified, created_at, updated_at, version
            ) VALUES (
              ${id},
              ${userId.toHexString()},
              ${channel},
              ${target},
              ${otpHash},
              ${expiresAt.toISOString()}::timestamptz,
              0,
              FALSE,
              ${nowIso}::timestamptz,
              ${nowIso}::timestamptz,
              0
            )
            ON CONFLICT (user_id, channel, target) DO UPDATE SET
              otp_hash = EXCLUDED.otp_hash,
              expires_at = EXCLUDED.expires_at,
              attempts = 0,
              verified = FALSE,
              updated_at = EXCLUDED.updated_at`,
    );
  }

  async deleteOtpByHash(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
    otpHash: string,
  ): Promise<void> {
    await this.db.execute(
      pgSql`DELETE FROM ${this.otpTable}
            WHERE user_id = ${userId.toHexString()}
              AND channel = ${channel}
              AND target = ${target}
              AND otp_hash = ${otpHash}`,
    );
  }

  async findOtpSession(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
  ): Promise<UserContactOtpSession | null> {
    const row = await this.db.queryOne<OtpSqlRow>(
      pgSql`SELECT
              id,
              verified,
              otp_hash,
              to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at_utc,
              attempts
            FROM ${this.otpTable}
            WHERE user_id = ${userId.toHexString()}
              AND channel = ${channel}
              AND target = ${target}`,
    );
    if (!row) return null;
    const session: UserContactOtpSession = {
      verified: row.verified,
      otpHash: row.otp_hash,
      expiresAt: new Date(row.expires_at_utc),
      attempts: Number(row.attempts),
    };
    PG_OTP_HANDLES.set(session, { id: row.id });
    return session;
  }

  async recordFailedOtpAttempt(session: UserContactOtpSession): Promise<void> {
    const { id } = otpHandleOf(session);
    const nowIso = new Date().toISOString();
    await this.db.execute(
      pgSql`UPDATE ${this.otpTable}
            SET attempts = attempts + 1,
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${id}`,
    );
  }

  async markOtpVerified(
    session: UserContactOtpSession,
    consumedOtpHash: string,
    expiresAt: Date,
  ): Promise<void> {
    const { id } = otpHandleOf(session);
    const nowIso = new Date().toISOString();
    await this.db.execute(
      pgSql`UPDATE ${this.otpTable}
            SET verified = TRUE,
                otp_hash = ${consumedOtpHash},
                expires_at = ${expiresAt.toISOString()}::timestamptz,
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${id}`,
    );
  }

  async hasActiveVerifiedProof(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
    now: Date,
  ): Promise<boolean> {
    const row = await this.db.queryOne<{ hit: number }>(
      pgSql`SELECT 1 AS hit
            FROM ${this.otpTable}
            WHERE user_id = ${userId.toHexString()}
              AND channel = ${channel}
              AND target = ${target}
              AND verified = TRUE
              AND expires_at > ${now.toISOString()}::timestamptz
            LIMIT 1`,
    );
    return row !== null;
  }

  async consumeVerifiedProof(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
  ): Promise<void> {
    await this.db.execute(
      pgSql`DELETE FROM ${this.otpTable}
            WHERE user_id = ${userId.toHexString()}
              AND channel = ${channel}
              AND target = ${target}
              AND verified = TRUE`,
    );
  }

  async isEmailTakenByOther(
    email: string,
    excludeUserId: Types.ObjectId,
  ): Promise<boolean> {
    const row = await this.db.queryOne<{ hit: number }>(
      pgSql`SELECT 1 AS hit
            FROM ${this.usersTable}
            WHERE email = ${email}
              AND id <> ${excludeUserId.toHexString()}
            LIMIT 1`,
    );
    return row !== null;
  }

  async listReleasedIdentityProviders(
    userId: Types.ObjectId,
  ): Promise<Array<{ provider?: unknown }>> {
    const rows = await this.db.query<{ provider: string | null }>(
      pgSql`SELECT provider
            FROM ${this.identitiesTable}
            WHERE user_id = ${userId.toHexString()}
              AND released = FALSE
            ORDER BY id COLLATE "C" ASC`,
    );
    return rows.map((row) =>
      row.provider !== null ? { provider: row.provider } : {},
    );
  }

  async saveMemberContactWithCas(
    filter: Record<string, unknown>,
    update: ContactSaveUpdate,
  ): Promise<ContactSaveOutcome> {
    const setClauses: PgSqlFragment[] = [];
    const addNullKeys: string[] = [];
    const removeNullKeys: string[] = [];
    const extraSet: Record<string, unknown> = {};
    const extraUnsetKeys: string[] = [];

    if (update.$set) {
      for (const [key, val] of Object.entries(update.$set)) {
        const meta = USER_COLUMN_META[key];
        if (!meta) {
          extraSet[key] = val;
          continue;
        }
        const col = pgRaw(meta.column);
        if (val === null) {
          setClauses.push(pgSql`${col} = NULL`);
          addNullKeys.push(key);
        } else {
          removeNullKeys.push(key);
          if (meta.type === 'timestamptz') {
            setClauses.push(
              pgSql`${col} = ${toScalarParam(val, 'timestamptz')}::timestamptz`,
            );
          } else if (meta.type === 'boolean') {
            setClauses.push(pgSql`${col} = ${Boolean(val)}::boolean`);
          } else {
            setClauses.push(pgSql`${col} = ${toScalarParam(val, meta.type)}`);
          }
        }
      }
    }

    if (update.$unset) {
      for (const key of Object.keys(update.$unset)) {
        const meta = USER_COLUMN_META[key];
        if (!meta) {
          extraUnsetKeys.push(key);
          continue;
        }
        setClauses.push(pgSql`${pgRaw(meta.column)} = NULL`);
        removeNullKeys.push(key);
      }
    }

    if (update.$addToSet) {
      for (const [key, rawOp] of Object.entries(update.$addToSet)) {
        const meta = USER_COLUMN_META[key];
        if (!meta || meta.type !== 'text[]') continue;
        const each =
          rawOp &&
          typeof rawOp === 'object' &&
          '$each' in (rawOp as Record<string, unknown>) &&
          Array.isArray((rawOp as { $each?: unknown[] }).$each)
            ? ((rawOp as { $each: unknown[] }).$each.map(String) as string[])
            : [String(rawOp)];
        if (each.length === 0) continue;
        const col = pgRaw(meta.column);
        setClauses.push(
          pgSql`${col} = ARRAY(
            SELECT DISTINCT x
            FROM unnest(COALESCE(${col}, '{}'::text[]) || ${each}::text[]) AS x
          )`,
        );
      }
    }

    if (addNullKeys.length > 0 || removeNullKeys.length > 0) {
      setClauses.push(
        pgSql`stored_null_keys = NULLIF(
          ARRAY(
            SELECT DISTINCT k
            FROM unnest(
              ARRAY(
                SELECT elem
                FROM unnest(COALESCE(stored_null_keys, '{}'::text[])) AS elem
                WHERE elem <> ALL(${removeNullKeys}::text[])
              ) || ${addNullKeys}::text[]
            ) AS k
          ),
          '{}'::text[]
        )`,
      );
    }

    if (Object.keys(extraSet).length > 0 || extraUnsetKeys.length > 0) {
      let expr = pgSql`COALESCE(extra, '{}'::jsonb)`;
      if (extraUnsetKeys.length > 0) {
        expr = pgSql`(${expr} - ${extraUnsetKeys}::text[])`;
      }
      if (Object.keys(extraSet).length > 0) {
        expr = pgSql`(${expr} || ${JSON.stringify(extraSet)}::jsonb)`;
      }
      setClauses.push(pgSql`extra = NULLIF(${expr}, '{}'::jsonb)`);
    }

    if (setClauses.length === 0) {
      const matched = await this.db.queryOne<{ id: string }>(
        pgSql`SELECT id FROM ${this.usersTable}
              WHERE ${buildUserFilterCondition(filter)}
              LIMIT 1`,
      );
      return matched ? 'saved' : 'stale';
    }

    setClauses.push(
      pgSql`updated_at = ${new Date().toISOString()}::timestamptz`,
    );
    const whereClause = buildUserFilterCondition(filter);
    const setSql = pgJoin(setClauses, ', ');

    try {
      const updated = await this.db.queryOne<{ id: string }>(
        pgSql`UPDATE ${this.usersTable}
              SET ${setSql}
              WHERE ${whereClause}
              RETURNING id`,
      );
      return updated ? 'saved' : 'stale';
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        return 'duplicate';
      }
      throw error;
    }
  }
}
