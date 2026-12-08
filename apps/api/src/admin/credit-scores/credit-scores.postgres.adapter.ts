import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  toPgPoolExecutor,
  type PgConnection,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { GOGOPASS_ENTITLEMENT_FRESHNESS_MS } from 'src/customer-billing/revenuecat-benefit-eligibility';
import type { RevenueCatOptions } from 'src/customer-billing/revenuecat.types';
import { DEFAULT_MARKET } from 'src/utils/market';

import {
  escapeLikeLiteral,
  fromUtcIso,
  newObjectIdHex,
  requireObjectIdHex,
  toIsoParam,
  utcCol,
} from '../admin-b2-pg.helpers';
import type { AdminCountrySet } from '../scope/admin-geo-scope';
import {
  CreditScoresPort,
  DEFAULT_CREDIT_SCORE_TIERS,
  NO_CREDIT_TIER,
  type BoostMembershipRow,
  type CreditScoreConfigPatch,
  type CreditScoreConfigRow,
  type CreditScoreCountQuery,
  type CreditScoreListQuery,
  type CreditScoreListRow,
  type CreditScoreListWindow,
  type CreditScoreMarketRow,
  type CreditScoreMemberRow,
  type CreditTierCount,
  type CurrentScoreRow,
  type HeldScore,
  type LatestScoreChangeRow,
  type OverrideMemberRow,
  type RatedMemberRow,
  type ScoreAndTier,
  type ScoreChangeBeforeRow,
  type ScoreChangeInRangeRow,
  type ScoreChangeInput,
  type ScoreChangeRow,
  type ScoreHistoryMemberRow,
  type ScoreWrite,
  type ScoredMemberRow,
} from './credit-scores.port';
import type {
  CreditScoreTier,
  CreditScoreWeights,
} from './schemas/credit-score-config.schema';

const READ_TIMEOUT_MS = '5000ms';

const SHIPPED_WEIGHTS: CreditScoreWeights = {
  conversion_count: 0.25,
  total_spend: 0.25,
  referral_count: 0.25,
  account_age_days: 0.25,
};

function hasNullKey(
  storedNullKeys: string[] | null | undefined,
  key: string,
): boolean {
  return Array.isArray(storedNullKeys) && storedNullKeys.includes(key);
}

function resolveUserCreatedAt(row: {
  created_at?: string | null;
  created_at_kind?: string | null;
  created_at_raw?: unknown;
  stored_null_keys?: string[] | null;
}): { present: boolean; value: unknown } {
  if (
    row.created_at_kind === 'null' ||
    hasNullKey(row.stored_null_keys, 'createdAt')
  ) {
    return { present: true, value: null };
  }
  if (
    (row.created_at_kind === 'string' ||
      row.created_at_kind === 'number' ||
      row.created_at_kind === 'object') &&
    row.created_at_raw !== undefined &&
    row.created_at_raw !== null
  ) {
    return { present: true, value: row.created_at_raw };
  }
  const dt = fromUtcIso(row.created_at);
  if (dt !== undefined) return { present: true, value: dt };
  return { present: false, value: undefined };
}

function buildListWhereClause(query: CreditScoreListQuery): PgSqlFragment {
  const parts: PgSqlFragment[] = [];

  if (query.search) {
    const trimmed = query.search.trim();
    if (trimmed === '') {
      parts.push(pgSql`(email IS NOT NULL OR username IS NOT NULL)`);
    } else {
      const pattern = `%${escapeLikeLiteral(trimmed)}%`;
      parts.push(
        pgSql`(email ILIKE ${pattern} ESCAPE '\\' OR username ILIKE ${pattern} ESCAPE '\\')`,
      );
    }
  }

  if (query.tier) {
    const tier = query.tier.trim();
    if (tier === NO_CREDIT_TIER) {
      parts.push(
        pgSql`(credit_tier COLLATE "C" = ${NO_CREDIT_TIER} OR credit_tier IS NULL)`,
      );
    } else {
      parts.push(pgSql`credit_tier COLLATE "C" = ${tier}`);
    }
  }

  if (query.minScore !== undefined && query.maxScore !== undefined) {
    parts.push(
      pgSql`(credit_score >= ${query.minScore} AND credit_score <= ${query.maxScore})`,
    );
  } else if (query.minScore !== undefined) {
    parts.push(pgSql`credit_score >= ${query.minScore}`);
  } else if (query.maxScore !== undefined) {
    parts.push(pgSql`credit_score <= ${query.maxScore}`);
  }

  const scopeClause = buildMarketWhereClause(query.countrySet);
  if (scopeClause) parts.push(scopeClause);

  if (parts.length === 0) return pgRaw('') as unknown as PgSqlFragment;
  return pgSql`WHERE ${pgJoin(parts, ' AND ')}`;
}

