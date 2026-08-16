import { SchedulerHeartbeatWatchdogCron } from './scheduler-heartbeat-watchdog.cron';

describe('SchedulerHeartbeatWatchdogCron', () => {
  function build(checkAndAlert: jest.Mock) {
    return new SchedulerHeartbeatWatchdogCron({ checkAndAlert } as never);
  }

  function withWatchdogEnv(
    raw: string | undefined,
    fn: () => Promise<void>,
  ): Promise<void> {
    const prior = process.env.SCHEDULER_WATCHDOG_ENABLED;
    if (raw === undefined) delete process.env.SCHEDULER_WATCHDOG_ENABLED;
    else process.env.SCHEDULER_WATCHDOG_ENABLED = raw;
    return fn().finally(() => {
      if (prior === undefined) delete process.env.SCHEDULER_WATCHDOG_ENABLED;
      else process.env.SCHEDULER_WATCHDOG_ENABLED = prior;
    });
  }

  it('never throws when the check rejects — a watchdog tick must not crash the process', async () => {
    const cron = build(jest.fn().mockRejectedValue(new Error('mongo down')));
    await expect(cron.run()).resolves.toBeUndefined();
  });

  it('runs by default and on any non-false value (the alarm must not die to a typo)', async () => {
    const check = jest.fn().mockResolvedValue('healthy');
    const cron = build(check);
    await withWatchdogEnv(undefined, () => cron.run());
    await withWatchdogEnv('FALSE', () => cron.run());
    await withWatchdogEnv('0', () => cron.run());
    expect(check).toHaveBeenCalledTimes(3);
  });

  it('only the literal false disables', async () => {
    const check = jest.fn().mockResolvedValue('healthy');
    const cron = build(check);
    await withWatchdogEnv('false', () => cron.run());
    expect(check).not.toHaveBeenCalled();
  });
});
