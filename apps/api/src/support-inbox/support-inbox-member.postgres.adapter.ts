import { Error as MongooseError, Types } from 'mongoose';

import {
  isHqCountrySet,
  type AdminCountrySet,
} from 'src/admin/scope/admin-geo-scope';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { MergedListRow, MergeLinkRow } from 'src/user/merged-account';
import { DEFAULT_MARKET } from 'src/utils/market';

import {
  SupportInboxMemberPort,
  type SupportInboxScopedMemberQuery,
} from './support-inbox-member.port';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

function requireMemberIdHex(memberId: string): string {
  if (typeof memberId !== 'string' || !OBJECT_ID_HEX.test(memberId)) {
    throw new MongooseError.CastError('ObjectId', memberId, '_id');
  }
  return memberId.toLowerCase();
}

function marketScopeSql(countrySet: AdminCountrySet): PgSqlFragment {
  if (isHqCountrySet(countrySet)) return pgSql`TRUE`;
  if (countrySet.length === 0) return pgSql`FALSE`;
  const codes = [...countrySet];
  if (codes.includes(DEFAULT_MARKET)) {
    return pgSql`(market = ANY(${codes}::text[]) OR market IS NULL)`;
  }
  return pgSql`market = ANY(${codes}::text[])`;
}

type ExtraBag = {
  __pg_raw?: Record<string, unknown>;
};

function extraRaw(extra: ExtraBag | null, key: string): unknown {
  if (!extra || typeof extra !== 'object') return undefined;
  const raw = extra.__pg_raw;
  if (!raw || typeof raw !== 'object') return undefined;
  return key in raw ? raw[key] : undefined;
}

function decodeMergedIntoUserId(row: {
  merged_into_user_id: string | null;
  merged_into_user_id_raw: unknown;
  stored_null_keys: string[] | null;
}): { present: boolean; value: unknown } {
  const nulls = new Set(row.stored_null_keys ?? []);
  if (nulls.has('merged_into_user_id')) {
    return { present: true, value: null };
  }
  if (row.merged_into_user_id_raw !== null) {
    return { present: true, value: row.merged_into_user_id_raw };
  }
  if (row.merged_into_user_id !== null) {
    return {
      present: true,
      value: new Types.ObjectId(row.merged_into_user_id),
    };
  }
  return { present: false, value: undefined };
}

function decodeMergedAccountIds(row: {
  merged_account_ids: string[] | null;
  merged_account_ids_raw: unknown;
  stored_null_keys: string[] | null;
}): { present: boolean; value: unknown } {
  const nulls = new Set(row.stored_null_keys ?? []);
  if (nulls.has('merged_account_ids')) {
    return { present: true, value: null };
  }
  if (row.merged_account_ids_raw !== null) {
    if (Array.isArray(row.merged_account_ids_raw)) {
      return {
        present: true,
        value: row.merged_account_ids_raw.map((item) => {
          if (
            typeof item === 'object' &&
            item !== null &&
            '__pg_oid' in item &&
            typeof (item as { __pg_oid: unknown }).__pg_oid === 'string'
          ) {
            return new Types.ObjectId((item as { __pg_oid: string }).__pg_oid);
          }
          return item;
        }),
      };
    }
    return { present: true, value: row.merged_account_ids_raw };
  }
  if (row.merged_account_ids !== null) {
    return {
      present: true,
      value: row.merged_account_ids.map((hex) => new Types.ObjectId(hex)),
    };
  }
  return { present: false, value: undefined };
}

/**
 * PostgreSQL adapter for {@link SupportInboxMemberPort} backed by `users`
 * (`0005` + `0043` + `0055`), using parameterized queries via `pg-sql.ts`.
 */