function buildMarketWhereClause(
  countrySet: AdminCountrySet,
): PgSqlFragment | null {
  if (countrySet === 'all') return null;
  const codes = [...countrySet];
  if (codes.length === 0) return pgSql`FALSE`;
  if (codes.includes(DEFAULT_MARKET)) {
    return pgSql`(market COLLATE "C" = ANY(${codes}::text[]) OR market IS NULL)`;
  }
  return pgSql`market COLLATE "C" = ANY(${codes}::text[])`;
}

function mapAuditRow(row: {
  id: string;
  user_id: string;
  previous_score: string | number;
  new_score: string | number;
  previous_tier: string;
  new_tier: string;
  change_type: string;
  reason: string;
  admin_id: string | null;
  admin_label: string | null;
  admin_role: string | null;
  score_breakdown: unknown;
  created_at: string | null;
  updated_at: string | null;
}): ScoreChangeRow {
  const out: Record<string, unknown> = {
    _id: row.id,
    user_id: row.user_id,
    previous_score: Number(row.previous_score),
    new_score: Number(row.new_score),
    previous_tier: row.previous_tier,
    new_tier: row.new_tier,
    change_type: row.change_type,
    reason: row.reason,
    admin_id: row.admin_id,
    admin_label: row.admin_label,
    admin_role: row.admin_role,
  };
  if (row.score_breakdown !== null && row.score_breakdown !== undefined) {
    out.score_breakdown = row.score_breakdown;
  }
  const createdAt = fromUtcIso(row.created_at);
  const updatedAt = fromUtcIso(row.updated_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  out.__v = 0;
  return out;
}

function revivePeriods(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const obj = { ...(item as Record<string, unknown>) };
    if (typeof obj.start_date === 'string') {
      obj.start_date = new Date(obj.start_date);
    }
    if (typeof obj.end_date === 'string') {
      obj.end_date = new Date(obj.end_date);
    }
    return obj;
  });
}

function mapMembershipRow(row: Record<string, unknown>): BoostMembershipRow {
  const storedNullKeys = row.stored_null_keys as string[] | null | undefined;
  const extra =
    row.extra && typeof row.extra === 'object'
      ? (row.extra as Record<string, unknown>)
      : {};
  const extraNulls = Array.isArray(extra.stored_null_keys)
    ? (extra.stored_null_keys as string[])
    : [];

  const out: Record<string, unknown> = {
    _id: row.id,
  };
  const copyScalar = (dbKey: string, outKey: string = dbKey) => {
    const val = row[dbKey];
    if (val !== null && val !== undefined) {
      out[outKey] = val;
    } else if (
      hasNullKey(storedNullKeys, dbKey) ||
      hasNullKey(extraNulls, outKey)
    ) {
      out[outKey] = null;
    }
  };
  const copyDate = (dbKey: string, outKey: string = dbKey) => {
    const val = fromUtcIso(row[dbKey]);
    if (val !== undefined) {
      out[outKey] = val;
    } else if (
      hasNullKey(storedNullKeys, dbKey) ||
      hasNullKey(extraNulls, outKey)
    ) {
      out[outKey] = null;
    }
  };

  copyScalar('user_id');
  copyScalar('tier_id');
  copyDate('tier_assignment_started_at');
  copyScalar('status');
  copyDate('start_date');
  copyDate('end_date');
  copyDate('cancelled_at');
  copyScalar('cancellation_reason');
  copyScalar('source');
  copyScalar('provider_app_user_id');
  copyScalar('provider_entitlement_id');
  copyScalar('provider_product_id');
  copyScalar('provider_store');
  copyScalar('provider_management_url');
  copyScalar('provider_environment');
  copyScalar('provider_status');
  copyScalar('will_renew');
  copyDate('original_purchase_at');
  copyDate('last_verified_at');
  copyDate('provider_observed_at');
  copyDate('benefits_terminated_at');
  if (
    row.provider_entitlement_periods !== null &&
    row.provider_entitlement_periods !== undefined
  ) {
    out.provider_entitlement_periods = revivePeriods(
      row.provider_entitlement_periods,
    );
  } else if (hasNullKey(extraNulls, 'provider_entitlement_periods')) {
    out.provider_entitlement_periods = null;
  }
  copyScalar('provider_snapshot_sha256');
  copyDate('created_at', 'createdAt');
  copyDate('updated_at', 'updatedAt');
  for (const [key, val] of Object.entries(extra)) {
    if (key !== 'stored_null_keys') {
      out[key] = val;
    }
  }
  return out;
}

/**
 * Direct-`pg` Postgres implementation of {@link CreditScoresPort} backed by
 * `users` (`0005` + `0043` + `0055`), `credit_score_configs` +
 * `credit_score_audits` (`0053`), `conversions` (`0006` + `0055`), and
 * `memberships` (`0021`).
 */
