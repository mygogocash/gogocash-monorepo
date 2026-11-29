import { raw, sqltag as sql } from '@prisma/client/runtime/client';

import type { PostgresTransactionClient } from 'src/data-access/postgres/transaction.postgres.adapter';

import {
  HomeLayoutPort,
  type HomeLayoutRecord,
  type StoredHomeLayout,
} from './home-layout.port';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/** The Prisma client members the adapter uses. */
export type HomeLayoutPrisma = Pick<
  PostgresTransactionClient,
  '$queryRaw' | '$executeRaw'
>;

/** A row as the raw read returns it. */
interface LayoutRow {
  market: string;
  modules: unknown;
  updated_at: Date;
  updated_by: string;
}

/**
 * `HomeLayoutPort` on PostgreSQL through Prisma's raw client (#6410 Part 1a),
 * from `data-access/postgres/migrations/0008_market_home_layout.sql`. It does
 * the same as `MongoHomeLayoutAdapter`: one statement for each call, every
 * value a bound parameter. Today only tests build it: no module provides it.
 *
 * `schema` is the schema to read and write when it is not the connection's
 * default. It is written into each statement as a quoted identifier, after it
 * matches `SCHEMA_NAME` (the one place an identifier is built into SQL here).
 *
 * The table's only instant is `updated_at`. `@prisma/adapter-pg` 7.10.1 sends
 * a bound `Date` as wall time with no offset, so the instant is bound as ISO
 * text and cast `::timestamptz`. It also gives a `timestamptz` back with its
 * offset overwritten, so the read selects `updated_at AT TIME ZONE 'UTC'` (a
 * `timestamp` it reads as UTC). `modules` is bound as JSON text and cast
 * `::jsonb`, which keeps the array order. The table has no number the service
 * reads and no unique-violation path: `replace` uses `ON CONFLICT`.
 *
 * `findByMarket` is an equality on `market`, served by
 * `uniq_market_home_layout`. `ORDER BY id` does not change that one row. It
 * makes a read with the predicate removed return the oldest row, so a decoy
 * stored first fails the answer.
 */
export class PostgresHomeLayoutAdapter extends HomeLayoutPort {
  private readonly table: ReturnType<typeof raw>;

  constructor(
    private readonly prisma: HomeLayoutPrisma,
    schema?: string,
  ) {
    super();
    if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
      throw new Error('a schema name is lowercase letters, digits and _');
    }
    this.table = raw(
      schema ? `"${schema}".market_home_layout` : 'market_home_layout',
    );
  }

  /** The stored layout of this exact market, or null. `'th'` is not `'TH'`. */
  async findByMarket(market: string): Promise<StoredHomeLayout | null> {
    const rows = await this.prisma.$queryRaw<LayoutRow[]>(
      sql`SELECT market, modules,
                 updated_at AT TIME ZONE 'UTC' AS updated_at, updated_by
          FROM ${this.table}
          WHERE market = ${market}
          ORDER BY id`,
    );
    const row = rows[0];
    if (row === undefined) return null;
    return {
      market: row.market,
      modules: row.modules,
      updated_at: row.updated_at,
      updated_by: row.updated_by,
    };
  }

  /**
   * `INSERT ... ON CONFLICT (market) DO UPDATE`: sets modules, updated_at and
   * updated_by, as the Mongo `$set` does, and adds the row when the market
   * has none. `market` is the key, so it stays as it is.
   */
  async replace(layout: HomeLayoutRecord): Promise<void> {
    await this.prisma.$executeRaw(
      sql`INSERT INTO ${this.table}
            (market, modules, updated_at, updated_by)
          VALUES (
            ${layout.market},
            ${JSON.stringify(layout.modules)}::jsonb,
            ${layout.updated_at.toISOString()}::timestamptz,
            ${layout.updated_by}
          )
          ON CONFLICT (market) DO UPDATE SET
            modules = EXCLUDED.modules,
            updated_at = EXCLUDED.updated_at,
            updated_by = EXCLUDED.updated_by`,
    );
  }
}
