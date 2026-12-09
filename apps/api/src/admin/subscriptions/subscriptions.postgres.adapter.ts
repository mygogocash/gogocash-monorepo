import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import {
  type SubscriptionChange,
  type SubscriptionCountRow,
  type SubscriptionCriteria,
  type SubscriptionHolderRow,
  type SubscriptionJoins,
  type SubscriptionPage,
  type SubscriptionRevenueRow,
  type SubscriptionRow,
  SubscriptionsPort,
} from './subscriptions.port';

const HEX_24_PATTERN = /^[0-9a-f]{24}$/i;
const LOWER_HEX_24_PATTERN = /^[0-9a-f]{24}$/;

type RawSubscriptionRow = {
  id: string;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  plan_id: string | null;
  plan_id_kind: string | null;
  plan_id_raw: unknown;
  status: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  paused_at: string | null;
  paused_at_is_null: boolean | null;
  cancelled_at: string | null;
  cancelled_at_is_null: boolean | null;
  extra: Record<string, unknown> | null;
  created_at: string | null;
  updated_at: string | null;
};

type RawUserRow = {
  id: string;
  email: string | null;
  username: string | null;
  market: string | null;
  extra: Record<string, unknown> | null;
};

type RawPlanJoinRow = {
  id: string;
  name: string | null;
  description: string | null;
  price: string | null;
  currency: string | null;
  billing_cycle: string | null;
  features: string[] | null;
  trial_days: number | null;
  is_active: boolean | null;
  extra: Record<string, unknown> | null;
};

function requireObjectIdHex(id: string, context: string): string {
  if (typeof id !== 'string' || !HEX_24_PATTERN.test(id)) {
    throw new TypeError(`${context}: expected 24-hex ObjectId, got "${id}"`);
  }
  return id.toLowerCase();
}

function utcIsoColumn(aliasCol: string, alias: string): PgSqlFragment {
  return pgSql`to_char(${pgRaw(aliasCol)} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${pgRaw(alias)}`;
}

