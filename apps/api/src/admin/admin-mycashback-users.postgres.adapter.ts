import {
  normalizeObjectIdHex,
  utcCol,
} from 'src/customer-billing/postgres-billing.helpers';
import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { buildMyCashbackLinkOwnerFilter } from 'src/user/mycashback-link';

import {
  AdminMyCashbackUsersPort,
  type MyCashbackLinkingMemberRow,
  type MyCashbackLinkOwnerRow,
  type MyCashbackMemberRow,
  type MyCashbackStoredRow,
  type MyCashbackUsersCriteria,
  type MyCashbackUsersListSort,
  type MyCashbackUsersPage,
} from './admin-mycashback-users.port';

const ACCOUNTS_TABLE = 'user_mycashbacks';
const BALANCES_TABLE = 'user_mycashback_balances';
const USERS_TABLE = 'users';
const LINKS_TABLE = 'user_mycashback_links';

const OBJECT_ID_RE = /^[0-9a-f]{24}$/i;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const RESERVED_EXTRA = new Set([
  '_pg_mycashback_linked_ids_raw',
  '_pg_mycashback_linked_ids_null',
  '_pg_market_is_null',
]);

type BalanceSqlRow = {
  user_mycashback_id: string;
  array_index: number;
  entry_id: string | null;
  amount: string | number | null;
  currency: string | null;
  last_updated: string | null;
  created_at: string | null;
  updated_at: string | null;
};

type AccountSqlRow = {
  id: string;
  buyer_id: string | null;
  buyer_token: string | null;
  phone_number: string | null;
  email: string | null;
  publisher_id: string | null;
  balance_stored: boolean;
  binded: boolean | null;
  first_name: string | null;
  last_name: string | null;
  facebook_identity: string | null;
  instagram_identity: string | null;
  twitter_identity: string | null;
  line_identity: string | null;
  metadata_current_language: string | null;
  metadata_first_time_bonus_amount: string | number | null;
  metadata_got_first_time_bonus: boolean | null;
  metadata_joined_stair_sequence_bonus: boolean | null;
  metadata_joined_stair_sequence_bonus_at: string | null;
  metadata_joined_vip_bonus: boolean | null;
  metadata_joined_vip_bonus_at: string | null;
  rating: string | number | null;
  address: string | null;
  city: string | null;
  zip_code: string | null;
  banned: boolean | null;
  banned_stored: boolean;
  banned_note: string | null;
  note: string | null;
  gender: string | null;
  credit_score_type: string | number | null;
  is_re_seller: boolean | null;
  date_of_birth: string | null;
  email_verified: boolean | null;
  phone_number_verified: boolean | null;
  flags_has_request_tngd_token: boolean | null;
  flags_is_redirected_from_browser: boolean | null;
  picture_profile: string | null;
  created_at: string | null;
  updated_at: string | null;
  extra: unknown;
};

type UserSqlRow = {
  id: string;
  id_firebase: string;
  email: string | null;
  mobile: string | null;
  market: string | null;
  created_at: string | null;
  updated_at: string | null;
  extra: unknown;
};

const ACCOUNT_SELECT_BASE = pgRaw(
  `m.id, m.buyer_id, m.buyer_token, m.phone_number, m.email, m.publisher_id,
   m.balance_stored, m.binded, m.first_name, m.last_name,
   m.facebook_identity, m.instagram_identity, m.twitter_identity, m.line_identity,
   m.metadata_current_language, m.metadata_first_time_bonus_amount,
   m.metadata_got_first_time_bonus, m.metadata_joined_stair_sequence_bonus,
   ${utcCol('m.metadata_joined_stair_sequence_bonus_at', 'metadata_joined_stair_sequence_bonus_at')},
   m.metadata_joined_vip_bonus,
   ${utcCol('m.metadata_joined_vip_bonus_at', 'metadata_joined_vip_bonus_at')},
   m.rating, m.address, m.city, m.zip_code,
   m.banned, m.banned_stored, m.banned_note, m.note, m.gender,
   m.credit_score_type, m.is_re_seller,
   ${utcCol('m.date_of_birth', 'date_of_birth')},
   m.email_verified, m.phone_number_verified,
   m.flags_has_request_tngd_token, m.flags_is_redirected_from_browser,
   m.picture_profile,
   ${utcCol('m.created_at', 'created_at')},
   ${utcCol('m.updated_at', 'updated_at')},
   m.extra`,
);

