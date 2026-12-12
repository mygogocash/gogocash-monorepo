import { ADMIN_V2_LOOKUP_PAGE_SIZE } from '@gogocash/contracts';
import { Types } from 'mongoose';

import {
  isHqCountrySet,
  type AdminCountrySet,
} from 'src/admin/scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from 'src/admin/summary/admin-v2-summary';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { DEFAULT_MARKET } from 'src/utils/market';

import { pgStoredMergePointer } from './pg-sql';
import {
  UserReadPort,
  type AdminLookupMemberQuery,
  type AdminLookupMemberRow,
  type ExactMemberLookupQuery,
  type ExactMemberLookupRow,
  type MemberTextSearch,
  type UniversalSearchMemberClause,
  type UniversalSearchMemberRow,
  type UserActivityMemberRow,
  type UserClaimAttachMemberRow,
  type UserEmailVerifiedRow,
  type UserGoGoPassMemberRow,
  type UserLinkedMyCashbackRow,
  type UserLivenessRow,
  type UserMarketRow,
  type UserMemberSummaryRow,
  type UserMergeLinkRow,
  type UserMyCashbackClaimSubjectRow,
  type UserTermsAcceptanceRow,
} from './user-read.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const USER_MARKET_READ_MAX_TIME_MS = 2_000;
const GOGOPASS_MEMBER_READ_MAX_TIME_MS = 5_000;
const ADMIN_LOOKUP_READ_LIMIT = ADMIN_V2_LOOKUP_PAGE_SIZE + 1;
const ADMIN_LIST_READ_MAX_TIME_MS = 3_000;
const EXACT_LOOKUP_READ_LIMIT = 2;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

function requireObjectIdHex(id: unknown): string {
  if (id instanceof Types.ObjectId) return id.toHexString().toLowerCase();
  if (typeof id === 'string' && OBJECT_ID_HEX.test(id)) {
    return id.toLowerCase();
  }
  throw new Error(`Invalid ObjectId: ${String(id)}`);
}

function escapeSqlLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function orFragments(branches: readonly PgSqlFragment[]): PgSqlFragment {
  if (branches.length === 0) return pgSql`(FALSE)`;
  if (branches.length === 1) return pgSql`(${branches[0]})`;
  return pgSql`(${pgJoin(branches, ' OR ')})`;
}

function andFragments(clauses: readonly PgSqlFragment[]): PgSqlFragment {
  if (clauses.length === 0) return pgSql`TRUE`;
  return pgJoin(
    clauses.map((c) => pgSql`(${c})`),
    ' AND ',
  );
}

function memberMarketScopeSql(countrySet: AdminCountrySet): PgSqlFragment {
  if (isHqCountrySet(countrySet)) return pgSql`TRUE`;
  if (countrySet.length === 0) return pgSql`FALSE`;
  return pgSql`"market" = ANY(${[...countrySet]}::text[])`;
}

function marketScopeSql(countrySet: AdminCountrySet): PgSqlFragment {
  if (isHqCountrySet(countrySet)) return pgSql`TRUE`;
  if (countrySet.length === 0) return pgSql`FALSE`;
  const codes = [...countrySet];
  if (codes.includes(DEFAULT_MARKET)) {
    return pgSql`("market" = ANY(${codes}::text[]) OR "market" IS NULL)`;
  }
  return pgSql`"market" = ANY(${codes}::text[])`;
}

function emailOrUsernameContainsSql(text: string): PgSqlFragment {
  const pattern = `%${escapeSqlLike(text.trim())}%`;
  return pgSql`("email" ILIKE ${pattern} ESCAPE '\\' OR "username" ILIKE ${pattern} ESCAPE '\\')`;
}

function adminLookupMatchSql(query: AdminLookupMemberQuery): PgSqlFragment {
  switch (query.kind) {
    case 'id':
      return pgSql`"id" = ${requireObjectIdHex(query.id)}`;
    case 'emailPrefix':
      return orFragments(
        query.values.map((value) => pgSql`starts_with("email", ${value})`),
      );
    case 'phonePrefix':
      return orFragments(
        query.forms.flatMap((form) =>
          form.startsWith('+')
            ? [
                pgSql`starts_with("mobile", ${form})`,
                pgSql`starts_with("verified_phone_e164", ${form})`,
              ]
            : [pgSql`starts_with("mobile", ${form})`],
        ),
      );
    case 'usernameOrEmailPrefix':
      return orFragments([
        pgSql`"username" ILIKE ${`%${escapeSqlLike(query.username)}%`} ESCAPE '\\'`,
        ...query.emailPrefixes.map(
          (value) => pgSql`starts_with("email", ${value})`,
        ),
      ]);
  }
}

