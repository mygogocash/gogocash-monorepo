import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { UntaggedOrdersWeeklyCron } from './untagged-orders-weekly.cron';

describe('UntaggedOrdersWeeklyCron (#3130)', () => {
  const OLD_CRON = process.env.CRON_ENABLED;
  const OLD_SWITCH = process.env.UNTAGGED_ORDER_ALERT_ENABLED;
  afterEach(() => {
    if (OLD_CRON === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = OLD_CRON;
    if (OLD_SWITCH === undefined)
      delete process.env.UNTAGGED_ORDER_ALERT_ENABLED;
    else process.env.UNTAGGED_ORDER_ALERT_ENABLED = OLD_SWITCH;
  });

  function run() {
    const sweepAndAlert = jest
      .fn()
      .mockResolvedValue({ shops: 1, status: 'sent' });
    return {
      sweepAndAlert,
      done: new UntaggedOrdersWeeklyCron({ sweepAndAlert } as never).run(),
    };
  }

  /**
   * Asserted from source because the failure is silent: a bare expression on a
   * UTC container still fires once a day, seven hours late.
   */
  it('runs daily at 06:30 pinned to Bangkok, after the morning reports', () => {
    const source = readFileSync(
      join(__dirname, 'untagged-orders-weekly.cron.ts'),
      'utf8',
    );
    expect(source).toContain(
      "@Cron('0 30 6 * * *', { timeZone: 'Asia/Bangkok' })",
    );
  });

  it('does nothing while the switch is unset (opt-in)', async () => {
    process.env.CRON_ENABLED = 'true';
    delete process.env.UNTAGGED_ORDER_ALERT_ENABLED;
    const { sweepAndAlert, done } = run();
    await done;
    expect(sweepAndAlert).not.toHaveBeenCalled();
  });

  it('does nothing when the switch says true instead of the literal 1', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.UNTAGGED_ORDER_ALERT_ENABLED = 'true';
    const { sweepAndAlert, done } = run();
    await done;
    expect(sweepAndAlert).not.toHaveBeenCalled();
  });

  it('does nothing on a stack whose cron gate is off, even when switched on', async () => {
    process.env.CRON_ENABLED = 'false';
    process.env.UNTAGGED_ORDER_ALERT_ENABLED = '1';
    const { sweepAndAlert, done } = run();
    await done;
    expect(sweepAndAlert).not.toHaveBeenCalled();
  });

  it('sweeps on the cron owner when switched on', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.UNTAGGED_ORDER_ALERT_ENABLED = '1';
    const { sweepAndAlert, done } = run();
    await done;
    expect(sweepAndAlert).toHaveBeenCalledTimes(1);
  });

  it('swallows a sweep failure so the scheduler keeps running', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.UNTAGGED_ORDER_ALERT_ENABLED = '1';
    const sweepAndAlert = jest.fn().mockRejectedValue(new Error('mongo down'));
    await expect(
      new UntaggedOrdersWeeklyCron({ sweepAndAlert } as never).run(),
    ).resolves.toBeUndefined();
  });
});
