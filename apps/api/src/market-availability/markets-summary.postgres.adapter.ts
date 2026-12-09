import { Injectable } from '@nestjs/common';

import {
  isHqCountrySet,
  type AdminCountrySet,
} from 'src/admin/scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from 'src/admin/summary/admin-v2-summary';
import {
  pgJoin,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { DEFAULT_MARKET } from 'src/utils/market';

import { type MarketCount, MarketsSummaryPort } from './markets-summary.port';

export type MarketsSummaryPostgresTableSchemas = {
  usersSchema?: string;
  withdrawsSchema?: string;
};

type MarketCountSqlRow = {
  market: string | null;
  count: number;
};

const STATEMENT_TIMEOUT = `${ADMIN_V2_SUMMARY_MAX_TIME_MS}ms`;

function marketScopeCondition(
  countrySet: AdminCountrySet,
): PgSqlFragment | null {
  if (isHqCountrySet(countrySet)) return null;
  if (countrySet.length === 0) return pgSql`FALSE`;
  const codes = [...countrySet];
  if (codes.includes(DEFAULT_MARKET)) {
    return pgSql`(market = ANY(${codes}::text[]) OR market IS NULL)`;
  }
  return pgSql`market = ANY(${codes}::text[])`;
}

function whereAnd(conditions: readonly PgSqlFragment[]): PgSqlFragment {
  return pgJoin(conditions, ' AND ');
}

function mapMarketCounts(rows: readonly MarketCountSqlRow[]): MarketCount[] {
  return rows.map((row) => ({
    market: row.market ?? null,
    count: Number(row.count),
  }));
}

/**
 * `MarketsSummaryPort` on PostgreSQL via direct `pg` (`pg-sql.ts`), reading
 * `users` (`0005_core_users.sql`) and `withdraws`
 * (`0007_core_withdraws_and_balances.sql`) inside a transaction-local
 * `statement_timeout` matching `ADMIN_V2_SUMMARY_MAX_TIME_MS`.
 */
@Injectable()
export class PostgresMarketsSummaryAdapter extends MarketsSummaryPort {
  private readonly db: PgPoolExecutor;
  private readonly usersTable: PgRawSql;
  private readonly withdrawsTable: PgRawSql;

  constructor(
    connection: PgPoolConnection,
    schema?: string,
    tables?: MarketsSummaryPostgresTableSchemas,
  ) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.usersTable = pgTable('users', tables?.usersSchema ?? schema);
    this.withdrawsTable = pgTable(
      'withdraws',
      tables?.withdrawsSchema ?? schema,
    );
  }

  async countMembersByMarket(
    countrySet: AdminCountrySet,
  ): Promise<MarketCount[]> {
    const conditions: PgSqlFragment[] = [pgSql`disabled IS NOT TRUE`];
    const scope = marketScopeCondition(countrySet);
    if (scope) conditions.push(scope);

    const rows = await this.db.runWithStatementTimeout(
      STATEMENT_TIMEOUT,
      (tx) =>
        tx.query<MarketCountSqlRow>(
          pgSql`SELECT market COLLATE "C" AS market, count(*)::int AS count
                FROM ${this.usersTable}
                WHERE ${whereAnd(conditions)}
                GROUP BY market COLLATE "C"`,
        ),
    );
    return mapMarketCounts(rows);
  }

  async countSignupsByMarket(
    since: Date,
    until: Date,
    countrySet: AdminCountrySet,
  ): Promise<MarketCount[]> {
    const conditions: PgSqlFragment[] = [
      pgSql`created_at >= ${since.toISOString()}::timestamptz`,
      pgSql`created_at <= ${until.toISOString()}::timestamptz`,
    ];
    const scope = marketScopeCondition(countrySet);
    if (scope) conditions.push(scope);

    const rows = await this.db.runWithStatementTimeout(
      STATEMENT_TIMEOUT,
      (tx) =>
        tx.query<MarketCountSqlRow>(
          pgSql`SELECT market COLLATE "C" AS market, count(*)::int AS count
                FROM ${this.usersTable}
                WHERE ${whereAnd(conditions)}
                GROUP BY market COLLATE "C"`,
        ),
    );
    return mapMarketCounts(rows);
  }

  async countWithdrawalsInReviewByMarket(
    countrySet: AdminCountrySet,
  ): Promise<MarketCount[]> {
    const conditions: PgSqlFragment[] = [
      pgSql`status = 'pending'`,
      pgSql`parent_withdraw_id IS NULL`,
    ];
    const scope = marketScopeCondition(countrySet);
    if (scope) conditions.push(scope);

    const rows = await this.db.runWithStatementTimeout(
      STATEMENT_TIMEOUT,
      (tx) =>
        tx.query<MarketCountSqlRow>(
          pgSql`SELECT market COLLATE "C" AS market, count(*)::int AS count
                FROM ${this.withdrawsTable}
                WHERE ${whereAnd(conditions)}
                GROUP BY market COLLATE "C"`,
        ),
    );
    return mapMarketCounts(rows);
  }
}
