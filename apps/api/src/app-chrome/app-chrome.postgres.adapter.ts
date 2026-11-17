import { raw, sqltag as sql } from '@prisma/client/runtime/client';

import type { AppChromeFeatureBadge } from '@gogocash/contracts';

import {
  TRANSACTION_MAX_WAIT_MS,
  TRANSACTION_TIMEOUT_MS,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';

import {
  AppChromePort,
  type AppChromeCell,
  type StoredAppChromeCell,
} from './app-chrome.port';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/** The Prisma client members the adapter uses. */
export type AppChromePrisma = Pick<
  PostgresTransactionClient,
  '$queryRaw' | '$executeRaw' | '$transaction'
>;

/** A row as the raw read returns it. */
interface ChromeRow {
  market: string;
  slot: string;
  destination: string;
  badge: string | null;
  updated_at: Date;
  updated_by: string;
}

/**
 * `AppChromePort` on PostgreSQL through Prisma's raw client (#6602 step P4),
 * from `data-access/postgres/migrations/0001_market_app_chrome.sql`. It does
 * the same as `MongoAppChromeAdapter`, one statement for each call that one
 * sends, every value a bound parameter. Today only tests build it: no module
 * provides it.
 *
 * `schema` is the schema to read and write when it is not the connection's
 * default. It is written into each statement as a quoted identifier, after it
 * matches `SCHEMA_NAME` (the one place an identifier is built into SQL here).
 *
 * The table's only instant is `updated_at`. `@prisma/adapter-pg` 7.10.1 sends
 * a bound `Date` as wall time with no offset, so the instant is bound as ISO
 * text and cast `::timestamptz`. It also gives a `timestamptz` back with its
 * offset overwritten, so the read selects `updated_at AT TIME ZONE 'UTC'` (a
 * `timestamp` it reads as UTC). The table has no number column and no unique
 * violation path: both writes use `ON CONFLICT`.
 */
export class PostgresAppChromeAdapter extends AppChromePort {
  private readonly table: ReturnType<typeof raw>;

  constructor(
    private readonly prisma: AppChromePrisma,
    schema?: string,
  ) {
    super();
    if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
      throw new Error('a schema name is lowercase letters, digits and _');
    }
    this.table = raw(
      schema ? `"${schema}".market_app_chrome` : 'market_app_chrome',
    );
  }

  /**
   * In write order, by `id`: the order MongoDB's natural order gives for a
   * collection that is only inserted into and updated. An update does not
   * touch `id`, so it does not move a cell. A row with no badge comes back
   * without the `badge` field, as MongoDB returns it.
   *
   * With `maxTimeMS` the read runs in a transaction that sets
   * `statement_timeout` for it (`set_config(..., true)`, local to the
   * transaction), the Postgres way to stop a read at a limit. That is two
   * statements plus the transaction's begin and commit; PostgreSQL has no
   * per-query time limit inside one statement. The server cancels the read
   * with SQLSTATE 57014 and the call throws. The limit is bound as text, so
   * a limit that is not a number reaches the server and is refused there.
   */
  async listCells(
    options: { maxTimeMS?: number } = {},
  ): Promise<StoredAppChromeCell[]> {
    const { maxTimeMS } = options;
    const rows =
      maxTimeMS === undefined
        ? await this.selectRows(this.prisma)
        : await this.prisma.$transaction(
            async (tx) => {
              await tx.$queryRaw(
                sql`SELECT set_config('statement_timeout', ${String(
                  Math.trunc(maxTimeMS),
                )}, true)`,
              );
              return this.selectRows(tx);
            },
            {
              maxWait: TRANSACTION_MAX_WAIT_MS,
              timeout: TRANSACTION_TIMEOUT_MS,
            },
          );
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
    // No badge: the column stays null and the row has no `badge` field.
    await this.prisma.$executeRaw(
      sql`INSERT INTO ${this.table}
            (market, slot, destination, badge, updated_at, updated_by)
          VALUES (
            ${cell.market}, ${cell.slot}, ${cell.destination}, NULL,
            ${cell.updated_at.toISOString()}::timestamptz, ${cell.updated_by}
          )
          ON CONFLICT (market, slot) DO NOTHING`,
    );
  }

  /**
   * `ON CONFLICT DO UPDATE`: sets every field of a stored row, as the Mongo
   * `$set` does. `market` and `slot` are the key, so they stay as they are.
   */
  async upsertCell(
    cell: AppChromeCell & { badge: AppChromeFeatureBadge },
  ): Promise<void> {
    await this.prisma.$executeRaw(
      sql`INSERT INTO ${this.table}
            (market, slot, destination, badge, updated_at, updated_by)
          VALUES (
            ${cell.market}, ${cell.slot}, ${cell.destination}, ${cell.badge},
            ${cell.updated_at.toISOString()}::timestamptz, ${cell.updated_by}
          )
          ON CONFLICT (market, slot) DO UPDATE SET
            destination = EXCLUDED.destination,
            badge = EXCLUDED.badge,
            updated_at = EXCLUDED.updated_at,
            updated_by = EXCLUDED.updated_by`,
    );
  }

  private selectRows(
    client: Pick<PostgresTransactionClient, '$queryRaw'>,
  ): Promise<ChromeRow[]> {
    return client.$queryRaw<ChromeRow[]>(
      sql`SELECT market, slot, destination, badge,
                 updated_at AT TIME ZONE 'UTC' AS updated_at, updated_by
          FROM ${this.table}
          ORDER BY id`,
    );
  }
}
