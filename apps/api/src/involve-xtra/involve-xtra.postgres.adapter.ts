import { Types } from 'mongoose';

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

import { InvolveXtraPort } from './involve-xtra.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const SHOP_SELECT = pgRaw(
  `id, source, shop_id, shop_id_kind, marketplace, shop_name, shop_type,
   shop_link, shop_image, shop_banner, parent_offer_name, offer_id, offer_id_kind,
   country, cashback_rate::text AS cashback_rate, cashback_rate_text, cashback_rate_kind,
   commission_rate_raw,
   to_char(period_start AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS period_start,
   to_char(period_end AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS period_end,
   period_end_kind,
   tracking_link, category_key, category_key_kind, source_hash,
   to_char(synced_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS synced_at,
   synced_at_kind,
   active, active_text, active_kind,
   to_char(created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at,
   to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at`,
);

const CAMPAIGN_SELECT = pgRaw(
  `id, source,
   campaign_banner_id::text AS campaign_banner_id,
   offer_id_numeric::text AS offer_id_numeric,
   merchant_id::text AS merchant_id,
   offer_name, campaign_name, description, voucher_code,
   to_char(date_start AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS date_start,
   date_start_kind,
   to_char(date_end AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS date_end,
   date_end_kind,
   banner_image_url, tracking_link, category_key, category_key_kind,
   with_banner, offer_id, offer_id_kind, country, source_hash,
   to_char(synced_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS synced_at,
   active,
   to_char(created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at,
   to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at`,
);

type FeeRateRow = {
  system: string | null;
  system_kind: string | null;
  system_raw: string | null;
};

type ShopSqlRow = {
  id: string;
  source: string | null;
  shop_id: string | null;
  shop_id_kind: string | null;
  marketplace: string | null;
  shop_name: string | null;
  shop_type: string | null;
  shop_link: string | null;
  shop_image: string | null;
  shop_banner: string[] | null;
  parent_offer_name: string | null;
  offer_id: string | null;
  offer_id_kind: string | null;
  country: string | null;
  cashback_rate: string | null;
  cashback_rate_text: string | null;
  cashback_rate_kind: string | null;
  commission_rate_raw: string | null;
  period_start: string | null;
  period_end: string | null;
  period_end_kind: string | null;
  tracking_link: string | null;
  category_key: string | null;
  category_key_kind: string | null;
  source_hash: string | null;
  synced_at: string | null;
  synced_at_kind: string | null;
  active: boolean | null;
  active_text: string | null;
  active_kind: string | null;
  created_at: string | null;
  updated_at: string | null;
};

type CampaignSqlRow = {
  id: string;
  source: string | null;
  campaign_banner_id: string | null;
  offer_id_numeric: string | null;
  merchant_id: string | null;
  offer_name: string | null;
  campaign_name: string | null;
  description: string | null;
  voucher_code: string | null;
  date_start: string | null;
  date_start_kind: string | null;
  date_end: string | null;
  date_end_kind: string | null;
  banner_image_url: string | null;
  tracking_link: string | null;
  category_key: string | null;
  category_key_kind: string | null;
  with_banner: boolean | null;
  offer_id: string | null;
  offer_id_kind: string | null;
  country: string | null;
  source_hash: string | null;
  synced_at: string | null;
  active: boolean | null;
  created_at: string | null;
  updated_at: string | null;
};

export interface PostgresInvolveXtraOptions {
  readonly hasFeeRates?: boolean;
}

/**
 * `InvolveXtraPort` on PostgreSQL through direct `pg` (`pg-sql.ts`,
 * migrations `0025_involve_xtra.sql`, `0033_offers.sql`, `0034_fee_rates.sql`).
 *
 * Every filter, sort, projection, and update is compiled to parameterized
 * {@link PgSqlFragment} queries with explicit kind markers preserving MongoDB's
 * missing vs `null` vs typed-value distinctions.
 */
export class PostgresInvolveXtraAdapter extends InvolveXtraPort {
  private readonly db: PgQueryExecutor;
  private readonly shops: PgRawSql;
  private readonly campaigns: PgRawSql;
  private readonly offers: PgRawSql;
  private readonly feeRates: PgRawSql;
  private readonly hasFeeRates: boolean;

  constructor(
    connection: PgConnection,
    schema?: string,
    options: PostgresInvolveXtraOptions = {},
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.shops = pgTable('involve_shops', schema);
    this.campaigns = pgTable('involve_campaigns', schema);
    this.offers = pgTable('offers', schema);
    this.feeRates = pgTable('fee_rates', schema);
    this.hasFeeRates = options.hasFeeRates ?? true;
  }

  async readSystemFeePercent(): Promise<number | undefined> {
    if (!this.hasFeeRates) return undefined;
    const row = await this.db.queryOne<FeeRateRow>(
      pgSql`SELECT system::text AS system, system_kind, system_raw
            FROM ${this.feeRates}
            ORDER BY row_id
            LIMIT 1`,
    );
    if (row === null) return undefined;
    if (row.system_kind === 'number' && row.system !== null) {
      return Number(row.system);
    }
    if (row.system_kind === 'null') return null as unknown as number;
    if (row.system_kind === 'text' && row.system_raw !== null) {
      return row.system_raw as unknown as number;
    }
    return undefined;
  }

  async countShops(filter: Record<string, unknown>): Promise<number> {
    const where = compileShopWhere(filter);
    const row = await this.db.queryOne<{ total: string | number }>(
      pgSql`SELECT COUNT(*)::int AS total FROM ${this.shops} ${where}`,
    );
    return Number(row?.total ?? 0);
  }

  async findShops(
    filter: Record<string, unknown>,
    projection: string,
    sort: Record<string, 1 | -1>,
    skip: number | undefined,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    const where = compileShopWhere(filter);
    const orderBy = compileSort(sort, SHOP_SORT_COLUMN);
    const offsetClause =
      skip !== undefined && skip > 0 ? pgSql`OFFSET ${skip}` : pgSql``;
    const limitClause = limit > 0 ? pgSql`LIMIT ${limit}` : pgSql``;
    const rows = await this.db.query<ShopSqlRow>(
      pgSql`SELECT ${SHOP_SELECT}
            FROM ${this.shops}
            ${where}
            ${orderBy}
            ${limitClause}
            ${offsetClause}`,
    );
    return rows.map((row) => projectRow(decodeShopRow(row), projection));
  }

  async findShopsUnpaged(
    filter: Record<string, unknown>,
    projection: string,
  ): Promise<Record<string, unknown>[]> {
    const where = compileShopWhere(filter);
    const rows = await this.db.query<ShopSqlRow>(
      pgSql`SELECT ${SHOP_SELECT}
            FROM ${this.shops}
            ${where}
            ORDER BY id ASC`,
    );
    return rows.map((row) => projectRow(decodeShopRow(row), projection));
  }

