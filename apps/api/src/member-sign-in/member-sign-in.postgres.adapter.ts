import type {
  AdminV2SignInAction,
  AdminV2SignInMethod,
} from '@gogocash/contracts';
import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import {
  MemberSignInPort,
  type MemberSignInInsert,
  type MemberSignInPageQuery,
  type MemberSignInPageResult,
  type MemberSignInReadRow,
} from './member-sign-in.port';
import { MEMBER_SIGN_IN_TTL_INDEX } from './schemas/member-sign-in-event.schema';

const TABLE_NAME = 'member_sign_in_events';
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

function escapeSqlLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

type RawReadRow = {
  at: Date | string;
  action: AdminV2SignInAction;
  auth_method: AdminV2SignInMethod;
  ip: string;
  ip_trusted: boolean;
  platform: string | null;
  app_version: string | null;
  user_agent?: string | null;
};

function toReadRow(
  row: RawReadRow,
  includeUserAgent: boolean,
): MemberSignInReadRow {
  const mapped: MemberSignInReadRow = {
    at: toUtcDate(row.at, 'at'),
    action: row.action,
    auth_method: row.auth_method,
    ip: row.ip,
    ip_trusted: row.ip_trusted,
    platform: row.platform ?? null,
    app_version: row.app_version ?? null,
  };
  if (includeUserAgent) {
    mapped.user_agent = row.user_agent ?? null;
  }
  return mapped;
}

/**
 * `MemberSignInPort` on PostgreSQL (`member_sign_in_events`, migration
 * `0051_platform_ops_and_misc_tables.sql`). All reads and writes run via direct
 * `pg` (`pg-sql.ts`) with UTC date normalization and literal case-insensitive
 * IP prefix matching.
 */
@Injectable()
export class PostgresMemberSignInAdapter extends MemberSignInPort {
  private readonly poolExecutor: PgPoolExecutor;
  private readonly table;

  constructor(
    pool: Pool,
    private readonly schema?: string,
  ) {
    super();
    this.poolExecutor = toPgPoolExecutor(pool);
    this.table = pgTable(TABLE_NAME, schema);
  }

  async insert(row: MemberSignInInsert): Promise<void> {
    await this.poolExecutor.execute(pgSql`
      INSERT INTO ${this.table} (
        id, user_id, at, action, auth_method, ip, ip_trusted,
        platform, app_version, user_agent, expires_at
      ) VALUES (
        ${new Types.ObjectId().toHexString()},
        ${row.userId.toLowerCase()},
        ${row.at.toISOString()}::timestamptz,
        ${row.action},
        ${row.authMethod},
        ${row.ip},
        ${row.ipTrusted},
        ${row.platform},
        ${row.appVersion},
        ${row.userAgent},
        ${row.expiresAt.toISOString()}::timestamptz
      )
    `);
  }

  async page(query: MemberSignInPageQuery): Promise<MemberSignInPageResult> {
    const clauses: PgSqlFragment[] = [
      pgSql`user_id = ${query.userId.toLowerCase()}`,
    ];
    if (query.start !== undefined) {
      clauses.push(pgSql`at >= ${query.start.toISOString()}::timestamptz`);
    }
    if (query.endExclusive !== undefined) {
      clauses.push(
        pgSql`at < ${query.endExclusive.toISOString()}::timestamptz`,
      );
    }
    if (query.ipPrefix !== undefined) {
      clauses.push(
        pgSql`ip ILIKE ${`${escapeSqlLike(query.ipPrefix)}%`} ESCAPE '\\'`,
      );
    }
    const whereSql = pgJoin(clauses, ' AND ');

    const [rows, countRow] = await Promise.all([
      this.poolExecutor.query<RawReadRow>(pgSql`
        SELECT
          ${pgRaw(utcCol('at'))},
          action,
          auth_method,
          ip,
          ip_trusted,
          platform,
          app_version
        FROM ${this.table}
        WHERE ${whereSql}
        ORDER BY at DESC, id COLLATE "C" DESC
        LIMIT ${query.limit}
        OFFSET ${query.skip}
      `),
      this.poolExecutor.queryOne<{ total: number }>(pgSql`
        SELECT COUNT(*)::integer AS total
        FROM ${this.table}
        WHERE ${whereSql}
      `),
    ]);

    return {
      rows: rows.map((row) => toReadRow(row, false)),
      total: countRow?.total ?? 0,
    };
  }

  async gather(userId: string): Promise<MemberSignInReadRow[]> {
    const rows = await this.poolExecutor.query<RawReadRow>(pgSql`
      SELECT
        ${pgRaw(utcCol('at'))},
        action,
        auth_method,
        ip,
        ip_trusted,
        platform,
        app_version,
        user_agent
      FROM ${this.table}
      WHERE user_id = ${userId.toLowerCase()}
      ORDER BY at ASC, id COLLATE "C" ASC
    `);
    return rows.map((row) => toReadRow(row, true));
  }

  async purge(userId: string): Promise<number> {
    return await this.poolExecutor.execute(
      pgSql`DELETE FROM ${this.table} WHERE user_id = ${userId.toLowerCase()}`,
    );
  }

  async retentionIndexPresent(): Promise<boolean> {
    const schemaClause = this.schema
      ? pgSql`schemaname = ${this.schema}`
      : pgSql`schemaname = current_schema()`;
    const row = await this.poolExecutor.queryOne<{ present: boolean }>(pgSql`
      SELECT EXISTS (
        SELECT 1
        FROM pg_indexes
        WHERE ${schemaClause}
          AND tablename = ${TABLE_NAME}
          AND indexname = ${MEMBER_SIGN_IN_TTL_INDEX}
      ) AS present
    `);
    return row?.present === true;
  }
}