export class PostgresCreditScoresAdapter extends CreditScoresPort {
  private readonly usersTable;
  private readonly configsTable;
  private readonly auditsTable;
  private readonly conversionsTable;
  private readonly membershipsTable;
  private readonly exec: PgQueryExecutor;
  private readonly poolExec: PgPoolExecutor | null;

  constructor(connection: PgConnection | PgPoolConnection, schema?: string) {
    super();
    this.usersTable = pgTable('users', schema);
    this.configsTable = pgTable('credit_score_configs', schema);
    this.auditsTable = pgTable('credit_score_audits', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.membershipsTable = pgTable('memberships', schema);
    this.exec = toPgExecutor(connection);
    this.poolExec =
      typeof connection === 'object' &&
      connection !== null &&
      !('release' in connection) &&
      (('runWithStatementTimeout' in connection &&
        typeof connection.runWithStatementTimeout === 'function' &&
        'runInPoolTransaction' in connection &&
        typeof connection.runInPoolTransaction === 'function') ||
        ('connect' in connection && typeof connection.connect === 'function'))
        ? toPgPoolExecutor(connection as PgPoolConnection)
        : null;
  }

  private runWithTimeout<T>(
    timeoutMs: string,
    fn: (tx: PgQueryExecutor) => Promise<T>,
  ): Promise<T> {
    return this.poolExec
      ? this.poolExec.runWithStatementTimeout(timeoutMs, fn)
      : fn(this.exec);
  }

  private runInTx<T>(fn: (tx: PgQueryExecutor) => Promise<T>): Promise<T> {
    return this.poolExec
      ? this.poolExec.runInPoolTransaction(fn)
      : fn(this.exec);
  }

  async listMembers(
    query: CreditScoreListQuery,
    { skip, limit }: CreditScoreListWindow,
  ): Promise<CreditScoreListRow[]> {
    const where = buildListWhereClause(query);
    const safeSkip = Math.max(0, Math.trunc(skip));
    const safeLimit = Math.max(0, Math.trunc(limit));
    if (safeLimit === 0) return [];
    const rows = await this.exec.query<{
      id: string;
      email: string | null;
      username: string | null;
      credit_score: string | null;
      credit_tier: string | null;
      created_at: string | null;
      created_at_kind: string | null;
      created_at_raw: unknown;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT
        id,
        email,
        username,
        credit_score,
        credit_tier,
        ${utcCol('created_at')},
        created_at_kind,
        created_at_raw,
        stored_null_keys
      FROM ${this.usersTable}
      ${where}
      ORDER BY credit_score DESC NULLS LAST, seq ASC NULLS LAST, id ASC
      OFFSET ${safeSkip}
      LIMIT ${safeLimit}
    `);

    return rows.map((row) => {
      const out: Record<string, unknown> = { _id: row.id };
      if (row.email !== null) out.email = row.email;
      else if (hasNullKey(row.stored_null_keys, 'email')) out.email = null;

      if (row.username !== null) out.username = row.username;
      else if (hasNullKey(row.stored_null_keys, 'username')) {
        out.username = null;
      }

      if (row.credit_score !== null) {
        out.credit_score = Number(row.credit_score);
      } else if (hasNullKey(row.stored_null_keys, 'credit_score')) {
        out.credit_score = null;
      }

      if (row.credit_tier !== null) out.credit_tier = row.credit_tier;
      else if (hasNullKey(row.stored_null_keys, 'credit_tier')) {
        out.credit_tier = null;
      }

      const createdAt = resolveUserCreatedAt(row);
      if (createdAt.present) out.createdAt = createdAt.value;
      return out as CreditScoreListRow;
    });
  }

  async countMembers(query: CreditScoreListQuery): Promise<number> {
    const where = buildListWhereClause(query);
    const row = await this.exec.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.usersTable}
      ${where}
    `);
    return Number(row?.count ?? 0);
  }

  async countMembersPerTier(
    query: CreditScoreCountQuery,
  ): Promise<CreditTierCount[]> {
    const where = buildListWhereClause(query);
    const rows = await this.runWithTimeout(READ_TIMEOUT_MS, (tx) =>
      tx.query<{ credit_tier: string | null; count: number }>(pgSql`
        SELECT credit_tier, COUNT(*)::int AS count
        FROM ${this.usersTable}
        ${where}
        GROUP BY credit_tier
      `),
    );
    return rows.map((row) => ({
      tier: row.credit_tier === null ? null : String(row.credit_tier),
      count: Number(row.count),
    }));
  }

  async listMatchedMemberIds(query: CreditScoreCountQuery): Promise<string[]> {
    const where = buildListWhereClause(query);
    const rows = await this.runWithTimeout(READ_TIMEOUT_MS, (tx) =>
      tx.query<{ id: string }>(pgSql`
        SELECT id
        FROM ${this.usersTable}
        ${where}
        ORDER BY id COLLATE "C" DESC
        LIMIT 100
      `),
    );
    return rows.map((row) => row.id);
  }

  async findConfig(): Promise<CreditScoreConfigRow | null> {
    const row = await this.exec.queryOne<{
      tiers: CreditScoreTier[] | null;
      weights: CreditScoreWeights | null;
      max_score: string | null;
    }>(pgSql`
      SELECT tiers, weights, max_score
      FROM ${this.configsTable}
      ORDER BY seq ASC, id ASC
      LIMIT 1
    `);
    if (!row) return null;
    const out: CreditScoreConfigRow = {};
    if (row.tiers !== null) out.tiers = row.tiers;
    if (row.weights !== null) out.weights = row.weights;
    if (row.max_score !== null) out.max_score = Number(row.max_score);
    return out;
  }

  async findDetailMember(
    memberId: string,
  ): Promise<CreditScoreMemberRow | null> {
    const id = requireObjectIdHex(memberId, 'memberId');
    const row = await this.exec.queryOne<{
      id: string;
      email: string | null;
      username: string | null;
      credit_score: string | null;
      credit_tier: string | null;
      market: string | null;
      created_at: string | null;
      created_at_kind: string | null;
      created_at_raw: unknown;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT
        id, email, username, credit_score, credit_tier, market,
        ${utcCol('created_at')}, created_at_kind, created_at_raw, stored_null_keys
      FROM ${this.usersTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    if (!row) return null;

    const out: Record<string, unknown> = { _id: row.id };
    if (row.email !== null) out.email = row.email;
    else if (hasNullKey(row.stored_null_keys, 'email')) out.email = null;

    if (row.username !== null) out.username = row.username;
    else if (hasNullKey(row.stored_null_keys, 'username')) {
      out.username = null;
    }

    if (row.credit_score !== null) out.credit_score = Number(row.credit_score);
    else if (hasNullKey(row.stored_null_keys, 'credit_score')) {
      out.credit_score = null;
    }

    if (row.credit_tier !== null) out.credit_tier = row.credit_tier;
    else if (hasNullKey(row.stored_null_keys, 'credit_tier')) {
      out.credit_tier = null;
    }

    const createdAt = resolveUserCreatedAt(row);
    if (createdAt.present) out.createdAt = createdAt.value;

    if (row.market !== null) out.market = row.market;
    else if (hasNullKey(row.stored_null_keys, 'market')) out.market = null;

    return out as CreditScoreMemberRow;
  }

  async findAuditMember(
    memberId: string,
  ): Promise<CreditScoreMarketRow | null> {
    const id = requireObjectIdHex(memberId, 'memberId');
    const row = await this.exec.queryOne<{
      market: string | null;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT market, stored_null_keys
      FROM ${this.usersTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    if (!row) return null;
    if (row.market !== null) return { market: row.market };
    if (hasNullKey(row.stored_null_keys, 'market')) return { market: null };
    return {};
  }

  async listScoreChanges(memberId: string): Promise<ScoreChangeRow[]> {
    const userId = requireObjectIdHex(memberId, 'memberId');
    const rows = await this.exec.query<{
      id: string;
      user_id: string;
      previous_score: string | number;
      new_score: string | number;
      previous_tier: string;
      new_tier: string;
      change_type: string;
      reason: string;
      admin_id: string | null;
      admin_label: string | null;
      admin_role: string | null;
      score_breakdown: unknown;
      created_at: string | null;
      updated_at: string | null;
    }>(pgSql`
      SELECT
        id, user_id, previous_score, new_score, previous_tier, new_tier,
        change_type, reason, admin_id, admin_label, admin_role, score_breakdown,
        ${utcCol('created_at')}, ${utcCol('updated_at')}
      FROM ${this.auditsTable}
      WHERE user_id = ${userId}
      ORDER BY created_at DESC, id DESC
    `);
    return rows.map(mapAuditRow);
  }

  async findHistoryMember(
    memberId: string,
  ): Promise<ScoreHistoryMemberRow | null> {
    const id = requireObjectIdHex(memberId, 'memberId');
    const row = await this.exec.queryOne<{
      credit_score: string | null;
      credit_tier: string | null;
      market: string | null;
      created_at: string | null;
      created_at_kind: string | null;
      created_at_raw: unknown;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT
        credit_score, credit_tier, market,
        ${utcCol('created_at')}, created_at_kind, created_at_raw, stored_null_keys
      FROM ${this.usersTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    if (!row) return null;

    const out: Record<string, unknown> = {};
    const createdAt = resolveUserCreatedAt(row);
    if (createdAt.present) out.createdAt = createdAt.value;

    if (row.credit_score !== null) out.credit_score = Number(row.credit_score);
    else if (hasNullKey(row.stored_null_keys, 'credit_score')) {
      out.credit_score = null;
    }

    if (row.credit_tier !== null) out.credit_tier = row.credit_tier;
    else if (hasNullKey(row.stored_null_keys, 'credit_tier')) {
      out.credit_tier = null;
    }

    if (row.market !== null) out.market = row.market;
    else if (hasNullKey(row.stored_null_keys, 'market')) out.market = null;

    return out as ScoreHistoryMemberRow;
  }

  async findScoreChangeBefore(
    memberId: string,
    start: Date,
  ): Promise<ScoreChangeBeforeRow | null> {
    const userId = requireObjectIdHex(memberId, 'memberId');
    const startIso = toIsoParam(start);
    const row = await this.exec.queryOne<{
      new_score: string | number;
      new_tier: string;
      created_at: string | null;
    }>(pgSql`
      SELECT new_score, new_tier, ${utcCol('created_at')}
      FROM ${this.auditsTable}
      WHERE user_id = ${userId}
        AND created_at < ${startIso}::timestamptz
      ORDER BY created_at DESC, id COLLATE "C" DESC
      LIMIT 1
    `);
    if (!row) return null;
    return {
      new_score: Number(row.new_score),
      new_tier: row.new_tier,
      createdAt: fromUtcIso(row.created_at)!,
    };
  }

  async listScoreChangesFrom(
    memberId: string,
    start: Date,
  ): Promise<ScoreChangeInRangeRow[]> {
    const userId = requireObjectIdHex(memberId, 'memberId');
    const startIso = toIsoParam(start);
    const rows = await this.exec.query<{
      previous_score: string | number;
      previous_tier: string;
      new_score: string | number;
      new_tier: string;
      created_at: string | null;
    }>(pgSql`
      SELECT
        previous_score, previous_tier, new_score, new_tier, ${utcCol('created_at')}
      FROM ${this.auditsTable}
      WHERE user_id = ${userId}
        AND created_at >= ${startIso}::timestamptz
      ORDER BY created_at ASC, id COLLATE "C" ASC
    `);
    return rows.map((row) => ({
      previous_score: Number(row.previous_score),
      previous_tier: row.previous_tier,
      new_score: Number(row.new_score),
      new_tier: row.new_tier,
      createdAt: fromUtcIso(row.created_at)!,
    }));
  }

  async findScoredMember(memberId: string): Promise<ScoredMemberRow | null> {
    const id = requireObjectIdHex(memberId, 'memberId');
    const row = await this.exec.queryOne<{
      created_at: string | null;
      created_at_kind: string | null;
      created_at_raw: unknown;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT ${utcCol('created_at')}, created_at_kind, created_at_raw, stored_null_keys
      FROM ${this.usersTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    if (!row) return null;
    const createdAt = resolveUserCreatedAt(row);
    return createdAt.present ? { createdAt: createdAt.value } : {};
  }

  async countConversions(memberId: string): Promise<number> {
    const userId = requireObjectIdHex(memberId, 'memberId');
    const row = await this.exec.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.conversionsTable}
      WHERE user_id = ${userId}
        AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
    `);
    return Number(row?.count ?? 0);
  }

  async sumConversionSpend(memberId: string): Promise<number> {
    const userId = requireObjectIdHex(memberId, 'memberId');
    const row = await this.exec.queryOne<{ total: number }>(pgSql`
      SELECT
        COALESCE(
          SUM(sale_amount) FILTER (
            WHERE sale_amount_kind IS NULL OR sale_amount_kind = 'number'
          ),
          0
        )::float8 AS total
      FROM ${this.conversionsTable}
      WHERE user_id = ${userId}
        AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
    `);
    return Number(row?.total ?? 0);
  }

  async countReferredMembers(memberId: string): Promise<number> {
    const row = await this.exec.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.usersTable}
      WHERE referred_by COLLATE "C" = ${memberId}
        AND (referred_by_kind IS NULL OR referred_by_kind = 'string')
    `);
    return Number(row?.count ?? 0);
  }

  async saveConfig(
    patch: CreditScoreConfigPatch,
  ): Promise<CreditScoreConfigRow | null> {
    return this.runInTx(async (tx) => {
      await tx.query(
        pgSql`SELECT pg_advisory_xact_lock(hashtext('credit_score_configs_singleton'))`,
      );
      const existing = await tx.queryOne<{
        id: string;
        tiers: CreditScoreTier[] | null;
        weights: CreditScoreWeights | null;
        max_score: string | null;
      }>(pgSql`
        SELECT id, tiers, weights, max_score
        FROM ${this.configsTable}
        ORDER BY seq ASC, id ASC
        LIMIT 1
        FOR UPDATE
      `);

      const nowIso = toIsoParam(new Date());
      if (existing) {
        const nextTiers =
          patch.tiers !== undefined ? patch.tiers : existing.tiers;
        const nextWeights =
          patch.weights !== undefined ? patch.weights : existing.weights;
        const nextMaxScore =
          patch.max_score !== undefined
            ? patch.max_score
            : existing.max_score !== null
              ? Number(existing.max_score)
              : null;

        const updated = await tx.queryOne<{
          tiers: CreditScoreTier[] | null;
          weights: CreditScoreWeights | null;
          max_score: string | null;
        }>(pgSql`
          UPDATE ${this.configsTable}
          SET tiers = ${nextTiers !== null ? JSON.stringify(nextTiers) : null}::jsonb,
              weights = ${nextWeights !== null ? JSON.stringify(nextWeights) : null}::jsonb,
              max_score = ${nextMaxScore},
              updated_at = ${nowIso}::timestamptz
          WHERE id = ${existing.id}
          RETURNING tiers, weights, max_score
        `);
        if (!updated) return null;
        const out: CreditScoreConfigRow = {};
        if (updated.tiers !== null) out.tiers = updated.tiers;
        if (updated.weights !== null) out.weights = updated.weights;
        if (updated.max_score !== null) {
          out.max_score = Number(updated.max_score);
        }
        return out;
      }

      const id = newObjectIdHex();
      const tiers = patch.tiers ?? DEFAULT_CREDIT_SCORE_TIERS;
      const weights: CreditScoreWeights = {
        ...SHIPPED_WEIGHTS,
        ...(patch.weights ?? {}),
      };
      const maxScore = patch.max_score ?? 1000;
      const inserted = await tx.queryOne<{
        tiers: CreditScoreTier[] | null;
        weights: CreditScoreWeights | null;
        max_score: string | null;
      }>(pgSql`
        INSERT INTO ${this.configsTable} (
          id, tiers, weights, max_score, created_at, updated_at
        )
        VALUES (
          ${id},
          ${JSON.stringify(tiers)}::jsonb,
          ${JSON.stringify(weights)}::jsonb,
          ${maxScore},
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
        RETURNING tiers, weights, max_score
      `);
      if (!inserted) return null;
      return {
        tiers: inserted.tiers ?? [],
        weights: inserted.weights ?? weights,
        max_score: Number(inserted.max_score ?? maxScore),
      };
    });
  }

  async findOverrideMember(
    memberId: string,
  ): Promise<OverrideMemberRow | null> {
    const id = requireObjectIdHex(memberId, 'memberId');
    const row = await this.exec.queryOne<{
      market: string | null;
      anonymized_at: string | null;
      credit_score: string | null;
      credit_tier: string | null;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT
        market, ${utcCol('anonymized_at')}, credit_score, credit_tier, stored_null_keys
      FROM ${this.usersTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    if (!row) return null;

    const out: Record<string, unknown> = {};
    if (row.market !== null) out.market = row.market;
    else if (hasNullKey(row.stored_null_keys, 'market')) out.market = null;

    const anon = fromUtcIso(row.anonymized_at);
    if (anon !== undefined) out.anonymized_at = anon;
    else if (hasNullKey(row.stored_null_keys, 'anonymized_at')) {
      out.anonymized_at = null;
    }

    if (row.credit_score !== null) out.credit_score = Number(row.credit_score);
    else if (hasNullKey(row.stored_null_keys, 'credit_score')) {
      out.credit_score = null;
    }

    if (row.credit_tier !== null) out.credit_tier = row.credit_tier;
    else if (hasNullKey(row.stored_null_keys, 'credit_tier')) {
      out.credit_tier = null;
    }

    return out as OverrideMemberRow;
  }

  async setOverrideScore(
    memberId: string,
    next: ScoreAndTier,
  ): Promise<ScoreWrite> {
    const id = requireObjectIdHex(memberId, 'memberId');
    const nowIso = toIsoParam(new Date());
    const count = await this.exec.execute(pgSql`
      UPDATE ${this.usersTable}
      SET credit_score = ${next.credit_score},
          credit_tier = ${next.credit_tier},
          stored_null_keys = NULLIF(
            array_remove(array_remove(stored_null_keys, 'credit_score'), 'credit_tier'),
            ARRAY[]::text[]
          ),
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${id}
        AND anonymized_at IS NULL
    `);
    return count === 1 ? 'written' : 'stale';
  }

  async addScoreChange(
    memberId: string,
    change: ScoreChangeInput,
  ): Promise<ScoreChangeRow> {
    const userId = requireObjectIdHex(memberId, 'memberId');
    const id = newObjectIdHex();
    const nowIso = toIsoParam(new Date());
    const breakdownJson =
      Object.keys(change.score_breakdown).length > 0
        ? JSON.stringify(change.score_breakdown)
        : null;

    const row = await this.exec.queryOne<{
      id: string;
      user_id: string;
      previous_score: string | number;
      new_score: string | number;
      previous_tier: string;
      new_tier: string;
      change_type: string;
      reason: string;
      admin_id: string | null;
      admin_label: string | null;
      admin_role: string | null;
      score_breakdown: unknown;
      created_at: string | null;
      updated_at: string | null;
    }>(pgSql`
      INSERT INTO ${this.auditsTable} (
        id, user_id, previous_score, new_score, previous_tier, new_tier,
        change_type, reason, admin_id, admin_label, admin_role,
        score_breakdown, created_at, updated_at
      )
      VALUES (
        ${id},
        ${userId},
        ${change.previous_score},
        ${change.new_score},
        ${change.previous_tier},
        ${change.new_tier},
        ${change.change_type},
        ${change.reason},
        ${change.admin_id},
        ${change.admin_label ?? null},
        ${change.admin_role ?? null},
        ${breakdownJson}::jsonb,
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      RETURNING
        id, user_id, previous_score, new_score, previous_tier, new_tier,
        change_type, reason, admin_id, admin_label, admin_role, score_breakdown,
        ${utcCol('created_at')}, ${utcCol('updated_at')}
    `);
    if (!row) {
      throw new Error('Failed to insert credit score audit row');
    }
    return mapAuditRow(row);
  }

  async findRatedMember(memberId: string): Promise<RatedMemberRow | null> {
    const id = requireObjectIdHex(memberId, 'memberId');
    const row = await this.exec.queryOne<{
      credit_score: string | null;
      credit_tier: string | null;
      email_verified: boolean | null;
      mobile: string | null;
      username: string | null;
      birthdate: string | null;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT
        credit_score, credit_tier, email_verified, mobile, username, birthdate, stored_null_keys
      FROM ${this.usersTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    if (!row) return null;

    const out: Record<string, unknown> = {};
    if (row.credit_score !== null) out.credit_score = Number(row.credit_score);
    else if (hasNullKey(row.stored_null_keys, 'credit_score')) {
      out.credit_score = null;
    }

    if (row.credit_tier !== null) out.credit_tier = row.credit_tier;
    else if (hasNullKey(row.stored_null_keys, 'credit_tier')) {
      out.credit_tier = null;
    }

    if (row.email_verified !== null) out.email_verified = row.email_verified;
    else if (hasNullKey(row.stored_null_keys, 'email_verified')) {
      out.email_verified = null;
    }

    if (row.mobile !== null) out.mobile = row.mobile;
    else if (hasNullKey(row.stored_null_keys, 'mobile')) out.mobile = null;

    if (row.username !== null) out.username = row.username;
    else if (hasNullKey(row.stored_null_keys, 'username')) {
      out.username = null;
    }

    if (row.birthdate !== null) out.birthdate = row.birthdate;
    else if (hasNullKey(row.stored_null_keys, 'birthdate')) {
      out.birthdate = null;
    }

    return out as RatedMemberRow;
  }

  async findBoostMembership(
    memberId: string,
    options: RevenueCatOptions,
    at: Date,
  ): Promise<BoostMembershipRow | null> {
    const userId = requireObjectIdHex(memberId, 'memberId');
    if (
      !options.tierId ||
      options.productIds.length === 0 ||
      !options.entitlementId ||
      !options.acceptedEnvironment
    ) {
      // Still hit the DB if empty? Match Mongo `{ _id: { $exists: false } }` -> probe or return null, wait: on broken store contract test calls `findBoostMembership(idOf(1), BOOST_TERMS, BOOST_AT)` which has tierId/productIds.
      return null;
    }
    const atIso = toIsoParam(at);
    const minVerifiedIso = toIsoParam(
      new Date(at.getTime() - GOGOPASS_ENTITLEMENT_FRESHNESS_MS),
    );
    const productIds = [...options.productIds];

    const row = await this.exec.queryOne<Record<string, unknown>>(pgSql`
      SELECT
        id,
        user_id,
        tier_id,
        ${utcCol('tier_assignment_started_at')},
        status,
        ${utcCol('start_date')},
        ${utcCol('end_date')},
        ${utcCol('cancelled_at')},
        cancellation_reason,
        source,
        provider_app_user_id,
        provider_entitlement_id,
        provider_product_id,
        provider_store,
        provider_management_url,
        provider_environment,
        provider_status,
        will_renew,
        ${utcCol('original_purchase_at')},
        ${utcCol('last_verified_at')},
        ${utcCol('provider_observed_at')},
        ${utcCol('benefits_terminated_at')},
        provider_entitlement_periods,
        provider_snapshot_sha256,
        ${utcCol('created_at')},
        ${utcCol('updated_at')},
        stored_null_keys,
        extra
      FROM ${this.membershipsTable}
      WHERE user_id = ${userId}
        AND source = 'revenuecat'
        AND status = 'active'
        AND tier_id = ${options.tierId}
        AND provider_entitlement_id = ${options.entitlementId}
        AND provider_environment = ${options.acceptedEnvironment}
        AND provider_product_id = ANY(${productIds}::text[])
        AND start_date <= ${atIso}::timestamptz
        AND end_date > ${atIso}::timestamptz
        AND last_verified_at >= ${minVerifiedIso}::timestamptz
      LIMIT 1
    `);
    return row ? mapMembershipRow(row) : null;
  }

  async findLatestScoreChange(
    memberId: string,
  ): Promise<LatestScoreChangeRow | null> {
    const userId = requireObjectIdHex(memberId, 'memberId');
    const row = await this.exec.queryOne<{
      change_type: string | null;
      new_score: string | number | null;
    }>(pgSql`
      SELECT change_type, new_score
      FROM ${this.auditsTable}
      WHERE user_id = ${userId}
      ORDER BY created_at DESC, id COLLATE "C" DESC
      LIMIT 1
    `);
    if (!row) return null;
    const out: LatestScoreChangeRow = {};
    if (row.change_type !== null) out.change_type = row.change_type;
    if (row.new_score !== null) out.new_score = Number(row.new_score);
    return out;
  }

  async setCalculatedScore(
    memberId: string,
    held: HeldScore,
    next: ScoreAndTier,
  ): Promise<ScoreWrite> {
    const id = requireObjectIdHex(memberId, 'memberId');
    const nowIso = toIsoParam(new Date());
    const scoreClause =
      held.credit_score === null
        ? pgSql`credit_score IS NULL`
        : pgSql`credit_score = ${held.credit_score}`;
    const tierClause =
      held.credit_tier === null
        ? pgSql`credit_tier IS NULL`
        : pgSql`credit_tier COLLATE "C" = ${held.credit_tier}`;

    const count = await this.exec.execute(pgSql`
      UPDATE ${this.usersTable}
      SET credit_score = ${next.credit_score},
          credit_tier = ${next.credit_tier},
          stored_null_keys = NULLIF(
            array_remove(array_remove(stored_null_keys, 'credit_score'), 'credit_tier'),
            ARRAY[]::text[]
          ),
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${id}
        AND ${scoreClause}
        AND ${tierClause}
    `);
    return count === 1 ? 'written' : 'stale';
  }

  async findCurrentScore(memberId: string): Promise<CurrentScoreRow | null> {
    const id = requireObjectIdHex(memberId, 'memberId');
    const row = await this.exec.queryOne<{
      credit_score: string | null;
      credit_tier: string | null;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT credit_score, credit_tier, stored_null_keys
      FROM ${this.usersTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    if (!row) return null;

    const out: Record<string, unknown> = {};
    if (row.credit_score !== null) out.credit_score = Number(row.credit_score);
    else if (hasNullKey(row.stored_null_keys, 'credit_score')) {
      out.credit_score = null;
    }

    if (row.credit_tier !== null) out.credit_tier = row.credit_tier;
    else if (hasNullKey(row.stored_null_keys, 'credit_tier')) {
      out.credit_tier = null;
    }

    return out as CurrentScoreRow;
  }

  async countConversionsSince(memberId: string, start: Date): Promise<number> {
    const userId = requireObjectIdHex(memberId, 'memberId');
    const startIso = toIsoParam(start);
    const row = await this.exec.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.conversionsTable}
      WHERE user_id = ${userId}
        AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
        AND created_at >= ${startIso}::timestamptz
    `);
    return Number(row?.count ?? 0);
  }

  async sumConversionSpendSince(
    memberId: string,
    start: Date,
  ): Promise<number> {
    const userId = requireObjectIdHex(memberId, 'memberId');
    const startIso = toIsoParam(start);
    const row = await this.exec.queryOne<{ total: number }>(pgSql`
      SELECT
        COALESCE(
          SUM(sale_amount) FILTER (
            WHERE sale_amount_kind IS NULL OR sale_amount_kind = 'number'
          ),
          0
        )::float8 AS total
      FROM ${this.conversionsTable}
      WHERE user_id = ${userId}
        AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
        AND created_at >= ${startIso}::timestamptz
    `);
    return Number(row?.total ?? 0);
  }
}
