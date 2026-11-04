import 'reflect-metadata';
import { Logger } from '@nestjs/common';

import { ScheduledRewardPayoutCron } from './scheduled-reward-payout.cron';

const NOTHING = { paid: 0, not_given: 0, failed: 0, retried: 0, skipped: 0 };

describe('ScheduledRewardPayoutCron (#3504 S2)', () => {
  const saved = process.env.CRON_ENABLED;

  beforeEach(() => {
    delete process.env.CRON_ENABLED;
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (saved === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = saved;
  });

  function makeCron(payDue = jest.fn().mockResolvedValue(NOTHING)) {
    return { cron: new ScheduledRewardPayoutCron({ payDue } as never), payDue };
  }

  it('runs every minute at second 15, so a due payout pays within 5 minutes', () => {
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        ScheduledRewardPayoutCron.prototype.run,
      ),
    ).toMatchObject({ cronTime: '15 * * * * *' });
  });

  it('given this stack owns the crons > then it asks the service to pay what is due', async () => {
    const { cron, payDue } = makeCron();

    await cron.run();

    expect(payDue).toHaveBeenCalledTimes(1);
    expect(payDue).toHaveBeenCalledWith();
  });

  it('given CRON_ENABLED=false > then it does nothing, so only one stack pays', async () => {
    process.env.CRON_ENABLED = 'false';
    const { cron, payDue } = makeCron();

    await cron.run();

    expect(payDue).not.toHaveBeenCalled();
  });

  it('given the service fails > then the tick does not throw, and the next tick tries again', async () => {
    const { cron, payDue } = makeCron(
      jest
        .fn()
        .mockRejectedValueOnce(new Error('database down'))
        .mockResolvedValue(NOTHING),
    );

    await expect(cron.run()).resolves.toBeUndefined();
    await cron.run();

    expect(payDue).toHaveBeenCalledTimes(2);
  });

  it('given a tick still running > then the next tick is skipped, so one process never runs two at once', async () => {
    let finish: (counts: typeof NOTHING) => void = () => undefined;
    const payDue = jest.fn().mockResolvedValue(NOTHING);
    payDue.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { cron } = makeCron(payDue);

    const first = cron.run();
    await cron.run();
    expect(payDue).toHaveBeenCalledTimes(1);

    finish(NOTHING);
    await first;
    await cron.run();
    expect(payDue).toHaveBeenCalledTimes(2);
  });
});
