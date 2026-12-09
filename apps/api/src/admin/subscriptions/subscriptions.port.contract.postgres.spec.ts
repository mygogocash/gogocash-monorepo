import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeSubscriptionsPortContract,
  type SubscriptionsContractHarness,
} from './subscriptions.port.contract';
import { PostgresSubscriptionsAdapter } from './subscriptions.postgres.adapter';

const ZONE = 'America/New_York';
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[subscriptions postgres spec] skipped: ${skipReason}`);
}
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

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

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".subscriptions AS
    SELECT (1 / 0)::text AS id,
           1::bigint AS seq,
           (1 / 0)::text AS user_id,
           'objectid'::text AS user_id_kind,
           NULL::jsonb AS user_id_raw,
           (1 / 0)::text AS plan_id,
           'objectid'::text AS plan_id_kind,
           NULL::jsonb AS plan_id_raw,
           (1 / 0)::text AS status,
           now() AS current_period_start,
           now() AS current_period_end,
           now() AS paused_at,
           false AS paused_at_is_null,
           now() AS cancelled_at,
           false AS cancelled_at_is_null,
           '{}'::jsonb AS extra,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".subscription_plans AS
    SELECT (1 / 0)::text AS id,
           1::bigint AS seq,
           (1 / 0)::text AS name,
           (1 / 0)::text AS description,
           '0'::text AS price,
           (1 / 0)::text AS currency,
           (1 / 0)::text AS billing_cycle,
           ARRAY[]::text[] AS features,
           0::integer AS trial_days,
           true AS is_active,
           '{}'::jsonb AS extra,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".users AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS id_firebase,
           (1 / 0)::text AS email,
           (1 / 0)::text AS username,
           (1 / 0)::text AS market,
           '{}'::jsonb AS extra
    WHERE (1 / 0) = 0;
  `);
}

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): PgConnection {
  const setupSql = timeZone
    ? `SET search_path TO "${schema}"; SET TIME ZONE '${timeZone}';`
    : `SET search_path TO "${schema}";`;
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
  };
}

function dateIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

const LOWER_HEX_24 = /^[0-9a-f]{24}$/;

function encodeRef(value: unknown): {
  val: string | null;
  kind: 'objectid' | 'string' | null;
  raw: string | null;
} {
  if (value === undefined || value === null) {
    return { val: null, kind: null, raw: null };
  }
  if (typeof value === 'string') {
    return {
      val: value,
      kind: LOWER_HEX_24.test(value) ? 'objectid' : 'string',
      raw: null,
    };
  }
  return { val: null, kind: null, raw: JSON.stringify(value) };
}

describePostgres('PostgresSubscriptionsAdapter on real PostgreSQL 19', () => {
  jest.setTimeout(60_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let schemaPool: PgConnection;
  let brokenPool: PgConnection;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('subscriptions');
    brokenSchema = await server.createSchema('subscriptionsbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, brokenSchema);
    schemaPool = makeSchemaPool(pool, schema);
    brokenPool = makeSchemaPool(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const makeHarness = (
    getConn: () => PgConnection = () => schemaPool,
    querySchema = schema,
  ): SubscriptionsContractHarness => {
    const adapter = () =>
      new PostgresSubscriptionsAdapter(getConn(), querySchema);
    const idOf = (hex: string) => hex.toLowerCase();
    const hexOf = (id: unknown) => String(id).toLowerCase();

    return {
      port: adapter,
      reset: async () => {
        await pool.query(
          `TRUNCATE "${schema}".subscriptions, "${schema}".subscription_plans, "${schema}".users CASCADE`,
        );
      },
      insert: async ({ subscriptions = [], members = [], plans = [] }) => {
        const exec = toPgExecutor(pool);

        for (const member of members) {
          const id = hexOf(member._id);
          const extra: Record<string, unknown> = {};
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

        for (const plan of plans) {
          const id = hexOf(plan._id);
          const extra: Record<string, unknown> = {};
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

        for (const sub of subscriptions) {
          const id = hexOf(sub._id);
          const userRef = encodeRef(sub.user_id);
          const planRef = encodeRef(sub.plan_id);
          const extra: Record<string, unknown> = {};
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
      },
      stored: async (hex: string) =>
        adapter().findById(hex, { list: [] } as never),
      writeOutside: async (hex: string, fields: Row) => {
        if (fields.current_period_start instanceof Date) {
          await toPgExecutor(pool).execute(pgSql`
            UPDATE ${pgTable('subscriptions', schema)}
            SET current_period_start = ${fields.current_period_start.toISOString()}::timestamptz
            WHERE id = ${hex.toLowerCase()}
          `);
        }
      },
      deleteOutside: async (hex: string) => {
        await toPgExecutor(pool).execute(pgSql`
          DELETE FROM ${pgTable('subscriptions', schema)}
          WHERE id = ${hex.toLowerCase()}
        `);
      },
      idOf,
      hexOf,
      idAt: (n: number) => n.toString(16).padStart(24, '0'),
      brokenPort: () =>
        new PostgresSubscriptionsAdapter(brokenPool, brokenSchema),
      isStoreDownError: (error: unknown) => {
        if (!(error instanceof Error)) return false;
        const code = (error as { code?: unknown }).code;
        return code === '22012' || code === '55000';
      },
    };
  };

  describeSubscriptionsPortContract('PostgreSQL 19', () => makeHarness());

  describeZones(`when session TimeZone is ${ZONE}`, () => {
    describeSubscriptionsPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      makeHarness(() => makeSchemaPool(pool, schema, ZONE)),
    );
  });
});
