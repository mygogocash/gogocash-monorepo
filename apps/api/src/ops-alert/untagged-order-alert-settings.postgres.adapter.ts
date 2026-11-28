import { raw, sqltag as sql } from '@prisma/client/runtime/client';

import type { PostgresTransactionClient } from 'src/data-access/postgres/transaction.postgres.adapter';

import {
  UntaggedOrderAlertSettingsPort,
  type StoredUntaggedOrderAlertSettings,
  type UntaggedOrderAlertSettingsWrite,
} from './untagged-order-alert-settings.port';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/**
 * The singleton id. The same spelling as `UNTAGGED_ORDER_ALERT_SETTINGS_ID`
 * in the Mongoose schema. The schema module is not imported here: it loads
 * the model.
 */
const SINGLETON_ID = 'singleton';

/** UTC wall time, with the offset, so a `Date` parses it in any process zone. */
const UTC_STAMP = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

/** The Prisma client members the adapter uses. */
export type UntaggedOrderAlertSettingsPrisma = Pick<
  PostgresTransactionClient,
  '$queryRaw' | '$executeRaw'
>;

/** A row as the raw read returns it. Instants are UTC text, not Dates. */
interface SettingsRow {
  id: string;
  weekly_threshold: number;
  alert_enabled: boolean;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  extra: unknown;
}

/**
 * `UntaggedOrderAlertSettingsPort` on PostgreSQL through Prisma's raw client
 * (#6416 Part 1e), from
 * `data-access/postgres/migrations/0010_untagged_order_alert_settings.sql`.
 * It does the same as `MongoUntaggedOrderAlertSettingsAdapter`: one read of
 * the singleton, and one upsert that sets the three fields. Today only tests
 * build it: no module provides it.
 *
 * `schema` is the schema to read and write when it is not the connection's
 * default. It is written into each statement as a quoted identifier, after it
 * matches `SCHEMA_NAME` (the one place an identifier is built into SQL here).
 *
 * `@prisma/adapter-pg` 7.10.1 sends a bound `Date` as wall time with no
 * offset, so each instant is bound as ISO text and cast `::timestamptz`. A
 * `timestamptz` read back through that driver is shifted by the process zone,
 * so the read selects `to_char(col AT TIME ZONE 'UTC', ...)` and parses the
 * `Z` text with `new Date`. `extra` is the keys MongoDB kept that the schema
 * does not name. The upsert does not set it, and it does not set `created_at`
 * again.
 *
 * `read` is an equality on `id`, served by
 * `uniq_untagged_order_alert_settings_id`. `ORDER BY row_id` does not change
 * that one row. It makes a read with the predicate removed return the oldest
 * row, so a decoy stored first fails the answer. `update` is
 * `INSERT ... ON CONFLICT (id) DO UPDATE` with no `WHERE`: the last write
 * wins, including one whose `updated_at` is equal or earlier.
 */
export class PostgresUntaggedOrderAlertSettingsAdapter extends UntaggedOrderAlertSettingsPort {
  private readonly table: ReturnType<typeof raw>;

  constructor(
    private readonly prisma: UntaggedOrderAlertSettingsPrisma,
    schema?: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    super();
    if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
      throw new Error('a schema name is lowercase letters, digits and _');
    }
    this.table = raw(
      schema
        ? `"${schema}".untagged_order_alert_settings`
        : 'untagged_order_alert_settings',
    );
  }

  /** The singleton, or null when it has never been saved. */
  async read(): Promise<StoredUntaggedOrderAlertSettings | null> {
    const rows = await this.prisma.$queryRaw<SettingsRow[]>(
      sql`SELECT id, weekly_threshold, alert_enabled, updated_by, extra,
                 to_char(created_at AT TIME ZONE 'UTC', ${UTC_STAMP}) AS created_at,
                 to_char(updated_at AT TIME ZONE 'UTC', ${UTC_STAMP}) AS updated_at
          FROM ${this.table}
          WHERE id = ${SINGLETON_ID}
          ORDER BY row_id`,
    );
    const row = rows[0];
    if (row === undefined) return null;
    const createdAt = new Date(row.created_at);
    const updatedAt = new Date(row.updated_at);
    return {
      ...plainExtra(row.extra),
      _id: row.id,
      weekly_threshold: Number(row.weekly_threshold),
      alert_enabled: row.alert_enabled,
      ...(row.updated_by !== null ? { updated_by: row.updated_by } : {}),
      createdAt,
      updatedAt,
    };
  }

  /**
   * Creates the singleton or replaces the three fields. `created_at` and
   * `extra` stay as they were on a row that already exists. A second id is
   * not written: the table's CHECK refuses it.
   */
  async update(row: UntaggedOrderAlertSettingsWrite): Promise<void> {
    const at = this.now().toISOString();
    await this.prisma.$executeRaw(
      sql`INSERT INTO ${this.table}
            (id, weekly_threshold, alert_enabled, updated_by, created_at, updated_at)
          VALUES (
            ${SINGLETON_ID},
            ${row.weekly_threshold},
            ${row.alert_enabled},
            ${row.updated_by},
            ${at}::timestamptz,
            ${at}::timestamptz
          )
          ON CONFLICT (id) DO UPDATE SET
            weekly_threshold = EXCLUDED.weekly_threshold,
            alert_enabled = EXCLUDED.alert_enabled,
            updated_by = EXCLUDED.updated_by,
            updated_at = EXCLUDED.updated_at`,
    );
  }
}

/** Keys the document kept that the columns do not name. Not an array or a Date. */
function plainExtra(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] = inner;
  }
  return out;
}
