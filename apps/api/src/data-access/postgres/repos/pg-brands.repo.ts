import type { TransactionToken } from '../../transaction.port';
import {
  pgRaw,
  pgSql,
  pgTable,
  type PgQueryExecutor,
  type PgRawSql,
} from '../pg-sql';
import {
  executorFor,
  insertWithDuplicateOutcome,
  patchById,
  type ColumnSpec,
} from './repo-helpers';

/** Row shape of `brands` from `0032_brands.sql`. */
export interface PgBrandRow extends Record<string, unknown> {
  id: string;
  brand_name: string | null;
  brand_slug: string | null;
  former_slugs: string[] | null;
  default_country: string | null;
  is_global: boolean | null;
  countries: string[] | null;
  logo: string | null;
  logo_asset: unknown;
  logo_circle: string | null;
  logo_circle_asset: unknown;
  banner: string | null;
  banner_asset: unknown;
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
  created_at: Date | null;
  updated_at: Date | null;
}

export type PgBrandInsert = Pick<PgBrandRow, 'id'> &
  Partial<Omit<PgBrandRow, 'id'>>;

export type PgBrandPatch = Partial<Omit<PgBrandRow, 'id'>>;

/** Row shape of `brand_routes` from `0032_brands.sql`. */
export interface PgBrandRouteRow extends Record<string, unknown> {
  id: string;
  brand_id: string;
  integration_id: string;
  country: string;
  priority: number | null;
  enabled: boolean | null;
  created_at: Date | null;
  updated_at: Date | null;
}

export type PgBrandRouteInsert = Pick<
  PgBrandRouteRow,
  'id' | 'brand_id' | 'integration_id' | 'country'
> &
  Partial<
    Omit<PgBrandRouteRow, 'id' | 'brand_id' | 'integration_id' | 'country'>
  >;

export type PgBrandRoutePatch = Partial<Omit<PgBrandRouteRow, 'id'>>;

