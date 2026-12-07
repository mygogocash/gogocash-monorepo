import { randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type {
  PgPoolClient,
  PgPoolConnection,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeRewardsReadPortContract,
  type RewardsReadContractHarness,
  type RewardsReadStore,
  type Row,
} from './rewards-read.port.contract';
import { PostgresRewardsReadAdapter } from './rewards-read.postgres.adapter';

const skipReason = postgresTestSkipReason();
jest.setTimeout(15_000);
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[rewards-read postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const TABLES = [
  'wallet_adjustments',
  'scheduled_rewards',
  'conversions',
  'user_admins',
  'users',
];

function asObjectIdHex(value: unknown, fallbackPrefix = 'aa'): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return value.toLowerCase();
  }
  return `${fallbackPrefix}${randomBytes(11).toString('hex')}`;
}

function asTimestamp(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function makeRecordingPool(
  pool: Pool,
  sent: Array<number | undefined>,
): PgPoolConnection {
  return {
    async query<R extends QueryResultRow = QueryResultRow>(
      text: string,
      values?: unknown[],
    ): Promise<QueryResult<R>> {
      return pool.query<R>(text, values);
    },
    async connect(): Promise<PgPoolClient> {
      const client: PoolClient = await pool.connect();
      return {
        async query<R extends QueryResultRow = QueryResultRow>(
          text: string,
          values?: unknown[],
        ): Promise<QueryResult<R>> {
          const match = /SET\s+LOCAL\s+statement_timeout\s*=\s*'(\d+)ms'/i.exec(
            text,
          );
          if (match) {
            sent.push(Number(match[1]));
          } else if (
            text.includes("set_config('statement_timeout'") &&
            values?.[0] !== undefined
          ) {
            const cfgMatch = /(\d+)/.exec(String(values[0]));
            if (cfgMatch) {
              sent.push(Number(cfgMatch[1]));
            }
          }
          return client.query<R>(text, values);
        },
        release(err?: Error | boolean) {
          client.release(err);
        },
      };
    },
  };
}

function makeHarness(
  getState: () => {
    pool: Pool;
    schema: string;
    brokenSchema: string;
    slowSchema: string;
  },
): RewardsReadContractHarness {
  let seqCounter = 1;

  const storeRow = async (kind: RewardsReadStore, row: Row): Promise<void> => {
    const { pool, schema } = getState();
    if (kind === 'users') {
      const id = asObjectIdHex(row._id, '11');
      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase, email, username, country)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          id,
          (row.id_firebase as string | undefined) ?? `fb-${id}`,
          (row.email as string | undefined) ?? null,
          (row.username as string | undefined) ?? null,
          ((row.market ?? row.country) as string | undefined) ?? null,
        ],
      );
      return;
    }

    if (kind === 'userAdmins') {
      const id = asObjectIdHex(row._id, '22');
      await pool.query(
        `INSERT INTO "${schema}".user_admins (id, username, email)
         VALUES ($1, $2, $3)`,
        [
          id,
          (row.username as string | undefined) ?? `admin-${id.slice(0, 6)}`,
          (row.email as string | undefined) ?? `${id}@test.local`,
        ],
      );
      return;
    }

    if (kind === 'walletAdjustments') {
      const id = asObjectIdHex(row._id, '33');
      const userId = asObjectIdHex(row.user_id, '11');
      const extra =
        row.partner_reversal !== undefined
          ? JSON.stringify({ partner_reversal: row.partner_reversal })
          : null;
      await pool.query(
        `INSERT INTO "${schema}".wallet_adjustments (
           id, user_id, type, amount, currency, reason, reference,
           admin_id, admin_name, reward_kind, scheduled_id, pay_at, late,
           idempotency_key, idempotency_effect_hash,
           created_at, updated_at, extra
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb)`,
        [
          id,
          userId,
          String(row.type ?? 'credit'),
          String(row.amount ?? 0),
          (row.currency as string | undefined) ?? null,
          String(row.reason ?? ''),
          (row.reference as string | undefined) ?? null,
          String(row.admin_id ?? ''),
          String(row.admin_name ?? ''),
          (row.reward_kind as string | undefined) ?? null,
          row.scheduled_id ? asObjectIdHex(row.scheduled_id) : null,
          asTimestamp(row.pay_at),
          row.late !== undefined ? Boolean(row.late) : null,
          String(row.idempotency_key ?? `test-idem-${id}`),
          String(row.idempotency_effect_hash ?? `test-hash-${id}`),
          asTimestamp(row.createdAt ?? row.created_at),
          asTimestamp(row.updatedAt ?? row.updated_at),
          extra,
        ],
      );
      return;
    }

    if (kind === 'conversions') {
      const id = asObjectIdHex(row._id, '44');
      const userId = asObjectIdHex(row.user_id, '11');
      const convId = seqCounter++;
      await pool.query(
        `INSERT INTO "${schema}".conversions (
           id, conversion_id, offer_id, offer_name, merchant_id,
           conversion_status, datetime_conversion, currency, sale_amount, payout,
           adv_sub1, adv_sub3, reward_idempotency_actor_id, user_id, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          id,
          Number(row.conversion_id ?? convId),
          Number(row.offer_id ?? 1),
          String(row.offer_name ?? 'reward_conversion_quest'),
          Number(row.merchant_id ?? 1),
          String(row.conversion_status ?? 'approved'),
          asTimestamp(row.datetime_conversion) ?? new Date().toISOString(),
          String(row.currency ?? 'THB'),
          String(row.sale_amount ?? 0),
          String(row.payout ?? 0),
          (row.adv_sub1 as string | undefined) ?? null,
          (row.adv_sub3 as string | undefined) ?? null,
          (row.reward_idempotency_actor_id as string | undefined) ?? null,
          userId,
          asTimestamp(row.createdAt ?? row.created_at),
        ],
      );
      return;
    }

    if (kind === 'scheduledRewards') {
      const id = asObjectIdHex(row._id, '55');
      const userId = asObjectIdHex(row.user_id, '11');
      await pool.query(
        `INSERT INTO "${schema}".scheduled_rewards (
           id, user_id, status, amount_minor, currency, reason, reference,
           admin_id, admin_name, reward_kind, pay_at, cancelled_at,
           cancelled_by, cancel_reason, settled_at, not_given_code,
           idempotency_key, idempotency_effect_hash, attempts
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
        [
          id,
          userId,
          String(row.status ?? 'scheduled'),
          Number(row.amount_minor ?? 0),
          String(row.currency ?? 'THB'),
          String(row.reason ?? ''),
          (row.reference as string | undefined) ?? null,
          row.admin_id ? asObjectIdHex(row.admin_id) : 'b'.repeat(24),
          String(row.admin_name ?? ''),
          String(row.reward_kind ?? 'prize'),
          asTimestamp(row.pay_at) ?? new Date().toISOString(),
          asTimestamp(row.cancelled_at),
          (row.cancelled_by as string | undefined) ?? null,
          (row.cancel_reason as string | undefined) ?? null,
          asTimestamp(row.settled_at),
          (row.not_given_code as string | undefined) ?? null,
          String(row.idempotency_key ?? `test-idem-${id}`),
          String(row.idempotency_effect_hash ?? `test-hash-${id}`),
          Number(row.attempts ?? 0),
        ],
      );
    }
  };

  return {
    port: () => {
      const { pool, schema } = getState();
      return new PostgresRewardsReadAdapter(
        pool as unknown as PgPoolConnection,
        schema,
      );
    },
    brokenPort: () => {
      const { pool, brokenSchema } = getState();
      return new PostgresRewardsReadAdapter(
        pool as unknown as PgPoolConnection,
        brokenSchema,
      );
    },
    slowPort: () => {
      const { pool, slowSchema } = getState();
      return new PostgresRewardsReadAdapter(
        pool as unknown as PgPoolConnection,
        slowSchema,
      );
    },
    recordingPort: () => {
      const { pool, schema } = getState();
      const sent: Array<number | undefined> = [];
      return {
        port: new PostgresRewardsReadAdapter(
          makeRecordingPool(pool, sent),
          schema,
        ),
        maxTimeMSSent: () => sent,
      };
    },
    isTimeLimitError: (error) => sqlStateOf(error) === '57014',
    todayDiffers: { '0.009999995': 0 },
    reset: async () => {
      const { pool, schema } = getState();
      seqCounter = 1;
      await pool.query(
        `TRUNCATE ${TABLES.map((t) => `"${schema}"."${t}"`).join(', ')} CASCADE`,
      );
    },
    store: async (kind, ...rows) => {
      for (const row of rows) {
        await storeRow(kind, row);
      }
    },
  };
}

