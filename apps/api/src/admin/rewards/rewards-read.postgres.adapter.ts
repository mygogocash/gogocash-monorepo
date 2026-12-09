import { Types } from 'mongoose';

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

import { escapeLikeLiteral } from '../admin-b2-pg.helpers';
import type { AdminCountrySet } from '../scope/admin-geo-scope';
import { REWARDS_READ_MAX_TIME_MS } from './reward-history-filters';
import {
  RewardsReadPort,
  type RewardGiverRow,
  type RewardHistoryPage,
  type RewardHistoryPageQuery,
} from './rewards-read.port';
import {
  REWARD_SUMMARY_MAX_TIME_MS,
  type RewardsSummaryFacet,
} from './rewards-summary';

type RewardPeriods = Parameters<RewardsReadPort['rewardsSummary']>[0];
type MemberSummary = Record<string, unknown>;
type RewardHistoryRow = Record<string, unknown>;
type PgFragment = PgSqlFragment | PgRawSql;

const DEFAULT_MARKET = 'TH';
const MAX_GIVERS = 200;

const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i;
const UNPAID_PAYOUT_STATUSES = [
  'scheduled',
  'cancelled',
  'not_given',
  'failed',
] as const;

const ISO_UTC = (expr: string) =>
  `to_char((${expr}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

function toDate(value: string | Date | null | undefined): Date {
  if (value instanceof Date) return value;
  return new Date(String(value));
}

function normalizeCurrency(expr: string): string {
  return `UPPER(COALESCE(NULLIF(BTRIM(${expr}), ''), 'USD'))`;
}

const WALLET_ADJUSTMENT_REWARD_FILTER = pgRaw(`
  wa.type = 'credit'
  AND wa.partner_reversal_kind IS NULL
  AND wa.partner_reversal_conversion_object_id IS NULL
  AND wa.partner_reversal_conversion_id IS NULL
  AND wa.partner_reversal_source IS NULL
  AND wa.partner_reversal_episode IS NULL
  AND wa.partner_reversal_partner_status IS NULL
  AND wa.partner_reversal_reason_type IS NULL
  AND wa.partner_reversal_brand IS NULL
  AND wa.partner_reversal_subject IS NULL
  AND wa.partner_reversal_bonus_conversion_object_id IS NULL
  AND wa.partner_reversal_final IS NULL
  AND (wa.extra IS NULL OR NOT (wa.extra ? 'partner_reversal'))
`);

const REWARD_CONVERSION_FILTER = pgRaw(`
  c.offer_name = 'reward_conversion_quest'
  AND c.conversion_status IS DISTINCT FROM 'quarantined'
`);

const WA_REWARD_KIND_SQL = `COALESCE(
  NULLIF(BTRIM(wa.reward_kind), ''),
  CASE
    WHEN LOWER(BTRIM(COALESCE(wa.reason, ''))) = 'giveaway' THEN 'giveaway'
    WHEN LOWER(BTRIM(COALESCE(wa.reason, ''))) = 'reward' THEN 'prize'
    ELSE NULL
  END
)`;

const CONV_REWARD_KIND_SQL = `CASE
  WHEN COALESCE(c.adv_sub3, '') LIKE 'quest-%' THEN 'prize'
  ELSE NULL
