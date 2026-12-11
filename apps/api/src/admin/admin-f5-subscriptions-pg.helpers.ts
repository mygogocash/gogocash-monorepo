import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';

type Row = Record<string, unknown>;

const SUB_COLUMN_KEYS = new Set([
  '_id',
  'user_id',
  'plan_id',
  'status',
  'current_period_start',
  'current_period_end',
  'paused_at',
  'cancelled_at',
  'createdAt',
  'updatedAt',
]);

const PLAN_COLUMN_KEYS = new Set([
  '_id',
  'name',
  'description',
  'price',
  'currency',
  'billing_cycle',
  'features',
  'trial_days',
  'is_active',
  'createdAt',
  'updatedAt',
]);

const USER_COLUMN_KEYS = new Set([
  '_id',
  'id_firebase',
  'email',
  'username',
  'market',
]);

function encodeRef(value: unknown): {
  val: string | null;
  kind: 'objectid' | 'string' | null;
  raw: string | null;
} {
  if (value === undefined || value === null) {
    return { val: null, kind: null, raw: null };
  }
  if (value instanceof Types.ObjectId) {
    return {
      val: value.toHexString().toLowerCase(),
      kind: 'objectid',
      raw: null,
    };
  }
  if (typeof value === 'string') {
    return { val: value, kind: 'string', raw: null };
  }
  return { val: null, kind: null, raw: JSON.stringify(value) };
}

function dateIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

export async function replacePgSubscriptionWorld(
  pool: Pool,
  schema: string,
  world: { users: Row[]; plans: Row[]; subscriptions: Row[] },
): Promise<void> {
  await pool.query(
    `TRUNCATE TABLE "${schema}".subscriptions, "${schema}".subscription_plans, "${schema}".users, "${schema}".admin_activity_events CASCADE`,
  );
  const exec = toPgExecutor(pool);

  for (const member of world.users) {
    const id = String(member._id).toLowerCase();
    const extra: Row = {};
    for (const [k, v] of Object.entries(member)) {
      if (!USER_COLUMN_KEYS.has(k)) extra[k] = v;
    }
    await exec.execute(pgSql`
      INSERT INTO ${pgTable('users', schema)} (
        id, id_firebase, email, username, market, extra
      ) VALUES (
        ${id},
        ${typeof member.id_firebase === 'string' ? member.id_firebase : `synthetic-sub-${id}`},
        ${typeof member.email === 'string' ? member.email : null},
        ${typeof member.username === 'string' ? member.username : null},
        ${typeof member.market === 'string' ? member.market : null},
        ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
      )
    `);
  }

  for (const plan of world.plans) {
    const id = String(plan._id).toLowerCase();
    const extra: Row = {};
    for (const [k, v] of Object.entries(plan)) {
      if (!PLAN_COLUMN_KEYS.has(k)) extra[k] = v;
    }
    await exec.execute(pgSql`
      INSERT INTO ${pgTable('subscription_plans', schema)} (
        id, name, description, price, currency, billing_cycle,
        features, trial_days, is_active, extra, created_at, updated_at
      ) VALUES (
        ${id},
        ${typeof plan.name === 'string' ? plan.name : null},
        ${typeof plan.description === 'string' ? plan.description : null},
        ${typeof plan.price === 'number' ? String(plan.price) : null},
        ${typeof plan.currency === 'string' ? plan.currency : null},
        ${typeof plan.billing_cycle === 'string' ? plan.billing_cycle : null},
        ${Array.isArray(plan.features) ? (plan.features as string[]) : null}::text[],
        ${typeof plan.trial_days === 'number' ? plan.trial_days : null}::integer,
        ${typeof plan.is_active === 'boolean' ? plan.is_active : null}::boolean,
        ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb,
        ${dateIso(plan.createdAt)}::timestamptz,
        ${dateIso(plan.updatedAt)}::timestamptz
      )
    `);
  }

  for (const sub of world.subscriptions) {
    const id = String(sub._id).toLowerCase();
    const userRef = encodeRef(sub.user_id);
    const planRef = encodeRef(sub.plan_id);
    const extra: Row = {};
    for (const [k, v] of Object.entries(sub)) {
      if (!SUB_COLUMN_KEYS.has(k)) extra[k] = v;
    }
    await exec.execute(pgSql`
      INSERT INTO ${pgTable('subscriptions', schema)} (
        id, user_id, user_id_kind, user_id_raw,
        plan_id, plan_id_kind, plan_id_raw,
        status, current_period_start, current_period_end,
        paused_at, paused_at_is_null,
        cancelled_at, cancelled_at_is_null,
        extra, created_at, updated_at
      ) VALUES (
        ${id},
        ${userRef.val}, ${userRef.kind}, ${userRef.raw}::jsonb,
        ${planRef.val}, ${planRef.kind}, ${planRef.raw}::jsonb,
        ${typeof sub.status === 'string' ? sub.status : null},
        ${dateIso(sub.current_period_start)}::timestamptz,
        ${dateIso(sub.current_period_end)}::timestamptz,
        ${dateIso(sub.paused_at)}::timestamptz,
        ${sub.paused_at === null}::boolean,
        ${dateIso(sub.cancelled_at)}::timestamptz,
        ${sub.cancelled_at === null}::boolean,
        ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb,
        ${dateIso(sub.createdAt)}::timestamptz,
        ${dateIso(sub.updatedAt)}::timestamptz
      )
    `);
  }
}
