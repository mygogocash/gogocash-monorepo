import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  TelegramMemberPort,
  type TelegramLoginLookup,
  type TelegramLoginMember,
} from './telegram-member.port';

/**
 * #6399 Part 10: PostgreSQL adapter for `TelegramMemberPort` (`0005_core_users.sql`).
 * Matches `email` or `mobile` byte-for-byte (`COLLATE "C"`) and returns a plain
 * object with `_id` as `Types.ObjectId` and `address` defaulting to `''` to
 * match the Mongoose schema read.
 */
export class PostgresTelegramMemberAdapter extends TelegramMemberPort {
  private readonly executor: ReturnType<typeof toPgPoolExecutor>;
  private readonly usersTable: ReturnType<typeof pgTable>;

  constructor(pool: Pool, schema?: string) {
    super();
    this.executor = toPgPoolExecutor(pool);
    this.usersTable = pgTable('users', schema);
  }

  async findMemberForLogin(
    lookup: TelegramLoginLookup,
  ): Promise<TelegramLoginMember | null> {
    const predicate =
      'email' in lookup
        ? pgSql`email = ${lookup.email}`
        : pgSql`mobile = ${lookup.mobile}`;
    const row = await this.executor.queryOne<{
      id: string;
      email: string | null;
      mobile: string | null;
      username: string | null;
      address: string | null;
      id_firebase: string;
      country: string | null;
      market: string | null;
      locale: string | null;
      privilege: string | null;
      disabled: boolean | null;
      id_telegram: string | null;
    }>(
      pgSql`
        SELECT
          id,
          email,
          mobile,
          username,
          address,
          id_firebase,
          country,
          market,
          locale,
          privilege,
          disabled,
          id_telegram
        FROM ${this.usersTable}
        WHERE ${predicate}
        LIMIT 1
      `,
    );
    if (!row) return null;
    const out: TelegramLoginMember = {
      _id: new Types.ObjectId(row.id),
      address: row.address ?? '',
      id_firebase: row.id_firebase,
    };
    if (row.email !== null) out.email = row.email;
    if (row.mobile !== null) out.mobile = row.mobile;
    if (row.username !== null) out.username = row.username;
    if (row.country !== null) out.country = row.country;
    if (row.market !== null) out.market = row.market;
    if (row.locale !== null) {
      out.locale = row.locale as TelegramLoginMember['locale'];
    }
    if (row.privilege !== null) out.privilege = row.privilege;
    if (row.disabled !== null) out.disabled = row.disabled;
    if (row.id_telegram !== null) out.id_telegram = row.id_telegram;
    return out;
  }
}
