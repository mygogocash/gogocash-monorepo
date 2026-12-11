import { Logger } from '@nestjs/common';

import { RewardedAdsSettlementCron } from './rewarded-ads-settlement.cron';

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

describe('RewardedAdsSettlementCron', () => {
  const previous = process.env.CRON_ENABLED;

  afterEach(() => {
    jest.restoreAllMocks();
    if (previous === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = previous;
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
});
