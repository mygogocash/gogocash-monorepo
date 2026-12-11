import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeRewardedAdPermitPortContract,
  type RewardedAdPermitContractHarness,
} from './rewarded-ad-permit.port.contract';
import { PostgresRewardedAdPermitAdapter } from './rewarded-ad-permit.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[rewarded-ad-permit postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function toObjectIdHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value);
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): RewardedAdPermitContractHarness {
  return {
    port: () => new PostgresRewardedAdPermitAdapter(pool, schema),
    brokenPort: () => new PostgresRewardedAdPermitAdapter(pool, brokenSchema),
    async reset() {
      await pool.query(
        `TRUNCATE TABLE "${schema}".rewarded_ad_permits RESTART IDENTITY`,
      );
    },
    async stored() {
      const res = await pool.query<{
        permit_id: string;
        user_id: string;
        placement_id: string;
        status: string;
        day_key: string;
        expires_at: Date;
        ssv_transaction_id: string | null;
        point_idempotency_key: string | null;
        grant_source: string | null;
        grant_key: string | null;
        reward_points: string | null;
        points_settled_at: Date | null;
      }>(
        `SELECT permit_id, user_id, placement_id, status, day_key, expires_at,
                ssv_transaction_id, point_idempotency_key, grant_source,
                grant_key, reward_points, points_settled_at
         FROM "${schema}".rewarded_ad_permits
         ORDER BY seq ASC`,
      );
      return res.rows.map((row) => {
        const out: Record<string, unknown> = {
          permit_id: row.permit_id,
          user_id: new Types.ObjectId(row.user_id),
          placement_id: row.placement_id,
          status: row.status,
          day_key: row.day_key,
          expires_at: row.expires_at,
        };
        if (row.ssv_transaction_id !== null) {
          out.ssv_transaction_id = row.ssv_transaction_id;
        }
        if (row.point_idempotency_key !== null) {
          out.point_idempotency_key = row.point_idempotency_key;
        }
        if (row.grant_source !== null) {
          out.grant_source = row.grant_source;
        }
        if (row.grant_key !== null) {
          out.grant_key = row.grant_key;
        }
        if (row.reward_points !== null) {
          out.reward_points = Number(row.reward_points);
        }
        if (row.points_settled_at !== null) {
          out.points_settled_at = row.points_settled_at;
        }
        return out;
      });
    },
    async store(...permits) {
      for (const permit of permits) {
        const createdAt =
          permit.createdAt instanceof Date ? permit.createdAt : null;
        const updatedAt =
          permit.updatedAt instanceof Date ? permit.updatedAt : createdAt;
        await pool.query(
          `INSERT INTO "${schema}".rewarded_ad_permits (
             id, permit_id, user_id, placement_id, status, day_key, expires_at,
             ssv_transaction_id, point_idempotency_key, grant_source,
             grant_key, reward_points, points_settled_at, created_at,
             updated_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
           )`,
          [
            new Types.ObjectId().toHexString(),
            permit.permit_id,
            toObjectIdHex(permit.user_id),
            permit.placement_id,
            permit.status,
            permit.day_key,
            permit.expires_at,
            permit.ssv_transaction_id ?? null,
            permit.point_idempotency_key ?? null,
            permit.grant_source ?? null,
            permit.grant_key ?? null,
            permit.reward_points !== undefined
              ? String(permit.reward_points)
              : null,
            permit.points_settled_at instanceof Date
              ? permit.points_settled_at
              : null,
            createdAt,
            updatedAt,
          ],
        );
      }
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  await pool.query(
    `CREATE OR REPLACE VIEW "${brokenSchema}".rewarded_ad_permits AS
     SELECT * FROM "${schema}".rewarded_ad_permits WHERE 1 / 0 = 0
     WITH LOCAL CHECK OPTION`,
  );
}

describePostgres('PostgresRewardedAdPermitAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('rewardedadpermits');
    brokenSchema = await server.createSchema('rewardedadpermitsbroken');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeRewardedAdPermitPortContract('PostgreSQL 19', () =>
    createHarness(pool, schema, brokenSchema),
  );

  describeZones(`non-UTC TimeZone (${ZONE})`, () => {
    let zonedPool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonedPool = server.newPool(2);
      const { rows } = await zonedPool.query<{ TimeZone: string }>(
        'SHOW TimeZone',
      );
      expect(rows[0]?.TimeZone).toBe(ZONE);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeRewardedAdPermitPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(zonedPool, schema, brokenSchema),
    );
  });
});