const BRAND_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'brand_name', kind: 'scalar' },
  { column: 'brand_slug', kind: 'scalar' },
  { column: 'former_slugs', kind: 'text[]' },
  { column: 'default_country', kind: 'scalar' },
  { column: 'is_global', kind: 'scalar' },
  { column: 'countries', kind: 'text[]' },
  { column: 'logo', kind: 'scalar' },
  { column: 'logo_asset', kind: 'jsonb' },
  { column: 'logo_circle', kind: 'scalar' },
  { column: 'logo_circle_asset', kind: 'jsonb' },
  { column: 'banner', kind: 'scalar' },
  { column: 'banner_asset', kind: 'jsonb' },
  { column: 'description', kind: 'scalar' },
  { column: 'categories', kind: 'text[]' },
  { column: 'shop_slug', kind: 'scalar' },
  { column: 'shop_status', kind: 'scalar' },
  { column: 'shop_visible', kind: 'scalar' },
  { column: 'fulfillment_owner', kind: 'scalar' },
  { column: 'support_email', kind: 'scalar' },
  { column: 'support_url', kind: 'scalar' },
  { column: 'return_policy', kind: 'scalar' },
  { column: 'shipping_policy', kind: 'scalar' },
  { column: 'disabled', kind: 'scalar' },
  { column: 'route_mode', kind: 'scalar' },
  { column: 'main_links', kind: 'jsonb' },
  { column: 'program_orders', kind: 'jsonb' },
  { column: 'switched_off', kind: 'jsonb' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const BRAND_ROUTE_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'brand_id', kind: 'scalar' },
  { column: 'integration_id', kind: 'scalar' },
  { column: 'country', kind: 'scalar' },
  { column: 'priority', kind: 'double' },
  { column: 'enabled', kind: 'scalar' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_BRAND_COLS = pgRaw(
  BRAND_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);
const SELECT_BRAND_ROUTE_COLS = pgRaw(
  BRAND_ROUTE_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

/**
 * Canonical shared Postgres repository for `brands` and `brand_routes`
 * (`0032_brands.sql`, decision `2A`).
 */
export class PgBrandsRepo {
  private readonly brandsTable: PgRawSql;
  private readonly routesTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.brandsTable = pgTable('brands', schema);
    this.routesTable = pgTable('brand_routes', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgBrandRow | null> {
    return executorFor(this.db, tx).queryOne<PgBrandRow>(
      pgSql`SELECT ${SELECT_BRAND_COLS} FROM ${this.brandsTable} WHERE id = ${id}`,
    );
  }

  async findByIds(
    ids: readonly string[],
    tx?: TransactionToken | null,
  ): Promise<PgBrandRow[]> {
    if (ids.length === 0) return [];
    return executorFor(this.db, tx).query<PgBrandRow>(
      pgSql`SELECT ${SELECT_BRAND_COLS} FROM ${this.brandsTable} WHERE id = ANY(${ids}::text[])`,
    );
  }

  async findByBrandSlug(
    slug: string,
    tx?: TransactionToken | null,
  ): Promise<PgBrandRow | null> {
    return executorFor(this.db, tx).queryOne<PgBrandRow>(
      pgSql`SELECT ${SELECT_BRAND_COLS} FROM ${this.brandsTable}
        WHERE brand_slug = ${slug} AND brand_slug IS NOT NULL`,
    );
  }

  async findByShopSlug(
    slug: string,
    tx?: TransactionToken | null,
  ): Promise<PgBrandRow | null> {
    return executorFor(this.db, tx).queryOne<PgBrandRow>(
      pgSql`SELECT ${SELECT_BRAND_COLS} FROM ${this.brandsTable}
        WHERE shop_slug = ${slug} AND shop_slug IS NOT NULL`,
    );
  }

  async findByFormerSlug(
    slug: string,
    tx?: TransactionToken | null,
  ): Promise<PgBrandRow | null> {
    return executorFor(this.db, tx).queryOne<PgBrandRow>(
      pgSql`SELECT ${SELECT_BRAND_COLS} FROM ${this.brandsTable}
        WHERE ${slug} = ANY(former_slugs)`,
    );
  }

  async insert(
    row: PgBrandInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.brandsTable,
      BRAND_COLUMNS,
      row,
      tx,
    );
  }

  async updateFields(
    id: string,
    patch: PgBrandPatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    return patchById(this.db, this.brandsTable, id, BRAND_COLUMNS, patch, tx);
  }

  async deleteById(
    id: string,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    const count = await executorFor(this.db, tx).execute(
      pgSql`DELETE FROM ${this.brandsTable} WHERE id = ${id}`,
    );
    return count === 1;
  }

  /**
   * Matches `brand_route_resolver_priority`: lowest priority, then oldest
   * `created_at` (with deterministic `id` tie-break).
   */
  async listRoutesByBrandAndCountry(
    brandId: string,
    country: string,
    options?: { enabledOnly?: boolean },
    tx?: TransactionToken | null,
  ): Promise<PgBrandRouteRow[]> {
    const enabledClause = options?.enabledOnly
      ? pgSql` AND enabled IS TRUE`
      : pgSql``;
    return executorFor(this.db, tx).query<PgBrandRouteRow>(
      pgSql`SELECT ${SELECT_BRAND_ROUTE_COLS} FROM ${this.routesTable}
        WHERE brand_id = ${brandId} AND country = ${country}${enabledClause}
        ORDER BY priority ASC NULLS LAST, created_at ASC NULLS LAST, id ASC`,
    );
  }

  async insertRoute(
    row: PgBrandRouteInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.routesTable,
      BRAND_ROUTE_COLUMNS,
      row,
      tx,
    );
  }

  async updateRouteFields(
    id: string,
    patch: PgBrandRoutePatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    return patchById(
      this.db,
      this.routesTable,
      id,
      BRAND_ROUTE_COLUMNS,
      patch,
      tx,
    );
  }

  async deleteRouteById(
    id: string,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    const count = await executorFor(this.db, tx).execute(
      pgSql`DELETE FROM ${this.routesTable} WHERE id = ${id}`,
    );
    return count === 1;
  }
}