function escapeSqlLike(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '\\%')
    .replaceAll('_', '\\_');
}

function reviveNestedDates(value: unknown): unknown {
  if (typeof value === 'string' && TIMESTAMP_PATTERN.test(value)) {
    return new Date(value);
  }
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(reviveNestedDates);
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, reviveNestedDates(v)]),
  );
}

function extraObjectOf(raw: unknown): Record<string, unknown> {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    return reviveNestedDates(raw) as Record<string, unknown>;
  }
  return {};
}

function buildCriteriaWhere(criteria: MyCashbackUsersCriteria): PgSqlFragment {
  const clauses: PgSqlFragment[] = [];
  const { search, status, bannedFilter, linkedIds } = criteria;

  if (search) {
    const pattern = `%${escapeSqlLike(search)}%`;
    const orArms: PgSqlFragment[] = [
      pgSql`m.email ILIKE ${pattern} ESCAPE '\\'`,
      pgSql`m.phone_number ILIKE ${pattern} ESCAPE '\\'`,
      pgSql`m.buyer_id ILIKE ${pattern} ESCAPE '\\'`,
      pgSql`m.first_name ILIKE ${pattern} ESCAPE '\\'`,
      pgSql`m.last_name ILIKE ${pattern} ESCAPE '\\'`,
    ];
    if (OBJECT_ID_RE.test(search)) {
      const normalized = search.toLowerCase();
      orArms.push(
        pgSql`m.id = ${normalized}`,
        pgSql`m.publisher_id = ${normalized}`,
      );
    }
    clauses.push(pgSql`(${pgJoin(orArms, ' OR ')})`);
  }

  let effectiveBan: 'active' | 'banned' | null = null;
  if (status === 'active') effectiveBan = 'active';
  else if (status === 'banned') effectiveBan = 'banned';

  if (status === 'linked') {
    const ids = (linkedIds ?? []).map((id) => normalizeObjectIdHex(id));
    clauses.push(pgSql`m.id = ANY(${ids}::text[])`);
  } else if (status === 'unlinked') {
    const ids = (linkedIds ?? []).map((id) => normalizeObjectIdHex(id));
    if (ids.length > 0) {
      clauses.push(pgSql`NOT (m.id = ANY(${ids}::text[]))`);
    }
  }

  if (bannedFilter === 'active') effectiveBan = 'active';
  else if (bannedFilter === 'banned') effectiveBan = 'banned';

  if (effectiveBan === 'active') {
    clauses.push(pgSql`(m.banned IS NOT TRUE)`);
  } else if (effectiveBan === 'banned') {
    clauses.push(pgSql`m.banned = TRUE`);
  }

  return clauses.length === 0 ? pgSql`TRUE` : pgJoin(clauses, ' AND ');
}

function mapBalanceEntry(b: BalanceSqlRow): Record<string, unknown> {
  const entry: Record<string, unknown> = {};
  if (b.entry_id !== null) entry._id = b.entry_id;
  if (b.amount !== null) entry.amount = Number(b.amount);
  if (b.currency !== null) entry.currency = b.currency;
  if (b.last_updated !== null) entry.lastUpdated = new Date(b.last_updated);
  if (b.created_at !== null) entry.createdAt = new Date(b.created_at);
  if (b.updated_at !== null) entry.updatedAt = new Date(b.updated_at);
  return entry;
}