export class PostgresSupportInboxMemberAdapter extends SupportInboxMemberPort {
  private readonly db: PgQueryExecutor;
  private readonly usersTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.usersTable = pgTable('users', schema);
  }

  async readMergeLink(id: Types.ObjectId): Promise<MergeLinkRow | null> {
    const row = await this.db.queryOne<{
      id: string;
      merged_into_user_id: string | null;
      merged_into_user_id_raw: unknown;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT id, merged_into_user_id, merged_into_user_id_raw, stored_null_keys
      FROM ${this.usersTable}
      WHERE id = ${id.toHexString().toLowerCase()}
      LIMIT 1
    `);
    if (!row) return null;
    const decoded = decodeMergedIntoUserId(row);
    const out: MergeLinkRow = { _id: new Types.ObjectId(row.id) };
    if (decoded.present) {
      out.merged_into_user_id =
        decoded.value as MergeLinkRow['merged_into_user_id'];
    }
    return out;
  }

  async isLiveMemberInMarkets(
    query: SupportInboxScopedMemberQuery,
  ): Promise<boolean> {
    const idHex = query.memberId.toHexString().toLowerCase();
    const scopeSql = marketScopeSql(query.countrySet);
    const row = await this.db.queryOne<{ found: number }>(pgSql`
      SELECT 1 AS found
      FROM ${this.usersTable}
      WHERE id = ${idHex}
        AND anonymized_at IS NULL
        AND anonymized_at_raw IS NULL
        AND (${scopeSql})
      LIMIT 1
    `);
    return Boolean(row);
  }

  async findLiveMemberInMarkets(
    query: SupportInboxScopedMemberQuery,
  ): Promise<{ merged_account_ids?: unknown } | null> {
    const idHex = query.memberId.toHexString().toLowerCase();
    const scopeSql = marketScopeSql(query.countrySet);
    const row = await this.db.queryOne<{
      merged_account_ids: string[] | null;
      merged_account_ids_raw: unknown;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT merged_account_ids, merged_account_ids_raw, stored_null_keys
      FROM ${this.usersTable}
      WHERE id = ${idHex}
        AND anonymized_at IS NULL
        AND anonymized_at_raw IS NULL
        AND (${scopeSql})
      LIMIT 1
    `);
    if (!row) return null;
    const decoded = decodeMergedAccountIds(row);
    return decoded.present ? { merged_account_ids: decoded.value } : {};
  }

  async readClosedAccounts(ids: Types.ObjectId[]): Promise<MergedListRow[]> {
    if (ids.length === 0) {
      await this.db.query(
        pgSql`SELECT id FROM ${this.usersTable} WHERE FALSE LIMIT 1`,
      );
      return [];
    }
    const idList = [
      ...new Set(ids.map((id) => id.toHexString().toLowerCase())),
    ];
    const selectCols = pgRaw(`
      id,
      merged_into_user_id,
      merged_into_user_id_raw,
      merged_account_ids,
      merged_account_ids_raw,
      ${utcCol('deletion_requested_at')},
      ${utcCol('anonymized_at')},
      anonymized_at_raw,
      stored_null_keys,
      extra
    `);
    const rows = await this.db.query<{
      id: string;
      merged_into_user_id: string | null;
      merged_into_user_id_raw: unknown;
      merged_account_ids: string[] | null;
      merged_account_ids_raw: unknown;
      deletion_requested_at: string | null;
      anonymized_at: string | null;
      anonymized_at_raw: unknown;
      stored_null_keys: string[] | null;
      extra: ExtraBag | null;
    }>(pgSql`
      SELECT ${selectCols}
      FROM ${this.usersTable}
      WHERE id = ANY(${idList}::text[])
      ORDER BY seq ASC NULLS LAST, id ASC
    `);
    return rows.map((row) => {
      const nulls = new Set(row.stored_null_keys ?? []);
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(row.id),
      };
      const mergedInto = decodeMergedIntoUserId(row);
      if (mergedInto.present) {
        out.merged_into_user_id = mergedInto.value;
      }
      const mergedList = decodeMergedAccountIds(row);
      if (mergedList.present) {
        out.merged_account_ids = mergedList.value;
      }
      if (nulls.has('deletion_requested_at')) {
        out.deletion_requested_at = null;
      } else if (row.deletion_requested_at !== null) {
        out.deletion_requested_at = new Date(row.deletion_requested_at);
      } else {
        const raw = extraRaw(row.extra, 'deletion_requested_at');
        if (raw !== undefined) out.deletion_requested_at = raw;
      }
      if (nulls.has('anonymized_at')) {
        out.anonymized_at = null;
      } else if (row.anonymized_at_raw !== null) {
        out.anonymized_at = row.anonymized_at_raw;
      } else if (row.anonymized_at !== null) {
        out.anonymized_at = new Date(row.anonymized_at);
      }
      return out as MergedListRow;
    });
  }

  async findMemberCountry(memberId: string): Promise<unknown> {
    const idHex = requireMemberIdHex(memberId);
    const row = await this.db.queryOne<{
      country: string | null;
      country_kind: string | null;
      country_raw: unknown;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT country, country_kind, country_raw, stored_null_keys
      FROM ${this.usersTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    if (!row) return undefined;
    const nulls = new Set(row.stored_null_keys ?? []);
    if (row.country_kind === 'null' || nulls.has('country')) return null;
    if (row.country_raw !== null) return row.country_raw;
    return row.country ?? undefined;
  }

  async findMemberIdByLineId(lineUserId: string): Promise<string | null> {
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.usersTable}
      WHERE id_line = ${lineUserId}
      ORDER BY seq ASC NULLS LAST, id ASC
      LIMIT 1
    `);
    return row ? row.id : null;
  }

  async findMemberLocale(memberId: string): Promise<unknown> {
    const idHex = requireMemberIdHex(memberId);
    const row = await this.db.queryOne<{
      locale: string | null;
      locale_kind: string | null;
      locale_raw: unknown;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT locale, locale_kind, locale_raw, stored_null_keys
      FROM ${this.usersTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    if (!row) return undefined;
    const nulls = new Set(row.stored_null_keys ?? []);
    if (row.locale_kind === 'null' || nulls.has('locale')) return null;
    if (row.locale_raw !== null) return row.locale_raw;
    return row.locale ?? undefined;
  }

  async findMemberMarket(
    memberId: string,
  ): Promise<{ market: unknown } | null> {
    const idHex = requireMemberIdHex(memberId);
    const row = await this.db.queryOne<{
      market: string | null;
      stored_null_keys: string[] | null;
      extra: ExtraBag | null;
    }>(pgSql`
      SELECT market, stored_null_keys, extra
      FROM ${this.usersTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    if (!row) return null;
    const nulls = new Set(row.stored_null_keys ?? []);
    if (nulls.has('market')) return { market: null };
    const override = extraRaw(row.extra, 'market');
    if (override !== undefined) return { market: override };
    return { market: row.market ?? undefined };
  }
}
