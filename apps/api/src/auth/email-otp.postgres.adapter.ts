import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  EmailOtpPort,
  type EmailOtpLock,
  type EmailOtpReplacement,
  type EmailOtpRow,
} from './email-otp.port';

const TABLE_NAME = 'email_otp_verifications';
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

function toUtcDate(value: Date | string, label: string): Date {
  if (value instanceof Date) return value;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid UTC timestamp for ${label}: ${value}`);
  }
  return parsed;
}

const RETURNING_COLUMNS = pgRaw(
  `id, email, otp_hash, ${utcCol('expires_at')}, attempts, failed_total, ${utcCol('locked_until')}, verified`,
);

type RawEmailOtpRow = {
  id: string;
  email: string;
  otp_hash: string;
  expires_at: Date | string;
  attempts: number;
  failed_total: number;
  locked_until: Date | string | null;
  verified: boolean;
};

function mapRow(row: RawEmailOtpRow): EmailOtpRow {
  return {
    _id: new Types.ObjectId(row.id),
    email: row.email,
    otpHash: row.otp_hash,
    expiresAt: toUtcDate(row.expires_at, 'expires_at'),
    attempts: row.attempts,
    failedTotal: row.failed_total,
    lockedUntil:
      row.locked_until !== null && row.locked_until !== undefined
        ? toUtcDate(row.locked_until, 'locked_until')
        : null,
    verified: row.verified,
  };
}

/**
 * `EmailOtpPort` on PostgreSQL (`email_otp_verifications`, migration
 * `0049_auth_partner_and_pdpa_tables.sql`). Uses atomic single-statement `INSERT
 * ... ON CONFLICT (email) DO UPDATE` and `UPDATE ... RETURNING` queries.
 */
@Injectable()
export class PostgresEmailOtpAdapter extends EmailOtpPort {
  private readonly poolExecutor: PgPoolExecutor;
  private readonly table;

  constructor(pool: Pool, schema?: string) {
    super();
    this.poolExecutor = toPgPoolExecutor(pool);
    this.table = pgTable(TABLE_NAME, schema);
  }

  async findByEmail(email: string): Promise<EmailOtpRow | null> {
    const row = await this.poolExecutor.queryOne<RawEmailOtpRow>(pgSql`
      SELECT ${RETURNING_COLUMNS}
      FROM ${this.table}
      WHERE email = ${email}
    `);
    return row ? mapRow(row) : null;
  }

  async findPending(email: string, now: Date): Promise<EmailOtpRow | null> {
    const row = await this.poolExecutor.queryOne<RawEmailOtpRow>(pgSql`
      SELECT ${RETURNING_COLUMNS}
      FROM ${this.table}
      WHERE email = ${email}
        AND verified = false
        AND expires_at > ${now.toISOString()}::timestamptz
    `);
    return row ? mapRow(row) : null;
  }

  async replaceCode(code: EmailOtpReplacement): Promise<EmailOtpRow> {
    const failedTotalUpdate = code.clearLock
      ? pgSql`0`
      : pgSql`${this.table}.failed_total`;
    const lockedUntilUpdate = code.clearLock
      ? pgSql`NULL`
      : pgSql`${this.table}.locked_until`;

    const row = await this.poolExecutor.queryOne<RawEmailOtpRow>(pgSql`
      INSERT INTO ${this.table} (
        id, email, otp_hash, expires_at, attempts, failed_total,
        locked_until, verified, created_at, updated_at
      ) VALUES (
        ${new Types.ObjectId().toHexString()},
        ${code.email},
        ${code.otpHash},
        ${code.expiresAt.toISOString()}::timestamptz,
        0,
        0,
        NULL,
        false,
        now(),
        now()
      )
      ON CONFLICT (email) WHERE octet_length(email) <= 2048 DO UPDATE SET
        otp_hash = EXCLUDED.otp_hash,
        expires_at = EXCLUDED.expires_at,
        attempts = 0,
        verified = false,
        failed_total = ${failedTotalUpdate},
        locked_until = ${lockedUntilUpdate},
        updated_at = now()
      RETURNING ${RETURNING_COLUMNS}
    `);

    if (!row) {
      throw new Error('replaceCode upsert returned no row');
    }
    return mapRow(row);
  }

  async reserveGuess(
    email: string,
    now: Date,
    maxAttempts: number,
  ): Promise<EmailOtpRow | null> {
    const row = await this.poolExecutor.queryOne<RawEmailOtpRow>(pgSql`
      UPDATE ${this.table}
      SET attempts = attempts + 1, updated_at = now()
      WHERE email = ${email}
        AND verified = false
        AND expires_at > ${now.toISOString()}::timestamptz
        AND attempts < ${maxAttempts}
      RETURNING ${RETURNING_COLUMNS}
    `);
    return row ? mapRow(row) : null;
  }

  async countFailure(id: Types.ObjectId): Promise<EmailOtpRow | null> {
    const row = await this.poolExecutor.queryOne<RawEmailOtpRow>(pgSql`
      UPDATE ${this.table}
      SET failed_total = failed_total + 1, updated_at = now()
      WHERE id = ${id.toHexString().toLowerCase()}
      RETURNING ${RETURNING_COLUMNS}
    `);
    return row ? mapRow(row) : null;
  }

  async lockAddress(id: string, lock: EmailOtpLock): Promise<void> {
    await this.poolExecutor.execute(pgSql`
      UPDATE ${this.table}
      SET
        locked_until = ${lock.lockedUntil.toISOString()}::timestamptz,
        expires_at = ${lock.expiresAt.toISOString()}::timestamptz,
        attempts = ${lock.attempts},
        updated_at = now()
      WHERE id = ${id.toLowerCase()}
    `);
  }

  async acceptCode(id: string): Promise<void> {
    await this.poolExecutor.execute(pgSql`
      UPDATE ${this.table}
      SET verified = true, failed_total = 0, locked_until = NULL, updated_at = now()
      WHERE id = ${id.toLowerCase()}
    `);
  }

  async setAttempts(id: string, attempts: number): Promise<void> {
    await this.poolExecutor.execute(pgSql`
      UPDATE ${this.table}
      SET attempts = ${attempts}, updated_at = now()
      WHERE id = ${id.toLowerCase()}
    `);
  }

  async setVerified(id: string): Promise<void> {
    await this.poolExecutor.execute(pgSql`
      UPDATE ${this.table}
      SET verified = true, updated_at = now()
      WHERE id = ${id.toLowerCase()}
    `);
  }
}