function exactLookupMatchSql(query: ExactMemberLookupQuery): PgSqlFragment {
  switch (query.kind) {
    case 'id':
      return pgSql`"id" = ${requireObjectIdHex(query.id)}`;
    case 'email': {
      const vals = [...query.values];
      return vals.length > 0
        ? pgSql`"email" = ANY(${vals}::text[])`
        : pgSql`FALSE`;
    }
    case 'phone': {
      const forms = [...query.forms];
      if (forms.length === 0) return pgSql`FALSE`;
      return pgSql`("mobile" = ANY(${forms}::text[]) OR "verified_phone_e164" = ANY(${forms}::text[]))`;
    }
  }
}

function universalBranchSql(
  clause: UniversalSearchMemberClause,
): PgSqlFragment[] {
  switch (clause.kind) {
    case 'id':
      return [pgSql`"id" = ${requireObjectIdHex(clause.id)}`];
    case 'email': {
      const vals = [...clause.values];
      return vals.length > 0 ? [pgSql`"email" = ANY(${vals}::text[])`] : [];
    }
    case 'phone': {
      const branches: PgSqlFragment[] = [];
      if (clause.mobiles.length > 0) {
        branches.push(pgSql`"mobile" = ANY(${[...clause.mobiles]}::text[])`);
      }
      if (clause.verifiedE164.length > 0) {
        branches.push(
          pgSql`"verified_phone_e164" = ANY(${[...clause.verifiedE164]}::text[])`,
        );
      }
      return branches;
    }
  }
}

/**
 * `UserReadPort` on PostgreSQL (`0005_core_users.sql`: `users` and
 * `user_mycashback_links`). Keeps all SQL columns, CHECK constraints,
 * `COLLATE "C"` comparisons, and bounded statement timeouts strict.
 */
