import { Types } from 'mongoose';

import {
  isValidObjectIdHex,
  normalizeObjectIdHex,
  utcCol,
} from 'src/customer-billing/postgres-billing.helpers';
import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import {
  AdminBannersPort,
  type BannerFields,
  type BannerRow,
  type HomeBannerSlot,
  type PageBannerSlot,
} from './admin-banners.port';

const BANNERS_TABLE = 'banners';
const PAGE_BANNERS_TABLE = 'specific_page_banners';
const ALL_BRAND_BANNERS_TABLE = 'all_brand_banners';

const TEXT_FIELDS = [
  'start_date',
  'end_date',
  'image_1',
  'image_2',
  'image_3',
  'image_4',
  'image_5',
  'link_1',
  'link_2',
  'link_3',
  'link_4',
  'link_5',
  'link_kind_1',
  'link_kind_2',
  'link_kind_3',
  'link_kind_4',
  'link_kind_5',
  'start_date_1',
  'start_date_2',
  'start_date_3',
  'start_date_4',
  'start_date_5',
  'end_date_1',
  'end_date_2',
  'end_date_3',
  'end_date_4',
  'end_date_5',
] as const;

const BOOL_FIELDS = [
  'enabled_1',
  'enabled_2',
  'enabled_3',
  'enabled_4',
  'enabled_5',
] as const;

const ALL_SLOT_FIELDS = [...TEXT_FIELDS, ...BOOL_FIELDS] as const;

const READ_DEFAULTS: Readonly<Record<string, string>> = {
  link_1: '',
  link_2: '',
  link_3: '',
  link_4: '',
  link_5: '',
  link_kind_1: 'external',
  link_kind_2: 'external',
  link_kind_3: 'external',
  link_kind_4: 'external',
  link_kind_5: 'external',
};

const BANNER_SELECT_BASE =
  `id, market, market_kind, start_date, end_date, ` +
  `image_1, image_2, image_3, image_4, image_5, ` +
  `link_1, link_2, link_3, link_4, link_5, ` +
  `link_kind_1, link_kind_2, link_kind_3, link_kind_4, link_kind_5, ` +
  `enabled_1, enabled_2, enabled_3, enabled_4, enabled_5, ` +
  `start_date_1, start_date_2, start_date_3, start_date_4, start_date_5, ` +
  `end_date_1, end_date_2, end_date_3, end_date_4, end_date_5, ` +
  `null_fields, version, extra, ${utcCol('created_at')}, ${utcCol('updated_at')}`;

type BannerSqlRow = Record<string, unknown> & {
  id: string;
  target?: string | null;
  market: string | null;
  market_kind: string | null;
  null_fields: string[] | null;
  version: number | null;
  extra: unknown;
  created_at: string | null;
  updated_at: string | null;
};

function rowToBanner(row: BannerSqlRow, includeTarget: boolean): BannerRow {
  const nulls = new Set(row.null_fields ?? []);
  const out: Record<string, unknown> = {
    _id: row.id,
  };

  if (includeTarget && row.target !== null && row.target !== undefined) {
    out.target = row.target;
  }

  if (row.market_kind === 'null') {
    out.market = null;
  } else if (row.market_kind === 'string' && row.market !== null) {
    out.market = row.market;
  }

  for (const field of ALL_SLOT_FIELDS) {
    const val = row[field];
    if (val !== null && val !== undefined) {
      out[field] = val;
    } else if (nulls.has(field)) {
      out[field] = null;
    } else if (READ_DEFAULTS[field] !== undefined) {
      out[field] = READ_DEFAULTS[field];
    }
  }

  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
  if (row.version !== null && row.version !== undefined) {
    out.__v = Number(row.version);
  }

  if (
    row.extra !== null &&
    typeof row.extra === 'object' &&
    !Array.isArray(row.extra)
  ) {
    for (const [k, v] of Object.entries(row.extra as Record<string, unknown>)) {
      out[k] = v;
    }
  }

  return out as BannerRow;
}

function homeWhere(slot: HomeBannerSlot): PgSqlFragment {
  if (slot.by === 'market') {
    return pgSql`market_kind = 'string' AND market = ${slot.market}`;
  }
  if (slot.by === 'untagged') {
    return pgSql`market_kind IS NULL`;
  }
  if (!isValidObjectIdHex(slot.id)) {
    throw new Error(`Invalid banner ObjectId: ${slot.id}`);
  }
  return pgSql`id = ${normalizeObjectIdHex(slot.id)}`;
}

function pageWhere(slot: PageBannerSlot): PgSqlFragment {
  if (slot.by === 'market') {
    return pgSql`target = ${slot.target} AND market_kind = 'string' AND market = ${slot.market}`;
  }
  if (slot.by === 'untagged') {
    return pgSql`target = ${slot.target} AND market_kind IS NULL`;
  }
  if (!isValidObjectIdHex(slot.id)) {
    throw new Error(`Invalid page banner ObjectId: ${slot.id}`);
  }
  return pgSql`id = ${normalizeObjectIdHex(slot.id)}`;
}

