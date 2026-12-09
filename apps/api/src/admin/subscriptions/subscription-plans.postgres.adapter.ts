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
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  type NewSubscriptionPlan,
  type SubscriptionPlanPatch,
  type SubscriptionPlanRow,
  SubscriptionPlansPort,
} from './subscription-plans.port';

const HEX_24_PATTERN = /^[0-9a-f]{24}$/i;
const REQUIRED_FIELDS = [
  'name',
  'description',
  'price',
  'billing_cycle',
] as const;

type RawPlanRow = {
  id: string;
  name: string | null;
  description: string | null;
  price: string | number | null;
  currency: string | null;
  billing_cycle: string | null;
  features: string[] | null;
  trial_days: number | null;
  is_active: boolean | null;
  extra: Record<string, unknown> | null;
  created_at: string | null;
  updated_at: string | null;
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

function utcBind(value: Date): PgSqlFragment {
  return pgSql`${value.toISOString()}::timestamptz`;
}

function planSelectColumns(): PgSqlFragment {
  return pgJoin(
    [
      pgSql`id`,
      pgSql`name`,
      pgSql`description`,
      pgSql`price::text AS price`,
      pgSql`currency`,
      pgSql`billing_cycle`,
      pgSql`features`,
      pgSql`trial_days`,
      pgSql`is_active`,
      pgSql`extra`,
      utcIsoColumn('created_at', 'created_at'),
      utcIsoColumn('updated_at', 'updated_at'),
    ],
    ', ',
  );
}

function rowToPlan(raw: RawPlanRow): SubscriptionPlanRow {
  const out: Record<string, unknown> = {};
  const nullKeys = new Set<string>(
    Array.isArray(raw.extra?.__null_keys)
      ? raw.extra.__null_keys.filter((k): k is string => typeof k === 'string')
      : [],
  );

  const setField = (key: string, value: unknown) => {
    if (value !== null && value !== undefined) {
      out[key] = value;
    } else if (nullKeys.has(key)) {
      out[key] = null;
    }
  };

  out._id = raw.id;
  setField('name', raw.name);
  setField('description', raw.description);
  setField('price', raw.price === null ? null : Number(raw.price));
  setField('currency', raw.currency);
  setField('billing_cycle', raw.billing_cycle);
  setField('features', raw.features);
  setField('trial_days', raw.trial_days);
  setField('is_active', raw.is_active);
  setField('createdAt', parseUtcDate(raw.created_at) ?? null);
  setField('updatedAt', parseUtcDate(raw.updated_at) ?? null);

  if (raw.extra && typeof raw.extra === 'object') {
    for (const [key, value] of Object.entries(raw.extra)) {
      if (key === '__null_keys') continue;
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

/**
 * Direct-`pg` implementation of {@link SubscriptionPlansPort} backed by
 * `subscription_plans` (`0053`).
 */
export class PostgresSubscriptionPlansAdapter extends SubscriptionPlansPort {
  private readonly plansTable: PgRawSql;
  private readonly db: PgQueryExecutor;

  constructor(connection: PgConnection | Pool, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.plansTable = pgTable('subscription_plans', schema);
  }

  async listCheapestFirst(): Promise<SubscriptionPlanRow[]> {
    const rows = await this.db.query<RawPlanRow>(pgSql`
      SELECT ${planSelectColumns()}
      FROM ${this.plansTable}
      ORDER BY NULLIF(price::text, '')::numeric ASC NULLS FIRST, seq ASC
    `);
    return rows.map(rowToPlan);
  }

  async create(
    plan: NewSubscriptionPlan,
    tx: TransactionToken,
  ): Promise<SubscriptionPlanRow> {
    for (const field of REQUIRED_FIELDS) {
      const value = plan[field];
      if (value === undefined || value === null) {
        throw new Error(
          `SubscriptionPlan validation failed: ${field} is required`,
        );
      }
      if (
        field === 'price' &&
        (typeof value !== 'number' || !Number.isFinite(value))
      ) {
        throw new Error(
          'SubscriptionPlan validation failed: price must be a finite number',
        );
      }
      if (
        field !== 'price' &&
        (typeof value !== 'string' || value.length === 0)
      ) {
        throw new Error(
          `SubscriptionPlan validation failed: ${field} is required`,
        );
      }
    }

    const id = new Types.ObjectId().toHexString();
    const now = new Date();
    const currency = plan.currency ?? 'THB';
    const features = plan.features ?? [];
    const trialDays = plan.trial_days ?? 0;
    const isActive = plan.is_active ?? true;
    const extra = { __v: 0 };

    const exec = postgresExecutorOf(tx);
    const created = await exec.queryOne<RawPlanRow>(pgSql`
      INSERT INTO ${this.plansTable} (
        id, name, description, price, currency, billing_cycle,
        features, trial_days, is_active, extra, created_at, updated_at
      ) VALUES (
        ${id},
        ${plan.name},
        ${plan.description},
        ${String(plan.price)},
        ${currency},
        ${plan.billing_cycle},
        ${features}::text[],
        ${trialDays}::integer,
        ${isActive}::boolean,
        ${JSON.stringify(extra)}::jsonb,
        ${utcBind(now)},
        ${utcBind(now)}
      )
      RETURNING ${planSelectColumns()}
    `);
    if (!created) {
      throw new Error('SubscriptionPlan insert returned no row');
    }
    return rowToPlan(created);
  }

  async findById(
    id: string,
    tx?: TransactionToken,
  ): Promise<SubscriptionPlanRow | null> {
    const hex = requireObjectIdHex(id, 'SubscriptionPlans.findById');
    const exec = tx ? postgresExecutorOf(tx) : this.db;
    const row = await exec.queryOne<RawPlanRow>(pgSql`
      SELECT ${planSelectColumns()}
      FROM ${this.plansTable}
      WHERE id = ${hex}
    `);
    return row ? rowToPlan(row) : null;
  }

  async update(
    id: string,
    patch: SubscriptionPlanPatch,
    tx: TransactionToken,
  ): Promise<SubscriptionPlanRow | null> {
    const hex = requireObjectIdHex(id, 'SubscriptionPlans.update');
    const now = new Date();
    const sets: PgSqlFragment[] = [];

    if (patch.name !== undefined) sets.push(pgSql`name = ${patch.name}`);
    if (patch.description !== undefined) {
      sets.push(pgSql`description = ${patch.description}`);
    }
    if (patch.price !== undefined) {
      sets.push(pgSql`price = ${String(patch.price)}`);
    }
    if (patch.currency !== undefined) {
      sets.push(pgSql`currency = ${patch.currency}`);
    }
    if (patch.billing_cycle !== undefined) {
      sets.push(pgSql`billing_cycle = ${patch.billing_cycle}`);
    }
    if (patch.features !== undefined) {
      sets.push(pgSql`features = ${patch.features}::text[]`);
    }
    if (patch.trial_days !== undefined) {
      sets.push(pgSql`trial_days = ${patch.trial_days}::integer`);
    }
    if (patch.is_active !== undefined) {
      sets.push(pgSql`is_active = ${patch.is_active}::boolean`);
    }
    sets.push(pgSql`updated_at = ${utcBind(now)}`);

    const exec = postgresExecutorOf(tx);
    const updated = await exec.queryOne<RawPlanRow>(pgSql`
      UPDATE ${this.plansTable}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ${hex}
      RETURNING ${planSelectColumns()}
    `);
    return updated ? rowToPlan(updated) : null;
  }

  async deleteById(id: string, tx: TransactionToken): Promise<number> {
    const hex = requireObjectIdHex(id, 'SubscriptionPlans.deleteById');
    const exec = postgresExecutorOf(tx);
    const deleted = await exec.query<{ id: string }>(pgSql`
      DELETE FROM ${this.plansTable}
      WHERE id = ${hex}
      RETURNING id
    `);
    return deleted.length;
  }
}
