import type { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  parsePgDate,
  pgUtcSelect,
  requireObjectIdHex,
  toObjectId,
} from './notification.postgres.helpers';
import {
  NotificationMemberReadPort,
  type NotificationDispatchMemberRow,
  type NotificationMemberChannelsRow,
  type NotificationMemberLocaleRow,
  type NotificationMemberMergeLinkRow,
} from './notification-member-read.port';

const TABLE = 'users';

type DispatchMemberPgRow = {
  id: string;
  anonymized_at: string | null;
  email: string | null;
  email_verified: boolean | null;
  locale: string | null;
  email_undeliverable_at: string | null;
  email_undeliverable_reason: string | null;
  email_undeliverable_fingerprint: string | null;
  market: string | null;
  id_line: string | null;
};

type LocalePgRow = {
  id: string;
  locale: string | null;
};

type MergeLinkPgRow = {
  id: string;
  merged_into_user_id: string | null;
};

type ChannelsPgRow = {
  id: string;
  email: string | null;
  email_verified: boolean | null;
  id_line: string | null;
};

/**
 * `NotificationMemberReadPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * reading `users` (`0005_core_users.sql`).
 */
export class PostgresNotificationMemberReadAdapter extends NotificationMemberReadPort {
  private readonly db: PgPoolExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.table = pgTable(TABLE, schema);
  }

  async findDispatchMember(
    userId: Types.ObjectId,
  ): Promise<NotificationDispatchMemberRow | null> {
    const hex = requireObjectIdHex(userId);
    const row = await this.db.queryOne<DispatchMemberPgRow>(pgSql`
      SELECT id,
             ${pgUtcSelect('anonymized_at')},
             email,
             email_verified,
             locale,
             ${pgUtcSelect('email_undeliverable_at')},
             email_undeliverable_reason,
             email_undeliverable_fingerprint,
             market,
             id_line
      FROM ${this.table}
      WHERE id = ${hex}
      LIMIT 1
    `);
    if (!row) return null;

    const out: Record<string, unknown> = { _id: toObjectId(row.id) };
    if (row.anonymized_at !== null) {
      out.anonymized_at = parsePgDate(row.anonymized_at);
    }
    if (row.email !== null) out.email = row.email;
    if (row.email_verified !== null) out.email_verified = row.email_verified;
    if (row.locale !== null) out.locale = row.locale;
    if (row.email_undeliverable_at !== null) {
      out.email_undeliverable_at = parsePgDate(row.email_undeliverable_at);
    }
    if (row.email_undeliverable_reason !== null) {
      out.email_undeliverable_reason = row.email_undeliverable_reason;
    }
    if (row.email_undeliverable_fingerprint !== null) {
      out.email_undeliverable_fingerprint = row.email_undeliverable_fingerprint;
    }
    if (row.market !== null) out.market = row.market;
    if (row.id_line !== null) out.id_line = row.id_line;
    return out as NotificationDispatchMemberRow;
  }

  async findLocale(
    userId: Types.ObjectId,
  ): Promise<NotificationMemberLocaleRow | null> {
    const hex = requireObjectIdHex(userId);
    const row = await this.db.queryOne<LocalePgRow>(pgSql`
      SELECT id, locale
      FROM ${this.table}
      WHERE id = ${hex}
      LIMIT 1
    `);
    if (!row) return null;
    const out: NotificationMemberLocaleRow = { _id: toObjectId(row.id) };
    if (row.locale !== null) out.locale = row.locale;
    return out;
  }

  async existsById(userId: Types.ObjectId): Promise<boolean> {
    const hex = requireObjectIdHex(userId);
    const row = await this.db.queryOne<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.table}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row !== null;
  }

  async findMergeLink(
    userId: Types.ObjectId,
  ): Promise<NotificationMemberMergeLinkRow | null> {
    const hex = requireObjectIdHex(userId);
    const row = await this.db.queryOne<MergeLinkPgRow>(pgSql`
      SELECT id, merged_into_user_id
      FROM ${this.table}
      WHERE id = ${hex}
      LIMIT 1
    `);
    if (!row) return null;
    const out: NotificationMemberMergeLinkRow = { _id: toObjectId(row.id) };
    if (row.merged_into_user_id !== null) {
      out.merged_into_user_id = toObjectId(row.merged_into_user_id);
    }
    return out;
  }

  async findChannels(
    userId: Types.ObjectId,
  ): Promise<NotificationMemberChannelsRow | null> {
    const hex = requireObjectIdHex(userId);
    const row = await this.db.queryOne<ChannelsPgRow>(pgSql`
      SELECT id, email, email_verified, id_line
      FROM ${this.table}
      WHERE id = ${hex}
      LIMIT 1
    `);
    if (!row) return null;
    const out: NotificationMemberChannelsRow = { _id: toObjectId(row.id) };
    if (row.email !== null) out.email = row.email;
    if (row.email_verified !== null) out.email_verified = row.email_verified;
    if (row.id_line !== null) out.id_line = row.id_line;
    return out;
  }
}
