import { Inject, Injectable, Optional } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { pickOfferFields } from 'src/admin/admin-offer-postgres.helpers';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  pgDirectExecutorOf,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { BRAND_PRESENTATION_SELECT } from 'src/offer/home-feed-parent-gate';
import { MARKET_DEDUPE_BRAND_SELECT } from 'src/offer/offer-market-dedupe';
import { plainRows } from 'src/offer/offer-plain-rows';
import { CARD_BRAND_FIELDS } from 'src/offer/offer-public-cms-read.port';

import {
  activeOfferSql,
  BRAND_FULL_SELECT_SQL,
  BRAND_OFFER_SELECT_SQL,
  BRAND_UTC_FMT,
  decodeBrandRow,
  decodeBrandRouteRow,
  decodeOfferRowForBrand,
  normalizeBrandSlugValue,
  offerCountryEligibilityTokens,
  offerCountryTokensMatchSql,
  toIso2TokensForCountrySet,
  toObjectIdHex,
  type PgBrandFullRow,
  type PgBrandOfferSqlRow,
  type PgBrandRouteSqlRow,
} from './brand-postgres.helpers';
import {
  BrandReadPort,
  type BrandDetailRow,
  type BrandListPage,
  type BrandListPageQuery,
  type BrandListRow,
  type BrandListVariantRow,
  type BrandProgramRow,
  type BrandRouteRow,
  type BrandScopeRow,
  type CatalogBrandRow,
  type CatalogBrandsQuery,
  type EnabledBrandNameRow,
  type FeeStructureSystemRow,
  type ProgramCountriesRow,
  type PublicBrandRow,
  type PublishedShopsQuery,
} from './brand-read.port';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

const MARKET_DEDUPE_BRAND_FIELDS = MARKET_DEDUPE_BRAND_SELECT.split(' ');
const BRAND_PRESENTATION_FIELDS = BRAND_PRESENTATION_SELECT.split(' ');

const BRAND_LIST_VARIANT_FIELDS = [
  'brand_id',
  'offer_name',
  'offer_name_display',
  'countries',
  'currency',
  'commission_store',
  'disabled',
  'tracking_link',
  'logo',
  'logo_circle',
  'banner',
  'extra_store',
] as const;

export interface PostgresBrandReadAdapterOptions {
  readonly schema?: string;
}

type PgFeeRateRow = {
  id: string;
  system: string | number | null;
  system_stored: boolean | null;
  system_kind: string | null;
  system_raw: string | null;
};

type PgBrandScopeRow = {
  id: string;
  is_global: boolean | null;
  default_country: string | null;
  stored_null_keys: string[] | null;
};

type PgProgramCountriesRow = {
  id: string;
  countries_iso: unknown;
  countries: string | null;
  countries_kind: string | null;
  stored_null_keys: string[] | null;
};

function likeContainsEscaped(search: string): string {
  const escaped = search.trim().replace(/[\\%_]/g, (ch) => `\\${ch}`);
  return `%${escaped}%`;
}

function normalizeValidObjectIdHexList(ids: readonly string[]): string[] {
  const out: string[] = [];
  for (const id of ids) {
    if (typeof id === 'string' && OBJECT_ID_HEX.test(id)) {
      const lower = id.toLowerCase();
      if (!out.includes(lower)) out.push(lower);
    }
  }
  return out;
}

function pickBrandRow(
  row: PgBrandFullRow,
  fields: readonly string[],
): Record<string, unknown> {
  return decodeBrandRow(row, fields);
}

/**
 * Direct-`pg` PostgreSQL adapter for {@link BrandReadPort} backed by `brands`
 * (`0032`, `0043`, `0055`, `0056`), `offers` (`0033`, `0043`, `0055`, `0056`),
 * `fee_rates` (`0034`), and `brand_routes` (`0032`).
 */
@Injectable()
export class PostgresBrandReadAdapter extends BrandReadPort {
  private readonly db: PgQueryExecutor;
  private readonly brandsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;
  private readonly brandRoutesTable: PgRawSql;

  constructor(
    @Optional()
    @Inject(POSTGRES_POOL)
    pool: PgConnection | Pool,
    options: PostgresBrandReadAdapterOptions = {},
  ) {
    super();
    this.db = toPgExecutor(pool);
    this.brandsTable = pgTable('brands', options.schema);
    this.offersTable = pgTable('offers', options.schema);
    this.feeRatesTable = pgTable('fee_rates', options.schema);
    this.brandRoutesTable = pgTable('brand_routes', options.schema);
  }

