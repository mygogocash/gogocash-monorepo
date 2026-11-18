import { ConflictException } from '@nestjs/common';

import { Lease, type LeasePort } from 'src/data-access/lease.port';

import {
  DAILY_POINTS_CRON_RETRY_MS,
  DAILY_POINTS_CRON_WAIT_MS,
  DAILY_POINTS_FENCE_TIMING,
  DAILY_POINTS_LEASE_KEY,
  DAILY_POINTS_LEASE_MS,
  DAILY_POINTS_LEASE_RENEW_MS,
  DAILY_POINTS_RUN_IN_PROGRESS,
  DailyPointsLeaseLostError,
  UNFENCED_DAILY_POINTS_RUN,
  isDailyPointsFenceEnabled,
  runDailyPointsFenced,
  type DailyPointsRun,
} from './daily-points-run-fence';

/**
 * #6403: the daily points fence on a stand-in lease store, with the shipped
 * timing under fake timers: the 15 s renewal, and the cron's try every 15 s
 * for 30 minutes. The real store and both trees are in
 * tasksService.overlap.mongo.spec.ts.
 */

const SWITCH = 'DAILY_POINTS_FENCE_ENABLED';

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function stubLeases() {
  const lease = new Lease(DAILY_POINTS_LEASE_KEY, 'token-1', 60_000);
  const leases = {
    acquire: jest.fn(async (): Promise<Lease | null> => lease),
    renew: jest.fn(async (): Promise<boolean> => true),
    release: jest.fn(async (): Promise<boolean> => true),
    assertHeld: jest.fn(),
    assertInRun: jest.fn(),
    storageReady: jest.fn(),
  };
  return { lease, leases };
}

