import { Types } from 'mongoose';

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
  loadLinkedBrandNamesFrom,
  type LinkedBrandNames,
} from 'src/offer/customer-offer-names';

import {
  populateTaskOfferCountries,
  QUEST_SELECT_COLUMNS,
  rowToQuest,
  toObjectIdHex,
  type QuestPgRow,
} from './quest-postgres.mapper';
import {
  QuestTaskCatalogPort,
  type QuestCatalogOfferRow,
  type QuestCatalogRow,
  type QuestTaskOfferCountries,
} from './quest-task-catalog.port';

const CATALOG_OFFER_COLUMNS = pgRaw(`
  id,
  offer_name,
  offer_name_display,
  logo,
  logo_circle,
  logo_mobile,
  logo_desktop,
  banner,
  banner_mobile,
  disabled,
  status,
  extra_point,
  merchant_id,
  brand_id
`);

const ACTIVE_OFFER_SQL_FILTER = pgRaw(`
  disabled IS NOT TRUE
  AND COALESCE(status, '') NOT IN ('pending_review', 'rejected')
  AND cashback_allowed IS NOT FALSE
`);

const HEX24_RE = /^[0-9a-f]{24}$/;

interface CatalogOfferPgRow extends Record<string, unknown> {
  id: string;
  offer_name: string | null;
  offer_name_display: string | null;
  logo: string | null;
  logo_circle: string | null;
  logo_mobile: string | null;
  logo_desktop: string | null;
  banner: string | null;
  banner_mobile: string | null;
  disabled: boolean | null;
  status: string | null;
  extra_point: string | number | null;
  merchant_id: string | number | null;
  brand_id: string | null;
}

interface BrandNamePgRow extends Record<string, unknown> {
  id: string;
  brand_name: string | null;
}

function rowToCatalogOffer(row: CatalogOfferPgRow): QuestCatalogOfferRow {
  const offer: QuestCatalogOfferRow = {
    _id: new Types.ObjectId(row.id),
  };
  if (row.offer_name !== null) offer.offer_name = row.offer_name;
  if (row.offer_name_display !== null) {
    offer.offer_name_display = row.offer_name_display;
  }
  if (row.logo !== null) offer.logo = row.logo;
  if (row.logo_circle !== null) offer.logo_circle = row.logo_circle;
  if (row.logo_mobile !== null) offer.logo_mobile = row.logo_mobile;
  if (row.logo_desktop !== null) offer.logo_desktop = row.logo_desktop;
  if (row.banner !== null) offer.banner = row.banner;
  if (row.banner_mobile !== null) offer.banner_mobile = row.banner_mobile;
  if (row.disabled !== null) offer.disabled = row.disabled;
  if (row.status !== null) offer.status = row.status;
  if (row.extra_point !== null) offer.extra_point = Number(row.extra_point);
  if (row.merchant_id !== null) offer.merchant_id = Number(row.merchant_id);
  if (row.brand_id !== null) {
    offer.brand_id = HEX24_RE.test(row.brand_id)
      ? new Types.ObjectId(row.brand_id)
      : row.brand_id;
  }
  return offer;
}

/**
 * Direct-`pg` Postgres implementation of `QuestTaskCatalogPort` backed by
 * `quests`, `offers`, and `brands` (`0030`, `0032`, `0033`, `0043`).
 */
export class QuestTaskCatalogPostgresAdapter extends QuestTaskCatalogPort {
  private readonly db: PgQueryExecutor;
  private readonly quests: PgRawSql;
  private readonly offers: PgRawSql;
  private readonly brands: PgRawSql | null;

  constructor(
    connection: PgConnection,
    schema?: string,
    options: { includeBrands?: boolean } = {},
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.quests = pgTable('quests', schema);
    this.offers = pgTable('offers', schema);
    this.brands =
      options.includeBrands === false ? null : pgTable('brands', schema);
  }

  async liveQuestById(
    id: Types.ObjectId,
    now: Date,
  ): Promise<QuestCatalogRow | null> {
    const nowIso = now.toISOString();
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE id = ${toObjectIdHex(id)}
        AND publication_status IS DISTINCT FROM 'draft'
        AND status IS DISTINCT FROM 'close'
        AND (start_date IS NULL OR start_date <= ${nowIso}::timestamptz)
        AND (end_date IS NULL OR end_date >= ${nowIso}::timestamptz)
      LIMIT 1
    `);
    return row ? rowToQuest(row) : null;
  }

  async questForAdmin(
    id: Types.ObjectId,
    { taskOfferCountries }: QuestTaskOfferCountries,
  ): Promise<QuestCatalogRow | null> {
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE id = ${toObjectIdHex(id)}
      LIMIT 1
    `);
    if (!row) return null;
    const quest = rowToQuest(row);
    return taskOfferCountries
      ? populateTaskOfferCountries(this.db, this.offers, quest)
      : quest;
  }

  async liveMonthlyQuest(now: Date): Promise<QuestCatalogRow | null> {
    const nowIso = now.toISOString();
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE (quest_type IS NULL OR quest_type = 'ggq')
        AND publication_status IS DISTINCT FROM 'draft'
        AND status IS DISTINCT FROM 'close'
        AND (start_date IS NULL OR start_date <= ${nowIso}::timestamptz)
        AND (end_date IS NULL OR end_date >= ${nowIso}::timestamptz)
      ORDER BY start_date DESC NULLS LAST, id DESC
      LIMIT 1
    `);
    return row ? rowToQuest(row) : null;
  }

  async activeOffersByIds(
    ids: Types.ObjectId[],
  ): Promise<QuestCatalogOfferRow[]> {
    const hexIds = ids.map(toObjectIdHex);
    const rows = await this.db.query<CatalogOfferPgRow>(pgSql`
      SELECT ${CATALOG_OFFER_COLUMNS}
      FROM ${this.offers}
      WHERE id = ANY(${hexIds}::text[])
        AND ${ACTIVE_OFFER_SQL_FILTER}
    `);
    return rows.map(rowToCatalogOffer);
  }

  async qualifyingLegacyOffers(limit: number): Promise<QuestCatalogOfferRow[]> {
    if (limit <= 0) return [];
    const rows = await this.db.query<CatalogOfferPgRow>(pgSql`
      SELECT ${CATALOG_OFFER_COLUMNS}
      FROM ${this.offers}
      WHERE extra_point > 1
        AND ${ACTIVE_OFFER_SQL_FILTER}
      ORDER BY extra_point DESC NULLS LAST, offer_name ASC NULLS FIRST, id ASC
      LIMIT ${limit}
    `);
    return rows.map(rowToCatalogOffer);
  }

  async linkedBrandNames(
    offers: QuestCatalogOfferRow[],
  ): Promise<LinkedBrandNames> {
    const brandsTable = this.brands;
    if (!brandsTable) return new Map();
    return loadLinkedBrandNamesFrom(
      {
        findEnabledBrandNames: async (brandIds) => {
          const rows = await this.db.query<BrandNamePgRow>(pgSql`
            SELECT id, brand_name
            FROM ${brandsTable}
            WHERE id = ANY(${brandIds}::text[])
              AND disabled IS NOT TRUE
          `);
          return rows.map((row) => ({
            id: row.id,
            brand_name: row.brand_name ?? undefined,
          }));
        },
      },
      offers,
    );
  }
}
