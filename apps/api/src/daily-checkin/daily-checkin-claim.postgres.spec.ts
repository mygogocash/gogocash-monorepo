import {
  ConflictException,
  HttpException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import mongoose, { type Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MAX_ATTEMPTS,
  TRANSACTION_MAX_WAIT_MS,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
} from 'src/test-support/local-postgres';

import {
  DailyCheckinPort,
  type NewDailyCheckin,
  type StoredDailyCheckin,
} from './daily-checkin.port';
import {
  APPROVED_POINTS,
  APPROVED_SCHEDULE_VERSION,
  NO_COUPON,
  addDays,
  bangkokMidnight,
  bangkokNoon,
  connectReplicaSet,
  enableDailyRewards,
  makeHarness,
  restoreEnv,
  settleAll,
  snapshotEnv,
  timeBudget,
  type EnvSnapshot,
  type Harness,
} from './testing/daily-checkin-mongo-harness';
import { splitPoolWaitRefusals } from './testing/daily-checkin-pool-wait';
import {
  Barrier,
  BarrierCheckins,
} from './testing/daily-checkin-mongo-barrier';
import {
  buildClaimSide,
  buildContendedSide,
  contentionSize,
  expectOneGrantPerDay,
  expectSuperseded,
  samplePressure,
  sqlCheckins,
  sqlCounts,
  sqlFenceClaims,
  sqlPoints,
  sqlSeedRun,
  startPostgresSide,
  summariseRuns,
  tracePool,
  type ClaimSide,
  type ContendedSide,
  type ContentionSize,
  type PoolPressure,
  type PoolTrace,
  type PostgresSide,
} from './testing/daily-checkin-postgres-harness';

/**
 * #6602 Part 5: the daily check-in CLAIM, the real `DailyCheckinService`,
 * unchanged, with its transaction port, its check-in rows port and its Point
 * port on PostgreSQL. This file mirrors `daily-checkin-claim.mongo.spec.ts`
 * and `daily-checkin-claim-rollback.mongo.spec.ts` scenario by scenario, and
 * asserts the service's response AND the rows, by direct SQL.
 *
 * The `User` read. The service reads the member through
 * `DailyCheckinMemberPort` (#6403 Part 8r) once, in `claim`, BEFORE
 * `TransactionPort.run` (`requireExistingMember`), and in `buildStatus`. It
 * never passes a transaction token to it, so nothing of the service needs a
 * MongoDB session. The spec therefore runs that port's MongoDB adapter on the
 * real Mongoose `User` model on the real test MongoDB (the Mongo harness's),
 * and only the three claim ports are swapped. The member port has no
 * PostgreSQL adapter yet: the users stay on MongoDB.
 *
 * Needs a real MongoDB (for that model) and the throwaway PostgreSQL; either
 * one missing skips the file:
 * `npm run test:mongo -w gogocash-api -- src/daily-checkin/daily-checkin-claim.postgres.spec.ts`.
 *
 * The pool. One `pg` pool of POOL_MAX connections serves the transactions and
 * the non-transaction reads of 200 claims. A claim holds a connection only
 * inside `run`, and nothing in `run` asks the pool for a second one, so a
 * full pool cannot deadlock; claims wait on the pool, and the ones inside
 * wait on a row or index lock the winner holds.
 *
 * What the 200-parallel tests prove, and what they do not. With a pool of 10,
 * at most 10 transactions overlap (measured: the winner and 9 that end on the
 * duplicate key); the other claims open a transaction after the winner has
 * committed, read its row inside it, and return without writing. That is
 * real, but it is not 200-way contention. The `TRUE CONTENTION` tests below
 * force it: a barrier on the in-transaction read holds N transactions open,
 * all having read, before any of them writes.
 *
 * The MongoDB scenarios (the two claim specs, 26 in all) and their mirrors
 * here, by name:
 *   parallel: 200 claims one member (same name), 200 members (same), 40 x 5
 *     interleaved (same);
 *   Day 7: 200 parallel Day-7 claims (same, with coupon_id asserted absent
 *     from the row, as MongoDB does), two full cycles (same);
 *   streak rules: Day 1..7 / cycle_complete / missed day (same);
 *   Bangkok boundary: 23:59:59.999 and 00:00:00.000 (same), two claims racing
 *     across midnight in both send orders (same, 2), a day-D claim after D+1
 *     (same), a day-D claim that committed first (same, by `afterRun` instead
 *     of a hook on the Mongo session end);
 *   first-ever claims across midnight (same; plus a forced KNOWN RESIDUAL);
 *   failure injection: Point insert fails after the fence (same), check-in
 *     insert fails last (same), a WriteConflict is retried (mirrored by an
 *     injected 40001), a Point row with another effect (same, from the
 *     rollback spec), a failure after both writes (same, from the rollback
 *     spec);
 *   kill switch 404 (same) and 7 schedules answering 503 (same, 7);
 *   storage readiness: REPLACED. MongoDB races 50 first claims on a fresh
 *     database and asserts the service BUILT the unique index. On PostgreSQL
 *     the service builds nothing (the table is a migration, and
 *     `ensureStorage` only checks the catalog), so the honest equivalent is
 *     50 first claims racing on a freshly migrated schema: one grant, and the
 *     constraint and the Point index present. The fail-closed behaviour of a
 *     schema with no migration (42P01) is pinned beside it.
 * Extra here: the first claim and its replay, and the barrier tests.
 */
externalPostgresConfigured();

const mongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);

function skipReason(): string | null {
  if (!mongoUri) {
    return 'no real MongoDB: QA_LOCAL_MONGO_URI is not a loopback URI (use npm run test:mongo)';
  }
  const postgres = postgresTestSkipReason();
  return postgres === null ? null : `no PostgreSQL: ${postgres}`;
}

const reason = skipReason();
const suite = reason === null ? describe : describe.skip;
if (reason !== null) {
  console.warn(`[daily check-in claim postgres spec] skipped: ${reason}`);
}

const PARALLEL = 200;
const BASE_DAY = '2026-09-01';
/** Connections of the one test pool. 10, far below the 200 claims. */
const POOL_MAX = 10;

/** The check-in rows port holding every in-transaction read for `ms`. */
class HoldCheckins extends DailyCheckinPort {
  constructor(
    private readonly inner: DailyCheckinPort,
    private readonly ms: number,
  ) {
    super();
  }
  async findRecentForMember(
    userId: Types.ObjectId,
    options: { limit: number; throughDay?: string },
    tx?: TransactionToken,
  ): Promise<StoredDailyCheckin[]> {
    const rows = await this.inner.findRecentForMember(userId, options, tx);
    if (tx) await new Promise((resolve) => setTimeout(resolve, this.ms));
    return rows;
  }
  insert(row: NewDailyCheckin, tx: TransactionToken) {
    return this.inner.insert(row, tx);
  }
  recordSuccessor(id: Types.ObjectId, next: string, tx: TransactionToken) {
    return this.inner.recordSuccessor(id, next, tx);
  }
  fenceFirstClaim(userId: Types.ObjectId, tx: TransactionToken) {
    return this.inner.fenceFirstClaim(userId, tx);
  }
  listForMember(userId: Types.ObjectId) {
    return this.inner.listForMember(userId);
  }
  deleteForMember(userId: Types.ObjectId) {
    return this.inner.deleteForMember(userId);
  }
  ensureStorage() {
    return this.inner.ensureStorage();
  }
}

type DailyResponse = Awaited<ReturnType<ClaimSide['service']['claim']>>;
type Burst = { fulfilled: DailyResponse[]; rejected: unknown[] };

