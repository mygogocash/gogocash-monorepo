import { Inject, Injectable, Optional } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  pgDirectExecutorOf,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  BrandCountriesPort,
  type BackfillBrandRow,
  type BackfillProgramRow,
  type BrandCountriesRow,
  type ProgramMarketsRow,
  type StoredCountriesRow,
} from './brand-countries.port';
import {
  brandCountriesMatchSql,
  brandHasNoCountriesSql,
  decodeBrandCountriesField,
  normalizeBrandSlugValue,
  toObjectIdHex,
} from './brand-postgres.helpers';

export interface PostgresBrandCountriesAdapterOptions {
  readonly schema?: string;
}

type PgCountriesBrandRow = {
  id: string;
  brand_name: string | null;
  is_global: boolean | null;
  default_country: string | null;
  countries: string[] | null;
  countries_kind: string | null;
  countries_raw: unknown;
  stored_null_keys: string[] | null;
};

type PgOfferMarketRow = {
  id: string;
  brand_id: string | null;
  countries_iso: unknown;
  countries: string | null;
  countries_kind: string | null;
  is_global: boolean | null;
  stored_null_keys: string[] | null;
};

function mapBrandForCountries(row: PgCountriesBrandRow): BrandCountriesRow {
  const nulls = new Set(row.stored_null_keys ?? []);
  const out: BrandCountriesRow = {
    _id: new Types.ObjectId(row.id),
  };
  if (row.brand_name !== null) out.brand_name = row.brand_name;
  else if (nulls.has('brand_name'))
    (out as Record<string, unknown>).brand_name = null;

  if (row.is_global !== null) out.is_global = row.is_global;
  else if (nulls.has('is_global'))
    (out as Record<string, unknown>).is_global = null;

  if (row.default_country !== null) out.default_country = row.default_country;
  else if (nulls.has('default_country')) {
    (out as Record<string, unknown>).default_country = null;
  }

  const decoded = decodeBrandCountriesField(row);
  if (decoded.present) {
    (out as Record<string, unknown>).countries = decoded.value;
  }
  return out;
}

function mapOfferMarketRow<T extends ProgramMarketsRow | BackfillProgramRow>(
  row: PgOfferMarketRow,
  includeBrandId: boolean,
): T {
  const nulls = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  if (includeBrandId && row.brand_id !== null) {
    out.brand_id = new Types.ObjectId(row.brand_id);
  }
  if (row.countries_iso !== null) out.countries_iso = row.countries_iso;
  else if (nulls.has('countries_iso')) out.countries_iso = null;

  if (row.countries !== null && row.countries_kind !== 'absent') {
    out.countries = row.countries;
  } else if (nulls.has('countries')) {
    out.countries = null;
  }

  if (row.is_global !== null) out.is_global = row.is_global;
  else if (nulls.has('is_global')) out.is_global = null;

  return out as T;
}

/**
 * Direct-`pg` PostgreSQL adapter for {@link BrandCountriesPort} backed by
 * `brands` (`0032`, `0043`, `0055`, `0056`) and `offers` (`0033`, `0055`,
 * `0056`).
 */
@Injectable()
export class PostgresBrandCountriesAdapter extends BrandCountriesPort {
  private readonly db: PgQueryExecutor;
  private readonly brandsTable: PgRawSql;
  private readonly offersTable: PgRawSql;

  constructor(
    @Optional()
    @Inject(POSTGRES_POOL)
    pool: PgConnection | Pool,
    options: PostgresBrandCountriesAdapterOptions = {},
  ) {
    super();
    this.db = toPgExecutor(pool);
    this.brandsTable = pgTable('brands', options.schema);
    this.offersTable = pgTable('offers', options.schema);
  }