function parseUtcDate(value: string | null): Date | undefined {
  if (value === null) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function utcBindOrNull(value: Date | null): PgSqlFragment {
  if (value === null) return pgSql`NULL::timestamptz`;
  return pgSql`${value.toISOString()}::timestamptz`;
}

function subscriptionSelectColumns(prefix = ''): PgSqlFragment {
  const p = prefix ? `${prefix}.` : '';
  return pgJoin(
    [
      pgSql`${pgRaw(p)}id`,
      pgSql`${pgRaw(p)}user_id`,
      pgSql`${pgRaw(p)}user_id_kind`,
      pgSql`${pgRaw(p)}user_id_raw`,
      pgSql`${pgRaw(p)}plan_id`,
      pgSql`${pgRaw(p)}plan_id_kind`,
      pgSql`${pgRaw(p)}plan_id_raw`,
      pgSql`${pgRaw(p)}status`,
      utcIsoColumn(`${p}current_period_start`, 'current_period_start'),
      utcIsoColumn(`${p}current_period_end`, 'current_period_end'),
      utcIsoColumn(`${p}paused_at`, 'paused_at'),
      pgSql`${pgRaw(p)}paused_at_is_null`,
      utcIsoColumn(`${p}cancelled_at`, 'cancelled_at'),
      pgSql`${pgRaw(p)}cancelled_at_is_null`,
      pgSql`${pgRaw(p)}extra`,
      utcIsoColumn(`${p}created_at`, 'created_at'),
      utcIsoColumn(`${p}updated_at`, 'updated_at'),
    ],
    ', ',
  );
}

function buildCriteriaWhere(criteria: SubscriptionCriteria): PgSqlFragment {
  const clauses: PgSqlFragment[] = [];

  if (criteria.status !== undefined) {
    clauses.push(pgSql`s.status = ${criteria.status}`);
  }
  if (criteria.planId !== undefined) {
    const planHex = requireObjectIdHex(
      criteria.planId,
      'Subscriptions.criteria.planId',
    );
    clauses.push(
      pgSql`(s.plan_id = ${planHex} AND (s.plan_id_kind IS NULL OR s.plan_id_kind = 'objectid'))`,
    );
  }
  if (criteria.memberIds !== undefined) {
    if (criteria.memberIds.length === 0) {
      clauses.push(pgSql`FALSE`);
    } else {
      const memberHexes = criteria.memberIds.map((memberId) =>
        requireObjectIdHex(memberId, 'Subscriptions.criteria.memberIds'),
      );
      clauses.push(
        pgSql`(s.user_id = ANY(${memberHexes}::text[]) AND (s.user_id_kind IS NULL OR s.user_id_kind IN ('objectid', 'string')))`,
      );
    }
  }

  return clauses.length > 0 ? pgJoin(clauses, ' AND ') : pgSql`TRUE`;
}

function rowToSubscription(raw: RawSubscriptionRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  out._id = raw.id;

  if (
    raw.user_id_kind === null ||
    raw.user_id_kind === 'objectid' ||
    raw.user_id_kind === 'string'
  ) {
    if (raw.user_id !== null) out.user_id = raw.user_id;
  } else if (raw.user_id_raw !== null && raw.user_id_raw !== undefined) {
    out.user_id = raw.user_id_raw;
  }

  if (
    raw.plan_id_kind === null ||
    raw.plan_id_kind === 'objectid' ||
    raw.plan_id_kind === 'string'
  ) {
    if (raw.plan_id !== null) out.plan_id = raw.plan_id;
  } else if (raw.plan_id_raw !== null && raw.plan_id_raw !== undefined) {
    out.plan_id = raw.plan_id_raw;
  }

  if (raw.status !== null) out.status = raw.status;

  const periodStart = parseUtcDate(raw.current_period_start);
  if (periodStart !== undefined) out.current_period_start = periodStart;

  const periodEnd = parseUtcDate(raw.current_period_end);
  if (periodEnd !== undefined) out.current_period_end = periodEnd;

  const pausedAt = parseUtcDate(raw.paused_at);
  if (pausedAt !== undefined) {
    out.paused_at = pausedAt;
  } else if (raw.paused_at_is_null === true) {
    out.paused_at = null;
  }

  const cancelledAt = parseUtcDate(raw.cancelled_at);
  if (cancelledAt !== undefined) {
    out.cancelled_at = cancelledAt;
  } else if (raw.cancelled_at_is_null === true) {
    out.cancelled_at = null;
  }

  const createdAt = parseUtcDate(raw.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;

  const updatedAt = parseUtcDate(raw.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;

  if (raw.extra && typeof raw.extra === 'object') {
    for (const [key, value] of Object.entries(raw.extra)) {
      Object.defineProperty(out, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }

  return out;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return a === b;
}

/**
 * Direct-`pg` implementation of {@link SubscriptionsPort} backed by
 * `subscriptions`, `subscription_plans` (`0053`), and `users` (`0005`).
 */
export class PostgresSubscriptionsAdapter extends SubscriptionsPort {
  private readonly subscriptionsTable: PgRawSql;
  private readonly plansTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly db: PgQueryExecutor;

  constructor(connection: PgConnection | Pool, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.subscriptionsTable = pgTable('subscriptions', schema);
    this.plansTable = pgTable('subscription_plans', schema);
    this.usersTable = pgTable('users', schema);
  }

  async countByStatus(
    criteria: SubscriptionCriteria,
  ): Promise<SubscriptionCountRow[]> {
    const whereSql = buildCriteriaWhere(criteria);
    const rows = await this.db.query<{
      _id: string | null;
      count: string | number;
    }>(pgSql`
      SELECT s.status AS _id, COUNT(*)::integer AS count
      FROM ${this.subscriptionsTable} s
      WHERE ${whereSql}
      GROUP BY s.status
    `);
    return rows.map((row) => ({ _id: row._id, count: Number(row.count) }));
  }

  async planRevenue(
    criteria: SubscriptionCriteria,
  ): Promise<SubscriptionRevenueRow[]> {
    const whereSql = buildCriteriaWhere(criteria);
    const row = await this.db.queryOne<{
      matched_count: string | number;
      total_revenue: string | null;
    }>(pgSql`
      SELECT
        COUNT(s.id)::integer AS matched_count,
        COALESCE(
          SUM(
            CASE
              WHEN (s.plan_id_kind IS NULL OR s.plan_id_kind = 'objectid')
                AND p.price IS NOT NULL
              THEN p.price::numeric
              ELSE 0
            END
          ),
          0
        )::text AS total_revenue
      FROM ${this.subscriptionsTable} s
      LEFT JOIN ${this.plansTable} p
        ON p.id = s.plan_id
        AND (s.plan_id_kind IS NULL OR s.plan_id_kind = 'objectid')
      WHERE ${whereSql}
    `);
    if (!row || Number(row.matched_count) === 0) {
      return [];
    }
    return [{ _id: null, total_revenue: Number(row.total_revenue ?? 0) }];
  }

  async countByPlan(
    criteria: SubscriptionCriteria,
  ): Promise<SubscriptionCountRow[]> {
    const whereSql = buildCriteriaWhere(criteria);
    const rows = await this.db.query<{
      _id: string | null;
      count: string | number;
    }>(pgSql`
      SELECT s.plan_id AS _id, COUNT(*)::integer AS count
      FROM ${this.subscriptionsTable} s
      WHERE ${whereSql}
      GROUP BY s.plan_id, s.plan_id_kind
    `);
    return rows.map((row) => ({ _id: row._id, count: Number(row.count) }));
  }

  async holders(
    criteria: SubscriptionCriteria,
  ): Promise<SubscriptionHolderRow[]> {
    const whereSql = buildCriteriaWhere(criteria);
    const rows = await this.db.query<{ _id: string | null }>(pgSql`
      SELECT DISTINCT s.user_id AS _id, s.user_id_kind
      FROM ${this.subscriptionsTable} s
      WHERE ${whereSql}
    `);
    return rows.map((row) => ({ _id: row._id }));
  }

  async listNewestFirst(
    criteria: SubscriptionCriteria,
    page: SubscriptionPage,
    joins: SubscriptionJoins,
  ): Promise<SubscriptionRow[]> {
    const whereSql = buildCriteriaWhere(criteria);
    const safeSkip = Math.max(0, Math.floor(page.skip));
    const safeLimit = Math.max(0, Math.floor(page.limit));

    const rawRows = await this.db.query<RawSubscriptionRow>(pgSql`
      SELECT ${subscriptionSelectColumns('s')}
      FROM ${this.subscriptionsTable} s
      WHERE ${whereSql}
      ORDER BY s.created_at DESC NULLS LAST, s.seq DESC
      OFFSET ${safeSkip}
      LIMIT ${safeLimit}
    `);
    const rows = rawRows.map(rowToSubscription);
    await this.applyJoins(rows, joins);
    return rows;
  }

  async count(criteria: SubscriptionCriteria): Promise<number> {
    const whereSql = buildCriteriaWhere(criteria);
    const row = await this.db.queryOne<{ total: string | number }>(pgSql`
      SELECT COUNT(*)::integer AS total
      FROM ${this.subscriptionsTable} s
      WHERE ${whereSql}
    `);
    return row ? Number(row.total) : 0;
  }

  async findById(
    id: string,
    joins: SubscriptionJoins,
  ): Promise<SubscriptionRow | null> {
    const hex = requireObjectIdHex(id, 'Subscriptions.findById');
    const raw = await this.db.queryOne<RawSubscriptionRow>(pgSql`
      SELECT ${subscriptionSelectColumns('s')}
      FROM ${this.subscriptionsTable} s
      WHERE s.id = ${hex}
    `);
    if (!raw) return null;
    const rows = [rowToSubscription(raw)];
    await this.applyJoins(rows, joins);
    return rows[0];
  }

  async change(
    id: string,
    decide: (row: SubscriptionRow) => Promise<SubscriptionChange>,
  ): Promise<SubscriptionRow | null> {
    const hex = requireObjectIdHex(id, 'Subscriptions.change');
    const raw = await this.db.queryOne<RawSubscriptionRow>(pgSql`
      SELECT ${subscriptionSelectColumns('s')}
      FROM ${this.subscriptionsTable} s
      WHERE s.id = ${hex}
    `);
    if (!raw) return null;

    const current = rowToSubscription(raw);
    const fields = await decide(current);

    const sets: PgSqlFragment[] = [];
    const applied: Record<string, unknown> = {};

    if (
      fields.status !== undefined &&
      !sameValue(fields.status, current.status)
    ) {
      sets.push(pgSql`status = ${fields.status}`);
      applied.status = fields.status;
    }

    if (
      fields.paused_at !== undefined &&
      !sameValue(fields.paused_at, current.paused_at)
    ) {
      sets.push(pgSql`paused_at = ${utcBindOrNull(fields.paused_at)}`);
      sets.push(
        pgSql`paused_at_is_null = ${fields.paused_at === null}::boolean`,
      );
      applied.paused_at = fields.paused_at;
    }

    if (
      fields.cancelled_at !== undefined &&
      !sameValue(fields.cancelled_at, current.cancelled_at)
    ) {
      sets.push(pgSql`cancelled_at = ${utcBindOrNull(fields.cancelled_at)}`);
      sets.push(
        pgSql`cancelled_at_is_null = ${fields.cancelled_at === null}::boolean`,
      );
      applied.cancelled_at = fields.cancelled_at;
    }

    if (
      fields.current_period_end !== undefined &&
      !sameValue(fields.current_period_end, current.current_period_end)
    ) {
      sets.push(
        pgSql`current_period_end = ${utcBindOrNull(fields.current_period_end)}`,
      );
      applied.current_period_end = fields.current_period_end;
    }

    if (sets.length === 0) {
      const stillExists = await this.db.queryOne<{ id: string }>(pgSql`
        SELECT id FROM ${this.subscriptionsTable} WHERE id = ${hex}
      `);
      if (!stillExists) {
        throw new Error(`Subscription ${hex} was deleted before save`);
      }
      return current;
    }

    const now = new Date();
    sets.push(pgSql`updated_at = ${utcBindOrNull(now)}`);

    const updated = await this.db.queryOne<{ id: string }>(pgSql`
      UPDATE ${this.subscriptionsTable}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ${hex}
      RETURNING id
    `);
    if (!updated) {
      throw new Error(`Subscription ${hex} was deleted before save`);
    }

    return {
      ...current,
      ...applied,
      updatedAt: now,
    };
  }

  private async applyJoins(
    rows: Array<Record<string, unknown>>,
    joins: SubscriptionJoins,
  ): Promise<void> {
    if (rows.length === 0 || joins.list.length === 0) return;

    for (const join of joins.list) {
      const fieldList = join.fields.split(/\s+/).filter(Boolean);
      const refIds: string[] = [];

      for (const row of rows) {
        const refVal = row[join.path];
        if (refVal === null || refVal === undefined) continue;
        if (typeof refVal !== 'string') {
          if (refVal instanceof Types.ObjectId) {
            refIds.push(refVal.toHexString().toLowerCase());
            continue;
          }
          throw new TypeError(`Invalid reference for ${join.path}`);
        }
        if (!HEX_24_PATTERN.test(refVal)) {
          throw new TypeError(
            `Cast to ObjectId failed for value "${refVal}" at path "${join.path}"`,
          );
        }
        if (LOWER_HEX_24_PATTERN.test(refVal)) {
          refIds.push(refVal);
        }
      }

      const uniqueIds = [...new Set(refIds)];
      if (join.path === 'user_id') {
        const map = await this.loadUsersByIds(uniqueIds);
        for (const row of rows) {
          const refVal = row.user_id;
          if (refVal === null || refVal === undefined) continue;
          const key =
            refVal instanceof Types.ObjectId
              ? refVal.toHexString().toLowerCase()
              : String(refVal);
          const user = LOWER_HEX_24_PATTERN.test(key)
            ? map.get(key)
            : undefined;
          row.user_id = user ? pickFields(user, fieldList) : null;
        }
      } else if (join.path === 'plan_id') {
        const map = await this.loadPlansByIds(uniqueIds);
        for (const row of rows) {
          const refVal = row.plan_id;
          if (refVal === null || refVal === undefined) continue;
          const key =
            refVal instanceof Types.ObjectId
              ? refVal.toHexString().toLowerCase()
              : String(refVal);
          const plan = LOWER_HEX_24_PATTERN.test(key)
            ? map.get(key)
            : undefined;
          row.plan_id = plan ? pickFields(plan, fieldList) : null;
        }
      }
    }
  }

  private async loadUsersByIds(
    ids: readonly string[],
  ): Promise<Map<string, Record<string, unknown>>> {
    const map = new Map<string, Record<string, unknown>>();
    if (ids.length === 0) return map;

    const rows = await this.db.query<RawUserRow>(pgSql`
      SELECT id, email, username, market, extra
      FROM ${this.usersTable}
      WHERE id = ANY(${[...ids]}::text[])
    `);
    for (const row of rows) {
      const doc: Record<string, unknown> = { _id: row.id };
      if (row.email !== null) doc.email = row.email;
      if (row.username !== null) doc.username = row.username;
      if (row.market !== null) doc.market = row.market;
      if (row.extra && typeof row.extra === 'object') {
        for (const [k, v] of Object.entries(row.extra)) {
          if (v !== undefined) doc[k] = v;
        }
      }
      map.set(row.id, doc);
    }
    return map;
  }

  private async loadPlansByIds(
    ids: readonly string[],
  ): Promise<Map<string, Record<string, unknown>>> {
    const map = new Map<string, Record<string, unknown>>();
    if (ids.length === 0) return map;

    const rows = await this.db.query<RawPlanJoinRow>(pgSql`
      SELECT id, name, description, price::text AS price, currency, billing_cycle, features, trial_days, is_active, extra
      FROM ${this.plansTable}
      WHERE id = ANY(${[...ids]}::text[])
    `);
    for (const row of rows) {
      const doc: Record<string, unknown> = { _id: row.id };
      if (row.name !== null) doc.name = row.name;
      if (row.description !== null) doc.description = row.description;
      if (row.price !== null) doc.price = Number(row.price);
      if (row.currency !== null) doc.currency = row.currency;
      if (row.billing_cycle !== null) doc.billing_cycle = row.billing_cycle;
      if (row.features !== null) doc.features = row.features;
      if (row.trial_days !== null) doc.trial_days = row.trial_days;
      if (row.is_active !== null) doc.is_active = row.is_active;
      if (row.extra && typeof row.extra === 'object') {
        for (const [k, v] of Object.entries(row.extra)) {
          if (v !== undefined) doc[k] = v;
        }
      }
      map.set(row.id, doc);
    }
    return map;
  }
}

function pickFields(
  source: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = { _id: source._id };
  for (const field of fields) {
    if (field === '_id') continue;
    if (field in source && source[field] !== undefined) {
      out[field] = source[field];
    }
  }
  return out;
}
