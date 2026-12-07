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
  FAVORITE_OFFER_CARD_FIELDS,
  OfferFavoritePort,
  type FavoriteCardOffer,
  type FavoriteOfferRow,
  type FavoritePage,
  type FavoriteWithOfferRow,
} from './offer-favorite.port';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

function asObjectIdHex(value: string): string {
  return new Types.ObjectId(value).toHexString();
}

type FavoriteSqlRow = {
  id: string;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  offer_id: string | null;
  offer_id_present: boolean | null;
  offer_id_kind: string | null;
  offer_id_raw: unknown;
  created_at: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  updated_at: string | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type OfferCardSqlRow = {
  id: string;
  offer_name: string | null;
  offer_id: string | number | null;
  offer_id_kind: string | null;
  offer_id_raw: unknown;
  logo_desktop: string | null;
  logo: string | null;
  logo_mobile: string | null;
  commission_store: string | number | null;
  commission_store_kind: string | null;
  commission_store_raw: unknown;
  product_type: unknown;
  offer_name_display: string | null;
  offer_display_tags: unknown;
  categories: string | null;
  countries: string | null;
  countries_kind: string | null;
  countries_raw: unknown;
  is_global: boolean | null;
  status: string | null;
  disabled: boolean | null;
  disabled_text: string | null;
  stored_null_keys: string[] | null;
};

const FAVORITE_COLUMNS = pgRaw(
  `id, user_id, user_id_kind, user_id_raw,
   offer_id, offer_id_present, offer_id_kind, offer_id_raw,
   ${utcCol('created_at')}, created_at_kind, created_at_raw,
   ${utcCol('updated_at')}, stored_null_keys, extra`,
);

const OFFER_CARD_COLUMNS = pgRaw(
  `id, offer_name, offer_id, offer_id_kind, offer_id_raw,
   logo_desktop, logo, logo_mobile,
   commission_store, commission_store_kind, commission_store_raw,
   product_type, offer_name_display, offer_display_tags, categories,
   countries, countries_kind, countries_raw,
   is_global, status, disabled, disabled_text, stored_null_keys`,
);

function mapOfferCard(row: OfferCardSqlRow): FavoriteCardOffer {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = { _id: row.id };

  const setField = (
    key: (typeof FAVORITE_OFFER_CARD_FIELDS)[number],
    val: unknown,
  ) => {
    if (val !== undefined && val !== null) {
      out[key] = val;
    } else if (nullKeys.has(key)) {
      out[key] = null;
    }
  };

  setField('offer_name', row.offer_name);

  if (row.offer_id_kind === 'raw') {
    setField('offer_id', row.offer_id_raw);
  } else if (row.offer_id !== null) {
    setField(
      'offer_id',
      row.offer_id_kind === 'string'
        ? String(row.offer_id)
        : Number(row.offer_id),
    );
  } else {
    setField('offer_id', null);
  }

  setField('logo_desktop', row.logo_desktop);
  setField('logo', row.logo);
  setField('logo_mobile', row.logo_mobile);

  if (row.commission_store_kind === 'raw') {
    setField('commission_store', row.commission_store_raw);
  } else if (row.commission_store !== null) {
    setField('commission_store', Number(row.commission_store));
  } else {
    setField('commission_store', null);
  }

  setField('product_type', row.product_type);
  setField('offer_name_display', row.offer_name_display);
  setField('offer_display_tags', row.offer_display_tags);
  setField('categories', row.categories);

  if (row.countries_raw !== null) {
    setField('countries', row.countries_raw);
  } else {
    setField('countries', row.countries);
  }

  setField('is_global', row.is_global);
  setField('status', row.status);

  if (row.disabled_text !== null) {
    setField('disabled', row.disabled_text);
  } else {
    setField('disabled', row.disabled);
  }

  return out as FavoriteCardOffer;
}

function mapFavoriteRow(
  row: FavoriteSqlRow,
  offerById: ReadonlyMap<string, FavoriteCardOffer>,
): FavoriteWithOfferRow {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = { _id: row.id };

  if (row.user_id !== null) {
    out.user_id = row.user_id;
  } else if (row.user_id_raw !== null) {
    out.user_id = row.user_id_raw;
  } else if (nullKeys.has('user_id')) {
    out.user_id = null;
  }

  if (row.offer_id_present !== false) {
    if (row.offer_id !== null) {
      out.offer_id = offerById.get(row.offer_id.toLowerCase()) ?? null;
    } else if (row.offer_id_kind === 'null' || nullKeys.has('offer_id')) {
      out.offer_id = null;
    } else if (row.offer_id_raw !== null) {
      out.offer_id =
        typeof row.offer_id_raw === 'string' &&
        OBJECT_ID_HEX.test(row.offer_id_raw)
          ? (offerById.get(row.offer_id_raw.toLowerCase()) ?? null)
          : null;
    } else {
      out.offer_id = null;
    }
  }

  if (row.extra) {
    for (const [k, v] of Object.entries(row.extra)) {
      out[k] = v;
    }
  }

  if (row.created_at !== null) {
    out.createdAt = new Date(row.created_at);
  } else if (row.created_at_kind === 'null' || nullKeys.has('createdAt')) {
    out.createdAt = null;
  }

  if (row.updated_at !== null) {
    out.updatedAt = new Date(row.updated_at);
  } else if (nullKeys.has('updatedAt')) {
    out.updatedAt = null;
  }

  return out as FavoriteWithOfferRow;
}

/**
 * Direct-`pg` PostgreSQL adapter for `OfferFavoritePort`
 * (`0050_involve_offer_support_and_billing_gaps.sql` +
 * `0055_schema_markers_and_port_gaps.sql` `favorite_offers`, `0033_offers.sql` `offers`).
 */
export class PostgresOfferFavoriteAdapter extends OfferFavoritePort {
  private readonly db: PgQueryExecutor;
  private readonly favoritesTable: PgRawSql;
  private readonly offersTable: PgRawSql;

  constructor(pool: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(pool);
    this.favoritesTable = pgTable('favorite_offers', schema);
    this.offersTable = pgTable('offers', schema);
  }

  async isFavorite(userId: string, offerId: string): Promise<boolean> {
    const userHex = asObjectIdHex(userId);
    const offerHex = asObjectIdHex(offerId);

    const rows = await this.db.query<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.favoritesTable}
      WHERE user_id = ${userHex}
        AND COALESCE(user_id_kind, 'objectid') = 'objectid'
        AND offer_id = ${offerHex}
        AND COALESCE(offer_id_kind, 'objectid') = 'objectid'
        AND COALESCE(offer_id_present, true) IS TRUE
      LIMIT 1
    `);
    return rows.length > 0;
  }

  async addFavoriteOffer(
    userId: string,
    offerId: string,
  ): Promise<FavoriteOfferRow> {
    const userHex = asObjectIdHex(userId);
    const offerHex = asObjectIdHex(offerId);
    const id = new Types.ObjectId().toHexString();
    const now = new Date();
    const stamp = now.toISOString();

    await this.db.execute(pgSql`
      INSERT INTO ${this.favoritesTable} (
        id, user_id, user_id_kind,
        offer_id, offer_id_present, offer_id_kind,
        created_at, updated_at
      ) VALUES (
        ${id},
        ${userHex},
        'objectid',
        ${offerHex},
        true,
        'objectid',
        ${stamp}::timestamptz,
        ${stamp}::timestamptz
      )
    `);

    return {
      _id: id,
      user_id: userHex,
      offer_id: offerHex,
      createdAt: now,
      updatedAt: now,
    };
  }

  async removeFavoriteOffer(userId: string, offerId: string): Promise<boolean> {
    const userHex = asObjectIdHex(userId);
    const offerHex = asObjectIdHex(offerId);

    const deleted = await this.db.execute(pgSql`
      WITH target AS (
        SELECT ctid
        FROM ${this.favoritesTable}
        WHERE user_id = ${userHex}
          AND COALESCE(user_id_kind, 'objectid') = 'objectid'
          AND offer_id = ${offerHex}
          AND COALESCE(offer_id_kind, 'objectid') = 'objectid'
          AND COALESCE(offer_id_present, true) IS TRUE
        ORDER BY seq ASC, id ASC
        LIMIT 1
      )
      DELETE FROM ${this.favoritesTable}
      WHERE ctid IN (SELECT ctid FROM target)
    `);
    return deleted > 0;
  }

  async findFavoritesWithOffers(
    userId: string,
    page: FavoritePage,
  ): Promise<FavoriteWithOfferRow[]> {
    const userHex = asObjectIdHex(userId);

    const limitClause =
      page.limit > 0
        ? pgSql`LIMIT ${page.limit} OFFSET ${page.skip}`
        : pgSql`OFFSET ${page.skip}`;

    const favorites = await this.db.query<FavoriteSqlRow>(pgSql`
      SELECT ${FAVORITE_COLUMNS}
      FROM ${this.favoritesTable}
      WHERE user_id = ${userHex}
        AND COALESCE(user_id_kind, 'objectid') = 'objectid'
      ORDER BY seq ASC, id ASC
      ${limitClause}
    `);

    if (favorites.length === 0) {
      return [];
    }

    const wantedIds = new Set<string>();
    for (const row of favorites) {
      if (row.offer_id_present === false) continue;
      if (row.offer_id !== null && OBJECT_ID_HEX.test(row.offer_id)) {
        wantedIds.add(row.offer_id.toLowerCase());
      } else if (
        typeof row.offer_id_raw === 'string' &&
        OBJECT_ID_HEX.test(row.offer_id_raw)
      ) {
        wantedIds.add(row.offer_id_raw.toLowerCase());
      }
    }

    const offerById = new Map<string, FavoriteCardOffer>();
    if (wantedIds.size > 0) {
      const offerRows = await this.db.query<OfferCardSqlRow>(pgSql`
        SELECT ${OFFER_CARD_COLUMNS}
        FROM ${this.offersTable}
        WHERE id = ANY(${[...wantedIds]}::text[])
      `);
      for (const offer of offerRows) {
        offerById.set(offer.id.toLowerCase(), mapOfferCard(offer));
      }
    }

    return favorites.map((favorite) => mapFavoriteRow(favorite, offerById));
  }

  async countFavorites(userId: string): Promise<number> {
    const userHex = asObjectIdHex(userId);
    const row = await this.db.queryOne<{ total: number }>(pgSql`
      SELECT COUNT(*)::int AS total
      FROM ${this.favoritesTable}
      WHERE user_id = ${userHex}
        AND COALESCE(user_id_kind, 'objectid') = 'objectid'
    `);
    return row?.total ?? 0;
  }
}
