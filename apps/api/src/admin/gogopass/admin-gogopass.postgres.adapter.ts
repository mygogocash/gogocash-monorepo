import {
  ADMIN_V2_GOGOPASS_BENEFIT_KEY,
  ADMIN_V2_GOGOPASS_BONUS_ACTION,
  ADMIN_V2_GOGOPASS_ENTITLEMENT_ID,
  ADMIN_V2_GOGOPASS_MEMBER_STATUSES,
  ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH,
} from '@gogocash/contracts';

import type { GoGoPassBenefitEnvironment } from 'src/customer-billing/gogopass-benefits';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { DEFAULT_MARKET } from 'src/utils/market';
import type { AdminCountrySet } from '../scope/admin-geo-scope';
import {
  AdminGoGoPassPort,
  MEMBER_ID_TEXT,
  type GoGoPassBenefitPeriod,
  type GoGoPassBonusPointRow,
  type GoGoPassMemberRow,
  type GoGoPassMembersPage,
  type GoGoPassMembersPageQuery,
  type GoGoPassMembershipRow,
  type GoGoPassWaiverRow,
} from './admin-gogopass.port';

const GOGOPASS_READ_TIMEOUT = '5000ms';
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const WAIVER_SLOTS = Array.from(
  { length: ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH },
  (_, index) => index + 1,
);

function utcCol(col: string, alias: string): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

const MEMBERSHIP_COLUMNS = pgRaw(
  `m.user_id,
   m.provider_status,
   m.provider_store,
   ${utcCol('m.start_date', 'start_date')},
   ${utcCol('m.end_date', 'end_date')},
   ${utcCol('m.original_purchase_at', 'original_purchase_at')},
   m.will_renew,
   m.stored_null_keys`,
);

type StoredMembershipPgRow = {
  user_id: string;
  provider_status: string | null;
  provider_store: string | null;
  start_date: string | null;
  end_date: string | null;
  original_purchase_at: string | null;
  will_renew: boolean | null;
  stored_null_keys: string[] | null;
};

type StoredMemberPgRow = StoredMembershipPgRow & {
  username: string | null;
};

function requireObjectIdHex(value: string, label: string): string {
  if (!MEMBER_ID_TEXT.test(value)) {
    throw new Error(`Invalid ${label}: expected 24 hex characters`);
  }
  return value.toLowerCase();
}

function marketPredicate(countrySet: AdminCountrySet): PgSqlFragment {
  if (countrySet === 'all') {
    return pgSql`TRUE`;
  }
  if (countrySet.length === 0) {
    return pgSql`FALSE`;
  }
  const markets = [...countrySet];
  if (markets.includes(DEFAULT_MARKET)) {
    return pgSql`(u.market = ANY(${markets}::text[]) OR u.market IS NULL)`;
  }
  return pgSql`u.market = ANY(${markets}::text[])`;
}

