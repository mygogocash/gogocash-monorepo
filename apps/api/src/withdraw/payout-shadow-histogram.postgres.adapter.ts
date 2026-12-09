import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';

import {
  pgRaw,
  pgSql,
  pgTable,
  wrapPgPool,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  PayoutShadowHistogramStorePort,
  type PayoutShadowRejectionDay,
} from './payout-shadow-histogram.port';

const WRITE_TIMEOUT_MS = '2000ms';
const TABLE_NAME = 'withdraw_payout_identifier_rejections';
const EXPIRES_INDEX_NAME = 'idx_withdraw_payout_id_rejections_expires_at';
const BUCKET_INDEX_NAME = 'idx_withdraw_payout_id_rejections_day_field_reason';
const SAFE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function quoteIdent(ident: string): string {
  if (!SAFE_IDENT.test(ident)) {
    throw new Error(`Invalid SQL identifier: ${ident}`);
  }
  return `"${ident}"`;
}

function qualifiedIndexName(indexName: string, schema?: string): PgRawSql {
  if (!schema) return pgRaw(quoteIdent(indexName));
  return pgRaw(`${quoteIdent(schema)}.${quoteIdent(indexName)}`);
}

type ExistingIndexRow = {
  index_name: string;
  key_columns: string[];
  ttl_comment: string | null;
};

/**
 * `PayoutShadowHistogramStorePort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `withdraw_payout_identifier_rejections` (`0057_admin_point_withdraw_tables.sql`).
 *
 * `countRejection` executes inside a transaction-local `statement_timeout` of
 * 2000ms and atomically increments `count` on primary-key conflict while
 * preserving the original `day`, `dto`, `field`, and `reason`.
 */
@Injectable()
export class PostgresPayoutShadowHistogramAdapter extends PayoutShadowHistogramStorePort {
  private readonly db: PgPoolExecutor;
  private readonly table: PgRawSql;
  private readonly expiresIdxRef: PgRawSql;
  private readonly schemaName: string | null;

  constructor(pool: Pool, schema?: string) {
    super();
    this.db = wrapPgPool(pool);
    this.table = pgTable(TABLE_NAME, schema);
    this.expiresIdxRef = qualifiedIndexName(EXPIRES_INDEX_NAME, schema);
    this.schemaName = schema ?? null;
  }

  async countRejection(
    row: PayoutShadowRejectionDay,
    at: Date,
    expiresAt: Date,
  ): Promise<void> {
    await this.db.runWithStatementTimeout(WRITE_TIMEOUT_MS, async (tx) => {
      await tx.execute(
        pgSql`INSERT INTO ${this.table} (
                id, day, dto, field, reason, count, updated_at, expires_at
              ) VALUES (
                ${row._id},
                ${row.day},
                ${row.dto},
                ${row.field},
                ${row.reason},
                1,
                ${at.toISOString()}::timestamptz,
                ${expiresAt.toISOString()}::timestamptz
              )
              ON CONFLICT (id) DO UPDATE SET
                count = ${this.table}.count + 1,
                updated_at = EXCLUDED.updated_at,
                expires_at = EXCLUDED.expires_at`,
      );
    });
  }

  async ensureIndexes(): Promise<void> {
    // Probe the target relation first so a failing view/down table rejects
    // before any index inspection or DDL runs.
    await this.db.query(pgSql`SELECT 1 FROM ${this.table} LIMIT 1`);

    const schemaFilter =
      this.schemaName !== null
        ? pgSql`n.nspname = ${this.schemaName}`
        : pgSql`n.nspname = current_schema()`;
    const existing = await this.db.query<ExistingIndexRow>(
      pgSql`SELECT
              c.relname AS index_name,
              ARRAY(
                SELECT a.attname::text
                FROM unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord)
                JOIN pg_attribute a
                  ON a.attrelid = t.oid AND a.attnum = k.attnum
                ORDER BY k.ord
              ) AS key_columns,
              obj_description(c.oid, 'pg_class') AS ttl_comment
            FROM pg_index ix
            JOIN pg_class c ON c.oid = ix.indexrelid
            JOIN pg_class t ON t.oid = ix.indrelid
            JOIN pg_namespace n ON n.oid = t.relnamespace
            WHERE ${schemaFilter}
              AND t.relname = ${TABLE_NAME}
              AND NOT ix.indisprimary`,
    );

    const conflictingExpiryIndex = existing.find(
      (idx) =>
        idx.key_columns.length === 1 &&
        idx.key_columns[0] === 'expires_at' &&
        idx.ttl_comment !== null &&
        idx.ttl_comment !== 'ttl:0',
    );
    if (conflictingExpiryIndex) {
      throw new Error(
        `Index conflict on expires_at (${conflictingExpiryIndex.index_name}: ${conflictingExpiryIndex.ttl_comment})`,
      );
    }

    await this.db.execute(
      pgSql`CREATE INDEX IF NOT EXISTS ${pgRaw(quoteIdent(EXPIRES_INDEX_NAME))}
              ON ${this.table} (expires_at)`,
    );
    if (
      !existing.some(
        (idx) =>
          idx.key_columns.length === 1 && idx.key_columns[0] === 'expires_at',
      )
    ) {
      await this.db.execute(
        pgSql`COMMENT ON INDEX ${this.expiresIdxRef} IS 'ttl:0'`,
      );
    }
    await this.db.execute(
      pgSql`CREATE INDEX IF NOT EXISTS ${pgRaw(quoteIdent(BUCKET_INDEX_NAME))}
              ON ${this.table} (day, field, reason)`,
    );
  }
}
