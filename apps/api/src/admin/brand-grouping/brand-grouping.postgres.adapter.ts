import { Types } from 'mongoose';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  fromUtcIso,
  newObjectIdHex,
  requireObjectIdHex,
  resolvePgExecutor,
  rethrowPgDuplicate,
  toIsoParam,
  utcCol,
} from '../admin-b2-pg.helpers';
import type {
  BrandGroupingBrandSnapshot,
  BrandGroupingStatus,
  BrandGroupingUndoResult,
} from './brand-grouping.schema';
import {
  BrandGroupingPort,
  type BrandCopy,
  type BrandRow,
  type BrandSlugRow,
  type GroupingActorRow,
  type GroupingLinkRow,
  type GroupingRow,
  type GroupingScope,
  type InvolveOfferRow,
  type MediaField,
  type NewBrand,
  type NewGrouping,
  type OfferFields,
  type OfferRow,
  type RouteRow,
} from './brand-grouping.port';
import {
  duplicateHeldElsewhereOf,
  involveDuplicateFilter,
  rowsSplitFromDuplicateOf,
  type InvolveDuplicateRead,
} from './involve-duplicate';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

function reviveNestedValues(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reviveNestedValues);
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'string' && ISO_DATE_RE.test(value)) {
      return new Date(value);
    }
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = reviveNestedValues(v);
  }
  return out;
}

type StoredBrandRecord = {
  id: string;
  brand_name: string | null;
  brand_slug: string | null;
  former_slugs: string[] | null;
  default_country: string | null;
  is_global: boolean | null;
  countries: string[] | null;
  logo: string | null;
  logo_asset: Record<string, unknown> | null;
  logo_circle: string | null;
  logo_circle_asset: Record<string, unknown> | null;
  banner: string | null;
  banner_asset: Record<string, unknown> | null;
  description: string | null;
  categories: string[] | null;
  shop_slug: string | null;
  shop_status: string | null;
  shop_visible: boolean | null;
  fulfillment_owner: string | null;
  support_email: string | null;
  support_url: string | null;
  return_policy: string | null;
  shipping_policy: string | null;
  disabled: boolean | null;
  route_mode: string | null;
  main_links: unknown;
  program_orders: unknown;
  switched_off: unknown;
  extra: Record<string, unknown> | null;
  created_at: string | null;
  updated_at: string | null;
};

const PG_COPIES = new WeakMap<BrandCopy, StoredBrandRecord>();

function storedBrandOf(copy: BrandCopy): StoredBrandRecord {
  const brand = PG_COPIES.get(copy);
  if (!brand) throw new TypeError('not a PostgreSQL brand copy');
  return brand;
}

type PgGroupingRow = {
  id: string;
  request_id: string;
  payload_hash: string;
  country: string;
  brand_id: string;
  brand_created: boolean;
  links: GroupingLinkRow[];
  brand_before: BrandGroupingBrandSnapshot | null;
  brand_after: BrandGroupingBrandSnapshot;
  status: BrandGroupingStatus;
  applied_by: GroupingActorRow;
  applied_at: string;
  undone_by: GroupingActorRow | null;
  undone_at: string | null;
  undo_result: BrandGroupingUndoResult | null;
  created_at: string | null;
  updated_at: string | null;
};

const GROUPING_COLUMNS = pgSql`
  id,
  request_id,
  payload_hash,
  country,
  brand_id,
  brand_created,
  links,
  brand_before,
  brand_after,
  status,
  applied_by,
  ${utcCol('applied_at')},
  undone_by,
  ${utcCol('undone_at')},
  undo_result,
  ${utcCol('created_at')},
  ${utcCol('updated_at')}
`;