  private execFor(tx?: TransactionToken): PgQueryExecutor {
    return tx ? pgDirectExecutorOf(tx) : this.db;
  }

  private async queryEnabledBrandsByIds(
    ids: readonly string[],
  ): Promise<PgBrandFullRow[]> {
    const hexIds = normalizeValidObjectIdHexList(ids);
    const idPredicate =
      hexIds.length > 0 ? pgSql`id = ANY(${hexIds}::text[])` : pgSql`FALSE`;
    return this.db.query<PgBrandFullRow>(pgSql`
      SELECT ${BRAND_FULL_SELECT_SQL}
      FROM ${this.brandsTable}
      WHERE ${idPredicate}
        AND disabled IS DISTINCT FROM TRUE
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
  }

  async findEnabledBrandNames(
    ids: readonly string[],
  ): Promise<readonly EnabledBrandNameRow[]> {
    const rows = await this.queryEnabledBrandsByIds(ids);
    return rows.map((row) => {
      const decoded = pickBrandRow(row, ['brand_name']);
      const entry: Record<string, unknown> = { id: String(decoded._id) };
      if (Object.prototype.hasOwnProperty.call(decoded, 'brand_name')) {
        entry.brand_name = decoded.brand_name;
      }
      return entry as EnabledBrandNameRow;
    });
  }

  async findMarketDedupeBrands(
    ids: readonly string[],
  ): Promise<PublicBrandRow[]> {
    const rows = await this.queryEnabledBrandsByIds(ids);
    return plainRows(
      rows.map((row) => pickBrandRow(row, MARKET_DEDUPE_BRAND_FIELDS)),
    ) as PublicBrandRow[];
  }

  async findHomeFeedBrands(ids: readonly string[]): Promise<PublicBrandRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.queryEnabledBrandsByIds(ids);
    return plainRows(
      rows.map((row) => pickBrandRow(row, BRAND_PRESENTATION_FIELDS)),
    ) as PublicBrandRow[];
  }

  async findCardBrands(ids: readonly string[]): Promise<PublicBrandRow[]> {
    const rows = await this.queryEnabledBrandsByIds(ids);
    return plainRows(
      rows.map((row) => pickBrandRow(row, CARD_BRAND_FIELDS)),
    ) as PublicBrandRow[];
  }

  async findFeeStructureSystem(): Promise<FeeStructureSystemRow | null> {
    const row = await this.db.queryOne<PgFeeRateRow>(pgSql`
      SELECT id, system, system_stored, system_kind, system_raw
      FROM ${this.feeRatesTable}
      ORDER BY row_id ASC
      LIMIT 1
    `);
    if (!row) return null;
    const out: FeeStructureSystemRow = { _id: new Types.ObjectId(row.id) };
    if (row.system_stored === true || row.system !== null || row.system_kind) {
      if (row.system_kind === 'null') {
        out.system = null;
      } else if (row.system_kind === 'text' && row.system_raw !== null) {
        (out as { system?: unknown }).system = row.system_raw;
      } else if (row.system_kind === 'raw' && row.system_raw !== null) {
        try {
          (out as { system?: unknown }).system = JSON.parse(row.system_raw);
        } catch {
          (out as { system?: unknown }).system = row.system_raw;
        }
      } else if (row.system !== null) {
        out.system = Number(row.system);
      } else if (row.system_stored === true) {
        out.system = null;
      }
    }
    return out;
  }

  async findBrandForScopeCheck(
    brandId: Types.ObjectId,
  ): Promise<BrandScopeRow | null> {
    const id = toObjectIdHex(brandId, 'brandId');
    const row = await this.db.queryOne<PgBrandScopeRow>(pgSql`
      SELECT id, is_global, default_country, stored_null_keys
      FROM ${this.brandsTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    if (!row) return null;
    const nulls = new Set(row.stored_null_keys ?? []);
    const out: BrandScopeRow = { _id: new Types.ObjectId(row.id) };
    if (row.is_global !== null) out.is_global = row.is_global;
    else if (nulls.has('is_global'))
      (out as Record<string, unknown>).is_global = null;
    if (row.default_country !== null) out.default_country = row.default_country;
    else if (nulls.has('default_country')) {
      (out as Record<string, unknown>).default_country = null;
    }
    return out;
  }

  async listProgramCountries(
    brandId: Types.ObjectId,
  ): Promise<ProgramCountriesRow[]> {
    return this.listCatalogProgramCountries(brandId);
  }

  async isBrandSlugTaken(
    slug: string,
    exceptBrandId?: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<boolean> {
    const normalized = normalizeBrandSlugValue(slug);
    const exceptClause = exceptBrandId
      ? pgSql`AND id <> ${toObjectIdHex(exceptBrandId, 'exceptBrandId')}`
      : pgSql``;
    const row = await this.execFor(tx).queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.brandsTable}
      WHERE (brand_slug = ${normalized} OR ${slug} = ANY(COALESCE(former_slugs, '{}')))
        ${exceptClause}
      LIMIT 1
    `);
    return Boolean(row);
  }

  async isShopSlugTaken(
    slug: string,
    exceptBrandId?: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<boolean> {
    const normalized = normalizeBrandSlugValue(slug);
    const exceptClause = exceptBrandId
      ? pgSql`AND id <> ${toObjectIdHex(exceptBrandId, 'exceptBrandId')}`
      : pgSql``;
    const row = await this.execFor(tx).queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.brandsTable}
      WHERE shop_slug = ${normalized}
        ${exceptClause}
      LIMIT 1
    `);
    return Boolean(row);
  }

  async listBrandIdsWithPrograms(): Promise<Types.ObjectId[]> {
    const rows = await this.db.query<{ brand_id: string }>(pgSql`
      SELECT DISTINCT brand_id
      FROM ${this.offersTable}
      WHERE brand_id IS NOT NULL
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
    `);
    return rows.map((row) => new Types.ObjectId(row.brand_id));
  }

  async listBrandIdsWithProgramsInCountry(
    country: string,
  ): Promise<Types.ObjectId[]> {
    const tokens = offerCountryEligibilityTokens(country);
    if (!tokens) {
      throw new Error('listBrandIdsWithProgramsInCountry: a blank country');
    }
    const rows = await this.db.query<{ brand_id: string }>(pgSql`
      SELECT DISTINCT brand_id
      FROM ${this.offersTable}
      WHERE brand_id IS NOT NULL
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
        AND ${offerCountryTokensMatchSql(tokens)}
    `);
    return rows.map((row) => new Types.ObjectId(row.brand_id));
  }

  async listBrandIdsWithProgramsInCountrySet(
    countrySet: readonly string[],
  ): Promise<Types.ObjectId[]> {
    if (countrySet.length === 0) return [];
    const tokens = [
      ...new Set([
        ...toIso2TokensForCountrySet(countrySet),
        'INTERNATIONAL',
        'GLOBAL',
      ]),
    ];
    const rows = await this.db.query<{ brand_id: string }>(pgSql`
      SELECT DISTINCT brand_id
      FROM ${this.offersTable}
      WHERE brand_id IS NOT NULL
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
        AND ${offerCountryTokensMatchSql(tokens)}
    `);
    return rows.map((row) => new Types.ObjectId(row.brand_id));
  }

  async listBrandPage(query: BrandListPageQuery): Promise<BrandListPage> {
    const predicates: PgSqlFragment[] = [pgSql`disabled IS FALSE`];
    if (query.search !== undefined) {
      predicates.push(
        pgSql`brand_name ILIKE ${likeContainsEscaped(query.search)} ESCAPE '\\'`,
      );
    }
    if (query.isGlobal !== undefined) {
      predicates.push(
        query.isGlobal ? pgSql`is_global IS TRUE` : pgSql`is_global IS FALSE`,
      );
    }
    if (query.ids !== undefined) {
      if ('only' in query.ids) {
        const onlyHex = query.ids.only.map((v) => toObjectIdHex(v, 'ids.only'));
        predicates.push(
          onlyHex.length > 0
            ? pgSql`id = ANY(${onlyHex}::text[])`
            : pgSql`FALSE`,
        );
      } else if (query.ids.except.length > 0) {
        const exceptHex = query.ids.except.map((v) =>
          toObjectIdHex(v, 'ids.except'),
        );
        predicates.push(pgSql`NOT (id = ANY(${exceptHex}::text[]))`);
      }
    }
    if (query.defaultCountry !== undefined) {
      predicates.push(pgSql`default_country = ${query.defaultCountry.trim()}`);
    }
    if (query.globalOrIds !== undefined) {
      if (query.globalOrIds.length > 0) {
        const scopeHex = query.globalOrIds.map((v) =>
          toObjectIdHex(v, 'globalOrIds'),
        );
        predicates.push(
          pgSql`(is_global IS TRUE OR id = ANY(${scopeHex}::text[]))`,
        );
      } else {
        predicates.push(pgSql`is_global IS TRUE`);
      }
    }

    const whereClause = pgJoin(predicates, ' AND ');
    const skip = Math.max(0, Math.trunc(query.skip));
    const limit = Math.max(0, Math.trunc(query.limit));

    const [rows, countRow] = await Promise.all([
      this.db.query<PgBrandFullRow>(pgSql`
        SELECT ${BRAND_FULL_SELECT_SQL}
        FROM ${this.brandsTable}
        WHERE ${whereClause}
        ORDER BY brand_name COLLATE "C" ASC NULLS FIRST, seq ASC NULLS LAST, id ASC
        LIMIT ${limit}
        OFFSET ${skip}
      `),
      this.db.queryOne<{ total: number }>(pgSql`
        SELECT count(*)::int AS total
        FROM ${this.brandsTable}
        WHERE ${whereClause}
      `),
    ]);

    return {
      rows: rows.map((row) => decodeBrandRow(row) as BrandListRow),
      total: Number(countRow?.total ?? 0),
    };
  }

  async listBrandListVariants(
    brandIds: readonly Types.ObjectId[],
    country?: string,
  ): Promise<BrandListVariantRow[]> {
    if (brandIds.length === 0) return [];
    const hexIds = brandIds.map((id) => toObjectIdHex(id, 'brandIds'));
    const tokens = offerCountryEligibilityTokens(country);
    const countryClause = tokens
      ? offerCountryTokensMatchSql(tokens)
      : pgSql`TRUE`;
    const rows = await this.db.query<PgBrandOfferSqlRow>(pgSql`
      SELECT ${BRAND_OFFER_SELECT_SQL}
      FROM ${this.offersTable}
      WHERE brand_id = ANY(${hexIds}::text[])
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
        AND ${countryClause}
    `);
    return rows.map((row) => {
      const decoded = decodeOfferRowForBrand(row);
      return pickOfferFields(
        decoded,
        BRAND_LIST_VARIANT_FIELDS,
      ) as BrandListVariantRow;
    });
  }

  async listPublishedShops(
    query: PublishedShopsQuery,
  ): Promise<CatalogBrandRow[]> {
    const predicates: PgSqlFragment[] = [
      pgSql`disabled IS FALSE`,
      pgSql`shop_visible IS TRUE`,
      pgSql`shop_status = 'published'`,
    ];
    if (query.search !== undefined) {
      predicates.push(
        pgSql`brand_name ILIKE ${likeContainsEscaped(query.search)} ESCAPE '\\'`,
      );
    }
    const whereClause = pgJoin(predicates, ' AND ');
    const limit = Math.max(0, Math.trunc(query.limit));
    const rows = await this.db.query<PgBrandFullRow>(pgSql`
      SELECT ${BRAND_FULL_SELECT_SQL}
      FROM ${this.brandsTable}
      WHERE ${whereClause}
      ORDER BY brand_name COLLATE "C" ASC NULLS FIRST, seq ASC NULLS LAST, id ASC
      LIMIT ${limit}
    `);
    return rows.map((row) => decodeBrandRow(row) as unknown as CatalogBrandRow);
  }

  async listCatalogBrands(
    query: CatalogBrandsQuery,
  ): Promise<CatalogBrandRow[]> {
    const predicates: PgSqlFragment[] = [pgSql`disabled IS FALSE`];
    if (query.search !== undefined) {
      predicates.push(
        pgSql`brand_name ILIKE ${likeContainsEscaped(query.search)} ESCAPE '\\'`,
      );
    }
    if (query.shopsOnly) {
      predicates.push(pgSql`shop_slug IS NOT NULL AND shop_slug > ''`);
    }
    if (query.scopeBrandIds !== undefined) {
      if (query.scopeBrandIds.length > 0) {
        const scopeHex = query.scopeBrandIds.map((v) =>
          toObjectIdHex(v, 'scopeBrandIds'),
        );
        predicates.push(
          pgSql`(is_global IS TRUE OR id = ANY(${scopeHex}::text[]))`,
        );
      } else {
        predicates.push(pgSql`is_global IS TRUE`);
      }
    }
    const whereClause = pgJoin(predicates, ' AND ');
    const limit = Math.max(0, Math.trunc(query.limit));
    const rows = await this.db.query<PgBrandFullRow>(pgSql`
      SELECT ${BRAND_FULL_SELECT_SQL}
      FROM ${this.brandsTable}
      WHERE ${whereClause}
      ORDER BY updated_at DESC NULLS LAST, brand_name COLLATE "C" ASC NULLS FIRST, seq ASC NULLS LAST, id ASC
      LIMIT ${limit}
    `);
    return rows.map((row) => decodeBrandRow(row) as unknown as CatalogBrandRow);
  }

  async hasShopSlugHolder(
    slug: string,
    exceptBrandId?: Types.ObjectId,
  ): Promise<boolean> {
    const exceptClause = exceptBrandId
      ? pgSql`AND id <> ${toObjectIdHex(exceptBrandId, 'exceptBrandId')}`
      : pgSql``;
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.brandsTable}
      WHERE shop_slug = ${slug}
        ${exceptClause}
      LIMIT 1
    `);
    return Boolean(row);
  }

  async isEnabledBrand(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<boolean> {
    const id = toObjectIdHex(brandId, 'brandId');
    const row = await this.execFor(tx).queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.brandsTable}
      WHERE id = ${id}
        AND disabled IS FALSE
      LIMIT 1
    `);
    return Boolean(row);
  }

  async listBrandIdsWithProgramsIn(
    countries: readonly string[],
  ): Promise<Types.ObjectId[]> {
    return this.listBrandIdsWithProgramsInCountrySet(countries);
  }

  async findCatalogBrand(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<CatalogBrandRow | null> {
    const id = toObjectIdHex(brandId, 'brandId');
    const row = await this.execFor(tx).queryOne<PgBrandFullRow>(pgSql`
      SELECT ${BRAND_FULL_SELECT_SQL}
      FROM ${this.brandsTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    return row ? (decodeBrandRow(row) as unknown as CatalogBrandRow) : null;
  }

  async listCatalogProgramCountries(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<ProgramCountriesRow[]> {
    const id = toObjectIdHex(brandId, 'brandId');
    const rows = await this.execFor(tx).query<PgProgramCountriesRow>(pgSql`
      SELECT id, countries_iso, countries, countries_kind, stored_null_keys
      FROM ${this.offersTable}
      WHERE brand_id = ${id}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
    `);
    return rows.map((row) => {
      const nulls = new Set(row.stored_null_keys ?? []);
      const out: ProgramCountriesRow = { _id: new Types.ObjectId(row.id) };
      if (row.countries_iso !== null)
        out.countries_iso = row.countries_iso as string[];
      else if (nulls.has('countries_iso')) {
        (out as Record<string, unknown>).countries_iso = null;
      }
      if (row.countries !== null && row.countries_kind !== 'absent') {
        out.countries = row.countries;
      } else if (nulls.has('countries')) {
        (out as Record<string, unknown>).countries = null;
      }
      return out;
    });
  }

  async isShopSlugHeldByOtherBrand(
    slug: string,
    brandId: Types.ObjectId,
  ): Promise<boolean> {
    const id = toObjectIdHex(brandId, 'brandId');
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.brandsTable}
      WHERE shop_slug = ${slug}
        AND id <> ${id}
      LIMIT 1
    `);
    return Boolean(row);
  }

  async findBrandDetail(
    brandId: Types.ObjectId,
  ): Promise<BrandDetailRow | null> {
    const id = toObjectIdHex(brandId, 'brandId');
    const row = await this.db.queryOne<PgBrandFullRow>(pgSql`
      SELECT ${BRAND_FULL_SELECT_SQL}
      FROM ${this.brandsTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    return row ? (decodeBrandRow(row) as BrandDetailRow) : null;
  }

  async listBrandPrograms(brandId: Types.ObjectId): Promise<BrandProgramRow[]> {
    const id = toObjectIdHex(brandId, 'brandId');
    const rows = await this.db.query<PgBrandOfferSqlRow>(pgSql`
      SELECT ${BRAND_OFFER_SELECT_SQL}
      FROM ${this.offersTable}
      WHERE brand_id = ${id}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
    return rows.map((row) => decodeOfferRowForBrand(row) as BrandProgramRow);
  }

  async listBrandRoutes(brandId: Types.ObjectId): Promise<BrandRouteRow[]> {
    const id = toObjectIdHex(brandId, 'brandId');
    const rows = await this.db.query<PgBrandRouteSqlRow>(pgSql`
      SELECT
        id,
        brand_id,
        integration_id,
        country,
        priority,
        enabled,
        to_char(created_at AT TIME ZONE 'UTC', '${pgRaw(BRAND_UTC_FMT)}') AS created_at_iso,
        to_char(updated_at AT TIME ZONE 'UTC', '${pgRaw(BRAND_UTC_FMT)}') AS updated_at_iso
      FROM ${this.brandRoutesTable}
      WHERE brand_id = ${id}
      ORDER BY country COLLATE "C" ASC, priority ASC NULLS FIRST, created_at ASC NULLS FIRST, id ASC
    `);
    return rows.map((row) => decodeBrandRouteRow(row) as BrandRouteRow);
  }

  async findEnabledBrandBySlug(slug: string): Promise<BrandDetailRow | null> {
    const normalized = normalizeBrandSlugValue(slug);
    const row = await this.db.queryOne<PgBrandFullRow>(pgSql`
      SELECT ${BRAND_FULL_SELECT_SQL}
      FROM ${this.brandsTable}
      WHERE disabled IS FALSE
        AND (brand_slug = ${normalized} OR ${slug} = ANY(COALESCE(former_slugs, '{}')))
      ORDER BY seq ASC NULLS LAST, id ASC
      LIMIT 1
    `);
    return row ? (decodeBrandRow(row) as BrandDetailRow) : null;
  }

  async listLiveBrandPrograms(
    brandId: Types.ObjectId,
  ): Promise<BrandProgramRow[]> {
    const id = toObjectIdHex(brandId, 'brandId');
    const rows = await this.db.query<PgBrandOfferSqlRow>(pgSql`
      SELECT ${BRAND_OFFER_SELECT_SQL}
      FROM ${this.offersTable}
      WHERE brand_id = ${id}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
        AND ${activeOfferSql()}
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
    return rows.map((row) => decodeOfferRowForBrand(row) as BrandProgramRow);
  }

  async listEnabledBrandRoutes(
    brandId: Types.ObjectId,
  ): Promise<BrandRouteRow[]> {
    const id = toObjectIdHex(brandId, 'brandId');
    const rows = await this.db.query<PgBrandRouteSqlRow>(pgSql`
      SELECT
        id,
        brand_id,
        integration_id,
        country,
        priority,
        enabled,
        to_char(created_at AT TIME ZONE 'UTC', '${pgRaw(BRAND_UTC_FMT)}') AS created_at_iso,
        to_char(updated_at AT TIME ZONE 'UTC', '${pgRaw(BRAND_UTC_FMT)}') AS updated_at_iso
      FROM ${this.brandRoutesTable}
      WHERE brand_id = ${id}
        AND enabled IS TRUE
      ORDER BY priority ASC NULLS FIRST, created_at ASC NULLS FIRST, id ASC
    `);
    return rows.map((row) => decodeBrandRouteRow(row) as BrandRouteRow);
  }

  async listLiveBrandProgramsByIds(
    brandId: Types.ObjectId,
    programIds: readonly Types.ObjectId[],
  ): Promise<BrandProgramRow[]> {
    if (programIds.length === 0) return [];
    const id = toObjectIdHex(brandId, 'brandId');
    const progHex = programIds.map((p) => toObjectIdHex(p, 'programIds'));
    const rows = await this.db.query<PgBrandOfferSqlRow>(pgSql`
      SELECT ${BRAND_OFFER_SELECT_SQL}
      FROM ${this.offersTable}
      WHERE id = ANY(${progHex}::text[])
        AND brand_id = ${id}
        AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
        AND ${activeOfferSql()}
    `);
    return rows.map((row) => decodeOfferRowForBrand(row) as BrandProgramRow);
  }
}