  async countCampaigns(filter: Record<string, unknown>): Promise<number> {
    const where = compileCampaignWhere(filter);
    const row = await this.db.queryOne<{ total: string | number }>(
      pgSql`SELECT COUNT(*)::int AS total FROM ${this.campaigns} ${where}`,
    );
    return Number(row?.total ?? 0);
  }

  async findCampaigns(
    filter: Record<string, unknown>,
    projection: string,
    sort: Record<string, 1 | -1>,
    skip: number,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    const where = compileCampaignWhere(filter);
    const orderBy = compileSort(sort, CAMPAIGN_SORT_COLUMN);
    const offsetClause = skip > 0 ? pgSql`OFFSET ${skip}` : pgSql``;
    const limitClause = limit > 0 ? pgSql`LIMIT ${limit}` : pgSql``;
    const rows = await this.db.query<CampaignSqlRow>(
      pgSql`SELECT ${CAMPAIGN_SELECT}
            FROM ${this.campaigns}
            ${where}
            ${orderBy}
            ${limitClause}
            ${offsetClause}`,
    );
    return rows.map((row) => projectRow(decodeCampaignRow(row), projection));
  }

  async upsertShop(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    upsert: boolean,
  ): Promise<void> {
    const now = new Date();
    const setFields = extractSetFields(update);
    const where = compileShopWhere(filter);
    const updateAssigns = buildShopAssignments(setFields, now);
    const updated = await this.db.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.shops}
            SET ${updateAssigns}
            ${where}
            RETURNING id`,
    );
    if (updated !== null || !upsert) return;

    const merged = mergeInsertDoc(filter, setFields);
    const id = normalizeObjectIdOrNew(merged._id);
    const encoded = encodeShopInsert(id, merged, now);
    await this.db.execute(
      pgSql`INSERT INTO ${this.shops} (
              id, source, shop_id, shop_id_kind, marketplace, shop_name, shop_type,
              shop_link, shop_image, shop_banner, parent_offer_name,
              offer_id, offer_id_kind, country,
              cashback_rate, cashback_rate_text, cashback_rate_kind,
              commission_rate_raw, period_start, period_end, period_end_kind,
              tracking_link, category_key, category_key_kind, source_hash,
              synced_at, synced_at_kind, active, active_text, active_kind,
              created_at, updated_at
            ) VALUES (
              ${encoded.id},
              ${encoded.source},
              ${encoded.shop_id},
              ${encoded.shop_id_kind},
              ${encoded.marketplace},
              ${encoded.shop_name},
              ${encoded.shop_type},
              ${encoded.shop_link},
              ${encoded.shop_image},
              ${encoded.shop_banner}::text[],
              ${encoded.parent_offer_name},
              ${encoded.offer_id},
              ${encoded.offer_id_kind},
              ${encoded.country},
              ${encoded.cashback_rate}::numeric,
              ${encoded.cashback_rate_text},
              ${encoded.cashback_rate_kind},
              ${encoded.commission_rate_raw},
              ${encoded.period_start}::timestamptz,
              ${encoded.period_end}::timestamptz,
              ${encoded.period_end_kind},
              ${encoded.tracking_link},
              ${encoded.category_key},
              ${encoded.category_key_kind},
              ${encoded.source_hash},
              ${encoded.synced_at}::timestamptz,
              ${encoded.synced_at_kind},
              ${encoded.active},
              ${encoded.active_text},
              ${encoded.active_kind},
              ${encoded.created_at}::timestamptz,
              ${encoded.updated_at}::timestamptz
            )
            ON CONFLICT (source, shop_id, shop_id_kind)
            DO UPDATE SET ${buildShopConflictAssignments(setFields, now)}`,
    );
  }

  async softDeleteShops(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<number> {
    const now = new Date();
    const setFields = extractSetFields(update);
    const where = compileShopWhere(filter);
    const assigns = buildShopAssignments(setFields, now);
    return this.db.execute(
      pgSql`UPDATE ${this.shops}
            SET ${assigns}
            ${where}`,
    );
  }

  async upsertCampaign(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    upsert: boolean,
  ): Promise<void> {
    const now = new Date();
    const setFields = extractSetFields(update);
    const where = compileCampaignWhere(filter);
    const updateAssigns = buildCampaignAssignments(setFields, now);
    const updated = await this.db.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.campaigns}
            SET ${updateAssigns}
            ${where}
            RETURNING id`,
    );
    if (updated !== null || !upsert) return;

    const merged = mergeInsertDoc(filter, setFields);
    const id = normalizeObjectIdOrNew(merged._id);
    const encoded = encodeCampaignInsert(id, merged, now);
    await this.db.execute(
      pgSql`INSERT INTO ${this.campaigns} (
              id, source, campaign_banner_id, offer_id_numeric, merchant_id,
              offer_name, campaign_name, description, voucher_code,
              date_start, date_start_kind, date_end, date_end_kind,
              banner_image_url, tracking_link, category_key, category_key_kind,
              with_banner, offer_id, offer_id_kind, country, source_hash,
              synced_at, active, created_at, updated_at
            ) VALUES (
              ${encoded.id},
              ${encoded.source},
              ${encoded.campaign_banner_id}::bigint,
              ${encoded.offer_id_numeric}::bigint,
              ${encoded.merchant_id}::bigint,
              ${encoded.offer_name},
              ${encoded.campaign_name},
              ${encoded.description},
              ${encoded.voucher_code},
              ${encoded.date_start}::timestamptz,
              ${encoded.date_start_kind},
              ${encoded.date_end}::timestamptz,
              ${encoded.date_end_kind},
              ${encoded.banner_image_url},
              ${encoded.tracking_link},
              ${encoded.category_key},
              ${encoded.category_key_kind},
              ${encoded.with_banner},
              ${encoded.offer_id},
              ${encoded.offer_id_kind},
              ${encoded.country},
              ${encoded.source_hash},
              ${encoded.synced_at}::timestamptz,
              ${encoded.active},
              ${encoded.created_at}::timestamptz,
              ${encoded.updated_at}::timestamptz
            )
            ON CONFLICT (source, campaign_banner_id)
            DO UPDATE SET ${buildCampaignConflictAssignments(setFields, now)}`,
    );
  }

  async softDeleteCampaigns(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<number> {
    const now = new Date();
    const setFields = extractSetFields(update);
    const where = compileCampaignWhere(filter);
    const assigns = buildCampaignAssignments(setFields, now);
    return this.db.execute(
      pgSql`UPDATE ${this.campaigns}
            SET ${assigns}
            ${where}`,
    );
  }

  async resolveOfferObjectId(
    filter: Record<string, unknown>,
  ): Promise<string | null> {
    const where = compileOfferWhere(filter);
    const row = await this.db.queryOne<{ id: string }>(
      pgSql`SELECT id FROM ${this.offers} ${where} LIMIT 1`,
    );
    return row?.id ?? null;
  }
}

