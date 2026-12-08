import { utcCol } from 'src/customer-billing/postgres-billing.helpers';
import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import { DEFAULT_MARKET } from 'src/utils/market';

import {
  AdminDeepLinkListPort,
  type DeepLinkListRow,
} from './admin-deep-link-list.port';
import {
  isEmptyCountryAssignment,
  isHqCountrySet,
  type AdminCountrySet,
} from './scope/admin-geo-scope';

const DEEPLINKS_TABLE = 'deeplinks';
const OFFERS_TABLE = 'offers';
const USERS_TABLE = 'users';

const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const OFFER_JSON_SELECT = pgRaw(`(
  SELECT jsonb_strip_nulls(jsonb_build_object(
    '_id', o.id,
    'offer_id', o.offer_id,
    'merchant_id', o.merchant_id,
    'offer_name', o.offer_name,
    'description', o.description,
    'preview_url', o.preview_url,
    'merchant_domains', o.merchant_domains,
    'shop_now_url', o.shop_now_url,
    'allows_deep_linking', o.allows_deep_linking,
    'is_require_approval', o.is_require_approval,
    'currency', o.currency,
    'cap_currency', o.cap_currency,
    'logo', o.logo,
    'logo_asset', o.logo_asset,
    'lookup_value', o.lookup_value,
    'validation_terms', o.validation_terms,
    'payment_terms', o.payment_terms,
    'tracking_period_mode', o.tracking_period_mode,
    'tracking_mode', o.tracking_mode,
    'confirm_mode', o.confirm_mode,
    'tracking_days', o.tracking_days,
    'confirm_days', o.confirm_days,
    'flow_type', o.flow_type,
    'tracking_subtitle', o.tracking_subtitle,
    'confirm_subtitle', o.confirm_subtitle,
    'marketplace_store_offer', o.marketplace_store_offer,
    'categories', o.categories,
    'categories_normalized', o.categories_normalized,
    'countries', o.countries,
    'countries_iso', o.countries_iso,
    'commissions', o.commissions,
    'special_commissions', o.special_commissions,
    'tracking_link', o.tracking_link,
    'provider_offer_id', o.provider_offer_id,
    'provider_merchant_id', o.provider_merchant_id,
    'source', o.source,
    'status', o.status,
    'brand_id', o.brand_id,
    'disabled', o.disabled,
    'commission_store', o.commission_store,
    'max_cap', o.max_cap,
    'is_global', o.is_global,
    'is_platform', o.is_platform,
    'terms', o.terms
  ))
)`);

type DeepLinkJoinedSqlRow = {
  id: string;
  user_id: string | null;
  offer_id: string | number | null;
  merchant_id: string | number | null;
  source: string | null;
  source_kind: string | null;
  deeplink: string | null;
  destination_url: string | null;
  destination_hash: string | null;
  click_date: string[] | null;
  created_at: string | null;
  updated_at: string | null;
  link_extra: unknown;
  offer_doc: Record<string, unknown>;
  offer_extra: unknown;
  offer_created_at: string | null;
  offer_updated_at: string | null;
  member_id: string;
  member_email: string | null;
};

function reviveNestedDates(value: unknown): unknown {
  if (typeof value === 'string' && TIMESTAMP_PATTERN.test(value)) {
    return new Date(value);
  }
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(reviveNestedDates);
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, reviveNestedDates(v)]),
  );
}

function buildMemberScopeWhere(countrySet: AdminCountrySet): PgSqlFragment {
  if (isHqCountrySet(countrySet)) return pgSql`TRUE`;
  if (isEmptyCountryAssignment(countrySet)) return pgSql`FALSE`;
  const codes = [...countrySet];
  return codes.includes(DEFAULT_MARKET)
    ? pgSql`(u.market = ANY(${codes}::text[]) OR u.market IS NULL)`
    : pgSql`u.market = ANY(${codes}::text[])`;
}

