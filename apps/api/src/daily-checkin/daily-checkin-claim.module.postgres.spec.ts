import { readFileSync } from 'node:fs';
import tls from 'node:tls';

import { getModelToken } from '@nestjs/mongoose';
import type { TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { AnalyticsService } from 'src/analytics/analytics.service';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { generatePrismaClient } from 'src/data-access/postgres/generate-prisma-client';
import { createPostgresPool } from 'src/data-access/postgres/postgres-pool';
import {
  PostgresTransactionAdapter,
  postgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { compileTransactionModules } from 'src/data-access/transaction-store.testing';
import { PointPort } from 'src/point/point.port';
import { PointPostgresAdapter } from 'src/point/point.postgres.adapter';
import {
  postgresTestSkipReason,
  startLocalServer,
  type LocalServer,
} from 'src/test-support/local-postgres';
import { User } from 'src/user/schemas/user.schema';

import { DailyCheckinModule } from './daily-checkin.module';
import { DailyCheckinPort } from './daily-checkin.port';
import { DailyCheckinPostgresAdapter } from './daily-checkin.postgres.adapter';
import { DailyCheckinService } from './daily-checkin.service';
import {
  APPROVED_POINTS,
  bangkokNoon,
  enableDailyRewards,
  restoreEnv as restoreDailyRewardsEnv,
  snapshotEnv as snapshotDailyRewardsEnv,
  type EnvSnapshot as DailyRewardsEnv,
} from './testing/daily-checkin-mongo-harness';
import { expectOneGrantPerDay } from './testing/daily-checkin-postgres-harness';

/**
 * #6529 Part 4, pass condition 2: with `DATA_STORE=postgres`, the claim
 * module built by Nest (not by hand) writes its check-in row, its Point row
 * and its first-claim fence on PostgreSQL, in the one transaction.
 *
 * The module runs as the API would: `DataAccessModule` builds the pool from
 * `POSTGRES_URL` through `createPostgresPool` (the production pool, 20
 * connections, as the preview trial plans), and the three ports come from
 * the module's own providers. The throwaway server's certificate is trusted
 * by wrapping `tls.connect`, as `transaction.contract.production-pool.postgres.spec.ts`
 * does, because `NODE_EXTRA_CA_CERTS` is read at process start.
 *
 * Stood in: the MongoDB models (the claim reads only `User`, before its
 * transaction, to refuse a deleted member; that read is a small fake here)
 * and analytics. The real `User` read on MongoDB is covered by
 * `daily-checkin-claim.postgres.spec.ts`, which builds the service by hand.
 *
 * Only the local throwaway server: the module's adapters use the
 * connection's default schema, so the migrations are applied to `public` of
 * a database that is deleted afterwards. `POSTGRES_TEST_URL` is refused.
 */
function skipReason(): string | null {
  if ((process.env.POSTGRES_TEST_URL ?? '') !== '') {
    return 'POSTGRES_TEST_URL is set: this spec runs only on the throwaway local server, because it writes the public schema';
  }
  return postgresTestSkipReason();
}

const reason = skipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && reason !== null) {
  throw new Error(reason);
}
const describeLive = reason === null ? describe : describe.skip;
if (reason !== null) {
  console.warn(`[check-in claim through the module] skipped: ${reason}`);
}

const STORE_ENV = [
  // The ad boost reads its models only when this is '1'.
  'REWARDED_ADS_DOUBLE_ENABLED',
  'DATA_STORE',
  'POSTGRES_URL',
  'POSTGRES_POOL_SIZE',
  'POSTGRES_PRODUCTION_ENABLED',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_ENV',
  'RAILWAY_ENVIRONMENT_NAME',
  'PGOPTIONS',
  'PGREPLICATION',
  'PGBINARY',
  'PGCLIENT_ENCODING',
  'PGSSLNEGOTIATION',
] as const;

const MIGRATIONS = [
  '0002_daily_checkins.sql',
  '0003_points.sql',
  '0004_daily_checkin_first_claim_fences.sql',
];
/** The preview trial's pool (Fronk, 17 Nov). */
const POOL_SIZE = 20;
const DAY = '2026-09-01';
/**
 * Claims started together for one member and day: twice the pool. A claim
 * holds one connection for its transaction, so a burst larger than the pool is
 * what shows a row read made without `tx` inside it: that read asks the pool
 * for a second connection while every connection is held by a transaction
 * doing the same. At 10 claims on a pool of 20 such a read passed; at 40,
 * 195 of 200 claims were refused (`55P03`, #6743 review, #6744).
 */
const CLAIMS = POOL_SIZE * 2;
/** Bursts, each for a new member. */
const ROUNDS = 20;

type ClaimResponse = Awaited<ReturnType<DailyCheckinService['claim']>>;

/** The rows of one member and day, read in one statement. */
type DayRows = {
  checkins: number;
  points: number;
  keyed_points: number;
  fence_claims: number | null;
  checkin_tx: string | null;
  point_tx: string | null;
  fence_tx: string | null;
  point: number | null;
  action: string | null;
  type: string | null;
  conversion_id: number | null;
  checkin_key: string | null;
};

function postgresUrl(server: LocalServer): string {
  const parsed = new URL(server.url);
  const url = new URL('postgres://localhost/db');
  url.hostname = parsed.hostname;
  url.port = parsed.port;
  url.username = parsed.username;
  url.password = parsed.password;
  url.pathname = parsed.pathname;
  url.searchParams.set('sslmode', 'verify-full');
  return url.href;
}

function trustCertificate(ca: Buffer): () => void {
  const tlsModule = tls as unknown as {
    connect: (...args: unknown[]) => unknown;
  };
  const original = tlsModule.connect;
  tlsModule.connect = (options: unknown, ...rest: unknown[]) => {
    if (
      typeof options === 'object' &&
      options !== null &&
      !Array.isArray(options)
    ) {
      (options as { ca?: Buffer }).ca = ca;
    }
    return original(options, ...rest);
  };
  return () => {
    tlsModule.connect = original;
  };
}

function ledgerKey(member: string): string {
  return `daily_checkin:${member}:${DAY}`;
}

function reasonText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : 'unknown';
}