suite('Daily Rewards claim on PostgreSQL (#6602 Part 5)', () => {
  jest.setTimeout(180_000);

  const database = `daily_checkin_claim_pg_${process.pid}_${Date.now()}`;
  const mongo = mongoUri ? localMongoDatabaseUri(mongoUri, database) : '';
  let connection: mongoose.Connection;
  let h: Harness;
  let side: PostgresSide;
  let pg: ClaimSide;
  let sideTrace: PoolTrace;
  let env: EnvSnapshot;

  beforeAll(async () => {
    env = snapshotEnv();
    connection = await connectReplicaSet(mongo, database);
    h = await makeHarness(connection, 'dc_claim_pg');
    side = await startPostgresSide(POOL_MAX);
    // Counts what the side's connections fail with (by SQLSTATE), for the
    // tests that compare it with the re-runs the transaction adapter made.
    sideTrace = tracePool(side.pool);
    pg = await buildClaimSide(side, h.userModel);
  });

  afterAll(async () => {
    await side?.stop();
    await connection?.dropDatabase();
    await connection?.close();
    restoreEnv(env);
  });

  beforeEach(() => {
    enableDailyRewards();
    pg.capture.mockClear();
    pg.transactions.reset();
  });

  const claim = (userHex: string, now: Date) => pg.service.claim(userHex, now);
  const counts = (userHex: string) => sqlCounts(side, userHex);

  let size: ContentionSize | undefined;
  /** The burst size the server allows, read once (see `contentionSize`). */
  async function contention(): Promise<ContentionSize> {
    size ??= await contentionSize(side);
    return size;
  }

  /**
   * Fires one claim per entry of `nows` for `userHex` on a contended side,
   * with the barrier armed, and checks the barrier did what it is for: every
   * claim was inside a transaction and had read before any of them wrote.
   * A barrier that timed out FAILS here, before any other assertion.
   */
  async function fire(
    claims: ContendedSide,
    userHex: string,
    nows: Date[],
  ): Promise<Burst> {
    claims.barrier.arm();
    const burst = await settleAll(
      nows.map((now) => claims.service.claim(userHex, now)),
    );
    expect({
      timedOut: claims.barrier.timedOut,
      arrivalsAtRelease: claims.barrier.arrivalsAtRelease,
    }).toEqual({ timedOut: false, arrivalsAtRelease: nows.length });
    return burst;
  }

  /** `fn` runs of every `run` since the test began. */
  function attemptStats() {
    const runs = pg.transactions.attemptsPerRun;
    return {
      runs: runs.length,
      fnRuns: runs.reduce((a, b) => a + b, 0),
      maxAttemptsForOneClaim: runs.length ? Math.max(...runs) : 0,
    };
  }

  describe('the first claim and its replay', () => {
    it('a first claim answers Day 1, and leaves exactly one check-in row and one Point row', async () => {
      const userHex = await h.member();
      const now = bangkokNoon(BASE_DAY);

      const response = await claim(userHex, now);

      expect(response.replayed).toBe(false);
      expect(response.granted).toEqual({
        points: 5,
        cycle_day: 1,
        streak_length: 1,
        coupon_issued: false,
      });
      expect(response.day_key).toBe(BASE_DAY);
      expect(response.timezone).toBe('Asia/Bangkok');
      expect(response.next_reset_at).toBe(
        bangkokMidnight(addDays(BASE_DAY, 1)).toISOString(),
      );
      expect(response.schedule_version).toBe(APPROVED_SCHEDULE_VERSION);
      expect(response.boost).toBeNull();
      expect(response.coupon).toEqual(NO_COUPON);
      expect(response.cycle.claimed_today).toBe(true);
      expect(response.cycle.current_day).toBe(1);
      expect(response.cycle.streak_length).toBe(1);

      const rows = await sqlCheckins(side, userHex);
      expect(rows).toEqual([
        {
          user_id: userHex,
          day_key: BASE_DAY,
          cycle_id: BASE_DAY,
          cycle_day: 1,
          streak_length: 1,
          points: 5,
          schedule_version: APPROVED_SCHEDULE_VERSION,
          point_idempotency_key: `daily_checkin:${userHex}:${BASE_DAY}`,
          next_day_key: null,
          created_at: expect.any(Date),
        },
      ]);
      expect(await sqlPoints(side, userHex)).toEqual([
        {
          user_id: userHex,
          user_id_kind: 'objectid',
          referral_id: null,
          point: 5,
          conversion_id: 0,
          type: 'add',
          action: 'daily_checkin',
          idempotency_key: `daily_checkin:${userHex}:${BASE_DAY}`,
          created_at: expect.any(Date),
          updated_at: expect.any(Date),
        },
      ]);
      expect(pg.capture.mock.calls.map(([event]) => event)).toEqual([
        'points_granted',
      ]);
    });

    it('a second claim the same day is replayed: the same grant, no second row, no second Point row, no analytics', async () => {
      const userHex = await h.member();
      const now = bangkokNoon(BASE_DAY);
      const first = await claim(userHex, now);
      pg.capture.mockClear();

      const again = await claim(userHex, now);

      expect(again.replayed).toBe(true);
      expect(again.granted).toEqual(first.granted);
      expect({ ...again, replayed: false }).toEqual(first);
      expect(await counts(userHex)).toEqual({ checkins: 1, points: 1 });
      expect(pg.capture).not.toHaveBeenCalled();
    });
  });

  describe('exactly one grant per member per Bangkok day', () => {
    it(`${PARALLEL} parallel claims for one member and day commit one row, one Point, and answer the same grant`, async () => {
      const userHex = await h.member();
      const now = bangkokNoon(BASE_DAY);
      const stop = samplePressure(side);
      const errorsBefore = { ...sideTrace.errorsByCode };

      const started = performance.now();
      let settled: Burst;
      let pressure: PoolPressure;
      try {
        settled = await settleAll(
          Array.from({ length: PARALLEL }, () => claim(userHex, now)),
        );
      } finally {
        pressure = await stop();
      }
      const wallMs = performance.now() - started;
      const { fulfilled, rejected } = settled;

      expect(rejected).toEqual([]);
      expect(fulfilled).toHaveLength(PARALLEL);
      expect(fulfilled.filter((r) => !r.replayed)).toHaveLength(1);
      const winner = fulfilled.find((r) => !r.replayed) as DailyResponse;
      expect(winner.granted).toEqual({
        points: 5,
        cycle_day: 1,
        streak_length: 1,
        coupon_issued: false,
      });
      expect(winner.day_key).toBe(BASE_DAY);
      expect(winner.boost).toBeNull();
      expect(winner.coupon).toEqual(NO_COUPON);
      // Every response in full: the winner's object, `replayed` the only
      // difference.
      for (const response of fulfilled) {
        expect({ ...response, replayed: false }).toStrictEqual(winner);
      }
      expect(await counts(userHex)).toEqual({ checkins: 1, points: 1 });
      const [point] = await sqlPoints(side, userHex);
      expect(point.point).toBe(5);
      expect(point.action).toBe('daily_checkin');
      expect(
        pg.capture.mock.calls.filter(([event]) => event === 'points_granted'),
      ).toHaveLength(1);

      // What `fn` ran. Every claim here is a member's FIRST claim, so each
      // writes the member's fence row (#6610): two transactions open at the
      // same time conflict on it, the later one fails with 40001, and the
      // transaction adapter re-runs it (its new snapshot holds the winner's
      // row, so `fn` returns without writing). So some calls run `fn` more
      // than once, and each extra run is one 40001 the driver saw. A
      // transaction ends in one of three ways: it commits (exactly one does);
      // it meets the winner's Point key while the winner is still open and
      // ends on the duplicate key (the fence is written before the Point row,
      // so this is now rare or absent); or its own snapshot already holds the
      // winner's row and `fn` returns without writing (a no-op). Duplicates
      // can only be transactions open at the same moment as the winner, so at
      // most POOL_MAX - 1. This test contends POOL_MAX ways, not 200.
      const stats = summariseRuns(pg.transactions);
      const sqlstates = Object.fromEntries(
        Object.entries(sideTrace.errorsByCode)
          .map(([code, n]) => [code, n - (errorsBefore[code] ?? 0)])
          .filter(([, n]) => (n as number) > 0),
      );
      expect(stats.reruns).toBe(
        (sqlstates['40001'] ?? 0) + (sqlstates['40P01'] ?? 0),
      );
      expect(Object.keys(sqlstates).sort()).toEqual(
        Object.keys(sqlstates)
          .filter((code) => code === '40001' || code === '23505')
          .sort(),
      );
      expect(stats.maxAttemptsForOneClaim).toBeLessThan(MAX_ATTEMPTS);
      expect(stats.committed).toBe(1);
      expect(stats.duplicateFirstTry).toBeLessThanOrEqual(POOL_MAX - 1);
      expect(stats.peakInFlight).toBeLessThanOrEqual(POOL_MAX);
      expect(stats.other).toBe(0);
      expect(stats.committed + stats.duplicateFirstTry + stats.noop).toBe(
        stats.runs,
      );
      expect(stats.runs).toBeLessThanOrEqual(PARALLEL);
      const answeredWithoutATransaction = PARALLEL - stats.runs;
      console.log(
        `[claim-pg] 200 parallel, one member (pool ${side.poolMax}, so this is NOT 200-way contention): ${JSON.stringify(
          {
            poolMax: side.poolMax,
            responses: {
              grant: fulfilled.filter((r) => !r.replayed).length,
              replayed: fulfilled.filter((r) => r.replayed).length,
              error: rejected.length,
            },
            rows: await counts(userHex),
            transactionsOpened: stats.runs,
            answeredWithoutATransaction,
            peakTransactionsOpenAtOnce: stats.peakInFlight,
            sqlstates,
            ...stats,
            wallMs: Math.round(wallMs),
            ...pressure,
          },
        )}`,
      );
    });

    /**
     * True contention. N transactions are all open, and have all read the
     * member's rows (none), before any of them writes: a barrier on the
     * in-transaction read. N is the largest the server allows (see
     * `contentionSize`). One member, one day, no earlier row (nothing to
     * fence): every transaction plans Day 1 and writes the Point row first.
     */
    it('N transactions all open and all having read, before any writes, for one member and day: one row, one Point, one grant, and every loser ends on the duplicate key', async () => {
      const size = await contention();
      const userHex = await h.member();
      const now = bangkokNoon(addDays(BASE_DAY, 300));
      const claims = await buildContendedSide(side, h.userModel, size.n);
      let burst: Burst;
      try {
        burst = await fire(claims, userHex, Array(size.n).fill(now));
      } finally {
        await claims.close();
      }

      expect(burst.rejected).toEqual([]);
      expect(burst.fulfilled).toHaveLength(size.n);
      const winner = expectOneGrantPerDay(burst.fulfilled, [
        addDays(BASE_DAY, 300),
      ]).get(addDays(BASE_DAY, 300)) as DailyResponse;
      expect(winner.granted).toEqual({
        points: 5,
        cycle_day: 1,
        streak_length: 1,
        coupon_issued: false,
      });
      expect(winner.boost).toBeNull();
      expect(winner.coupon).toEqual(NO_COUPON);
      expect(await counts(userHex)).toEqual({ checkins: 1, points: 1 });
      expect(
        claims.capture.mock.calls.filter(
          ([event]) => event === 'points_granted',
        ),
      ).toHaveLength(1);

      const stats = summariseRuns(claims.transactions);
      // The barrier held every one of the N claims in a transaction at once.
      expect(stats.runs).toBe(size.n);
      expect(stats.peakInFlight).toBe(size.n);
      // The two paths a loser can take: the duplicate key at its first run,
      // or a re-run after 40001. Together they are every loser.
      expect(stats.committed).toBe(1);
      expect(stats.duplicateFirstTry + stats.rerunCalls).toBe(size.n - 1);
      // The stand-in re-runs only after 40001 or 40P01, and the driver saw
      // exactly that many.
      expect(stats.reruns).toBe(
        (claims.trace.errorsByCode['40001'] ?? 0) +
          (claims.trace.errorsByCode['40P01'] ?? 0),
      );
      expect(stats.fnRuns).toBe(size.n + stats.reruns);
      expect(stats.maxAttemptsForOneClaim).toBeLessThan(MAX_ATTEMPTS);
      expect(stats.other).toBe(0);
      expect(claims.trace.errorsByCode['40P01'] ?? 0).toBe(0);
      console.log(
        `[claim-pg] TRUE CONTENTION same day, one member: ${JSON.stringify({
          n: size.n,
          server: size,
          rows: await counts(userHex),
          grants: 1,
          replays: burst.fulfilled.filter((r) => r.replayed).length,
          errors: burst.rejected.length,
          losersOnDuplicateKey: stats.duplicateFirstTry,
          losersRerunAfter40001: stats.rerunCalls,
          sqlstates: claims.trace.errorsByCode,
          totalFnRuns: stats.fnRuns,
          maxAttemptsForOneClaim: stats.maxAttemptsForOneClaim,
        })}`,
      );
    });

    it(`${PARALLEL} different members claiming at once all commit, inside a 10 s budget`, async () => {
      const members = await Promise.all(
        Array.from({ length: PARALLEL }, () => h.member()),
      );
      const now = bangkokNoon(addDays(BASE_DAY, 1));
      const stop = samplePressure(side);
      const started = performance.now();
      const { fulfilled, rejected } = await settleAll(
        members.map((userHex) => claim(userHex, now)),
      );
      const elapsed = performance.now() - started;
      const pressure = await stop();

      expect(fulfilled.every((r) => !r.replayed)).toBe(true);
      const found = await side.reads.query(
        `SELECT
           (SELECT count(*)::int FROM "${side.schema}".daily_checkins
             WHERE user_id = ANY($1)) AS checkins,
           (SELECT count(*)::int FROM "${side.schema}".points
             WHERE user_id = ANY($1)) AS points`,
        [members],
      );
      if (externalPostgresConfigured()) {
        // A named server has a pool of its own size and a network between:
        // 200 claims at once can be refused for waiting on a connection, which
        // is capacity, not correctness. Each claim either committed or was
        // refused with the pool's wait error; no member got two rows or two
        // grants; the counts add up. The local server keeps the stricter
        // assertion below: every claim commits.
        const { poolWait, other } = splitPoolWaitRefusals(rejected);
        expect(other).toEqual([]);
        expect(fulfilled.length + poolWait.length).toBe(PARALLEL);
        // A run in which every claim was refused would satisfy every count
        // below with zeros and prove nothing.
        expect(fulfilled.length).toBeGreaterThan(0);
        expect(found.rows).toEqual([
          { checkins: fulfilled.length, points: fulfilled.length },
        ]);
        const perMember = await side.reads.query(
          `SELECT count(*)::int AS members,
                  coalesce(max(checkins), 0)::int AS most_checkins,
                  coalesce(max(points), 0)::int AS most_points,
                  count(*) FILTER (WHERE checkins <> points)::int AS unpaired
             FROM (
               SELECT m AS user_id,
                 (SELECT count(*) FROM "${side.schema}".daily_checkins c
                   WHERE c.user_id = m) AS checkins,
                 (SELECT count(*) FROM "${side.schema}".points p
                   WHERE p.user_id = m) AS points
               FROM unnest($1::text[]) AS m
             ) t`,
          [members],
        );
        expect(perMember.rows).toEqual([
          {
            members: PARALLEL,
            most_checkins: fulfilled.length > 0 ? 1 : 0,
            most_points: fulfilled.length > 0 ? 1 : 0,
            unpaired: 0,
          },
        ]);
      } else {
        expect(rejected).toEqual([]);
        expect(found.rows).toEqual([{ checkins: PARALLEL, points: PARALLEL }]);
        expect(elapsed).toBeLessThan(timeBudget(10_000));
      }
      const stats = attemptStats();
      expect(stats.maxAttemptsForOneClaim).toBeLessThanOrEqual(MAX_ATTEMPTS);
      console.log(
        `[claim-pg] 200 members, no contention: ${JSON.stringify({
          poolMax: side.poolMax,
          ...stats,
          wallMs: Math.round(elapsed),
          ...pressure,
        })}`,
      );
    });

    /**
     * PROBE. The count is printed, not pinned; what is asserted is that
     * refusals happen and what they are. The adapter gives Prisma
     * `maxWait: TRANSACTION_MAX_WAIT_MS` to obtain a connection (500 ms when
     * #6621 was written, 5 s on main now). The ordinary 200-parallel tests
     * above wait for the pool well under that (the claims are quick). This one
     * holds each transaction open for HOLD_MS after its read, on a pool of
     * POOL_MAX, so the 200 claims queue for a connection far longer than
     * `maxWait`. It records every error class and asserts: some claims are
     * refused; every refusal is Prisma's P2028 and none is an HttpException
     * (so nothing in the service maps it; what the HTTP layer then answers
     * is not run here); a refused claim wrote nothing; a granted one wrote
     * its row and its Point together.
     */
    it('PROBE maxWait: 200 members on a pool of 10 with each transaction held open, some claims are refused for waiting on a connection, each with P2028 and no HTTP exception', async () => {
      // The last claim in the queue waits about (PARALLEL / POOL_MAX - 1) holds
      // for a connection. Sized from the adapter's own `maxWait`, with half
      // as much margin again, so the probe still refuses some claims whatever
      // `maxWait` is.
      const HOLD_MS = Math.ceil(
        (TRANSACTION_MAX_WAIT_MS * 1.5) / (PARALLEL / POOL_MAX - 1),
      );
      const members = await Promise.all(
        Array.from({ length: PARALLEL }, () => h.member()),
      );
      const now = bangkokNoon(addDays(BASE_DAY, 2));
      const pool = side.server.newPool(POOL_MAX);
      const trace = tracePool(pool);
      const slow = await buildClaimSide(side, h.userModel, {
        pool,
        wrapCheckins: (inner) => new HoldCheckins(inner, HOLD_MS),
      });
      let outcome: Burst;
      try {
        outcome = await settleAll(
          members.map((userHex) => slow.service.claim(userHex, now)),
        );
      } finally {
        await pool.end().catch(() => undefined);
      }
      const byClass: Record<string, number> = {};
      for (const error of outcome.rejected) {
        const http = error instanceof HttpException;
        const key = http
          ? `HTTP ${(error as HttpException).getStatus()}`
          : `${(error as Error)?.constructor?.name} ${String((error as { code?: unknown })?.code)} ${String((error as Error)?.message).slice(0, 90)}`;
        byClass[key] = (byClass[key] ?? 0) + 1;
      }
      let granted = 0;
      for (const userHex of members) {
        const rows = await counts(userHex);
        expect(rows.checkins).toBe(rows.points);
        granted += rows.checkins;
      }
      expect(granted).toBe(outcome.fulfilled.length);
      expect(outcome.fulfilled.length + outcome.rejected.length).toBe(PARALLEL);
      expect(outcome.rejected.length).toBeGreaterThan(0);
      for (const error of outcome.rejected) {
        expect(error).not.toBeInstanceOf(HttpException);
        expect((error as { code?: unknown })?.code).toBe('P2028');
      }
      console.log(
        `[claim-pg] PROBE maxWait (hold ${HOLD_MS} ms, pool ${POOL_MAX}, ${PARALLEL} members): ${JSON.stringify(
          {
            granted,
            refused: outcome.rejected.length,
            refusedByClass: byClass,
            sqlstates: trace.errorsByCode,
          },
        )}`,
      );
    });

    it('interleaved claims for 40 members x 5 duplicates each grant each member exactly once', async () => {
      const members = await Promise.all(
        Array.from({ length: 40 }, () => h.member()),
      );
      const now = bangkokNoon(BASE_DAY);
      const starts = members.flatMap((userHex) =>
        Array.from({ length: 5 }, () => () => claim(userHex, now)),
      );
      // Shuffle before any claim starts, so duplicates for one member
      // interleave with other members. A claim starts when it is called, so
      // shuffling the started promises would not change the order.
      starts.sort(() => Math.random() - 0.5);
      const calls = starts.map((start) => start());

      const { fulfilled, rejected } = await settleAll(calls);

      expect(rejected).toEqual([]);
      expect(fulfilled.filter((r) => !r.replayed)).toHaveLength(members.length);
      for (const userHex of members) {
        expect(await counts(userHex)).toEqual({ checkins: 1, points: 1 });
      }
    });
  });

  describe('Day 7 pays points only (coupon not ported)', () => {
    it(`${PARALLEL} parallel Day-7 claims grant 50 points once, with v2's coupon and ads switches on`, async () => {
      const userHex = await h.member();
      const today = addDays(BASE_DAY, 10);
      await sqlSeedRun(side, userHex, addDays(today, -1), 6);

      const { fulfilled, rejected } = await settleAll(
        Array.from({ length: PARALLEL }, () =>
          claim(userHex, bangkokNoon(today)),
        ),
      );

      expect(rejected).toEqual([]);
      expect(fulfilled.filter((r) => !r.replayed)).toHaveLength(1);
      const winner = fulfilled.find((r) => !r.replayed) as DailyResponse;
      for (const response of fulfilled) {
        expect(response.granted).toEqual({
          points: 50,
          cycle_day: 7,
          streak_length: 7,
          coupon_issued: false,
        });
        expect(response.coupon).toEqual(NO_COUPON);
        expect(response.boost).toBeNull();
        expect({ ...response, replayed: false }).toStrictEqual(winner);
      }
      expect(await counts(userHex)).toEqual({ checkins: 7, points: 1 });
      const [point] = await sqlPoints(side, userHex);
      expect(point.point).toBe(50);
      const rows = await sqlCheckins(side, userHex);
      expect(rows.find((r) => r.day_key === today)).toMatchObject({
        cycle_day: 7,
        points: 50,
        streak_length: 7,
        next_day_key: null,
      });
      // Points only: the row has no `coupon_id`, as on MongoDB, neither as a
      // column nor in the row the port reads back.
      const raw = await side.reads.query(
        `SELECT * FROM "${side.schema}".daily_checkins
          WHERE user_id = $1 AND day_key = $2`,
        [userHex, today],
      );
      expect(raw.rows).toHaveLength(1);
      expect(raw.rows[0]).not.toHaveProperty('coupon_id');
      const columns = await side.reads.query(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = 'daily_checkins'`,
        [side.schema],
      );
      expect(
        columns.rows.map((r: { column_name: string }) => r.column_name),
      ).not.toContain('coupon_id');
      // The fence: the seeded Day 6 row records the claim planned from it.
      expect(rows.find((r) => r.day_key === addDays(today, -1))).toMatchObject({
        next_day_key: today,
      });
      const stats = attemptStats();
      expect(stats.maxAttemptsForOneClaim).toBeLessThanOrEqual(MAX_ATTEMPTS);
      console.log(
        `[claim-pg] 200 parallel Day-7 claims, one member: ${JSON.stringify(stats)}`,
      );
    });

    it('two full cycles pay the schedule twice, points only, with one cycle day and one streak step per day', async () => {
      const userHex = await h.member();
      const start = addDays(BASE_DAY, 40);
      const grants = [];
      for (let offset = 0; offset < 14; offset += 1) {
        grants.push(await claim(userHex, bangkokNoon(addDays(start, offset))));
      }
      expect(grants.map((g) => g.granted.cycle_day)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 1, 2, 3, 4, 5, 6, 7,
      ]);
      expect(grants.map((g) => g.granted.streak_length)).toEqual(
        Array.from({ length: 14 }, (_, i) => i + 1),
      );
      expect(grants.every((g) => g.granted.coupon_issued === false)).toBe(true);
      expect(grants.every((g) => !g.replayed)).toBe(true);

      const rows = await sqlCheckins(side, userHex);
      expect(rows).toHaveLength(14);
      expect(rows.map((r) => r.cycle_id)).toEqual([
        ...Array.from({ length: 7 }, () => start),
        ...Array.from({ length: 7 }, () => addDays(start, 7)),
      ]);
      const points = await sqlPoints(side, userHex);
      expect(points).toHaveLength(14);
      expect(points.reduce((sum, p) => sum + p.point, 0)).toBe(
        2 * APPROVED_POINTS.reduce((a, b) => a + b, 0),
      );
      // Every row but the last carries its fence, the day that followed it.
      expect(rows.map((r) => r.next_day_key)).toEqual([
        ...rows.slice(1).map((r) => r.day_key),
        null,
      ]);
    });
  });

  describe('streak rules', () => {
    it('Day 1..7, then cycle_complete continues the streak, a missed day resets to Day 1', async () => {
      const userHex = await h.member();
      const start = addDays(BASE_DAY, 60);
      const offsets = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 14];
      const days: number[] = [];
      const streaks: number[] = [];
      for (const offset of offsets) {
        const res = await claim(userHex, bangkokNoon(addDays(start, offset)));
        days.push(res.granted.cycle_day);
        streaks.push(res.granted.streak_length);
      }
      expect(days).toEqual([1, 2, 3, 4, 5, 6, 7, 1, 2, 1, 2, 1]);
      expect(streaks).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 1, 2, 1]);
      const status = await pg.service.getStatus(
        userHex,
        bangkokNoon(addDays(start, 16)),
      );
      expect(status.cycle.current_day).toBe(1);
      expect(status.cycle.streak_length).toBe(0);
      expect(status.cycle.days.every((d) => d.state !== 'claimed')).toBe(true);

      const rows = await sqlCheckins(side, userHex);
      expect(rows.map((r) => r.day_key)).toEqual(
        offsets.map((offset) => addDays(start, offset)),
      );
      expect(rows.map((r) => r.cycle_id)).toEqual(
        [0, 0, 0, 0, 0, 0, 0, 7, 7, 10, 10, 14].map((o) => addDays(start, o)),
      );
      expect((await counts(userHex)).points).toBe(offsets.length);
    });

    it('a missed day: the next claim is Day 1 again, streak 1, and a new cycle', async () => {
      const userHex = await h.member();
      const start = addDays(BASE_DAY, 70);
      await claim(userHex, bangkokNoon(start));
      await claim(userHex, bangkokNoon(addDays(start, 1)));
      const after = await claim(userHex, bangkokNoon(addDays(start, 3)));

      expect(after.granted).toEqual({
        points: 5,
        cycle_day: 1,
        streak_length: 1,
        coupon_issued: false,
      });
      const rows = await sqlCheckins(side, userHex);
      expect(rows.map((r) => [r.day_key, r.cycle_id])).toEqual([
        [start, start],
        [addDays(start, 1), start],
        [addDays(start, 3), addDays(start, 3)],
      ]);
      expect(pg.capture.mock.calls.map(([event]) => event)).toContain(
        'streak_broken',
      );
    });
  });

  describe('Bangkok day boundary', () => {
    let errorLog: jest.SpyInstance;
    let warnLog: jest.SpyInstance;

    beforeEach(() => {
      errorLog = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      warnLog = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
    });

    afterEach(() => {
      errorLog.mockRestore();
      warnLog.mockRestore();
    });

    const loggedErrors = () => errorLog.mock.calls.map(([message]) => message);
    const supersededWarnings = () =>
      warnLog.mock.calls.filter(
        ([message]) => message === 'daily_checkin_claim_superseded',
      ).length;

    it('23:59:59.999 and 00:00:00.000 Bangkok are two different days, one grant each', async () => {
      const userHex = await h.member();
      const nextDay = addDays(BASE_DAY, 80);
      const midnight = bangkokMidnight(nextDay);
      const lastMs = new Date(midnight.getTime() - 1);

      const before = await claim(userHex, lastMs);
      const beforeAgain = await claim(userHex, lastMs);
      const after = await claim(userHex, midnight);

      expect(before.day_key).toBe(addDays(nextDay, -1));
      expect(before.next_reset_at).toBe(midnight.toISOString());
      expect(beforeAgain.replayed).toBe(true);
      expect(after.day_key).toBe(nextDay);
      expect(after.replayed).toBe(false);
      expect(after.granted.cycle_day).toBe(2);
      expect(after.granted.streak_length).toBe(2);
      expect(after.next_reset_at).toBe(
        new Date(midnight.getTime() + 86_400_000).toISOString(),
      );
      expect((await counts(userHex)).points).toBe(2);
      expect((await sqlCheckins(side, userHex)).map((r) => r.day_key)).toEqual([
        addDays(nextDay, -1),
        nextDay,
      ]);
    });

    it.each([
      ['day D sent first', false, 90],
      ['day D+1 sent first', true, 95],
    ])(
      'two claims racing across Bangkok midnight (%s) never 500 and never break the chain',
      async (_label, d1First, offset) => {
        const MEMBERS = 30;
        const dDay = addDays(BASE_DAY, offset);
        const members = await Promise.all(
          Array.from({ length: MEMBERS }, () => h.member()),
        );
        for (const userHex of members) {
          await sqlSeedRun(side, userHex, addDays(dDay, -1), 3);
        }
        const midnight = bangkokMidnight(addDays(dDay, 1));
        const lastMs = new Date(midnight.getTime() - 1);

        const { fulfilled, rejected } = await settleAll(
          members.flatMap((userHex) =>
            d1First
              ? [claim(userHex, midnight), claim(userHex, lastMs)]
              : [claim(userHex, lastMs), claim(userHex, midnight)],
          ),
        );

        for (const error of rejected) expectSuperseded(error);
        expect(loggedErrors()).toEqual([]);
        expect(supersededWarnings()).toBe(rejected.length);
        expect(fulfilled.every((r) => !r.replayed)).toBe(true);

        let written = 0;
        for (const userHex of members) {
          const rows = await sqlCheckins(side, userHex);
          for (let i = 1; i < rows.length; i += 1) {
            const prev = rows[i - 1];
            const row = rows[i];
            if (addDays(prev.day_key, 1) === row.day_key) {
              expect({ day: row.day_key, cycle_day: row.cycle_day }).toEqual({
                day: row.day_key,
                cycle_day: prev.cycle_day === 7 ? 1 : prev.cycle_day + 1,
              });
              expect(row.streak_length).toBe(prev.streak_length + 1);
            }
          }
          expect(rows[rows.length - 1].day_key).toBe(addDays(dDay, 1));
          const { checkins, points } = await counts(userHex);
          expect(points).toBe(checkins - 3);
          written += points;
        }
        expect(fulfilled).toHaveLength(written);
        expect(fulfilled.length + rejected.length).toBe(MEMBERS * 2);
        console.log(
          `[claim-pg] D and D+1 in parallel (${_label}): ${JSON.stringify({
            granted: fulfilled.length,
            superseded: rejected.length,
            ...attemptStats(),
          })}`,
        );
      },
    );

    it('a day-D claim arriving after day D+1 committed is refused as superseded and writes nothing', async () => {
      const userHex = await h.member();
      const dDay = addDays(BASE_DAY, 100);
      await sqlSeedRun(side, userHex, addDays(dDay, -1), 3);
      const midnight = bangkokMidnight(addDays(dDay, 1));
      const lastMs = new Date(midnight.getTime() - 1);

      const early = await claim(userHex, midnight);
      expect(early.granted).toMatchObject({ cycle_day: 1, streak_length: 1 });
      const before = await counts(userHex);

      expectSuperseded(await claim(userHex, lastMs).catch((e) => e));
      expectSuperseded(
        await pg.service.getStatus(userHex, lastMs).catch((e) => e),
      );
      expect(await counts(userHex)).toEqual(before);
      expect(loggedErrors()).toEqual([]);
    });

    it('a day-D claim that committed first answers its own grant when day D+1 commits before its read-back', async () => {
      const userHex = await h.member();
      const dDay = addDays(BASE_DAY, 105);
      await sqlSeedRun(side, userHex, addDays(dDay, -1), 3);
      const midnight = bangkokMidnight(addDays(dDay, 1));
      const lastMs = new Date(midnight.getTime() - 1);

      // The counterpart of the Mongo spec's hook on the session end: hold the
      // day-D request between its commit and its read-back (the gap after
      // `TransactionPort.run` returns the value) while the D+1 claim commits.
      let early: Promise<unknown> | undefined;
      let armed = true;
      // eslint-disable-next-line prefer-const
      let held!: ClaimSide;
      held = await buildClaimSide(side, h.userModel, {
        afterRun: async () => {
          if (!armed) return;
          armed = false;
          early = held.service.claim(userHex, midnight);
          await early;
        },
      });

      const late = await held.service.claim(userHex, lastMs);
      expect(late).toMatchObject({
        day_key: dDay,
        replayed: false,
        granted: { cycle_day: 4, streak_length: 4 },
        cycle: { current_day: 4, claimed_today: true },
      });
      await expect(early).resolves.toMatchObject({
        day_key: addDays(dDay, 1),
        granted: { cycle_day: 5, streak_length: 5 },
      });
      expect(await counts(userHex)).toEqual({ checkins: 5, points: 2 });
      expect(loggedErrors()).toEqual([]);
    });

    /**
     * True contention across midnight, WITH a last row (the fence path). N/2
     * claims for day D and N/2 for day D+1, one member whose last row is Day 3
     * of D-1. All N transactions are open and have read that same last row
     * before any of them writes; they then all write it (the fence), so one
     * commits and the rest fail with 40001 and are re-run by the stand-in.
     * Either day may win the fence first, so the test pins what holds in both
     * orders: the chain is whole, there is one row per day, D+1 is always
     * recorded, and a day-D claim is either granted before D+1 or refused as
     * superseded after it.
     */
    it('N/2 claims for day D and N/2 for day D+1, all open and having read the same last row before any writes: no broken chain, one row per day', async () => {
      const size = await contention();
      const half = size.n / 2;
      const userHex = await h.member();
      const dDay = addDays(BASE_DAY, 400);
      await sqlSeedRun(side, userHex, addDays(dDay, -1), 3);
      const midnight = bangkokMidnight(addDays(dDay, 1));
      const lastMs = new Date(midnight.getTime() - 1);
      const claims = await buildContendedSide(side, h.userModel, size.n);
      let burst: Burst;
      try {
        burst = await fire(
          claims,
          userHex,
          Array.from({ length: size.n }, (_, i) =>
            i % 2 === 0 ? lastMs : midnight,
          ),
        );
      } finally {
        await claims.close();
      }

      const rows = await sqlCheckins(side, userHex);
      const days = rows.map((r) => r.day_key);
      expect(new Set(days).size).toBe(days.length);
      expect(days.slice(0, 3)).toEqual([
        addDays(dDay, -3),
        addDays(dDay, -2),
        addDays(dDay, -1),
      ]);
      const dRecorded = days.includes(dDay);
      expect(days.slice(3)).toEqual(
        dRecorded ? [dDay, addDays(dDay, 1)] : [addDays(dDay, 1)],
      );
      for (let i = 1; i < rows.length; i += 1) {
        const prev = rows[i - 1];
        const row = rows[i];
        if (addDays(prev.day_key, 1) === row.day_key) {
          expect({ day: row.day_key, cycle_day: row.cycle_day }).toEqual({
            day: row.day_key,
            cycle_day: prev.cycle_day === 7 ? 1 : prev.cycle_day + 1,
          });
          expect(row.streak_length).toBe(prev.streak_length + 1);
        } else {
          // Day D was refused after D+1 committed: D+1 follows D-1 across a
          // missed day, so it is a Day 1 and a streak of 1, as it should be.
          expect(dRecorded).toBe(false);
          expect({
            day: row.day_key,
            cycle_day: row.cycle_day,
            streak: row.streak_length,
          }).toEqual({ day: addDays(dDay, 1), cycle_day: 1, streak: 1 });
        }
      }
      const { checkins, points } = await counts(userHex);
      expect(points).toBe(checkins - 3);

      // Only a day-D claim can be refused, and only as superseded. If day D
      // was never recorded, D+1 won the fence and EVERY day-D claim is refused.
      // If it was, a day-D duplicate that was re-run only after D+1 had
      // committed is refused too (the same 409 as a late day-D tap), so the
      // count is anything up to N/2.
      for (const error of burst.rejected) expectSuperseded(error);
      if (dRecorded) expect(burst.rejected.length).toBeLessThanOrEqual(half);
      else expect(burst.rejected).toHaveLength(half);
      expect(loggedErrors()).toEqual([]);
      expect(supersededWarnings()).toBe(burst.rejected.length);
      expect(burst.fulfilled.length + burst.rejected.length).toBe(size.n);
      expectOneGrantPerDay(burst.fulfilled, days.slice(3));
      expect(burst.fulfilled.filter((r) => !r.replayed)).toHaveLength(
        checkins - 3,
      );

      const stats = summariseRuns(claims.transactions);
      expect(stats.runs).toBe(size.n);
      expect(stats.peakInFlight).toBe(size.n);
      expect(stats.committed).toBe(checkins - 3);
      expect(stats.other).toBe(burst.rejected.length);
      // The fence is the one row all N write: at least every claim but one
      // met a 40001 and was re-run, and the driver saw as many 40001 as the
      // stand-in re-ran.
      expect(claims.trace.errorsByCode['40P01'] ?? 0).toBe(0);
      expect(stats.reruns).toBe(claims.trace.errorsByCode['40001'] ?? 0);
      expect(stats.reruns).toBeGreaterThanOrEqual(size.n - 1);
      expect(stats.fnRuns).toBe(size.n + stats.reruns);
      expect(stats.maxAttemptsForOneClaim).toBeLessThan(MAX_ATTEMPTS);
      console.log(
        `[claim-pg] TRUE CONTENTION D and D+1 with a last row: ${JSON.stringify(
          {
            n: size.n,
            server: size,
            rows: { checkins, points },
            dRecorded,
            grants: burst.fulfilled.filter((r) => !r.replayed).length,
            replays: burst.fulfilled.filter((r) => r.replayed).length,
            errors: burst.rejected.length,
            losersOnDuplicateKey: stats.duplicateFirstTry,
            rerunAfter40001: stats.reruns,
            rerunCalls: stats.rerunCalls,
            sqlstates: claims.trace.errorsByCode,
            totalFnRuns: stats.fnRuns,
            maxAttemptsForOneClaim: stats.maxAttemptsForOneClaim,
          },
        )}`,
      );
    });
  });

  describe('first-ever claims racing across Bangkok midnight (the first-claim fence, #6610)', () => {
    it('never records Day 1 twice, never grants twice for one day, and refuses a late day D only as superseded', async () => {
      const members = await Promise.all(
        Array.from({ length: 30 }, () => h.member()),
      );
      const dDay = addDays(BASE_DAY, 95);
      const midnight = bangkokMidnight(addDays(dDay, 1));
      const lastMs = new Date(midnight.getTime() - 1);

      const { rejected } = await settleAll(
        members.flatMap((userHex) => [
          claim(userHex, lastMs),
          claim(userHex, midnight),
        ]),
      );
      for (const error of rejected) expectSuperseded(error);

      let twiceDayOne = 0;
      for (const userHex of members) {
        const rows = await sqlCheckins(side, userHex);
        expect(new Set(rows.map((r) => r.day_key)).size).toBe(rows.length);
        const points = await sqlPoints(side, userHex);
        expect(points).toHaveLength(rows.length);
        for (const row of rows) {
          expect(row.points).toBe(APPROVED_POINTS[row.cycle_day - 1]);
          expect(row.cycle_day).toBeLessThanOrEqual(2);
        }
        if (rows.length === 2 && rows.every((r) => r.cycle_day === 1)) {
          twiceDayOne += 1;
        }
      }
      expect(twiceDayOne).toBe(0);
      console.log(
        `[claim-pg] first-ever D and D+1: ${JSON.stringify({
          membersWithDayOneTwice: twiceDayOne,
          rejected: rejected.length,
        })}`,
      );
    });

    /**
     * The test that was the KNOWN RESIDUAL on the Kysely adapters, now flipped.
     * N/2 claims for day D and N/2 for day D+1, one member with no row at all,
     * every transaction open and having read an empty history before any
     * writes (the barrier). Before the fence (#6610) each planned Day 1 and
     * both days committed as Day 1: 5 + 5 points where 5 + 10 was due. Now
     * every first claim writes the member's one fence row, so the second
     * conflicts (40001) and is re-run, and its re-run reads the winner's
     * committed row. The two ends allowed, as on MongoDB:
     *  - D wins: D is Day 1 (5), D+1 is Day 2 (10), streak 2, same cycle;
     *  - D+1 wins: D+1 is Day 1 and alone, and every D claim is refused with
     *    409 DAILY_CHECKIN_SUPERSEDED.
     * Never two Day 1 rows on adjacent days. The test logs which one happened
     * (see the run counts in the report).
     */
    it("a member's first claims for D and D+1 held open together end as D then D+1 (Day 1 then Day 2, 5 then 10 points) or D+1 alone with every D claim refused as superseded, never Day 1 twice", async () => {
      const size = await contention();
      const half = size.n / 2;
      const userHex = await h.member();
      const dDay = addDays(BASE_DAY, 410);
      const nextDay = addDays(dDay, 1);
      const midnight = bangkokMidnight(nextDay);
      const lastMs = new Date(midnight.getTime() - 1);
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const claims = await buildContendedSide(side, h.userModel, size.n);
      let burst: Burst;
      try {
        burst = await fire(
          claims,
          userHex,
          Array.from({ length: size.n }, (_, i) =>
            i % 2 === 0 ? lastMs : midnight,
          ),
        );
      } finally {
        await claims.close();
        warn.mockRestore();
      }

      for (const error of burst.rejected) expectSuperseded(error);
      expect(burst.fulfilled.length + burst.rejected.length).toBe(size.n);

      const rows = await sqlCheckins(side, userHex);
      const points = await sqlPoints(side, userHex);
      expect(points).toHaveLength(rows.length);
      expect(new Set(rows.map((r) => r.day_key)).size).toBe(rows.length);
      const view = rows.map((r) => ({
        day: r.day_key,
        cycle_day: r.cycle_day,
        streak: r.streak_length,
        points: r.points,
      }));
      let end: 'd-then-d+1' | 'd+1-wins';
      if (rows.length === 2) {
        end = 'd-then-d+1';
        expect(view).toEqual([
          { day: dDay, cycle_day: 1, streak: 1, points: APPROVED_POINTS[0] },
          {
            day: nextDay,
            cycle_day: 2,
            streak: 2,
            points: APPROVED_POINTS[1],
          },
        ]);
        expect(rows[1].cycle_id).toBe(dDay);
        expect(points.map((p) => [p.idempotency_key, p.point])).toEqual([
          [`daily_checkin:${userHex}:${dDay}`, APPROVED_POINTS[0]],
          [`daily_checkin:${userHex}:${nextDay}`, APPROVED_POINTS[1]],
        ]);
        // A D claim is refused only if it was re-run after D+1 committed.
        expect(burst.rejected.length).toBeLessThanOrEqual(half);
      } else {
        end = 'd+1-wins';
        expect(view).toEqual([
          {
            day: nextDay,
            cycle_day: 1,
            streak: 1,
            points: APPROVED_POINTS[0],
          },
        ]);
        expect(burst.rejected).toHaveLength(half);
      }
      expectOneGrantPerDay(
        burst.fulfilled,
        rows.map((r) => r.day_key),
      );

      // What the fence met: only the serialization failure the port re-runs,
      // never a unique violation (23505) that would have ended a run as a
      // duplicate.
      const fenceStates = claims.barrierCheckins.fenceFailures.map((error) =>
        sqlStateOf(error),
      );
      expect(fenceStates.every((state) => state === '40001')).toBe(true);
      expect(
        claims.barrierCheckins.fenceFailures.some(
          (error) => error instanceof DuplicateKeyError,
        ),
      ).toBe(false);
      expect(claims.trace.errorsByCode['23505'] ?? 0).toBe(0);
      expect(claims.trace.errorsByCode['40P01'] ?? 0).toBe(0);

      const stats = summariseRuns(claims.transactions);
      expect(stats.runs).toBe(size.n);
      expect(stats.peakInFlight).toBe(size.n);
      expect(stats.reruns).toBe(claims.trace.errorsByCode['40001'] ?? 0);
      expect(stats.maxAttemptsForOneClaim).toBeLessThan(MAX_ATTEMPTS);
      expect(await sqlFenceClaims(side, userHex)).toBeGreaterThanOrEqual(1);
      console.log(
        `[claim-pg] FIRST CLAIMS D and D+1 WITH THE FENCE: ${JSON.stringify({
          end,
          n: size.n,
          perDay: half,
          rows: { checkins: rows.length, points: points.length },
          cycleDays: rows.map((r) => r.cycle_day),
          streaks: rows.map((r) => r.streak_length),
          pointsReceived: points.reduce((sum, p) => sum + p.point, 0),
          grants: burst.fulfilled.filter((r) => !r.replayed).length,
          replays: burst.fulfilled.filter((r) => r.replayed).length,
          refusedSuperseded: burst.rejected.length,
          fenceWrites: claims.barrierCheckins.calls.fenceFirstClaim,
          fenceFailures40001: fenceStates.length,
          sqlstates: claims.trace.errorsByCode,
          losersOnDuplicateKey: stats.duplicateFirstTry,
          totalFnRuns: stats.fnRuns,
          maxAttemptsForOneClaim: stats.maxAttemptsForOneClaim,
        })}`,
      );
    });

    describe('a member with history takes the writes it always took', () => {
      it('writes no fence row, and records the successor on its last row only', async () => {
        const userHex = await h.member();
        const today = addDays(BASE_DAY, 200);
        await sqlSeedRun(side, userHex, addDays(today, -1), 3);
        const barrier = new Barrier(1, 30_000);
        const seen: BarrierCheckins[] = [];
        const claims = await buildClaimSide(side, h.userModel, {
          wrapCheckins: (inner) => {
            const wrapped = new BarrierCheckins(inner, barrier);
            seen.push(wrapped);
            return wrapped;
          },
        });

        const claimed = await claims.service.claim(userHex, bangkokNoon(today));

        expect(claimed.granted).toMatchObject({
          cycle_day: 4,
          streak_length: 4,
        });
        expect(seen[0].calls.fenceFirstClaim).toBeUndefined();
        expect(seen[0].calls.recordSuccessor).toBe(1);
        expect(await sqlFenceClaims(side, userHex)).toBeNull();
      });

      it('a first claim writes the fence row once, and the claims after it do not touch it', async () => {
        const userHex = await h.member();
        const today = addDays(BASE_DAY, 210);
        const barrier = new Barrier(1, 30_000);
        const seen: BarrierCheckins[] = [];
        const claims = await buildClaimSide(side, h.userModel, {
          wrapCheckins: (inner) => {
            const wrapped = new BarrierCheckins(inner, barrier);
            seen.push(wrapped);
            return wrapped;
          },
        });

        await claims.service.claim(userHex, bangkokNoon(today));
        expect(seen[0].calls.fenceFirstClaim).toBe(1);
        expect(await sqlFenceClaims(side, userHex)).toBe(1);

        await claims.service.claim(userHex, bangkokNoon(addDays(today, 1)));
        await claims.service.claim(userHex, bangkokNoon(addDays(today, 2)));
        expect(seen[0].calls.fenceFirstClaim).toBe(1);
        expect(seen[0].calls.recordSuccessor).toBe(2);
        expect(await sqlFenceClaims(side, userHex)).toBe(1);
      });
    });
  });

  describe('failure injection: an abort mid-claim leaves no partial write', () => {
    async function fenceOf(userHex: string, dayKey: string) {
      const rows = await sqlCheckins(side, userHex);
      return rows.find((r) => r.day_key === dayKey)?.next_day_key;
    }

    it('the Point insert failing after the fence write rolls the fence back, and the retry grants in full once', async () => {
      const userHex = await h.member();
      const today = addDays(BASE_DAY, 100);
      await sqlSeedRun(side, userHex, addDays(today, -1), 6);
      const spy = jest
        .spyOn(pg.points, 'insert')
        .mockImplementationOnce(async () => {
          throw new Error('ledger store down');
        });

      try {
        await expect(claim(userHex, bangkokNoon(today))).rejects.toThrow(
          'ledger store down',
        );
      } finally {
        spy.mockRestore();
      }

      expect(await counts(userHex)).toEqual({ checkins: 6, points: 0 });
      expect(pg.capture).not.toHaveBeenCalled();
      expect(await fenceOf(userHex, addDays(today, -1))).toBeNull();

      const retry = await claim(userHex, bangkokNoon(today));
      expect(retry.replayed).toBe(false);
      expect(retry.granted).toEqual({
        points: 50,
        cycle_day: 7,
        streak_length: 7,
        coupon_issued: false,
      });
      expect(await counts(userHex)).toEqual({ checkins: 7, points: 1 });
      expect(await fenceOf(userHex, addDays(today, -1))).toBe(today);
    });

    it('the check-in insert failing last rolls back the fence and the Point written before it', async () => {
      const userHex = await h.member();
      const today = addDays(BASE_DAY, 110);
      await sqlSeedRun(side, userHex, addDays(today, -1), 6);
      const spy = jest
        .spyOn(pg.checkins, 'insert')
        .mockImplementationOnce(async () => {
          throw new Error('primary stepped down');
        });

      try {
        await expect(claim(userHex, bangkokNoon(today))).rejects.toThrow(
          'primary stepped down',
        );
      } finally {
        spy.mockRestore();
      }

      expect(await counts(userHex)).toEqual({ checkins: 6, points: 0 });
      expect(await fenceOf(userHex, addDays(today, -1))).toBeNull();
    });

    it('a serialization failure (40001) mid-transaction is re-run by the transaction port and still grants exactly once', async () => {
      const userHex = await h.member();
      const today = addDays(BASE_DAY, 120);
      await sqlSeedRun(side, userHex, addDays(today, -1), 6);
      const real = pg.points.insert.bind(pg.points);
      let calls = 0;
      const spy = jest
        .spyOn(pg.points, 'insert')
        .mockImplementation(async (...args) => {
          calls += 1;
          if (calls === 1) {
            // What a real serialization failure looks like to the stand-in.
            throw Object.assign(new Error('could not serialize (injected)'), {
              code: '40001',
            });
          }
          return real(...args);
        });

      let res: DailyResponse;
      try {
        res = await claim(userHex, bangkokNoon(today));
      } finally {
        spy.mockRestore();
      }

      expect(calls).toBe(2);
      expect(pg.transactions.attemptsPerRun).toEqual([2]);
      expect(pg.transactions.outcomes).toEqual([
        { attempts: 2, result: 'committed' },
      ]);
      expect(res.replayed).toBe(false);
      expect(res.granted).toEqual({
        points: 50,
        cycle_day: 7,
        streak_length: 7,
        coupon_issued: false,
      });
      expect(await counts(userHex)).toEqual({ checkins: 7, points: 1 });
      const [point] = await sqlPoints(side, userHex);
      expect(point.point).toBe(50);
    });

    it('a Point row already holding the key with another effect fails the claim and leaves no check-in write', async () => {
      const userHex = await h.member();
      const today = addDays(BASE_DAY, 200);
      await sqlSeedRun(side, userHex, addDays(today, -1), 6);
      await side.reads.query(
        `INSERT INTO "${side.schema}".points
           (id, user_id, user_id_kind, point, conversion_id, type, action, idempotency_key)
         VALUES ($1, $2, 'objectid', 7, 0, 'add', 'daily_checkin', $3)`,
        [
          new mongoose.Types.ObjectId().toHexString(),
          userHex,
          `daily_checkin:${userHex}:${today}`,
        ],
      );

      await expect(claim(userHex, bangkokNoon(today))).rejects.toBeInstanceOf(
        ConflictException,
      );

      expect(await fenceOf(userHex, addDays(today, -1))).toBeNull();
      expect(await counts(userHex)).toEqual({ checkins: 6, points: 1 });
      const [point] = await sqlPoints(side, userHex);
      expect(point.point).toBe(7);
    });

    it('a failure after the Point row and the check-in row are both written removes both', async () => {
      const userHex = await h.member();
      const today = addDays(BASE_DAY, 210);
      await sqlSeedRun(side, userHex, addDays(today, -1), 6);
      // One failure at the very end of `fn`, after every write of the claim.
      const failing = await buildClaimSide(side, h.userModel);
      const inner = failing.transactions;
      const originalRun = inner.run.bind(inner);
      const spy = jest.spyOn(inner, 'run').mockImplementation((fn) =>
        originalRun(async (tx) => {
          await fn(tx);
          throw new Error('the connection dropped before the commit');
        }),
      );

      try {
        await expect(
          failing.service.claim(userHex, bangkokNoon(today)),
        ).rejects.toThrow('the connection dropped before the commit');
      } finally {
        spy.mockRestore();
      }

      expect(await counts(userHex)).toEqual({ checkins: 6, points: 0 });
      expect(await fenceOf(userHex, addDays(today, -1))).toBeNull();
      expect(
        (await sqlCheckins(side, userHex)).filter((r) => r.day_key === today),
      ).toEqual([]);
    });
  });

  describe('storage readiness (PostgreSQL: the table is a migration, not the process)', () => {
    /**
     * The honest counterpart of the MongoDB scenario, which races 50 first
     * claims on a fresh database and asserts the service BUILT the unique
     * index. Nothing is built here: the schema is freshly migrated, 50 first
     * claims race in (`onModuleInit` started, not awaited, as in production),
     * and the result is one grant with the constraint and the Point index
     * present in the catalog.
     */
    it('50 first claims racing on a freshly migrated schema grant once, and the unique constraint and the Point index are present', async () => {
      const schema = await side.freshSchema('boot');
      const fresh = await buildClaimSide(side, h.userModel, { schema });
      expect(fresh.service.onModuleInit()).toBeUndefined();
      const userHex = await h.member();

      const { fulfilled, rejected } = await settleAll(
        Array.from({ length: 50 }, () =>
          fresh.service.claim(userHex, bangkokNoon(BASE_DAY)),
        ),
      );

      expect(rejected).toEqual([]);
      expect(fulfilled.filter((r) => !r.replayed)).toHaveLength(1);
      const winner = fulfilled.find((r) => !r.replayed) as DailyResponse;
      for (const response of fulfilled) {
        expect({ ...response, replayed: false }).toStrictEqual(winner);
      }
      expect(await sqlCounts(side, userHex, schema)).toEqual({
        checkins: 1,
        points: 1,
      });
      const constraint = await side.reads.query(
        `SELECT conname, contype FROM pg_constraint
          WHERE conrelid = to_regclass($1) AND conname = $2`,
        [`"${schema}".daily_checkins`, 'uniq_daily_checkin_user_day'],
      );
      expect(constraint.rows).toEqual([
        { conname: 'uniq_daily_checkin_user_day', contype: 'u' },
      ]);
      const index = await side.reads.query(
        `SELECT i.relname, x.indisunique
           FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
          WHERE x.indrelid = to_regclass($1) AND i.relname = $2`,
        [`"${schema}".points`, 'uniq_point_idempotency_key'],
      );
      expect(index.rows).toEqual([
        { relname: 'uniq_point_idempotency_key', indisunique: true },
      ]);
    });

    it('a claim against a schema without migration 0002 fails closed (42P01), writes nothing, and the first claim after the migration retries and grants', async () => {
      // The Mongo spec proves the service BUILDS its unique fence on a fresh
      // database. On PostgreSQL `ensureStorage` only CHECKS the catalog, by
      // design (KNOWN DIFFERENCE, pinned in the parity spec): the claim
      // refuses to write until the migration has run.
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      try {
        const schema = await side.server.createSchema('empty');
        const fresh = await buildClaimSide(side, h.userModel, { schema });
        expect(fresh.service.onModuleInit()).toBeUndefined();
        const userHex = await h.member();

        // FINDING: `claim` reads the member's rows (`loadState`) BEFORE it
        // awaits `ensureStorageReady`, so on a schema with no table the first
        // claim fails on that read with 42P01 (undefined_table), not with the
        // migration-naming message of `ensureStorage`, which a claim never
        // reaches here. Still fail-closed: nothing is written. On MongoDB the
        // same read of a missing collection is empty, and `ensureStorage`
        // then builds the fence. The helpful message needs `ensureStorage`
        // called at start (the service's `onModuleInit` does, and logs it).
        const missing = await fresh.service
          .claim(userHex, bangkokNoon(BASE_DAY))
          .then(
            () => undefined,
            (e: unknown) => e,
          );
        expect(missing).toBeDefined();
        // Prisma wraps the driver's error (P2010 for a raw statement); the
        // SQLSTATE is read from where Prisma puts it.
        expect(sqlStateOf(missing)).toBe('42P01');
        await expect(fresh.checkins.ensureStorage()).rejects.toThrow(
          /migration 0002/,
        );
        const found = await side.reads.query(
          `SELECT to_regclass('"${schema}".daily_checkins') AS t`,
        );
        expect(found.rows).toEqual([{ t: null }]);

        await side.applyMigration('0002_daily_checkins.sql', schema);
        await side.applyMigration('0003_points.sql', schema);
        await side.applyMigration(
          '0004_daily_checkin_first_claim_fences.sql',
          schema,
        );
        const granted = await fresh.service.claim(
          userHex,
          bangkokNoon(BASE_DAY),
        );
        expect(granted.replayed).toBe(false);
        expect(await sqlCounts(side, userHex, schema)).toEqual({
          checkins: 1,
          points: 1,
        });
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe('kill switch and fail-closed configuration', () => {
    it('DAILY_CHECKIN_ENABLED off answers 404 and writes nothing, for claim and status', async () => {
      const userHex = await h.member();
      process.env.DAILY_CHECKIN_ENABLED = '0';
      await expect(
        claim(userHex, bangkokNoon(BASE_DAY)),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        pg.service.getStatus(userHex, bangkokNoon(BASE_DAY)),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect((await counts(userHex)).checkins).toBe(0);
    });

    for (const schedule of [
      undefined,
      '5,10,15,20,25,35',
      '5,10,15,20,25,35,51',
      '5,10,15,20,25,35,50,5',
      '0,10,15,20,25,35,50',
      '5,10,15,20,25,35,5e1',
      '5,10,15,20,25,35,{"$gt":""}',
    ]) {
      it(`schedule ${JSON.stringify(schedule)} answers 503 and grants nothing`, async () => {
        if (schedule === undefined) delete process.env.DAILY_CHECKIN_SCHEDULE;
        else process.env.DAILY_CHECKIN_SCHEDULE = schedule;
        const userHex = await h.member();
        const error = await claim(userHex, bangkokNoon(BASE_DAY)).catch(
          (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(HttpException);
        expect((error as HttpException).getStatus()).toBe(503);
        expect(await counts(userHex)).toEqual({ checkins: 0, points: 0 });
      });
    }
  });
});
