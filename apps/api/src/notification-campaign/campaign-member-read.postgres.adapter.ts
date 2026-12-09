import type { NotificationCampaignAudience } from '@gogocash/contracts';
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

import {
  CampaignMemberReadPort,
  type CampaignAudiencePageQuery,
  type CampaignAudienceQuery,
  type CampaignDeliverableEmailPageQuery,
  type CampaignEmailMemberPage,
  type CampaignEmailMemberRow,
  type CampaignMemberEmailRow,
  type CampaignMemberLocaleRow,
  type CampaignReachCounts,
  type CampaignReachQuery,
} from './campaign-member-read.port';
import { normalizeAudienceValues } from './notification-campaign-audience';

const USERS_TABLE = 'users';
const PREFS_TABLE = 'notification_preferences';
const DEVICES_TABLE = 'push_devices';

const EMAIL_MEMBER_COLUMNS = pgRaw(
  'u.id, u.email, u.market, u.country, u.membership_tier',
);

type UserIdSqlRow = { id: string };

type MemberEmailSqlRow = {
  id: string;
  email: string | null;
  locale: string | null;
};

type MemberLocaleSqlRow = {
  id: string;
  locale: string | null;
};

type EmailMemberSqlRow = {
  id: string;
  email: string | null;
  market: string | null;
  country: string | null;
  membership_tier: string | null;
};

type EmailMemberFacetSqlRow = {
  total: string;
  page: EmailMemberSqlRow[] | null;
};

type ReachSqlRow = {
  push: string;
  email: string;
  inbox_promo: string;
};

type CountSqlRow = { count: string };

function isValidObjectId(value: unknown): value is Types.ObjectId | string {
  if (value instanceof Types.ObjectId) return true;
  return typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);
}

function toHex(value: Types.ObjectId | string): string {
  return value instanceof Types.ObjectId
    ? value.toHexString()
    : new Types.ObjectId(value).toHexString();
}

function toEmailMemberRow(row: EmailMemberSqlRow): CampaignEmailMemberRow {
  return {
    _id: new Types.ObjectId(row.id),
    ...(row.email !== null ? { email: row.email } : {}),
    ...(row.market !== null ? { market: row.market } : {}),
    ...(row.country !== null ? { country: row.country } : {}),
    ...(row.membership_tier !== null
      ? { membership_tier: row.membership_tier }
      : {}),
  };
}

/**
 * `CampaignMemberReadPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * against `0005_core_users.sql` (`users`) and
 * `0045_user_identity_and_erasure_tables.sql` (`notification_preferences`,
 * `push_devices`). Shares the single normalized audience predicate helper with
 * MongoDB so dry-run counts and batch fan-out match identically.
 */