function decodeInstant(value: string | null, label: string): Date {
  if (value === null) {
    throw new Error(`Expected non-null ${label} timestamp`);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid ${label} timestamp`);
  }
  return parsed;
}

function decodeMembershipRow(
  row: StoredMembershipPgRow,
): GoGoPassMembershipRow {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = {
    user_id: row.user_id,
  };
  if (row.provider_status !== null) {
    out.provider_status = row.provider_status;
  }
  if (row.provider_store !== null) {
    out.provider_store = row.provider_store;
  } else if (nullKeys.has('provider_store')) {
    out.provider_store = null;
  }
  if (row.start_date !== null) {
    out.start_date = decodeInstant(row.start_date, 'start_date');
  }
  if (row.end_date !== null) {
    out.end_date = decodeInstant(row.end_date, 'end_date');
  } else if (nullKeys.has('end_date')) {
    out.end_date = null;
  }
  if (row.original_purchase_at !== null) {
    out.original_purchase_at = decodeInstant(
      row.original_purchase_at,
      'original_purchase_at',
    );
  } else if (nullKeys.has('original_purchase_at')) {
    out.original_purchase_at = null;
  }
  if (row.will_renew !== null) {
    out.will_renew = row.will_renew;
  } else if (nullKeys.has('will_renew')) {
    out.will_renew = null;
  }
  return out as GoGoPassMembershipRow;
}

function decodeMemberRow(row: StoredMemberPgRow): GoGoPassMemberRow {
  const base = decodeMembershipRow(row);
  return {
    ...base,
    user: row.username !== null ? { username: row.username } : {},
  };
}

/**
 * Direct-`pg` PostgreSQL adapter for `AdminGoGoPassPort`.
 * Enforces `5000ms` statement timeouts, UTC ISO decoding, `stored_null_keys`
 * fidelity (`0021_memberships.sql`), and market-scoped joins (`0005_core_users.sql`).
 */
export class PostgresAdminGoGoPassAdapter extends AdminGoGoPassPort {
  private readonly membershipsTable: ReturnType<typeof pgTable>;
  private readonly usersTable: ReturnType<typeof pgTable>;
  private readonly redemptionsTable: ReturnType<typeof pgTable>;
  private readonly pointsTable: ReturnType<typeof pgTable>;

  constructor(
    private readonly connection: PgPoolConnection,
    schema?: string,
  ) {
    super();
    this.membershipsTable = pgTable('memberships', schema);
    this.usersTable = pgTable('users', schema);
    this.redemptionsTable = pgTable('gogopass_benefit_redemptions', schema);
    this.pointsTable = pgTable('points', schema);
  }

  async listMembers(
    countrySet: AdminCountrySet,
    environment: GoGoPassBenefitEnvironment,
  ): Promise<GoGoPassMemberRow[]> {
    const db = toPgPoolExecutor(this.connection);
    const statuses = [...ADMIN_V2_GOGOPASS_MEMBER_STATUSES];
    const marketClause = marketPredicate(countrySet);

    return db.runWithStatementTimeout(GOGOPASS_READ_TIMEOUT, async (tx) => {
      const rows = await tx.query<StoredMemberPgRow>(pgSql`
        SELECT ${MEMBERSHIP_COLUMNS}, u.username
        FROM ${this.membershipsTable} m
        INNER JOIN ${this.usersTable} u ON u.id = m.user_id
        WHERE m.source = 'revenuecat'
          AND m.provider_entitlement_id = ${ADMIN_V2_GOGOPASS_ENTITLEMENT_ID}
          AND m.provider_environment = ${environment}
          AND m.provider_status = ANY(${statuses}::text[])
          AND u.anonymized_at IS NULL
          AND ${marketClause}
      `);
      return rows.map(decodeMemberRow);
    });
  }

  async pageMembers(
    query: GoGoPassMembersPageQuery,
  ): Promise<GoGoPassMembersPage> {
    const db = toPgPoolExecutor(this.connection);
    const statuses = [...ADMIN_V2_GOGOPASS_MEMBER_STATUSES];
    const marketClause = marketPredicate(query.countrySet);
    const statusClause = query.status
      ? pgSql`m.provider_status = ${query.status}`
      : pgSql`m.provider_status = ANY(${statuses}::text[])`;

    let searchClause = pgSql`TRUE`;
    if (query.search) {
      const needle = query.search;
      const usernameMatch = pgSql`(u.username IS NOT NULL AND strpos(lower(u.username), lower(${needle})) > 0)`;
      if (MEMBER_ID_TEXT.test(needle)) {
        const memberHex = needle.toLowerCase();
        searchClause = pgSql`(${usernameMatch} OR m.user_id = ${memberHex})`;
      } else {
        searchClause = usernameMatch;
      }
    }

    const whereClause = pgSql`
      m.source = 'revenuecat'
      AND m.provider_entitlement_id = ${ADMIN_V2_GOGOPASS_ENTITLEMENT_ID}
      AND m.provider_environment = ${query.environment}
      AND ${statusClause}
      AND u.anonymized_at IS NULL
      AND ${marketClause}
      AND ${searchClause}
    `;

    const offset = Math.max(0, (query.page - 1) * query.limit);

    return db.runWithStatementTimeout(GOGOPASS_READ_TIMEOUT, async (tx) => {
      const countRows = await tx.query<{ total: number }>(pgSql`
        SELECT COUNT(*)::int AS total
        FROM ${this.membershipsTable} m
        INNER JOIN ${this.usersTable} u ON u.id = m.user_id
        WHERE ${whereClause}
      `);
      const total = countRows[0]?.total ?? 0;
      const rows = await tx.query<StoredMemberPgRow>(pgSql`
        SELECT ${MEMBERSHIP_COLUMNS}, u.username
        FROM ${this.membershipsTable} m
        INNER JOIN ${this.usersTable} u ON u.id = m.user_id
        WHERE ${whereClause}
        ORDER BY m.start_date DESC NULLS LAST, m.user_id COLLATE "C" ASC
        LIMIT ${query.limit} OFFSET ${offset}
      `);
      return {
        rows: rows.map(decodeMemberRow),
        total,
      };
    });
  }

  async findMembership(
    userId: string,
    environment: GoGoPassBenefitEnvironment,
  ): Promise<GoGoPassMembershipRow | null> {
    const memberHex = requireObjectIdHex(userId, 'user_id');
    const db = toPgPoolExecutor(this.connection);
    const statuses = [...ADMIN_V2_GOGOPASS_MEMBER_STATUSES];

    return db.runWithStatementTimeout(GOGOPASS_READ_TIMEOUT, async (tx) => {
      const rows = await tx.query<StoredMembershipPgRow>(pgSql`
        SELECT ${MEMBERSHIP_COLUMNS}
        FROM ${this.membershipsTable} m
        WHERE m.user_id = ${memberHex}
          AND m.source = 'revenuecat'
          AND m.provider_entitlement_id = ${ADMIN_V2_GOGOPASS_ENTITLEMENT_ID}
          AND m.provider_environment = ${environment}
          AND m.provider_status = ANY(${statuses}::text[])
        LIMIT 1
      `);
      const row = rows[0];
      return row ? decodeMembershipRow(row) : null;
    });
  }

  async waiverRedemptions(
    periods: readonly GoGoPassBenefitPeriod[],
  ): Promise<GoGoPassWaiverRow[]> {
    if (periods.length === 0) return [];
    const clauses = periods.map((period) => {
      const memberHex = requireObjectIdHex(period.user_id, 'user_id');
      const startIso = period.period_start.toISOString();
      return pgSql`(r.user_id = ${memberHex} AND r.period_start = ${startIso}::timestamptz)`;
    });
    const db = toPgPoolExecutor(this.connection);

    return db.runWithStatementTimeout(GOGOPASS_READ_TIMEOUT, async (tx) => {
      const rows = await tx.query<{
        user_id: string;
        discount_amount: string | null;
      }>(pgSql`
        SELECT r.user_id, r.discount_amount::text AS discount_amount
        FROM ${this.redemptionsTable} r
        WHERE r.benefit_key = ${ADMIN_V2_GOGOPASS_BENEFIT_KEY}
          AND r.slot = ANY(${WAIVER_SLOTS}::int[])
          AND (${pgJoin(clauses, ' OR ')})
      `);
      return rows.map((row) =>
        row.discount_amount !== null
          ? {
              user_id: row.user_id,
              discount_amount: Number(row.discount_amount),
            }
          : { user_id: row.user_id },
      );
    });
  }

  async bonusPoints(
    userIds: readonly string[],
  ): Promise<GoGoPassBonusPointRow[]> {
    if (userIds.length === 0) return [];
    const memberHexes = userIds.map((id) => requireObjectIdHex(id, 'user_id'));
    const db = toPgPoolExecutor(this.connection);

    return db.runWithStatementTimeout(GOGOPASS_READ_TIMEOUT, async (tx) => {
      const rows = await tx.query<{
        user_id: string;
        type: string | null;
        point: number | null;
      }>(pgSql`
        SELECT p.user_id, p.type, p.point
        FROM ${this.pointsTable} p
        WHERE p.user_id_kind = 'objectid'
          AND p.user_id = ANY(${memberHexes}::text[])
          AND p.type = ANY(ARRAY['add', 'remove']::text[])
          AND p.action = ${ADMIN_V2_GOGOPASS_BONUS_ACTION}
      `);
      return rows.map((row) => {
        const out: GoGoPassBonusPointRow = { user_id: row.user_id };
        if (row.type !== null) out.type = row.type;
        if (row.point !== null) out.point = Number(row.point);
        return out;
      });
    });
  }
}
