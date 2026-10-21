import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  isMultiLinkRateRefreshEnabled,
  MultiLinkRateRefreshCron,
} from './multi-link-rate-refresh.cron';

describe('MultiLinkRateRefreshCron', () => {
  const OLD = process.env.CRON_ENABLED;
  const OLD_JOB = process.env.MULTI_LINK_RATE_REFRESH_ENABLED;
  afterEach(() => {
    if (OLD === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = OLD;
    if (OLD_JOB === undefined)
      delete process.env.MULTI_LINK_RATE_REFRESH_ENABLED;
    else process.env.MULTI_LINK_RATE_REFRESH_ENABLED = OLD_JOB;
  });

  // Default off: turning the daily job on is a deliberate owner step.
  it.each([undefined, '', '0', 'false', 'true', 'TRUE', ' 1 ', 'yes'])(
    'does nothing on the cron owner while its own switch is %p (only the literal 1 turns it on)',
    async (value) => {
      process.env.CRON_ENABLED = 'true';
      if (value === undefined)
        delete process.env.MULTI_LINK_RATE_REFRESH_ENABLED;
      else process.env.MULTI_LINK_RATE_REFRESH_ENABLED = value;
      const refreshAll = jest.fn();
      await new MultiLinkRateRefreshCron({ refreshAll } as never).run();
      expect(refreshAll).not.toHaveBeenCalled();
    },
  );

  it('reads its switch from the environment it is given', () => {
    expect(isMultiLinkRateRefreshEnabled({})).toBe(false);
    expect(
      isMultiLinkRateRefreshEnabled({ MULTI_LINK_RATE_REFRESH_ENABLED: '1' }),
    ).toBe(true);
  });

  /**
   * Asserted from source: a bare '0 0 5 * * *' on a UTC container still fires
   * once a day, so every behavioural test would pass while the refresh ran at
   * noon Bangkok — after the 06:00 report it exists to feed.
   */
  it('runs at 05:00 pinned to Bangkok, an hour before the 06:00 report', () => {
    const source = readFileSync(
      join(__dirname, 'multi-link-rate-refresh.cron.ts'),
      'utf8',
    );

    expect(source).toContain(
      "@Cron('0 0 5 * * *', { timeZone: 'Asia/Bangkok' })",
    );
  });

  it('is attached to the scheduler, not just written in the file', () => {
    const options = Reflect.getMetadata(
      'SCHEDULE_CRON_OPTIONS',
      MultiLinkRateRefreshCron.prototype.run,
    );

    expect(options).toMatchObject({
      cronTime: '0 0 5 * * *',
      timeZone: 'Asia/Bangkok',
    });
  });

  it('does nothing on a stack whose cron gate is off, even with its own switch on', async () => {
    process.env.CRON_ENABLED = 'false';
    process.env.MULTI_LINK_RATE_REFRESH_ENABLED = '1';
    const refreshAll = jest.fn();
    await new MultiLinkRateRefreshCron({ refreshAll } as never).run();
    expect(refreshAll).not.toHaveBeenCalled();
  });

  it('refreshes when both gates are on', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.MULTI_LINK_RATE_REFRESH_ENABLED = '1';
    const refreshAll = jest.fn().mockResolvedValue({
      pairs: 1,
      links: 2,
      succeeded: 2,
      failed: [],
    });
    await new MultiLinkRateRefreshCron({ refreshAll } as never).run();
    expect(refreshAll).toHaveBeenCalledTimes(1);
  });

  it('given the refresh throws > then keeps the scheduler alive', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.MULTI_LINK_RATE_REFRESH_ENABLED = '1';
    const refreshAll = jest.fn().mockRejectedValue(new Error('mongo down'));
    await expect(
      new MultiLinkRateRefreshCron({ refreshAll } as never).run(),
    ).resolves.toBeUndefined();
  });
});