function mapAccountRow(
  row: AccountSqlRow,
  balances: BalanceSqlRow[] | undefined,
  options: { includeBuyerToken: boolean },
): MyCashbackStoredRow {
  const out: Record<string, unknown> = {
    _id: row.id,
  };
  if (row.buyer_id !== null) out.buyerId = row.buyer_id;
  if (options.includeBuyerToken && row.buyer_token !== null) {
    out.buyerToken = row.buyer_token;
  }
  if (row.phone_number !== null) out.phoneNumber = row.phone_number;
  if (row.email !== null) out.email = row.email;
  if (row.publisher_id !== null) out.publisherId = row.publisher_id;
  if (row.first_name !== null) out.firstName = row.first_name;
  if (row.last_name !== null) out.lastName = row.last_name;
  if (row.balance_stored) {
    out.balance = (balances ?? []).map(mapBalanceEntry);
  }
  if (row.binded !== null) out.binded = row.binded;
  if (row.facebook_identity !== null)
    out.facebookIdentity = row.facebook_identity;
  if (row.instagram_identity !== null) {
    out.instagramIdentity = row.instagram_identity;
  }
  if (row.twitter_identity !== null) out.twitterIdentity = row.twitter_identity;
  if (row.line_identity !== null) out.lineIdentity = row.line_identity;

  const metadata: Record<string, unknown> = {};
  if (row.metadata_current_language !== null) {
    metadata.current_language = row.metadata_current_language;
  }
  if (row.metadata_first_time_bonus_amount !== null) {
    metadata.first_time_bonus_amount = Number(
      row.metadata_first_time_bonus_amount,
    );
  }
  if (row.metadata_got_first_time_bonus !== null) {
    metadata.got_first_time_bonus = row.metadata_got_first_time_bonus;
  }
  if (row.metadata_joined_stair_sequence_bonus !== null) {
    metadata.joined_stair_sequence_bonus =
      row.metadata_joined_stair_sequence_bonus;
  }
  if (row.metadata_joined_stair_sequence_bonus_at !== null) {
    metadata.joined_stair_sequence_bonus_at = new Date(
      row.metadata_joined_stair_sequence_bonus_at,
    );
  }
  if (row.metadata_joined_vip_bonus !== null) {
    metadata.joined_vip_bonus = row.metadata_joined_vip_bonus;
  }
  if (row.metadata_joined_vip_bonus_at !== null) {
    metadata.joined_vip_bonus_at = new Date(row.metadata_joined_vip_bonus_at);
  }
  if (Object.keys(metadata).length > 0) out.metadata = metadata;

  if (row.rating !== null) out.rating = Number(row.rating);
  if (row.address !== null) out.address = row.address;
  if (row.city !== null) out.city = row.city;
  if (row.zip_code !== null) out.zipCode = row.zip_code;
  if (row.banned_stored) out.banned = row.banned;
  if (row.banned_note !== null) out.bannedNote = row.banned_note;
  if (row.note !== null) out.note = row.note;
  if (row.gender !== null) out.gender = row.gender;
  if (row.credit_score_type !== null) {
    out.creditScoreType = Number(row.credit_score_type);
  }
  if (row.is_re_seller !== null) out.isReSeller = row.is_re_seller;
  if (row.date_of_birth !== null) out.dateOfBirth = new Date(row.date_of_birth);
  if (row.email_verified !== null) out.emailVerified = row.email_verified;
  if (row.phone_number_verified !== null) {
    out.phoneNumberVerified = row.phone_number_verified;
  }

  const flags: Record<string, unknown> = {};
  if (row.flags_has_request_tngd_token !== null) {
    flags.hasRequestTngdToken = row.flags_has_request_tngd_token;
  }
  if (row.flags_is_redirected_from_browser !== null) {
    flags.isRedirectedFromBrowser = row.flags_is_redirected_from_browser;
  }
  if (Object.keys(flags).length > 0) out.flags = flags;

  if (row.picture_profile !== null) out.pictureProfile = row.picture_profile;
  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);

  const extra = extraObjectOf(row.extra);
  for (const [k, v] of Object.entries(extra)) {
    if (k === 'withdrawalPassword') continue;
    if (!options.includeBuyerToken && k === 'buyerToken') continue;
    if (RESERVED_EXTRA.has(k)) continue;
    out[k] = v;
  }
  return out as MyCashbackStoredRow;
}

/**
 * Direct-pg PostgreSQL adapter for {@link AdminMyCashbackUsersPort}
 * backed by `user_mycashbacks`, `user_mycashback_balances`, `users`, and `user_mycashback_links`.
 */
