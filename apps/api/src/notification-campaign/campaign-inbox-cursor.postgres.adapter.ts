import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';

import {
  CampaignInboxCursorPort,
  type CampaignInboxCursorExportRow,
  type CampaignInboxReadThroughRow,
} from './campaign-inbox-cursor.port';

const TABLE = 'campaign_inbox_cursors';
const INDEX_USER = 'uniq_campaign_inbox_cursor_user';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const RELATION_OR_UNIQUE_RACE = new Set(['42P07', '23505']);

const EXPORT_COLUMNS = pgRaw(
  `id,
   to_char(read_through_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS read_through_at,
   to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at`,
);

const READ_THROUGH_COLUMNS = pgRaw(
  `id,
   to_char(read_through_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS read_through_at`,
);

type CursorExportSqlRow = {
  id: string;
  read_through_at: string | null;
  updated_at: string | null;
};

type CursorReadThroughSqlRow = {
  id: string;
  read_through_at: string | null;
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
 * `CampaignInboxCursorPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * against `0047_notification_and_campaign_tables.sql`. Uses atomic
 * `ON CONFLICT (user_id) DO UPDATE ... GREATEST(...)` so concurrent advances
 * converge monotonically on the latest `read_through_at`.
 */
export class PostgresCampaignInboxCursorAdapter extends CampaignInboxCursorPort {
  private readonly db: PgQueryExecutor;
  private readonly table: ReturnType<typeof pgTable>;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable(TABLE, schema);
  }

  async findForMember(
    userId: Types.ObjectId,
  ): Promise<CampaignInboxCursorExportRow | null> {
    if (!isValidObjectId(userId)) return null;
    const row = await this.db.queryOne<CursorExportSqlRow>(pgSql`
      SELECT ${EXPORT_COLUMNS}
      FROM ${this.table}
      WHERE user_id = ${toHex(userId)}
      LIMIT 1
    `);
    if (!row) return null;
    return {
      _id: new Types.ObjectId(row.id),
      ...(row.read_through_at !== null
        ? { read_through_at: new Date(row.read_through_at) }
        : {}),
      ...(row.updated_at !== null
        ? { updatedAt: new Date(row.updated_at) }
        : {}),
    };
  }

  async deleteForMember(userId: Types.ObjectId): Promise<number> {
    if (!isValidObjectId(userId)) return 0;
    return this.db.execute(pgSql`
      DELETE FROM ${this.table}
      WHERE user_id = ${toHex(userId)}
    `);
  }

  async findReadThroughForMember(
    userId: Types.ObjectId,
  ): Promise<CampaignInboxReadThroughRow | null> {
    if (!isValidObjectId(userId)) return null;
    const row = await this.db.queryOne<CursorReadThroughSqlRow>(pgSql`
      SELECT ${READ_THROUGH_COLUMNS}
      FROM ${this.table}
      WHERE user_id = ${toHex(userId)}
      LIMIT 1
    `);
    if (!row) return null;
    return {
      _id: new Types.ObjectId(row.id),
      ...(row.read_through_at !== null
        ? { read_through_at: new Date(row.read_through_at) }
        : {}),
    };
  }

  async advanceReadThrough(
    userId: Types.ObjectId,
    through: Date,
  ): Promise<void> {
    const id = new Types.ObjectId().toHexString();
    const nowIso = new Date().toISOString();
    const throughIso = through.toISOString();
    await this.db.execute(pgSql`
      INSERT INTO ${this.table} (
        id,
        user_id,
        read_through_at,
        created_at,
        updated_at
      ) VALUES (
        ${id},
        ${toHex(userId)},
        ${throughIso}::timestamptz,
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      ON CONFLICT (user_id) DO UPDATE
      SET read_through_at = GREATEST(
            ${this.table}.read_through_at,
            EXCLUDED.read_through_at
          ),
          updated_at = EXCLUDED.updated_at
    `);
  }

  async ensureIndexes(): Promise<void> {
    await this.db.query(pgSql`SELECT id FROM ${this.table} LIMIT 1`);
    try {
      await this.db.execute(pgSql`
        CREATE UNIQUE INDEX IF NOT EXISTS ${pgRaw(INDEX_USER)}
        ON ${this.table} (user_id)
      `);
    } catch (error) {
      const code = sqlStateOf(error);
      if (!code || !RELATION_OR_UNIQUE_RACE.has(code)) {
        throw error;
      }
    }
  }
}
