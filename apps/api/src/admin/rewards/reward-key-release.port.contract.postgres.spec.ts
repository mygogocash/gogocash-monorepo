import { Types, type ClientSession } from 'mongoose';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  type PgPoolConnection,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeRewardKeyReleasePortContract,
  type RewardKeyReleaseContractHarness,
} from './reward-key-release.port.contract';
import { PostgresRewardKeyReleaseAdapter } from './reward-key-release.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[reward-key-release postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const REFUSALS_TABLE = 'reward_key_refusals';
const RELEASES_TABLE = 'reward_key_releases';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

function asIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): RewardKeyReleaseContractHarness {
  const txPort = new DirectPgTransactionAdapter(pool);
  const releasesTable = pgTable(RELEASES_TABLE, schema);
  const refusalsTable = pgTable(REFUSALS_TABLE, schema);

  return {
    supportsRuntimeIndexBuild: false,
    supportsModelHelpers: false,
    port: () => new PostgresRewardKeyReleaseAdapter(pool, schema),
    models: () => ({}) as never,
    brokenPort: () => new PostgresRewardKeyReleaseAdapter(pool, brokenSchema),
    brokenModels: () => ({}) as never,
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".${REFUSALS_TABLE}, "${schema}".${RELEASES_TABLE} CASCADE`,
      );
    },
    storeRelease: async (row, session) => {
      const stmt = pgSql`INSERT INTO ${releasesTable} (
        id, idempotency_key, user_id, refusal_code, asked_by_id,
        asked_by, released_by_id, released_by, reason, released_at
      ) VALUES (
        ${String(row._id).toLowerCase()},
        ${String(row.idempotency_key)},
        ${String(row.user_id).toLowerCase()},
        ${String(row.refusal_code)},
        ${String(row.asked_by_id)},
        ${String(row.asked_by)},
        ${String(row.released_by_id)},
        ${String(row.released_by)},
        ${String(row.reason)},
        ${asIso(row.released_at)}::timestamptz
      )`;
      if (session) {
        await postgresExecutorOf(
          session as unknown as TransactionToken,
        ).execute(stmt);
      } else {
        const compiled = stmt.compile();
        await pool.query(compiled.text, compiled.values);
      }
    },
    storeRefusal: async (row, session) => {
      const stmt = pgSql`INSERT INTO ${refusalsTable} (
        id, idempotency_key, user_id, actor_id, actor_label, code, source, created_at
      ) VALUES (
        ${String(row._id).toLowerCase()},
        ${String(row.idempotency_key)},
        ${String(row.user_id).toLowerCase()},
        ${String(row.actor_id)},
        ${String(row.actor_label)},
        ${String(row.code)},
        ${String(row.source)},
        ${asIso(row.createdAt)}::timestamptz
      )`;
      if (session) {
        await postgresExecutorOf(
          session as unknown as TransactionToken,
        ).execute(stmt);
      } else {
        const compiled = stmt.compile();
        await pool.query(compiled.text, compiled.values);
      }
    },
    storedRefusals: async () => {
      const res = await pool.query<{
        id: string;
        idempotency_key: string;
        user_id: string;
        actor_id: string;
        actor_label: string;
        code: string;
        source: string;
        created_at: string;
      }>(
        `SELECT id, idempotency_key, user_id, actor_id, actor_label, code, source,
                to_char(created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at
         FROM "${schema}".${REFUSALS_TABLE}
         ORDER BY id`,
      );
      return res.rows.map((row) => ({
        _id: new Types.ObjectId(row.id),
        idempotency_key: row.idempotency_key,
        user_id: new Types.ObjectId(row.user_id),
        actor_id: row.actor_id,
        actor_label: row.actor_label,
        code: row.code,
        source: row.source,
        createdAt: new Date(row.created_at),
      }));
    },
    refusalIndexes: async () => [],
    inTransaction: (fn) =>
      txPort.run((tx) => fn(tx as unknown as ClientSession)),
  };
}

describePostgres(
  'PostgresRewardKeyReleaseAdapter port contract on PostgreSQL',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let brokenSchema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('rkrport');
      brokenSchema = await server.createSchema('broken');
      pool = server.newPool();
      await applyAllMigrations(pool, schema);
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${REFUSALS_TABLE} AS
       SELECT (1 / 0)::text AS id,
              ''::text AS idempotency_key,
              ''::text AS user_id,
              ''::text AS actor_id,
              ''::text AS actor_label,
              ''::text AS code,
              ''::text AS source,
              now() AS created_at
       WHERE (1 / 0) = 0`,
      );
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${RELEASES_TABLE} AS
       SELECT (1 / 0)::text AS id,
              ''::text AS idempotency_key
       WHERE (1 / 0) = 0`,
      );
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeRewardKeyReleasePortContract('PostgreSQL', () =>
      harness(pool, schema, brokenSchema),
    );

    it('refuses a schema name that is not lowercase letters, digits and _', () => {
      const client = {} as PgPoolConnection;
      expect(
        () => new PostgresRewardKeyReleaseAdapter(client, 'a"; DROP'),
      ).toThrow(/schema name/);
    });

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

      describeRewardKeyReleasePortContract(`PostgreSQL, ${ZONE}`, () =>
        harness(zonePool, schema, brokenSchema),
      );
    });
  },
);