export class PostgresUserReadAdapter extends UserReadPort {
  private readonly db: PgPoolExecutor;
  private readonly usersTable: ReturnType<typeof pgTable>;
  private readonly linksTable: ReturnType<typeof pgTable>;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.usersTable = pgTable('users', schema);
    this.linksTable = pgTable('user_mycashback_links', schema);
  }

  private runRead<T>(
    maxTimeMS: number | undefined,
    fn: (tx: PgQueryExecutor) => Promise<T>,
  ): Promise<T> {
    if (maxTimeMS === undefined) return fn(this.db);
    return this.db.runWithStatementTimeout(String(Math.trunc(maxTimeMS)), fn);
  }

  async existsById(id: string): Promise<boolean> {
    const hex = requireObjectIdHex(id);
    const row = await this.db.queryOne<{ id: string }>(
      pgSql`SELECT "id" FROM ${this.usersTable} WHERE "id" = ${hex} LIMIT 1`,
    );
    return row !== null;
  }

  async findMarketById(id: string): Promise<UserMarketRow | null> {
    const hex = requireObjectIdHex(id);
    const row = await this.runRead(USER_MARKET_READ_MAX_TIME_MS, (tx) =>
      tx.queryOne<{ id: string; market: string | null }>(
        pgSql`SELECT "id", "market" FROM ${this.usersTable} WHERE "id" = ${hex} LIMIT 1`,
      ),
    );
    if (!row) return null;
    const out: UserMarketRow = { _id: new Types.ObjectId(row.id) };
    if (row.market !== null) out.market = row.market;
    return out;
  }

  async findEmailVerifiedById(
    id: string,
  ): Promise<UserEmailVerifiedRow | null> {
    const hex = requireObjectIdHex(id);
    const row = await this.db.queryOne<{
      id: string;
      email_verified: boolean | null;
    }>(
      pgSql`SELECT "id", "email_verified" FROM ${this.usersTable} WHERE "id" = ${hex} LIMIT 1`,
    );
    if (!row) return null;
    const out: UserEmailVerifiedRow = { _id: new Types.ObjectId(row.id) };
    if (row.email_verified !== null) out.email_verified = row.email_verified;
    return out;
  }

  async findTermsAcceptanceById(
    id: string,
  ): Promise<UserTermsAcceptanceRow | null> {
    const hex = requireObjectIdHex(id);
    const cols = pgRaw(
      `"id", "terms_version_accepted", "terms_content_sha256_accepted", ${utcCol('terms_accepted_at')}, ${utcCol('age_attested_at')}`,
    );
    const row = await this.db.queryOne<{
      id: string;
      terms_version_accepted: string | null;
      terms_content_sha256_accepted: string | null;
      terms_accepted_at: string | null;
      age_attested_at: string | null;
    }>(
      pgSql`SELECT ${cols} FROM ${this.usersTable} WHERE "id" = ${hex} LIMIT 1`,
    );
    if (!row) return null;
    const out: UserTermsAcceptanceRow = { _id: new Types.ObjectId(row.id) };
    if (row.terms_version_accepted !== null) {
      out.terms_version_accepted = row.terms_version_accepted;
    }
    if (row.terms_content_sha256_accepted !== null) {
      out.terms_content_sha256_accepted = row.terms_content_sha256_accepted;
    }
    if (row.terms_accepted_at !== null) {
      out.terms_accepted_at = new Date(row.terms_accepted_at);
    }
    if (row.age_attested_at !== null) {
      out.age_attested_at = new Date(row.age_attested_at);
    }
    return out;
  }

  async findGoGoPassMemberById(
    id: string,
  ): Promise<UserGoGoPassMemberRow | null> {
    const hex = requireObjectIdHex(id);
    const cols = pgRaw(
      `"id", "username", "market", ${utcCol('anonymized_at')}`,
    );
    const row = await this.runRead(GOGOPASS_MEMBER_READ_MAX_TIME_MS, (tx) =>
      tx.queryOne<{
        id: string;
        username: string | null;
        market: string | null;
        anonymized_at: string | null;
      }>(
        pgSql`SELECT ${cols} FROM ${this.usersTable} WHERE "id" = ${hex} LIMIT 1`,
      ),
    );
    if (!row) return null;
    const out: UserGoGoPassMemberRow = { _id: new Types.ObjectId(row.id) };
    if (row.username !== null) out.username = row.username;
    if (row.market !== null) out.market = row.market;
    if (row.anonymized_at !== null) {
      out.anonymized_at = new Date(row.anonymized_at);
    }
    return out;
  }

  async findMyCashbackClaimSubjectById(
    id: string,
  ): Promise<UserMyCashbackClaimSubjectRow | null> {
    const hex = requireObjectIdHex(id);
    const cols = pgRaw(
      `"id", "market", "country", "disabled", ${utcCol('anonymized_at')}, ${utcCol('deletion_requested_at')}`,
    );
    const row = await this.db.queryOne<{
      id: string;
      market: string | null;
      country: string | null;
      disabled: boolean | null;
      anonymized_at: string | null;
      deletion_requested_at: string | null;
    }>(
      pgSql`SELECT ${cols} FROM ${this.usersTable} WHERE "id" = ${hex} LIMIT 1`,
    );
    if (!row) return null;
    const out: UserMyCashbackClaimSubjectRow = {
      _id: new Types.ObjectId(row.id),
      market: row.market ?? DEFAULT_MARKET,
      country: row.country ?? DEFAULT_MARKET,
      disabled: row.disabled ?? false,
    };
    if (row.anonymized_at !== null) {
      out.anonymized_at = new Date(row.anonymized_at);
    }
    if (row.deletion_requested_at !== null) {
      out.deletion_requested_at = new Date(row.deletion_requested_at);
    }
    return out;
  }

  async findMemberSummaryById(
    id: string,
  ): Promise<UserMemberSummaryRow | null> {
    const hex = requireObjectIdHex(id);
    const cols = pgRaw(
      `"id", "market", ${utcCol('created_at')}, "disabled", "wallet_frozen",
       "membership_tier", "merged_into_user_id", ${utcCol('anonymized_at')},
       "email_verified", "verified_phone_e164", ${utcCol('deletion_scheduled_for')}`,
    );
    const row = await this.db.queryOne<{
      id: string;
      market: string | null;
      created_at: string | null;
      disabled: boolean | null;
      wallet_frozen: boolean | null;
      membership_tier: string | null;
      merged_into_user_id: string | null;
      anonymized_at: string | null;
      email_verified: boolean | null;
      verified_phone_e164: string | null;
      deletion_scheduled_for: string | null;
    }>(
      pgSql`SELECT ${cols} FROM ${this.usersTable} WHERE "id" = ${hex} LIMIT 1`,
    );
    if (!row) return null;

    const links = await this.db.query<{ mycashback_id: string }>(
      pgSql`SELECT "mycashback_id" FROM ${this.linksTable} WHERE "user_id" = ${hex} ORDER BY "array_index" ASC`,
    );

    const out: UserMemberSummaryRow = {
      _id: new Types.ObjectId(row.id),
      mycashback_linked_ids: links.map(
        (r) => new Types.ObjectId(r.mycashback_id),
      ),
    };
    if (row.market !== null) out.market = row.market;
    if (row.created_at !== null) out.createdAt = new Date(row.created_at);
    if (row.disabled !== null) out.disabled = row.disabled;
    if (row.wallet_frozen !== null) out.wallet_frozen = row.wallet_frozen;
    if (row.membership_tier !== null) {
      out.membership_tier = row.membership_tier;
    }
    if (row.merged_into_user_id !== null) {
      out.merged_into_user_id = new Types.ObjectId(row.merged_into_user_id);
    }
    if (row.anonymized_at !== null) {
      out.anonymized_at = new Date(row.anonymized_at);
    }
    if (row.email_verified !== null) out.email_verified = row.email_verified;
    if (row.verified_phone_e164 !== null) {
      out.verified_phone_e164 = row.verified_phone_e164;
    }
    if (row.deletion_scheduled_for !== null) {
      out.deletion_scheduled_for = new Date(row.deletion_scheduled_for);
    }
    return out;
  }

  async findActivityMemberById(
    id: string,
  ): Promise<UserActivityMemberRow | null> {
    const hex = requireObjectIdHex(id);
    const row = await this.db.queryOne<{ id: string; market: string | null }>(
      pgSql`SELECT "id", "market" FROM ${this.usersTable} WHERE "id" = ${hex} LIMIT 1`,
    );
    if (!row) return null;
    const out: UserActivityMemberRow = { _id: new Types.ObjectId(row.id) };
    if (row.market !== null) out.market = row.market;
    return out;
  }

  async findActivityMemberByMyCashbackId(
    id: string,
  ): Promise<UserActivityMemberRow | null> {
    if (!OBJECT_ID_HEX.test(id)) return null;
    const mcbHex = id.toLowerCase();
    const row = await this.db.queryOne<{ id: string; market: string | null }>(
      pgSql`
        SELECT u."id", u."market"
        FROM ${this.usersTable} u
        INNER JOIN ${this.linksTable} l ON l."user_id" = u."id"
        WHERE l."mycashback_id" = ${mcbHex}
        LIMIT 1
      `,
    );
    if (!row) return null;
    const out: UserActivityMemberRow = { _id: new Types.ObjectId(row.id) };
    if (row.market !== null) out.market = row.market;
    return out;
  }

  async findAdminLookupMembers(
    query: AdminLookupMemberQuery,
    countrySet: AdminCountrySet,
  ): Promise<AdminLookupMemberRow[]> {
    const where = andFragments([
      adminLookupMatchSql(query),
      pgSql`"anonymized_at" IS NULL`,
      memberMarketScopeSql(countrySet),
    ]);
    const cols = pgRaw(
      `"id", "username", "email", "mobile", "verified_phone_e164", "market", "disabled"`,
    );
    const rows = await this.runRead(ADMIN_LIST_READ_MAX_TIME_MS, (tx) =>
      tx.query<{
        id: string;
        username: string | null;
        email: string | null;
        mobile: string | null;
        verified_phone_e164: string | null;
        market: string | null;
        disabled: boolean | null;
      }>(
        pgSql`
          SELECT ${cols}
          FROM ${this.usersTable}
          WHERE ${where}
          ORDER BY "id" COLLATE "C" DESC
          LIMIT ${ADMIN_LOOKUP_READ_LIMIT}
        `,
      ),
    );
    return rows.map((r) => {
      const out: AdminLookupMemberRow = { _id: new Types.ObjectId(r.id) };
      if (r.username !== null) out.username = r.username;
      if (r.email !== null) out.email = r.email;
      if (r.mobile !== null) out.mobile = r.mobile;
      if (r.verified_phone_e164 !== null) {
        out.verified_phone_e164 = r.verified_phone_e164;
      }
      if (r.market !== null) out.market = r.market;
      if (r.disabled !== null) out.disabled = r.disabled;
      return out;
    });
  }

  async findMemberMarketsByIdsInScope(
    ownerIds: readonly string[],
    countrySet: AdminCountrySet,
  ): Promise<UserMarketRow[]> {
    if (ownerIds.length === 0) return [];
    const hexIds = ownerIds.map(requireObjectIdHex);
    const where = andFragments([
      pgSql`"id" = ANY(${hexIds}::text[])`,
      memberMarketScopeSql(countrySet),
    ]);
    const rows = await this.runRead(ADMIN_LIST_READ_MAX_TIME_MS, (tx) =>
      tx.query<{ id: string; market: string | null }>(
        pgSql`SELECT "id", "market" FROM ${this.usersTable} WHERE ${where} LIMIT ${hexIds.length}`,
      ),
    );
    return rows.map((r) => {
      const out: UserMarketRow = { _id: new Types.ObjectId(r.id) };
      if (r.market !== null) out.market = r.market;
      return out;
    });
  }

  async findMembersForExactLookup(
    query: ExactMemberLookupQuery,
    countrySet: AdminCountrySet,
  ): Promise<ExactMemberLookupRow[]> {
    const where = andFragments([
      exactLookupMatchSql(query),
      pgSql`"anonymized_at" IS NULL`,
      memberMarketScopeSql(countrySet),
    ]);
    const cols = pgRaw(
      `"id", "username", "disabled", "wallet_frozen", ${utcCol('wallet_frozen_at')}`,
    );
    const rows = await this.runRead(ADMIN_LIST_READ_MAX_TIME_MS, (tx) =>
      tx.query<{
        id: string;
        username: string | null;
        disabled: boolean | null;
        wallet_frozen: boolean | null;
        wallet_frozen_at: string | null;
      }>(
        pgSql`SELECT ${cols} FROM ${this.usersTable} WHERE ${where} LIMIT ${EXACT_LOOKUP_READ_LIMIT}`,
      ),
    );
    return rows.map((r) => {
      const out: ExactMemberLookupRow = { _id: new Types.ObjectId(r.id) };
      if (r.username !== null) out.username = r.username;
      if (r.disabled !== null) out.disabled = r.disabled;
      if (r.wallet_frozen !== null) out.wallet_frozen = r.wallet_frozen;
      if (r.wallet_frozen_at !== null) {
        out.wallet_frozen_at = new Date(r.wallet_frozen_at);
      }
      return out;
    });
  }

  async listMembersForUniversalSearch(
    clauses: readonly UniversalSearchMemberClause[],
    limit: number,
    countrySet: AdminCountrySet,
  ): Promise<UniversalSearchMemberRow[]> {
    if (clauses.length === 0) return [];
    const branches = clauses.flatMap((clause) => universalBranchSql(clause));
    const where = andFragments([
      orFragments(branches),
      marketScopeSql(countrySet),
    ]);
    const cols = pgRaw(
      `"id", "username", "email", "mobile", "verified_phone_e164", "market"`,
    );
    const rows = await this.runRead(ADMIN_LIST_READ_MAX_TIME_MS, (tx) =>
      tx.query<{
        id: string;
        username: string | null;
        email: string | null;
        mobile: string | null;
        verified_phone_e164: string | null;
        market: string | null;
      }>(
        pgSql`SELECT ${cols} FROM ${this.usersTable} WHERE ${where} LIMIT ${limit}`,
      ),
    );
    return rows.map((r) => {
      const out: UniversalSearchMemberRow = { _id: new Types.ObjectId(r.id) };
      if (r.username !== null) out.username = r.username;
      if (r.email !== null) out.email = r.email;
      if (r.mobile !== null) out.mobile = r.mobile;
      if (r.verified_phone_e164 !== null) {
        out.verified_phone_e164 = r.verified_phone_e164;
      }
      if (r.market !== null) out.market = r.market;
      return out;
    });
  }

  async findUniversalSearchMembersByIds(
    ids: readonly string[],
    limit: number,
    countrySet: AdminCountrySet,
  ): Promise<UniversalSearchMemberRow[]> {
    if (ids.length === 0) return [];
    const hexIds = ids.map(requireObjectIdHex);
    const where = andFragments([
      pgSql`"id" = ANY(${hexIds}::text[])`,
      marketScopeSql(countrySet),
    ]);
    const cols = pgRaw(
      `"id", "username", "email", "mobile", "verified_phone_e164", "market"`,
    );
    const rows = await this.runRead(ADMIN_LIST_READ_MAX_TIME_MS, (tx) =>
      tx.query<{
        id: string;
        username: string | null;
        email: string | null;
        mobile: string | null;
        verified_phone_e164: string | null;
        market: string | null;
      }>(
        pgSql`SELECT ${cols} FROM ${this.usersTable} WHERE ${where} LIMIT ${limit}`,
      ),
    );
    return rows.map((r) => {
      const out: UniversalSearchMemberRow = { _id: new Types.ObjectId(r.id) };
      if (r.username !== null) out.username = r.username;
      if (r.email !== null) out.email = r.email;
      if (r.mobile !== null) out.mobile = r.mobile;
      if (r.verified_phone_e164 !== null) {
        out.verified_phone_e164 = r.verified_phone_e164;
      }
      if (r.market !== null) out.market = r.market;
      return out;
    });
  }

  async listMemberIdsBySearchAndMarket(
    search: MemberTextSearch,
    countrySet: AdminCountrySet,
  ): Promise<Types.ObjectId[]> {
    const clauses: PgSqlFragment[] = [marketScopeSql(countrySet)];
    if (search.kind !== 'none') {
      clauses.push(emailOrUsernameContainsSql(search.text));
    }
    const rows = await this.runRead(ADMIN_V2_SUMMARY_MAX_TIME_MS, (tx) =>
      tx.query<{ id: string }>(
        pgSql`SELECT "id" FROM ${this.usersTable} WHERE ${andFragments(clauses)}`,
      ),
    );
    return rows.map((r) => new Types.ObjectId(r.id));
  }

  async filterMemberIdsInScope(
    holderIds: readonly string[],
    search: MemberTextSearch,
    countrySet: AdminCountrySet,
  ): Promise<Types.ObjectId[]> {
    if (holderIds.length === 0) return [];
    const hexIds = holderIds.map(requireObjectIdHex);
    const clauses: PgSqlFragment[] = [
      pgSql`"id" = ANY(${hexIds}::text[])`,
      marketScopeSql(countrySet),
    ];
    if (search.kind !== 'none') {
      clauses.push(emailOrUsernameContainsSql(search.text));
    }
    const rows = await this.db.query<{ id: string }>(
      pgSql`SELECT "id" FROM ${this.usersTable} WHERE ${andFragments(clauses)}`,
    );
    return rows.map((r) => new Types.ObjectId(r.id));
  }

  async listMemberIdsByEmailSearch(
    text: string,
    limit: number,
  ): Promise<Types.ObjectId[]> {
    const pattern = `%${escapeSqlLike(text.trim())}%`;
    const rows = await this.db.query<{ id: string }>(
      pgSql`SELECT "id" FROM ${this.usersTable} WHERE "email" ILIKE ${pattern} ESCAPE '\\' LIMIT ${limit}`,
    );
    return rows.map((r) => new Types.ObjectId(r.id));
  }

  async listMemberIdsInMarketScope(
    countrySet: AdminCountrySet,
  ): Promise<Types.ObjectId[]> {
    const rows = await this.db.query<{ id: string }>(
      pgSql`SELECT "id" FROM ${this.usersTable} WHERE ${marketScopeSql(countrySet)}`,
    );
    return rows.map((r) => new Types.ObjectId(r.id));
  }

  async findMembersByLinkedMyCashbackIds(
    accountIds: readonly string[],
  ): Promise<UserLinkedMyCashbackRow[]> {
    if (accountIds.length === 0) return [];
    const hexIds = accountIds.map(requireObjectIdHex);
    const rows = await this.db.query<{
      id: string;
      mycashback_linked_ids: string[] | null;
    }>(
      pgSql`
        SELECT u."id",
          (SELECT array_agg(l."mycashback_id" ORDER BY l."array_index" ASC)
           FROM ${this.linksTable} l
           WHERE l."user_id" = u."id") AS "mycashback_linked_ids"
        FROM ${this.usersTable} u
        WHERE EXISTS (
          SELECT 1
          FROM ${this.linksTable} l2
          WHERE l2."user_id" = u."id"
            AND l2."mycashback_id" = ANY(${hexIds}::text[])
        )
      `,
    );
    return rows.map((r) => ({
      _id: new Types.ObjectId(r.id),
      mycashback_linked_ids: (r.mycashback_linked_ids ?? []).map(
        (id) => new Types.ObjectId(id),
      ),
    }));
  }

  async findLivenessById(id: Types.ObjectId): Promise<UserLivenessRow | null> {
    const hex = requireObjectIdHex(id);
    const cols = pgRaw(
      `"id", "disabled", ${utcCol('anonymized_at')}, ${utcCol('deletion_scheduled_for')}, ${utcCol('deletion_requested_at')}, "merged_into_user_id"`,
    );
    const row = await this.db.queryOne<{
      id: string;
      disabled: boolean | null;
      anonymized_at: string | null;
      deletion_scheduled_for: string | null;
      deletion_requested_at: string | null;
      merged_into_user_id: string | null;
    }>(
      pgSql`SELECT ${cols} FROM ${this.usersTable} WHERE "id" = ${hex} LIMIT 1`,
    );
    if (!row) return null;
    const out: UserLivenessRow = { _id: new Types.ObjectId(row.id) };
    if (row.disabled !== null) out.disabled = row.disabled;
    if (row.anonymized_at !== null) {
      out.anonymized_at = new Date(row.anonymized_at);
    }
    if (row.deletion_scheduled_for !== null) {
      out.deletion_scheduled_for = new Date(row.deletion_scheduled_for);
    }
    if (row.deletion_requested_at !== null) {
      out.deletion_requested_at = new Date(row.deletion_requested_at);
    }
    if (row.merged_into_user_id !== null) {
      out.merged_into_user_id = new Types.ObjectId(row.merged_into_user_id);
    }
    return out;
  }

  async findMergeLinkById(
    id: Types.ObjectId,
  ): Promise<UserMergeLinkRow | null> {
    const hex = requireObjectIdHex(id);
    const row = await this.db.queryOne<{
      id: string;
      merged_into_user_id: string | null;
      merged_into_user_id_raw: unknown;
      stored_null_keys: string[] | null;
    }>(
      pgSql`SELECT "id", "merged_into_user_id", "merged_into_user_id_raw", "stored_null_keys" FROM ${this.usersTable} WHERE "id" = ${hex} LIMIT 1`,
    );
    if (!row) return null;
    // A pointer the move kept raw (a name, a blank, a number) is answered as
    // it is, so following it fails closed instead of reading as "not merged"
    // (#9096).
    return { _id: new Types.ObjectId(row.id), ...pgStoredMergePointer(row) };
  }

  async findConversionOwnerMarketById(
    id: Types.ObjectId | string,
  ): Promise<UserMarketRow | null> {
    const hex = requireObjectIdHex(id);
    const row = await this.db.queryOne<{ id: string; market: string | null }>(
      pgSql`SELECT "id", "market" FROM ${this.usersTable} WHERE "id" = ${hex} LIMIT 1`,
    );
    if (!row) return null;
    const out: UserMarketRow = { _id: new Types.ObjectId(row.id) };
    if (row.market !== null) out.market = row.market;
    return out;
  }

  async findClaimAttachMemberById(
    id: string,
  ): Promise<UserClaimAttachMemberRow | null> {
    const hex = requireObjectIdHex(id);
    const cols = pgRaw(
      `"id", "market", "disabled", ${utcCol('deletion_requested_at')}`,
    );
    const row = await this.db.queryOne<{
      id: string;
      market: string | null;
      disabled: boolean | null;
      deletion_requested_at: string | null;
    }>(
      pgSql`SELECT ${cols} FROM ${this.usersTable} WHERE "id" = ${hex} LIMIT 1`,
    );
    if (!row) return null;
    const out: UserClaimAttachMemberRow = { _id: new Types.ObjectId(row.id) };
    if (row.market !== null) out.market = row.market;
    if (row.disabled !== null) out.disabled = row.disabled;
    if (row.deletion_requested_at !== null) {
      out.deletion_requested_at = new Date(row.deletion_requested_at);
    }
    return out;
  }
}
