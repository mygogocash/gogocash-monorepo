import type { Pool } from 'pg';

import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import { pgSql, pgTable, type PgRawSql } from 'src/data-access/postgres/pg-sql';

import {
  OfferStoragePort,
  type LandingRailStorageReady,
  type SpecificPageBannerStorageReady,
} from './offer-storage.port';

const LANDING_RAIL_CONFIGS_TABLE = 'landing_rail_configs';
const SPECIFIC_PAGE_BANNERS_TABLE = 'specific_page_banners';
const LANDING_RAIL_UNIQUE_INDEX = 'uniq_railid_market';
const SPECIFIC_PAGE_BANNER_UNIQUE_INDEX =
  'uniq_specific_page_banner_target_market';

interface PgUniqueIndexRow {
  is_unique: boolean;
  is_valid: boolean;
  is_ready: boolean;
  nulls_not_distinct: boolean;
  key_count: number | string;
  columns: Array<string | null> | null;
}

/**
 * `OfferStoragePort` on PostgreSQL (#6440): schema migrations (`0001`–`0064`)
 * declare all unique constraints, so startup checks verify those `pg_index`
 * constraints are intact and normalize any legacy absent/null/empty
 * `landing_rail_configs.market` rows to `'TH'` to match `MongoOfferStorageAdapter`.
 */
export class PostgresOfferStorageAdapter extends OfferStoragePort {
  private readonly landingRailsTable: PgRawSql;

  constructor(
    private readonly pool: Pool,
    private readonly schemaName?: string,
  ) {
    super();
    if (schemaName !== undefined) {
      assertSchemaName(schemaName);
    }
    this.landingRailsTable = pgTable(LANDING_RAIL_CONFIGS_TABLE, schemaName);
  }

  async ensureLandingRailMarketIndex(): Promise<LandingRailStorageReady> {
    const backfillSql = pgSql`
      UPDATE ${this.landingRailsTable}
      SET market = 'TH', market_kind = 'string'
      WHERE market_kind IS NULL
         OR market_kind = 'null'
         OR market IS NULL
         OR market = ''
    `.compile();
    await this.pool.query(backfillSql.text, backfillSql.values);

    const ready = await this.hasNamedUniqueIndex(
      LANDING_RAIL_CONFIGS_TABLE,
      LANDING_RAIL_UNIQUE_INDEX,
      ['rail_id', 'market'],
    );
    if (!ready) {
      throw new Error(
        `Required PostgreSQL unique index ${LANDING_RAIL_UNIQUE_INDEX} on ${LANDING_RAIL_CONFIGS_TABLE} is missing or invalid; apply migration 0020_merchandising_banners.sql.`,
      );
    }
    return { dbName: 'postgres', droppedLegacyName: null };
  }

  async ensureSpecificPageBannerMarketIndex(): Promise<SpecificPageBannerStorageReady> {
    const ready = await this.hasNamedUniqueIndex(
      SPECIFIC_PAGE_BANNERS_TABLE,
      SPECIFIC_PAGE_BANNER_UNIQUE_INDEX,
      ['target', 'market'],
    );
    if (!ready) {
      throw new Error(
        `Required PostgreSQL unique index ${SPECIFIC_PAGE_BANNER_UNIQUE_INDEX} on ${SPECIFIC_PAGE_BANNERS_TABLE} is missing or invalid; apply migration 0020_merchandising_banners.sql.`,
      );
    }
    return { dbName: 'postgres', droppedNames: [] };
  }

  async dropLegacyOfferIndex(): Promise<boolean> {
    return false;
  }

  private async hasNamedUniqueIndex(
    tableName: string,
    indexName: string,
    expectedColumns: readonly string[],
  ): Promise<boolean> {
    const schemaFilter =
      this.schemaName === undefined
        ? pgSql`n.nspname = current_schema()`
        : pgSql`n.nspname = ${this.schemaName}`;

    const sql = pgSql`
      SELECT
        ix.indisunique AS is_unique,
        ix.indisvalid AS is_valid,
        ix.indisready AS is_ready,
        ix.indnullsnotdistinct AS nulls_not_distinct,
        ix.indnkeyatts AS key_count,
        ARRAY(
          SELECT a.attname::text
          FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
          LEFT JOIN pg_attribute a
            ON a.attrelid = ix.indrelid AND a.attnum = k.attnum
          WHERE k.ord <= ix.indnkeyatts
          ORDER BY k.ord
        ) AS columns
      FROM pg_index ix
      JOIN pg_class t ON t.oid = ix.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN pg_class c ON c.oid = ix.indexrelid
      WHERE ${schemaFilter}
        AND t.relname = ${tableName}
        AND c.relname = ${indexName}
      LIMIT 1
    `.compile();

    const { rows } = await this.pool.query<PgUniqueIndexRow>(
      sql.text,
      sql.values,
    );
    const row = rows[0];
    if (!row) return false;

    const cols = row.columns ?? [];
    const exactColumns =
      cols.length === expectedColumns.length &&
      cols.every((col, idx) => col === expectedColumns[idx]);

    return Boolean(
      row.is_unique === true &&
      row.is_valid === true &&
      row.is_ready === true &&
      row.nulls_not_distinct === true &&
      Number(row.key_count) === expectedColumns.length &&
      exactColumns,
    );
  }
}