function decodeGroupingRow(row: PgGroupingRow): GroupingRow {
  const out: Record<string, unknown> = {
    _id: row.id,
    request_id: row.request_id,
    payload_hash: row.payload_hash,
    country: row.country,
    brand_id: row.brand_id,
    brand_created: row.brand_created,
    links: row.links,
    brand_before:
      row.brand_before === null
        ? null
        : (reviveNestedValues(row.brand_before) as BrandGroupingBrandSnapshot),
    brand_after: reviveNestedValues(
      row.brand_after,
    ) as BrandGroupingBrandSnapshot,
    status: row.status,
    applied_by: row.applied_by,
    applied_at: fromUtcIso(row.applied_at)!,
  };
  if (row.undone_by !== null) out.undone_by = row.undone_by;
  const undoneAt = fromUtcIso(row.undone_at);
  if (undoneAt !== undefined) out.undone_at = undoneAt;
  if (row.undo_result !== null) out.undo_result = row.undo_result;
  const createdAt = fromUtcIso(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = fromUtcIso(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out as GroupingRow;
}

const PLANNER_OFFER_COLUMNS = pgSql`
  id,
  brand_id,
  offer_name,
  offer_name_display,
  source,
  disabled,
  status,
  partner_availability,
  cashback_allowed,
  commission_store,
  max_cap,
  currency,
  cap_currency,
  ${utcCol('partner_hidden_at')},
  consecutive_mint_failures,
  ${utcCol('mint_circuit_last_failure_at')},
  ${utcCol('created_at')},
  countries,
  countries_iso,
  validation_terms,
  payment_terms,
  tracking_days,
  confirm_days,
  tracking_mode,
  confirm_mode,
  tracking_period_mode,
  flow_type,
  is_global,
  categories,
  offer_display_tags,
  extra_store,
  is_platform,
  upsize_start_date,
  upsize_end_date,
  upsize_start_time,
  upsize_end_time,
  upsize_special_commission,
  upsize_max_cap,
  upsize_all_product_types,
  upsize_product_types,
  logo,
  logo_desktop,
  logo_mobile,
  logo_circle,
  banner,
  banner_mobile,
  logo_asset,
  banner_asset,
  offer_id
`;

const BRAND_COLUMNS = pgSql`
  id,
  brand_name,
  brand_slug,
  former_slugs,
  is_global,
  default_country,
  logo,
  logo_circle,
  banner,
  logo_asset,
  logo_circle_asset,
  banner_asset,
  main_links,
  program_orders,
  disabled
`;

const OFFER_DATE_COLS = new Set([
  'partner_hidden_at',
  'mint_circuit_last_failure_at',
  'created_at',
]);
const OFFER_NUM_COLS = new Set([
  'commission_store',
  'max_cap',
  'validation_terms',
  'payment_terms',
  'tracking_days',
  'confirm_days',
  'upsize_special_commission',
  'upsize_max_cap',
  'offer_id',
]);
const OFFER_JSON_DATE_COLS = new Set(['logo_asset', 'banner_asset']);

function decodeOfferRow(
  row: Record<string, unknown>,
  fields: OfferFields,
): OfferRow {
  if (fields === 'markets') {
    const out: Record<string, unknown> = { _id: row.id };
    if (row.countries !== null && row.countries !== undefined) {
      out.countries = row.countries;
    }
    if (row.countries_iso !== null && row.countries_iso !== undefined) {
      out.countries_iso = row.countries_iso;
    }
    return out as OfferRow;
  }

  const out: Record<string, unknown> = { _id: row.id };
  for (const [col, val] of Object.entries(row)) {
    if (col === 'id' || val === null || val === undefined) continue;
    if (OFFER_DATE_COLS.has(col)) {
      const targetKey = col === 'created_at' ? 'createdAt' : col;
      out[targetKey] = fromUtcIso(val);
    } else if (OFFER_NUM_COLS.has(col)) {
      out[col] = Number(val);
    } else if (OFFER_JSON_DATE_COLS.has(col)) {
      out[col] = reviveNestedValues(val);
    } else {
      out[col] = val;
    }
  }
  return out as OfferRow;
}

function decodeBrandRow(row: Record<string, unknown>): BrandRow {
  const out: Record<string, unknown> = { _id: row.id };
  for (const [col, val] of Object.entries(row)) {
    if (col === 'id' || val === null || val === undefined) continue;
    if (
      col === 'logo_asset' ||
      col === 'logo_circle_asset' ||
      col === 'banner_asset'
    ) {
      out[col] = reviveNestedValues(val);
    } else {
      out[col] = val;
    }
  }
  return out as BrandRow;
}

function extractInvolveCampaignIds(rows: readonly InvolveOfferRow[]): number[] {
  const filter = involveDuplicateFilter(rows);
  if (!filter) return [];
  const offerIdClause = filter.offer_id as { $in?: number[] } | undefined;
  return offerIdClause?.$in ?? [];
}

/**
 * `BrandGroupingPort` on PostgreSQL (`brand_groupings` migration `0052`,
 * `brands` + `brand_routes` migration `0032` + `0043`, `offers` `0033`).
 */
export class PostgresBrandGroupingAdapter extends BrandGroupingPort {
  private readonly connection: PgConnection;
  private readonly executor: PgQueryExecutor;
  private readonly offersTable: ReturnType<typeof pgTable>;
  private readonly brandsTable: ReturnType<typeof pgTable>;
  private readonly groupingsTable: ReturnType<typeof pgTable>;
  private readonly routesTable: ReturnType<typeof pgTable>;
  private readonly wrapExecutor: (exec: PgQueryExecutor) => PgQueryExecutor;

  constructor(
    connection: PgConnection,
    schema = 'public',
    wrapExecutor: (exec: PgQueryExecutor) => PgQueryExecutor = (exec) => exec,
  ) {
    super();
    this.connection = connection;
    this.wrapExecutor = wrapExecutor;
    this.executor = wrapExecutor(toPgExecutor(connection));
    this.offersTable = pgTable('offers', schema);
    this.brandsTable = pgTable('brands', schema);
    this.groupingsTable = pgTable('brand_groupings', schema);
    this.routesTable = pgTable('brand_routes', schema);
  }

  private exec(tx: TransactionToken | null): PgQueryExecutor {
    return this.wrapExecutor(resolvePgExecutor(this.connection, tx));
  }

  // ---------------------------------------------------------------------
  // Reads outside a transaction
  // ---------------------------------------------------------------------

  async findGroupingByRequest(requestId: string): Promise<GroupingRow | null> {
    const row = await this.executor.queryOne<PgGroupingRow>(pgSql`
      SELECT ${GROUPING_COLUMNS}
      FROM ${this.groupingsTable}
      WHERE request_id = ${requestId}
      LIMIT 1
    `);
    return row ? decodeGroupingRow(row) : null;
  }

  async findGrouping(groupingId: string): Promise<GroupingRow | null> {
    const hex = requireObjectIdHex(groupingId, 'BrandGrouping._id');
    const row = await this.executor.queryOne<PgGroupingRow>(pgSql`
      SELECT ${GROUPING_COLUMNS}
      FROM ${this.groupingsTable}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row ? decodeGroupingRow(row) : null;
  }

  async listGroupings(
    scope: GroupingScope,
    limit: number,
  ): Promise<GroupingRow[]> {
    let whereFrag: PgSqlFragment = pgSql`TRUE`;
    if (scope.by === 'market') {
      whereFrag = pgSql`country = ${scope.market}`;
    } else if (scope.by === 'markets') {
      const markets = [...scope.markets];
      whereFrag = pgSql`country = ANY(${markets}::text[])`;
    }
    const rows = await this.executor.query<PgGroupingRow>(pgSql`
      SELECT ${GROUPING_COLUMNS}
      FROM ${this.groupingsTable}
      WHERE ${whereFrag}
      ORDER BY applied_at DESC
      LIMIT ${limit}
    `);
    return rows.map(decodeGroupingRow);
  }

  async offersByIds(
    offerIds: readonly string[],
    fields: OfferFields,
  ): Promise<OfferRow[]> {
    const ids = offerIds.map((id) => requireObjectIdHex(id, 'Offer._id'));
    const cols =
      fields === 'planner'
        ? PLANNER_OFFER_COLUMNS
        : pgSql`id, countries, countries_iso`;
    const rows = await this.executor.query<Record<string, unknown>>(pgSql`
      SELECT ${cols}
      FROM ${this.offersTable}
      WHERE id = ANY(${ids}::text[])
    `);
    return rows.map((row) => decodeOfferRow(row, fields));
  }

  async offersOfBrand(
    brandId: string,
    fields: OfferFields,
  ): Promise<OfferRow[]> {
    const hex = requireObjectIdHex(brandId, 'Brand._id');
    const cols =
      fields === 'planner'
        ? PLANNER_OFFER_COLUMNS
        : pgSql`id, countries, countries_iso`;
    const rows = await this.executor.query<Record<string, unknown>>(pgSql`
      SELECT ${cols}
      FROM ${this.offersTable}
      WHERE brand_id = ${hex}
    `);
    return rows.map((row) => decodeOfferRow(row, fields));
  }

  async offersOfBrands(brandIds: readonly string[]): Promise<OfferRow[]> {
    const ids = brandIds.map((id) => requireObjectIdHex(id, 'Brand._id'));
    const rows = await this.executor.query<Record<string, unknown>>(pgSql`
      SELECT ${PLANNER_OFFER_COLUMNS}
      FROM ${this.offersTable}
      WHERE brand_id = ANY(${ids}::text[])
    `);
    return rows.map((row) => decodeOfferRow(row, 'planner'));
  }

  async brandById(brandId: string): Promise<BrandRow | null> {
    const hex = requireObjectIdHex(brandId, 'Brand._id');
    const row = await this.executor.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${BRAND_COLUMNS}
      FROM ${this.brandsTable}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row ? decodeBrandRow(row) : null;
  }

  async brandsByIds(brandIds: readonly string[]): Promise<BrandRow[]> {
    const ids = brandIds.map((id) => requireObjectIdHex(id, 'Brand._id'));
    const rows = await this.executor.query<Record<string, unknown>>(pgSql`
      SELECT ${BRAND_COLUMNS}
      FROM ${this.brandsTable}
      WHERE id = ANY(${ids}::text[])
    `);
    return rows.map(decodeBrandRow);
  }

  async brandBySlug(slug: string): Promise<BrandSlugRow | null> {
    const row = await this.executor.queryOne<{
      id: string;
      brand_name: string | null;
    }>(pgSql`
      SELECT id, brand_name
      FROM ${this.brandsTable}
      WHERE brand_slug = ${slug}
      LIMIT 1
    `);
    if (!row) return null;
    return {
      _id: row.id,
      ...(row.brand_name !== null ? { brand_name: row.brand_name } : {}),
    };
  }

  async routesBetween(
    brandIds: readonly string[],
    offerIds: readonly string[],
  ): Promise<RouteRow[]> {
    const bIds = brandIds.map((id) => requireObjectIdHex(id, 'Brand._id'));
    const oIds = offerIds.map((id) => requireObjectIdHex(id, 'Offer._id'));
    const rows = await this.executor.query<{
      id: string;
      brand_id: string;
      integration_id: string;
    }>(pgSql`
      SELECT id, brand_id, integration_id
      FROM ${this.routesTable}
      WHERE brand_id = ANY(${bIds}::text[])
        AND integration_id = ANY(${oIds}::text[])
    `);
    return rows.map((r) => ({
      _id: r.id,
      brand_id: r.brand_id,
      integration_id: r.integration_id,
    }));
  }

  private async readDuplicateCandidates(
    exec: PgQueryExecutor,
    rows: readonly InvolveOfferRow[],
  ): Promise<InvolveDuplicateRead[]> {
    const offerRows = rows.map((row) => ({
      ...row,
      _id: requireObjectIdHex(row._id, 'Offer._id'),
    }));
    const campaignIds = extractInvolveCampaignIds(offerRows);
    if (campaignIds.length === 0) return [];
    const excludeIds = offerRows.map((row) => row._id);
    const pgRows = await exec.query<{
      id: string;
      offer_id: string | null;
      brand_id: string | null;
    }>(pgSql`
      SELECT id, offer_id, brand_id
      FROM ${this.offersTable}
      WHERE (source = 'involve' OR source IS NULL)
        AND offer_id = ANY(${campaignIds.map(String)}::bigint[])
        AND NOT (id = ANY(${excludeIds}::text[]))
    `);
    return pgRows.map((r) => ({
      _id: new Types.ObjectId(r.id),
      offer_id: r.offer_id !== null ? Number(r.offer_id) : undefined,
      brand_id: r.brand_id !== null ? new Types.ObjectId(r.brand_id) : null,
    }));
  }

  async offersSplitFromDuplicate(
    rows: readonly InvolveOfferRow[],
    brandId: string | null,
  ): Promise<ReadonlySet<string>> {
    const offerRows = rows.map((row) => ({
      ...row,
      _id: requireObjectIdHex(row._id, 'Offer._id'),
    }));
    const brandHex =
      brandId === null ? null : requireObjectIdHex(brandId, 'Brand._id');
    const duplicates = await this.readDuplicateCandidates(
      this.executor,
      offerRows,
    );
    return rowsSplitFromDuplicateOf(offerRows, duplicates, brandHex);
  }

  // ---------------------------------------------------------------------
  // Reads inside the write unit
  // ---------------------------------------------------------------------

  async countRoutesToLink(
    brandId: string,
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<number> {
    const exec = this.exec(tx);
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const oHex = requireObjectIdHex(offerId, 'Offer._id');
    const row = await exec.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.routesTable}
      WHERE brand_id = ${bHex}
        AND integration_id = ${oHex}
    `);
    return row?.count ?? 0;
  }

  async countRoutes(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<number> {
    const exec = this.exec(tx);
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const row = await exec.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.routesTable}
      WHERE brand_id = ${bHex}
    `);
    return row?.count ?? 0;
  }

  async countLinks(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<number> {
    const exec = this.exec(tx);
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const row = await exec.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.offersTable}
      WHERE brand_id = ${bHex}
    `);
    return row?.count ?? 0;
  }

  async countGroupingsMovingOut(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<number> {
    const exec = this.exec(tx);
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const row = await exec.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.groupingsTable}
      WHERE status = 'applied'
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements(links) AS link
          WHERE link->>'before_brand_id' = ${bHex}
        )
    `);
    return row?.count ?? 0;
  }

  async involveFieldsOf(
    offerIds: readonly string[],
    tx: TransactionToken | null,
  ): Promise<InvolveOfferRow[]> {
    const exec = resolvePgExecutor(this.connection, tx);
    const ids = offerIds.map((id) => requireObjectIdHex(id, 'Offer._id'));
    const rows = await exec.query<{
      id: string;
      source: string | null;
      offer_id: string | null;
    }>(pgSql`
      SELECT id, source, offer_id
      FROM ${this.offersTable}
      WHERE id = ANY(${ids}::text[])
    `);
    return rows.map((r) => ({
      _id: r.id,
      ...(r.source !== null ? { source: r.source } : {}),
      ...(r.offer_id !== null ? { offer_id: Number(r.offer_id) } : {}),
    }));
  }

  async copyBrand(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<BrandCopy | null> {
    const exec = this.exec(tx);
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const row = await exec.queryOne<StoredBrandRecord>(pgSql`
      SELECT
        id, brand_name, brand_slug, former_slugs, default_country, is_global,
        countries, logo, logo_asset, logo_circle, logo_circle_asset, banner,
        banner_asset, description, categories, shop_slug, shop_status,
        shop_visible, fulfillment_owner, support_email, support_url,
        return_policy, shipping_policy, disabled, route_mode, main_links,
        program_orders, switched_off, extra,
        ${utcCol('created_at')}, ${utcCol('updated_at')}
      FROM ${this.brandsTable}
      WHERE id = ${bHex}
      LIMIT 1
    `);
    if (!row) return null;
    const copy: BrandCopy = { kind: 'brand-copy' };
    PG_COPIES.set(copy, row);
    return copy;
  }

  async duplicateHeldElsewhere(
    rows: readonly InvolveOfferRow[],
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<{ row: string; duplicate: string; brand: string } | null> {
    const exec = this.exec(tx);
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const offerRows = rows.map((row) => ({
      ...row,
      _id: requireObjectIdHex(row._id, 'Offer._id'),
    }));
    const duplicates = await this.readDuplicateCandidates(exec, offerRows);
    return duplicateHeldElsewhereOf(
      offerRows,
      duplicates,
      new Types.ObjectId(bHex),
    );
  }

  // ---------------------------------------------------------------------
  // Writes inside the write unit
  // ---------------------------------------------------------------------

  newBrandId(): string {
    return newObjectIdHex();
  }

  async createBrand(
    brand: NewBrand,
    tx: TransactionToken | null,
  ): Promise<void> {
    const exec = this.exec(tx);
    const bHex = requireObjectIdHex(brand._id, 'NewBrand._id');
    const nowIso = toIsoParam(new Date())!;
    try {
      await exec.execute(pgSql`
        INSERT INTO ${this.brandsTable} (
          id,
          brand_name,
          brand_slug,
          default_country,
          is_global,
          description,
          categories,
          logo,
          logo_asset,
          banner,
          banner_asset,
          created_at,
          updated_at
        ) VALUES (
          ${bHex},
          ${brand.brand_name},
          ${brand.brand_slug},
          ${brand.default_country},
          false,
          '',
          '{}'::text[],
          ${brand.logo ? brand.logo.url : null},
          ${brand.logo?.asset ? JSON.stringify(brand.logo.asset) : null}::jsonb,
          ${brand.banner ? brand.banner.url : null},
          ${brand.banner?.asset ? JSON.stringify(brand.banner.asset) : null}::jsonb,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
      `);
    } catch (error) {
      rethrowPgDuplicate(tx, error);
    }
  }

  async setBrandMedia(
    brandId: string,
    fields: readonly MediaField[],
    from: BrandGroupingBrandSnapshot,
    to: BrandGroupingBrandSnapshot,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const exec = this.exec(tx);
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const nowIso = toIsoParam(new Date())!;
    const whereClauses: PgSqlFragment[] = [pgSql`id = ${bHex}`];
    const setClauses: PgSqlFragment[] = [
      pgSql`updated_at = ${nowIso}::timestamptz`,
    ];

    for (const field of fields) {
      const col = pgRaw(field);
      const assetCol = pgRaw(`${field}_asset`);
      const fromVal = from[field] ?? null;
      if (fromVal === null) {
        whereClauses.push(pgSql`${col} IS NULL`);
      } else {
        whereClauses.push(pgSql`${col} = ${fromVal}`);
      }
      const toVal = to[field] ?? null;
      const toAsset = to[`${field}_asset`] ?? null;
      setClauses.push(pgSql`${col} = ${toVal}`);
      setClauses.push(
        pgSql`${assetCol} = ${toAsset ? JSON.stringify(toAsset) : null}::jsonb`,
      );
    }

    const affected = await exec.execute(pgSql`
      UPDATE ${this.brandsTable}
      SET ${pgJoin(setClauses, ', ')}
      WHERE ${pgJoin(whereClauses, ' AND ')}
    `);
    return affected === 1;
  }

  async moveLink(
    offerId: string,
    from: string | null,
    to: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const exec = this.exec(tx);
    const oHex = requireObjectIdHex(offerId, 'Offer._id');
    const toHex = requireObjectIdHex(to, 'Brand._id');
    const nowIso = toIsoParam(new Date())!;
    const fromClause =
      from === null
        ? pgSql`brand_id IS NULL`
        : pgSql`brand_id = ${requireObjectIdHex(from, 'Brand._id')}`;

    const affected = await exec.execute(pgSql`
      UPDATE ${this.offersTable}
      SET brand_id = ${toHex},
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${oHex}
        AND ${fromClause}
    `);
    return affected === 1;
  }

  async holdDuplicates(
    rows: readonly InvolveOfferRow[],
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const exec = this.exec(tx);
    const holderHex = requireObjectIdHex(brandId, 'Brand._id');
    const offerRows = rows.map((row) => ({
      ...row,
      _id: requireObjectIdHex(row._id, 'Offer._id'),
    }));
    const campaignIds = extractInvolveCampaignIds(offerRows);
    if (campaignIds.length === 0) return true;
    const excludeIds = offerRows.map((row) => row._id);
    const duplicates = await exec.query<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.offersTable}
      WHERE (source = 'involve' OR source IS NULL)
        AND offer_id = ANY(${campaignIds.map(String)}::bigint[])
        AND NOT (id = ANY(${excludeIds}::text[]))
    `);
    const nowIso = toIsoParam(new Date())!;
    for (const duplicate of duplicates) {
      const affected = await exec.execute(pgSql`
        UPDATE ${this.offersTable}
        SET updated_at = ${nowIso}::timestamptz
        WHERE id = ${duplicate.id}
          AND (brand_id IS NULL OR brand_id = ${holderHex})
      `);
      if (affected !== 1) return false;
    }
    return true;
  }

  async touchLiveBrand(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const exec = this.exec(tx);
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const nowIso = toIsoParam(new Date())!;
    const affected = await exec.execute(pgSql`
      UPDATE ${this.brandsTable}
      SET updated_at = ${nowIso}::timestamptz
      WHERE id = ${bHex}
        AND (disabled IS NULL OR disabled <> true)
    `);
    return affected === 1;
  }

  async createGrouping(
    record: NewGrouping,
    tx: TransactionToken | null,
  ): Promise<string> {
    const exec = this.exec(tx);
    const id = newObjectIdHex();
    const bHex = requireObjectIdHex(record.brand_id, 'Brand._id');
    const nowIso = toIsoParam(new Date())!;
    const linksJson = JSON.stringify(
      record.links.map((l) => ({
        offer_id: requireObjectIdHex(l.offer_id, 'Offer._id'),
        before_brand_id:
          l.before_brand_id === null
            ? null
            : requireObjectIdHex(l.before_brand_id, 'Brand._id'),
      })),
    );
    try {
      await exec.execute(pgSql`
        INSERT INTO ${this.groupingsTable} (
          id, request_id, payload_hash, country, brand_id, brand_created,
          links, brand_before, brand_after, status, applied_by, applied_at,
          created_at, updated_at
        ) VALUES (
          ${id},
          ${record.request_id},
          ${record.payload_hash},
          ${record.country},
          ${bHex},
          ${record.brand_created},
          ${linksJson}::jsonb,
          ${record.brand_before ? JSON.stringify(record.brand_before) : null}::jsonb,
          ${JSON.stringify(record.brand_after)}::jsonb,
          ${record.status},
          ${JSON.stringify(record.applied_by)}::jsonb,
          ${toIsoParam(record.applied_at)}::timestamptz,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
      `);
      return id;
    } catch (error) {
      rethrowPgDuplicate(tx, error);
    }
  }

  async revertLink(
    offerId: string,
    from: string,
    to: string | null,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const exec = this.exec(tx);
    const oHex = requireObjectIdHex(offerId, 'Offer._id');
    const fromHex = requireObjectIdHex(from, 'Brand._id');
    const toHex = to === null ? null : requireObjectIdHex(to, 'Brand._id');
    const nowIso = toIsoParam(new Date())!;
    const affected = await exec.execute(pgSql`
      UPDATE ${this.offersTable}
      SET brand_id = ${toHex},
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${oHex}
        AND brand_id = ${fromHex}
    `);
    return affected === 1;
  }

  async deleteBrand(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<void> {
    const exec = this.exec(tx);
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    await exec.execute(pgSql`
      DELETE FROM ${this.brandsTable}
      WHERE id = ${bHex}
    `);
  }

  private async insertStoredBrand(
    exec: PgQueryExecutor,
    brand: StoredBrandRecord,
  ): Promise<void> {
    await exec.execute(pgSql`
      INSERT INTO ${this.brandsTable} (
        id, brand_name, brand_slug, former_slugs, default_country, is_global,
        countries, logo, logo_asset, logo_circle, logo_circle_asset, banner,
        banner_asset, description, categories, shop_slug, shop_status,
        shop_visible, fulfillment_owner, support_email, support_url,
        return_policy, shipping_policy, disabled, route_mode, main_links,
        program_orders, switched_off, extra, created_at, updated_at
      ) VALUES (
        ${brand.id},
        ${brand.brand_name},
        ${brand.brand_slug},
        ${brand.former_slugs}::text[],
        ${brand.default_country},
        ${brand.is_global},
        ${brand.countries}::text[],
        ${brand.logo},
        ${brand.logo_asset ? JSON.stringify(brand.logo_asset) : null}::jsonb,
        ${brand.logo_circle},
        ${brand.logo_circle_asset ? JSON.stringify(brand.logo_circle_asset) : null}::jsonb,
        ${brand.banner},
        ${brand.banner_asset ? JSON.stringify(brand.banner_asset) : null}::jsonb,
        ${brand.description},
        ${brand.categories}::text[],
        ${brand.shop_slug},
        ${brand.shop_status},
        ${brand.shop_visible},
        ${brand.fulfillment_owner},
        ${brand.support_email},
        ${brand.support_url},
        ${brand.return_policy},
        ${brand.shipping_policy},
        ${brand.disabled},
        ${brand.route_mode},
        ${brand.main_links !== null && brand.main_links !== undefined ? JSON.stringify(brand.main_links) : null}::jsonb,
        ${brand.program_orders !== null && brand.program_orders !== undefined ? JSON.stringify(brand.program_orders) : null}::jsonb,
        ${brand.switched_off !== null && brand.switched_off !== undefined ? JSON.stringify(brand.switched_off) : null}::jsonb,
        ${brand.extra ? JSON.stringify(brand.extra) : null}::jsonb,
        ${brand.created_at}::timestamptz,
        ${brand.updated_at}::timestamptz
      )
    `);
  }

  async reinsertBrand(
    copy: BrandCopy,
    tx: TransactionToken | null,
  ): Promise<void> {
    const exec = this.exec(tx);
    await this.insertStoredBrand(exec, storedBrandOf(copy));
  }

  async restoreBrandMedia(
    brandId: string,
    fields: readonly MediaField[],
    expected: BrandGroupingBrandSnapshot,
    restore: BrandGroupingBrandSnapshot,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const exec = this.exec(tx);
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const nowIso = toIsoParam(new Date())!;
    const whereClauses: PgSqlFragment[] = [pgSql`id = ${bHex}`];
    const setClauses: PgSqlFragment[] = [
      pgSql`updated_at = ${nowIso}::timestamptz`,
    ];

    for (const field of fields) {
      const col = pgRaw(field);
      const assetCol = pgRaw(`${field}_asset`);
      const expVal = expected[field] ?? null;
      if (expVal === null) whereClauses.push(pgSql`${col} IS NULL`);
      else whereClauses.push(pgSql`${col} = ${expVal}`);

      const resVal = restore[field] ?? null;
      const resAsset = restore[`${field}_asset`] ?? null;
      setClauses.push(pgSql`${col} = ${resVal ? resVal : null}`);
      setClauses.push(
        pgSql`${assetCol} = ${resAsset ? JSON.stringify(resAsset) : null}::jsonb`,
      );
    }

    const affected = await exec.execute(pgSql`
      UPDATE ${this.brandsTable}
      SET ${pgJoin(setClauses, ', ')}
      WHERE ${pgJoin(whereClauses, ' AND ')}
    `);
    return affected === 1;
  }

  async markUndone(
    groupingId: string,
    by: GroupingActorRow,
    at: Date,
    result: BrandGroupingUndoResult,
    tx: TransactionToken | null,
  ): Promise<GroupingRow | null> {
    const exec = this.exec(tx);
    const gHex = requireObjectIdHex(groupingId, 'BrandGrouping._id');
    const nowIso = toIsoParam(new Date())!;
    const row = await exec.queryOne<PgGroupingRow>(pgSql`
      UPDATE ${this.groupingsTable}
      SET
        status = 'undone',
        undone_by = ${JSON.stringify({ id: by.id, label: by.label })}::jsonb,
        undone_at = ${toIsoParam(at)}::timestamptz,
        undo_result = ${JSON.stringify(result)}::jsonb,
        updated_at = ${nowIso}::timestamptz
      WHERE id = ${gHex}
        AND status = 'applied'
      RETURNING ${GROUPING_COLUMNS}
    `);
    return row ? decodeGroupingRow(row) : null;
  }

  // ---------------------------------------------------------------------
  // Put-backs after a legacy failure
  // ---------------------------------------------------------------------

  async discardBrand(brandId: string): Promise<void> {
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    await this.executor.execute(pgSql`
      DELETE FROM ${this.brandsTable}
      WHERE id = ${bHex}
    `);
  }

  async putBrandMediaBack(
    brandId: string,
    fields: readonly MediaField[],
    snapshot: BrandGroupingBrandSnapshot,
  ): Promise<boolean> {
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const nowIso = toIsoParam(new Date())!;
    const setClauses: PgSqlFragment[] = [
      pgSql`updated_at = ${nowIso}::timestamptz`,
    ];
    for (const field of fields) {
      const col = pgRaw(field);
      const assetCol = pgRaw(`${field}_asset`);
      const val = snapshot[field] ?? null;
      const asset = snapshot[`${field}_asset`] ?? null;
      setClauses.push(pgSql`${col} = ${val ? val : null}`);
      setClauses.push(
        pgSql`${assetCol} = ${asset ? JSON.stringify(asset) : null}::jsonb`,
      );
    }
    const affected = await this.executor.execute(pgSql`
      UPDATE ${this.brandsTable}
      SET ${pgJoin(setClauses, ', ')}
      WHERE id = ${bHex}
    `);
    return affected === 1;
  }

  async putLinkBack(
    offerId: string,
    from: string,
    to: string | null,
  ): Promise<boolean> {
    return this.revertLink(offerId, from, to, null);
  }

  async discardGrouping(groupingId: string): Promise<void> {
    const gHex = requireObjectIdHex(groupingId, 'BrandGrouping._id');
    await this.executor.execute(pgSql`
      DELETE FROM ${this.groupingsTable}
      WHERE id = ${gHex}
    `);
  }

  async regroupLink(
    offerId: string,
    from: string | null,
    to: string,
  ): Promise<boolean> {
    return this.moveLink(offerId, from, to, null);
  }

  async putBrandBack(copy: BrandCopy): Promise<void> {
    await this.insertStoredBrand(this.executor, storedBrandOf(copy));
  }

  async reopenGrouping(groupingId: string): Promise<boolean> {
    const gHex = requireObjectIdHex(groupingId, 'BrandGrouping._id');
    const nowIso = toIsoParam(new Date())!;
    const affected = await this.executor.execute(pgSql`
      UPDATE ${this.groupingsTable}
      SET
        status = 'applied',
        undone_by = NULL,
        undone_at = NULL,
        undo_result = NULL,
        updated_at = ${nowIso}::timestamptz
      WHERE id = ${gHex}
    `);
    return affected === 1;
  }
}