const SHOP_SORT_COLUMN: Readonly<Record<string, string>> = {
  _id: 'id',
  cashbackRate: 'cashback_rate',
  syncedAt: 'synced_at',
  periodEnd: 'period_end',
  shopId: 'shop_id',
  shopName: 'shop_name',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
};

const CAMPAIGN_SORT_COLUMN: Readonly<Record<string, string>> = {
  _id: 'id',
  dateEnd: 'date_end',
  dateStart: 'date_start',
  syncedAt: 'synced_at',
  campaignBannerId: 'campaign_banner_id',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
};

function compileSort(
  sort: Record<string, 1 | -1>,
  columns: Readonly<Record<string, string>>,
): PgSqlFragment {
  const parts: PgSqlFragment[] = [];
  for (const [key, dir] of Object.entries(sort)) {
    const col = columns[key];
    if (!col) {
      throw new Error(`Unsupported sort field: ${key}`);
    }
    const clause =
      dir === -1
        ? pgSql`${pgRaw(`${col} DESC NULLS LAST`)}`
        : pgSql`${pgRaw(`${col} ASC NULLS FIRST`)}`;
    parts.push(clause);
  }
  if (parts.length === 0) return pgSql``;
  return pgSql`ORDER BY ${pgJoin(parts, ', ')}`;
}

function compileShopWhere(filter: Record<string, unknown>): PgSqlFragment {
  const expr = compileFilterNode(filter, compileShopFieldPredicate);
  return expr === null ? pgSql`` : pgSql`WHERE ${expr}`;
}

function compileCampaignWhere(filter: Record<string, unknown>): PgSqlFragment {
  const expr = compileFilterNode(filter, compileCampaignFieldPredicate);
  return expr === null ? pgSql`` : pgSql`WHERE ${expr}`;
}

function compileOfferWhere(filter: Record<string, unknown>): PgSqlFragment {
  const expr = compileFilterNode(filter, compileOfferFieldPredicate);
  return expr === null ? pgSql`` : pgSql`WHERE ${expr}`;
}

function compileFilterNode(
  filter: Record<string, unknown>,
  compileField: (key: string, value: unknown) => PgSqlFragment,
): PgSqlFragment | null {
  const clauses: PgSqlFragment[] = [];
  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined) continue;
    if (key === '$or') {
      if (!Array.isArray(value) || value.length === 0) {
        clauses.push(pgSql`FALSE`);
        continue;
      }
      const branches = value.map((branch) => {
        const compiled = compileFilterNode(
          branch as Record<string, unknown>,
          compileField,
        );
        return compiled === null ? pgSql`TRUE` : pgSql`(${compiled})`;
      });
      clauses.push(pgSql`(${pgJoin(branches, ' OR ')})`);
      continue;
    }
    if (key === '$and') {
      if (!Array.isArray(value) || value.length === 0) continue;
      const branches = value
        .map((branch) =>
          compileFilterNode(branch as Record<string, unknown>, compileField),
        )
        .filter((branch): branch is PgSqlFragment => branch !== null);
      if (branches.length > 0) {
        clauses.push(pgSql`(${pgJoin(branches, ' AND ')})`);
      }
      continue;
    }
    if (key.startsWith('$')) {
      throw new Error(`Unsupported filter operator: ${key}`);
    }
    clauses.push(compileField(key, value));
  }
  if (clauses.length === 0) return null;
  if (clauses.length === 1) return clauses[0];
  return pgJoin(clauses, ' AND ');
}

function compileRegexPredicate(column: string, regex: RegExp): PgSqlFragment {
  const col = pgRaw(column);
  return regex.ignoreCase
    ? pgSql`${col} ~* ${regex.source}`
    : pgSql`${col} ~ ${regex.source}`;
}

function compileTextFieldPredicate(
  column: string,
  expected: unknown,
): PgSqlFragment {
  const col = pgRaw(column);
  if (expected === null) return pgSql`${col} IS NULL`;
  if (expected instanceof RegExp)
    return compileRegexPredicate(column, expected);
  if (typeof expected === 'string') return pgSql`${col} = ${expected}`;
  if (isOperatorObject(expected)) {
    return compileScalarOperators(column, expected, 'text');
  }
  throw new Error(`Unsupported predicate for ${column}`);
}

function compileMarkerTextFieldPredicate(
  column: string,
  kindColumn: string,
  expected: unknown,
): PgSqlFragment {
  const col = pgRaw(column);
  const kindCol = pgRaw(kindColumn);
  if (expected === null) {
    return pgSql`(${kindCol} IS NULL OR ${kindCol} = 'null')`;
  }
  if (expected instanceof RegExp) {
    return pgSql`(${kindCol} = 'string' AND ${compileRegexPredicate(column, expected)})`;
  }
  if (typeof expected === 'string') {
    return pgSql`(${kindCol} = 'string' AND ${col} = ${expected})`;
  }
  if (isOperatorObject(expected)) {
    const parts: PgSqlFragment[] = [];
    for (const [op, operand] of Object.entries(expected)) {
      if (op === '$exists') {
        parts.push(
          operand ? pgSql`${kindCol} IS NOT NULL` : pgSql`${kindCol} IS NULL`,
        );
      } else if (op === '$eq') {
        parts.push(
          compileMarkerTextFieldPredicate(column, kindColumn, operand),
        );
      } else {
        throw new Error(`Unsupported operator ${op} on ${column}`);
      }
    }
    return parts.length === 0 ? pgSql`TRUE` : pgJoin(parts, ' AND ');
  }
  throw new Error(`Unsupported predicate for ${column}`);
}

function compileObjectIdMarkerPredicate(
  column: string,
  kindColumn: string,
  expected: unknown,
): PgSqlFragment {
  const col = pgRaw(column);
  const kindCol = pgRaw(kindColumn);
  if (expected === null) {
    return pgSql`(${kindCol} IS NULL OR ${kindCol} = 'null')`;
  }
  const hex = tryExtractObjectIdHex(expected);
  if (hex !== null) {
    return pgSql`(${kindCol} = 'objectid' AND ${col} = ${hex})`;
  }
  if (isOperatorObject(expected)) {
    const parts: PgSqlFragment[] = [];
    for (const [op, operand] of Object.entries(expected)) {
      if (op === '$exists') {
        parts.push(
          operand ? pgSql`${kindCol} IS NOT NULL` : pgSql`${kindCol} IS NULL`,
        );
      } else if (op === '$eq') {
        parts.push(compileObjectIdMarkerPredicate(column, kindColumn, operand));
      } else {
        throw new Error(`Unsupported operator ${op} on ${column}`);
      }
    }
    return parts.length === 0 ? pgSql`TRUE` : pgJoin(parts, ' AND ');
  }
  return pgSql`FALSE`;
}

