import { raw, sqltag as sql } from '@prisma/client/runtime/client';

import {
  TRANSACTION_MAX_WAIT_MS,
  TRANSACTION_TIMEOUT_MS,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';

import {
  ShopOrdersWatchRunsPort,
  type ShopOrdersWatchRunShopWrite,
  type ShopOrdersWatchRunWrite,
} from './shop-orders-watch-runs.port';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/**
 * The list cap and the read limit. The same literals as
 * `MongoShopOrdersWatchRunsAdapter`. Not imported from it, and not from the
 * contract, so a shared constant cannot hide a drift.
 */
const LIST_LIMIT = 30;
const READ_LIMIT_MS = 3000;

/**
 * Judged shops kept on a write. The service already slices to this before
 * it calls the port. A longer array keeps this prefix, in the order given.
 */
const SHOP_CAP = 100;

/** Shop fields the mongoose schema stores. Any other key is dropped, as strict mode drops it. */
const SHOP_KEYS = [
  'source',
  'offer_id',
  'shop',
  'verdict',
  'baseline_taps',
  'baseline_orders',
  'recent_taps',
  'recent_orders',
  'expected',
  'drop',
  'z',
] as const;

/** `to_char` of a UTC clock reading, which `new Date` parses in any process zone. */
const UTC_INSTANT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

/** The Prisma client members the adapter uses. */
export type ShopOrdersWatchRunsPrisma = Pick<
  PostgresTransactionClient,
  '$queryRaw' | '$executeRaw' | '$transaction'
>;

type QueryClient = Pick<PostgresTransactionClient, '$queryRaw'>;

/** A row as the raw read returns it. Instants are UTC text, not driver dates. */
interface RunRow {
  day: string;
  ran_at: string | null;
  mode: string | null;
  status: string | null;
  tap_read_reason: string | null;
  baseline_start: string | null;
  recent_start: string | null;
  recent_end: string | null;
  programmes: number | null;
  judged: number | null;
  flagged: number | null;
  near_misses: number | null;
  shops?: unknown;
  shops_left_out: number | null;
  extra?: unknown;
}

/**
 * `ShopOrdersWatchRunsPort` on PostgreSQL through Prisma's raw client
 * (#6416 Part 1d), from
 * `data-access/postgres/migrations/0010_shop_orders_watch_runs.sql`. It does
 * the same as `MongoShopOrdersWatchRunsAdapter`: replace one day, delete
 * strictly older day keys, the newest 30 without shops, and one day in full.
 * Today only tests build it: no module provides it.
 *
 * `schema` is the schema to read and write when it is not the connection's
 * default. It is written into each statement as a quoted identifier, after it
 * matches `SCHEMA_NAME` (the one place an identifier is built into SQL here).
 *
 * `@prisma/adapter-pg` 7.10.1 sends a bound `Date` as wall time with no
 * offset, so each instant is bound as ISO text and cast `::timestamptz`. A
 * `timestamptz` read back through that driver can have its offset
 * overwritten, so each read selects `to_char(<column> AT TIME ZONE 'UTC', ...)`
 * and the adapter parses that UTC text with `new Date`. `shops` is bound as
 * JSON text and cast `::jsonb`, which keeps the array order. The first 100
 * shops are kept.
 *
 * `findDay` is an equality on `day`, served by `uniq_shop_orders_watch_runs_day`.
 * `ORDER BY id` does not change that one row. It makes a read with the
 * predicate removed return the oldest row, so a decoy stored first fails the
 * answer. `listNewest` is `ORDER BY day DESC LIMIT 30` on that same unique
 * index. `deleteOlderThan` is `day < $1` on it. `replaceDay` is
 * `INSERT ... ON CONFLICT (day) DO UPDATE` with no `WHERE`, so the last write
 * wins, including one whose `ran_at` is earlier or equal.
 */
export class PostgresShopOrdersWatchRunsAdapter extends ShopOrdersWatchRunsPort {
  private readonly table: ReturnType<typeof raw>;

  constructor(
    private readonly prisma: ShopOrdersWatchRunsPrisma,
    schema?: string,
  ) {
    super();
    if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
      throw new Error('a schema name is lowercase letters, digits and _');
    }
    this.table = raw(
      schema ? `"${schema}".shop_orders_watch_runs` : 'shop_orders_watch_runs',
    );
  }

  /**
   * `INSERT ... ON CONFLICT (day) DO UPDATE` with no `WHERE`: every column of
   * the day is replaced, as MongoDB `replaceOne` replaces the document. An
   * earlier or equal `ran_at` still wins. `extra` is cleared, which drops a
   * field the new document does not have.
   */
  async replaceDay(doc: ShopOrdersWatchRunWrite): Promise<void> {
    const shops = JSON.stringify(shopsForStore(doc.shops));
    const ranAt = doc.ran_at.toISOString();
    const baseline = doc.baseline_start.toISOString();
    const recentStart = doc.recent_start.toISOString();
    const recentEnd = doc.recent_end.toISOString();
    await this.prisma.$executeRaw(
      sql`INSERT INTO ${this.table}
            (day, ran_at, mode, status, tap_read_reason, baseline_start,
             recent_start, recent_end, programmes, judged, flagged,
             near_misses, shops, shops_left_out, extra)
          VALUES (
            ${doc._id},
            ${ranAt}::timestamptz,
            ${doc.mode},
            ${doc.status},
            ${doc.tap_read_reason ?? null},
            ${baseline}::timestamptz,
            ${recentStart}::timestamptz,
            ${recentEnd}::timestamptz,
            ${doc.programmes},
            ${doc.judged},
            ${doc.flagged},
            ${doc.near_misses},
            ${shops}::jsonb,
            ${doc.shops_left_out},
            NULL
          )
          ON CONFLICT (day) DO UPDATE SET
            ran_at = EXCLUDED.ran_at,
            mode = EXCLUDED.mode,
            status = EXCLUDED.status,
            tap_read_reason = EXCLUDED.tap_read_reason,
            baseline_start = EXCLUDED.baseline_start,
            recent_start = EXCLUDED.recent_start,
            recent_end = EXCLUDED.recent_end,
            programmes = EXCLUDED.programmes,
            judged = EXCLUDED.judged,
            flagged = EXCLUDED.flagged,
            near_misses = EXCLUDED.near_misses,
            shops = EXCLUDED.shops,
            shops_left_out = EXCLUDED.shops_left_out,
            extra = EXCLUDED.extra`,
    );
  }

  /** Days whose key is strictly older than `beforeDay`. The cutoff day stays. */
  async deleteOlderThan(beforeDay: string): Promise<void> {
    await this.prisma.$executeRaw(
      sql`DELETE FROM ${this.table} WHERE day < ${beforeDay}`,
    );
  }

  /** The newest 30 days, without their shops, `day` descending. */
  async listNewest(): Promise<Array<Record<string, unknown>>> {
    const rows = await this.limited((tx) =>
      tx.$queryRaw<RunRow[]>(
        sql`SELECT day,
                   to_char(ran_at AT TIME ZONE 'UTC', ${UTC_INSTANT}) AS ran_at,
                   mode, status, tap_read_reason,
                   to_char(baseline_start AT TIME ZONE 'UTC', ${UTC_INSTANT}) AS baseline_start,
                   to_char(recent_start AT TIME ZONE 'UTC', ${UTC_INSTANT}) AS recent_start,
                   to_char(recent_end AT TIME ZONE 'UTC', ${UTC_INSTANT}) AS recent_end,
                   programmes, judged, flagged, near_misses, shops_left_out, extra
            FROM ${this.table}
            ORDER BY day DESC
            LIMIT ${LIST_LIMIT}::int`,
      ),
    );
    return rows.map((row) => toRow(row, false));
  }

  /** One day in full, or null. `'ab'` is not `'Ab'`. */
  async findDay(day: string): Promise<Record<string, unknown> | null> {
    const rows = await this.limited((tx) =>
      tx.$queryRaw<RunRow[]>(
        sql`SELECT day,
                   to_char(ran_at AT TIME ZONE 'UTC', ${UTC_INSTANT}) AS ran_at,
                   mode, status, tap_read_reason,
                   to_char(baseline_start AT TIME ZONE 'UTC', ${UTC_INSTANT}) AS baseline_start,
                   to_char(recent_start AT TIME ZONE 'UTC', ${UTC_INSTANT}) AS recent_start,
                   to_char(recent_end AT TIME ZONE 'UTC', ${UTC_INSTANT}) AS recent_end,
                   programmes, judged, flagged, near_misses, shops,
                   shops_left_out, extra
            FROM ${this.table}
            WHERE day = ${day}
            ORDER BY id`,
      ),
    );
    const row = rows[0];
    if (row === undefined) return null;
    return toRow(row, true);
  }

  /**
   * One read inside a transaction whose `statement_timeout` is the 3000 ms
   * literal. PostgreSQL has no per-query limit inside one statement, so the
   * limit is a second statement, local to the transaction. The server
   * cancels the read with SQLSTATE 57014 and the call throws.
   */
  private limited<T>(read: (tx: QueryClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw(
          sql`SELECT set_config('statement_timeout', ${String(READ_LIMIT_MS)}, true)`,
        );
        return read(tx);
      },
      {
        maxWait: TRANSACTION_MAX_WAIT_MS,
        timeout: TRANSACTION_TIMEOUT_MS,
      },
    );
  }
}

