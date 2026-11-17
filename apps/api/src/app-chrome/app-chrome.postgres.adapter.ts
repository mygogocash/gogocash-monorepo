import { sql, type ColumnType, type Kysely } from 'kysely';

import type { AppChromeFeatureBadge } from '@gogocash/contracts';

import {
  AppChromePort,
  type AppChromeCell,
  type StoredAppChromeCell,
} from './app-chrome.port';

/**
 * The `market_app_chrome` table, from
 * `data-access/postgres/migrations/0001_market_app_chrome.sql`.
 */
interface MarketAppChromeTable {
  /**
   * Write order, set by the database: never inserted or updated. `bigint`
   * comes back from the driver as a string.
   */
  id: ColumnType<string, never, never>;
  market: string;
  slot: string;
  destination: string;
  badge: string | null;
  updated_at: ColumnType<Date, Date, Date>;
  updated_by: string;
}

/** What the adapter needs to know of the database. */
export interface AppChromeDatabase {
  market_app_chrome: MarketAppChromeTable;
}

/**
 * `AppChromePort` on PostgreSQL, Kysely on `pg` (#6589 Part 1). It does the
 * same as `MongoAppChromeAdapter`, one statement for each call that one sends.
 * Today only tests build it: no module provides it.
 *
 * To read and write in a schema other than the connection's default, pass
 * `db.withSchema(name)`.
 */
export class PostgresAppChromeAdapter extends AppChromePort {
  constructor(private readonly db: Kysely<AppChromeDatabase>) {
    super();
  }

  /**
   * In write order, by `id`: the order MongoDB's natural order gives for a
   * collection that is only inserted into and updated. An update does not
   * touch `id`, so it does not move a cell. A row with no badge comes back
   * without the `badge` field, as MongoDB returns it.
   *
   * With `maxTimeMS` the read runs in a transaction that sets
   * `statement_timeout` for it (`SET LOCAL`), the Postgres way to stop a read
   * at a limit. That is two statements plus the transaction's begin and
   * commit; PostgreSQL has no per-query time limit inside one statement.
   * The server cancels the read with SQLSTATE 57014 and the call throws.
   */
  async listCells(
    options: { maxTimeMS?: number } = {},
  ): Promise<StoredAppChromeCell[]> {
    const { maxTimeMS } = options;
    const rows =
      maxTimeMS === undefined
        ? await this.selectRows(this.db)
        : await this.db.transaction().execute(async (trx) => {
            // `true` keeps the setting to this transaction.
            await sql`SELECT set_config('statement_timeout', ${String(
              Math.trunc(maxTimeMS),
            )}, true)`.execute(trx);
            return this.selectRows(trx);
          });
    return rows.map((row) => {
      const { badge, ...rest } = row;
      return badge === null ? rest : { ...rest, badge };
    });
  }

  /**
   * `ON CONFLICT DO NOTHING` on the (market, slot) constraint: a stored row
   * keeps every field, and two seeds racing on an empty table leave one row.
   * Any other failure, a null in a required column say, still throws.
   */
  async insertCellIfAbsent(cell: AppChromeCell): Promise<void> {
    await this.db
      .insertInto('market_app_chrome')
      .values({
        market: cell.market,
        slot: cell.slot,
        destination: cell.destination,
        // No badge: the column stays null and the row has no `badge` field.
        badge: null,
        updated_at: cell.updated_at,
        updated_by: cell.updated_by,
      })
      .onConflict((oc) => oc.columns(['market', 'slot']).doNothing())
      .execute();
  }

  /**
   * `ON CONFLICT DO UPDATE`: sets every field of a stored row, as the Mongo
   * `$set` does. `market` and `slot` are the key, so they stay as they are.
   */
  async upsertCell(
    cell: AppChromeCell & { badge: AppChromeFeatureBadge },
  ): Promise<void> {
    await this.db
      .insertInto('market_app_chrome')
      .values({
        market: cell.market,
        slot: cell.slot,
        destination: cell.destination,
        badge: cell.badge,
        updated_at: cell.updated_at,
        updated_by: cell.updated_by,
      })
      .onConflict((oc) =>
        oc.columns(['market', 'slot']).doUpdateSet({
          destination: cell.destination,
          badge: cell.badge,
          updated_at: cell.updated_at,
          updated_by: cell.updated_by,
        }),
      )
      .execute();
  }

  private selectRows(db: Kysely<AppChromeDatabase>) {
    return db
      .selectFrom('market_app_chrome')
      .select([
        'market',
        'slot',
        'destination',
        'badge',
        'updated_at',
        'updated_by',
      ])
      .orderBy('id')
      .execute();
  }
}
