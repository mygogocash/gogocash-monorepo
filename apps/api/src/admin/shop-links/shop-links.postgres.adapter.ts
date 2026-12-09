import {
  isPgUniqueViolation,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  toPgPoolExecutor,
  type PgConnection,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  INVOLVE_SHOP_MARKETPLACE,
  INVOLVE_SHOP_SOURCE,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { countryExactMatchRegex } from 'src/utils/country';

import {
  escapeLikeLiteral,
  fromUtcIso,
  newObjectIdHex,
  requireObjectIdHex,
  resolvePgExecutor,
  rethrowPgDuplicate,
  toIsoParam,
  utcCol,
} from '../admin-b2-pg.helpers';
import {
  ShopLinksPort,
  type NewShopLink,
  type ShopLinkChanges,
  type ShopLinkCreated,
  type ShopLinkCriteria,
  type ShopLinkProgrammeRow,
  type ShopLinkRow,
  type ShopLinkScope,
  type ShopLinkUpdated,
  type ShopOrderCountRow,
  type XtraExistingShopLinkRow,
  type XtraFeedShopRow,
  type XtraImportWrite,
  type XtraImportWritten,
} from './shop-links.port';

const ORDER_COUNTS_TIMEOUT_MS = '3000ms';

const SHOP_LINK_SELECT = pgRaw(`
  id, shop_name, marketplace, country, shop_url, shop_key,
  offer_id, cashback_rate, logo_url, source, involve_shop_id,
  to_char(xtra_valid_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS xtra_valid_from,
  to_char(xtra_valid_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS xtra_valid_until,
  enabled,
  to_char(admin_edited_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS admin_edited_at,
  to_char(imported_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS imported_at,
  created_by, updated_by, extra,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
`);

function hasNullKey(
  storedNullKeys: string[] | null | undefined,
  key: string,
): boolean {
  return Array.isArray(storedNullKeys) && storedNullKeys.includes(key);
}

function buildScopeParts(scope: ShopLinkScope): PgSqlFragment[] {
  const parts: PgSqlFragment[] = [];
  if (scope.marketplace) {
    parts.push(pgSql`marketplace = ${scope.marketplace}`);
  }
  if (scope.country !== undefined) {
    parts.push(pgSql`country COLLATE "C" = ${scope.country}`);
  } else if (scope.countries !== undefined) {
    const list = [...scope.countries];
    parts.push(
      list.length === 0
        ? pgSql`FALSE`
        : pgSql`country COLLATE "C" = ANY(${list}::text[])`,
    );
  }
  return parts;
}

function buildCriteriaWhere(criteria: ShopLinkCriteria): PgSqlFragment {
  const parts = buildScopeParts(criteria);
  if (criteria.enabled !== undefined) {
    parts.push(pgSql`enabled = ${criteria.enabled}`);
  }
  if (criteria.nameContains) {
    const pattern = `%${escapeLikeLiteral(criteria.nameContains)}%`;
    parts.push(pgSql`shop_name ILIKE ${pattern} ESCAPE '\\'`);
  }
  if (parts.length === 0) return pgRaw('') as unknown as PgSqlFragment;
  return pgSql`WHERE ${pgJoin(parts, ' AND ')}`;
}

function mapShopLinkRow(row: Record<string, unknown>): ShopLinkRow {
  const extra =
    row.extra && typeof row.extra === 'object'
      ? (row.extra as Record<string, unknown>)
      : {};
  const absent = Array.isArray(extra.__absent_keys)
    ? (extra.__absent_keys as string[])
    : [];
  const isAbsent = (k: string) => absent.includes(k);

  const out: Record<string, unknown> = {
    _id: row.id,
    shop_name: row.shop_name,
    marketplace: row.marketplace,
    country: row.country,
    shop_url: row.shop_url,
    offer_id: row.offer_id,
    cashback_rate: Number(row.cashback_rate),
    source: row.source,
    enabled: row.enabled,
  };
  if (!isAbsent('shop_key') && row.shop_key !== null) {
    out.shop_key = row.shop_key;
  }
  if (!isAbsent('logo_url')) out.logo_url = row.logo_url;
  if (!isAbsent('involve_shop_id')) {
    out.involve_shop_id =
      row.involve_shop_id !== null && row.involve_shop_id !== undefined
        ? Number(row.involve_shop_id)
        : null;
  }
  if (!isAbsent('xtra_valid_from')) {
    out.xtra_valid_from = fromUtcIso(row.xtra_valid_from) ?? null;
  }
  if (!isAbsent('xtra_valid_until')) {
    out.xtra_valid_until = fromUtcIso(row.xtra_valid_until) ?? null;
  }
  if (!isAbsent('admin_edited_at')) {
    out.admin_edited_at = fromUtcIso(row.admin_edited_at) ?? null;
  }
  if (!isAbsent('imported_at')) {
    out.imported_at = fromUtcIso(row.imported_at) ?? null;
  }
  if (row.created_by !== null && row.created_by !== undefined) {
    out.created_by = row.created_by;
  }
  if (row.updated_by !== null && row.updated_by !== undefined) {
    out.updated_by = row.updated_by;
  }
  const createdAt = fromUtcIso(row.created_at);
  const updatedAt = fromUtcIso(row.updated_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  for (const [k, v] of Object.entries(extra)) {
    if (k !== '__absent_keys') {
      out[k] = v;
    }
  }
  return out as ShopLinkRow;
}

function mapProgrammeRow(row: Record<string, unknown>): ShopLinkProgrammeRow {
  const nulls = (row.stored_null_keys as string[] | null | undefined) ?? [];
  const out: Record<string, unknown> = {
    _id: row.id,
  };
  const copyScalar = (dbKey: string, outKey: string = dbKey) => {
    const val = row[dbKey];
    if (val !== null && val !== undefined) {
      out[outKey] = val;
    } else if (hasNullKey(nulls, outKey)) {
      out[outKey] = null;
    }
  };
  copyScalar('offer_name');
  copyScalar('offer_name_display');
  copyScalar('source');
  if (row.countries_raw !== null && row.countries_raw !== undefined) {
    out.countries = row.countries_raw;
  } else {
    copyScalar('countries');
  }
  copyScalar('countries_iso');
  copyScalar('is_global');
  copyScalar('merchant_domains');
  copyScalar('disabled');
  copyScalar('status');
  copyScalar('partner_availability');
  copyScalar('cashback_allowed');
  return out as ShopLinkProgrammeRow;
}

function requireTxExecutor(connection: PgConnection, tx: TransactionToken) {
  if (!tx) {
    throw new Error('TransactionToken is required');
  }
  return resolvePgExecutor(connection, tx);
}

/**
 * Removes updated optional field names from `extra.__absent_keys` so
 * subsequent reads via `mapShopLinkRow` stop suppressing fields after write.
 */
function stripAbsentKeysSetClause(
  keys: readonly string[],
): PgSqlFragment | null {
  if (keys.length === 0) return null;
  const keyList = [...keys];
  return pgSql`extra = CASE
    WHEN extra IS NOT NULL AND jsonb_typeof(extra->'__absent_keys') = 'array'
    THEN jsonb_set(
      extra,
      '{__absent_keys}',
      COALESCE(
        (
          SELECT jsonb_agg(elem)
          FROM jsonb_array_elements_text(extra->'__absent_keys') AS t(elem)
          WHERE NOT (elem = ANY(${keyList}::text[]))
        ),
        '[]'::jsonb
      )
    )
    ELSE extra
  END`;
}

/**
 * Direct-`pg` Postgres implementation of {@link ShopLinksPort} backed by
 * `shop_links` (`0053`), `offers` (`0033`+`0055`), `conversions` (`0006`+`0055`),
 * and `involve_shops` (`0025`).
 */
export class PostgresShopLinksAdapter extends ShopLinksPort {
  private readonly shopLinksTable;
  private readonly offersTable;
  private readonly conversionsTable;
  private readonly involveShopsTable;
  private readonly schema: string | undefined;
  private readonly connection: PgConnection;
  private readonly exec: PgQueryExecutor;
  private readonly poolExec: PgPoolExecutor | null;

  constructor(connection: PgConnection | PgPoolConnection, schema?: string) {
    super();
    this.connection = connection;
    this.schema = schema;
    this.shopLinksTable = pgTable('shop_links', schema);
    this.offersTable = pgTable('offers', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.involveShopsTable = pgTable('involve_shops', schema);
    this.exec = toPgExecutor(connection);
    this.poolExec =
      typeof connection === 'object' &&
      connection !== null &&
      !('release' in connection) &&
      (('runWithStatementTimeout' in connection &&
        typeof connection.runWithStatementTimeout === 'function') ||
        ('connect' in connection && typeof connection.connect === 'function'))
        ? toPgPoolExecutor(connection as PgPoolConnection)
        : null;
  }

  async uniqueIndexesReady(): Promise<boolean> {
    await this.exec.query(
      pgSql`SELECT 1 FROM ${this.shopLinksTable} WHERE false`,
    );
    const rows = await this.exec.query<{ indexname: string; indexdef: string }>(
      pgSql`
        SELECT indexname, indexdef
        FROM pg_indexes
        WHERE tablename = 'shop_links'
          AND schemaname = COALESCE(${this.schema ?? null}, current_schema())
      `,
    );
    const hasLinkKey = rows.some(
      (r) =>
        r.indexname === 'shop_link_key_unique_v1' &&
        /CREATE UNIQUE INDEX/i.test(r.indexdef),
    );
    const hasFeedShop = rows.some(
      (r) =>
        r.indexname === 'shop_link_involve_shop_unique_v1' &&
        /CREATE UNIQUE INDEX/i.test(r.indexdef),
    );
    return hasLinkKey && hasFeedShop;
  }

  async listShopLinks(
    criteria: ShopLinkCriteria,
    page: Readonly<{ skip: number; limit: number }>,
  ): Promise<ShopLinkRow[]> {
    const where = buildCriteriaWhere(criteria);
    const safeSkip = Math.max(0, Math.trunc(page.skip));
    const safeLimit = Math.max(0, Math.trunc(page.limit));
    if (safeLimit === 0) return [];
    const rows = await this.exec.query<Record<string, unknown>>(pgSql`
      SELECT ${SHOP_LINK_SELECT}
      FROM ${this.shopLinksTable}
      ${where}
      ORDER BY enabled DESC NULLS LAST, shop_name COLLATE "C" ASC, id COLLATE "C" ASC
      OFFSET ${safeSkip}
      LIMIT ${safeLimit}
    `);
    return rows.map(mapShopLinkRow);
  }

  async countShopLinks(criteria: ShopLinkCriteria): Promise<number> {
    const where = buildCriteriaWhere(criteria);
    const row = await this.exec.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.shopLinksTable}
      ${where}
    `);
    return Number(row?.count ?? 0);
  }

  async countEnabledShopLinks(scope: ShopLinkScope): Promise<number> {
    const parts = [...buildScopeParts(scope), pgSql`enabled IS TRUE`];
    const row = await this.exec.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.shopLinksTable}
      WHERE ${pgJoin(parts, ' AND ')}
    `);
    return Number(row?.count ?? 0);
  }

  async findShopLink(id: string): Promise<ShopLinkRow | null> {
    const idHex = requireObjectIdHex(id, 'shopLinkId');
    const row = await this.exec.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${SHOP_LINK_SELECT}
      FROM ${this.shopLinksTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    return row ? mapShopLinkRow(row) : null;
  }

  async createShopLink(link: NewShopLink): Promise<ShopLinkCreated> {
    const id = newObjectIdHex();
    const offerId = requireObjectIdHex(link.offer_id, 'offer_id');
    const nowIso = toIsoParam(new Date());
    const extra = JSON.stringify({
      __v: 0,
      __absent_keys: ['involve_shop_id', 'admin_edited_at', 'imported_at'],
    });
    try {
      const row = await this.exec.queryOne<Record<string, unknown>>(pgSql`
        INSERT INTO ${this.shopLinksTable} (
          id, shop_name, marketplace, country, shop_url, shop_key,
          offer_id, offer_id_kind, cashback_rate, logo_url, source,
          xtra_valid_from, xtra_valid_until, enabled,
          created_by, updated_by, extra, created_at, updated_at
        )
        VALUES (
          ${id},
          ${link.shop_name},
          ${link.marketplace},
          ${link.country},
          ${link.shop_url},
          ${link.shop_key},
          ${offerId},
          'objectid',
          ${link.cashback_rate},
          ${link.logo_url},
          ${link.source},
          ${toIsoParam(link.xtra_valid_from)}::timestamptz,
          ${toIsoParam(link.xtra_valid_until)}::timestamptz,
          ${link.enabled},
          ${link.created_by},
          ${link.updated_by},
          ${extra}::jsonb,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
        RETURNING ${SHOP_LINK_SELECT}
      `);
      return { outcome: 'created', row: mapShopLinkRow(row!) };
    } catch (error) {
      if (isPgUniqueViolation(error)) return { outcome: 'duplicate' };
      throw error;
    }
  }

  async updateShopLink(
    id: unknown,
    changes: ShopLinkChanges,
  ): Promise<ShopLinkUpdated> {
    const idHex = requireObjectIdHex(id, 'shopLinkId');
    const sets: PgSqlFragment[] = [];
    const clearedKeys: string[] = [];
    const has = (k: string) => Object.prototype.hasOwnProperty.call(changes, k);

    if (has('shop_name')) sets.push(pgSql`shop_name = ${changes.shop_name}`);
    if (has('marketplace')) {
      sets.push(pgSql`marketplace = ${changes.marketplace}`);
    }
    if (has('country')) sets.push(pgSql`country = ${changes.country}`);
    if (has('shop_url')) sets.push(pgSql`shop_url = ${changes.shop_url}`);
    if (has('shop_key')) {
      sets.push(pgSql`shop_key = ${changes.shop_key}`);
      clearedKeys.push('shop_key');
    }
    if (has('offer_id')) {
      const offerId =
        changes.offer_id === null
          ? null
          : requireObjectIdHex(changes.offer_id, 'offer_id');
      sets.push(pgSql`offer_id = ${offerId}`);
    }
    if (has('cashback_rate')) {
      sets.push(pgSql`cashback_rate = ${changes.cashback_rate}`);
    }
    if (has('logo_url')) {
      sets.push(pgSql`logo_url = ${changes.logo_url}`);
      clearedKeys.push('logo_url');
    }
    if (has('source')) sets.push(pgSql`source = ${changes.source}`);
    if (has('xtra_valid_from')) {
      sets.push(
        pgSql`xtra_valid_from = ${toIsoParam(changes.xtra_valid_from as Date | null)}::timestamptz`,
      );
      clearedKeys.push('xtra_valid_from');
    }
    if (has('xtra_valid_until')) {
      sets.push(
        pgSql`xtra_valid_until = ${toIsoParam(changes.xtra_valid_until as Date | null)}::timestamptz`,
      );
      clearedKeys.push('xtra_valid_until');
    }
    if (has('enabled')) sets.push(pgSql`enabled = ${changes.enabled}`);
    if (has('admin_edited_at')) {
      sets.push(
        pgSql`admin_edited_at = ${toIsoParam(changes.admin_edited_at as Date | null)}::timestamptz`,
      );
      clearedKeys.push('admin_edited_at');
    }
    if (has('updated_by')) sets.push(pgSql`updated_by = ${changes.updated_by}`);
    const stripExtra = stripAbsentKeysSetClause(clearedKeys);
    if (stripExtra) sets.push(stripExtra);
    const nowIso = toIsoParam(new Date());
    sets.push(pgSql`updated_at = ${nowIso}::timestamptz`);

    let row: Record<string, unknown> | null;
    try {
      row = await this.exec.queryOne<Record<string, unknown>>(pgSql`
        UPDATE ${this.shopLinksTable}
        SET ${pgJoin(sets, ', ')}
        WHERE id = ${idHex}
        RETURNING ${SHOP_LINK_SELECT}
      `);
    } catch (error) {
      if (isPgUniqueViolation(error)) return { outcome: 'duplicate' };
      throw error;
    }
    return row
      ? { outcome: 'updated', row: mapShopLinkRow(row) }
      : { outcome: 'missing' };
  }

  async listProgrammesWithMerchantDomains(): Promise<ShopLinkProgrammeRow[]> {
    const rows = await this.exec.query<Record<string, unknown>>(pgSql`
      SELECT
        id, offer_name, offer_name_display, source,
        countries, countries_raw, countries_iso, is_global,
        merchant_domains, disabled, status, partner_availability,
        cashback_allowed, stored_null_keys
      FROM ${this.offersTable}
      WHERE (
        'merchant_domains' = ANY(stored_null_keys)
        OR (merchant_domains IS NOT NULL AND cardinality(merchant_domains) > 0)
      )
    `);
    return rows.map(mapProgrammeRow);
  }

  async findProgramme(id: string): Promise<ShopLinkProgrammeRow | null> {
    const idHex = requireObjectIdHex(id, 'programmeId');
    const row = await this.exec.queryOne<Record<string, unknown>>(pgSql`
      SELECT
        id, offer_name, offer_name_display, source,
        countries, countries_raw, countries_iso, is_global,
        merchant_domains, disabled, status, partner_availability,
        cashback_allowed, stored_null_keys
      FROM ${this.offersTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    return row ? mapProgrammeRow(row) : null;
  }

  async findProgrammes(
    ids: readonly string[],
  ): Promise<ShopLinkProgrammeRow[]> {
    if (ids.length === 0) return [];
    const hexIds = ids.map((id) => requireObjectIdHex(id, 'programmeId'));
    const rows = await this.exec.query<Record<string, unknown>>(pgSql`
      SELECT
        id, offer_name, offer_name_display, source,
        countries, countries_raw, countries_iso, is_global,
        merchant_domains, disabled, status, partner_availability,
        cashback_allowed, stored_null_keys
      FROM ${this.offersTable}
      WHERE id = ANY(${hexIds}::text[])
    `);
    return rows.map(mapProgrammeRow);
  }

  async countShopOrders(
    shopIds: readonly string[],
    since: Date,
  ): Promise<ShopOrderCountRow[]> {
    if (shopIds.length === 0) return [];
    const ids = [...shopIds];
    const sinceIso = toIsoParam(since);
    const runQuery = (tx: PgQueryExecutor) =>
      tx.query<{ _id: string; orders: number; same_shop_orders: number }>(pgSql`
        WITH per_order AS (
          SELECT
            provider_shop_id,
            CASE
              WHEN adv_sub1 IS NOT NULL AND adv_sub1 <> '' THEN adv_sub1
              ELSE COALESCE(conversion_id_raw #>> '{}', conversion_id::text)
            END AS order_key,
            MAX(CASE WHEN provider_same_shop IS TRUE THEN 1 ELSE 0 END) AS is_same_shop
          FROM ${this.conversionsTable}
          WHERE provider_shop_id COLLATE "C" = ANY(${ids}::text[])
            AND datetime_conversion >= ${sinceIso}::timestamptz
          GROUP BY provider_shop_id, order_key
        )
        SELECT
          provider_shop_id AS _id,
          COUNT(*)::int AS orders,
          COALESCE(SUM(is_same_shop), 0)::int AS same_shop_orders
        FROM per_order
        GROUP BY provider_shop_id
      `);

    const rows = this.poolExec
      ? await this.poolExec.runWithStatementTimeout(
          ORDER_COUNTS_TIMEOUT_MS,
          runQuery,
        )
      : await runQuery(this.exec);

    return rows.map((r) => ({
      _id: r._id,
      orders: Number(r.orders),
      same_shop_orders: Number(r.same_shop_orders),
    }));
  }

  async listActiveXtraShops(country: string): Promise<XtraFeedShopRow[]> {
    const countryRegex = countryExactMatchRegex(country);
    if (!countryRegex) return [];
    const rows = await this.exec.query<{
      id: string;
      shop_id: string;
      shop_name: string;
      shop_link: string;
      shop_image: string | null;
      cashback_rate: string | number | null;
      cashback_rate_text: string | null;
      cashback_rate_kind: string | null;
      period_start: string | null;
      period_end: string | null;
      offer_id: string | null;
    }>(pgSql`
      SELECT
        id,
        shop_id,
        shop_name,
        shop_link,
        shop_image,
        cashback_rate,
        cashback_rate_text,
        cashback_rate_kind,
        ${utcCol('period_start')},
        ${utcCol('period_end')},
        offer_id
      FROM ${this.involveShopsTable}
      WHERE source = ${INVOLVE_SHOP_SOURCE}
        AND marketplace = ${INVOLVE_SHOP_MARKETPLACE}
        AND active IS TRUE
        AND (active_kind IS NULL OR active_kind = 'bool')
        AND country ~* ${countryRegex}
    `);
    return rows.map((row) => ({
      _id: row.id,
      shopId: Number(row.shop_id),
      shopName: row.shop_name,
      shopLink: row.shop_link,
      shopImage: row.shop_image,
      cashbackRate:
        row.cashback_rate !== null
          ? Number(row.cashback_rate)
          : row.cashback_rate_kind === 'string'
            ? Number(row.cashback_rate_text)
            : Number.NaN,
      periodStart: fromUtcIso(row.period_start) ?? null,
      periodEnd: fromUtcIso(row.period_end) ?? null,
      offerId: row.offer_id,
    }));
  }

  async listShopeeShopLinks(
    country: string,
  ): Promise<XtraExistingShopLinkRow[]> {
    const rows = await this.exec.query<{
      id: string;
      source: string;
      involve_shop_id: string | number | null;
      shop_key: string | null;
      shop_name: string;
      shop_url: string;
      offer_id: string;
      cashback_rate: string | number;
      logo_url: string | null;
      xtra_valid_from: string | null;
      xtra_valid_until: string | null;
      admin_edited_at: string | null;
    }>(pgSql`
      SELECT
        id,
        source,
        involve_shop_id,
        shop_key,
        shop_name,
        shop_url,
        offer_id,
        cashback_rate,
        logo_url,
        ${utcCol('xtra_valid_from')},
        ${utcCol('xtra_valid_until')},
        ${utcCol('admin_edited_at')}
      FROM ${this.shopLinksTable}
      WHERE marketplace = 'shopee'
        AND country COLLATE "C" = ${country}
    `);
    return rows.map((row) => ({
      _id: row.id,
      source: row.source,
      involve_shop_id:
        row.involve_shop_id !== null ? Number(row.involve_shop_id) : null,
      ...(row.shop_key !== null ? { shop_key: row.shop_key } : {}),
      shop_name: row.shop_name,
      shop_url: row.shop_url,
      offer_id: row.offer_id,
      cashback_rate: Number(row.cashback_rate),
      logo_url: row.logo_url,
      xtra_valid_from: fromUtcIso(row.xtra_valid_from) ?? null,
      xtra_valid_until: fromUtcIso(row.xtra_valid_until) ?? null,
      admin_edited_at: fromUtcIso(row.admin_edited_at) ?? null,
    }));
  }

  async importXtraShops(
    write: XtraImportWrite,
    tx: TransactionToken,
  ): Promise<XtraImportWritten> {
    if (write.create.length === 0 && write.update.length === 0) {
      return { inserted: 0, matched: 0 };
    }
    const exec = requireTxExecutor(this.connection, tx);
    const importedAtIso = toIsoParam(write.importedAt);
    const nowIso = toIsoParam(new Date());
    let inserted = 0;
    let matched = 0;

    try {
      for (const row of write.create) {
        const id = newObjectIdHex();
        const offerId = requireObjectIdHex(row.offer_id, 'offer_id');
        await exec.execute(pgSql`
          INSERT INTO ${this.shopLinksTable} (
            id, shop_name, marketplace, country, shop_url, shop_key,
            offer_id, offer_id_kind, cashback_rate, logo_url, source,
            involve_shop_id, xtra_valid_from, xtra_valid_until, enabled,
            admin_edited_at, imported_at, created_by, updated_by,
            created_at, updated_at
          )
          VALUES (
            ${id},
            ${row.shop_name},
            ${INVOLVE_SHOP_MARKETPLACE},
            ${write.country},
            ${row.shop_url},
            ${row.shop_key},
            ${offerId},
            'objectid',
            ${row.cashback_rate},
            ${row.logo_url},
            'involve_xtra',
            ${row.involve_shop_id},
            ${toIsoParam(row.xtra_valid_from)}::timestamptz,
            ${toIsoParam(row.xtra_valid_until)}::timestamptz,
            false,
            NULL,
            ${importedAtIso}::timestamptz,
            ${write.by},
            ${write.by},
            ${nowIso}::timestamptz,
            ${nowIso}::timestamptz
          )
        `);
        inserted += 1;
      }

      for (const row of write.update) {
        const idHex = requireObjectIdHex(row.id, 'shopLinkId');
        const sets: PgSqlFragment[] = [
          pgSql`imported_at = ${importedAtIso}::timestamptz`,
          pgSql`updated_by = ${write.by}`,
          pgSql`updated_at = ${nowIso}::timestamptz`,
        ];
        const clearedKeys: string[] = ['imported_at'];
        const s = row.set;
        if (s.shop_name !== undefined) {
          sets.push(pgSql`shop_name = ${s.shop_name}`);
        }
        if (s.shop_url !== undefined)
          sets.push(pgSql`shop_url = ${s.shop_url}`);
        if (s.shop_key !== undefined) {
          sets.push(pgSql`shop_key = ${s.shop_key}`);
          clearedKeys.push('shop_key');
        }
        if (s.offer_id !== undefined) {
          sets.push(
            pgSql`offer_id = ${requireObjectIdHex(s.offer_id, 'offer_id')}`,
          );
        }
        if (s.cashback_rate !== undefined) {
          sets.push(pgSql`cashback_rate = ${s.cashback_rate}`);
        }
        if (s.logo_url !== undefined) {
          sets.push(pgSql`logo_url = ${s.logo_url}`);
          clearedKeys.push('logo_url');
        }
        if (s.xtra_valid_from !== undefined) {
          sets.push(
            pgSql`xtra_valid_from = ${toIsoParam(s.xtra_valid_from)}::timestamptz`,
          );
          clearedKeys.push('xtra_valid_from');
        }
        if (s.xtra_valid_until !== undefined) {
          sets.push(
            pgSql`xtra_valid_until = ${toIsoParam(s.xtra_valid_until)}::timestamptz`,
          );
          clearedKeys.push('xtra_valid_until');
        }
        const stripExtra = stripAbsentKeysSetClause(clearedKeys);
        if (stripExtra) sets.push(stripExtra);

        const count = await exec.execute(pgSql`
          UPDATE ${this.shopLinksTable}
          SET ${pgJoin(sets, ', ')}
          WHERE id = ${idHex}
            AND source = 'involve_xtra'
            AND admin_edited_at IS NULL
        `);
        matched += count;
      }
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        rethrowPgDuplicate(tx, error);
      }
      throw error;
    }

    return { inserted, matched };
  }
}