function compileDateMarkerPredicate(
  column: string,
  kindColumn: string,
  expected: unknown,
): PgSqlFragment {
  const col = pgRaw(column);
  const kindCol = pgRaw(kindColumn);
  if (expected === null) {
    return pgSql`(${kindCol} IS NULL OR ${kindCol} = 'null')`;
  }
  if (expected instanceof Date) {
    return pgSql`(${kindCol} = 'instant' AND ${col} = ${expected.toISOString()}::timestamptz)`;
  }
  if (isOperatorObject(expected)) {
    const parts: PgSqlFragment[] = [];
    for (const [op, operand] of Object.entries(expected)) {
      if (op === '$exists') {
        parts.push(
          operand ? pgSql`${kindCol} IS NOT NULL` : pgSql`${kindCol} IS NULL`,
        );
      } else if (op === '$gte' && operand instanceof Date) {
        parts.push(
          pgSql`(${kindCol} = 'instant' AND ${col} >= ${operand.toISOString()}::timestamptz)`,
        );
      } else if (op === '$gt' && operand instanceof Date) {
        parts.push(
          pgSql`(${kindCol} = 'instant' AND ${col} > ${operand.toISOString()}::timestamptz)`,
        );
      } else if (op === '$lte' && operand instanceof Date) {
        parts.push(
          pgSql`(${kindCol} = 'instant' AND ${col} <= ${operand.toISOString()}::timestamptz)`,
        );
      } else if (op === '$lt' && operand instanceof Date) {
        parts.push(
          pgSql`(${kindCol} = 'instant' AND ${col} < ${operand.toISOString()}::timestamptz)`,
        );
      } else {
        throw new Error(`Unsupported date operator ${op} on ${column}`);
      }
    }
    return parts.length === 0 ? pgSql`TRUE` : pgJoin(parts, ' AND ');
  }
  throw new Error(`Unsupported predicate for ${column}`);
}

function compileShopIdPredicate(expected: unknown): PgSqlFragment {
  if (expected === null) {
    return pgSql`shop_id_kind IS NULL`;
  }
  if (typeof expected === 'number') {
    if (!Number.isInteger(expected)) return pgSql`FALSE`;
    return pgSql`(shop_id_kind = 'number' AND shop_id = ${String(expected)})`;
  }
  if (typeof expected === 'string') {
    return pgSql`(shop_id_kind = 'string' AND shop_id = ${expected})`;
  }
  if (isOperatorObject(expected)) {
    const parts: PgSqlFragment[] = [];
    for (const [op, operand] of Object.entries(expected)) {
      if (op === '$in') {
        if (!Array.isArray(operand) || operand.length === 0) {
          parts.push(pgSql`FALSE`);
          continue;
        }
        const nums = operand
          .filter(
            (v): v is number => typeof v === 'number' && Number.isInteger(v),
          )
          .map((v) => String(v));
        const strs = operand.filter((v): v is string => typeof v === 'string');
        const arms: PgSqlFragment[] = [];
        if (nums.length > 0) {
          arms.push(
            pgSql`(shop_id_kind = 'number' AND shop_id = ANY(${nums}::text[]))`,
          );
        }
        if (strs.length > 0) {
          arms.push(
            pgSql`(shop_id_kind = 'string' AND shop_id = ANY(${strs}::text[]))`,
          );
        }
        parts.push(
          arms.length === 0 ? pgSql`FALSE` : pgSql`(${pgJoin(arms, ' OR ')})`,
        );
      } else if (op === '$nin') {
        if (!Array.isArray(operand) || operand.length === 0) {
          parts.push(pgSql`TRUE`);
          continue;
        }
        const nums = operand
          .filter(
            (v): v is number => typeof v === 'number' && Number.isInteger(v),
          )
          .map((v) => String(v));
        const strs = operand.filter((v): v is string => typeof v === 'string');
        if (nums.length > 0) {
          parts.push(
            pgSql`(shop_id_kind IS DISTINCT FROM 'number' OR NOT (shop_id = ANY(${nums}::text[])))`,
          );
        }
        if (strs.length > 0) {
          parts.push(
            pgSql`(shop_id_kind IS DISTINCT FROM 'string' OR NOT (shop_id = ANY(${strs}::text[])))`,
          );
        }
      } else {
        throw new Error(`Unsupported shopId operator: ${op}`);
      }
    }
    return parts.length === 0 ? pgSql`TRUE` : pgJoin(parts, ' AND ');
  }
  throw new Error('Unsupported shopId predicate');
}

function compileShopCashbackRatePredicate(expected: unknown): PgSqlFragment {
  if (expected === null) return pgSql`cashback_rate_kind IS NULL`;
  if (typeof expected === 'number') {
    if (!Number.isFinite(expected)) return pgSql`FALSE`;
    return pgSql`(cashback_rate_kind = 'number' AND cashback_rate = ${String(expected)}::numeric)`;
  }
  if (isOperatorObject(expected)) {
    const parts: PgSqlFragment[] = [];
    for (const [op, operand] of Object.entries(expected)) {
      if (typeof operand !== 'number' || !Number.isFinite(operand)) {
        parts.push(pgSql`FALSE`);
        continue;
      }
      const val = String(operand);
      if (op === '$gte') {
        parts.push(
          pgSql`(cashback_rate_kind = 'number' AND cashback_rate >= ${val}::numeric)`,
        );
      } else if (op === '$gt') {
        parts.push(
          pgSql`(cashback_rate_kind = 'number' AND cashback_rate > ${val}::numeric)`,
        );
      } else if (op === '$lte') {
        parts.push(
          pgSql`(cashback_rate_kind = 'number' AND cashback_rate <= ${val}::numeric)`,
        );
      } else if (op === '$lt') {
        parts.push(
          pgSql`(cashback_rate_kind = 'number' AND cashback_rate < ${val}::numeric)`,
        );
      } else {
        throw new Error(`Unsupported cashbackRate operator: ${op}`);
      }
    }
    return parts.length === 0 ? pgSql`TRUE` : pgJoin(parts, ' AND ');
  }
  throw new Error('Unsupported cashbackRate predicate');
}

