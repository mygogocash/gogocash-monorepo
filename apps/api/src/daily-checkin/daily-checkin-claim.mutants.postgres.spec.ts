import { Logger } from '@nestjs/common';
import mongoose from 'mongoose';

import type { Pool } from 'pg';

import {
  MAX_ATTEMPTS,
  PostgresTransactionAdapter,
  postgresClientOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
} from 'src/test-support/local-postgres';

import {
  addDays,
  bangkokMidnight,
  bangkokNoon,
  connectReplicaSet,
  enableDailyRewards,
  makeHarness,
  restoreEnv,
  settleAll,
  snapshotEnv,
  type EnvSnapshot,
  type Harness,
} from './testing/daily-checkin-mongo-harness';
import type { DailyCheckinPort } from './daily-checkin.port';
import {
  buildClaimSide,
  buildContendedSide,
  contentionSize,
  sqlCheckins,
  sqlCounts,
  sqlPoints,
  sqlSeedRun,
  startPostgresSide,
  summariseRuns,
  tracePool,
  type ClaimSide,
  type PoolTrace,
  type PostgresSide,
} from './testing/daily-checkin-postgres-harness';

/**
 * #6602 Part 5, mutants by hand: what protects the claim on PostgreSQL. These
 * are evidence about the design, not fixes, and nothing here edits the
 * transaction adapter or a migration file.
 *
 * (a) READ COMMITTED instead of REPEATABLE READ, by a wrapper on the pool's
 *     connections that rewrites only the isolation statement the Prisma
 *     transaction adapter sends after Prisma's `BEGIN` (`tracePool`; the same
 *     seam #6621's own spec uses for COMMIT and ROLLBACK, so no file of that
 *     adapter is edited). Does the 200 parallel claim, or the D / D+1 claim,
 *     stop being safe?
 * (b) the check-in's unique constraint dropped from the spec's own schema.
 * (c) the Point key's unique index dropped instead.
 * (d) both dropped: the control that shows what each one was holding.
 *
 * Every claim of the file is evidence, so each mutant is proven to be applied
 * before what it breaks is counted: (a) opens a transaction through the
 * wrapper and asks the server (`SHOW transaction_isolation`: `read committed`;
 * through the stand-in alone, `repeatable read`), and counts the rewrites of
 * the `BEGIN` statement against the transactions opened. What a mutant breaks
 * is a race, so it is asserted with a stated bound: a case repeats fresh
 * rounds, up to MAX_ROUNDS, until it sees the break, and FAILS if it never
 * does (it does not pass on a lucky quiet run, and it is not weakened to
 * `>= 0`). Needs a real MongoDB (for the `User` model) and the throwaway
 * PostgreSQL.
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
  console.warn(`[daily check-in claim mutants spec] skipped: ${reason}`);
}

type DailyResponse = Awaited<ReturnType<ClaimSide['service']['claim']>>;

const BASE_DAY = '2026-09-01';
const PARALLEL = 200;
const POOL_MAX = 10;
const READ_COMMITTED = 'SET LOCAL TRANSACTION ISOLATION LEVEL READ COMMITTED';
/**
 * The bound on fresh rounds a race case may take to show its break. One round
 * of 100 members showed 72 broken chains in the first run; the chance that
 * five rounds all show none is nil, and a case that really never breaks fails.
 */
const MAX_ROUNDS = 5;