export class PostgresAdminMyCashbackUsersAdapter extends AdminMyCashbackUsersPort {
  private readonly db: PgPoolExecutor;
  private readonly accountsTable: PgRawSql;
  private readonly balancesTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly linksTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgPoolExecutor(connection);
    this.accountsTable = pgTable(ACCOUNTS_TABLE, schema);
    this.balancesTable = pgTable(BALANCES_TABLE, schema);
    this.usersTable = pgTable(USERS_TABLE, schema);
    this.linksTable = pgTable(LINKS_TABLE, schema);
  }

  async findMemberById(memberId: string): Promise<MyCashbackMemberRow | null> {
    const normalized = normalizeObjectIdHex(memberId);
    const row = await this.db.queryOne<UserSqlRow>(
      pgSql`SELECT id, id_firebase, email, mobile, market,
                   ${pgRaw(utcCol('created_at'))}, ${pgRaw(utcCol('updated_at'))}, extra
            FROM ${this.usersTable}
            WHERE id = ${normalized}
            LIMIT 1`,
    );
    if (!row) return null;

    const links = await this.db.query<{ mycashback_id: string }>(
      pgSql`SELECT mycashback_id
            FROM ${this.linksTable}
            WHERE user_id = ${normalized}
            ORDER BY array_index ASC`,
    );
    const extra = extraObjectOf(row.extra);
    const out: Record<string, unknown> = {
      _id: row.id,
      id_firebase: row.id_firebase,
    };
    if (row.email !== null) out.email = row.email;
    if (row.mobile !== null) out.mobile = row.mobile;
    if (row.market !== null) out.market = row.market;

    if (extra._pg_mycashback_linked_ids_null === true) {
      out.mycashback_linked_ids = null;
    } else if (Array.isArray(extra._pg_mycashback_linked_ids_raw)) {
      out.mycashback_linked_ids = extra._pg_mycashback_linked_ids_raw;
    } else if (links.length > 0) {
      out.mycashback_linked_ids = links.map((l) => l.mycashback_id);
    } else {
      out.mycashback_linked_ids = [];
    }

    if (row.created_at !== null) out.createdAt = new Date(row.created_at);
    if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);

    for (const [k, v] of Object.entries(extra)) {
      if (RESERVED_EXTRA.has(k)) continue;
      out[k] = v;
    }
    return out as MyCashbackMemberRow;
  }

  async findMyCashbackUserById(
    mycashbackId: string,
  ): Promise<MyCashbackStoredRow | null> {
    const normalized = normalizeObjectIdHex(mycashbackId);
    const row = await this.db.queryOne<AccountSqlRow>(
      pgSql`SELECT ${ACCOUNT_SELECT_BASE}
            FROM ${this.accountsTable} m
            WHERE m.id = ${normalized}
            LIMIT 1`,
    );
    if (!row) return null;
    const balances = row.balance_stored
      ? await this.db.query<BalanceSqlRow>(
          pgSql`SELECT user_mycashback_id, array_index, entry_id, amount, currency,
                       ${pgRaw(utcCol('last_updated'))}, ${pgRaw(utcCol('created_at'))}, ${pgRaw(utcCol('updated_at'))}
                FROM ${this.balancesTable}
                WHERE user_mycashback_id = ${normalized}
                ORDER BY array_index ASC`,
        )
      : [];
    return mapAccountRow(row, balances, { includeBuyerToken: true });
  }

  async findLinkOwnerMarket(
    mycashbackId: string,
  ): Promise<MyCashbackLinkOwnerRow | null> {
    const ownerFilter = buildMyCashbackLinkOwnerFilter(mycashbackId);
    if (!ownerFilter) return null;
    const normalized = normalizeObjectIdHex(mycashbackId);
    const rawJson = JSON.stringify([normalized]);

    const row = await this.db.queryOne<{
      id: string;
      market: string | null;
      extra: unknown;
    }>(
      pgSql`SELECT u.id, u.market, u.extra
            FROM ${this.usersTable} u
            WHERE EXISTS (
              SELECT 1 FROM ${this.linksTable} l
              WHERE l.user_id = u.id AND l.mycashback_id = ${normalized}
            ) OR (
              u.extra IS NOT NULL
              AND jsonb_typeof(u.extra -> '_pg_mycashback_linked_ids_raw') = 'array'
              AND (u.extra -> '_pg_mycashback_linked_ids_raw') @> ${rawJson}::jsonb
            )
            LIMIT 1`,
    );
    if (!row) return null;
    const extra = extraObjectOf(row.extra);
    const out: Record<string, unknown> = {
      _id: row.id,
    };
    if (extra._pg_market_is_null === true) {
      out.market = null;
    } else if (row.market !== null) {
      out.market = row.market;
    }
    return out as MyCashbackLinkOwnerRow;
  }

  async listMyCashbackUsersByBalance(
    criteria: MyCashbackUsersCriteria,
    page: MyCashbackUsersPage,
  ): Promise<MyCashbackStoredRow[]> {
    const whereClause = buildCriteriaWhere(criteria);
    const rows = await this.db.query<AccountSqlRow>(
      pgSql`SELECT ${ACCOUNT_SELECT_BASE}
            FROM ${this.accountsTable} m
            WHERE ${whereClause}
            ORDER BY (
              SELECT COALESCE(SUM(COALESCE(b.amount, 0)), 0)
              FROM ${this.balancesTable} b
              WHERE b.user_mycashback_id = m.id
            ) DESC, m.created_at DESC NULLS LAST, m.id ASC
            LIMIT ${page.limit} OFFSET ${page.skip}`,
    );
    return this.attachBalances(rows);
  }

  async listMyCashbackUsers(
    criteria: MyCashbackUsersCriteria,
    sort: MyCashbackUsersListSort,
    page: MyCashbackUsersPage,
  ): Promise<MyCashbackStoredRow[]> {
    const whereClause = buildCriteriaWhere(criteria);
    const orderSql =
      sort === 'name'
        ? pgSql`m.first_name COLLATE "C" ASC NULLS FIRST, m.last_name COLLATE "C" ASC NULLS FIRST, m.email COLLATE "C" ASC NULLS FIRST, m.id ASC`
        : pgSql`m.created_at DESC NULLS LAST, m.id ASC`;
    const rows = await this.db.query<AccountSqlRow>(
      pgSql`SELECT ${ACCOUNT_SELECT_BASE}
            FROM ${this.accountsTable} m
            WHERE ${whereClause}
            ORDER BY ${orderSql}
            LIMIT ${page.limit} OFFSET ${page.skip}`,
    );
    return this.attachBalances(rows);
  }

  async countMyCashbackUsers(
    criteria: MyCashbackUsersCriteria,
  ): Promise<number> {
    const whereClause = buildCriteriaWhere(criteria);
    const row = await this.db.queryOne<{ count: number }>(
      pgSql`SELECT COUNT(*)::int AS count
            FROM ${this.accountsTable} m
            WHERE ${whereClause}`,
    );
    return row ? Number(row.count) : 0;
  }

  async countMyCashbackUsersWithin(
    criteria: MyCashbackUsersCriteria,
    maxTimeMS: number,
  ): Promise<number> {
    const whereClause = buildCriteriaWhere(criteria);
    return this.db.runWithStatementTimeout(
      String(maxTimeMS),
      async (tx: PgQueryExecutor) => {
        const row = await tx.queryOne<{ count: number }>(
          pgSql`SELECT COUNT(*)::int AS count
                FROM ${this.accountsTable} m
                WHERE ${whereClause}`,
        );
        return row ? Number(row.count) : 0;
      },
    );
  }

  async listLinkedMyCashbackIds(maxTimeMS?: number): Promise<string[]> {
    const run = async (exec: PgQueryExecutor): Promise<string[]> => {
      const rows = await exec.query<{ linked_id: string }>(
        pgSql`SELECT DISTINCT linked_id
              FROM (
                SELECT l.mycashback_id AS linked_id
                FROM ${this.linksTable} l
                UNION ALL
                SELECT elem AS linked_id
                FROM ${this.usersTable} u
                CROSS JOIN LATERAL jsonb_array_elements_text(
                  CASE
                    WHEN u.extra IS NOT NULL
                      AND jsonb_typeof(u.extra -> '_pg_mycashback_linked_ids_raw') = 'array'
                    THEN u.extra -> '_pg_mycashback_linked_ids_raw'
                    ELSE '[]'::jsonb
                  END
                ) AS elem
                WHERE elem IS NOT NULL
              ) sub`,
      );
      return rows.map((row) => row.linked_id);
    };

    if (maxTimeMS === undefined) {
      return run(this.db);
    }
    return this.db.runWithStatementTimeout(String(maxTimeMS), run);
  }

  async findMembersLinkingAny(
    mycashbackIds: readonly string[],
  ): Promise<MyCashbackLinkingMemberRow[]> {
    if (mycashbackIds.length === 0) return [];
    const ids = mycashbackIds.map((id) => normalizeObjectIdHex(id));

    const matchedUsers = await this.db.query<{ id: string; extra: unknown }>(
      pgSql`SELECT u.id, u.extra
            FROM ${this.usersTable} u
            WHERE EXISTS (
              SELECT 1 FROM ${this.linksTable} l
              WHERE l.user_id = u.id AND l.mycashback_id = ANY(${ids}::text[])
            ) OR (
              u.extra IS NOT NULL
              AND jsonb_typeof(u.extra -> '_pg_mycashback_linked_ids_raw') = 'array'
              AND jsonb_exists_any(u.extra -> '_pg_mycashback_linked_ids_raw', ${ids}::text[])
            )`,
    );
    if (matchedUsers.length === 0) return [];

    const userIds = matchedUsers.map((u) => u.id);
    const linkRows = await this.db.query<{
      user_id: string;
      mycashback_id: string;
    }>(
      pgSql`SELECT user_id, mycashback_id
            FROM ${this.linksTable}
            WHERE user_id = ANY(${userIds}::text[])
            ORDER BY user_id ASC, array_index ASC`,
    );

    const byUser = new Map<string, string[]>();
    for (const row of linkRows) {
      const list = byUser.get(row.user_id) ?? [];
      list.push(row.mycashback_id);
      byUser.set(row.user_id, list);
    }

    return matchedUsers.map((u) => {
      const extra = extraObjectOf(u.extra);
      const raw = extra._pg_mycashback_linked_ids_raw;
      const linkedIds = Array.isArray(raw) ? raw : (byUser.get(u.id) ?? []);
      return {
        _id: u.id,
        mycashback_linked_ids: linkedIds,
      };
    });
  }

  async listMatchedMyCashbackUserIds(
    criteria: MyCashbackUsersCriteria,
    bounds: { readonly limit: number; readonly maxTimeMS: number },
  ): Promise<string[]> {
    const whereClause = buildCriteriaWhere(criteria);
    return this.db.runWithStatementTimeout(
      String(bounds.maxTimeMS),
      async (tx: PgQueryExecutor) => {
        const rows = await tx.query<{ id: string }>(
          pgSql`SELECT m.id
                FROM ${this.accountsTable} m
                WHERE ${whereClause}
                ORDER BY m.created_at DESC NULLS LAST, m.id DESC
                LIMIT ${bounds.limit}`,
        );
        return rows.map((row) => row.id);
      },
    );
  }

  private async attachBalances(
    rows: readonly AccountSqlRow[],
  ): Promise<MyCashbackStoredRow[]> {
    if (rows.length === 0) return [];
    const ids = rows.filter((r) => r.balance_stored).map((r) => r.id);
    const byId = new Map<string, BalanceSqlRow[]>();
    if (ids.length > 0) {
      const balanceRows = await this.db.query<BalanceSqlRow>(
        pgSql`SELECT user_mycashback_id, array_index, entry_id, amount, currency,
                     ${pgRaw(utcCol('last_updated'))}, ${pgRaw(utcCol('created_at'))}, ${pgRaw(utcCol('updated_at'))}
              FROM ${this.balancesTable}
              WHERE user_mycashback_id = ANY(${ids}::text[])
              ORDER BY user_mycashback_id ASC, array_index ASC`,
      );
      for (const b of balanceRows) {
        const list = byId.get(b.user_mycashback_id) ?? [];
        list.push(b);
        byId.set(b.user_mycashback_id, list);
      }
    }
    return rows.map((row) =>
      mapAccountRow(row, byId.get(row.id), { includeBuyerToken: false }),
    );
  }
}
