import { Logger } from '@nestjs/common';

import {
  RewardedAdsSettlementCron,
  SETTLEMENT_RUN_BOUND_MS,
} from './rewarded-ads-settlement.cron';

/** A settlement the test finishes by hand, counting how often it started. */
function deferredSettlement() {
  let finish: () => void = () => undefined;
  let fail: (error: unknown) => void = () => undefined;
  const settleUnsettledPermits = jest.fn(
    () =>
      new Promise<unknown>((resolve, reject) => {
        finish = () => resolve({ scanned: 0 });
        fail = reject;
      }),
  );
  return {
    settleUnsettledPermits,
    finish: () => finish(),
    fail: (error: unknown) => fail(error),
  };
}

/** The stop signal the cron handed to the run it started `n`th (from 0). */
function signalOf(
  ads: ReturnType<typeof deferredSettlement>,
  n: number,
): AbortSignal {
  const call = ads.settleUnsettledPermits.mock.calls[n] as unknown[];
  const limits = call[1] as { signal?: AbortSignal } | undefined;
  if (!limits?.signal) throw new Error('the cron passes the run a stop signal');
  return limits.signal;
}

describe('RewardedAdsSettlementCron', () => {
  const previous = {
    CRON_ENABLED: process.env.CRON_ENABLED,
    SCHEDULER_LOCK_ENABLED: process.env.SCHEDULER_LOCK_ENABLED,
  };

  beforeEach(() => {
    // With this switch at `1` the gate also asks the scheduler lock (#6357),
    // which no case here holds: a shell that sets it would stop every run.
    delete process.env.SCHEDULER_LOCK_ENABLED;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('runs nothing on the stack that does not own the crons', async () => {
    process.env.CRON_ENABLED = 'false';
    const ads = deferredSettlement();
    const cron = new RewardedAdsSettlementCron(ads as never);

    await cron.run();
    expect(ads.settleUnsettledPermits).not.toHaveBeenCalled();
  });

  it('starts one run at a time: a tick during a run skips', async () => {
    delete process.env.CRON_ENABLED;
    const ads = deferredSettlement();
    const cron = new RewardedAdsSettlementCron(ads as never);

    const first = cron.run();
    await cron.run();
    expect(ads.settleUnsettledPermits).toHaveBeenCalledTimes(1);

    ads.finish();
    await first;
    const next = cron.run();
    expect(ads.settleUnsettledPermits).toHaveBeenCalledTimes(2);
    ads.finish();
    await next;
  });

  it('logs a failed run by its class and code only, and runs again next tick', async () => {
    delete process.env.CRON_ENABLED;
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const ads = deferredSettlement();
    const cron = new RewardedAdsSettlementCron(ads as never);

    const failed = cron.run();
    ads.fail(
      Object.assign(new Error('connect ECONNREFUSED db.example.test'), {
        code: 'ECONNREFUSED',
      }),
    );
    await expect(failed).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      'rewarded_ads_settlement_run_failed name=Error code=ECONNREFUSED',
    );

    const next = cron.run();
    expect(ads.settleUnsettledPermits).toHaveBeenCalledTimes(2);
    ads.finish();
    await next;
  });

  describe('a run the database never answers (#9046 review)', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      delete process.env.CRON_ENABLED;
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    it('holds the guard until its bound, then frees it and logs it, so the next tick runs', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      // Never settles: a page read with no answer from the database.
      const ads = deferredSettlement();
      const cron = new RewardedAdsSettlementCron(ads as never);

      const stuck = cron.run();
      await jest.advanceTimersByTimeAsync(SETTLEMENT_RUN_BOUND_MS - 1);
      await cron.run();
      expect(ads.settleUnsettledPermits).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(1);
      await expect(stuck).resolves.toBeUndefined();
      expect(error).toHaveBeenCalledWith(
        `rewarded_ads_settlement_run_timed_out bound_ms=${SETTLEMENT_RUN_BOUND_MS}`,
      );

      const next = cron.run();
      expect(ads.settleUnsettledPermits).toHaveBeenCalledTimes(2);
      ads.finish();
      await next;
    });

    it('tells the run to stop at its bound, so it starts nothing more once a later run may own the walk', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const ads = deferredSettlement();
      const cron = new RewardedAdsSettlementCron(ads as never);

      const stuck = cron.run();
      const stop = signalOf(ads, 0);
      await jest.advanceTimersByTimeAsync(SETTLEMENT_RUN_BOUND_MS - 1);
      expect(stop.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(stop.aborted).toBe(true);
      await stuck;
    });

    it('never tells a run that finished in time to stop', async () => {
      const ads = deferredSettlement();
      const cron = new RewardedAdsSettlementCron(ads as never);

      const run = cron.run();
      const stop = signalOf(ads, 0);
      ads.finish();
      await run;
      await jest.advanceTimersByTimeAsync(SETTLEMENT_RUN_BOUND_MS);
      expect(stop.aborted).toBe(false);
    });

    it('bounds a run under the 10-minute tick, and leaves no timer behind a run that finishes', async () => {
      expect(SETTLEMENT_RUN_BOUND_MS).toBeGreaterThan(0);
      expect(SETTLEMENT_RUN_BOUND_MS).toBeLessThan(10 * 60_000);
      const ads = deferredSettlement();
      const cron = new RewardedAdsSettlementCron(ads as never);

      const run = cron.run();
      expect(jest.getTimerCount()).toBe(1);
      ads.finish();
      await run;
      expect(jest.getTimerCount()).toBe(0);
    });
  });
});