suite('Daily Rewards claim on PostgreSQL: what protects it (mutants)', () => {
  jest.setTimeout(240_000);

  const database = `daily_checkin_mutants_${process.pid}_${Date.now()}`;
  const mongo = mongoUri ? localMongoDatabaseUri(mongoUri, database) : '';
  let connection: mongoose.Connection;
  let h: Harness;
  let side: PostgresSide;
  let env: EnvSnapshot;
  let warnLog: jest.SpyInstance;
  let errorLog: jest.SpyInstance;

  beforeAll(async () => {
    env = snapshotEnv();
    connection = await connectReplicaSet(mongo, database);
    h = await makeHarness(connection, 'dc_mutants');
    side = await startPostgresSide(POOL_MAX);
  });

  afterAll(async () => {
    await side?.stop();
    await connection?.dropDatabase();
    await connection?.close();
    restoreEnv(env);
  });

  beforeEach(() => {
    enableDailyRewards();
    warnLog = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => {
    warnLog.mockRestore();
    errorLog.mockRestore();
  });

  const stats = (claims: ClaimSide) => {
    const runs = claims.transactions.attemptsPerRun;
    return {
      runs: runs.length,
      fnRuns: runs.reduce((a, b) => a + b, 0),
      maxAttemptsForOneClaim: runs.length ? Math.max(...runs) : 0,
    };
  };

  /** Every transaction opened sent the rewritten isolation statement. */
  function expectEveryIsolationRewritten(claims: ClaimSide, trace: PoolTrace) {
    const { fnRuns } = stats(claims);
    expect(fnRuns).toBeGreaterThan(0);
    expect(trace.rewrittenIsolations).toBe(trace.isolationStatements);
    expect(trace.isolationStatements).toBe(fnRuns);
    expect(trace.begins).toBe(fnRuns);
  }

  /** A pool of its own (ended by `done`), traced, optionally rewritten. */
  function tracedSidePool(max: number, rewrite?: string) {
    const pool: Pool = side.server.newPool(max);
    const trace = tracePool(pool, rewrite);
    return { pool, trace, done: () => pool.end().catch(() => undefined) };
  }

  describe('(a) READ COMMITTED instead of REPEATABLE READ', () => {
    it('the mutant is really applied: a transaction opened through the wrapper is READ COMMITTED, one through an unwrapped pool REPEATABLE READ, and every isolation statement is rewritten', async () => {
      const isolationIn = async (rewrite?: string) => {
        const traced = tracedSidePool(2, rewrite);
        try {
          const level = await new PostgresTransactionAdapter(traced.pool).run(
            async (tx) => {
              const rows = await postgresClientOf(tx).$queryRawUnsafe<
                { transaction_isolation: string }[]
              >('SHOW transaction_isolation');
              return rows[0].transaction_isolation;
            },
          );
          return { level, trace: traced.trace };
        } finally {
          await traced.done();
        }
      };
      const wrapped = await isolationIn(READ_COMMITTED);
      expect(wrapped.level).toBe('read committed');
      expect(wrapped.trace.begins).toBe(1);
      expect(wrapped.trace.isolationStatements).toBe(1);
      expect(wrapped.trace.rewrittenIsolations).toBe(1);

      const plain = await isolationIn();
      expect(plain.level).toBe('repeatable read');
      expect(plain.trace.begins).toBe(1);
      expect(plain.trace.isolationStatements).toBe(1);
      expect(plain.trace.rewrittenIsolations).toBe(0);
    });

    it('200 parallel claims by one member still commit one row and one Point (the unique keys hold it)', async () => {
      const traced = tracedSidePool(POOL_MAX, READ_COMMITTED);
      const claims = await buildClaimSide(side, h.userModel, {
        pool: traced.pool,
      });
      const userHex = await h.member();
      const now = bangkokNoon(BASE_DAY);

      let outcome: Awaited<ReturnType<typeof settleAll<DailyResponse>>>;
      try {
        outcome = await settleAll(
          Array.from({ length: PARALLEL }, () =>
            claims.service.claim(userHex, now),
          ),
        );
      } finally {
        await traced.done();
      }
      const { fulfilled, rejected } = outcome;

      expect(rejected).toEqual([]);
      expect(fulfilled.filter((r) => !r.replayed)).toHaveLength(1);
      expect(await sqlCounts(side, userHex)).toEqual({
        checkins: 1,
        points: 1,
      });
      expect(stats(claims).maxAttemptsForOneClaim).toBeLessThanOrEqual(
        MAX_ATTEMPTS,
      );
      expectEveryIsolationRewritten(claims, traced.trace);
      console.log(
        `[claim-mutant] READ COMMITTED, 200 parallel one member: ${JSON.stringify(
          {
            responses: {
              grant: fulfilled.filter((r) => !r.replayed).length,
              replayed: fulfilled.filter((r) => r.replayed).length,
              error: rejected.length,
            },
            ...stats(claims),
            begins: traced.trace.begins,
            rewrittenIsolations: traced.trace.rewrittenIsolations,
            sqlstates: traced.trace.errorsByCode,
          },
        )}`,
      );
    });

    /**
     * The same race, on the adapter as it is (REPEATABLE READ) and with READ
     * COMMITTED: members whose D and D+1 claims run together. A broken chain is
     * a pair of consecutive days whose later row is not the D2 machine's next
     * step after the earlier one (a missed day recorded where there was none).
     * One round is `MEMBERS` fresh members; the totals add up over rounds.
     */
    async function raceAcrossMidnight(
      label: string,
      claims: ClaimSide,
      maxRounds: number,
      untilBroken: boolean,
    ) {
      const MEMBERS = 100;
      const total = {
        rounds: 0,
        brokenChains: 0,
        pointsMismatch: 0,
        duplicateDays: 0,
        granted: 0,
        refused: 0,
        rejected: [] as unknown[],
      };
      for (let round = 0; round < maxRounds; round += 1) {
        if (untilBroken && total.brokenChains > 0) break;
        total.rounds += 1;
        const dDay = addDays(
          BASE_DAY,
          (label === 'repeatable-read' ? 200 : 300) + round * 3,
        );
        const members = await Promise.all(
          Array.from({ length: MEMBERS }, () => h.member()),
        );
        for (const userHex of members) {
          await sqlSeedRun(side, userHex, addDays(dDay, -1), 3);
        }
        const midnight = bangkokMidnight(addDays(dDay, 1));
        const lastMs = new Date(midnight.getTime() - 1);
        const { fulfilled, rejected } = await settleAll(
          members.flatMap((userHex, i) =>
            i % 2 === 0
              ? [
                  claims.service.claim(userHex, lastMs),
                  claims.service.claim(userHex, midnight),
                ]
              : [
                  claims.service.claim(userHex, midnight),
                  claims.service.claim(userHex, lastMs),
                ],
          ),
        );
        total.granted += fulfilled.length;
        total.refused += rejected.length;
        total.rejected.push(...rejected);
        for (const userHex of members) {
          const rows = await sqlCheckins(side, userHex);
          const { checkins, points } = await sqlCounts(side, userHex);
          if (points !== checkins - 3) total.pointsMismatch += 1;
          if (new Set(rows.map((r) => r.day_key)).size !== rows.length) {
            total.duplicateDays += 1;
          }
          let broken = false;
          for (let i = 1; i < rows.length; i += 1) {
            const prev = rows[i - 1];
            const row = rows[i];
            if (addDays(prev.day_key, 1) !== row.day_key) continue;
            const expectedDay = prev.cycle_day === 7 ? 1 : prev.cycle_day + 1;
            if (
              row.cycle_day !== expectedDay ||
              row.streak_length !== prev.streak_length + 1
            ) {
              broken = true;
            }
          }
          if (broken) total.brokenChains += 1;
        }
      }
      console.log(
        `[claim-mutant] ${label}, D and D+1 in parallel, ${MEMBERS} members x ${total.rounds} round(s): ${JSON.stringify(
          { ...total, rejected: total.rejected.length, ...stats(claims) },
        )}`,
      );
      return total;
    }

    it('D and D+1 in parallel: REPEATABLE READ keeps every chain whole; READ COMMITTED breaks chains', async () => {
      const repeatableTrace = tracedSidePool(POOL_MAX);
      const repeatableClaims = await buildClaimSide(side, h.userModel, {
        pool: repeatableTrace.pool,
      });
      let repeatable: Awaited<ReturnType<typeof raceAcrossMidnight>>;
      try {
        repeatable = await raceAcrossMidnight(
          'repeatable-read',
          repeatableClaims,
          1,
          false,
        );
      } finally {
        await repeatableTrace.done();
      }
      expect(repeatable.brokenChains).toBe(0);
      expect(repeatable.pointsMismatch).toBe(0);
      expect(repeatable.duplicateDays).toBe(0);
      // No isolation statement was rewritten: this arm is the adapter as it is.
      expect(repeatableTrace.trace.rewrittenIsolations).toBe(0);
      expect(repeatableTrace.trace.isolationStatements).toBe(
        stats(repeatableClaims).fnRuns,
      );

      const committedTrace = tracedSidePool(POOL_MAX, READ_COMMITTED);
      const committedClaims = await buildClaimSide(side, h.userModel, {
        pool: committedTrace.pool,
      });
      let committed: Awaited<ReturnType<typeof raceAcrossMidnight>>;
      try {
        committed = await raceAcrossMidnight(
          'read-committed',
          committedClaims,
          MAX_ROUNDS,
          true,
        );
      } finally {
        await committedTrace.done();
      }
      // Held under READ COMMITTED too: one row per day and one Point per row,
      // because the unique constraints do not depend on the isolation level.
      expect(committed.duplicateDays).toBe(0);
      expect(committed.pointsMismatch).toBe(0);
      // What READ COMMITTED gives up: the snapshot. Two claims plan from the
      // same last row, and a later day is recorded as a reset. Asserted with a
      // stated bound: up to MAX_ROUNDS rounds of 100 members, and it FAILS if
      // none of them shows a broken chain.
      expect(committed.rounds).toBeLessThanOrEqual(MAX_ROUNDS);
      expect(committed.brokenChains).toBeGreaterThan(0);
      // The arm really ran READ COMMITTED: every isolation statement was
      // rewritten, one for each run of `fn`.
      expectEveryIsolationRewritten(committedClaims, committedTrace.trace);
    });
  });

  describe('(b) (c) (d) a unique key dropped from the spec schema', () => {
    const DROP_CHECKIN_KEY =
      'ALTER TABLE $S.daily_checkins DROP CONSTRAINT uniq_daily_checkin_user_day';
    const DROP_POINT_KEY = 'DROP INDEX $S.uniq_point_idempotency_key';

    /**
     * A schema of its own. One claim by another member first, so the service
     * has passed `ensureStorage` (which refuses to start without the
     * constraint); the drop comes after. `make` builds the claim side, so the
     * side that does the racing is the one that did the warm-up.
     */
    async function mutantSchema<C extends ClaimSide>(
      label: string,
      drop: string[],
      make: (schema: string) => Promise<C>,
    ) {
      const schema = await side.freshSchema(label);
      const claims = await make(schema);
      const warmup = await h.member();
      await claims.service.claim(warmup, bangkokNoon(addDays(BASE_DAY, 400)));
      for (const statement of drop) {
        await side.reads.query(statement.replace('$S', `"${schema}"`));
      }
      claims.transactions.reset();
      return { schema, claims };
    }

    const plainClaims = (schema: string) =>
      buildClaimSide(side, h.userModel, { schema });

    /** 200 parallel claims by a fresh member, once, on a mutant schema. */
    async function mutantRound(
      label: string,
      claims: ClaimSide,
      schema: string,
    ) {
      const userHex = await h.member();
      const now = bangkokNoon(BASE_DAY);
      const { fulfilled, rejected } = await settleAll(
        Array.from({ length: PARALLEL }, () =>
          claims.service.claim(userHex, now),
        ),
      );
      const rows = await sqlCounts(side, userHex, schema);
      const grants = fulfilled.filter((r) => !r.replayed).length;
      console.log(
        `[claim-mutant] ${label}, 200 parallel one member: ${JSON.stringify({
          responses: {
            grant: grants,
            replayed: fulfilled.length - grants,
            error: rejected.length,
          },
          rows,
          pointSum: (await sqlPoints(side, userHex, schema)).reduce(
            (sum, p) => sum + p.point,
            0,
          ),
          ...stats(claims),
        })}`,
      );
      return { fulfilled, rejected, rows, grants, schema };
    }

    async function parallelOnMutant(
      label: string,
      schemaLabel: string,
      drop: string[],
    ) {
      const { schema, claims } = await mutantSchema(
        schemaLabel,
        drop,
        plainClaims,
      );
      return mutantRound(label, claims, schema);
    }

    it('(b) without uniq_daily_checkin_user_day, the Point key still stops a double grant; a service started after the drop refuses', async () => {
      const result = await parallelOnMutant(
        'no check-in unique constraint',
        'mb',
        [DROP_CHECKIN_KEY],
      );
      expect(result.rejected).toEqual([]);
      expect(result.rows).toEqual({ checkins: 1, points: 1 });
      expect(result.grants).toBe(1);

      // `ensureStorage` is the guard that remains: a process that boots after
      // the drop will not claim at all.
      const late = await buildClaimSide(side, h.userModel, {
        schema: result.schema,
      });
      await expect(
        late.service.claim(await h.member(), bangkokNoon(BASE_DAY)),
      ).rejects.toThrow(/migration 0002/);
    });

    it('(c) without uniq_point_idempotency_key, the check-in constraint still stops a double grant, and rolls the extra Point back with its row', async () => {
      const result = await parallelOnMutant('no Point unique index', 'mc', [
        DROP_POINT_KEY,
      ]);
      expect(result.rejected).toEqual([]);
      expect(result.rows).toEqual({ checkins: 1, points: 1 });
      expect(result.grants).toBe(1);
    });

    /**
     * The fence of a member's FIRST claim (#6610) now serialises first claims
     * for one member whatever the unique keys are: every first claim writes the
     * member's one fence row, so two open transactions conflict and the loser
     * is re-run. So a fresh member's 200 same-day claims commit one row and
     * one Point even with both keys dropped (MEASURED; the first run of this
     * file, before the fence, showed more than one row). To see what the two
     * keys were holding, the fence is neutralised by a wrapper on the port,
     * (e).
     */
    it('(d) with both dropped, a fresh member still gets one row and one Point: the first-claim fence serialises it', async () => {
      const { schema, claims } = await mutantSchema(
        'md',
        [DROP_CHECKIN_KEY, DROP_POINT_KEY],
        plainClaims,
      );
      const result = await mutantRound('no unique key at all', claims, schema);
      expect(result.rejected).toEqual([]);
      expect(result.rows).toEqual({ checkins: 1, points: 1 });
      expect(result.grants).toBe(1);
    });

    /** The check-in port with `fenceFirstClaim` doing nothing (a mutant of the wiring). */
    const withoutFence = (inner: DailyCheckinPort): DailyCheckinPort =>
      new Proxy(inner, {
        get(target, property, receiver) {
          if (property === 'fenceFirstClaim') {
            return async () => undefined;
          }
          const value = Reflect.get(target, property, receiver) as unknown;
          return typeof value === 'function'
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value;
        },
      });

    it('(e) with both dropped AND the fence write removed, nothing stops it: more than one check-in row and more than one Point row for one member and day', async () => {
      const { schema, claims } = await mutantSchema(
        'me',
        [DROP_CHECKIN_KEY, DROP_POINT_KEY],
        (name) =>
          buildClaimSide(side, h.userModel, {
            schema: name,
            wrapCheckins: withoutFence,
          }),
      );
      // The overlap of a pool of 10 decides how many claims double-write, so
      // a round can in principle be quiet: take fresh rounds (a new member
      // each), up to MAX_ROUNDS, until one shows it, and FAIL if none does.
      let result = await mutantRound('no unique key, no fence', claims, schema);
      for (
        let round = 1;
        round < MAX_ROUNDS &&
        !(result.rows.checkins > 1 && result.rows.points > 1);
        round += 1
      ) {
        expect(result.rejected).toEqual([]);
        result = await mutantRound('no unique key, no fence', claims, schema);
      }
      expect(result.rejected).toEqual([]);
      expect(result.rows.checkins).toBeGreaterThan(1);
      expect(result.rows.points).toBeGreaterThan(1);
      expect(result.grants).toBeGreaterThan(1);
    });

    it('(d) with both dropped and N transactions held open together, the fence still lets one commit: one row, one Point, the others re-run and see it', async () => {
      const size = await contentionSize(side);
      let contended: Awaited<ReturnType<typeof buildContendedSide>> | undefined;
      try {
        const { schema, claims } = await mutantSchema(
          'mdn',
          [DROP_CHECKIN_KEY, DROP_POINT_KEY],
          async (name) =>
            (contended = await buildContendedSide(side, h.userModel, size.n, {
              schema: name,
            })),
        );
        const userHex = await h.member();
        claims.barrier.arm();
        const { fulfilled, rejected } = await settleAll(
          Array.from({ length: size.n }, () =>
            claims.service.claim(userHex, bangkokNoon(BASE_DAY)),
          ),
        );
        expect({
          timedOut: claims.barrier.timedOut,
          arrivalsAtRelease: claims.barrier.arrivalsAtRelease,
        }).toEqual({ timedOut: false, arrivalsAtRelease: size.n });
        expect(rejected).toEqual([]);
        expect(await sqlCounts(side, userHex, schema)).toEqual({
          checkins: 1,
          points: 1,
        });
        expect(fulfilled.filter((r) => !r.replayed)).toHaveLength(1);
        const run = summariseRuns(claims.transactions);
        expect(run.runs).toBe(size.n);
        expect(run.committed).toBe(1);
        console.log(
          `[claim-mutant] no unique key at all, fence on, ${size.n} transactions held open together: ${JSON.stringify(
            {
              n: size.n,
              rows: await sqlCounts(side, userHex, schema),
              grants: fulfilled.filter((r) => !r.replayed).length,
              ...run,
              sqlstates: claims.trace.errorsByCode,
            },
          )}`,
        );
      } finally {
        await contended?.close();
      }
    });

    it('(e) with both dropped, the fence removed and N transactions held open together, every one commits its own row and its own Point', async () => {
      const size = await contentionSize(side);
      let contended: Awaited<ReturnType<typeof buildContendedSide>> | undefined;
      try {
        const { schema, claims } = await mutantSchema(
          'men',
          [DROP_CHECKIN_KEY, DROP_POINT_KEY],
          async (name) =>
            (contended = await buildContendedSide(side, h.userModel, size.n, {
              schema: name,
              wrapCheckins: withoutFence,
            })),
        );
        const userHex = await h.member();
        claims.barrier.arm();
        const { fulfilled, rejected } = await settleAll(
          Array.from({ length: size.n }, () =>
            claims.service.claim(userHex, bangkokNoon(BASE_DAY)),
          ),
        );
        expect({
          timedOut: claims.barrier.timedOut,
          arrivalsAtRelease: claims.barrier.arrivalsAtRelease,
        }).toEqual({ timedOut: false, arrivalsAtRelease: size.n });
        expect(rejected).toEqual([]);
        // Nothing serialises them: all N read an empty history, all plan Day
        // 1, and all N commit a row and a Point for the one day.
        expect(await sqlCounts(side, userHex, schema)).toEqual({
          checkins: size.n,
          points: size.n,
        });
        expect(fulfilled.filter((r) => !r.replayed)).toHaveLength(size.n);
        const run = summariseRuns(claims.transactions);
        expect(run.runs).toBe(size.n);
        expect(run.committed).toBe(size.n);
        console.log(
          `[claim-mutant] no unique key, no fence, ${size.n} transactions held open together: ${JSON.stringify(
            {
              n: size.n,
              rows: await sqlCounts(side, userHex, schema),
              grants: fulfilled.filter((r) => !r.replayed).length,
              ...run,
              sqlstates: claims.trace.errorsByCode,
            },
          )}`,
        );
      } finally {
        await contended?.close();
      }
    });
  });
});