function shopsForStore(
  shops: ShopOrdersWatchRunShopWrite[],
): Array<Record<string, unknown>> {
  return shops.slice(0, SHOP_CAP).map((shop) => {
    const out: Record<string, unknown> = {};
    for (const key of SHOP_KEYS) out[key] = shop[key];
    return out;
  });
}

function instant(value: string | null): Date | null {
  if (value === null || value === '') return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function toRow(row: RunRow, withShops: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = { _id: row.day };
  const ranAt = instant(row.ran_at);
  if (ranAt !== null) out.ran_at = ranAt;
  if (row.mode !== null) out.mode = row.mode;
  if (row.status !== null) out.status = row.status;
  if (row.tap_read_reason !== null) out.tap_read_reason = row.tap_read_reason;
  const baseline = instant(row.baseline_start);
  if (baseline !== null) out.baseline_start = baseline;
  const recentStart = instant(row.recent_start);
  if (recentStart !== null) out.recent_start = recentStart;
  const recentEnd = instant(row.recent_end);
  if (recentEnd !== null) out.recent_end = recentEnd;
  if (row.programmes !== null) out.programmes = row.programmes;
  if (row.judged !== null) out.judged = row.judged;
  if (row.flagged !== null) out.flagged = row.flagged;
  if (row.near_misses !== null) out.near_misses = row.near_misses;
  if (withShops && row.shops !== null && row.shops !== undefined) {
    out.shops = parsed(row.shops);
  }
  if (row.shops_left_out !== null) out.shops_left_out = row.shops_left_out;
  const extra = parsed(row.extra);
  if (extra !== null && typeof extra === 'object' && !Array.isArray(extra)) {
    for (const [key, value] of Object.entries(
      extra as Record<string, unknown>,
    )) {
      if (out[key] === undefined) out[key] = value;
    }
  }
  return out;
}
