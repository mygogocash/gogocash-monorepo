import { Injectable } from '@nestjs/common';
import type { Pool } from 'pg';

import {
  pgJoin,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import { marketScopeSql } from '../admin-pg-read.helpers';
import type { AdminCountrySet } from '../scope/admin-geo-scope';
import {
  DashboardMembersPort,
  type ActiveMemberIds,
  type DashboardGrowthActivity,
  type DashboardTimeWindow,
  type MemberIdText,
  type MemberMix,
  type MemberMixGroup,
  type ShopperMemberIds,
} from './dashboard-members.port';
import type { GrowthTruthWindows } from './growth-truth';

type CountRow = { count: number };
type IdRow = { id: string | null };

function whereAnd(clauses: PgSqlFragment[]): PgSqlFragment {
  return clauses.length === 0 ? pgSql`TRUE` : pgJoin(clauses, ' AND ');
}

function validJoinDateSql(prefix = ''): PgSqlFragment {
  if (prefix) {
    throw new Error('Unexpected prefix');
  }
  return pgSql`created_at IS NOT NULL AND created_at_kind IS DISTINCT FROM 'text' AND created_at_kind IS DISTINCT FROM 'number' AND created_at_kind IS DISTINCT FROM 'null'`;
}

/**
 * PostgreSQL adapter for {@link DashboardMembersPort} backed by `users`,
 * `user_mycashbacks`, `deeplinks`, `conversions`, `points`, and `withdraws`.
 */
@Injectable()
export class PostgresDashboardMembersAdapter extends DashboardMembersPort {
  private readonly executor: PgPoolExecutor;
  private readonly usersTable;
  private readonly myCashbackTable;
  private readonly deeplinksTable;
  private readonly conversionsTable;
  private readonly pointsTable;
  private readonly withdrawsTable;

  constructor(pool: Pool, schema?: string) {
    super();
    this.executor = toPgPoolExecutor(pool);
    this.usersTable = pgTable('users', schema);
    this.myCashbackTable = pgTable('user_mycashbacks', schema);
    this.deeplinksTable = pgTable('deeplinks', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.pointsTable = pgTable('points', schema);
    this.withdrawsTable = pgTable('withdraws', schema);
  }

  private countUsersWhere(clauses: PgSqlFragment[]): Promise<number> {
    return this.executor
      .query<CountRow>(
        pgSql`SELECT COUNT(*)::int AS count FROM ${this.usersTable} WHERE ${whereAnd(clauses)}`,
      )
      .then((rows) => rows[0]?.count ?? 0);
  }

  private countMyCashbackWhere(clauses: PgSqlFragment[]): Promise<number> {
    return this.executor
      .query<CountRow>(
        pgSql`SELECT COUNT(*)::int AS count FROM ${this.myCashbackTable} WHERE ${whereAnd(clauses)}`,
      )
      .then((rows) => rows[0]?.count ?? 0);
  }

  countMembers(countrySet: AdminCountrySet): Promise<number> {
    const scope = marketScopeSql(countrySet);
    return this.countUsersWhere(scope ? [scope] : []);
  }

  countMyCashbackAccounts(): Promise<number> {
    return this.countMyCashbackWhere([]);
  }

  countMembersForInsights(countrySet: AdminCountrySet): Promise<number> {
    return this.countMembers(countrySet);
  }

  countMyCashbackAccountsForInsights(): Promise<number> {
    return this.countMyCashbackAccounts();
  }

  countMembersJoinedBy(at: Date, countrySet: AdminCountrySet): Promise<number> {
    const atIso = at.toISOString();
    const clauses: PgSqlFragment[] = [
      validJoinDateSql(),
      pgSql`created_at <= ${atIso}::timestamptz`,
    ];
    const scope = marketScopeSql(countrySet);
    if (scope) clauses.push(scope);
    return this.countUsersWhere(clauses);
  }

  countMyCashbackAccountsJoinedBy(at: Date): Promise<number> {
    const atIso = at.toISOString();
    return this.countMyCashbackWhere([
      validJoinDateSql(),
      pgSql`created_at <= ${atIso}::timestamptz`,
    ]);
  }

  countMembersJoinedIn(
    window: DashboardTimeWindow,
    countrySet: AdminCountrySet,
  ): Promise<number> {
    const fromIso = window.from.toISOString();
    const toIso = window.to.toISOString();
    const clauses: PgSqlFragment[] = [
      validJoinDateSql(),
      pgSql`created_at >= ${fromIso}::timestamptz`,
      pgSql`created_at <= ${toIso}::timestamptz`,
    ];
    const scope = marketScopeSql(countrySet);
    if (scope) clauses.push(scope);
    return this.countUsersWhere(clauses);
  }

  countMyCashbackAccountsJoinedIn(
    window: DashboardTimeWindow,
  ): Promise<number> {
    const fromIso = window.from.toISOString();
    const toIso = window.to.toISOString();
    return this.countMyCashbackWhere([
      validJoinDateSql(),
      pgSql`created_at >= ${fromIso}::timestamptz`,
      pgSql`created_at <= ${toIso}::timestamptz`,
    ]);
  }

  countMembersWithNoJoinDate(countrySet: AdminCountrySet): Promise<number> {
    const clauses: PgSqlFragment[] = [
      pgSql`created_at IS NULL AND (created_at_kind IS NULL OR created_at_kind = 'null')`,
    ];
    const scope = marketScopeSql(countrySet);
    if (scope) clauses.push(scope);
    return this.countUsersWhere(clauses);
  }

  countMembersJoinedAfter(
    at: Date,
    countrySet: AdminCountrySet,
  ): Promise<number> {
    const atIso = at.toISOString();
    const clauses: PgSqlFragment[] = [
      validJoinDateSql(),
      pgSql`created_at > ${atIso}::timestamptz`,
    ];
    const scope = marketScopeSql(countrySet);
    if (scope) clauses.push(scope);
    return this.countUsersWhere(clauses);
  }

  memberMix(
    window: DashboardTimeWindow,
    countrySet: AdminCountrySet,
  ): Promise<MemberMix[]> {
    const fromIso = window.from.toISOString();
    const toIso = window.to.toISOString();
    const scope = marketScopeSql(countrySet);
    const scopeWhere = scope ?? pgSql`TRUE`;

    return Promise.all([
      this.executor.query<MemberMixGroup>(pgSql`
        SELECT
          to_char(created_at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD') COLLATE "C" AS _id,
          COUNT(*)::int AS users
        FROM ${this.usersTable}
        WHERE ${scopeWhere}
          AND ${validJoinDateSql()}
          AND created_at >= ${fromIso}::timestamptz
          AND created_at <= ${toIso}::timestamptz
        GROUP BY 1
        ORDER BY _id ASC
      `),
      this.executor.query<MemberMixGroup>(pgSql`
        SELECT
          lower(COALESCE(provider, '')) COLLATE "C" AS _id,
          COUNT(*)::int AS users
        FROM ${this.usersTable}
        WHERE ${scopeWhere}
        GROUP BY 1
        ORDER BY users DESC, _id ASC
        LIMIT 8
      `),
      this.executor.query<MemberMixGroup>(pgSql`
        SELECT
          (CASE
            WHEN country_kind = 'null' OR country IS NULL THEN ''
            ELSE country
          END) COLLATE "C" AS _id,
          COUNT(*)::int AS users
        FROM ${this.usersTable}
        WHERE ${scopeWhere}
        GROUP BY 1
        ORDER BY users DESC, _id ASC
        LIMIT 8
      `),
    ]).then(([timeSeries, providers, countries]) => [
      { timeSeries, providers, countries },
    ]);
  }

  countMembersJoinedInPeriodBefore(
    window: DashboardTimeWindow,
    countrySet: AdminCountrySet,
  ): Promise<number> {
    return this.countMembersJoinedIn(window, countrySet);
  }

  async growthActivity(
    windows: GrowthTruthWindows,
  ): Promise<DashboardGrowthActivity> {
    const cohortFrom = windows.d30Cohort.from.toISOString();
    const cohortTo = windows.d30Cohort.to.toISOString();

    const [
      registeredRows,
      cohortRows,
      activeMemberIds30d,
      shopperMemberIds30d,
      activeMemberIds7d,
    ] = await Promise.all([
      this.executor.query<CountRow>(pgSql`
        SELECT COUNT(*)::int AS count
        FROM ${this.usersTable}
        WHERE disabled IS DISTINCT FROM TRUE
          AND disabled_kind IS DISTINCT FROM 'boolean_true'
      `),
      this.executor.query<IdRow>(pgSql`
        SELECT id
        FROM ${this.usersTable}
        WHERE ${validJoinDateSql()}
          AND created_at >= ${cohortFrom}::timestamptz
          AND created_at < ${cohortTo}::timestamptz
      `),
      this.distinctActiveUserIdGroups(windows.trailing30d),
      this.distinctMonthlyShopperIdGroups(windows.trailing30d),
      this.distinctActiveUserIdGroups(windows.last7d),
    ]);

    return {
      registeredMembers: registeredRows[0]?.count ?? 0,
      cohortMemberIds: cohortRows
        .map((r) => r.id)
        .filter((id): id is string => typeof id === 'string'),
      activeMemberIds30d,
      shopperMemberIds30d,
      activeMemberIds7d,
    };
  }

  private async distinctActiveUserIdGroups(
    window: DashboardTimeWindow,
  ): Promise<ActiveMemberIds> {
    const fromIso = window.from.toISOString();
    const toIso = window.to.toISOString();

    const [deeplinks, conversions, points, withdraws] = await Promise.all([
      this.executor.query<IdRow>(pgSql`
        SELECT DISTINCT
          CASE WHEN user_id_kind = 'null' THEN NULL ELSE user_id END AS id
        FROM ${this.deeplinksTable}
        WHERE (
          (created_at >= ${fromIso}::timestamptz AND created_at <= ${toIso}::timestamptz)
          OR (
            click_date_kind = 'array'
            AND EXISTS (
              SELECT 1
              FROM unnest(click_date) AS dt
              WHERE dt >= ${fromIso}::timestamptz AND dt <= ${toIso}::timestamptz
            )
          )
        )
      `),
      this.executor.query<IdRow>(pgSql`
        SELECT DISTINCT user_id AS id
        FROM ${this.conversionsTable}
        WHERE datetime_conversion IS NOT NULL
          AND datetime_conversion_kind IS DISTINCT FROM 'text'
          AND datetime_conversion_kind IS DISTINCT FROM 'null'
          AND datetime_conversion >= ${fromIso}::timestamptz
          AND datetime_conversion <= ${toIso}::timestamptz
          AND user_id IS NOT NULL
          AND user_id ~ '^[0-9a-f]{24}$'
          AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
      `),
      this.executor.query<IdRow>(pgSql`
        SELECT DISTINCT user_id AS id
        FROM ${this.pointsTable}
        WHERE created_at IS NOT NULL
          AND created_at_kind IS DISTINCT FROM 'text'
          AND created_at_kind IS DISTINCT FROM 'null'
          AND created_at >= ${fromIso}::timestamptz
          AND created_at <= ${toIso}::timestamptz
      `),
      this.executor.query<IdRow>(pgSql`
        SELECT DISTINCT
          CASE
            WHEN user_id_kind = 'string' THEN user_id_raw #>> '{}'
            WHEN user_id_kind = 'null' THEN NULL
            ELSE user_id
          END AS id
        FROM ${this.withdrawsTable}
        WHERE created_at IS NOT NULL
          AND created_at_kind IS DISTINCT FROM 'text'
          AND created_at_kind IS DISTINCT FROM 'null'
          AND created_at >= ${fromIso}::timestamptz
          AND created_at <= ${toIso}::timestamptz
      `),
    ]);

    return [
      deeplinks.map((r): MemberIdText => r.id ?? null),
      conversions.map((r): MemberIdText => r.id ?? null),
      points.map((r): MemberIdText => r.id ?? null),
      withdraws.map((r): MemberIdText => r.id ?? null),
    ];
  }

  private async distinctMonthlyShopperIdGroups(
    window: DashboardTimeWindow,
  ): Promise<ShopperMemberIds> {
    const fromIso = window.from.toISOString();
    const toIso = window.to.toISOString();

    const [deeplinks, conversions] = await Promise.all([
      this.executor.query<IdRow>(pgSql`
        SELECT DISTINCT
          CASE WHEN user_id_kind = 'null' THEN NULL ELSE user_id END AS id
        FROM ${this.deeplinksTable}
        WHERE click_date_kind = 'array'
          AND EXISTS (
            SELECT 1
            FROM unnest(click_date) AS dt
            WHERE dt >= ${fromIso}::timestamptz AND dt <= ${toIso}::timestamptz
          )
      `),
      this.executor.query<IdRow>(pgSql`
        SELECT DISTINCT user_id AS id
        FROM ${this.conversionsTable}
        WHERE datetime_conversion IS NOT NULL
          AND datetime_conversion_kind IS DISTINCT FROM 'text'
          AND datetime_conversion_kind IS DISTINCT FROM 'null'
          AND datetime_conversion >= ${fromIso}::timestamptz
          AND datetime_conversion <= ${toIso}::timestamptz
          AND user_id IS NOT NULL
          AND user_id ~ '^[0-9a-f]{24}$'
          AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
          AND quest_synthetic_reward IS DISTINCT FROM TRUE
          AND offer_name IS DISTINCT FROM 'reward_conversion_quest'
      `),
    ]);

    return [
      deeplinks.map((r): MemberIdText => r.id ?? null),
      conversions.map((r): MemberIdText => r.id ?? null),
    ];
  }
}