  async findBrandForCountries(
    brandId: Types.ObjectId,
  ): Promise<BrandCountriesRow | null> {
    const id = toObjectIdHex(brandId, 'brandId');
    const row = await this.db.queryOne<PgCountriesBrandRow>(pgSql`
      SELECT
        id,
        brand_name,
        is_global,
        default_country,
        countries,
        countries_kind,
        countries_raw,
        stored_null_keys
      FROM ${this.brandsTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    return row ? mapBrandForCountries(row) : null;
  }

  async listProgramMarkets(
    brandId: Types.ObjectId,
  ): Promise<ProgramMarketsRow[]> {
    const id = toObjectIdHex(brandId, 'brandId');
    const rows = await this.db.query<PgOfferMarketRow>(pgSql`
      SELECT
        id,
        brand_id,
        countries_iso,
        countries,
        countries_kind,
        is_global,
        stored_null_keys
      FROM ${this.offersTable}
      WHERE brand_id = ${id}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
    `);
    return rows.map((row) => mapOfferMarketRow<ProgramMarketsRow>(row, false));
  }

  async replaceCountriesIfUnchanged(
    brandId: Types.ObjectId,
    readCountries: unknown,
    countries: string[],
    tx: TransactionToken | null,
  ): Promise<'replaced' | 'changed'> {
    const executor = tx ? pgDirectExecutorOf(tx) : this.db;
    const id = toObjectIdHex(brandId, 'brandId');
    const matchClause = brandCountriesMatchSql(readCountries);
    const nowIso = new Date().toISOString();
    const updated = await executor.execute(pgSql`
      UPDATE ${this.brandsTable}
      SET
        countries = ${[...countries]}::text[],
        countries_kind = 'array',
        countries_raw = NULL,
        stored_null_keys = NULLIF(
          array_remove(COALESCE(stored_null_keys, '{}'), 'countries'),
          '{}'
        ),
        updated_at = ${nowIso}::timestamptz
      WHERE id = ${id}
        AND ${matchClause}
    `);
    return updated === 1 ? 'replaced' : 'changed';
  }

  async findStoredCountries(
    brandId: Types.ObjectId,
  ): Promise<StoredCountriesRow | null> {
    const id = toObjectIdHex(brandId, 'brandId');
    const row = await this.db.queryOne<PgCountriesBrandRow>(pgSql`
      SELECT id, countries, countries_kind, countries_raw, stored_null_keys
      FROM ${this.brandsTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    if (!row) return null;
    const decoded = decodeBrandCountriesField(row);
    const out: StoredCountriesRow = { _id: new Types.ObjectId(row.id) };
    if (decoded.present) {
      out.countries = decoded.value;
    }
    return out;
  }

  async isShopSlugTaken(
    slug: string,
    exceptBrandId?: Types.ObjectId,
  ): Promise<boolean> {
    const normalized = normalizeBrandSlugValue(slug);
    const exceptClause = exceptBrandId
      ? pgSql`AND id <> ${toObjectIdHex(exceptBrandId, 'exceptBrandId')}`
      : pgSql``;
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.brandsTable}
      WHERE shop_slug = ${normalized}
        ${exceptClause}
      LIMIT 1
    `);
    return Boolean(row);
  }

  async pageBrandsWithoutCountries(
    afterId: Types.ObjectId | undefined,
    limit: number,
  ): Promise<BackfillBrandRow[]> {
    const afterClause = afterId
      ? pgSql`AND id > ${toObjectIdHex(afterId, 'afterId')}`
      : pgSql``;
    const maxRows = Math.max(0, Math.trunc(limit));
    const rows = await this.db.query<PgCountriesBrandRow>(pgSql`
      SELECT
        id,
        brand_name,
        is_global,
        default_country,
        stored_null_keys
      FROM ${this.brandsTable}
      WHERE ${brandHasNoCountriesSql()}
        ${afterClause}
      ORDER BY id COLLATE "C" ASC
      LIMIT ${maxRows}
    `);
    return rows.map((row) => {
      const nulls = new Set(row.stored_null_keys ?? []);
      const out: BackfillBrandRow = { _id: new Types.ObjectId(row.id) };
      if (row.brand_name !== null) out.brand_name = row.brand_name;
      else if (nulls.has('brand_name'))
        (out as Record<string, unknown>).brand_name = null;
      if (row.is_global !== null) out.is_global = row.is_global;
      else if (nulls.has('is_global'))
        (out as Record<string, unknown>).is_global = null;
      if (row.default_country !== null)
        out.default_country = row.default_country;
      else if (nulls.has('default_country')) {
        (out as Record<string, unknown>).default_country = null;
      }
      return out;
    });
  }

  async listProgramMarketsOfBrands(
    brandIds: Types.ObjectId[],
  ): Promise<BackfillProgramRow[]> {
    if (brandIds.length === 0) return [];
    const ids = brandIds.map((id) => toObjectIdHex(id, 'brandIds'));
    const rows = await this.db.query<PgOfferMarketRow>(pgSql`
      SELECT
        id,
        brand_id,
        is_global,
        countries_iso,
        countries,
        countries_kind,
        stored_null_keys
      FROM ${this.offersTable}
      WHERE brand_id = ANY(${ids}::text[])
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
    `);
    return rows.map((row) => mapOfferMarketRow<BackfillProgramRow>(row, true));
  }

  async fillCountriesIfAbsent(
    brandId: Types.ObjectId,
    countries: string[],
    tx: TransactionToken,
  ): Promise<'filled' | 'already-set'> {
    const executor = pgDirectExecutorOf(tx);
    const id = toObjectIdHex(brandId, 'brandId');
    const nowIso = new Date().toISOString();
    const updated = await executor.execute(pgSql`
      UPDATE ${this.brandsTable}
      SET
        countries = ${[...countries]}::text[],
        countries_kind = 'array',
        countries_raw = NULL,
        updated_at = ${nowIso}::timestamptz
      WHERE id = ${id}
        AND ${brandHasNoCountriesSql()}
    `);
    return updated === 1 ? 'filled' : 'already-set';
  }
}
