import { Injectable } from '@nestjs/common';

import {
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
import { countryIsoInTokens } from 'src/utils/country';

import { merchantDomainCandidates } from './golink.mongo.adapter';
import { GolinkPort, type GolinkOfferRow } from './golink.port';

export const ACTIVE_OFFER_SQL = pgRaw(
  `disabled IS NOT TRUE
   AND status IS DISTINCT FROM 'pending_review'
   AND status IS DISTINCT FROM 'rejected'
   AND partner_availability IS DISTINCT FROM 'unavailable'
   AND cashback_allowed IS NOT FALSE`,
);

const GOLINK_OFFER_SELECT_COLS = pgRaw(
  `id, offer_id, merchant_id, source, offer_name, offer_name_display,
   lookup_value, commission_store, product_type, logo, logo_circle,
   logo_mobile, logo_desktop, banner, banner_mobile`,
);

type GolinkOfferSqlRow = {
  id: string;
  offer_id: string | null;
  merchant_id: string | null;
  source: string | null;
  offer_name: string | null;
  offer_name_display: string | null;
  lookup_value: string | null;
  commission_store: string | null;
  product_type: unknown;
  logo: string | null;
  logo_circle: string | null;
  logo_mobile: string | null;
  logo_desktop: string | null;
  banner: string | null;
  banner_mobile: string | null;
};

function countryEligibilitySql(
  country: string | null | undefined,
): PgSqlFragment | null {
  if (!country) return null;
  const tokens = countryIsoInTokens(country);
  if (!tokens) return null;
  return pgSql`(is_global IS TRUE OR jsonb_exists_any(countries_iso, ${[...tokens]}::text[]))`;
}

function mapGolinkOfferRow(row: GolinkOfferSqlRow): GolinkOfferRow {
  const out: Record<string, unknown> = { _id: row.id };
  if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
  if (row.merchant_id !== null) out.merchant_id = Number(row.merchant_id);
  if (row.source !== null) out.source = row.source;
  if (row.offer_name !== null) out.offer_name = row.offer_name;
  if (row.offer_name_display !== null) {
    out.offer_name_display = row.offer_name_display;
  }
  if (row.lookup_value !== null) out.lookup_value = row.lookup_value;
  if (row.commission_store !== null) {
    out.commission_store = Number(row.commission_store);
  }
  if (row.product_type !== null) out.product_type = row.product_type;
  if (row.logo !== null) out.logo = row.logo;
  if (row.logo_circle !== null) out.logo_circle = row.logo_circle;
  if (row.logo_mobile !== null) out.logo_mobile = row.logo_mobile;
  if (row.logo_desktop !== null) out.logo_desktop = row.logo_desktop;
  if (row.banner !== null) out.banner = row.banner;
  if (row.banner_mobile !== null) out.banner_mobile = row.banner_mobile;
  return out as GolinkOfferRow;
}

type NamedOfferCandidate = {
  offer_name?: string;
  offer_name_display?: string;
  lookup_value?: string;
};

/**
 * Shared brand-token catalog query on `offers` (`0033_offers.sql`) used by
 * both `PostgresGolinkAdapter` and `PostgresCompareAdapter`.
 */
export async function findBrandTokenOfferInPg<
  TSqlRow extends Record<string, unknown>,
  TOut extends NamedOfferCandidate,
>(
  db: PgQueryExecutor,
  offersTable: PgRawSql,
  options: {
    brandToken: string;
    country?: string | null;
    selectCols: PgRawSql;
    mapRow: (row: TSqlRow) => TOut;
  },
): Promise<TOut | null> {
  const clauses: PgSqlFragment[] = [
    pgSql`${ACTIVE_OFFER_SQL}`,
    pgSql`(
      STRPOS(LOWER(offer_name), LOWER(${options.brandToken})) > 0
      OR STRPOS(LOWER(offer_name_display), LOWER(${options.brandToken})) > 0
      OR STRPOS(LOWER(lookup_value), LOWER(${options.brandToken})) > 0
    )`,
  ];
  const countryClause = countryEligibilitySql(options.country);
  if (countryClause) clauses.push(countryClause);

  const rows = await db.query<TSqlRow>(
    pgSql`SELECT ${options.selectCols}
          FROM ${offersTable}
          WHERE ${pgJoin(clauses, ' AND ')}
          ORDER BY id ASC
          LIMIT 20`,
  );

  const token = options.brandToken.toLowerCase();
  const candidates = rows
    .map(options.mapRow)
    .filter((offer) =>
      [offer.offer_name_display, offer.offer_name, offer.lookup_value]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(token),
    );
  if (candidates.length === 0) return null;

  return [...candidates].sort(
    (a, b) =>
      (a.offer_name_display ?? a.offer_name ?? '').length -
      (b.offer_name_display ?? b.offer_name ?? '').length,
  )[0];
}

/**
 * `GolinkPort` on PostgreSQL (`0033_offers.sql`).
 */
@Injectable()
export class PostgresGolinkAdapter extends GolinkPort {
  private readonly db: PgQueryExecutor;
  private readonly offersTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.offersTable = pgTable('offers', schema);
  }

  findBrandTokenOffer(
    brandToken: string,
    country: string | null,
  ): Promise<GolinkOfferRow | null> {
    return findBrandTokenOfferInPg(this.db, this.offersTable, {
      brandToken,
      country,
      selectCols: GOLINK_OFFER_SELECT_COLS,
      mapRow: mapGolinkOfferRow,
    });
  }

  async findMerchantDomainOffer(
    hostname: string,
    country: string | null,
  ): Promise<GolinkOfferRow | null> {
    const candidates = merchantDomainCandidates(hostname);
    if (candidates.length === 0) return null;

    const clauses: PgSqlFragment[] = [
      pgSql`${ACTIVE_OFFER_SQL}`,
      pgSql`merchant_domains && ${candidates}::text[]`,
    ];
    const countryClause = countryEligibilitySql(country);
    if (countryClause) clauses.push(countryClause);

    const rows = await this.db.query<GolinkOfferSqlRow>(
      pgSql`SELECT ${GOLINK_OFFER_SELECT_COLS}
            FROM ${this.offersTable}
            WHERE ${pgJoin(clauses, ' AND ')}
            ORDER BY id ASC
            LIMIT 2`,
    );
    return rows.length === 1 ? mapGolinkOfferRow(rows[0]) : null;
  }
}
