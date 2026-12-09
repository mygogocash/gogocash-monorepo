import type { Types } from 'mongoose';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import {
  newObjectIdHex,
  parseOptionalPgDate,
  pgUtcSelect,
  requireObjectIdHex,
  toObjectId,
} from './notification.postgres.helpers';
import {
  NotificationPreferencePort,
  type NotificationPreferenceChannelFlag,
  type NotificationPreferenceRow,
  type NotificationPreferenceSet,
} from './notification-preference.port';

const TABLE = 'notification_preferences';

type PreferencePgRow = {
  id: string;
  user_id: string;
  email_enabled: boolean;
  line_enabled: boolean;
  push_enabled: boolean;
  marketing_in_app_enabled: boolean | null;
  created_at: string | null;
  updated_at: string | null;
};

function decodePreferenceRow(row: PreferencePgRow): NotificationPreferenceRow {
  const out: NotificationPreferenceRow = {
    _id: toObjectId(row.id),
    user_id: toObjectId(row.user_id),
    email_enabled: row.email_enabled,
    line_enabled: row.line_enabled,
    push_enabled: row.push_enabled,
  };
  if (row.marketing_in_app_enabled !== null) {
    out.marketing_in_app_enabled = row.marketing_in_app_enabled;
  }
  const createdAt = parseOptionalPgDate(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = parseOptionalPgDate(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

function channelColumn(field: NotificationPreferenceChannelFlag): PgRawSql {
  if (field === 'push_enabled') return pgRaw('"push_enabled"');
  if (field === 'email_enabled') return pgRaw('"email_enabled"');
  throw new Error(`Unsupported preference channel flag: ${String(field)}`);
}

/**
 * `NotificationPreferencePort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `notification_preferences` (`0045_user_identity_and_erasure_tables.sql`).
 */
export class PostgresNotificationPreferenceAdapter extends NotificationPreferencePort {
  private readonly db: PgPoolExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.table = pgTable(TABLE, schema);
  }

  async findByUser(
    userId: Types.ObjectId,
  ): Promise<NotificationPreferenceRow | null> {
    const hex = requireObjectIdHex(userId);
    const row = await this.db.queryOne<PreferencePgRow>(pgSql`
      SELECT id,
             user_id,
             email_enabled,
             line_enabled,
             push_enabled,
             marketing_in_app_enabled,
             ${pgUtcSelect('created_at')},
             ${pgUtcSelect('updated_at')}
      FROM ${this.table}
      WHERE user_id = ${hex}
      LIMIT 1
    `);
    return row ? decodePreferenceRow(row) : null;
  }

  async upsert(
    userId: Types.ObjectId,
    set: NotificationPreferenceSet,
  ): Promise<NotificationPreferenceRow | null> {
    const id = newObjectIdHex();
    const userHex = requireObjectIdHex(userId);
    const nowIso = new Date().toISOString();

    const assignments: PgSqlFragment[] = [];
    if (set.email_enabled !== undefined) {
      assignments.push(pgSql`email_enabled = ${set.email_enabled}`);
    }
    if (set.line_enabled !== undefined) {
      assignments.push(pgSql`line_enabled = ${set.line_enabled}`);
    }
    if (set.push_enabled !== undefined) {
      assignments.push(pgSql`push_enabled = ${set.push_enabled}`);
    }
    if (set.marketing_in_app_enabled !== undefined) {
      assignments.push(
        pgSql`marketing_in_app_enabled = ${set.marketing_in_app_enabled}`,
      );
    }
    assignments.push(pgSql`updated_at = ${nowIso}::timestamptz`);

    const row = await this.db.queryOne<PreferencePgRow>(pgSql`
      INSERT INTO ${this.table} (
        id,
        user_id,
        email_enabled,
        line_enabled,
        push_enabled,
        marketing_in_app_enabled,
        created_at,
        updated_at
      )
      VALUES (
        ${id},
        ${userHex},
        ${set.email_enabled ?? false},
        ${set.line_enabled ?? false},
        ${set.push_enabled ?? false},
        ${set.marketing_in_app_enabled ?? null},
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      ON CONFLICT (user_id) DO UPDATE SET
        ${pgJoin(assignments, ', ')}
      RETURNING id,
                user_id,
                email_enabled,
                line_enabled,
                push_enabled,
                marketing_in_app_enabled,
                ${pgUtcSelect('created_at')},
                ${pgUtcSelect('updated_at')}
    `);
    return row ? decodePreferenceRow(row) : null;
  }

  async optedInMemberIds(
    userIds: readonly Types.ObjectId[],
    field: NotificationPreferenceChannelFlag,
  ): Promise<Types.ObjectId[]> {
    const col = channelColumn(field);
    if (userIds.length === 0) return [];
    const hexes = userIds.map(requireObjectIdHex);
    const rows = await this.db.query<{ user_id: string }>(pgSql`
      SELECT DISTINCT user_id
      FROM ${this.table}
      WHERE user_id = ANY(${hexes}::text[])
        AND ${col} IS TRUE
    `);
    return rows.map((row) => toObjectId(row.user_id));
  }

  async inAppMarketingMemberIds(
    userIds: readonly Types.ObjectId[],
    value: boolean,
  ): Promise<Types.ObjectId[]> {
    if (userIds.length === 0) return [];
    const hexes = userIds.map(requireObjectIdHex);
    const rows = await this.db.query<{ user_id: string }>(pgSql`
      SELECT DISTINCT user_id
      FROM ${this.table}
      WHERE user_id = ANY(${hexes}::text[])
        AND marketing_in_app_enabled = ${value}
    `);
    return rows.map((row) => toObjectId(row.user_id));
  }
}
