import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  type PgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeRewardedAdPermitPortContract,
  describeRewardedAdPermitTransactionContract,
  inTransactionOf,
  type RewardedAdPermitContractHarness,
  type RewardedAdPermitTransactionHarness,
} from './rewarded-ad-permit.port.contract';
import {
  UNSETTLED_READ_MAX_MS,
  type UnsettledCursor,
} from './rewarded-ad-permit.port';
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
        points_settled_reason: string | null;
      }>(
        `SELECT permit_id, user_id, placement_id, status, day_key, expires_at,
                ssv_transaction_id, point_idempotency_key, grant_source,
                grant_key, reward_points, points_settled_at,
                points_settled_reason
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
        if (row.points_settled_reason !== null) {
          out.points_settled_reason = row.points_settled_reason;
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
             grant_key, reward_points, points_settled_at,
             points_settled_reason, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
             $16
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
            typeof permit.points_settled_reason === 'string'
              ? permit.points_settled_reason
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

  describeRewardedAdPermitTransactionContract(
    'PostgreSQL 19',
    (): RewardedAdPermitTransactionHarness => ({
      ...createHarness(pool, schema, brokenSchema),
      inTransaction: (work, outcome) =>
        inTransactionOf(new DirectPgTransactionAdapter(pool), work, outcome),
    }),
  );

  // C1 ships in either order with migration 0067: until it is applied, the
  // SSV callback still issues, reads and consumes permits (its settle mark
  // fails and is only logged), and only the settlement sweep's read fails.
  describe('before migration 0067 adds the settle columns', () => {
    let pre0067: string;

    beforeAll(async () => {
      pre0067 = await server.createSchema('rewardedadpermitspre0067');
      await applyAllMigrations(pool, pre0067);
      await pool.query(
        `ALTER TABLE "${pre0067}".rewarded_ad_permits
           DROP COLUMN points_settled_at,
           DROP COLUMN points_settled_reason`,
      );
    });

    it('serves every method but the settle pair, the SSV callback reads and consumes and the status read included', async () => {
      const port = new PostgresRewardedAdPermitAdapter(pool, pre0067);
      const member = new Types.ObjectId('6550cc000000000000000001');
      const now = new Date('2026-11-15T05:00:00.000Z');
      const day = '2026-11-15';
      const expiresAt = new Date(now.getTime() + 15 * 60_000);
      const grant = `daily_checkin:${member.toHexString()}:${day}`;

      await expect(
        port.issue({
          permit_id: 'daily',
          user_id: member,
          placement_id: 'daily_bonus',
          status: 'issued',
          day_key: day,
          expires_at: expiresAt,
        }),
      ).resolves.toBe('issued');
      await expect(port.findOutstanding(member, now)).resolves.toEqual(
        expect.objectContaining({ permit_id: 'daily' }),
      );
      await expect(
        port.consumeDailyBonus('daily', now, {
          ssvTransactionId: 'tx-1',
          pointIdempotencyKey: 'ssv:tx-1',
          rewardPoints: 1,
        }),
      ).resolves.toEqual(
        expect.objectContaining({ status: 'consumed', reward_points: 1 }),
      );
      await expect(port.findByPermitId('daily')).resolves.toEqual(
        expect.objectContaining({ status: 'consumed' }),
      );
      // No settle mark can be stored yet, so every consumed permit counts as
      // granted, as before #9095, and no permit holds a refusal.
      await expect(port.findLastGranted(member)).resolves.toEqual(
        expect.objectContaining({ permit_id: 'daily' }),
      );
      await expect(port.findSettledReason('daily')).resolves.toBeNull();
      // No column to hold a mark: the locked points write writes none here
      // (#9095 follow-up).
      await expect(port.findSettleMark('daily', null)).resolves.toEqual({
        reason: null,
        markable: false,
      });
      await expect(port.countConsumedOnDay(member, day)).resolves.toBe(1);

      await expect(
        port.issue({
          permit_id: 'double',
          user_id: member,
          placement_id: 'double_reward',
          status: 'issued',
          day_key: day,
          expires_at: expiresAt,
          grant_source: 'daily_checkin',
          grant_key: grant,
          reward_points: 10,
        }),
      ).resolves.toBe('issued');
      await expect(
        port.consumeDouble('double', now, {
          ssvTransactionId: 'tx-2',
          pointIdempotencyKey: `ad_double:v1:${grant}`,
          rewardPoints: 10,
        }),
      ).resolves.toEqual(expect.objectContaining({ outcome: 'consumed' }));
      await expect(port.isGrantConsumed(grant)).resolves.toBe(true);
      await expect(port.expire('none')).resolves.toBeUndefined();
      await expect(port.expireStale(member, now)).resolves.toBeUndefined();

      // 42703: undefined_column (driver errors carry the code, not the text).
      const undefinedColumn = { code: '42703' };
      await expect(
        port.markSettled('daily', now, null, null),
      ).rejects.toMatchObject(undefinedColumn);
      await expect(
        port.markSettled('daily', now, 'member_merged', null),
      ).rejects.toMatchObject(undefinedColumn);
      await expect(
        port.findUnsettled({ updatedAt: new Date(0), permitId: '' }, now, 10),
      ).rejects.toMatchObject(undefinedColumn);
    });
  });

  // The consume writes updated_at = now(), which keeps microseconds; a Date
  // keeps milliseconds. The sweep's cursor must still never read a permit
  // twice or skip one.
  describe('consume times with microseconds', () => {
    let micros: string;

    beforeAll(async () => {
      micros = await server.createSchema('rewardedadpermitsmicros');
      await applyAllMigrations(pool, micros);
    });

    it('findUnsettled resumes after the stored time of the cursor permit, so a page boundary inside one millisecond never repeats or skips a permit', async () => {
      const member = new Types.ObjectId('6550cc000000000000000002');
      // All inside one millisecond: stored-time order p-c, p-a, p-d, p-b
      // (p-a and p-d share their microsecond, so permit_id orders them).
      const consumed: Array<[string, string]> = [
        ['p-a', '04:30:00.000400'],
        ['p-b', '04:30:00.000700'],
        ['p-c', '04:30:00.000100'],
        ['p-d', '04:30:00.000400'],
      ];
      for (const [permitId, time] of consumed) {
        await pool.query(
          `INSERT INTO "${micros}".rewarded_ad_permits (
             id, permit_id, user_id, placement_id, status, day_key,
             expires_at, ssv_transaction_id, point_idempotency_key,
             created_at, updated_at
           ) VALUES (
             $1, $2, $3, 'daily_bonus', 'consumed', '2026-11-15',
             '2026-11-15T04:45:00Z'::timestamptz, $4, $5,
             $6::timestamptz, $6::timestamptz
           )`,
          [
            new Types.ObjectId().toHexString(),
            permitId,
            member.toHexString(),
            `tx-${permitId}`,
            `ssv:tx-${permitId}`,
            `2026-11-15T${time}Z`,
          ],
        );
      }
      const port = new PostgresRewardedAdPermitAdapter(pool, micros);
      const before = new Date('2026-11-15T04:50:00.000Z');

      for (const limit of [1, 2, 3]) {
        const seen: string[] = [];
        let cursor: UnsettledCursor = { updatedAt: new Date(0), permitId: '' };
        for (let page = 0; page < 10; page += 1) {
          const rows = await port.findUnsettled(cursor, before, limit);
          seen.push(...rows.map((row) => row.permit_id));
          const last = rows[rows.length - 1];
          if (rows.length < limit || !(last?.updatedAt instanceof Date)) break;
          cursor = { updatedAt: last.updatedAt, permitId: last.permit_id };
        }
        expect({ limit, seen }).toEqual({
          limit,
          seen: ['p-c', 'p-a', 'p-d', 'p-b'],
        });
      }
    });
  });

  describe('the settlement sweep read (#9046 review)', () => {
    it('runs under a statement timeout of UNSETTLED_READ_MAX_MS, in a transaction of its own', async () => {
      const port = new PostgresRewardedAdPermitAdapter(pool, schema);
      const db = (port as unknown as { db: PgPoolExecutor }).db;
      const bounded = jest.spyOn(db, 'runWithStatementTimeout');

      await expect(
        port.findUnsettled(
          { updatedAt: new Date(0), permitId: '' },
          new Date(),
          10,
        ),
      ).resolves.toEqual(expect.any(Array));
      expect(bounded).toHaveBeenCalledTimes(1);
      expect(bounded).toHaveBeenCalledWith(
        `${UNSETTLED_READ_MAX_MS}ms`,
        expect.any(Function),
      );
    });
  });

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
