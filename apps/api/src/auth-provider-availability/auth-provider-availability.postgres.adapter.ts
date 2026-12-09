import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgDirectDuplicateIn,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  isPostgresUniqueViolation,
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  AuthProviderAvailabilityPort,
  type AvailabilityCell,
  type AvailabilityIndexSpec,
  type AvailabilityStoredRow,
} from './auth-provider-availability.port';

const TABLE_NAME = 'auth_provider_availability';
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
 * `AuthProviderAvailabilityPort` on PostgreSQL (`auth_provider_availability`,
 * migration `0051_platform_ops_and_misc_tables.sql`). All reads/writes run over
 * direct `pg` (`pg-sql.ts`) with explicit UTC timestamps and transaction-bound
 * duplicate poisoning.
 */
@Injectable()
export class PostgresAuthProviderAvailabilityAdapter extends AuthProviderAvailabilityPort {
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

  async readRows(): Promise<AvailabilityStoredRow[]> {
    const rows = await this.poolExecutor.query<{
      platform: unknown;
      provider: unknown;
      market: string | null;
      enabled: unknown;
      updated_at: Date | string | null;
      updated_by: string;
    }>(
      pgSql`SELECT platform, provider, market, enabled,
          ${pgRaw(utcCol('updated_at'))}, updated_by
        FROM ${this.table}`,
    );

    return rows.map((row) => ({
      platform: row.platform,
      provider: row.provider,
      ...(row.market !== null && row.market !== undefined
        ? { market: row.market }
        : {}),
      enabled: row.enabled,
      ...(row.updated_at !== null && row.updated_at !== undefined
        ? { updated_at: toUtcDate(row.updated_at, 'updated_at') }
        : {}),
      updated_by: row.updated_by,
    }));
  }

  async writeCells(
    cells: readonly AvailabilityCell[],
    marketCode: string | undefined,
    actorId: string,
    tx: TransactionToken,
  ): Promise<void> {
    if (cells.length === 0) return;

    const txExecutor = postgresExecutorOf(tx);
    const updatedAtIso = new Date().toISOString();
    const market = marketCode ?? null;

    try {
      for (const { platform, provider, enabled } of cells) {
        await txExecutor.execute(pgSql`
          INSERT INTO ${this.table} (
            id, platform, provider, market, enabled, updated_at, updated_by
          ) VALUES (
            ${new Types.ObjectId().toHexString()},
            ${platform},
            ${provider},
            ${market},
            ${enabled},
            ${updatedAtIso}::timestamptz,
            ${actorId}
          )
          ON CONFLICT (platform, provider, market) DO UPDATE SET
            enabled = EXCLUDED.enabled,
            updated_at = EXCLUDED.updated_at,
            updated_by = EXCLUDED.updated_by
        `);
      }
    } catch (error: unknown) {
      if (isPostgresUniqueViolation(error)) {
        // Poison both adapter token maps so PostgresTransactionAdapter and
        // DirectPgTransactionAdapter refuse any subsequent write or commit.
        postgresDuplicateIn(tx, error);
        throw pgDirectDuplicateIn(tx, error);
      }
      throw error;
    }
  }

  async listIndexes(): Promise<AvailabilityIndexSpec[]> {
    const schemaPredicate = this.schema
      ? pgSql`ns.nspname = ${this.schema}`
      : pgSql`ns.nspname = current_schema()`;
    const rows = await this.poolExecutor.query<{
      name: string;
      columns: Array<string | null> | null;
    }>(
      pgSql`
        SELECT
          idx_class.relname AS name,
          array_agg(attr.attname::text ORDER BY ord.pos) AS columns
        FROM pg_class tbl
        JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
        JOIN pg_index idx ON idx.indrelid = tbl.oid
        JOIN pg_class idx_class ON idx_class.oid = idx.indexrelid
        CROSS JOIN LATERAL unnest(idx.indkey) WITH ORDINALITY AS ord(attnum, pos)
        LEFT JOIN pg_attribute attr
          ON attr.attrelid = tbl.oid AND attr.attnum = ord.attnum
        WHERE ${schemaPredicate}
          AND tbl.relname = ${TABLE_NAME}
        GROUP BY idx_class.relname
        ORDER BY idx_class.relname
      `,
    );

    return rows.map((row) => ({
      name: row.name,
      key: Object.fromEntries(
        (row.columns ?? [])
          .filter((col): col is string => typeof col === 'string')
          .map((col) => [col, 1]),
      ),
    }));
  }
}
