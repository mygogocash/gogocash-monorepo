import { Logger } from '@nestjs/common';

import { DatabaseStatusCron } from './database-status.cron';

describe('DatabaseStatusCron (#6431, part B)', () => {
  function build(checkAndFeed: jest.Mock) {
    return new DatabaseStatusCron({ checkAndFeed } as never);
  }

  function withCheckEnv(
    raw: string | undefined,
    fn: () => Promise<void>,
  ): Promise<void> {
    const prior = process.env.DATABASE_STATUS_CHECK_ENABLED;
    if (raw === undefined) delete process.env.DATABASE_STATUS_CHECK_ENABLED;
    else process.env.DATABASE_STATUS_CHECK_ENABLED = raw;
    return fn().finally(() => {
      if (prior === undefined) delete process.env.DATABASE_STATUS_CHECK_ENABLED;
      else process.env.DATABASE_STATUS_CHECK_ENABLED = prior;
    });
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('runs every 5 minutes through the scheduler decorator, under its own name', () => {
    const method = DatabaseStatusCron.prototype.run;

    expect(Reflect.getMetadata('SCHEDULE_INTERVAL_OPTIONS', method)).toEqual({
      timeout: 5 * 60_000,
    });
    expect(Reflect.getMetadata('SCHEDULER_NAME', method)).toBe(
      'database-status-check',
    );
  });

  it('never throws when the check rejects, and logs why: a tick must not crash the process', async () => {
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const cron = build(
      jest.fn().mockRejectedValue(new Error('the database did not answer')),
    );

    await expect(cron.run()).resolves.toBeUndefined();

    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toBe('Database status check failed.');
    expect(String(error.mock.calls[0][1])).toContain(
      'the database did not answer',
    );
  });

  it('runs by default and on any non-false value (the alarm must not die to a typo)', async () => {
    const check = jest.fn().mockResolvedValue('checked');
    const cron = build(check);

    await withCheckEnv(undefined, () => cron.run());
    await withCheckEnv('FALSE', () => cron.run());
    await withCheckEnv('0', () => cron.run());

    expect(check).toHaveBeenCalledTimes(3);
  });

  it('only the literal false disables', async () => {
    const check = jest.fn().mockResolvedValue('checked');
    const cron = build(check);

    await withCheckEnv('false', () => cron.run());

    expect(check).not.toHaveBeenCalled();
  });
});
