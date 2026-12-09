import { randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import {
  pgDirectExecutorOf,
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
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { AdminCountrySet } from '../scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../summary/admin-v2-summary';
import {
  type MembershipCountOptions,
  type MembershipCriteria,
  type MembershipPage,
  MembershipPort,
  type MembershipRow,
  type MembershipTierPatch,
  type MembershipTierRow,
  type NewMembershipTier,
} from './membership.port';

/** 24 hex characters. MongoDB's ObjectId cast accepts either case, then stores lower. */
const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

const STATEMENT_TIMEOUT = `${ADMIN_V2_SUMMARY_MAX_TIME_MS}ms`;

const TIER_SELECT_COLS = pgRaw(
  `id, name, price, currency, benefits, cashback_bonus_percent,
   is_active, sort_order, extra,
   to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
   to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at`,
);

function membershipSelectCols(prefix = ''): PgRawSql {
  const p = prefix ? `${prefix}.` : '';
  return pgRaw(
    `${p}id, ${p}user_id, ${p}tier_id,
     to_char(${p}tier_assignment_started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS tier_assignment_started_at,
     ${p}status,
     to_char(${p}start_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS start_date,
     to_char(${p}end_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS end_date,
     to_char(${p}cancelled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS cancelled_at,
     ${p}cancellation_reason, ${p}source,
     ${p}provider_app_user_id, ${p}provider_entitlement_id, ${p}provider_product_id,
     ${p}provider_store, ${p}provider_management_url, ${p}provider_environment,
     ${p}provider_status, ${p}will_renew,
     to_char(${p}original_purchase_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS original_purchase_at,
     to_char(${p}last_verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_verified_at,
     to_char(${p}provider_observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS provider_observed_at,
     to_char(${p}benefits_terminated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS benefits_terminated_at,
     ${p}provider_entitlement_periods, ${p}provider_snapshot_sha256,
     ${p}stored_null_keys, ${p}extra,
     to_char(${p}created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
     to_char(${p}updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at`,
  );
}

const MEMBERSHIP_RETURNING_COLS = membershipSelectCols();
const MEMBERSHIP_LIST_COLS = membershipSelectCols('m');

type TierSqlRow = {
  id: string;
  name: string | null;
  price: string | null;
  currency: string | null;
  benefits: string[] | null;
  cashback_bonus_percent: string | null;
  is_active: boolean | null;
  sort_order: number | null;
  extra: unknown;
  created_at: string | null;
  updated_at: string | null;
};

type MembershipSqlRow = {
  id: string;
  user_id: string | null;
  tier_id: string | null;
  tier_assignment_started_at: string | null;
  status: string | null;
  start_date: string | null;
  end_date: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  source: string | null;
  provider_app_user_id: string | null;
  provider_entitlement_id: string | null;
  provider_product_id: string | null;
  provider_store: string | null;
  provider_management_url: string | null;
  provider_environment: string | null;
  provider_status: string | null;
  will_renew: boolean | null;
  original_purchase_at: string | null;
  last_verified_at: string | null;
  provider_observed_at: string | null;
  benefits_terminated_at: string | null;
  provider_entitlement_periods: unknown;
  provider_snapshot_sha256: string | null;
  stored_null_keys: string[] | null;
  extra: unknown;
  created_at: string | null;
  updated_at: string | null;
};

type PopulatedTierJoinCols = {
  join_tier_id: string | null;
  join_tier_name: string | null;
  join_tier_price: string | null;
  join_tier_currency: string | null;
};

type PopulatedUserJoinCols = {
  join_user_id: string | null;
  join_user_email: string | null;
  join_user_username: string | null;
};

function assertHexId(id: unknown, label = 'id'): string {
  if (typeof id !== 'string' || !OBJECT_ID_HEX.test(id)) {
    throw new Error(`Invalid ${label}: expected 24-hex string`);
  }
  return id.toLowerCase();
}

function mintObjectIdHex(now: Date): string {
  return (
    Math.floor(now.getTime() / 1000)
      .toString(16)
      .padStart(8, '0') + randomBytes(8).toString('hex')
  );
}

function rowToTier(row: TierSqlRow): MembershipTierRow {
  const out: Record<string, unknown> = {
    _id: row.id,
  };
  if (row.name !== null) out.name = row.name;
  if (row.price !== null) out.price = Number(row.price);
  if (row.currency !== null) out.currency = row.currency;
  if (row.benefits !== null) out.benefits = row.benefits;
  if (row.cashback_bonus_percent !== null) {
    out.cashback_bonus_percent = Number(row.cashback_bonus_percent);
  }
  if (row.is_active !== null) out.is_active = row.is_active;
  if (row.sort_order !== null) out.sort_order = Number(row.sort_order);
  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    Object.assign(out, row.extra);
  }
  return out;
}

function rowToMembershipBase(row: MembershipSqlRow): Record<string, unknown> {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = {
    _id: row.id,
  };
  if (row.user_id !== null) out.user_id = row.user_id;
  if (row.tier_id !== null) out.tier_id = row.tier_id;
  if (row.tier_assignment_started_at !== null) {
    out.tier_assignment_started_at = new Date(row.tier_assignment_started_at);
  }
  if (row.status !== null) out.status = row.status;
  if (row.start_date !== null) out.start_date = new Date(row.start_date);
  if (row.end_date !== null) {
    out.end_date = new Date(row.end_date);
  } else if (nullKeys.has('end_date')) {
    out.end_date = null;
  }
  out.cancelled_at =
    row.cancelled_at !== null ? new Date(row.cancelled_at) : null;
  out.cancellation_reason = row.cancellation_reason ?? null;
  if (row.source !== null) out.source = row.source;
  if (row.provider_app_user_id !== null) {
    out.provider_app_user_id = row.provider_app_user_id;
  }
  if (row.provider_entitlement_id !== null) {
    out.provider_entitlement_id = row.provider_entitlement_id;
  }
  if (row.provider_product_id !== null) {
    out.provider_product_id = row.provider_product_id;
  }
  if (row.provider_store !== null) {
    out.provider_store = row.provider_store;
  } else if (nullKeys.has('provider_store')) {
    out.provider_store = null;
  }
  if (row.provider_management_url !== null) {
    out.provider_management_url = row.provider_management_url;
  }
  if (row.provider_environment !== null) {
    out.provider_environment = row.provider_environment;
  }
  if (row.provider_status !== null) {
    out.provider_status = row.provider_status;
  }
  if (row.will_renew !== null) {
    out.will_renew = row.will_renew;
  } else if (nullKeys.has('will_renew')) {
    out.will_renew = null;
  }
  if (row.original_purchase_at !== null) {
    out.original_purchase_at = new Date(row.original_purchase_at);
  } else if (nullKeys.has('original_purchase_at')) {
    out.original_purchase_at = null;
  }
  if (row.last_verified_at !== null) {
    out.last_verified_at = new Date(row.last_verified_at);
  }
  if (row.provider_observed_at !== null) {
    out.provider_observed_at = new Date(row.provider_observed_at);
  }
  if (row.benefits_terminated_at !== null) {
    out.benefits_terminated_at = new Date(row.benefits_terminated_at);
  }
  if (row.provider_entitlement_periods !== null) {
    out.provider_entitlement_periods = row.provider_entitlement_periods;
  }
  if (row.provider_snapshot_sha256 !== null) {
    out.provider_snapshot_sha256 = row.provider_snapshot_sha256;
  }
  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    Object.assign(out, row.extra);
  }
  return out;
}