describePostgres('RewardsReadPort Postgres contract', () => {
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let slowSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool();
    const suffix = randomBytes(4).toString('hex');
    schema = `rewards_read_${suffix}`;
    brokenSchema = `rewards_read_broken_${suffix}`;
    slowSchema = `rewards_read_slow_${suffix}`;

    await pool.query(`CREATE SCHEMA "${schema}"`);
    await applyAllMigrations(pool, schema);
    await pool.query(`CREATE SCHEMA "${brokenSchema}"`);
    await pool.query(`CREATE SCHEMA "${slowSchema}"`);

    for (const table of TABLES) {
      await pool.query(
        `CREATE VIEW "${slowSchema}"."${table}" AS
         SELECT t.* FROM "${schema}"."${table}" t
         WHERE (SELECT pg_sleep(6.0) IS NOT NULL OFFSET 0)`,
      );
    }
  }, 60_000);

  afterAll(async () => {
    for (const s of [slowSchema, brokenSchema, schema]) {
      await pool
        ?.query(`DROP SCHEMA IF EXISTS "${s}" CASCADE`)
        .catch(() => undefined);
    }
    await server?.stop();
  });

  describeRewardsReadPortContract('PostgreSQL', () =>
    makeHarness(() => ({ pool, schema, brokenSchema, slowSchema })),
  );

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool();
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeRewardsReadPortContract(`PostgreSQL, ${ZONE}`, () =>
      makeHarness(() => ({ pool: zonePool, schema, brokenSchema, slowSchema })),
    );
  });
});
