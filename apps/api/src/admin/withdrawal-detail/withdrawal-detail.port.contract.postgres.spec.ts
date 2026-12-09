import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeWithdrawalDetailPortContract,
  type WithdrawalDetailContractHarness,
} from './withdrawal-detail.port.contract';
import {
  insertWithdrawalDetailRow,
  PostgresWithdrawalDetailAdapter,
} from './withdrawal-detail.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[withdrawal-detail postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function installBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE OR REPLACE VIEW "${brokenSchema}".withdraws AS
    SELECT
      ''::text COLLATE "C" AS id,
      ''::text COLLATE "C" AS id_kind,
      ''::text COLLATE "C" AS user_id,
      ''::text COLLATE "C" AS user_id_kind,
      NULL::jsonb AS user_id_raw,
      ''::text COLLATE "C" AS parent_withdraw_id,
      ''::text COLLATE "C" AS parent_withdraw_id_kind,
      NULL::jsonb AS parent_withdraw_id_raw,
      ''::text AS market,
      false::boolean AS market_is_null,
      ''::text COLLATE "C" AS status,
      ''::text AS method,
      ''::text AS currency,
      0::numeric AS amount_total,
      NULL::jsonb AS amount_total_raw,
      0::numeric AS amount_net,
      ''::text COLLATE "C" AS amount_net_kind,
      NULL::jsonb AS amount_net_raw,
      NULL::timestamptz AS created_at,
      ''::text COLLATE "C" AS created_at_kind,
      NULL::jsonb AS created_at_raw,
      NULL::timestamptz AS updated_at,
      ''::text COLLATE "C" AS updated_at_kind,
      NULL::jsonb AS updated_at_raw,
      false::boolean AS flagged,
      ''::text COLLATE "C" AS flagged_kind,
      NULL::jsonb AS flagged_raw,
      ''::text AS rejection_code,
      ''::text COLLATE "C" AS withdraw_mode,
      '{}'::text[] AS payout_correction_fields,
      NULL::timestamptz AS payout_correction_expires_at,
      NULL::timestamptz AS mycashback_voided_at,
      '{}'::text[] COLLATE "C" AS stored_absent_keys,
      '{}'::text[] COLLATE "C" AS stored_null_keys,
      NULL::jsonb AS extra
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
}

describePostgres(
  'WithdrawalDetailPort contract on PostgreSQL (#6402 Part 6)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;
    let db: PgQueryExecutor;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('wdetailmain');
      brokenSchema = await server.createSchema('wdetailbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await installBrokenViews(pool, brokenSchema);
      db = toPgExecutor(pool);
    });

    afterAll(async () => {
      await server?.stop();
    });

    const makeHarness = (
      getPool: () => Pool,
      getDb: () => PgQueryExecutor,
    ): (() => WithdrawalDetailContractHarness) => {
      const h: WithdrawalDetailContractHarness = {
        port: () => new PostgresWithdrawalDetailAdapter(getPool(), schema),
        brokenPort: () =>
          new PostgresWithdrawalDetailAdapter(getPool(), brokenSchema),
        reset: async () => {
          await getPool().query(`TRUNCATE TABLE "${schema}".withdraws`);
        },
        store: async (...rows) => {
          for (const row of rows) {
            await insertWithdrawalDetailRow(getDb(), schema, row);
          }
        },
      };
      return () => h;
    };

    describe('default database TimeZone', () => {
      describeWithdrawalDetailPortContract(
        'PostgreSQL',
        makeHarness(
          () => pool,
          () => db,
        ),
      );
    });

    describeZones(`with database TimeZone ${ZONE}`, () => {
      let zonedPool: Pool;
      let zonedDb: PgQueryExecutor;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const res = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (res.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonedPool = server.newPool(4);
        zonedDb = toPgExecutor(zonedPool);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        if (database) {
          await server
            .newPool(1)
            .query(`ALTER DATABASE ${database} RESET TimeZone`);
        }
      });

      describeWithdrawalDetailPortContract(
        `PostgreSQL (${ZONE})`,
        makeHarness(
          () => zonedPool,
          () => zonedDb,
        ),
      );
    });
  },
);
