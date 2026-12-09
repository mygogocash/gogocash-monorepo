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
  ReauthProofPort,
  type ReauthProofIssue,
  type ReauthProofRow,
  type ReauthProofSpend,
} from './reauth-proof.port';
import type {
  ReauthProofMethod,
  ReauthProofPurpose,
  ReauthProofStatus,
} from './schemas/reauth-proof.schema';

const TABLE_NAME = 'reauth_proofs';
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

/**
 * `ReauthProofPort` on PostgreSQL (`reauth_proofs`, migration
 * `0049_auth_partner_and_pdpa_tables.sql`). Atomic single-statement `UPDATE ...
 * RETURNING` ensures concurrent spends yield at most one consumer.
 */
@Injectable()
export class PostgresReauthProofAdapter extends ReauthProofPort {
  private readonly poolExecutor: PgPoolExecutor;
  private readonly table;

  constructor(pool: Pool, schema?: string) {
    super();
    this.poolExecutor = toPgPoolExecutor(pool);
    this.table = pgTable(TABLE_NAME, schema);
  }

  async insertIssued(proof: ReauthProofIssue): Promise<void> {
    await this.poolExecutor.execute(pgSql`
      INSERT INTO ${this.table} (
        id, proof_hash, user_id, purpose, method, subject_hash,
        status, issued_at, expires_at, created_at, updated_at
      ) VALUES (
        ${new Types.ObjectId().toHexString()},
        ${proof.proofHash},
        ${proof.userId.toHexString().toLowerCase()},
        ${proof.purpose},
        ${proof.method},
        ${proof.subjectHash},
        'issued',
        ${proof.issuedAt.toISOString()}::timestamptz,
        ${proof.expiresAt.toISOString()}::timestamptz,
        now(),
        now()
      )
    `);
  }

  async spend(spend: ReauthProofSpend): Promise<ReauthProofRow | null> {
    const issuedAfterClause =
      spend.issuedAfter !== undefined
        ? pgSql`AND issued_at >= ${spend.issuedAfter.toISOString()}::timestamptz`
        : pgSql``;

    const row = await this.poolExecutor.queryOne<{
      id: string;
      proof_hash: string;
      user_id: string;
      purpose: ReauthProofPurpose;
      method: ReauthProofMethod;
      subject_hash: string;
      status: ReauthProofStatus;
      issued_at: Date | string;
      expires_at: Date | string;
      consumed_at: Date | string | null;
    }>(pgSql`
      UPDATE ${this.table}
      SET
        status = 'consumed',
        consumed_at = ${spend.now.toISOString()}::timestamptz,
        updated_at = now()
      WHERE proof_hash = ${spend.proofHash}
        AND user_id = ${spend.userId.toHexString().toLowerCase()}
        AND purpose = ${spend.purpose}
        AND status = 'issued'
        AND expires_at > ${spend.now.toISOString()}::timestamptz
        ${issuedAfterClause}
      RETURNING
        id,
        proof_hash,
        user_id,
        purpose,
        method,
        subject_hash,
        status,
        ${pgRaw(utcCol('issued_at'))},
        ${pgRaw(utcCol('expires_at'))},
        ${pgRaw(utcCol('consumed_at'))}
    `);

    if (!row) return null;

    return {
      _id: new Types.ObjectId(row.id),
      proof_hash: row.proof_hash,
      user_id: new Types.ObjectId(row.user_id),
      purpose: row.purpose,
      method: row.method,
      subject_hash: row.subject_hash,
      status: row.status,
      issued_at: toUtcDate(row.issued_at, 'issued_at'),
      expires_at: toUtcDate(row.expires_at, 'expires_at'),
      ...(row.consumed_at !== null && row.consumed_at !== undefined
        ? { consumed_at: toUtcDate(row.consumed_at, 'consumed_at') }
        : {}),
    };
  }
}