function buildUpdateSets(
  fields: BannerFields,
  nowIso: string,
  allowTarget: boolean,
): {
  sets: PgSqlFragment[];
  nullSetFields: string[];
  clearedNullFields: string[];
} {
  const input = fields as Record<string, unknown>;
  const sets: PgSqlFragment[] = [pgSql`updated_at = ${nowIso}::timestamptz`];
  const nullSetFields: string[] = [];
  const clearedNullFields: string[] = [];

  if (
    allowTarget &&
    Object.prototype.hasOwnProperty.call(input, 'target') &&
    input.target !== undefined
  ) {
    sets.push(pgSql`target = ${String(input.target)}`);
  }

  if (
    Object.prototype.hasOwnProperty.call(input, 'market') &&
    input.market !== undefined
  ) {
    if (input.market === null) {
      sets.push(pgSql`market = NULL, market_kind = 'null'`);
    } else {
      sets.push(
        pgSql`market = ${String(input.market)}, market_kind = 'string'`,
      );
    }
  }

  for (const field of TEXT_FIELDS) {
    if (
      !Object.prototype.hasOwnProperty.call(input, field) ||
      input[field] === undefined
    ) {
      continue;
    }
    const col = pgRaw(field);
    if (input[field] === null) {
      sets.push(pgSql`${col} = NULL`);
      nullSetFields.push(field);
    } else {
      sets.push(pgSql`${col} = ${String(input[field])}`);
      clearedNullFields.push(field);
    }
  }

  for (const field of BOOL_FIELDS) {
    if (
      !Object.prototype.hasOwnProperty.call(input, field) ||
      input[field] === undefined
    ) {
      continue;
    }
    const col = pgRaw(field);
    if (input[field] === null) {
      sets.push(pgSql`${col} = NULL`);
      nullSetFields.push(field);
    } else {
      sets.push(pgSql`${col} = ${Boolean(input[field])}`);
      clearedNullFields.push(field);
    }
  }

  return { sets, nullSetFields, clearedNullFields };
}

function mergeNullFieldsExpr(
  nullSetFields: readonly string[],
  clearedNullFields: readonly string[],
): PgSqlFragment | null {
  if (nullSetFields.length === 0 && clearedNullFields.length === 0) return null;
  const toRemove = [...nullSetFields, ...clearedNullFields];
  return pgSql`null_fields = NULLIF(
    (
      SELECT COALESCE(array_agg(v), ARRAY[]::text[])
      FROM unnest(
        COALESCE(null_fields, ARRAY[]::text[]) || ${[...nullSetFields]}::text[]
      ) AS v
      WHERE NOT (v = ANY(${toRemove}::text[])) OR v = ANY(${[...nullSetFields]}::text[])
    ),
    ARRAY[]::text[]
  )`;
}

/**
 * Direct-pg PostgreSQL adapter for {@link AdminBannersPort}
 * backed by `banners`, `specific_page_banners`, and `all_brand_banners` (`0020` + `0043`).
 */