function compileScalarOperators(
  column: string,
  ops: Record<string, unknown>,
  kind: 'text' | 'bigint',
): PgSqlFragment {
  const col = pgRaw(column);
  const parts: PgSqlFragment[] = [];
  for (const [op, operand] of Object.entries(ops)) {
    if (op === '$exists') {
      parts.push(operand ? pgSql`${col} IS NOT NULL` : pgSql`${col} IS NULL`);
    } else if (op === '$nin') {
      if (!Array.isArray(operand) || operand.length === 0) {
        parts.push(pgSql`TRUE`);
        continue;
      }
      if (kind === 'bigint') {
        const ints = operand
          .filter(
            (v): v is number => typeof v === 'number' && Number.isInteger(v),
          )
          .map((v) => String(v));
        if (ints.length === 0) {
          parts.push(pgSql`TRUE`);
        } else {
          parts.push(
            pgSql`(${col} IS NULL OR NOT (${col} = ANY(${ints}::bigint[])))`,
          );
        }
      } else {
        const strs = operand.filter((v): v is string => typeof v === 'string');
        if (strs.length === 0) {
          parts.push(pgSql`TRUE`);
        } else {
          parts.push(
            pgSql`(${col} IS NULL OR NOT (${col} = ANY(${strs}::text[])))`,
          );
        }
      }
    } else if (op === '$in') {
      if (!Array.isArray(operand) || operand.length === 0) {
        parts.push(pgSql`FALSE`);
        continue;
      }
      if (kind === 'bigint') {
        const ints = operand
          .filter(
            (v): v is number => typeof v === 'number' && Number.isInteger(v),
          )
          .map((v) => String(v));
        parts.push(
          ints.length === 0
            ? pgSql`FALSE`
            : pgSql`${col} = ANY(${ints}::bigint[])`,
        );
      } else {
        const strs = operand.filter((v): v is string => typeof v === 'string');
        parts.push(
          strs.length === 0
            ? pgSql`FALSE`
            : pgSql`${col} = ANY(${strs}::text[])`,
        );
      }
    } else {
      throw new Error(`Unsupported operator ${op} on ${column}`);
    }
  }
  return parts.length === 0 ? pgSql`TRUE` : pgJoin(parts, ' AND ');
}

function compileShopFieldPredicate(
  key: string,
  expected: unknown,
): PgSqlFragment {
  switch (key) {
    case '_id': {
      const hex = tryExtractObjectIdHex(expected);
      return hex !== null ? pgSql`id = ${hex}` : pgSql`FALSE`;
    }
    case 'source':
      return compileTextFieldPredicate('source', expected);
    case 'marketplace':
      return compileTextFieldPredicate('marketplace', expected);
    case 'shopName':
      return compileTextFieldPredicate('shop_name', expected);
    case 'shopType':
      return compileTextFieldPredicate('shop_type', expected);
    case 'country':
      return compileTextFieldPredicate('country', expected);
    case 'shopId':
      return compileShopIdPredicate(expected);
    case 'offerId':
      return compileObjectIdMarkerPredicate(
        'offer_id',
        'offer_id_kind',
        expected,
      );
    case 'categoryKey':
      return compileMarkerTextFieldPredicate(
        'category_key',
        'category_key_kind',
        expected,
      );
    case 'cashbackRate':
      return compileShopCashbackRatePredicate(expected);
    case 'periodEnd':
      return compileDateMarkerPredicate(
        'period_end',
        'period_end_kind',
        expected,
      );
    case 'active':
      if (typeof expected === 'boolean') {
        return pgSql`(active_kind = 'bool' AND active = ${expected})`;
      }
      if (typeof expected === 'string') {
        return pgSql`(active_kind = 'string' AND active_text = ${expected})`;
      }
      if (expected === null) return pgSql`active_kind IS NULL`;
      throw new Error('Unsupported active predicate');
    default:
      throw new Error(`Unsupported InvolveShop filter field: ${key}`);
  }
}

function compileCampaignFieldPredicate(
  key: string,
  expected: unknown,
): PgSqlFragment {
  switch (key) {
    case '_id': {
      const hex = tryExtractObjectIdHex(expected);
      return hex !== null ? pgSql`id = ${hex}` : pgSql`FALSE`;
    }
    case 'source':
      return compileTextFieldPredicate('source', expected);
    case 'country':
      return compileTextFieldPredicate('country', expected);
    case 'campaignBannerId':
      if (expected === null) return pgSql`campaign_banner_id IS NULL`;
      if (typeof expected === 'number') {
        if (!Number.isInteger(expected)) return pgSql`FALSE`;
        return pgSql`campaign_banner_id = ${String(expected)}::bigint`;
      }
      if (isOperatorObject(expected)) {
        return compileScalarOperators('campaign_banner_id', expected, 'bigint');
      }
      throw new Error('Unsupported campaignBannerId predicate');
    case 'offerId':
      return compileObjectIdMarkerPredicate(
        'offer_id',
        'offer_id_kind',
        expected,
      );
    case 'categoryKey':
      return compileMarkerTextFieldPredicate(
        'category_key',
        'category_key_kind',
        expected,
      );
    case 'dateEnd':
      return compileDateMarkerPredicate('date_end', 'date_end_kind', expected);
    case 'active':
      if (typeof expected === 'boolean') return pgSql`active = ${expected}`;
      if (expected === null) return pgSql`active IS NULL`;
      throw new Error('Unsupported active predicate');
    default:
      throw new Error(`Unsupported InvolveCampaign filter field: ${key}`);
  }
}

function compileOfferFieldPredicate(
  key: string,
  expected: unknown,
): PgSqlFragment {
  switch (key) {
    case '_id': {
      const hex = tryExtractObjectIdHex(expected);
      return hex !== null ? pgSql`id = ${hex}` : pgSql`FALSE`;
    }
    case 'offer_name':
      return compileTextFieldPredicate('offer_name', expected);
    case 'offer_name_display':
      return compileTextFieldPredicate('offer_name_display', expected);
    case 'countries':
      return compileTextFieldPredicate('countries', expected);
    default:
      throw new Error(`Unsupported Offer filter field: ${key}`);
  }
}

function extractSetFields(
  update: Record<string, unknown>,
): Record<string, unknown> {
  for (const op of Object.keys(update)) {
    if (op !== '$set') {
      throw new Error(`Unsupported update operator: ${op}`);
    }
  }
  const set = update.$set;
  if (set === undefined) return {};
  if (set === null || typeof set !== 'object' || Array.isArray(set)) {
    throw new Error('$set must be a plain object');
  }
  return set as Record<string, unknown>;
}

