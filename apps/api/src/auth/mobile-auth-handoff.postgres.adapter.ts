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
  MobileAuthHandoffPort,
  type MobileAuthHandoffConsume,
  type MobileAuthHandoffIssue,
  type MobileAuthHandoffRow,
  type MobileAuthHandoffSession,
} from './mobile-auth-handoff.port';

const TABLE_NAME = 'mobile_auth_handoffs';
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
 * `MobileAuthHandoffPort` on PostgreSQL (`mobile_auth_handoffs`, migration
 * `0049_auth_partner_and_pdpa_tables.sql`). Atomic single-statement `DELETE ...
 * RETURNING` ensures concurrent redemptions yield at most one winner.
 */
@Injectable()
export class PostgresMobileAuthHandoffAdapter extends MobileAuthHandoffPort {
  private readonly poolExecutor: PgPoolExecutor;
  private readonly table;

  constructor(pool: Pool, schema?: string) {
    super();
    this.poolExecutor = toPgPoolExecutor(pool);
    this.table = pgTable(TABLE_NAME, schema);
  }

  async issue(issue: MobileAuthHandoffIssue): Promise<void> {
    await this.poolExecutor.execute(pgSql`
      INSERT INTO ${this.table} (
        id, code_hash, state_hash, code_challenge, user_id, session,
        created_at, updated_at
      ) VALUES (
        ${new Types.ObjectId().toHexString()},
        ${issue.codeHash},
        ${issue.stateHash},
        ${issue.codeChallenge},
        ${issue.userId},
        ${JSON.stringify(issue.session)}::jsonb,
        now(),
        now()
      )
    `);
  }

  async consume(
    consume: MobileAuthHandoffConsume,
  ): Promise<MobileAuthHandoffRow | null> {
    const row = await this.poolExecutor.queryOne<{
      id: string;
      code_hash: string;
      state_hash: string;
      code_challenge: string;
      user_id: string;
      session: MobileAuthHandoffSession;
      created_at: Date | string | null;
      updated_at: Date | string | null;
    }>(pgSql`
      DELETE FROM ${this.table}
      WHERE code_hash = ${consume.codeHash}
        AND code_challenge = ${consume.codeChallenge}
        AND state_hash = ${consume.stateHash}
        AND created_at >= ${consume.notBefore.toISOString()}::timestamptz
      RETURNING
        id,
        code_hash,
        state_hash,
        code_challenge,
        user_id,
        session,
        ${pgRaw(utcCol('created_at'))},
        ${pgRaw(utcCol('updated_at'))}
    `);

    if (!row) return null;

    return {
      _id: new Types.ObjectId(row.id),
      code_hash: row.code_hash,
      state_hash: row.state_hash,
      code_challenge: row.code_challenge,
      user_id: row.user_id,
      session: row.session,
      ...(row.created_at !== null && row.created_at !== undefined
        ? { createdAt: toUtcDate(row.created_at, 'created_at') }
        : {}),
      ...(row.updated_at !== null && row.updated_at !== undefined
        ? { updatedAt: toUtcDate(row.updated_at, 'updated_at') }
        : {}),
    };
  }
}
