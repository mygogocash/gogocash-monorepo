import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  isHqCountrySet,
  type AdminCountrySet,
} from 'src/admin/scope/admin-geo-scope';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { DEFAULT_MARKET } from 'src/utils/market';

import type {
  ProductAccessMode,
  ProductAccessProduct,
} from './can-use-product';
import {
  ProductAccessPort,
  type MemberMarketCount,
  type NewestGrantsQuery,
  type ProductAccessInsert,
  type StoredGrantContact,
  type StoredProductAccess,
  type StoredProductAccessGrant,
} from './product-access.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

export type ProductAccessPostgresTableSchemas = {
  accessSchema?: string;
  grantsSchema?: string;
  usersSchema?: string;
};

type GrantSqlRow = {
  user_id: string;
  granted_by: string;
  created_at: Date | null;
};

type ContactSqlRow = {
  id: string;
  email: string | null;
  verified_phone_e164: string | null;
};

type MarketCountSqlRow = {
  market: string | null;
  count: number;
};

function requireObjectIdHex(id: string, label: string): string {
  if (!OBJECT_ID_HEX.test(id)) {
    throw new Error(`Invalid ${label}: ${id}`);
  }
  return id.toLowerCase();
}

function marketScopeSql(countrySet: AdminCountrySet): PgSqlFragment {
  if (isHqCountrySet(countrySet)) return pgSql`TRUE`;
  if (countrySet.length === 0) return pgSql`FALSE`;
  const codes = [...countrySet];
  if (codes.includes(DEFAULT_MARKET)) {
    return pgSql`(market = ANY(${codes}::text[]) OR market IS NULL)`;
  }
  return pgSql`market = ANY(${codes}::text[])`;
}

function mapGrantRow(row: GrantSqlRow): StoredProductAccessGrant {
  const out: StoredProductAccessGrant = {
    user_id: row.user_id,
    granted_by: row.granted_by,
  };
  if (row.created_at !== null) {
    out.createdAt = row.created_at;
  }
  return out;
}

/**
 * `ProductAccessPort` on PostgreSQL via direct `pg` (`pg-sql.ts`), backed by
 * `product_access`, `product_access_grants` (`0044_terms_and_config_tables.sql`),
 * and `users` (`0005_core_users.sql`).
 */
@Injectable()
export class PostgresProductAccessAdapter extends ProductAccessPort {
  private readonly db: PgPoolExecutor;
  private readonly accessTable: PgRawSql;
  private readonly grantsTable: PgRawSql;
  private readonly usersTable: PgRawSql;