function mergeInsertDoc(
  filter: Record<string, unknown>,
  setFields: Record<string, unknown>,
): Record<string, unknown> {
  const doc: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(filter)) {
    if (key.startsWith('$') || value === undefined) continue;
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value instanceof Date ||
      tryExtractObjectIdHex(value) !== null
    ) {
      doc[key] = value;
    }
  }
  for (const [key, value] of Object.entries(setFields)) {
    if (value !== undefined) doc[key] = value;
  }
  return doc;
}

function buildShopAssignments(
  setFields: Record<string, unknown>,
  now: Date,
): PgSqlFragment {
  const parts: PgSqlFragment[] = [];
  for (const [key, value] of Object.entries(setFields)) {
    if (value === undefined) continue;
    switch (key) {
      case 'source':
        parts.push(pgSql`source = ${asNullableString(value)}`);
        break;
      case 'shopId': {
        const enc = encodeShopId(value);
        parts.push(pgSql`shop_id = ${enc.value}, shop_id_kind = ${enc.kind}`);
        break;
      }
      case 'marketplace':
        parts.push(pgSql`marketplace = ${asNullableString(value)}`);
        break;
      case 'shopName':
        parts.push(pgSql`shop_name = ${asNullableString(value)}`);
        break;
      case 'shopType':
        parts.push(pgSql`shop_type = ${asNullableString(value)}`);
        break;
      case 'shopLink':
        parts.push(pgSql`shop_link = ${asNullableString(value)}`);
        break;
      case 'shopImage':
        parts.push(pgSql`shop_image = ${asNullableString(value)}`);
        break;
      case 'shopBanner':
        parts.push(
          pgSql`shop_banner = ${asNullableStringArray(value)}::text[]`,
        );
        break;
      case 'parentOfferName':
        parts.push(pgSql`parent_offer_name = ${asNullableString(value)}`);
        break;
      case 'offerId': {
        const enc = encodeOfferIdMarker(value);
        parts.push(pgSql`offer_id = ${enc.value}, offer_id_kind = ${enc.kind}`);
        break;
      }
      case 'country':
        parts.push(pgSql`country = ${asNullableString(value)}`);
        break;
      case 'cashbackRate': {
        const enc = encodeCashbackRate(value);
        parts.push(
          pgSql`cashback_rate = ${enc.numeric}::numeric, cashback_rate_text = ${enc.text}, cashback_rate_kind = ${enc.kind}`,
        );
        break;
      }
      case 'commissionRateRaw':
        parts.push(pgSql`commission_rate_raw = ${asNullableString(value)}`);
        break;
      case 'periodStart':
        parts.push(pgSql`period_start = ${asIsoOrNull(value)}::timestamptz`);
        break;
      case 'periodEnd': {
        const enc = encodeInstantMarker(value);
        parts.push(
          pgSql`period_end = ${enc.value}::timestamptz, period_end_kind = ${enc.kind}`,
        );
        break;
      }
      case 'trackingLink':
        parts.push(pgSql`tracking_link = ${asNullableString(value)}`);
        break;
      case 'categoryKey': {
        const enc = encodeNullableStringMarker(value);
        parts.push(
          pgSql`category_key = ${enc.value}, category_key_kind = ${enc.kind}`,
        );
        break;
      }
      case 'sourceHash':
        parts.push(pgSql`source_hash = ${asNullableString(value)}`);
        break;
      case 'syncedAt': {
        const enc = encodeInstantMarker(value);
        parts.push(
          pgSql`synced_at = ${enc.value}::timestamptz, synced_at_kind = ${enc.kind}`,
        );
        break;
      }
      case 'active': {
        const enc = encodeActive(value);
        parts.push(
          pgSql`active = ${enc.bool}, active_text = ${enc.text}, active_kind = ${enc.kind}`,
        );
        break;
      }
      default:
        throw new Error(`Unsupported InvolveShop $set field: ${key}`);
    }
  }
  parts.push(pgSql`updated_at = ${now.toISOString()}::timestamptz`);
  return pgJoin(parts, ', ');
}

function buildShopConflictAssignments(
  setFields: Record<string, unknown>,
  now: Date,
): PgSqlFragment {
  return buildShopAssignments(setFields, now);
}

function buildCampaignAssignments(
  setFields: Record<string, unknown>,
  now: Date,
): PgSqlFragment {
  const parts: PgSqlFragment[] = [];
  for (const [key, value] of Object.entries(setFields)) {
    if (value === undefined) continue;
    switch (key) {
      case 'source':
        parts.push(pgSql`source = ${asNullableString(value)}`);
        break;
      case 'campaignBannerId':
        parts.push(
          pgSql`campaign_banner_id = ${asNullableBigintString(value)}::bigint`,
        );
        break;
      case 'offerIdNumeric':
        parts.push(
          pgSql`offer_id_numeric = ${asNullableBigintString(value)}::bigint`,
        );
        break;
      case 'merchantId':
        parts.push(
          pgSql`merchant_id = ${asNullableBigintString(value)}::bigint`,
        );
        break;
      case 'offerName':
        parts.push(pgSql`offer_name = ${asNullableString(value)}`);
        break;
      case 'campaignName':
        parts.push(pgSql`campaign_name = ${asNullableString(value)}`);
        break;
      case 'description':
        parts.push(pgSql`description = ${asNullableString(value)}`);
        break;
      case 'voucherCode':
        parts.push(pgSql`voucher_code = ${asNullableString(value)}`);
        break;
      case 'dateStart': {
        const enc = encodeInstantMarker(value);
        parts.push(
          pgSql`date_start = ${enc.value}::timestamptz, date_start_kind = ${enc.kind}`,
        );
        break;
      }
      case 'dateEnd': {
        const enc = encodeInstantMarker(value);
        parts.push(
          pgSql`date_end = ${enc.value}::timestamptz, date_end_kind = ${enc.kind}`,
        );
        break;
      }
      case 'bannerImageUrl':
        parts.push(pgSql`banner_image_url = ${asNullableString(value)}`);
        break;
      case 'trackingLink':
        parts.push(pgSql`tracking_link = ${asNullableString(value)}`);
        break;
      case 'categoryKey': {
        const enc = encodeNullableStringMarker(value);
        parts.push(
          pgSql`category_key = ${enc.value}, category_key_kind = ${enc.kind}`,
        );
        break;
      }
      case 'withBanner':
        parts.push(pgSql`with_banner = ${asNullableBoolean(value)}`);
        break;
      case 'offerId': {
        const enc = encodeOfferIdMarker(value);
        parts.push(pgSql`offer_id = ${enc.value}, offer_id_kind = ${enc.kind}`);
        break;
      }
      case 'country':
        parts.push(pgSql`country = ${asNullableString(value)}`);
        break;
      case 'sourceHash':
        parts.push(pgSql`source_hash = ${asNullableString(value)}`);
        break;
      case 'syncedAt':
        parts.push(pgSql`synced_at = ${asIsoOrNull(value)}::timestamptz`);
        break;
      case 'active':
        parts.push(pgSql`active = ${asNullableBoolean(value)}`);
        break;
      default:
        throw new Error(`Unsupported InvolveCampaign $set field: ${key}`);
    }
  }
  parts.push(pgSql`updated_at = ${now.toISOString()}::timestamptz`);
  return pgJoin(parts, ', ');
}

