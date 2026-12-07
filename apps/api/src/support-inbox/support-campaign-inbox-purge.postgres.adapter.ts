import { Types } from 'mongoose';

import {
  pgJoin,
  pgSql,
  pgTable,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import {
  parseObjectIdHex,
  supportExecutor,
} from './support-inbox-postgres.shared';
import {
  SupportCampaignInboxPurgePort,
  type SupportCampaignInboxExpiredPage,
  type SupportCampaignInboxTarget,
} from './support-campaign-inbox-purge.port';

type IdRow = { id: string };
type CountRow = { total: number };

function objectIdSecondBoundHex(cutoff: Date): string {
  const seconds = Math.floor(cutoff.getTime() / 1000) >>> 0;
  return `${seconds.toString(16).padStart(8, '0')}0000000000000000`;
}

/**
 * Direct-`pg` PostgreSQL adapter for `SupportCampaignInboxPurgePort`
 * (`0047_notification_campaigns_and_inbox.sql`: `campaign_inbox_items` and
 * `campaign_inbox_cursors`).
 */
export class PostgresSupportCampaignInboxPurgeAdapter extends SupportCampaignInboxPurgePort {
  private readonly db: PgQueryExecutor;
  private readonly itemsTable: PgRawSql;
  private readonly cursorsTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = supportExecutor(connection);
    this.itemsTable = pgTable('campaign_inbox_items', schema);
    this.cursorsTable = pgTable('campaign_inbox_cursors', schema);
  }

  async countExpired(
    target: SupportCampaignInboxTarget,
    cutoff: Date,
    limit: number | null,
  ): Promise<number> {
    const table = this.tableOf(target);
    const where = this.whereAfter(target, cutoff, null);
    if (limit === null) {
      const row = await this.db.queryOne<CountRow>(pgSql`
        SELECT COUNT(*)::int AS total
        FROM ${table}
        WHERE ${where}
      `);
      return row?.total ?? 0;
    }
    const row = await this.db.queryOne<CountRow>(pgSql`
      SELECT COUNT(*)::int AS total
      FROM (
        SELECT 1
        FROM ${table}
        WHERE ${where}
        LIMIT ${limit}
      ) AS capped
    `);
    return row?.total ?? 0;
  }

  async listExpiredIds(
    target: SupportCampaignInboxTarget,
    page: SupportCampaignInboxExpiredPage,
  ): Promise<Types.ObjectId[]> {
    const table = this.tableOf(target);
    const where = this.whereAfter(target, page.cutoff, page.after);
    const rows = await this.db.query<IdRow>(pgSql`
      SELECT id
      FROM ${table}
      WHERE ${where}
      ORDER BY id COLLATE "C" ASC
      LIMIT ${page.limit}
    `);
    return rows.map((row) => new Types.ObjectId(row.id));
  }

  async deleteExpired(
    target: SupportCampaignInboxTarget,
    cutoff: Date,
    ids: readonly Types.ObjectId[],
  ): Promise<number> {
    if (ids.length === 0) return 0;
    const hexIds = [
      ...new Set(
        ids.map((id) => parseObjectIdHex(id.toHexString(), 'expiredId')),
      ),
    ];
    const table = this.tableOf(target);
    const timeWhere = this.expiryTimeWhere(target, cutoff);
    return await this.db.execute(pgSql`
      DELETE FROM ${table}
      WHERE id = ANY(${hexIds}::text[])
        AND ${timeWhere}
    `);
  }

  async hasExpiredAfter(
    target: SupportCampaignInboxTarget,
    cutoff: Date,
    after: Types.ObjectId | null,
  ): Promise<boolean> {
    const table = this.tableOf(target);
    const where = this.whereAfter(target, cutoff, after);
    const rows = await this.db.query<IdRow>(pgSql`
      SELECT id
      FROM ${table}
      WHERE ${where}
      ORDER BY id COLLATE "C" ASC
      LIMIT 1
    `);
    return rows.length > 0;
  }

  private tableOf(target: SupportCampaignInboxTarget): PgRawSql {
    return target === 'items' ? this.itemsTable : this.cursorsTable;
  }

  private expiryTimeWhere(
    target: SupportCampaignInboxTarget,
    cutoff: Date,
  ): PgSqlFragment {
    const cutoffIso = cutoff.toISOString();
    if (target === 'items') {
      return pgSql`created_at < ${cutoffIso}::timestamptz`;
    }
    return pgSql`read_through_at < ${cutoffIso}::timestamptz AND updated_at IS NOT NULL AND updated_at < ${cutoffIso}::timestamptz`;
  }

  private whereAfter(
    target: SupportCampaignInboxTarget,
    cutoff: Date,
    after: Types.ObjectId | null,
  ): PgSqlFragment {
    const clauses: PgSqlFragment[] = [this.expiryTimeWhere(target, cutoff)];
    if (target === 'items') {
      clauses.push(pgSql`id < ${objectIdSecondBoundHex(cutoff)}`);
    }
    if (after !== null) {
      const afterHex = parseObjectIdHex(after.toHexString(), 'after');
      clauses.push(pgSql`id > ${afterHex}`);
    }
    return pgJoin(clauses, ' AND ');
  }
}
