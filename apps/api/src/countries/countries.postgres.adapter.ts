import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  pgJoin,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  CountriesPort,
  type CountryRow,
  type StoredCountryRow,
} from './countries.port';

export type CountriesPostgresTableSchemas = {
  countriesSchema?: string;
  regionsSchema?: string;
};

type CountrySqlRow = {
  id: string;
  iso2: string;
  name: string;
  timezone: string;
  locale_ids: string[];
  payout_rails: string[];
  fee_lane: string;
  updated_at: Date;
  updated_by: string;
};

function mapCountryRow(row: CountrySqlRow): StoredCountryRow {
  return {
    _id: new Types.ObjectId(row.id),
    iso2: row.iso2,
    name: row.name,
    timezone: row.timezone,
    locale_ids: [...row.locale_ids],
    payout_rails: [...row.payout_rails],
    fee_lane: row.fee_lane,
    updated_at: row.updated_at,
    updated_by: row.updated_by,
  } as StoredCountryRow;
}

/**
 * `CountriesPort` on PostgreSQL via direct `pg` (`pg-sql.ts`), backed by
 * `countries` and `admin_regions` (`0044_terms_and_config_tables.sql`).
 */
@Injectable()
export class PostgresCountriesAdapter extends CountriesPort {
  private readonly db: PgQueryExecutor;
  private readonly countriesTable: PgRawSql;
  private readonly regionsTable: PgRawSql;

  constructor(
    connection: PgConnection,
    schema?: string,
    tables?: CountriesPostgresTableSchemas,
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.countriesTable = pgTable(
      'countries',
      tables?.countriesSchema ?? schema,
    );
    this.regionsTable = pgTable(
      'admin_regions',
      tables?.regionsSchema ?? schema,
    );
  }

  async listByIso2(): Promise<StoredCountryRow[]> {
    const rows = await this.db.query<CountrySqlRow>(
      pgSql`SELECT id, iso2, name, timezone, locale_ids, payout_rails,
                   fee_lane, updated_at, updated_by
            FROM ${this.countriesTable}
            ORDER BY iso2 COLLATE "C" ASC`,
    );
    return rows.map(mapCountryRow);
  }

  async findByIso2(iso2: string): Promise<StoredCountryRow | null> {
    const row = await this.db.queryOne<CountrySqlRow>(
      pgSql`SELECT id, iso2, name, timezone, locale_ids, payout_rails,
                   fee_lane, updated_at, updated_by
            FROM ${this.countriesTable}
            WHERE iso2 = ${iso2}
            LIMIT 1`,
    );
    return row ? mapCountryRow(row) : null;
  }

  async insert(row: CountryRow): Promise<'inserted' | 'duplicate'> {
    const id = new Types.ObjectId().toHexString();
    const inserted = await this.db.queryOne<{ id: string }>(
      pgSql`INSERT INTO ${this.countriesTable} (
              id, iso2, name, timezone, locale_ids, payout_rails,
              fee_lane, updated_at, updated_by
            ) VALUES (
              ${id}, ${row.iso2}, ${row.name}, ${row.timezone},
              ${[...row.locale_ids]}::text[], ${[...row.payout_rails]}::text[],
              ${row.fee_lane}, ${row.updated_at.toISOString()}::timestamptz,
              ${row.updated_by}
            )
            ON CONFLICT (iso2) DO NOTHING
            RETURNING id`,
    );
    return inserted ? 'inserted' : 'duplicate';
  }

  async insertMissing(rows: readonly CountryRow[]): Promise<void> {
    if (rows.length === 0) return;
    const tuples = rows.map(
      (row) => pgSql`(
        ${new Types.ObjectId().toHexString()},
        ${row.iso2},
        ${row.name},
        ${row.timezone},
        ${[...row.locale_ids]}::text[],
        ${[...row.payout_rails]}::text[],
        ${row.fee_lane},
        ${row.updated_at.toISOString()}::timestamptz,
        ${row.updated_by}
      )`,
    );
    await this.db.execute(
      pgSql`INSERT INTO ${this.countriesTable} (
              id, iso2, name, timezone, locale_ids, payout_rails,
              fee_lane, updated_at, updated_by
            ) VALUES ${pgJoin(tuples, ', ')}
            ON CONFLICT (iso2) DO NOTHING`,
    );
  }

  async addCountryToRegion(slug: string, iso2: string): Promise<void> {
    await this.db.execute(
      pgSql`UPDATE ${this.regionsTable}
            SET country_codes = array_append(country_codes, ${iso2})
            WHERE slug = ${slug}
              AND NOT (${iso2} = ANY(country_codes))`,
    );
  }
}