function populatedTierFromRow(
  row: PopulatedTierJoinCols,
): Record<string, unknown> | null {
  if (row.join_tier_id === null) return null;
  const tier: Record<string, unknown> = { _id: row.join_tier_id };
  if (row.join_tier_name !== null) tier.name = row.join_tier_name;
  if (row.join_tier_price !== null) tier.price = Number(row.join_tier_price);
  if (row.join_tier_currency !== null) tier.currency = row.join_tier_currency;
  return tier;
}

function populatedUserFromRow(
  row: PopulatedUserJoinCols,
): Record<string, unknown> | null {
  if (row.join_user_id === null) return null;
  const user: Record<string, unknown> = { _id: row.join_user_id };
  if (row.join_user_email !== null) user.email = row.join_user_email;
  if (row.join_user_username !== null) user.username = row.join_user_username;
  return user;
}

function buildCriteriaWhere(
  criteria: MembershipCriteria,
  alias = '',
): PgSqlFragment {
  const col = (name: string) => pgRaw(alias ? `${alias}.${name}` : name);
  const clauses: PgSqlFragment[] = [];

  for (const [criterion, value] of Object.entries(criteria)) {
    if (value === undefined) continue;
    switch (criterion as keyof MembershipCriteria) {
      case 'memberIds': {
        const ids = (value as readonly string[]).map((id) =>
          assertHexId(id, 'memberId'),
        );
        clauses.push(pgSql`${col('user_id')} = ANY(${ids}::text[])`);
        break;
      }
      case 'status':
        clauses.push(pgSql`${col('status')} = ${value as string}`);
        break;
      case 'renews':
        clauses.push(
          value === true
            ? pgSql`${col('will_renew')} IS TRUE`
            : pgSql`${col('will_renew')} IS NOT TRUE`,
        );
        break;
      case 'tierId': {
        const tierId = assertHexId(value, 'tierId');
        clauses.push(pgSql`${col('tier_id')} = ${tierId}`);
        break;
      }
      case 'createdSince':
        clauses.push(
          pgSql`${col('created_at')} >= ${(value as Date).toISOString()}::timestamptz`,
        );
        break;
      default:
        throw new TypeError(`no membership criterion ${criterion}`);
    }
  }

  if (clauses.length === 0) return pgSql``;
  return pgSql` WHERE ${pgJoin(clauses, ' AND ')}`;
}

