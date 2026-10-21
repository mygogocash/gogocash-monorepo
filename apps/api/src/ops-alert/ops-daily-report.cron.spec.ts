import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { OpsDailyReportCron } from './ops-daily-report.cron';
import {
  OPS_DAILY_REPORT_ENABLED_ENV,
  isOpsDailyReportEnabled,
} from './ops-daily-report-enabled';

describe('OpsDailyReportCron', () => {
  const OLD_CRON = process.env.CRON_ENABLED;
  const OLD_FLAG = process.env[OPS_DAILY_REPORT_ENABLED_ENV];
  afterEach(() => {
    if (OLD_CRON === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = OLD_CRON;
    if (OLD_FLAG === undefined)
      delete process.env[OPS_DAILY_REPORT_ENABLED_ENV];
    else process.env[OPS_DAILY_REPORT_ENABLED_ENV] = OLD_FLAG;
  });

  /**
   * Asserted from source because the failure is SILENT: a bare '0 0 6 * * *'
   * on a UTC container still fires once a day, at 13:00 Bangkok.
   */
  it('runs at 06:00 pinned to Bangkok, not to the container clock', () => {
    const source = readFileSync(
      join(__dirname, 'ops-daily-report.cron.ts'),
      'utf8',
    );
    expect(source).toContain(
      "@Cron('0 0 6 * * *', { timeZone: 'Asia/Bangkok' })",
    );
  });

  it('is named OPS_DAILY_REPORT_ENABLED', () => {
    expect(OPS_DAILY_REPORT_ENABLED_ENV).toBe('OPS_DAILY_REPORT_ENABLED');
  });

  // Same fail-closed idiom as MULTI_LINK_RATE_REFRESH_ENABLED, the 05:00 job
  // this report reads: only the literal `1` turns it on.
  it.each([
    [undefined, false],
    ['', false],
    ['0', false],
    ['false', false],
    ['true', false],
    ['TRUE', false],
    ['yes', false],
    [' 1 ', false],
    ['1', true],
  ])('treats %p as enabled=%p (opt-in: only "1" turns it on)', (raw, on) => {
    expect(isOpsDailyReportEnabled(raw)).toBe(on);
  });

  it('does nothing while the report switch is off, even on the cron owner', async () => {
    process.env.CRON_ENABLED = 'true';
    delete process.env[OPS_DAILY_REPORT_ENABLED_ENV];
    const sendDailyReport = jest.fn();
    await new OpsDailyReportCron({ sendDailyReport } as never).run();
    expect(sendDailyReport).not.toHaveBeenCalled();
  });

  it('does nothing on a stack whose cron gate is off, even with the switch on', async () => {
    process.env.CRON_ENABLED = 'false';
    process.env[OPS_DAILY_REPORT_ENABLED_ENV] = '1';
    const sendDailyReport = jest.fn();
    await new OpsDailyReportCron({ sendDailyReport } as never).run();
    expect(sendDailyReport).not.toHaveBeenCalled();
  });

  it('sends when both the cron gate and the switch are on', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env[OPS_DAILY_REPORT_ENABLED_ENV] = '1';
    const sendDailyReport = jest.fn().mockResolvedValue({ status: 'sent' });
    await new OpsDailyReportCron({ sendDailyReport } as never).run();
    expect(sendDailyReport).toHaveBeenCalledTimes(1);
  });

  it('swallows a failure so the scheduler keeps running', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env[OPS_DAILY_REPORT_ENABLED_ENV] = '1';
    const sendDailyReport = jest
      .fn()
      .mockRejectedValue(new Error('mongo down'));
    await expect(
      new OpsDailyReportCron({ sendDailyReport } as never).run(),
    ).resolves.toBeUndefined();
  });
});