function mapJoinedRow(raw: DeepLinkJoinedSqlRow): DeepLinkListRow {
  const linkOut: Record<string, unknown> = {
    _id: raw.id,
    __v: 0,
  };
  if (raw.user_id !== null) linkOut.user_id = raw.user_id;
  if (raw.offer_id !== null) linkOut.offer_id = Number(raw.offer_id);
  if (raw.merchant_id !== null) linkOut.merchant_id = Number(raw.merchant_id);
  if (raw.source_kind === 'null') linkOut.source = null;
  else if (raw.source !== null) linkOut.source = raw.source;
  if (raw.deeplink !== null) linkOut.deeplink = raw.deeplink;
  if (raw.destination_url !== null)
    linkOut.destination_url = raw.destination_url;
  if (raw.destination_hash !== null) {
    linkOut.destination_hash = raw.destination_hash;
  }
  if (raw.click_date !== null) {
    linkOut.click_date = raw.click_date.map((d) => new Date(d));
  }
  if (raw.created_at !== null) linkOut.createdAt = new Date(raw.created_at);
  if (raw.updated_at !== null) linkOut.updatedAt = new Date(raw.updated_at);
  if (raw.link_extra !== null && raw.link_extra !== undefined) {
    const linkExtraObj = reviveNestedDates(raw.link_extra) as Record<
      string,
      unknown
    >;
    for (const [k, v] of Object.entries(linkExtraObj)) {
      linkOut[k] = v;
    }
  }

  const offerOut = reviveNestedDates(raw.offer_doc) as Record<string, unknown>;
  if (raw.offer_extra !== null && raw.offer_extra !== undefined) {
    const extraObj = reviveNestedDates(raw.offer_extra) as Record<
      string,
      unknown
    >;
    if (extraObj._pg_source_is_null === true) {
      offerOut.source = null;
    }
    if (Object.prototype.hasOwnProperty.call(extraObj, '_pg_extra_field')) {
      offerOut.extra = extraObj._pg_extra_field;
    }
    for (const [k, v] of Object.entries(extraObj)) {
      if (k === '_pg_source_is_null' || k === '_pg_extra_field') continue;
      offerOut[k] = v;
    }
  }
  if (raw.offer_created_at !== null) {
    offerOut.createdAt = new Date(raw.offer_created_at);
  }
  if (raw.offer_updated_at !== null) {
    offerOut.updatedAt = new Date(raw.offer_updated_at);
  }

  const userOut: Record<string, unknown> = {
    _id: raw.member_id,
  };
  if (raw.member_email !== null) {
    userOut.email = raw.member_email;
  }

  linkOut.offer = offerOut;
  linkOut.user = userOut;
  return linkOut as DeepLinkListRow;
}

/**
 * Direct-pg PostgreSQL adapter for {@link AdminDeepLinkListPort}
 * backed by `deeplinks` (`0027` + `0043`), `offers` (`0033` + `0043`), and `users` (`0005` + `0043`).
 */
export class PostgresAdminDeepLinkListAdapter extends AdminDeepLinkListPort {
  private readonly db: PgPoolExecutor;
  private readonly deeplinksTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly usersTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgPoolExecutor(connection);
    this.deeplinksTable = pgTable(DEEPLINKS_TABLE, schema);
    this.offersTable = pgTable(OFFERS_TABLE, schema);
    this.usersTable = pgTable(USERS_TABLE, schema);
  }

  async listDeepLinks(countrySet: AdminCountrySet): Promise<DeepLinkListRow[]> {
    const memberScope = buildMemberScopeWhere(countrySet);

    const rows = await this.db.query<DeepLinkJoinedSqlRow>(
      pgSql`SELECT d.id, d.user_id, d.offer_id, d.merchant_id, d.source, d.source_kind,
                   d.deeplink, d.destination_url, d.destination_hash,
                   d.click_date::text[] AS click_date,
                   ${pgRaw(utcCol('d.created_at', 'created_at'))},
                   ${pgRaw(utcCol('d.updated_at', 'updated_at'))},
                   d.extra AS link_extra,
                   ${OFFER_JSON_SELECT} AS offer_doc,
                   o.extra AS offer_extra,
                   ${pgRaw(utcCol('o.created_at', 'offer_created_at'))},
                   ${pgRaw(utcCol('o.updated_at', 'offer_updated_at'))},
                   u.id AS member_id,
                   u.email AS member_email
            FROM ${this.deeplinksTable} d
            JOIN LATERAL (
              SELECT o.*
              FROM ${this.offersTable} o
              WHERE COALESCE(o.source, 'involve') = COALESCE(d.source, 'involve')
                AND (
                  (d.offer_id_kind = 'number' AND o.offer_id = d.offer_id)
                  OR (d.offer_id_kind IS NULL AND o.offer_id IS NULL)
                )
              ORDER BY o.seq ASC NULLS LAST, o.id ASC
              LIMIT 1
            ) o ON TRUE
            JOIN ${this.usersTable} u
              ON d.user_id_kind = 'objectid'
             AND u.id = d.user_id
             AND ${memberScope}
            ORDER BY d.seq ASC NULLS LAST, d.id ASC`,
    );

    return rows.map(mapJoinedRow);
  }
}
