import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionPort } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeSubscriptionPlansPortContract,
  type SubscriptionPlansContractHarness,
} from './subscription-plans.port.contract';
import { PostgresSubscriptionPlansAdapter } from './subscription-plans.postgres.adapter';

const ZONE = 'America/New_York';
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[subscription-plans postgres spec] skipped: ${skipReason}`);
}
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

const COLUMN_KEYS = new Set([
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

async function createBrokenView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".subscription_plans AS
    SELECT (1 / 0)::text AS id,
           1::bigint AS seq,
           (1 / 0)::text AS name,
           (1 / 0)::text AS description,
           (1 / 0)::text AS price,
           (1 / 0)::text AS currency,
           (1 / 0)::text AS billing_cycle,
           ARRAY[]::text[] AS features,
           0::integer AS trial_days,
           true AS is_active,
           '{}'::jsonb AS extra,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0
  `);
}

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): PgConnection & Pick<Pool, 'connect'> {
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
    connect: (async () => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return client;
      } catch (error) {
        client.release();
        throw error;
      }
    }) as Pool['connect'],
  };
}

function dateIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

describePostgres(
  'PostgresSubscriptionPlansAdapter on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    let server: TestPostgres;
    let schema: string;
    let brokenSchema: string;
    let pool: Pool;
    let schemaPool: PgConnection & Pick<Pool, 'connect'>;
    let brokenPool: PgConnection & Pick<Pool, 'connect'>;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('subplans');
      brokenSchema = await server.createSchema('subplansbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await createBrokenView(pool, brokenSchema);
      schemaPool = makeSchemaPool(pool, schema);
      brokenPool = makeSchemaPool(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    const makeHarness = (
      txPortFactory: () => TransactionPort,
      getConn: () => PgConnection & Pick<Pool, 'connect'> = () => schemaPool,
      querySchema = schema,
    ): SubscriptionPlansContractHarness => {
      const adapter = () =>
        new PostgresSubscriptionPlansAdapter(getConn(), querySchema);
      return {
        port: adapter,
        transactions: txPortFactory,
        reset: async () => {
          await pool.query(`TRUNCATE "${schema}".subscription_plans CASCADE`);
        },
        insert: async (rows: Row[]) => {
          const exec = toPgExecutor(pool);
          const table = pgTable('subscription_plans', schema);
          for (const row of rows) {
            const extra: Record<string, unknown> = {};
            const nullKeys: string[] = [];
            for (const [key, val] of Object.entries(row)) {
              if (!COLUMN_KEYS.has(key)) {
                extra[key] = val;
              } else if (val === null) {
                nullKeys.push(key);
              }
            }
            if (nullKeys.length > 0) extra.__null_keys = nullKeys;

            await exec.execute(pgSql`
            INSERT INTO ${table} (
              id, name, description, price, currency, billing_cycle,
              features, trial_days, is_active, extra, created_at, updated_at
            ) VALUES (
              ${String(row._id).toLowerCase()},
              ${typeof row.name === 'string' ? row.name : null},
              ${typeof row.description === 'string' ? row.description : null},
              ${typeof row.price === 'number' ? String(row.price) : null},
              ${typeof row.currency === 'string' ? row.currency : null},
              ${typeof row.billing_cycle === 'string' ? row.billing_cycle : null},
              ${Array.isArray(row.features) ? (row.features as string[]) : null}::text[],
              ${typeof row.trial_days === 'number' ? row.trial_days : null}::integer,
              ${typeof row.is_active === 'boolean' ? row.is_active : null}::boolean,
              ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb,
              ${dateIso(row.createdAt)}::timestamptz,
              ${dateIso(row.updatedAt)}::timestamptz
            )
          `);
          }
        },
        storedPlan: async (hex: string) => {
          return adapter().findById(hex);
        },
        storedIds: async () => {
          const rows = await toPgExecutor(pool).query<{ id: string }>(pgSql`
          SELECT id FROM ${pgTable('subscription_plans', schema)} ORDER BY id COLLATE "C" ASC
        `);
          return rows.map((r) => r.id);
        },
        idOf: (hex: string) => hex.toLowerCase(),
        hexOf: (id: unknown) => String(id).toLowerCase(),
        idAt: (n: number) => n.toString(16).padStart(24, '0'),
        brokenPort: () =>
          new PostgresSubscriptionPlansAdapter(brokenPool, brokenSchema),
        isStoreDownError: (error: unknown) => {
          if (!(error instanceof Error)) return false;
          const code = (error as { code?: unknown }).code;
          return code === '22012' || code === '55000';
        },
      };
    };

    describeSubscriptionPlansPortContract('PostgresTransactionAdapter', () =>
      makeHarness(
        () => new PostgresTransactionAdapter(schemaPool as never),
        () => schemaPool,
      ),
    );

    describeSubscriptionPlansPortContract('DirectPgTransactionAdapter', () =>
      makeHarness(
        () => new DirectPgTransactionAdapter(schemaPool),
        () => schemaPool,
      ),
    );

    describeZones(`when session TimeZone is ${ZONE}`, () => {
      const nyPool = () => makeSchemaPool(pool, schema, ZONE);
      describeSubscriptionPlansPortContract(
        `PostgresTransactionAdapter (${ZONE})`,
        () =>
          makeHarness(
            () => new PostgresTransactionAdapter(nyPool() as never),
            nyPool,
          ),
      );
    });
  },
);