export class PostgresAdminBannersAdapter extends AdminBannersPort {
  private readonly db: PgPoolExecutor;
  private readonly homeTable: PgRawSql;
  private readonly pageTable: PgRawSql;
  private readonly legacyTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgPoolExecutor(connection);
    this.homeTable = pgTable(BANNERS_TABLE, schema);
    this.pageTable = pgTable(PAGE_BANNERS_TABLE, schema);
    this.legacyTable = pgTable(ALL_BRAND_BANNERS_TABLE, schema);
  }

  async homeBanner(slot: HomeBannerSlot): Promise<BannerRow | null> {
    const where = homeWhere(slot);
    const cols = pgRaw(BANNER_SELECT_BASE);
    const row = await this.db.queryOne<BannerSqlRow>(
      pgSql`SELECT ${cols}
            FROM ${this.homeTable}
            WHERE ${where}
            ORDER BY seq ASC NULLS LAST, id ASC
            LIMIT 1`,
    );
    return row ? rowToBanner(row, false) : null;
  }

  async writeHomeBanner(
    slot: HomeBannerSlot,
    fields: BannerFields,
  ): Promise<void> {
    const where = homeWhere(slot);
    const nowIso = new Date().toISOString();

    const existing = await this.db.queryOne<{ id: string }>(
      pgSql`SELECT id
            FROM ${this.homeTable}
            WHERE ${where}
            ORDER BY seq ASC NULLS LAST, id ASC
            LIMIT 1`,
    );

    if (existing !== null) {
      const { sets, nullSetFields, clearedNullFields } = buildUpdateSets(
        fields,
        nowIso,
        false,
      );
      const nullExpr = mergeNullFieldsExpr(nullSetFields, clearedNullFields);
      if (nullExpr) sets.push(nullExpr);
      await this.db.execute(
        pgSql`UPDATE ${this.homeTable}
              SET ${pgJoin(sets, ', ')}
              WHERE id = ${existing.id}`,
      );
      return;
    }

    await this.insertBannerRow(this.homeTable, slot, fields, nowIso, false);
  }

  async pageBanner(slot: PageBannerSlot): Promise<BannerRow | null> {
    const where = pageWhere(slot);
    const cols = pgRaw(`target, ${BANNER_SELECT_BASE}`);
    const row = await this.db.queryOne<BannerSqlRow>(
      pgSql`SELECT ${cols}
            FROM ${this.pageTable}
            WHERE ${where}
            ORDER BY seq ASC NULLS LAST, id ASC
            LIMIT 1`,
    );
    return row ? rowToBanner(row, true) : null;
  }

  async writePageBanner(
    slot: PageBannerSlot,
    fields: BannerFields,
  ): Promise<void> {
    const where = pageWhere(slot);
    const nowIso = new Date().toISOString();

    const existing = await this.db.queryOne<{ id: string }>(
      pgSql`SELECT id
            FROM ${this.pageTable}
            WHERE ${where}
            ORDER BY seq ASC NULLS LAST, id ASC
            LIMIT 1`,
    );

    if (existing !== null) {
      const { sets, nullSetFields, clearedNullFields } = buildUpdateSets(
        fields,
        nowIso,
        true,
      );
      const nullExpr = mergeNullFieldsExpr(nullSetFields, clearedNullFields);
      if (nullExpr) sets.push(nullExpr);
      await this.db.execute(
        pgSql`UPDATE ${this.pageTable}
              SET ${pgJoin(sets, ', ')}
              WHERE id = ${existing.id}`,
      );
      return;
    }

    await this.insertBannerRow(this.pageTable, slot, fields, nowIso, true);
  }

  async legacyAllBrandBanner(): Promise<BannerRow | null> {
    const cols = pgRaw(BANNER_SELECT_BASE);
    const row = await this.db.queryOne<BannerSqlRow>(
      pgSql`SELECT ${cols}
            FROM ${this.legacyTable}
            ORDER BY seq ASC NULLS LAST, id ASC
            LIMIT 1`,
    );
    return row ? rowToBanner(row, false) : null;
  }

  private async insertBannerRow(
    table: PgRawSql,
    slot: HomeBannerSlot | PageBannerSlot,
    fields: BannerFields,
    nowIso: string,
    includeTarget: boolean,
  ): Promise<void> {
    const input = fields as Record<string, unknown>;
    const id =
      slot.by === 'id'
        ? normalizeObjectIdHex(slot.id)
        : new Types.ObjectId().toHexString();

    let market: string | null = null;
    let marketKind: string | null = null;
    if (
      Object.prototype.hasOwnProperty.call(input, 'market') &&
      input.market !== undefined
    ) {
      if (input.market === null) {
        marketKind = 'null';
      } else {
        market = String(input.market);
        marketKind = 'string';
      }
    } else if (slot.by === 'market') {
      market = slot.market;
      marketKind = 'string';
    }

    const columns: PgRawSql[] = [
      pgRaw('id'),
      pgRaw('market'),
      pgRaw('market_kind'),
      pgRaw('created_at'),
      pgRaw('updated_at'),
    ];
    const values: PgSqlFragment[] = [
      pgSql`${id}`,
      pgSql`${market}`,
      pgSql`${marketKind}`,
      pgSql`${nowIso}::timestamptz`,
      pgSql`${nowIso}::timestamptz`,
    ];

    if (includeTarget) {
      const targetValue =
        Object.prototype.hasOwnProperty.call(input, 'target') &&
        input.target !== undefined
          ? String(input.target)
          : slot.by !== 'id'
            ? (slot as { target: string }).target
            : '';
      columns.push(pgRaw('target'));
      values.push(pgSql`${targetValue}`);
    }

    const nullFields: string[] = [];
    for (const field of TEXT_FIELDS) {
      if (
        Object.prototype.hasOwnProperty.call(input, field) &&
        input[field] !== undefined
      ) {
        columns.push(pgRaw(field));
        if (input[field] === null) {
          values.push(pgSql`NULL`);
          nullFields.push(field);
        } else {
          values.push(pgSql`${String(input[field])}`);
        }
      } else if (READ_DEFAULTS[field] !== undefined) {
        columns.push(pgRaw(field));
        values.push(pgSql`${READ_DEFAULTS[field]}`);
      }
    }

    for (const field of BOOL_FIELDS) {
      if (
        Object.prototype.hasOwnProperty.call(input, field) &&
        input[field] !== undefined
      ) {
        columns.push(pgRaw(field));
        if (input[field] === null) {
          values.push(pgSql`NULL`);
          nullFields.push(field);
        } else {
          values.push(pgSql`${Boolean(input[field])}`);
        }
      }
    }

    if (nullFields.length > 0) {
      columns.push(pgRaw('null_fields'));
      values.push(pgSql`${nullFields}::text[]`);
    }

    const columnFragments = columns.map((col) => pgSql`${col}`);
    await this.db.execute(
      pgSql`INSERT INTO ${table} (${pgJoin(columnFragments, ', ')})
            VALUES (${pgJoin(values, ', ')})`,
    );
  }
}
