import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  UntaggedOrderAlertSettingsPort,
  type StoredUntaggedOrderAlertSettings,
  type UntaggedOrderAlertSettingsWrite,
} from './untagged-order-alert-settings.port';

/**
 * The singleton id. The same spelling as `UNTAGGED_ORDER_ALERT_SETTINGS_ID`
 * in the Mongoose schema. The schema module is not imported here: it loads
 * the model.
 */
const SINGLETON_ID = 'singleton';

/** UTC wall time, with the offset, so a `Date` parses it in any process zone. */
const UTC_STAMP = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

/** A row as the raw read returns it. Instants are UTC text, not Dates. */
type SettingsRow = {
  id: string;
  weekly_threshold: number;
  alert_enabled: boolean;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  extra: unknown;
};

/**
 * `UntaggedOrderAlertSettingsPort` on PostgreSQL through direct `pg` (`pg-sql.ts`,
 * #6416 Part 1e, #6529 3A), from
 * `data-access/postgres/migrations/0015_untagged_order_alert_settings.sql`.
 * It does the same as `MongoUntaggedOrderAlertSettingsAdapter`: one read of
 * the singleton, and one upsert that sets the three fields.
 */
export class PostgresUntaggedOrderAlertSettingsAdapter extends UntaggedOrderAlertSettingsPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(
    connection: PgConnection,
    schema?: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable('untagged_order_alert_settings', schema);
  }

  /** The singleton, or null when it has never been saved. */
  async read(): Promise<StoredUntaggedOrderAlertSettings | null> {
    const rows = await this.db.query<SettingsRow>(
      pgSql`SELECT id, weekly_threshold, alert_enabled, updated_by, extra,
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
    await this.db.execute(
      pgSql`INSERT INTO ${this.table}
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