function buildCampaignConflictAssignments(
  setFields: Record<string, unknown>,
  now: Date,
): PgSqlFragment {
  return buildCampaignAssignments(setFields, now);
}

function encodeShopInsert(id: string, doc: Record<string, unknown>, now: Date) {
  const shopId = encodeShopId(doc.shopId);
  const offerId = encodeOfferIdMarker(doc.offerId);
  const cashbackRate = encodeCashbackRate(doc.cashbackRate);
  const periodEnd = encodeInstantMarker(doc.periodEnd);
  const categoryKey = encodeNullableStringMarker(doc.categoryKey);
  const syncedAt = encodeInstantMarker(doc.syncedAt);
  const active = encodeActive(doc.active);
  const at = now.toISOString();
  return {
    id,
    source: asNullableString(doc.source),
    shop_id: shopId.value,
    shop_id_kind: shopId.kind,
    marketplace: asNullableString(doc.marketplace),
    shop_name: asNullableString(doc.shopName),
    shop_type: asNullableString(doc.shopType),
    shop_link: asNullableString(doc.shopLink),
    shop_image: asNullableString(doc.shopImage),
    shop_banner: asNullableStringArray(doc.shopBanner),
    parent_offer_name: asNullableString(doc.parentOfferName),
    offer_id: offerId.value,
    offer_id_kind: offerId.kind,
    country: asNullableString(doc.country),
    cashback_rate: cashbackRate.numeric,
    cashback_rate_text: cashbackRate.text,
    cashback_rate_kind: cashbackRate.kind,
    commission_rate_raw: asNullableString(doc.commissionRateRaw),
    period_start: asIsoOrNull(doc.periodStart),
    period_end: periodEnd.value,
    period_end_kind: periodEnd.kind,
    tracking_link: asNullableString(doc.trackingLink),
    category_key: categoryKey.value,
    category_key_kind: categoryKey.kind,
    source_hash: asNullableString(doc.sourceHash),
    synced_at: syncedAt.value,
    synced_at_kind: syncedAt.kind,
    active: active.bool,
    active_text: active.text,
    active_kind: active.kind,
    created_at: at,
    updated_at: at,
  };
}

function encodeCampaignInsert(
  id: string,
  doc: Record<string, unknown>,
  now: Date,
) {
  const dateStart = encodeInstantMarker(doc.dateStart);
  const dateEnd = encodeInstantMarker(doc.dateEnd);
  const categoryKey = encodeNullableStringMarker(doc.categoryKey);
  const offerId = encodeOfferIdMarker(doc.offerId);
  const at = now.toISOString();
  return {
    id,
    source: asNullableString(doc.source),
    campaign_banner_id: asNullableBigintString(doc.campaignBannerId),
    offer_id_numeric: asNullableBigintString(doc.offerIdNumeric),
    merchant_id: asNullableBigintString(doc.merchantId),
    offer_name: asNullableString(doc.offerName),
    campaign_name: asNullableString(doc.campaignName),
    description: asNullableString(doc.description),
    voucher_code: asNullableString(doc.voucherCode),
    date_start: dateStart.value,
    date_start_kind: dateStart.kind,
    date_end: dateEnd.value,
    date_end_kind: dateEnd.kind,
    banner_image_url: asNullableString(doc.bannerImageUrl),
    tracking_link: asNullableString(doc.trackingLink),
    category_key: categoryKey.value,
    category_key_kind: categoryKey.kind,
    with_banner: asNullableBoolean(doc.withBanner),
    offer_id: offerId.value,
    offer_id_kind: offerId.kind,
    country: asNullableString(doc.country),
    source_hash: asNullableString(doc.sourceHash),
    synced_at: asIsoOrNull(doc.syncedAt),
    active: asNullableBoolean(doc.active),
    created_at: at,
    updated_at: at,
  };
}

function decodeShopRow(row: ShopSqlRow): Record<string, unknown> {
  const out: Record<string, unknown> = { _id: row.id };
  if (row.source !== null) out.source = row.source;
  if (row.shop_id_kind === 'number' && row.shop_id !== null) {
    out.shopId = Number(row.shop_id);
  } else if (row.shop_id_kind === 'string' && row.shop_id !== null) {
    out.shopId = row.shop_id;
  }
  if (row.marketplace !== null) out.marketplace = row.marketplace;
  if (row.shop_name !== null) out.shopName = row.shop_name;
  if (row.shop_type !== null) out.shopType = row.shop_type;
  if (row.shop_link !== null) out.shopLink = row.shop_link;
  if (row.shop_image !== null) out.shopImage = row.shop_image;
  if (row.shop_banner !== null) out.shopBanner = row.shop_banner;
  if (row.parent_offer_name !== null)
    out.parentOfferName = row.parent_offer_name;
  if (row.offer_id_kind === 'null') out.offerId = null;
  else if (row.offer_id_kind === 'objectid' && row.offer_id !== null) {
    out.offerId = row.offer_id;
  }
  if (row.country !== null) out.country = row.country;
  if (row.cashback_rate_kind === 'number' && row.cashback_rate !== null) {
    out.cashbackRate = Number(row.cashback_rate);
  } else if (
    row.cashback_rate_kind === 'string' &&
    row.cashback_rate_text !== null
  ) {
    out.cashbackRate = row.cashback_rate_text;
  }
  if (row.commission_rate_raw !== null) {
    out.commissionRateRaw = row.commission_rate_raw;
  }
  if (row.period_start !== null) out.periodStart = new Date(row.period_start);
  if (row.period_end_kind === 'null') out.periodEnd = null;
  else if (row.period_end_kind === 'instant' && row.period_end !== null) {
    out.periodEnd = new Date(row.period_end);
  }
  if (row.tracking_link !== null) out.trackingLink = row.tracking_link;
  if (row.category_key_kind === 'null') out.categoryKey = null;
  else if (row.category_key_kind === 'string' && row.category_key !== null) {
    out.categoryKey = row.category_key;
  }
  if (row.source_hash !== null) out.sourceHash = row.source_hash;
  if (row.synced_at_kind === 'null') out.syncedAt = null;
  else if (row.synced_at_kind === 'instant' && row.synced_at !== null) {
    out.syncedAt = new Date(row.synced_at);
  }
  if (row.active_kind === 'bool' && row.active !== null) {
    out.active = row.active;
  } else if (row.active_kind === 'string' && row.active_text !== null) {
    out.active = row.active_text;
  }
  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
  return out;
}

