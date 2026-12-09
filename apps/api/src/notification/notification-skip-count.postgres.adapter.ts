import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  indexFacts,
  matchesBtreeIndex,
  newObjectIdHex,
  relationKind,
} from './notification.postgres.helpers';
import {
  NotificationSkipCountPort,
  type EmailSkipGroup,
  type NotificationSkipCountKey,
} from './notification-skip-count.port';

const TABLE = 'notification_skip_counts';
const UNIQUE_KEY_COLUMNS = [
  { name: 'day', descending: false },
  { name: 'event_key', descending: false },
  { name: 'channel', descending: false },
  { name: 'reason', descending: false },
] as const;

type SkipGroupRow = {
  event_key: string;
  channel: string;
  reason: string;
  count: string | number | bigint;
  first_day: string | null;
};

/**
 * `NotificationSkipCountPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `notification_skip_counts` (`0047_notification_and_campaign_tables.sql`).
 */
export class PostgresNotificationSkipCountAdapter extends NotificationSkipCountPort {
  private readonly db: PgPoolExecutor;
  private readonly schemaName: string | undefined;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.schemaName = schema;
    this.table = pgTable(TABLE, schema);
  }

  async increment(
    key: NotificationSkipCountKey,
    options: { maxTimeMS: number },
  ): Promise<void> {
    const timeoutMs = Math.max(0, options.maxTimeMS);
    const id = newObjectIdHex();
    await this.db.runWithStatementTimeout(`${timeoutMs}ms`, (tx) =>
      tx.execute(pgSql`
        INSERT INTO ${this.table} (id, day, event_key, channel, reason, count)
        VALUES (${id}, ${key.day}, ${key.event_key}, ${key.channel}, ${key.reason}, 1)
        ON CONFLICT (day, event_key, channel, reason)
        DO UPDATE SET count = ${this.table}.count + 1
      `),
    );
  }

  async uniqueKeyReady(options?: { maxTimeMS: number }): Promise<boolean> {
    const check = async (
      exec: Pick<PgPoolExecutor, 'query'>,
    ): Promise<boolean> => {
      const kind = await relationKind(
        exec as PgPoolExecutor,
        TABLE,
        this.schemaName,
      );
      if (kind === null) return false;
      await exec.query(pgSql`SELECT day FROM ${this.table} LIMIT 1`);
      const facts = await indexFacts(
        exec as PgPoolExecutor,
        TABLE,
        this.schemaName,
      );
      return facts.some((fact) =>
        matchesBtreeIndex(fact, { unique: true, columns: UNIQUE_KEY_COLUMNS }),
      );
    };

    if (options === undefined) {
      return check(this.db);
    }
    const timeoutMs = Math.max(0, options.maxTimeMS);
    return this.db.runWithStatementTimeout(`${timeoutMs}ms`, (tx) => check(tx));
  }

  async skipTotalsByMessage(
    window: { fromDay: string; toDay: string },
    options: { maxTimeMS: number },
  ): Promise<EmailSkipGroup[]> {
    const timeoutMs = Math.max(0, options.maxTimeMS);
    const rows = await this.db.runWithStatementTimeout(`${timeoutMs}ms`, (tx) =>
      tx.query<SkipGroupRow>(pgSql`
        SELECT event_key,
               channel,
               reason,
               sum(count)::bigint AS count,
               min(day) AS first_day
        FROM ${this.table}
        WHERE day >= ${window.fromDay}
          AND day <= ${window.toDay}
        GROUP BY event_key, channel, reason
      `),
    );
    return rows.map((row) => ({
      _id: {
        event_key: row.event_key,
        channel: row.channel,
        reason: row.reason,
      },
      count: Number(row.count),
      first_day: row.first_day,
    }));
  }
}