function stubLogger() {
  return { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

describe('the daily points run fence (#6403)', () => {
  const saved = process.env[SWITCH];
  afterEach(() => {
    if (saved === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = saved;
    jest.useRealTimers();
  });

  it('keeps the shipped numbers: one key, 60 s, renewed every 15 s, and the cron tries every 15 s for 30 minutes', () => {
    expect({
      key: DAILY_POINTS_LEASE_KEY,
      leaseMs: DAILY_POINTS_LEASE_MS,
      renewMs: DAILY_POINTS_LEASE_RENEW_MS,
      retryMs: DAILY_POINTS_CRON_RETRY_MS,
      waitMs: DAILY_POINTS_CRON_WAIT_MS,
      code: DAILY_POINTS_RUN_IN_PROGRESS,
      timing: DAILY_POINTS_FENCE_TIMING,
    }).toEqual({
      key: 'point:daily-points:v1',
      leaseMs: 60_000,
      renewMs: 15_000,
      retryMs: 15_000,
      waitMs: 1_800_000,
      code: 'DAILY_POINTS_RUN_IN_PROGRESS',
      timing: {
        leaseMs: 60_000,
        renewEveryMs: 15_000,
        cronRetryEveryMs: 15_000,
        cronWaitMs: 1_800_000,
      },
    });
  });

  it('is on only for the literal 1', () => {
    const spellings = [undefined, '', '0', 'true', ' 1', '1 ', 'yes', '1'];
    expect(
      spellings.map((value) =>
        isDailyPointsFenceEnabled(
          value === undefined ? {} : { [SWITCH]: value },
        ),
      ),
    ).toEqual([false, false, false, false, false, false, false, true]);
    delete process.env[SWITCH];
    expect(isDailyPointsFenceEnabled()).toBe(false);
    process.env[SWITCH] = '1';
    expect(isDailyPointsFenceEnabled()).toBe(true);
  });

  it.each([[undefined], ['0'], ['true']])(
    'with the switch at %p, runs the work unfenced and never touches the lease store, even with none wired',
    async (value) => {
      if (value === undefined) delete process.env[SWITCH];
      else process.env[SWITCH] = value;
      const { leases } = stubLeases();
      const logger = stubLogger();
      const work = jest.fn(async (run: DailyPointsRun) => {
        run.stopIfLeaseLost();
        return 'ran';
      });

      await expect(
        runDailyPointsFenced(
          {
            leases: leases as never,
            logger,
            timing: DAILY_POINTS_FENCE_TIMING,
          },
          'manual',
          work,
        ),
      ).resolves.toBe('ran');
      await expect(
        runDailyPointsFenced(
          { leases: undefined, logger, timing: DAILY_POINTS_FENCE_TIMING },
          'cron',
          work,
        ),
      ).resolves.toBe('ran');

      expect(work.mock.calls).toEqual([
        [UNFENCED_DAILY_POINTS_RUN],
        [UNFENCED_DAILY_POINTS_RUN],
      ]);
      expect([
        leases.acquire.mock.calls.length,
        leases.renew.mock.calls.length,
        leases.release.mock.calls.length,
      ]).toEqual([0, 0, 0]);
      expect(
        [logger.log, logger.warn, logger.error].map((f) => f.mock.calls),
      ).toEqual([[], [], []]);
    },
  );

  describe('with DAILY_POINTS_FENCE_ENABLED=1', () => {
    beforeEach(() => {
      process.env[SWITCH] = '1';
    });

    const run = (
      leases: Partial<LeasePort> | undefined,
      caller: 'manual' | 'cron',
      work: (fence: DailyPointsRun) => Promise<unknown>,
      logger = stubLogger(),
    ) =>
      runDailyPointsFenced(
        {
          leases: leases as LeasePort | undefined,
          logger,
          timing: DAILY_POINTS_FENCE_TIMING,
        },
        caller,
        work,
      );

    it('refuses the run with a logged error when no lease store is wired, and runs nothing', async () => {
      const logger = stubLogger();
      const work = jest.fn();
      const refusal =
        'Daily points run refused: DAILY_POINTS_FENCE_ENABLED=1 but no lease store is wired, so the run would not be fenced.';

      await expect(run(undefined, 'manual', work, logger)).rejects.toThrow(
        refusal,
      );
      await expect(run(undefined, 'cron', work, logger)).rejects.toThrow(
        refusal,
      );

      expect(work).not.toHaveBeenCalled();
      expect(logger.error.mock.calls).toEqual([[refusal], [refusal]]);
    });

    it('takes the lease for 60 s, runs the work, and releases that lease after it', async () => {
      const { lease, leases } = stubLeases();
      const order: string[] = [];
      leases.acquire.mockImplementation(async () => {
        order.push('acquire');
        return lease;
      });
      leases.release.mockImplementation(async () => {
        order.push('release');
        return true;
      });

      await expect(
        run(leases, 'manual', async () => {
          order.push('work');
          return { scanned: 1 };
        }),
      ).resolves.toEqual({ scanned: 1 });

      expect(order).toEqual(['acquire', 'work', 'release']);
      expect(leases.acquire.mock.calls).toEqual([
        ['point:daily-points:v1', 60_000],
      ]);
      expect(leases.release.mock.calls).toEqual([[lease]]);
    });

    it('releases the lease when the work throws, and the error the work threw is the one thrown', async () => {
      const { lease, leases } = stubLeases();
      const failure = new Error('Purchase payout: 1 purchase(s) failed');

      await expect(
        run(leases, 'manual', async () => {
          throw failure;
        }),
      ).rejects.toBe(failure);

      expect(leases.release.mock.calls).toEqual([[lease]]);
    });

    it.each([['manual'], ['cron']] as const)(
      'lets a store failure at the take fail the %s run as it is, with no retry, no work and no release',
      async (caller) => {
        const { leases } = stubLeases();
        const storeDown = Object.assign(new Error('not primary'), {
          name: 'MongoServerError',
        });
        leases.acquire.mockRejectedValue(storeDown);
        const work = jest.fn();

        await expect(run(leases, caller, work)).rejects.toBe(storeDown);

        expect(leases.acquire).toHaveBeenCalledTimes(1);
        expect(work).not.toHaveBeenCalled();
        expect(leases.release).not.toHaveBeenCalled();
      },
    );

    it('answers a manual call that meets a run with 409 DAILY_POINTS_RUN_IN_PROGRESS, after one try, and runs nothing', async () => {
      const { leases } = stubLeases();
      leases.acquire.mockResolvedValue(null);
      const work = jest.fn();
      const logger = stubLogger();

      const refusal = await run(leases, 'manual', work, logger).catch(
        (error: unknown) => error,
      );

      expect(refusal).toBeInstanceOf(ConflictException);
      expect([
        (refusal as ConflictException).getStatus(),
        (refusal as ConflictException).getResponse(),
      ]).toEqual([
        409,
        {
          code: 'DAILY_POINTS_RUN_IN_PROGRESS',
          message:
            'A daily points run is already in progress. Nothing was run. Try again when it has finished.',
        },
      ]);
      expect(leases.acquire).toHaveBeenCalledTimes(1);
      expect(leases.release).not.toHaveBeenCalled();
      expect(work).not.toHaveBeenCalled();
      expect(
        [logger.log, logger.warn, logger.error].map((f) => f.mock.calls),
      ).toEqual([[], [], []]);
    });

    it('lets the cron wait for a run in progress: one line, a try every 15 s, and the run once the lease is free', async () => {
      jest.useFakeTimers();
      const { lease, leases } = stubLeases();
      leases.acquire
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(lease);
      const logger = stubLogger();
      const work = jest.fn(async () => 'ran');

      const outcome = run(leases, 'cron', work, logger);
      await jest.advanceTimersByTimeAsync(0);
      expect(leases.acquire).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(14_999);
      expect(leases.acquire).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(leases.acquire).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(15_000);

      await expect(outcome).resolves.toBe('ran');
      expect(leases.acquire).toHaveBeenCalledTimes(3);
      expect(logger.warn.mock.calls).toEqual([
        [
          'Daily points cron: another run holds the lease (point:daily-points:v1). Trying again every 15 s for up to 30 min.',
        ],
      ]);
      expect(logger.log.mock.calls).toEqual([
        ['Daily points cron: took the lease on try 3, after waiting 30 s.'],
      ]);
      expect(leases.release.mock.calls).toEqual([[lease]]);
    });

    it('gives the cron 121 tries, 15 s apart, then fails the night with the reason and runs nothing', async () => {
      jest.useFakeTimers();
      const { leases } = stubLeases();
      leases.acquire.mockResolvedValue(null);
      const logger = stubLogger();
      const work = jest.fn();
      const reason =
        "Daily points cron: another run still held the lease (point:daily-points:v1) after 30 min, so tonight's run did not start.";

      const outcome = run(leases, 'cron', work, logger).then(
        () => 'resolved',
        (error: Error) => error.message,
      );
      await jest.advanceTimersByTimeAsync(0);
      expect(leases.acquire).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(15_000 * 60);
      expect(leases.acquire).toHaveBeenCalledTimes(61);
      await jest.advanceTimersByTimeAsync(15_000 * 60 - 1);
      expect(leases.acquire).toHaveBeenCalledTimes(120);
      await jest.advanceTimersByTimeAsync(1);

      await expect(outcome).resolves.toBe(reason);
      expect(leases.acquire).toHaveBeenCalledTimes(121);
      await jest.advanceTimersByTimeAsync(60_000);
      expect(leases.acquire).toHaveBeenCalledTimes(121);
      expect(work).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.error.mock.calls).toEqual([[reason]]);
    });

    it('renews the lease for 60 s every 15 s while the run lasts, and stops renewing once it ends', async () => {
      jest.useFakeTimers();
      const { lease, leases } = stubLeases();
      const finish = deferred<void>();

      const outcome = run(leases, 'manual', () => finish.promise);
      await jest.advanceTimersByTimeAsync(44_999);
      expect(leases.renew.mock.calls).toEqual([
        [lease, 60_000],
        [lease, 60_000],
      ]);
      await jest.advanceTimersByTimeAsync(1);
      expect(leases.renew).toHaveBeenCalledTimes(3);
      finish.resolve();
      await outcome;
      await jest.advanceTimersByTimeAsync(60_000);
      expect(leases.renew).toHaveBeenCalledTimes(3);
    });

    it.each([
      ['refused', async () => false, 'another run holds it now'],
      [
        'failed',
        async () => {
          throw Object.assign(new Error('connection reset'), {
            name: 'MongoNetworkError',
          });
        },
        'the renewal failed: MongoNetworkError',
      ],
    ])(
      'stops the run at its next check once a renewal is %s, and says so',
      async (_how, renewal, why) => {
        jest.useFakeTimers();
        const { lease, leases } = stubLeases();
        leases.renew.mockImplementation(renewal as () => Promise<boolean>);
        const logger = stubLogger();
        const checks: string[] = [];
        const rowHeld = deferred<void>();

        const outcome = run(
          leases,
          'manual',
          async (fence) => {
            fence.stopIfLeaseLost();
            checks.push('row 1');
            await rowHeld.promise;
            fence.stopIfLeaseLost();
            checks.push('row 2');
          },
          logger,
        ).catch((error: unknown) => error);
        await jest.advanceTimersByTimeAsync(15_000);
        rowHeld.resolve();

        expect(await outcome).toBeInstanceOf(DailyPointsLeaseLostError);
        expect((await outcome) as Error).toMatchObject({
          message:
            'The daily points run lost its lease (point:daily-points:v1) and stopped before its next step.',
        });
        expect(checks).toEqual(['row 1']);
        expect(logger.warn.mock.calls).toEqual([
          [
            `Daily points lease (point:daily-points:v1) lost: ${why}. The run stops before its next step.`,
          ],
        ]);
        // Released all the same: the token matches only this run's own take.
        expect(leases.release.mock.calls).toEqual([[lease]]);
      },
    );

    it('waits for a renewal in flight before it releases, so no renewal lands after the release', async () => {
      jest.useFakeTimers();
      const { lease, leases } = stubLeases();
      const renewal = deferred<boolean>();
      const order: string[] = [];
      leases.renew.mockImplementation(async () => {
        order.push('renew sent');
        const renewed = await renewal.promise;
        order.push('renew answered');
        return renewed;
      });
      leases.release.mockImplementation(async () => {
        order.push('release');
        return true;
      });
      const finish = deferred<void>();

      const outcome = run(leases, 'manual', () => finish.promise);
      await jest.advanceTimersByTimeAsync(15_000);
      finish.resolve();
      await jest.advanceTimersByTimeAsync(0);
      expect(order).toEqual(['renew sent']);
      renewal.resolve(true);
      await outcome;

      expect(order).toEqual(['renew sent', 'renew answered', 'release']);
      expect(leases.release.mock.calls).toEqual([[lease]]);
    });

    it('fails a run that finished when its release finds the lease taken: another run may have overlapped its last writes', async () => {
      const { leases } = stubLeases();
      leases.release.mockResolvedValue(false);
      const logger = stubLogger();

      await expect(
        run(leases, 'manual', async () => 'done', logger),
      ).rejects.toBeInstanceOf(DailyPointsLeaseLostError);
      expect(logger.warn.mock.calls).toEqual([
        [
          'Daily points lease (point:daily-points:v1) lost: it had expired before the run ended. The run stops before its next step.',
        ],
      ]);
    });

    it('keeps the outcome of the run when the release itself fails, and says the lease frees itself', async () => {
      const { leases } = stubLeases();
      leases.release.mockRejectedValue(
        Object.assign(new Error('not primary'), { name: 'MongoServerError' }),
      );
      const logger = stubLogger();

      await expect(
        run(leases, 'manual', async () => 'done', logger),
      ).resolves.toBe('done');
      expect(logger.warn.mock.calls).toEqual([
        [
          'Daily points lease (point:daily-points:v1) could not be released (MongoServerError); it frees itself within 1 min.',
        ],
      ]);
    });
  });
});