END`;

function buildMember(row: {
  member_id: string;
  member_email: string | null;
  member_username: string | null;
  member_country: string | null;
}): MemberSummary {
  const member: MemberSummary = {
    _id: new Types.ObjectId(row.member_id),
  };
  if (row.member_email !== null) member.email = row.member_email;
  if (row.member_username !== null) member.username = row.member_username;
  if (row.member_country !== null) member.market = row.member_country;
  return member;
}

type RawHistoryRow = Record<string, unknown> & {
  id: string;
  user_id: string;
  source: 'wallet_adjustment' | 'reward_conversion' | 'scheduled_reward';
  amount: string | null;
  amount_minor: number | null;
  currency: string;
  reason: string | null;
  reference: string | null;
  given_by: string | null;
  admin_name: string | null;
  reward_kind: string | null;
  scheduled_id: string | null;
  pay_at: string | null;
  late: boolean | null;
  given_at: string | null;
  status: string | null;
  row_time: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  settled_at: string | null;
  not_given_code: string | null;
  member_id: string | null;
  member_email: string | null;
  member_username: string | null;
  member_country: string | null;
};

function mapHistoryRow(row: RawHistoryRow): RewardHistoryRow {
  const member = row.member_id
    ? buildMember({
        member_id: row.member_id,
        member_email: row.member_email,
        member_username: row.member_username,
        member_country: row.member_country,
      })
    : undefined;

  if (row.source === 'scheduled_reward') {
    const out: RewardHistoryRow = {
      _id: new Types.ObjectId(row.id),
      user_id: new Types.ObjectId(row.user_id),
      amount_minor: Number(row.amount_minor ?? 0),
      currency: row.currency,
      reason: row.reason ?? null,
      reference: row.reference ?? null,
      admin_name: row.admin_name ?? null,
      given_at: null,
      source: 'scheduled_reward',
      reward_kind: row.reward_kind ?? null,
      status: row.status ?? 'scheduled',
      pay_at: row.pay_at !== null ? toDate(row.pay_at) : null,
    };
    if (row.status !== 'scheduled' && row.row_time) {
      out.row_time = toDate(row.row_time);
    }
    if (row.cancelled_at) out.cancelled_at = toDate(row.cancelled_at);
    if (row.cancelled_by !== null) out.cancelled_by = row.cancelled_by;
    if (row.cancel_reason !== null) out.cancel_reason = row.cancel_reason;
    if (row.not_given_code !== null) out.not_given_code = row.not_given_code;
    if (member) out.member = member;
    return out;
  }

  if (row.source === 'reward_conversion') {
    const out: RewardHistoryRow = {
      _id: new Types.ObjectId(row.id),
      user_id: new Types.ObjectId(row.user_id),
      amount: Number(row.amount ?? 0),
      currency: row.currency,
      reason: row.reason ?? null,
      reference: null,
      given_by: null,
      given_at: toDate(row.given_at),
      source: 'reward_conversion',
      reward_kind: row.reward_kind ?? null,
    };
    if (member) out.member = member;
    return out;
  }

  const out: RewardHistoryRow = {
    _id: new Types.ObjectId(row.id),
    user_id: new Types.ObjectId(row.user_id),
    amount: Number(row.amount ?? 0),
    currency: row.currency,
    reason: row.reason ?? null,
    reference: row.reference ?? null,
    given_by: row.given_by ?? null,
    given_at: toDate(row.given_at),
    source: 'wallet_adjustment',
    reward_kind: row.reward_kind ?? null,
  };
  if (row.scheduled_id) {
    out.scheduled_id = new Types.ObjectId(row.scheduled_id);
    if (row.pay_at !== null) {
      out.pay_at = toDate(row.pay_at);
    }
    out.late = Boolean(row.late);
  }
  if (member) out.member = member;
  return out;
}

/**
 * Direct `pg` implementation of `RewardsReadPort`.
 */
export class PostgresRewardsReadAdapter extends RewardsReadPort {
  private readonly poolExec: PgPoolExecutor;
  private readonly schema: string | undefined;

  constructor(pool: PgPoolConnection, schema?: string) {
    super();
    this.poolExec = toPgPoolExecutor(pool);
    this.schema = schema;
  }

  private t(tableName: string): PgRawSql {
    return pgTable(tableName, this.schema);
  }

  private runWithTimeout<T>(
    ms: number,
    fn: (
      exec: Parameters<PgPoolExecutor['runWithStatementTimeout']>[1] extends (
        arg: infer A,
      ) => unknown
        ? A
        : never,
    ) => Promise<T>,
  ): Promise<T> {
    return this.poolExec.runWithStatementTimeout(`${ms}ms`, fn);
  }

  private marketScopeSql(countrySet?: AdminCountrySet | null): PgFragment {
    if (!countrySet || countrySet === 'all') {
      return pgRaw('TRUE');
    }
    if (countrySet.length === 0) {
      return pgRaw('FALSE');
    }
    if (countrySet.includes(DEFAULT_MARKET)) {
      return pgSql`(u.country = ANY(${countrySet}::text[]) OR u.country IS NULL)`;
    }
    return pgSql`u.country = ANY(${countrySet}::text[])`;
  }

  override async findMemberForScope(
    memberId: string,
    countrySet: AdminCountrySet = 'all',
  ): Promise<MemberSummary | null> {
    if (!OBJECT_ID_PATTERN.test(memberId)) {
      return null;
    }
    const rows = await this.poolExec.query<{
      id: string;
      email: string | null;
      username: string | null;
      country: string | null;
    }>(pgSql`
      SELECT u.id, u.email, u.username, u.country
      FROM ${this.t('users')} u
      WHERE u.id = ${memberId.toLowerCase()}
        AND ${this.marketScopeSql(countrySet)}
      LIMIT 1
    `);
    const row = rows[0];
    if (!row) return null;
    return buildMember({
      member_id: row.id,
      member_email: row.email,
      member_username: row.username,
      member_country: row.country,
    });
  }

  override async rewardsSummary(
    periods: RewardPeriods,
    countrySet: AdminCountrySet,
  ): Promise<RewardsSummaryFacet> {
    const scopeSql = this.marketScopeSql(countrySet);
    const yearStartIso = periods.yearStart.toISOString();
    const nextYearStartIso = periods.nextYearStart.toISOString();
    const monthStartIso = periods.monthStart.toISOString();
    const nextMonthStartIso = periods.nextMonthStart.toISOString();

    return this.runWithTimeout(REWARD_SUMMARY_MAX_TIME_MS, async (exec) => {
      const baseCte = pgSql`
        WITH reward_rows AS (
          SELECT
            wa.user_id,
            ${pgRaw(normalizeCurrency('wa.currency'))} AS currency,
            COALESCE(${pgRaw(WA_REWARD_KIND_SQL)}, 'untyped') AS reward_kind,
            COALESCE(wa.created_at, wa.updated_at) AS ts,
            trunc(round((wa.amount)::numeric * 100, 9)) AS minor
          FROM ${this.t('wallet_adjustments')} wa
          LEFT JOIN ${this.t('users')} u ON u.id = wa.user_id
          WHERE ${WALLET_ADJUSTMENT_REWARD_FILTER}
            AND ${scopeSql}
            AND COALESCE(wa.created_at, wa.updated_at) >= ${yearStartIso}::timestamptz
            AND COALESCE(wa.created_at, wa.updated_at) < ${nextYearStartIso}::timestamptz

          UNION ALL

          SELECT
            c.user_id,
            ${pgRaw(normalizeCurrency('c.currency'))} AS currency,
            COALESCE(${pgRaw(CONV_REWARD_KIND_SQL)}, 'untyped') AS reward_kind,
            COALESCE(c.datetime_conversion, c.created_at) AS ts,
            trunc(round((c.payout)::numeric * 100, 9)) AS minor
          FROM ${this.t('conversions')} c
          LEFT JOIN ${this.t('users')} u ON u.id = c.user_id
          WHERE ${REWARD_CONVERSION_FILTER}
            AND ${scopeSql}
            AND COALESCE(c.datetime_conversion, c.created_at) >= ${yearStartIso}::timestamptz
            AND COALESCE(c.datetime_conversion, c.created_at) < ${nextYearStartIso}::timestamptz
        )
      `;

      const kindRows = await exec.query<{
        currency: string;
        reward_kind: string | null;
        month_count: number;
        month_minor: string;
        year_count: number;
        year_minor: string;
      }>(pgSql`
        ${baseCte}
        SELECT
          currency,
          reward_kind,
          COUNT(*) FILTER (
            WHERE ts >= ${monthStartIso}::timestamptz
              AND ts < ${nextMonthStartIso}::timestamptz
          )::int AS month_count,
          COALESCE(SUM(minor) FILTER (
            WHERE ts >= ${monthStartIso}::timestamptz
              AND ts < ${nextMonthStartIso}::timestamptz
          ), 0)::text AS month_minor,
          COUNT(*)::int AS year_count,
          COALESCE(SUM(minor), 0)::text AS year_minor
        FROM reward_rows
        GROUP BY currency, reward_kind
      `);

      const memberRows = await exec.query<{
        currency: string;
        month: number;
        year: number;
      }>(pgSql`
        ${baseCte}
        SELECT
          currency,
          COUNT(DISTINCT user_id) FILTER (
            WHERE ts >= ${monthStartIso}::timestamptz
              AND ts < ${nextMonthStartIso}::timestamptz
          )::int AS month,
          COUNT(DISTINCT user_id)::int AS year
        FROM reward_rows
        GROUP BY currency
      `);

      return {
        kinds: kindRows.map((r) => ({
          _id: {
            currency: r.currency,
            kind: r.reward_kind,
          },
          month_count: r.month_count,
          month_minor: Number(r.month_minor),
          year_count: r.year_count,
          year_minor: Number(r.year_minor),
        })),
        members: memberRows.map((r) => ({
          _id: r.currency,
          month: r.month,
          year: r.year,
        })),
      };
    });
  }

  override async rewardHistoryPage(
    query: RewardHistoryPageQuery,
  ): Promise<RewardHistoryPage> {
    const scopeSql = this.marketScopeSql(query.countrySet);
    const status = query.status ?? 'given';
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.max(1, query.limit ?? 20);
    const includeGiven = status === 'given' || status === 'all';
    const payoutStatuses: readonly string[] =
      status === 'all'
        ? UNPAID_PAYOUT_STATUSES
        : status === 'given'
          ? []
          : [status];

    const branches: PgFragment[] = [];

    if (includeGiven) {
      branches.push(pgSql`
        SELECT
          wa.id,
          wa.user_id,
          'wallet_adjustment'::text AS source,
          (wa.amount)::text AS amount,
          NULL::bigint AS amount_minor,
          ${pgRaw(normalizeCurrency('wa.currency'))} AS currency,
          NULLIF(wa.reason, '') AS reason,
          wa.reference,
          NULLIF(wa.admin_name, '') AS given_by,
          NULL::text AS admin_name,
          wa.admin_id AS actor_id,
          ${pgRaw(WA_REWARD_KIND_SQL)} AS reward_kind,
          wa.scheduled_id,
          ${pgRaw(ISO_UTC('wa.pay_at'))} AS pay_at,
          wa.late,
          ${pgRaw(ISO_UTC('COALESCE(wa.created_at, wa.updated_at)'))} AS given_at,
          NULL::text AS status,
          ${pgRaw(ISO_UTC('COALESCE(wa.created_at, wa.updated_at)'))} AS row_time,
          COALESCE(wa.created_at, wa.updated_at) AS sort_ts,
          NULL::text AS cancelled_at,
          NULL::text AS cancelled_by,
          NULL::text AS cancel_reason,
          NULL::text AS settled_at,
          NULL::text AS not_given_code,
          u.id AS member_id,
          u.email AS member_email,
          u.username AS member_username,
          u.country AS member_country
        FROM ${this.t('wallet_adjustments')} wa
        LEFT JOIN ${this.t('users')} u ON u.id = wa.user_id
        WHERE ${WALLET_ADJUSTMENT_REWARD_FILTER}
          AND ${scopeSql}
      `);

      branches.push(pgSql`
        SELECT
          c.id,
          c.user_id,
          'reward_conversion'::text AS source,
          (c.payout)::text AS amount,
          NULL::bigint AS amount_minor,
          ${pgRaw(normalizeCurrency('c.currency'))} AS currency,
          c.adv_sub1 AS reason,
          NULL::text AS reference,
          NULL::text AS given_by,
          NULL::text AS admin_name,
          c.reward_idempotency_actor_id AS actor_id,
          ${pgRaw(CONV_REWARD_KIND_SQL)} AS reward_kind,
          NULL::text AS scheduled_id,
          NULL::text AS pay_at,
          NULL::boolean AS late,
          ${pgRaw(ISO_UTC('COALESCE(c.datetime_conversion, c.created_at)'))} AS given_at,
          NULL::text AS status,
          ${pgRaw(ISO_UTC('COALESCE(c.datetime_conversion, c.created_at)'))} AS row_time,
          COALESCE(c.datetime_conversion, c.created_at) AS sort_ts,
          NULL::text AS cancelled_at,
          NULL::text AS cancelled_by,
          NULL::text AS cancel_reason,
          NULL::text AS settled_at,
          NULL::text AS not_given_code,
          u.id AS member_id,
          u.email AS member_email,
          u.username AS member_username,
          u.country AS member_country
        FROM ${this.t('conversions')} c
        LEFT JOIN ${this.t('users')} u ON u.id = c.user_id
        WHERE ${REWARD_CONVERSION_FILTER}
          AND ${scopeSql}
      `);
    }

    if (payoutStatuses.length > 0) {
      branches.push(pgSql`
        SELECT
          sr.id,
          sr.user_id,
          'scheduled_reward'::text AS source,
          NULL::text AS amount,
          sr.amount_minor,
          ${pgRaw(normalizeCurrency('sr.currency'))} AS currency,
          sr.reason,
          sr.reference,
          NULL::text AS given_by,
          NULLIF(sr.admin_name, '') AS admin_name,
          sr.admin_id AS actor_id,
          NULLIF(BTRIM(sr.reward_kind), '') AS reward_kind,
          NULL::text AS scheduled_id,
          ${pgRaw(ISO_UTC('sr.pay_at'))} AS pay_at,
          NULL::boolean AS late,
          NULL::text AS given_at,
          sr.status,
          ${pgRaw(ISO_UTC('sr.pay_at'))} AS row_time,
          sr.pay_at AS sort_ts,
          ${pgRaw(ISO_UTC('sr.cancelled_at'))} AS cancelled_at,
          sr.cancelled_by,
          sr.cancel_reason,
          ${pgRaw(ISO_UTC('sr.settled_at'))} AS settled_at,
          sr.not_given_code,
          u.id AS member_id,
          u.email AS member_email,
          u.username AS member_username,
          u.country AS member_country
        FROM ${this.t('scheduled_rewards')} sr
        LEFT JOIN ${this.t('users')} u ON u.id = sr.user_id
        WHERE sr.status = ANY(${[...payoutStatuses]}::text[])
          AND ${scopeSql}
      `);
    }

    const unionSql = branches.reduce((acc, branch, idx) =>
      idx === 0 ? branch : pgSql`${acc} UNION ALL ${branch}`,
    );

    const outerFilters: PgSqlFragment[] = [];
    if (query.memberId) {
      if (!OBJECT_ID_PATTERN.test(query.memberId)) {
        return { rows: [], total: 0 };
      }
      outerFilters.push(pgSql`user_id = ${query.memberId.toLowerCase()}`);
    }
    if (query.kind) {
      outerFilters.push(pgSql`reward_kind = ${query.kind}`);
    }
    if (query.giverId) {
      outerFilters.push(
        pgSql`LOWER(COALESCE(actor_id, '')) = ${query.giverId.toLowerCase()}`,
      );
    }
    if (query.range?.from) {
      outerFilters.push(
        pgSql`sort_ts >= ${query.range.from.toISOString()}::timestamptz`,
      );
    }
    if (query.range?.to) {
      outerFilters.push(
        pgSql`sort_ts <= ${query.range.to.toISOString()}::timestamptz`,
      );
    }
    const trimmedSearch = query.search?.trim();
    if (trimmedSearch) {
      const pattern = `%${escapeLikeLiteral(trimmedSearch)}%`;
      outerFilters.push(pgSql`(
        user_id ILIKE ${pattern} ESCAPE '\\'
        OR COALESCE(reason, '') ILIKE ${pattern} ESCAPE '\\'
        OR COALESCE(reference, '') ILIKE ${pattern} ESCAPE '\\'
        OR COALESCE(given_by, '') ILIKE ${pattern} ESCAPE '\\'
        OR COALESCE(admin_name, '') ILIKE ${pattern} ESCAPE '\\'
        OR COALESCE(member_email, '') ILIKE ${pattern} ESCAPE '\\'
        OR COALESCE(member_username, '') ILIKE ${pattern} ESCAPE '\\'
      )`);
    }

    const whereClause =
      outerFilters.length > 0
        ? pgSql`WHERE ${pgJoin(outerFilters, ' AND ')}`
        : pgRaw('');

    const orderSql =
      status === 'scheduled'
        ? pgRaw('ORDER BY sort_ts ASC, id COLLATE "C" ASC')
        : pgRaw('ORDER BY sort_ts DESC, id COLLATE "C" DESC');

    const offset = (page - 1) * limit;

    return this.runWithTimeout(REWARDS_READ_MAX_TIME_MS, async (exec) => {
      const baseCte = pgSql`
        WITH combined AS (
          ${unionSql}
        ),
        filtered AS (
          SELECT * FROM combined
          ${whereClause}
        )
      `;

      const countRows = await exec.query<{ total: number }>(pgSql`
        ${baseCte}
        SELECT COUNT(*)::int AS total FROM filtered
      `);
      const total = countRows[0]?.total ?? 0;
      if (total === 0) {
        return { rows: [], total: 0 };
      }

      const rows = await exec.query<RawHistoryRow>(pgSql`
        ${baseCte}
        SELECT
          id, user_id, source, amount, amount_minor, currency, reason,
          reference, given_by, admin_name, reward_kind, scheduled_id,
          pay_at, late, given_at, status, row_time, cancelled_at,
          cancelled_by, cancel_reason, settled_at, not_given_code,
          member_id, member_email, member_username, member_country
        FROM filtered
        ${orderSql}
        LIMIT ${limit}
        OFFSET ${offset}
      `);

      return {
        rows: rows.map(mapHistoryRow),
        total,
      };
    });
  }

  override async rewardGivers(
    countrySet: AdminCountrySet,
  ): Promise<RewardGiverRow[]> {
    const scopeSql = this.marketScopeSql(countrySet);

    return this.runWithTimeout(REWARDS_READ_MAX_TIME_MS, async (exec) => {
      const rows = await exec.query<{ id: string; username: string }>(pgSql`
        WITH actor_ids AS (
          SELECT DISTINCT wa.admin_id COLLATE "C" AS actor_id
          FROM ${this.t('wallet_adjustments')} wa
          LEFT JOIN ${this.t('users')} u ON u.id = wa.user_id
          WHERE ${WALLET_ADJUSTMENT_REWARD_FILTER}
            AND ${scopeSql}
            AND wa.admin_id ~ '^[0-9a-fA-F]{24}$'

          UNION

          SELECT DISTINCT c.reward_idempotency_actor_id COLLATE "C" AS actor_id
          FROM ${this.t('conversions')} c
          LEFT JOIN ${this.t('users')} u ON u.id = c.user_id
          WHERE ${REWARD_CONVERSION_FILTER}
            AND ${scopeSql}
            AND c.reward_idempotency_actor_id ~ '^[0-9a-fA-F]{24}$'
        )
        SELECT
          LOWER(a.actor_id) AS id,
          ua.username
        FROM actor_ids a
        INNER JOIN ${this.t('user_admins')} ua ON ua.id = LOWER(a.actor_id)
        ORDER BY ua.username ASC, id COLLATE "C" ASC
        LIMIT ${MAX_GIVERS}
      `);

      return rows.map((r) => ({ id: r.id, username: r.username }));
    });
  }
}