describeLive(
  'the check-in claim through its module on PostgreSQL (#6529 Part 4)',
  () => {
    jest.setTimeout(180_000);

    let server: LocalServer | undefined;
    let restoreTrust: (() => void) | undefined;
    let reads: Pool | undefined;
    let moduleRef: TestingModule | undefined;
    let service: DailyCheckinService;
    let savedStore: Record<string, string | undefined>;
    let savedRewards: DailyRewardsEnv;
    const members = new Set<string>();

    /** The `User` read the claim makes before its transaction. */
    const userModel = {
      findById: (id: Types.ObjectId) => ({
        lean: () => ({
          exec: async () =>
            members.has(id.toHexString()) ? { _id: id } : null,
        }),
      }),
    };

    function newMember(): string {
      const member = new Types.ObjectId().toHexString();
      members.add(member);
      return member;
    }

    async function dayRows(member: string): Promise<DayRows> {
      const result = await reads!.query(
        `SELECT
         (SELECT count(*)::int FROM daily_checkins
           WHERE user_id = $1 AND day_key = $2) AS checkins,
         (SELECT count(*)::int FROM points WHERE user_id = $1) AS points,
         (SELECT count(*)::int FROM points
           WHERE idempotency_key = $3) AS keyed_points,
         (SELECT claims FROM daily_checkin_first_claim_fences
           WHERE user_id = $1) AS fence_claims,
         (SELECT xmin::text FROM daily_checkins
           WHERE user_id = $1 AND day_key = $2) AS checkin_tx,
         (SELECT xmin::text FROM points
           WHERE idempotency_key = $3) AS point_tx,
         (SELECT xmin::text FROM daily_checkin_first_claim_fences
           WHERE user_id = $1) AS fence_tx,
         (SELECT point FROM points WHERE idempotency_key = $3) AS point,
         (SELECT action FROM points WHERE idempotency_key = $3) AS action,
         (SELECT type FROM points WHERE idempotency_key = $3) AS type,
         (SELECT conversion_id FROM points
           WHERE idempotency_key = $3) AS conversion_id,
         (SELECT point_idempotency_key FROM daily_checkins
           WHERE user_id = $1 AND day_key = $2) AS checkin_key`,
        [member, DAY, ledgerKey(member)],
      );
      return result.rows[0] as DayRows;
    }

    beforeAll(async () => {
      savedStore = Object.fromEntries(
        STORE_ENV.map((key) => [key, process.env[key]]),
      );
      savedRewards = snapshotDailyRewardsEnv();
      generatePrismaClient();
      server = await startLocalServer(
        process.env.PG18_BIN ?? '/opt/homebrew/opt/postgresql@18/bin',
      );
      const certificate = new URL(server.url).searchParams.get('sslrootcert');
      if (certificate === null) {
        throw new Error('the throwaway server has no certificate');
      }
      restoreTrust = trustCertificate(readFileSync(certificate));

      for (const key of STORE_ENV) delete process.env[key];
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = postgresUrl(server);
      process.env.POSTGRES_POOL_SIZE = String(POOL_SIZE);
      process.env.NODE_ENV = 'test';
      enableDailyRewards();

      reads = createPostgresPool({
        DATA_STORE: 'postgres',
        POSTGRES_URL: process.env.POSTGRES_URL,
        POSTGRES_POOL_SIZE: '1',
        NODE_ENV: 'test',
      }) as Pool;
      for (const file of MIGRATIONS) {
        await applyMigrationFile(reads, file, 'public');
      }
      // The adapters name no schema: the tables must be where an unqualified
      // name resolves on a connection of the API's pool.
      const schema = await reads.query('SELECT current_schema() AS name');
      expect(schema.rows[0]).toEqual({ name: 'public' });

      moduleRef = await compileTransactionModules(
        (builder) =>
          builder
            .overrideProvider(getModelToken(User.name))
            .useValue(userModel)
            .overrideProvider(AnalyticsService)
            .useValue({ capture: async () => undefined }),
        [DailyCheckinModule],
      );
      service = moduleRef.select(DailyCheckinModule).get(DailyCheckinService);
    });

    afterAll(async () => {
      await moduleRef?.close().catch(() => undefined);
      await reads?.end().catch(() => undefined);
      restoreTrust?.();
      await server?.stop();
      for (const key of STORE_ENV) {
        const value = savedStore?.[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      if (savedRewards) restoreDailyRewardsEnv(savedRewards);
    });

    it('boots the three ports on Postgres: one pool, and the row adapters on the client the transaction runs on', async () => {
      const mod = moduleRef!.select(DailyCheckinModule);
      const pool = mod.get<Pool>(POSTGRES_POOL);
      const checkins = mod.get(DailyCheckinPort);
      const points = mod.get(PointPort);
      const transactions = mod.get(TransactionPort);
      expect(checkins).toBeInstanceOf(DailyCheckinPostgresAdapter);
      expect(points).toBeInstanceOf(PointPostgresAdapter);
      expect(transactions).toBeInstanceOf(PostgresTransactionAdapter);
      const client = await postgresTransactionClient.open(pool);
      const same = {
        checkinsOnTheClient:
          (checkins as unknown as { prisma: unknown }).prisma === client,
        pointsOnTheClient:
          (points as unknown as { prisma: unknown }).prisma === client,
        transactionsOnThePool:
          (transactions as unknown as { pool: unknown }).pool === pool,
      };
      expect(same).toEqual({
        checkinsOnTheClient: true,
        pointsOnTheClient: true,
        transactionsOnThePool: true,
      });
    });

    it(`${CLAIMS} claims at once for one member and day write one check-in row and one Point, in one transaction (${ROUNDS} rounds)`, async () => {
      const now = bangkokNoon(DAY);
      // The burst has to be larger than the pool the module really built, or
      // a second connection taken inside a claim's transaction is never missed.
      const { max } = moduleRef!
        .select(DailyCheckinModule)
        .get<Pool>(POSTGRES_POOL).options;
      expect({
        poolSize: max,
        burstLargerThanPool: CLAIMS > (max ?? 0),
      }).toEqual({ poolSize: POOL_SIZE, burstLargerThanPool: true });
      // Each transaction run that plans a member's first claim writes the
      // fence once. More fence writes than grants means claims met inside
      // their transactions (the losers ran again), not only as replays.
      const fences = jest.spyOn(
        DailyCheckinPostgresAdapter.prototype,
        'fenceFirstClaim',
      );
      for (let round = 0; round < ROUNDS; round += 1) {
        const member = newMember();
        // Every claim starts before any is awaited.
        const started: Promise<ClaimResponse>[] = [];
        for (let i = 0; i < CLAIMS; i += 1) {
          started.push(service.claim(member, now));
        }
        const settled = await Promise.allSettled(started);
        const refused = settled
          .filter((s): s is PromiseRejectedResult => s.status === 'rejected')
          .map((s) => reasonText(s.reason));
        expect({ round, refused }).toEqual({ round, refused: [] });
        const responses = settled.map(
          (s) => (s as PromiseFulfilledResult<ClaimResponse>).value,
        );
        expectOneGrantPerDay(responses, [DAY]);

        const rows = await dayRows(member);
        expect({ round, ...rows }).toEqual({
          round,
          checkins: 1,
          points: 1,
          keyed_points: 1,
          fence_claims: 1,
          checkin_tx: expect.any(String),
          point_tx: rows.checkin_tx,
          fence_tx: rows.checkin_tx,
          point: APPROVED_POINTS[0],
          action: 'daily_checkin',
          type: 'add',
          conversion_id: 0,
          checkin_key: ledgerKey(member),
        });
      }
      const fenceWrites = fences.mock.calls.length;
      fences.mockRestore();
      expect({
        grants: ROUNDS,
        fenceWritesAboveGrants: fenceWrites > ROUNDS,
      }).toEqual({ grants: ROUNDS, fenceWritesAboveGrants: true });
    });

    it('a check-in insert that fails after the Point write leaves no Point and no fence, and the next claim grants once', async () => {
      const member = newMember();
      const now = bangkokNoon(DAY);
      // The check-in row is the claim's last write, after the fence and the
      // Point. A trigger refuses it for this member only.
      await reads!.query(
        'CREATE TABLE refused_checkin_members (user_id text PRIMARY KEY)',
      );
      await reads!.query(
        `CREATE FUNCTION refuse_checkin_member() RETURNS trigger
         LANGUAGE plpgsql AS $$
         BEGIN
           IF EXISTS (SELECT 1 FROM refused_checkin_members
                      WHERE user_id = NEW.user_id) THEN
             RAISE EXCEPTION 'planned check-in failure';
           END IF;
           RETURN NEW;
         END $$`,
      );
      await reads!.query(
        `CREATE TRIGGER refuse_checkin_member BEFORE INSERT ON daily_checkins
         FOR EACH ROW EXECUTE FUNCTION refuse_checkin_member()`,
      );
      await reads!.query(
        'INSERT INTO refused_checkin_members (user_id) VALUES ($1)',
        [member],
      );
      try {
        await expect(service.claim(member, now)).rejects.toBeDefined();
        const refused = await dayRows(member);
        expect(refused).toMatchObject({
          checkins: 0,
          points: 0,
          keyed_points: 0,
          fence_claims: null,
        });
      } finally {
        await reads!.query(
          'DROP TRIGGER IF EXISTS refuse_checkin_member ON daily_checkins',
        );
        await reads!.query('DROP FUNCTION IF EXISTS refuse_checkin_member()');
        await reads!.query('DROP TABLE IF EXISTS refused_checkin_members');
      }

      const granted = await service.claim(member, now);
      expect(granted.replayed).toBe(false);
      const rows = await dayRows(member);
      expect(rows).toMatchObject({
        checkins: 1,
        points: 1,
        keyed_points: 1,
        fence_claims: 1,
        point_tx: rows.checkin_tx,
        fence_tx: rows.checkin_tx,
      });
    });
  },
);