  constructor(
    connection: PgPoolConnection,
    schema?: string,
    tables?: ProductAccessPostgresTableSchemas,
  ) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.accessTable = pgTable(
      'product_access',
      tables?.accessSchema ?? schema,
    );
    this.grantsTable = pgTable(
      'product_access_grants',
      tables?.grantsSchema ?? schema,
    );
    this.usersTable = pgTable('users', tables?.usersSchema ?? schema);
  }

  private runBounded<T>(
    maxTimeMS: number,
    fn: (tx: PgQueryExecutor) => Promise<T>,
  ): Promise<T> {
    return this.db.runWithStatementTimeout(
      String(Math.max(1, Math.trunc(maxTimeMS))),
      fn,
    );
  }

  async ensureIndexes(): Promise<void> {
    // Migrations already own the schema constraints; execute a trivial read
    // so broken-store tests fail loud just like createIndexes() on Mongo.
    await this.db.queryOne(pgSql`SELECT id FROM ${this.accessTable} LIMIT 1`);
  }

  async findAccess(
    product: ProductAccessProduct,
  ): Promise<StoredProductAccess | null> {
    const row = await this.db.queryOne<{ mode: ProductAccessMode }>(
      pgSql`SELECT mode
            FROM ${this.accessTable}
            WHERE product = ${product}
            LIMIT 1`,
    );
    return row ? { mode: row.mode } : null;
  }

  async listGrantUserIds(product: ProductAccessProduct): Promise<string[]> {
    const rows = await this.db.query<{ user_id: string }>(
      pgSql`SELECT user_id
            FROM ${this.grantsTable}
            WHERE product = ${product}`,
    );
    return rows.map((row) => row.user_id);
  }

  async listGrantUserIdsBounded(
    product: ProductAccessProduct,
    maxTimeMS: number,
  ): Promise<string[]> {
    const rows = await this.runBounded(maxTimeMS, (tx) =>
      tx.query<{ user_id: string }>(
        pgSql`SELECT user_id
              FROM ${this.grantsTable}
              WHERE product = ${product}`,
      ),
    );
    return rows.map((row) => row.user_id);
  }

  async findNewestGrants(
    query: NewestGrantsQuery,
  ): Promise<StoredProductAccessGrant[]> {
    if (query.userIds && query.userIds.length === 0) return [];
    const normalizedIds = query.userIds?.map((id) =>
      requireObjectIdHex(id, 'user_id'),
    );
    const filter = normalizedIds
      ? pgSql`product = ${query.product} AND user_id = ANY(${normalizedIds}::text[])`
      : pgSql`product = ${query.product}`;
    const rows = await this.runBounded(query.maxTimeMS, (tx) =>
      tx.query<GrantSqlRow>(
        pgSql`SELECT user_id, granted_by, created_at
              FROM ${this.grantsTable}
              WHERE ${filter}
              ORDER BY created_at DESC NULLS LAST
              LIMIT ${query.limit}`,
      ),
    );
    return rows.map(mapGrantRow);
  }

  async upsertMode(
    product: ProductAccessProduct,
    mode: ProductAccessMode,
    updatedBy: string,
  ): Promise<void> {
    const id = new Types.ObjectId().toHexString();
    const now = new Date().toISOString();
    await this.db.execute(
      pgSql`INSERT INTO ${this.accessTable} (
              id, product, mode, updated_by, created_at, updated_at
            ) VALUES (
              ${id}, ${product}, ${mode}, ${updatedBy},
              ${now}::timestamptz, ${now}::timestamptz
            )
            ON CONFLICT (product) DO UPDATE SET
              mode = EXCLUDED.mode,
              updated_by = EXCLUDED.updated_by,
              updated_at = EXCLUDED.updated_at`,
    );
  }

  async insertGrantIfAbsent(
    product: ProductAccessProduct,
    userId: string,
    grantedBy: string,
  ): Promise<void> {
    const id = new Types.ObjectId().toHexString();
    const userHex = requireObjectIdHex(userId, 'user_id');
    const now = new Date().toISOString();
    await this.db.execute(
      pgSql`INSERT INTO ${this.grantsTable} (
              id, product, user_id, granted_by, created_at, updated_at
            ) VALUES (
              ${id}, ${product}, ${userHex}, ${grantedBy},
              ${now}::timestamptz, ${now}::timestamptz
            )
            ON CONFLICT (product, user_id) DO NOTHING`,
    );
  }

  async deleteGrant(
    product: ProductAccessProduct,
    userId: string,
  ): Promise<void> {
    const userHex = requireObjectIdHex(userId, 'user_id');
    await this.db.execute(
      pgSql`DELETE FROM ${this.grantsTable}
            WHERE product = ${product} AND user_id = ${userHex}`,
    );
  }

  async deleteGrantsForUser(userId: string): Promise<void> {
    const userHex = requireObjectIdHex(userId, 'user_id');
    await this.db.execute(
      pgSql`DELETE FROM ${this.grantsTable}
            WHERE user_id = ${userHex}`,
    );
  }

  async upsertCompareOff(updatedBy: string): Promise<void> {
    const id = new Types.ObjectId().toHexString();
    const now = new Date().toISOString();
    await this.db.execute(
      pgSql`INSERT INTO ${this.accessTable} (
              id, product, mode, updated_by, created_at, updated_at
            ) VALUES (
              ${id}, 'compare', 'off', ${updatedBy},
              ${now}::timestamptz, ${now}::timestamptz
            )
            ON CONFLICT (product) DO NOTHING`,
    );
  }

  async insertAccess(row: ProductAccessInsert): Promise<void> {
    const id = new Types.ObjectId().toHexString();
    const now = new Date().toISOString();
    await this.db.execute(
      pgSql`INSERT INTO ${this.accessTable} (
              id, product, mode, updated_by, created_at, updated_at
            ) VALUES (
              ${id}, ${row.product}, ${row.mode}, ${row.updatedBy},
              ${now}::timestamptz, ${now}::timestamptz
            )`,
    );
  }

  async findGrantContacts(
    userIds: readonly string[],
    maxTimeMS: number,
  ): Promise<StoredGrantContact[]> {
    if (userIds.length === 0) return [];
    const normalizedIds = userIds.map((id) =>
      requireObjectIdHex(id, 'user_id'),
    );
    const rows = await this.runBounded(maxTimeMS, (tx) =>
      tx.query<ContactSqlRow>(
        pgSql`SELECT id, email, verified_phone_e164
              FROM ${this.usersTable}
              WHERE id = ANY(${normalizedIds}::text[])`,
      ),
    );
    return rows.map((row) => {
      const out: StoredGrantContact = { user_id: row.id };
      if (row.email !== null) out.email = row.email;
      if (row.verified_phone_e164 !== null) {
        out.verified_phone_e164 = row.verified_phone_e164;
      }
      return out;
    });
  }

  async listMemberIdsInCountries(
    userIds: readonly string[],
    countrySet: AdminCountrySet,
    maxTimeMS: number,
  ): Promise<string[]> {
    if (userIds.length === 0 || countrySet.length === 0) return [];
    const normalizedIds = userIds.map((id) =>
      requireObjectIdHex(id, 'user_id'),
    );
    const rows = await this.runBounded(maxTimeMS, (tx) =>
      tx.query<{ id: string }>(
        pgSql`SELECT id
              FROM ${this.usersTable}
              WHERE id = ANY(${normalizedIds}::text[])
                AND ${marketScopeSql(countrySet)}`,
      ),
    );
    return rows.map((row) => row.id);
  }

  async countMembersInCountries(
    userIds: readonly string[],
    countrySet: AdminCountrySet,
    maxTimeMS: number,
  ): Promise<number> {
    if (userIds.length === 0 || countrySet.length === 0) return 0;
    const normalizedIds = userIds.map((id) =>
      requireObjectIdHex(id, 'user_id'),
    );
    const row = await this.runBounded(maxTimeMS, (tx) =>
      tx.queryOne<{ count: number }>(
        pgSql`SELECT COUNT(*)::int AS count
              FROM ${this.usersTable}
              WHERE id = ANY(${normalizedIds}::text[])
                AND ${marketScopeSql(countrySet)}`,
      ),
    );
    return Number(row?.count ?? 0);
  }

  async memberExistsInCountries(
    userId: string,
    countrySet: AdminCountrySet,
  ): Promise<boolean> {
    if (countrySet.length === 0) return false;
    if (!OBJECT_ID_HEX.test(userId)) return false;
    const row = await this.db.queryOne<{ found: number }>(
      pgSql`SELECT 1 AS found
            FROM ${this.usersTable}
            WHERE id = ${userId.toLowerCase()}
              AND ${marketScopeSql(countrySet)}
            LIMIT 1`,
    );
    return row !== null;
  }

  async countMembersByMarket(
    countries: readonly string[],
    maxTimeMS: number,
  ): Promise<MemberMarketCount[]> {
    if (countries.length === 0) return [];
    const rows = await this.runBounded(maxTimeMS, (tx) =>
      tx.query<MarketCountSqlRow>(
        pgSql`SELECT market, COUNT(*)::int AS count
              FROM ${this.usersTable}
              WHERE disabled IS NOT TRUE
                AND ${marketScopeSql(countries)}
              GROUP BY market`,
      ),
    );
    return rows.map((row) => ({
      market: row.market,
      count: Number(row.count),
    }));
  }
}