function buildMarketClause(countrySet: AdminCountrySet): PgSqlFragment | null {
  if (countrySet === 'all') return null;
  if (countrySet.length === 0) return pgSql`FALSE`;
  const markets = [...countrySet];
  return countrySet.includes('TH')
    ? pgSql`(market = ANY(${markets}::text[]) OR market IS NULL)`
    : pgSql`market = ANY(${markets}::text[])`;
}

/**
 * `MembershipPort` on PostgreSQL (`0021_memberships.sql`, `0005_core_users.sql`).
 */
@Injectable()
export class PostgresMembershipAdapter extends MembershipPort {
  private readonly db: PgPoolExecutor;
  private readonly tiersTable: PgRawSql;
  private readonly membershipsTable: PgRawSql;
  private readonly usersTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.tiersTable = pgTable('membership_tiers', schema);
    this.membershipsTable = pgTable('memberships', schema);
    this.usersTable = pgTable('users', schema);
  }

  async listTiersInOrder(): Promise<MembershipTierRow[]> {
    const rows = await this.db.query<TierSqlRow>(
      pgSql`SELECT ${TIER_SELECT_COLS}
            FROM ${this.tiersTable}
            ORDER BY sort_order ASC NULLS FIRST, id ASC`,
    );
    return rows.map(rowToTier);
  }

  async createTier(
    tier: NewMembershipTier,
    tx: TransactionToken,
  ): Promise<MembershipTierRow> {
    if (typeof tier.name !== 'string' || tier.name.length === 0) {
      throw new Error('Membership tier name is required');
    }
    const now = new Date();
    const nowIso = now.toISOString();
    const id = mintObjectIdHex(now);
    const exec = pgDirectExecutorOf(tx);
    const price = tier.price ?? 0;
    const currency = tier.currency ?? 'THB';
    const benefits = tier.benefits ?? [];
    const bonus = tier.cashback_bonus_percent ?? 0;
    const isActive = tier.is_active ?? true;
    const sortOrder = tier.sort_order ?? 0;

    const row = await exec.queryOne<TierSqlRow>(
      pgSql`INSERT INTO ${this.tiersTable} (
              id, name, price, currency, benefits,
              cashback_bonus_percent, is_active, sort_order,
              created_at, updated_at
            ) VALUES (
              ${id}, ${tier.name}, ${String(price)}::numeric, ${currency},
              ${benefits}::text[], ${String(bonus)}::numeric, ${isActive},
              ${sortOrder}, ${nowIso}::timestamptz, ${nowIso}::timestamptz
            )
            RETURNING ${TIER_SELECT_COLS}`,
    );
    return rowToTier(row!);
  }

  async findTierById(
    id: string,
    tx?: TransactionToken,
  ): Promise<MembershipTierRow | null> {
    const hex = assertHexId(id, 'tierId');
    const exec: PgQueryExecutor = tx ? pgDirectExecutorOf(tx) : this.db;
    const row = await exec.queryOne<TierSqlRow>(
      pgSql`SELECT ${TIER_SELECT_COLS}
            FROM ${this.tiersTable}
            WHERE id = ${hex}`,
    );
    return row ? rowToTier(row) : null;
  }

  async findByIdAndUpdate(
    id: string,
    patch: MembershipTierPatch,
    tx: TransactionToken,
  ): Promise<MembershipTierRow | null> {
    const hex = assertHexId(id, 'tierId');
    const exec = pgDirectExecutorOf(tx);
    const nowIso = new Date().toISOString();
    const sets: PgSqlFragment[] = [];

    if (patch.name !== undefined) {
      sets.push(pgSql`name = ${patch.name}`);
    }
    if (patch.price !== undefined) {
      sets.push(pgSql`price = ${String(patch.price)}::numeric`);
    }
    if (patch.currency !== undefined) {
      sets.push(pgSql`currency = ${patch.currency}`);
    }
    if (patch.benefits !== undefined) {
      sets.push(pgSql`benefits = ${patch.benefits}::text[]`);
    }
    if (patch.cashback_bonus_percent !== undefined) {
      sets.push(
        pgSql`cashback_bonus_percent = ${String(patch.cashback_bonus_percent)}::numeric`,
      );
    }
    if (patch.is_active !== undefined) {
      sets.push(pgSql`is_active = ${patch.is_active}`);
    }
    if (patch.sort_order !== undefined) {
      sets.push(pgSql`sort_order = ${patch.sort_order}`);
    }
    sets.push(pgSql`updated_at = ${nowIso}::timestamptz`);

    const row = await exec.queryOne<TierSqlRow>(
      pgSql`UPDATE ${this.tiersTable}
            SET ${pgJoin(sets, ', ')}
            WHERE id = ${hex}
            RETURNING ${TIER_SELECT_COLS}`,
    );
    return row ? rowToTier(row) : null;
  }

  async deleteTierById(id: string, tx: TransactionToken): Promise<number> {
    const hex = assertHexId(id, 'tierId');
    const exec = pgDirectExecutorOf(tx);
    return exec.execute(
      pgSql`DELETE FROM ${this.tiersTable} WHERE id = ${hex}`,
    );
  }

  async bumpAssignmentFence(id: string, tx: TransactionToken): Promise<number> {
    const hex = assertHexId(id, 'tierId');
    const exec = pgDirectExecutorOf(tx);
    return exec.execute(
      pgSql`UPDATE ${this.tiersTable}
            SET assignment_fence = COALESCE(assignment_fence, 0) + 1
            WHERE id = ${hex}`,
    );
  }

  async countDocuments(
    criteria: MembershipCriteria,
    options: MembershipCountOptions = {},
  ): Promise<number> {
    const whereClause = buildCriteriaWhere(criteria);
    const runCount = async (exec: PgQueryExecutor): Promise<number> => {
      const row = await exec.queryOne<{ total: string | number }>(
        pgSql`SELECT COUNT(*)::bigint AS total
              FROM ${this.membershipsTable}${whereClause}`,
      );
      return Number(row?.total ?? 0);
    };

    if (options.tx) {
      return runCount(pgDirectExecutorOf(options.tx));
    }
    if (options.bounded) {
      return this.db.runWithStatementTimeout(STATEMENT_TIMEOUT, runCount);
    }
    return runCount(this.db);
  }

  async listNewestFirst(
    criteria: MembershipCriteria,
    page: MembershipPage,
  ): Promise<MembershipRow[]> {
    const whereClause = buildCriteriaWhere(criteria, 'm');
    const rows = await this.db.query<
      MembershipSqlRow & PopulatedUserJoinCols & PopulatedTierJoinCols
    >(
      pgSql`SELECT ${MEMBERSHIP_LIST_COLS},
                   u.id AS join_user_id,
                   u.email AS join_user_email,
                   u.username AS join_user_username,
                   t.id AS join_tier_id,
                   t.name AS join_tier_name,
                   t.price AS join_tier_price,
                   t.currency AS join_tier_currency
            FROM ${this.membershipsTable} m
            LEFT JOIN ${this.usersTable} u ON u.id = m.user_id
            LEFT JOIN ${this.tiersTable} t ON t.id = m.tier_id${whereClause}
            ORDER BY m.created_at DESC NULLS LAST, m.id DESC
            OFFSET ${page.skip} LIMIT ${page.limit}`,
    );
    return rows.map((row) => {
      const out = rowToMembershipBase(row);
      out.user_id = populatedUserFromRow(row);
      out.tier_id = populatedTierFromRow(row);
      return out;
    });
  }

  async assignTier(
    memberId: string,
    tierId: string,
    tx: TransactionToken,
  ): Promise<MembershipRow | null> {
    const memberHex = assertHexId(memberId, 'memberId');
    const tierHex = assertHexId(tierId, 'tierId');
    const exec = pgDirectExecutorOf(tx);
    const nowIso = new Date().toISOString();

    const row = await exec.queryOne<MembershipSqlRow & PopulatedTierJoinCols>(
      pgSql`WITH updated AS (
              UPDATE ${this.membershipsTable}
              SET tier_id = ${tierHex},
                  tier_assignment_started_at = CASE
                    WHEN tier_id IS DISTINCT FROM ${tierHex} THEN ${nowIso}::timestamptz
                    ELSE tier_assignment_started_at
                  END,
                  updated_at = ${nowIso}::timestamptz
              WHERE user_id = ${memberHex}
                AND (source IS NULL OR source = 'admin')
              RETURNING *
            )
            SELECT ${MEMBERSHIP_LIST_COLS},
                   t.id AS join_tier_id,
                   t.name AS join_tier_name,
                   t.price AS join_tier_price,
                   t.currency AS join_tier_currency
            FROM updated m
            LEFT JOIN ${this.tiersTable} t ON t.id = m.tier_id`,
    );
    if (!row) return null;
    const out = rowToMembershipBase(row);
    out.tier_id = populatedTierFromRow(row);
    return out;
  }

  async cancel(
    memberId: string,
    reason: string,
    at: Date,
  ): Promise<MembershipRow | null> {
    const memberHex = assertHexId(memberId, 'memberId');
    const nowIso = new Date().toISOString();
    const row = await this.db.queryOne<MembershipSqlRow>(
      pgSql`UPDATE ${this.membershipsTable}
            SET status = 'cancelled',
                cancelled_at = ${at.toISOString()}::timestamptz,
                cancellation_reason = ${reason},
                updated_at = ${nowIso}::timestamptz
            WHERE user_id = ${memberHex}
              AND (source IS NULL OR source = 'admin')
            RETURNING ${MEMBERSHIP_RETURNING_COLS}`,
    );
    return row ? rowToMembershipBase(row) : null;
  }

  async hasMembership(memberId: string): Promise<boolean> {
    const memberHex = assertHexId(memberId, 'memberId');
    const row = await this.db.queryOne<{ exists: boolean }>(
      pgSql`SELECT EXISTS (
              SELECT 1 FROM ${this.membershipsTable} WHERE user_id = ${memberHex}
            ) AS exists`,
    );
    return Boolean(row?.exists);
  }

  async memberIdsInMarkets(
    search: string | undefined,
    countrySet: AdminCountrySet,
    bounded: boolean,
  ): Promise<string[]> {
    const clauses: PgSqlFragment[] = [];
    if (search) {
      const needle = search.trim();
      clauses.push(
        pgSql`(STRPOS(LOWER(email), LOWER(${needle})) > 0 OR STRPOS(LOWER(username), LOWER(${needle})) > 0)`,
      );
    }
    const marketClause = buildMarketClause(countrySet);
    if (marketClause) clauses.push(marketClause);

    const whereClause =
      clauses.length > 0 ? pgSql` WHERE ${pgJoin(clauses, ' AND ')}` : pgSql``;

    const runQuery = async (exec: PgQueryExecutor): Promise<string[]> => {
      const rows = await exec.query<{ id: string }>(
        pgSql`SELECT id FROM ${this.usersTable}${whereClause}`,
      );
      return rows.map((r) => r.id);
    };

    if (bounded) {
      return this.db.runWithStatementTimeout(STATEMENT_TIMEOUT, runQuery);
    }
    return runQuery(this.db);
  }

  async memberInMarkets(
    memberId: string,
    countrySet: AdminCountrySet,
  ): Promise<boolean> {
    const memberHex = assertHexId(memberId, 'memberId');
    const clauses: PgSqlFragment[] = [pgSql`id = ${memberHex}`];
    const marketClause = buildMarketClause(countrySet);
    if (marketClause) clauses.push(marketClause);

    const row = await this.db.queryOne<{ exists: boolean }>(
      pgSql`SELECT EXISTS (
              SELECT 1 FROM ${this.usersTable} WHERE ${pgJoin(clauses, ' AND ')}
            ) AS exists`,
    );
    return Boolean(row?.exists);
  }
}
