import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  AppOpenPopupPort,
  type AppOpenPopupRow,
  type StoredAppOpenPopupSet,
} from './app-open-popup.port';

/**
 * The legacy singleton's key. The same spelling as `APP_OPEN_POPUP_SET_KEY`
 * in the Mongoose schema. The schema module is not imported here: it loads
 * the model.
 */
const LEGACY_KEY = 'default';

/** A row as the raw read returns it. `market` is null when the set has none. */
type SetRow = {
  key: string;
  market: string | null;
  popups: unknown;
};

/**
 * `AppOpenPopupPort` on PostgreSQL through direct `pg` (`pg-sql.ts`, #6410 Part
 * 2a, #6529 3A), from `data-access/postgres/migrations/0009_app_open_popup_sets.sql`.
 * It does the same as `MongoAppOpenPopupAdapter`: the same filters, one
 * statement for each read, and a write that returns the set afterwards.
 */
export class PostgresAppOpenPopupAdapter extends AppOpenPopupPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable('app_open_popup_sets', schema);
  }

  /** The set whose market is this exact code, or null. `'th'` is not `'TH'`. */
  async findMarketSet(market: string): Promise<StoredAppOpenPopupSet | null> {
    const rows = await this.db.query<SetRow>(
      pgSql`SELECT key, market, popups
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
    const named = await this.db.query<SetRow>(
      pgSql`SELECT key, market, popups
            FROM ${this.table}
            WHERE market = 'TH'
            ORDER BY id`,
    );
    const th = rowOf(named);
    if (th !== null) return th;
    const legacy = await this.db.query<SetRow>(
      pgSql`SELECT key, market, popups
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
    const rows = await this.db.query<SetRow>(
      pgSql`INSERT INTO ${this.table}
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
    const named = await this.db.query<SetRow>(
      pgSql`SELECT key, market, popups
            FROM ${this.table}
            WHERE market = 'TH'
            ORDER BY id`,
    );
    const at = new Date().toISOString();
    const json = JSON.stringify(popups);
    if (named[0] !== undefined) {
      const rows = await this.db.query<SetRow>(
        pgSql`UPDATE ${this.table}
              SET popups = ${json}::jsonb,
                  updated_at = ${at}::timestamptz
              WHERE market = 'TH'
              RETURNING key, market, popups`,
      );
      return this.written(rows, () => this.findThSet());
    }
    const rows = await this.db.query<SetRow>(
      pgSql`INSERT INTO ${this.table}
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
