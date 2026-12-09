import { randomBytes } from 'node:crypto';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import {
  isPostgresUniqueViolation,
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { ClaimCandidate } from 'src/user/mycashback-claim';

import {
  AdminMyCashbackClaimPort,
  SPENT_CLAIM_CODE_HASH,
  type MyCashbackClaimChannel,
  type MyCashbackClaimCode,
  type MyCashbackClaimLink,
  type MyCashbackClaimSpend,
  type NewMyCashbackClaimCode,
} from './admin-mycashback-claim.port';

const OBJECT_ID_HEX_RE = /^[0-9a-f]{24}$/i;
const MAX_LINK_ATTEMPTS = 8;

type StoredCodeHandle = {
  id: string;
  attemptsAsRead: number;
  linkedAsRead: string[];
  conflictedAsRead: string[];
};

/**
 * WeakMap binding each plain {@link MyCashbackClaimCode} returned by
 * {@link PostgresAdminMyCashbackClaimAdapter.findCode} to its Postgres row id
 * and list baseline so caller mutations or fabricated objects are rejected.
 */
const READ_OTPS = new WeakMap<MyCashbackClaimCode, StoredCodeHandle>();

function handleOf(code: MyCashbackClaimCode): StoredCodeHandle {
  const handle = READ_OTPS.get(code);
  if (!handle) {
    throw new TypeError('not a code this Postgres adapter read');
  }
  return handle;
}

function normalizeObjectIdHex(value: string): string {
  const trimmed = value.trim();
  if (!OBJECT_ID_HEX_RE.test(trimmed)) {
    throw new Error(`Expected 24-hex ObjectId string, got "${value}"`);
  }
  return trimmed.toLowerCase();
}

function randomObjectIdHex(): string {
  return randomBytes(12).toString('hex');
}

function constraintOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const direct = (error as { constraint?: unknown }).constraint;
  if (typeof direct === 'string') return direct;
  const cause = (error as { cause?: unknown }).cause;
  if (typeof cause === 'object' && cause !== null) {
    const nested = (cause as { constraint?: unknown }).constraint;
    if (typeof nested === 'string') return nested;
  }
  return undefined;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

type AccountRow = {
  id: string;
  phone_number: string | null;
  email: string | null;
  banned: boolean | null;
  banned_stored: boolean;
};

function candidatesOf(rows: readonly AccountRow[]): ClaimCandidate[] {
  return rows.map((row) => ({
    id: row.id,
    phoneNumber: row.phone_number ?? undefined,
    email: row.email ?? undefined,
    banned: row.banned_stored ? (row.banned ?? undefined) : undefined,
  }));
}

/**
 * Direct-pg implementation of {@link AdminMyCashbackClaimPort} over the core
 * user, claim OTP, link, and MyCashback account tables (`0005`, `0026`, `0045`).
 */
export class PostgresAdminMyCashbackClaimAdapter extends AdminMyCashbackClaimPort {
  private readonly executor: PgQueryExecutor;
  private readonly otpsTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly linksTable: PgRawSql;
  private readonly accountsTable: PgRawSql;

  constructor(connection: PgConnection, schema = 'public') {
    super();
    this.executor = toPgExecutor(connection);
    this.otpsTable = pgTable('mycashback_claim_otps', schema);
    this.usersTable = pgTable('users', schema);
    this.linksTable = pgTable('user_mycashback_links', schema);
    this.accountsTable = pgTable('user_mycashbacks', schema);
  }

  async deleteExpiredCodes(
    channel: MyCashbackClaimChannel,
    target: string,
    now: Date,
  ): Promise<void> {
    const nowIso = now.toISOString();
    await this.executor.query(
      pgSql`
        DELETE FROM ${this.otpsTable}
        WHERE channel = ${channel}
          AND target = ${target}
          AND verified = false
          AND expires_at <= ${nowIso}::timestamptz
      `,
    );
  }

  async hasLiveCodeOfAnotherMember(
    memberId: string,
    channel: MyCashbackClaimChannel,
    target: string,
    now: Date,
  ): Promise<boolean> {
    const memberHex = normalizeObjectIdHex(memberId);
    const nowIso = now.toISOString();
    const rows = await this.executor.query<{ found: number }>(
      pgSql`
        SELECT 1 AS found
        FROM ${this.otpsTable}
        WHERE channel = ${channel}
          AND target = ${target}
          AND user_id <> ${memberHex}
          AND verified = false
          AND otp_hash <> ${SPENT_CLAIM_CODE_HASH}
          AND expires_at > ${nowIso}::timestamptz
        LIMIT 1
      `,
    );
    return rows.length > 0;
  }

  async storeCode(
    memberId: string,
    channel: MyCashbackClaimChannel,
    target: string,
    code: NewMyCashbackClaimCode,
  ): Promise<'stored' | 'duplicate'> {
    const memberHex = normalizeObjectIdHex(memberId);
    const id = randomObjectIdHex();
    const nowIso = new Date().toISOString();
    const expiresAtIso = code.expiresAt.toISOString();

    try {
      await this.executor.query(
        pgSql`
          INSERT INTO ${this.otpsTable} (
            id,
            user_id,
            channel,
            target,
            delivery_email,
            otp_hash,
            expires_at,
            attempts,
            verified,
            linked_mycashback_ids,
            conflicted_mycashback_ids,
            verified_at,
            created_at,
            updated_at
          )
          VALUES (
            ${id},
            ${memberHex},
            ${channel},
            ${target},
            ${code.deliveryEmail ?? null},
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
          ON CONFLICT (user_id, channel, target)
          DO UPDATE SET
            otp_hash = EXCLUDED.otp_hash,
            delivery_email = EXCLUDED.delivery_email,
            expires_at = EXCLUDED.expires_at,
            attempts = 0,
            verified = false,
            updated_at = EXCLUDED.updated_at
        `,
      );
      return 'stored';
    } catch (error) {
      if (isPostgresUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async giveUpCode(
    memberId: string,
    channel: MyCashbackClaimChannel,
    target: string,
    otpHash: string,
  ): Promise<void> {
    const memberHex = normalizeObjectIdHex(memberId);
    await this.executor.query(
      pgSql`
        DELETE FROM ${this.otpsTable}
        WHERE user_id = ${memberHex}
          AND channel = ${channel}
          AND target = ${target}
          AND otp_hash = ${otpHash}
      `,
    );
  }

  async findCode(
    memberId: string,
    channel: MyCashbackClaimChannel,
    target: string,
  ): Promise<MyCashbackClaimCode | null> {
    const memberHex = normalizeObjectIdHex(memberId);
    const rows = await this.executor.query<{
      id: string;
      verified: boolean;
      otp_hash: string;
      delivery_email: string | null;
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
          delivery_email,
          to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at,
          attempts,
          linked_mycashback_ids,
          conflicted_mycashback_ids
        FROM ${this.otpsTable}
        WHERE user_id = ${memberHex}
          AND channel = ${channel}
          AND target = ${target}
        LIMIT 1
      `,
    );
    const row = rows[0];
    if (!row) return null;

    const code: MyCashbackClaimCode = {
      verified: Boolean(row.verified),
      otpHash: row.otp_hash,
      expiresAt: new Date(row.expires_at),
      attempts: Number(row.attempts),
      deliveryEmail: row.delivery_email ?? undefined,
    };
    READ_OTPS.set(code, {
      id: row.id,
      attemptsAsRead: Number(row.attempts),
      linkedAsRead: [...row.linked_mycashback_ids],
      conflictedAsRead: [...row.conflicted_mycashback_ids],
    });
    return code;
  }

  async countWrongAttempt(code: MyCashbackClaimCode): Promise<void> {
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

  async findAccountsByPhone(
    phoneNumbers: readonly string[],
    limit: number,
  ): Promise<ClaimCandidate[]> {
    if (phoneNumbers.length === 0 || limit <= 0) return [];
    const rows = await this.executor.query<AccountRow>(
      pgSql`
        SELECT
          id,
          phone_number,
          email,
          banned,
          banned_stored
        FROM ${this.accountsTable}
        WHERE phone_number = ANY(${[...phoneNumbers]}::text[])
        ORDER BY ctid ASC
        LIMIT ${limit}
      `,
    );
    return candidatesOf(rows);
  }

  async findAccountsByEmail(
    emails: readonly string[],
    limit: number,
  ): Promise<ClaimCandidate[]> {
    if (emails.length === 0 || limit <= 0) return [];
    const lowered = emails.map((email) => email.toLowerCase());
    const rows = await this.executor.query<AccountRow>(
      pgSql`
        SELECT
          id,
          phone_number,
          email,
          banned,
          banned_stored
        FROM ${this.accountsTable}
        WHERE lower(email) = ANY(${lowered}::text[])
        ORDER BY ctid ASC
        LIMIT ${limit}
      `,
    );
    return candidatesOf(rows);
  }

  async findLinkHolder(
    accountId: string,
    tx: TransactionToken,
  ): Promise<string | null> {
    const exec = postgresExecutorOf(tx);
    const accountHex = normalizeObjectIdHex(accountId);
    const rows = await exec.query<{ user_id: string }>(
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
    link: MyCashbackClaimLink,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    const memberHex = normalizeObjectIdHex(memberId);
    const accountHex = normalizeObjectIdHex(accountId);
    // Check within tx's REPEATABLE READ snapshot so a pre-existing link raises
    // DuplicateKeyError, whereas a concurrent insert after snapshot start
    // signals 40001 for PostgresTransactionAdapter retry instead.
    const existingHolders = await exec.query<{ user_id: string }>(
      pgSql`
        SELECT user_id
        FROM ${this.linksTable}
        WHERE mycashback_id = ${accountHex}
        LIMIT 1
      `,
    );
    const heldInSnapshot = existingHolders.length > 0;
    const nowIso = new Date().toISOString();
    const linkedAtIso = link.linkedAt.toISOString();

    for (let attempt = 0; attempt < MAX_LINK_ATTEMPTS; attempt += 1) {
      try {
        const rows = await exec.query<{ matched: number }>(
          pgSql`
            WITH target_user AS (
              SELECT id
              FROM ${this.usersTable}
              WHERE id = ${memberHex}
                AND disabled IS NOT TRUE
                AND anonymized_at IS NULL
                AND deletion_requested_at IS NULL
              FOR UPDATE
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
            ),
            upd AS (
              UPDATE ${this.usersTable} u
              SET mycashback_linked_at = ${linkedAtIso}::timestamptz,
                  mycashback_linked_by = ${link.linkedBy},
                  mycashback_link_released_at = NULL,
                  updated_at = ${nowIso}::timestamptz
              FROM target_user tu
              WHERE u.id = tu.id
              RETURNING u.id
            )
            SELECT COALESCE((SELECT 1 FROM upd LIMIT 1), 0) AS matched
          `,
        );
        return Number(rows[0]?.matched ?? 0) === 1;
      } catch (error) {
        if (!isPostgresUniqueViolation(error)) throw error;
        const constraint = constraintOf(error);
        if (constraint === 'user_mycashback_links_pkey') {
          continue;
        }
        if (constraint === 'uniq_user_mycashback_linked_id') {
          if (!heldInSnapshot) {
            throw Object.assign(
              new Error('Concurrent MyCashback account link conflict'),
              { code: '40001' },
            );
          }
          throw postgresDuplicateIn(tx, error);
        }
        throw postgresDuplicateIn(tx, error);
      }
    }
    throw new Error(
      'Exceeded linkToMember retry attempts after user_mycashback_links_pkey contention',
    );
  }

  async spendCode(
    code: MyCashbackClaimCode,
    spend: MyCashbackClaimSpend,
    tx: TransactionToken,
  ): Promise<void> {
    const handle = handleOf(code);
    const exec = postgresExecutorOf(tx);
    const nextLinked = spend.linked.map(normalizeObjectIdHex);
    const nextConflicted = spend.conflicted.map(normalizeObjectIdHex);
    const listsChanged =
      !arraysEqual(nextLinked, handle.linkedAsRead) ||
      !arraysEqual(nextConflicted, handle.conflictedAsRead);

    const verifiedAtIso = spend.verifiedAt.toISOString();
    const nowIso = new Date().toISOString();
    const expectedLinked = [...handle.linkedAsRead];
    const expectedConflicted = [...handle.conflictedAsRead];

    const updated = await exec.query<{ id: string }>(
      listsChanged
        ? pgSql`
            UPDATE ${this.otpsTable}
            SET verified = true,
                otp_hash = ${SPENT_CLAIM_CODE_HASH},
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
                otp_hash = ${SPENT_CLAIM_CODE_HASH},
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
