import { Types } from 'mongoose';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';

import {
  CampaignInboxItemPort,
  type CampaignInboxFeedQuery,
  type CampaignInboxFeedRow,
  type CampaignInboxItemExportRow,
} from './campaign-inbox-item.port';

const TABLE = 'campaign_inbox_items';
const INDEX_UNIQ = 'uniq_campaign_inbox_item';
const INDEX_RECENT = 'campaign_inbox_items_user_recent';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const RELATION_OR_UNIQUE_RACE = new Set(['42P07', '23505']);

const EXPORT_COLUMNS = pgRaw(
  `id, campaign_id,
   to_char(created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at`,
);

const FEED_COLUMNS = pgRaw(
  `id, user_id, campaign_id,
   to_char(created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at`,
);

type InboxExportSqlRow = {
  id: string;
  campaign_id: string;
  created_at: string | null;
};

type InboxFeedSqlRow = {
  id: string;
  user_id: string;
  campaign_id: string;
  created_at: string;
};

function isValidObjectId(value: unknown): value is Types.ObjectId | string {
  if (value instanceof Types.ObjectId) return true;
  return typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);
}

function toHex(value: Types.ObjectId | string): string {
  return value instanceof Types.ObjectId
    ? value.toHexString()
    : new Types.ObjectId(value).toHexString();
}

/**
 * `CampaignInboxItemPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * against `0047_notification_and_campaign_tables.sql`. Canonicalizes and sorts
 * batch `userIds` before `INSERT ... ON CONFLICT (campaign_id, user_id) DO NOTHING`
 * so concurrent fan-out drains never deadlock.
 */
export class PostgresCampaignInboxItemAdapter extends CampaignInboxItemPort {
  private readonly db: PgQueryExecutor;
  private readonly table: ReturnType<typeof pgTable>;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable(TABLE, schema);
  }

  async listForMember(
    userId: Types.ObjectId,
  ): Promise<CampaignInboxItemExportRow[]> {
    if (!isValidObjectId(userId)) return [];
    const rows = await this.db.query<InboxExportSqlRow>(pgSql`
      SELECT ${EXPORT_COLUMNS}
      FROM ${this.table}
      WHERE user_id = ${toHex(userId)}
      ORDER BY created_at DESC, id COLLATE "C" DESC
    `);
    return rows.map((row) => ({
      _id: new Types.ObjectId(row.id),
      campaign_id: new Types.ObjectId(row.campaign_id),
      ...(row.created_at !== null
        ? { created_at: new Date(row.created_at) }
        : {}),
    }));
  }

  async deleteForMember(userId: Types.ObjectId): Promise<number> {
    if (!isValidObjectId(userId)) return 0;
    return this.db.execute(pgSql`
      DELETE FROM ${this.table}
      WHERE user_id = ${toHex(userId)}
    `);
  }

  async listFeedPage(
    userId: Types.ObjectId,
    query: CampaignInboxFeedQuery,
  ): Promise<CampaignInboxFeedRow[]> {
    if (!isValidObjectId(userId) || query.limit <= 0) return [];
    const conditions: PgSqlFragment[] = [pgSql`user_id = ${toHex(userId)}`];
    if (query.after) {
      const afterAt = query.after.createdAt.toISOString();
      const afterId = query.after.id.toHexString();
      conditions.push(
        pgSql`(created_at < ${afterAt}::timestamptz OR (created_at = ${afterAt}::timestamptz AND id COLLATE "C" < ${afterId}))`,
      );
    }
    if (query.deliveredAfter) {
      conditions.push(
        pgSql`created_at > ${query.deliveredAfter.toISOString()}::timestamptz`,
      );
    }
    const rows = await this.db.query<InboxFeedSqlRow>(pgSql`
      SELECT ${FEED_COLUMNS}
      FROM ${this.table}
      WHERE ${pgJoin(conditions, ' AND ')}
      ORDER BY created_at DESC, id COLLATE "C" DESC
      LIMIT ${Math.trunc(query.limit)}
    `);
    return rows.map((row) => ({
      _id: new Types.ObjectId(row.id),
      user_id: new Types.ObjectId(row.user_id),
      campaign_id: new Types.ObjectId(row.campaign_id),
      created_at: new Date(row.created_at),
    }));
  }

  async findForMemberAndCampaign(
    userId: Types.ObjectId,
    campaignId: Types.ObjectId,
  ): Promise<CampaignInboxFeedRow | null> {
    if (!isValidObjectId(userId) || !isValidObjectId(campaignId)) return null;
    const row = await this.db.queryOne<InboxFeedSqlRow>(pgSql`
      SELECT ${FEED_COLUMNS}
      FROM ${this.table}
      WHERE campaign_id = ${toHex(campaignId)}
        AND user_id = ${toHex(userId)}
      LIMIT 1
    `);
    if (!row) return null;
    return {
      _id: new Types.ObjectId(row.id),
      user_id: new Types.ObjectId(row.user_id),
      campaign_id: new Types.ObjectId(row.campaign_id),
      created_at: new Date(row.created_at),
    };
  }

  async deliver(
    campaignId: Types.ObjectId,
    userIds: readonly Types.ObjectId[],
    now: Date,
  ): Promise<number> {
    if (userIds.length === 0) return 0;
    const sortedUserHexes = [...new Set(userIds.map((u) => toHex(u)))].sort();
    const rowIds = sortedUserHexes.map(() =>
      new Types.ObjectId().toHexString(),
    );
    return this.db.execute(pgSql`
      INSERT INTO ${this.table} (id, user_id, campaign_id, created_at)
      SELECT v.id, v.user_id, ${toHex(campaignId)}, ${now.toISOString()}::timestamptz
      FROM unnest(${rowIds}::text[], ${sortedUserHexes}::text[]) AS v(id, user_id)
      ON CONFLICT (campaign_id, user_id) DO NOTHING
    `);
  }

  async ensureIndexes(): Promise<void> {
    await this.db.query(pgSql`SELECT id FROM ${this.table} LIMIT 1`);
    await this.createIndexSafe(
      pgSql`CREATE UNIQUE INDEX IF NOT EXISTS ${pgRaw(INDEX_UNIQ)} ON ${this.table} (campaign_id, user_id)`,
    );
    await this.createIndexSafe(
      pgSql`CREATE INDEX IF NOT EXISTS ${pgRaw(INDEX_RECENT)} ON ${this.table} (user_id, created_at DESC, id DESC)`,
    );
  }

  private async createIndexSafe(stmt: PgSqlFragment): Promise<void> {
    try {
      await this.db.execute(stmt);
    } catch (error) {
      const code = sqlStateOf(error);
      if (!code || !RELATION_OR_UNIQUE_RACE.has(code)) {
        throw error;
      }
    }
  }
}
