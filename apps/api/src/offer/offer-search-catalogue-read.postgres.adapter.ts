import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  OfferSearchCatalogueReadPort,
  type FeaturedSearchTermRow,
  type MarketDedupeBrandRow,
  type SearchBlacklistRow,
  type SearchBoostRuleRow,
  type SearchRankingRules,
} from './offer-search-catalogue-read.port';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const DATE_KEYS = new Set(['createdAt', 'updatedAt']);

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

function reviveDocDates(doc: unknown): Record<string, unknown> {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc as Record<string, unknown>)) {
    if (DATE_KEYS.has(k) && typeof v === 'string') {
      out[k] = new Date(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

type DocRow = {
  doc: unknown;
};

type BoostRuleSqlRow = {
  id: string;
  offer_id: string;
  treatment: string | null;
  treatment_text: string | null;
  keywords: string[] | null;
  keywords_raw: unknown;
  weight: string | number | null;
  boost_weight: string | number | null;
  reason: string | null;
  is_active: boolean | null;
  is_active_raw: unknown;
  created_at: string | null;
  updated_at: string | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type MarketDedupeBrandSqlRow = {
  id: string;
  brand_name: string | null;
  main_links: unknown;
  program_orders: unknown;
  stored_null_keys: string[] | null;
};

function mapBoostRule(row: BoostRuleSqlRow): SearchBoostRuleRow {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = {
    _id: row.id,
    offer_id: row.offer_id,
  };

  const treatment = row.treatment_text ?? row.treatment;
  if (treatment !== null) {
    out.treatment = treatment;
  } else if (nullKeys.has('treatment')) {
    out.treatment = null;
  }

  if (row.keywords_raw !== null) {
    out.keywords = row.keywords_raw;
  } else if (row.keywords !== null) {
    out.keywords = row.keywords;
  } else if (nullKeys.has('keywords')) {
    out.keywords = null;
  }

  if (row.weight !== null) {
    out.weight = Number(row.weight);
  } else if (nullKeys.has('weight')) {
    out.weight = null;
  }

  if (row.boost_weight !== null) {
    out.boost_weight = Number(row.boost_weight);
  } else if (nullKeys.has('boost_weight')) {
    out.boost_weight = null;
  }

  if (row.reason !== null) {
    out.reason = row.reason;
  } else if (nullKeys.has('reason')) {
    out.reason = null;
  }

  if (row.is_active_raw !== null) {
    out.is_active = row.is_active_raw;
  } else if (row.is_active !== null) {
    out.is_active = row.is_active;
  } else if (nullKeys.has('is_active')) {
    out.is_active = null;
  }

  if (row.extra) {
    for (const [k, v] of Object.entries(row.extra)) {
      out[k] = v;
    }
  }

  if (row.created_at !== null) {
    out.createdAt = new Date(row.created_at);
  } else if (nullKeys.has('createdAt')) {
    out.createdAt = null;
  }

  if (row.updated_at !== null) {
    out.updatedAt = new Date(row.updated_at);
  } else if (nullKeys.has('updatedAt')) {
    out.updatedAt = null;
  }

  return out as SearchBoostRuleRow;
}

function mapMarketDedupeBrand(
  row: MarketDedupeBrandSqlRow,
): MarketDedupeBrandRow {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = { _id: row.id };

  if (row.brand_name !== null) {
    out.brand_name = row.brand_name;
  } else if (nullKeys.has('brand_name')) {
    out.brand_name = null;
  }

  if (row.main_links !== null) {
    out.main_links = row.main_links;
  } else if (nullKeys.has('main_links')) {
    out.main_links = null;
  }

  if (row.program_orders !== null) {
    out.program_orders = row.program_orders;
  } else if (nullKeys.has('program_orders')) {
    out.program_orders = null;
  }

  return out as MarketDedupeBrandRow;
}

/**
 * Direct-`pg` PostgreSQL adapter for `OfferSearchCatalogueReadPort`
 * (`0017_search_terms.sql`, `0050`+`0055` `search_boost_rules`,
 * `0032`+`0055` `brands`).
 */
export class PostgresOfferSearchCatalogueReadAdapter extends OfferSearchCatalogueReadPort {
  private readonly db: PgQueryExecutor;
  private readonly blacklistTable: PgRawSql;
  private readonly boostTable: PgRawSql;
  private readonly featuredTable: PgRawSql;
  private readonly brandsTable: PgRawSql;

  constructor(pool: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(pool);
    this.blacklistTable = pgTable('search_blacklists', schema);
    this.boostTable = pgTable('search_boost_rules', schema);
    this.featuredTable = pgTable('featured_search_terms', schema);
    this.brandsTable = pgTable('brands', schema);
  }

  async findSearchRankingRules(): Promise<SearchRankingRules> {
    const [blacklistRows, boostRows, featuredRows] = await Promise.all([
      this.db.query<DocRow>(pgSql`
        SELECT doc
        FROM ${this.blacklistTable}
      `),
      this.db.query<BoostRuleSqlRow>(pgSql`
        SELECT id, offer_id, treatment, treatment_text,
               keywords, keywords_raw, weight, boost_weight, reason,
               is_active, is_active_raw,
               ${pgRaw(utcCol('created_at'))}, ${pgRaw(utcCol('updated_at'))},
               stored_null_keys, extra
        FROM ${this.boostTable}
        WHERE is_active IS DISTINCT FROM false
      `),
      this.db.query<DocRow>(pgSql`
        SELECT doc
        FROM ${this.featuredTable}
        WHERE (doc::jsonb -> 'is_active') IS DISTINCT FROM 'false'::jsonb
        ORDER BY sort_order ASC NULLS FIRST, id ASC
      `),
    ]);

    return {
      blacklist: blacklistRows.map(
        (row) => reviveDocDates(row.doc) as SearchBlacklistRow,
      ),
      boosts: boostRows.map(mapBoostRule),
      featured: featuredRows.map(
        (row) => reviveDocDates(row.doc) as FeaturedSearchTermRow,
      ),
    };
  }

  async findActiveFeaturedTerms(): Promise<FeaturedSearchTermRow[]> {
    const rows = await this.db.query<DocRow>(pgSql`
      SELECT doc
      FROM ${this.featuredTable}
      WHERE (doc::jsonb -> 'is_active') IS DISTINCT FROM 'false'::jsonb
      ORDER BY sort_order ASC NULLS FIRST, id ASC
    `);
    return rows.map((row) => reviveDocDates(row.doc) as FeaturedSearchTermRow);
  }

  async findMarketDedupeBrands(
    brandIds: readonly string[],
  ): Promise<MarketDedupeBrandRow[]> {
    if (brandIds.length === 0) return [];
    const normalizedIds = [
      ...new Set(
        brandIds
          .filter((id) => OBJECT_ID_HEX.test(id))
          .map((id) => id.toLowerCase()),
      ),
    ];
    if (normalizedIds.length === 0) return [];

    const rows = await this.db.query<MarketDedupeBrandSqlRow>(pgSql`
      SELECT id, brand_name, main_links, program_orders, stored_null_keys
      FROM ${this.brandsTable}
      WHERE id = ANY(${normalizedIds}::text[])
        AND disabled IS DISTINCT FROM true
    `);
    return rows.map(mapMarketDedupeBrand);
  }
}
