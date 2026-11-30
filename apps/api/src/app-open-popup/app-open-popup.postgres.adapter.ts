import { raw, sqltag as sql } from '@prisma/client/runtime/client';

import type { PostgresTransactionClient } from 'src/data-access/postgres/transaction.postgres.adapter';

import {
  AppOpenPopupPort,
  type AppOpenPopupRow,
  type StoredAppOpenPopupSet,
} from './app-open-popup.port';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/**
 * The legacy singleton's key. The same spelling as `APP_OPEN_POPUP_SET_KEY`
 * in the Mongoose schema. The schema module is not imported here: it loads
 * the model.
 */
const LEGACY_KEY = 'default';

/** The Prisma client members the adapter uses. */
export type AppOpenPopupPrisma = Pick<
  PostgresTransactionClient,
  '$queryRaw' | '$executeRaw'
>;

/** A row as the raw read returns it. `market` is null when the set has none. */
interface SetRow {
  key: string;
  market: string | null;
  popups: unknown;
}

/**
 * `AppOpenPopupPort` on PostgreSQL through Prisma's raw client (#6410 Part
 * 2a), from `data-access/postgres/migrations/0009_app_open_popup_sets.sql`.
 * It does the same as `MongoAppOpenPopupAdapter`: the same filters, one
 * statement for each read, and a write that returns the set afterwards.
 * Today only tests build it: no module provides it.
 *
 * `schema` is the schema to read and write when it is not the connection's
 * default. It is written into each statement as a quoted identifier, after it
 * matches `SCHEMA_NAME` (the one place an identifier is built into SQL here).
 *
 * `created_at` and `updated_at` are the store's own timestamps. No reader
 * uses them, so they are written and never returned, as `_id` and `__v` are
 * not. `@prisma/adapter-pg` 7.10.1 sends a bound `Date` as wall time with no
 * offset, so each instant is bound as ISO text and cast `::timestamptz`.
 * `popups` is bound as JSON text and cast `::jsonb`, which keeps the array
 * order. A null `market` is left out of the row, as MongoDB omits a field it
 * did not store.
 *
 * `findMarketSet` is an equality on `market`, served by
 * `uniq_app_open_popup_set_market`. `findThSet` reads `market = 'TH'` on that
 * index and, when that row is absent, `key = 'default'` on
 * `uniq_app_open_popup_set_key`. `ORDER BY id` does not change a unique hit.
 * It makes a read with the predicate removed return the oldest row, so a
 * decoy stored first fails the answer. `replaceMarketSet` is
 * `INSERT ... ON CONFLICT (key) DO UPDATE` with no `WHERE`: the last replace
 * wins. `replaceThSet` updates the TH row's popups only, or upserts the
 * legacy key without setting a market.
 */
export class PostgresAppOpenPopupAdapter extends AppOpenPopupPort {
  private readonly table: ReturnType<typeof raw>;

