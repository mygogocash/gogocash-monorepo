import { SchedulerHeartbeatWatchdogCron } from './scheduler-heartbeat-watchdog.cron';

describe('SchedulerHeartbeatWatchdogCron', () => {
  function build(
    checkAndAlert: jest.Mock,
    checkAndAlertStale: jest.Mock = jest.fn().mockResolvedValue('rail_off'),
  ) {
    return new SchedulerHeartbeatWatchdogCron(
      { checkAndAlert } as never,
      { checkAndAlertStale } as never,
    );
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
    const stale = jest.fn().mockResolvedValue('rail_off');
    const cron = build(check, stale);
    await withWatchdogEnv('false', () => cron.run());
    expect(check).not.toHaveBeenCalled();
    // The Solana stale reader rides the same tick, so the same switch stops it.
    expect(stale).not.toHaveBeenCalled();
  });

  /**
   * Contract §9.6: the Solana stale reader runs inside this tick, because this
   * is the tick that runs on the services that do NOT own the crons. Whether it
   * reads anything is its own decision (SOLANA_WITHDRAW_ENABLED and key
   * registration), covered in solana-flow-heartbeat.service.spec.ts.
   */
  describe('the Solana flow stale reader (§9.6)', () => {
    it('runs on every tick, after the scheduler check', async () => {
      const order: string[] = [];
      const check = jest.fn(async () => {
        order.push('scheduler');
        return 'healthy';
      });
      const stale = jest.fn(async () => {
        order.push('solana');
        return 'rail_off';
      });
      await withWatchdogEnv(undefined, () => build(check, stale).run());
      expect(order).toEqual(['scheduler', 'solana']);
    });

    it('still runs when the scheduler check throws', async () => {
      const stale = jest.fn().mockResolvedValue('rail_off');
      const cron = build(
        jest.fn().mockRejectedValue(new Error('mongo down')),
        stale,
      );
      await withWatchdogEnv(undefined, () => cron.run());
      expect(stale).toHaveBeenCalledTimes(1);
    });

    it('never throws when the Solana reader rejects', async () => {
      const cron = build(
        jest.fn().mockResolvedValue('healthy'),
        jest.fn().mockRejectedValue(new Error('mongo down')),
      );
      await expect(
        withWatchdogEnv(undefined, () => cron.run()),
      ).resolves.toBeUndefined();
    });
  });
});