export class PostgresCampaignMemberReadAdapter extends CampaignMemberReadPort {
  private readonly db: PgQueryExecutor;
  private readonly usersTable: ReturnType<typeof pgTable>;
  private readonly prefsTable: ReturnType<typeof pgTable>;
  private readonly devicesTable: ReturnType<typeof pgTable>;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.usersTable = pgTable(USERS_TABLE, schema);
    this.prefsTable = pgTable(PREFS_TABLE, schema);
    this.devicesTable = pgTable(DEVICES_TABLE, schema);
  }

  private audienceConditions(
    market: string,
    audience: NotificationCampaignAudience | undefined,
  ): PgSqlFragment[] {
    const countries = normalizeAudienceValues(audience?.countries);
    const tiers = normalizeAudienceValues(audience?.membership_tiers, {
      uppercase: false,
    });
    const conditions: PgSqlFragment[] = [
      pgSql`u.market = ${market}`,
      pgSql`u.disabled IS DISTINCT FROM true`,
      pgSql`u.anonymized_at IS NULL`,
    ];
    if (countries.length > 0) {
      conditions.push(pgSql`u.country = ANY(${countries}::text[])`);
    }
    if (tiers.length > 0) {
      conditions.push(pgSql`u.membership_tier = ANY(${tiers}::text[])`);
    }
    return conditions;
  }

  async listAudiencePage({
    market,
    audience,
    cursorAfter,
    limit,
  }: CampaignAudiencePageQuery): Promise<Types.ObjectId[]> {
    const conditions = this.audienceConditions(market, audience);
    if (
      typeof cursorAfter === 'string' &&
      cursorAfter.length > 0 &&
      Types.ObjectId.isValid(cursorAfter)
    ) {
      conditions.push(pgSql`u.id > ${toHex(cursorAfter)}`);
    }
    const safeLimit = Math.max(0, Math.trunc(limit));
    if (safeLimit === 0) return [];
    const rows = await this.db.query<UserIdSqlRow>(pgSql`
      SELECT u.id
      FROM ${this.usersTable} AS u
      WHERE ${pgJoin(conditions, ' AND ')}
      ORDER BY u.id COLLATE "C" ASC
      LIMIT ${safeLimit}
    `);
    return rows.map((row) => new Types.ObjectId(row.id));
  }

  async findEmailRows(
    ids: readonly Types.ObjectId[],
  ): Promise<CampaignMemberEmailRow[]> {
    if (ids.length === 0) return [];
    const hexes = ids.map((id) => toHex(id));
    const rows = await this.db.query<MemberEmailSqlRow>(pgSql`
      SELECT u.id, u.email, u.locale
      FROM ${this.usersTable} AS u
      WHERE u.id = ANY(${hexes}::text[])
        AND u.email IS NOT NULL
        AND u.email <> ''
        AND u.email_verified IS TRUE
    `);
    return rows.map((row) => ({
      _id: new Types.ObjectId(row.id),
      ...(row.email !== null ? { email: row.email } : {}),
      ...(row.locale !== null ? { locale: row.locale } : {}),
    }));
  }

  async findLocale(
    userId: Types.ObjectId,
  ): Promise<CampaignMemberLocaleRow | null> {
    if (!isValidObjectId(userId)) return null;
    const row = await this.db.queryOne<MemberLocaleSqlRow>(pgSql`
      SELECT u.id, u.locale
      FROM ${this.usersTable} AS u
      WHERE u.id = ${toHex(userId)}
      LIMIT 1
    `);
    if (!row) return null;
    return {
      _id: new Types.ObjectId(row.id),
      ...(row.locale !== null ? { locale: row.locale } : {}),
    };
  }

  async listEmailMembersPage({
    market,
    skip,
    limit,
  }: {
    market: string;
    skip: number;
    limit: number;
  }): Promise<CampaignEmailMemberPage> {
    const conditions = [
      ...this.audienceConditions(market, {}),
      pgSql`u.email IS NOT NULL`,
      pgSql`u.email <> ''`,
      pgSql`u.email_verified IS TRUE`,
      pgSql`EXISTS (
        SELECT 1
        FROM ${this.prefsTable} AS p
        WHERE p.user_id = u.id
          AND p.email_enabled IS TRUE
      )`,
    ];
    const safeSkip = Math.max(0, Math.trunc(skip));
    const safeLimit = Math.max(0, Math.trunc(limit));

    const facet = await this.db.queryOne<EmailMemberFacetSqlRow>(pgSql`
      WITH matched AS (
        SELECT ${EMAIL_MEMBER_COLUMNS}
        FROM ${this.usersTable} AS u
        WHERE ${pgJoin(conditions, ' AND ')}
      )
      SELECT
        (SELECT COUNT(*)::text FROM matched) AS total,
        COALESCE(
          (
            SELECT json_agg(t ORDER BY t.id COLLATE "C" ASC)
            FROM (
              SELECT id, email, market, country, membership_tier
              FROM matched
              ORDER BY id COLLATE "C" ASC
              OFFSET ${safeSkip}
              LIMIT ${safeLimit}
            ) AS t
          ),
          '[]'::json
        ) AS page
    `);

    const pageRows = Array.isArray(facet?.page) ? facet.page : [];
    return {
      total: Number(facet?.total ?? 0),
      page: pageRows.map(toEmailMemberRow),
    };
  }

  async countAudience({
    market,
    audience,
  }: CampaignAudienceQuery): Promise<number> {
    const conditions = this.audienceConditions(market, audience);
    const row = await this.db.queryOne<CountSqlRow>(pgSql`
      SELECT COUNT(*)::text AS count
      FROM ${this.usersTable} AS u
      WHERE ${pgJoin(conditions, ' AND ')}
    `);
    return Number(row?.count ?? 0);
  }

  async countReachable({
    market,
    audience,
    promotional,
    optOut,
  }: CampaignReachQuery): Promise<CampaignReachCounts> {
    const conditions = this.audienceConditions(market, audience);
    const inboxCondition = promotional
      ? optOut
        ? pgSql`COUNT(*) FILTER (
            WHERE EXISTS (
              SELECT 1 FROM ${this.prefsTable} AS p
              WHERE p.user_id = u.id AND p.marketing_in_app_enabled IS FALSE
            )
          )::text AS inbox_promo`
        : pgSql`COUNT(*) FILTER (
            WHERE EXISTS (
              SELECT 1 FROM ${this.prefsTable} AS p
              WHERE p.user_id = u.id AND p.marketing_in_app_enabled IS TRUE
            )
          )::text AS inbox_promo`
      : pgSql`'0'::text AS inbox_promo`;

    const row = await this.db.queryOne<ReachSqlRow>(pgSql`
      SELECT
        COUNT(*) FILTER (
          WHERE EXISTS (
            SELECT 1 FROM ${this.prefsTable} AS p
            WHERE p.user_id = u.id AND p.push_enabled IS TRUE
          )
          AND EXISTS (
            SELECT 1 FROM ${this.devicesTable} AS d
            WHERE d.user_id = u.id
          )
        )::text AS push,
        COUNT(*) FILTER (
          WHERE u.email IS NOT NULL
            AND u.email <> ''
            AND u.email_verified IS TRUE
            AND EXISTS (
              SELECT 1 FROM ${this.prefsTable} AS p
              WHERE p.user_id = u.id AND p.email_enabled IS TRUE
            )
        )::text AS email,
        ${inboxCondition}
      FROM ${this.usersTable} AS u
      WHERE ${pgJoin(conditions, ' AND ')}
    `);

    return {
      push: Number(row?.push ?? 0),
      email: Number(row?.email ?? 0),
      inboxPromo: Number(row?.inbox_promo ?? 0),
    };
  }

  async listDeliverableEmailPage({
    market,
    audience,
    cursorAfter,
    limit,
  }: CampaignDeliverableEmailPageQuery): Promise<CampaignEmailMemberRow[]> {
    const conditions = [
      ...this.audienceConditions(market, audience),
      pgSql`u.email IS NOT NULL`,
      pgSql`u.email <> ''`,
      pgSql`u.email_verified IS TRUE`,
      pgSql`EXISTS (
        SELECT 1
        FROM ${this.prefsTable} AS p
        WHERE p.user_id = u.id
          AND p.email_enabled IS TRUE
      )`,
    ];
    if (
      typeof cursorAfter === 'string' &&
      cursorAfter.length > 0 &&
      Types.ObjectId.isValid(cursorAfter)
    ) {
      conditions.push(pgSql`u.id > ${toHex(cursorAfter)}`);
    }
    const safeLimit = Math.max(0, Math.trunc(limit));
    if (safeLimit === 0) return [];
    const rows = await this.db.query<EmailMemberSqlRow>(pgSql`
      SELECT ${EMAIL_MEMBER_COLUMNS}
      FROM ${this.usersTable} AS u
      WHERE ${pgJoin(conditions, ' AND ')}
      ORDER BY u.id COLLATE "C" ASC
      LIMIT ${safeLimit}
    `);
    return rows.map(toEmailMemberRow);
  }
}