  constructor(
    private readonly prisma: AppOpenPopupPrisma,
    schema?: string,
  ) {
    super();
    if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
      throw new Error('a schema name is lowercase letters, digits and _');
    }
    this.table = raw(
      schema ? `"${schema}".app_open_popup_sets` : 'app_open_popup_sets',
    );
  }

  /** The set whose market is this exact code, or null. `'th'` is not `'TH'`. */
  async findMarketSet(market: string): Promise<StoredAppOpenPopupSet | null> {
    const rows = await this.prisma.$queryRaw<SetRow[]>(
      sql`SELECT key, market, popups
          FROM ${this.table}
          WHERE market = ${market}
          ORDER BY id`,
    );
    return rowOf(rows);
  }

  /**
   * The TH set: the set whose market is TH; without one, the legacy
   * singleton; without either, null.
   */
  async findThSet(): Promise<StoredAppOpenPopupSet | null> {
    const named = await this.prisma.$queryRaw<SetRow[]>(
      sql`SELECT key, market, popups
          FROM ${this.table}
          WHERE market = 'TH'
          ORDER BY id`,
    );
    const th = rowOf(named);
    if (th !== null) return th;
    const legacy = await this.prisma.$queryRaw<SetRow[]>(
      sql`SELECT key, market, popups
          FROM ${this.table}
          WHERE key = ${LEGACY_KEY}
          ORDER BY id`,
    );
    return rowOf(legacy);
  }

  /**
   * `INSERT ... ON CONFLICT (key) DO UPDATE` with no `WHERE`: sets market,
   * popups and updated_at, as the Mongo `$set` does, and adds the set when
   * the key has none. The last replace wins, including a replace that writes
   * the previous popups back.
   */
  async replaceMarketSet(
    market: string,
    popups: AppOpenPopupRow[],
  ): Promise<StoredAppOpenPopupSet | null> {
    const at = new Date().toISOString();
    const rows = await this.prisma.$queryRaw<SetRow[]>(
      sql`INSERT INTO ${this.table}
            (key, market, popups, created_at, updated_at)
          VALUES (
            ${market},
            ${market},
            ${JSON.stringify(popups)}::jsonb,
            ${at}::timestamptz,
            ${at}::timestamptz
          )
          ON CONFLICT (key) DO UPDATE SET
            market = EXCLUDED.market,
            popups = EXCLUDED.popups,
            updated_at = EXCLUDED.updated_at
          RETURNING key, market, popups`,
    );
    return this.written(rows, () => this.findMarketSet(market));
  }

  /**
   * The TH write. A set whose market is TH is updated in place (popups only,
   * so the legacy singleton is untouched). Otherwise the legacy key is
   * inserted, or its popups replaced, and its market is not set.
   */
  async replaceThSet(
    popups: AppOpenPopupRow[],
  ): Promise<StoredAppOpenPopupSet | null> {
    const named = await this.prisma.$queryRaw<SetRow[]>(
      sql`SELECT key, market, popups
          FROM ${this.table}
          WHERE market = 'TH'
          ORDER BY id`,
    );
    const at = new Date().toISOString();
    const json = JSON.stringify(popups);
    if (named[0] !== undefined) {
      const rows = await this.prisma.$queryRaw<SetRow[]>(
        sql`UPDATE ${this.table}
            SET popups = ${json}::jsonb,
                updated_at = ${at}::timestamptz
            WHERE market = 'TH'
            RETURNING key, market, popups`,
      );
      return this.written(rows, () => this.findThSet());
    }
    const rows = await this.prisma.$queryRaw<SetRow[]>(
      sql`INSERT INTO ${this.table}
            (key, market, popups, created_at, updated_at)
          VALUES (
            ${LEGACY_KEY},
            ${null},
            ${json}::jsonb,
            ${at}::timestamptz,
            ${at}::timestamptz
          )
          ON CONFLICT (key) DO UPDATE SET
            popups = EXCLUDED.popups,
            updated_at = EXCLUDED.updated_at
          RETURNING key, market, popups`,
    );
    return this.written(rows, () => this.findThSet());
  }

  /**
   * The row `RETURNING` gave back. A conflict that changes nothing returns
   * no row; the set already stored is then the answer, so the overwrite
   * tests fail by the popups they read. A statement that fails still throws.
   */
  private async written(
    rows: SetRow[],
    again: () => Promise<StoredAppOpenPopupSet | null>,
  ): Promise<StoredAppOpenPopupSet> {
    const row = rows[0];
    if (row !== undefined) return toSet(row);
    const stored = await again();
    if (stored === null) throw new Error('the write returned no row');
    return stored;
  }
}

function rowOf(rows: SetRow[]): StoredAppOpenPopupSet | null {
  const row = rows[0];
  if (row === undefined) return null;
  return toSet(row);
}

function toSet(row: SetRow): StoredAppOpenPopupSet {
  const popups =
    typeof row.popups === 'string' ? JSON.parse(row.popups) : row.popups;
  const set: StoredAppOpenPopupSet = { key: row.key, popups };
  if (row.market !== null) set.market = row.market;
  return set;
}
