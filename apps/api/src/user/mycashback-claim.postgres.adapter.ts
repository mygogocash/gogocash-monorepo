import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  isPgUniqueViolation,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  MyCashbackClaimPort,
  SPENT_EMAIL_CLAIM_CODE_HASH,
  type MemberEmailClaimCode,
  type MemberEmailClaimSpend,
  type MyCashbackClaimAccount,
  type NewMemberEmailClaimCode,
} from './mycashback-claim.port';

interface StoredOtpHandle {
  readonly id: string;
  readonly attemptsAsRead: number;
  readonly linkedAsRead: readonly string[];
  readonly conflictedAsRead: readonly string[];
}

const READ_OTPS = new WeakMap<MemberEmailClaimCode, StoredOtpHandle>();

const MAX_LINK_ATTEMPTS = 8;

function constraintOf(error: unknown): string | undefined {
  let cur: unknown = error;
  for (let depth = 0; depth < 4 && cur && typeof cur === 'object'; depth += 1) {
    const constraint = (cur as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

function handleOf(code: MemberEmailClaimCode): StoredOtpHandle {
  const handle = READ_OTPS.get(code);
  if (!handle) {
    throw new TypeError('not a code this Postgres adapter read');
  }
  return handle;
}

function normalizeObjectIdHex(raw: string): string {
  if (!/^[0-9a-f]{24}$/i.test(raw)) {
    throw new TypeError(`Invalid ObjectId hex: ${raw}`);
  }
  return raw.toLowerCase();
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * `MyCashbackClaimPort` on PostgreSQL (`user_mycashbacks`, `users`,
 * `user_mycashback_links`, `mycashback_claim_otps`).
 */
@Injectable()
export class PostgresMyCashbackClaimAdapter extends MyCashbackClaimPort {
  private readonly executor: PgQueryExecutor;
  private readonly myCashbacksTable: ReturnType<typeof pgTable>;
  private readonly usersTable: ReturnType<typeof pgTable>;
  private readonly linksTable: ReturnType<typeof pgTable>;
  private readonly otpsTable: ReturnType<typeof pgTable>;

  constructor(connection: PgConnection, schema = 'public') {
    super();
    this.executor = toPgExecutor(connection);
    this.myCashbacksTable = pgTable('user_mycashbacks', schema);
    this.usersTable = pgTable('users', schema);
    this.linksTable = pgTable('user_mycashback_links', schema);
    this.otpsTable = pgTable('mycashback_claim_otps', schema);
  }

  async findAccountsByPhone(
    phoneNumbers: readonly string[],
    limit: number,
  ): Promise<MyCashbackClaimAccount[]> {
    const phones = [...phoneNumbers];
    const rows = await this.executor.query<{
      id: string;
      phone_number: string | null;
    }>(
      pgSql`
        SELECT id, phone_number
        FROM ${this.myCashbacksTable}
        WHERE phone_number = ANY(${phones}::text[])
        ORDER BY ctid ASC
        LIMIT ${limit}
      `,
    );
    return rows.map((r) => ({ id: r.id, phoneNumber: r.phone_number }));
  }

  async findAccountsByEmail(
    emails: readonly string[],
    limit: number,
  ): Promise<MyCashbackClaimAccount[]> {
    const lowered = emails.map((email) => email.toLowerCase());
    const rows = await this.executor.query<{
      id: string;
      email: string | null;
    }>(
      pgSql`
        SELECT id, email
        FROM ${this.myCashbacksTable}
        WHERE email = ANY(${lowered}::text[])
        ORDER BY ctid ASC
        LIMIT ${limit}
      `,
    );
    return rows.map((r) => ({ id: r.id, email: r.email }));
  }

  async findLinkHolder(accountId: string): Promise<string | null> {
    const accountHex = normalizeObjectIdHex(accountId);
    const rows = await this.executor.query<{ user_id: string }>(
      pgSql`
        SELECT user_id
        FROM ${this.linksTable}
        WHERE mycashback_id = ${accountHex}
        LIMIT 1
      `,
    );
    return rows[0]?.user_id ?? null;
  }

  async linkToMember(
    memberId: string,
    accountId: string,
  ): Promise<'linked' | 'held'> {
    const memberHex = normalizeObjectIdHex(memberId);
    const accountHex = normalizeObjectIdHex(accountId);

    for (let attempt = 0; attempt < MAX_LINK_ATTEMPTS; attempt += 1) {
      const nowIso = new Date().toISOString();
      try {
        await this.executor.query(
          pgSql`
            WITH target_user AS (
              SELECT id
              FROM ${this.usersTable}
              WHERE id = ${memberHex}
            ),
            ins AS (
              INSERT INTO ${this.linksTable} (
                user_id,
                array_index,
                mycashback_id
              )
              SELECT
                tu.id,
                COALESCE(
                  (
                    SELECT MAX(l.array_index) + 1
                    FROM ${this.linksTable} l
                    WHERE l.user_id = tu.id
                  ),
                  0
                ),
                ${accountHex}
              FROM target_user tu
              WHERE NOT EXISTS (
                SELECT 1
                FROM ${this.linksTable} own
                WHERE own.user_id = tu.id
                  AND own.mycashback_id = ${accountHex}
              )
              RETURNING user_id
            )
            UPDATE ${this.usersTable} u
            SET updated_at = ${nowIso}::timestamptz
            FROM ins
            WHERE u.id = ins.user_id
          `,
        );
        return 'linked';
      } catch (error) {
        if (!isPgUniqueViolation(error)) throw error;
        const constraint = constraintOf(error);
        if (constraint === 'user_mycashback_links_pkey') {
          continue;
        }
        if (constraint === 'uniq_user_mycashback_linked_id') {
          const holder = await this.findLinkHolder(accountHex);
          return holder === memberHex ? 'linked' : 'held';
        }
        throw error;
      }
    }
    throw new Error(
      'Exceeded linkToMember retry attempts after user_mycashback_links_pkey contention',
    );
  }

  async storeEmailCode(
    memberId: string,
    target: string,
    code: NewMemberEmailClaimCode,
  ): Promise<void> {
    const memberHex = normalizeObjectIdHex(memberId);
    const idHex = new Types.ObjectId().toHexString();
    const expiresAtIso = code.expiresAt.toISOString();
    const nowIso = new Date().toISOString();

    await this.executor.query(
      pgSql`
        INSERT INTO ${this.otpsTable} (
          id,
          user_id,
          channel,
          target,
          otp_hash,
          expires_at,
          attempts,
          verified,
          linked_mycashback_ids,
          conflicted_mycashback_ids,
          verified_at,
          created_at,
          updated_at
        ) VALUES (
          ${idHex},
          ${memberHex},
          'email',
          ${target},
          ${code.otpHash},
          ${expiresAtIso}::timestamptz,
          0,
          false,
          ARRAY[]::text[],
          ARRAY[]::text[],
          NULL,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
        ON CONFLICT (user_id, channel, target) DO UPDATE
        SET otp_hash = EXCLUDED.otp_hash,
            expires_at = EXCLUDED.expires_at,
            attempts = 0,
            verified = false,
            updated_at = EXCLUDED.updated_at
      `,
    );
  }

  async giveUpEmailCode(
    memberId: string,
    target: string,
    otpHash: string,
  ): Promise<void> {
    const memberHex = normalizeObjectIdHex(memberId);
    await this.executor.query(
      pgSql`
        DELETE FROM ${this.otpsTable}
        WHERE user_id = ${memberHex}
          AND channel = 'email'
          AND target = ${target}
          AND otp_hash = ${otpHash}
      `,
    );
  }

  async findEmailCode(
    memberId: string,
    target: string,
  ): Promise<MemberEmailClaimCode | null> {
    const memberHex = normalizeObjectIdHex(memberId);
    const rows = await this.executor.query<{
      id: string;
      verified: boolean;
      otp_hash: string;
      expires_at: string;
      attempts: number;
      linked_mycashback_ids: string[];
      conflicted_mycashback_ids: string[];
    }>(
      pgSql`
        SELECT
          id,
          verified,
          otp_hash,
          to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at,
          attempts,
          linked_mycashback_ids,
          conflicted_mycashback_ids
        FROM ${this.otpsTable}
        WHERE user_id = ${memberHex}
          AND channel = 'email'
          AND target = ${target}
        LIMIT 1
      `,
    );
    const row = rows[0];
    if (!row) return null;

    const code: MemberEmailClaimCode = {
      verified: Boolean(row.verified),
      otpHash: row.otp_hash,
      expiresAt: new Date(row.expires_at),
      attempts: Number(row.attempts),
    };
    READ_OTPS.set(code, {
      id: row.id,
      attemptsAsRead: Number(row.attempts),
      linkedAsRead: [...row.linked_mycashback_ids],
      conflictedAsRead: [...row.conflicted_mycashback_ids],
    });
    return code;
  }

  async countWrongAttempt(code: MemberEmailClaimCode): Promise<void> {
    const handle = handleOf(code);
    const nowIso = new Date().toISOString();
    const updated = await this.executor.query<{ id: string }>(
      pgSql`
        UPDATE ${this.otpsTable}
        SET attempts = ${handle.attemptsAsRead + 1},
            updated_at = ${nowIso}::timestamptz
        WHERE id = ${handle.id}
        RETURNING id
      `,
    );
    if (updated.length === 0) {
      throw new Error('No document found for MyCashbackClaimOtp');
    }
  }

  async spendCode(
    code: MemberEmailClaimCode,
    spend: MemberEmailClaimSpend,
  ): Promise<void> {
    const handle = handleOf(code);
    const nextLinked = spend.linked.map(normalizeObjectIdHex);
    const nextConflicted = spend.conflicted.map(normalizeObjectIdHex);
    const listsChanged =
      !arraysEqual(nextLinked, handle.linkedAsRead) ||
      !arraysEqual(nextConflicted, handle.conflictedAsRead);

    const verifiedAtIso = spend.verifiedAt.toISOString();
    const nowIso = new Date().toISOString();
    const expectedLinked = [...handle.linkedAsRead];
    const expectedConflicted = [...handle.conflictedAsRead];

    const updated = await this.executor.query<{ id: string }>(
      listsChanged
        ? pgSql`
            UPDATE ${this.otpsTable}
            SET verified = true,
                otp_hash = ${SPENT_EMAIL_CLAIM_CODE_HASH},
                verified_at = ${verifiedAtIso}::timestamptz,
                linked_mycashback_ids = ${nextLinked}::text[],
                conflicted_mycashback_ids = ${nextConflicted}::text[],
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${handle.id}
              AND linked_mycashback_ids = ${expectedLinked}::text[]
              AND conflicted_mycashback_ids = ${expectedConflicted}::text[]
            RETURNING id
          `
        : pgSql`
            UPDATE ${this.otpsTable}
            SET verified = true,
                otp_hash = ${SPENT_EMAIL_CLAIM_CODE_HASH},
                verified_at = ${verifiedAtIso}::timestamptz,
                linked_mycashback_ids = ${nextLinked}::text[],
                conflicted_mycashback_ids = ${nextConflicted}::text[],
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${handle.id}
            RETURNING id
          `,
    );
    if (updated.length === 0) {
      throw new Error('No matching document found for MyCashbackClaimOtp');
    }
  }
}
