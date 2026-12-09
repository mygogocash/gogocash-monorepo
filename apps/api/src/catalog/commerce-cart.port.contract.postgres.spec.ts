import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeCommerceCartPortContract,
  type CommerceCartContractHarness,
} from './commerce-cart.port.contract';
import { PostgresCommerceCartAdapter } from './commerce-cart.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[commerce-cart postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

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

async function createBrokenView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  const qSchema = `"${brokenSchema}"`;
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS ${qSchema};
    CREATE VIEW ${qSchema}.commerce_carts AS
    SELECT (1 / 0)::text AS id,
           ''::text AS user_id,
           '[]'::jsonb AS items,
           'THB'::text AS currency,
           0::numeric AS subtotal_amount,
           'active'::text AS status,
           NULL::timestamptz AS created_at,
           NULL::timestamptz AS updated_at,
           0::integer AS version,
           NULL::jsonb AS extra
    WHERE (1 / 0) = 0;
  `);
}

function makePoolWithSearchPath(pool: Pool, schema: string): Pool {
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await pool.connect();
      try {
        await client.query(`SET search_path TO "${schema}"`);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
    connect: async () => {
      const client = await pool.connect();
      await client.query(`SET search_path TO "${schema}"`);
      return client;
    },
  } as unknown as Pool;
}

describePostgres(
  'PostgresCommerceCartAdapter contract on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    const schemaName = `comm_cart_${process.pid}_${randomBytes(4).toString('hex')}`;
    const brokenSchema = `${schemaName}_broken`;
    let pg: TestPostgres;
    let pool: Pool;
    let adapter: PostgresCommerceCartAdapter;
    let otherAdapter: PostgresCommerceCartAdapter;
    let brokenAdapter: PostgresCommerceCartAdapter;

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool(8);
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
      await applyAllMigrations(pool, schemaName);
      await createBrokenView(pool, brokenSchema);
      const wrappedPool = makePoolWithSearchPath(pool, schemaName);
      adapter = new PostgresCommerceCartAdapter(wrappedPool, schemaName);
      otherAdapter = new PostgresCommerceCartAdapter(wrappedPool, schemaName);
      brokenAdapter = new PostgresCommerceCartAdapter(pool, brokenSchema);
    });

    afterAll(async () => {
      if (pool) {
        await pool
          .query(
            `DROP SCHEMA IF EXISTS "${schemaName}" CASCADE; DROP SCHEMA IF EXISTS "${brokenSchema}" CASCADE;`,
          )
          .catch(() => undefined);
        await pool.end();
      }
      if (pg) {
        await pg.stop();
      }
    });

    const harness = (): CommerceCartContractHarness => {
      const table = pgTable('commerce_carts', schemaName);
      return {
        port: () => adapter,
        otherPort: () => otherAdapter,
        brokenPort: () => brokenAdapter,
        reset: async () => {
          await pool.query(`TRUNCATE "${schemaName}".commerce_carts`);
        },
        storeCarts: async (...rows) => {
          const exec = toPgPoolExecutor(pool);
          for (const row of rows) {
            const absent: string[] = [];
            for (const optKey of [
              'items',
              'currency',
              'subtotal_amount',
              'status',
              'createdAt',
              'updatedAt',
              '__v',
            ]) {
              if (!Object.prototype.hasOwnProperty.call(row, optKey)) {
                absent.push(optKey);
              }
            }
            const extra: Record<string, unknown> = {};
            if (absent.length > 0) extra.__absent_keys = absent;
            for (const [k, v] of Object.entries(row)) {
              if (
                ![
                  '_id',
                  'user_id',
                  'items',
                  'currency',
                  'subtotal_amount',
                  'status',
                  'createdAt',
                  'updatedAt',
                  '__v',
                ].includes(k)
              ) {
                extra[k] = v;
              }
            }
            const items = Array.isArray(row.items)
              ? row.items.map((i: Record<string, unknown>) => ({
                  ...i,
                  product_id: String(i.product_id),
                }))
              : [];
            const toIso = (v: unknown) =>
              v instanceof Date
                ? v.toISOString()
                : typeof v === 'string'
                  ? new Date(v).toISOString()
                  : null;
            await exec.query(pgSql`
              INSERT INTO ${table} (
                id, user_id, items, currency, subtotal_amount, status,
                created_at, updated_at, version, extra
              ) VALUES (
                ${String(row._id)},
                ${String(row.user_id)},
                ${JSON.stringify(items)}::jsonb,
                ${String(row.currency ?? 'THB')},
                ${Number(row.subtotal_amount ?? 0)},
                ${String(row.status ?? 'active')},
                ${toIso(row.createdAt)}::timestamptz,
                ${toIso(row.updatedAt)}::timestamptz,
                ${typeof row.__v === 'number' ? row.__v : 0},
                ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
              )
            `);
          }
        },
        storedCarts: async () => {
          const res = await pool.query<{
            id: string;
            user_id: string;
            items: Array<Record<string, unknown>>;
            currency: string;
            subtotal_amount: number;
            status: string;
            created_at: string | null;
            updated_at: string | null;
            version: number | null;
            extra: Record<string, unknown> | null;
          }>(
            `SELECT id, user_id, items, currency,
                    subtotal_amount::double precision AS subtotal_amount,
                    status,
                    to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
                    to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
                    version, extra
             FROM "${schemaName}".commerce_carts
             ORDER BY id ASC`,
          );
          return res.rows.map((r) => {
            const extra = r.extra ?? {};
            const absent = new Set<string>(
              Array.isArray(extra.__absent_keys)
                ? (extra.__absent_keys as string[])
                : [],
            );
            const out: Record<string, unknown> = {
              _id: new Types.ObjectId(r.id),
              user_id: r.user_id,
              items: (r.items ?? []).map((item) => ({
                ...item,
                product_id: new Types.ObjectId(String(item.product_id)),
              })),
              currency: r.currency,
              subtotal_amount: Number(r.subtotal_amount),
              status: r.status,
            };
            for (const [k, v] of Object.entries(extra)) {
              if (k === '__absent_keys' || k === '__null_keys') continue;
              out[k] = v;
            }
            if (r.created_at !== null && !absent.has('createdAt')) {
              out.createdAt = new Date(r.created_at);
            }
            if (r.updated_at !== null && !absent.has('updatedAt')) {
              out.updatedAt = new Date(r.updated_at);
            }
            if (r.version !== null && !absent.has('__v')) {
              out.__v = r.version;
            }
            return out;
          });
        },
      };
    };

    describeCommerceCartPortContract('postgres', harness);

    describeZones(`in TimeZone=${ZONE}`, () => {
      it('stores and reads cart timestamps in UTC regardless of session TimeZone', async () => {
        await pool.query(`TRUNCATE "${schemaName}".commerce_carts`);
        const tzAdapter = new PostgresCommerceCartAdapter(
          makeSchemaPool(pool, schemaName, ZONE),
          schemaName,
        );
        const created = await tzAdapter.findOrCreateActive(
          '000000000000000000646499',
        );
        const fetched = await adapter.findOrCreateActive(
          '000000000000000000646499',
        );
        expect(fetched._id).toEqual(created._id);
        expect(fetched.createdAt?.toISOString()).toBe(
          created.createdAt?.toISOString(),
        );
      });
    });
  },
);