function decodeCampaignRow(row: CampaignSqlRow): Record<string, unknown> {
  const out: Record<string, unknown> = { _id: row.id };
  if (row.source !== null) out.source = row.source;
  if (row.campaign_banner_id !== null) {
    out.campaignBannerId = Number(row.campaign_banner_id);
  }
  if (row.offer_id_numeric !== null) {
    out.offerIdNumeric = Number(row.offer_id_numeric);
  }
  if (row.merchant_id !== null) out.merchantId = Number(row.merchant_id);
  if (row.offer_name !== null) out.offerName = row.offer_name;
  if (row.campaign_name !== null) out.campaignName = row.campaign_name;
  if (row.description !== null) out.description = row.description;
  if (row.voucher_code !== null) out.voucherCode = row.voucher_code;
  if (row.date_start_kind === 'null') out.dateStart = null;
  else if (row.date_start_kind === 'instant' && row.date_start !== null) {
    out.dateStart = new Date(row.date_start);
  }
  if (row.date_end_kind === 'null') out.dateEnd = null;
  else if (row.date_end_kind === 'instant' && row.date_end !== null) {
    out.dateEnd = new Date(row.date_end);
  }
  if (row.banner_image_url !== null) out.bannerImageUrl = row.banner_image_url;
  if (row.tracking_link !== null) out.trackingLink = row.tracking_link;
  if (row.category_key_kind === 'null') out.categoryKey = null;
  else if (row.category_key_kind === 'string' && row.category_key !== null) {
    out.categoryKey = row.category_key;
  }
  if (row.with_banner !== null) out.withBanner = row.with_banner;
  if (row.offer_id_kind === 'null') out.offerId = null;
  else if (row.offer_id_kind === 'objectid' && row.offer_id !== null) {
    out.offerId = row.offer_id;
  }
  if (row.country !== null) out.country = row.country;
  if (row.source_hash !== null) out.sourceHash = row.source_hash;
  if (row.synced_at !== null) out.syncedAt = new Date(row.synced_at);
  if (row.active !== null) out.active = row.active;
  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
  return out;
}

function projectRow(
  row: Record<string, unknown>,
  projection: string,
): Record<string, unknown> {
  const tokens = projection.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return row;
  if (tokens.every((token) => token.startsWith('-'))) {
    const excluded = new Set(tokens.map((token) => token.slice(1)));
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
      if (!excluded.has(key)) out[key] = value;
    }
    return out;
  }
  const excluded = new Set(
    tokens.filter((t) => t.startsWith('-')).map((t) => t.slice(1)),
  );
  const included = tokens.filter((t) => !t.startsWith('-'));
  const keys = excluded.has('_id') ? included : ['_id', ...included];
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(row, key) && !excluded.has(key)) {
      out[key] = row[key];
    }
  }
  return out;
}

function isOperatorObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  if (value instanceof Date || value instanceof RegExp) return false;
  if (tryExtractObjectIdHex(value) !== null) return false;
  return Object.keys(value).some((key) => key.startsWith('$'));
}

function tryExtractObjectIdHex(value: unknown): string | null {
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    '_bsontype' in value &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    'toHexString' in value &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (value as { toHexString(): string }).toHexString().toLowerCase();
  }
  return null;
}

function normalizeObjectIdOrNew(value: unknown): string {
  const hex = tryExtractObjectIdHex(value);
  return hex ?? new Types.ObjectId().toHexString();
}

function encodeShopId(value: unknown): {
  value: string | null;
  kind: 'number' | 'string' | null;
} {
  if (value === undefined || value === null) return { value: null, kind: null };
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      throw new Error(`InvolveShop shopId must be an integer: ${value}`);
    }
    return { value: String(value), kind: 'number' };
  }
  if (typeof value === 'string') return { value, kind: 'string' };
  throw new Error('Unsupported InvolveShop shopId type');
}

function encodeOfferIdMarker(value: unknown): {
  value: string | null;
  kind: 'objectid' | 'null' | null;
} {
  if (value === undefined) return { value: null, kind: null };
  if (value === null) return { value: null, kind: 'null' };
  const hex = tryExtractObjectIdHex(value);
  if (hex === null) throw new Error('offerId must be an ObjectId');
  return { value: hex, kind: 'objectid' };
}

function encodeCashbackRate(value: unknown): {
  numeric: string | null;
  text: string | null;
  kind: 'number' | 'string' | null;
} {
  if (value === undefined || value === null) {
    return { numeric: null, text: null, kind: null };
  }
  if (typeof value === 'number') {
    return { numeric: String(value), text: null, kind: 'number' };
  }
  if (typeof value === 'string') {
    return { numeric: null, text: value, kind: 'string' };
  }
  throw new Error('Unsupported cashbackRate type');
}

function encodeInstantMarker(value: unknown): {
  value: string | null;
  kind: 'instant' | 'null' | null;
} {
  if (value === undefined) return { value: null, kind: null };
  if (value === null) return { value: null, kind: 'null' };
  if (value instanceof Date) {
    return { value: value.toISOString(), kind: 'instant' };
  }
  throw new Error('Expected Date or null');
}

function encodeNullableStringMarker(value: unknown): {
  value: string | null;
  kind: 'string' | 'null' | null;
} {
  if (value === undefined) return { value: null, kind: null };
  if (value === null) return { value: null, kind: 'null' };
  if (typeof value === 'string') return { value, kind: 'string' };
  throw new Error('Expected string or null');
}

function encodeActive(value: unknown): {
  bool: boolean | null;
  text: string | null;
  kind: 'bool' | 'string' | null;
} {
  if (value === undefined || value === null) {
    return { bool: null, text: null, kind: null };
  }
  if (typeof value === 'boolean') {
    return { bool: value, text: null, kind: 'bool' };
  }
  if (typeof value === 'string') {
    return { bool: null, text: value, kind: 'string' };
  }
  throw new Error('Unsupported active type');
}

function asNullableString(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  throw new Error('Expected string');
}

function asNullableBoolean(value: unknown): boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value;
  throw new Error('Expected boolean');
}

function asNullableBigintString(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isInteger(value)) {
    return String(value);
  }
  throw new Error('Expected integer number');
}

function asNullableStringArray(value: unknown): string[] | null {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) {
    return value;
  }
  throw new Error('Expected string array');
}

function asIsoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  throw new Error('Expected Date');
}
