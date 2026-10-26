import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { TapsVsConversionsWeeklyCron } from './taps-vs-conversions-weekly.cron';

describe('TapsVsConversionsWeeklyCron (#3096)', () => {
  const OLD_CRON = process.env.CRON_ENABLED;
  const OLD_SWITCH = process.env.TAPS_VS_CONVERSIONS_WEEKLY_ENABLED;
  afterEach(() => {
    if (OLD_CRON === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = OLD_CRON;
    if (OLD_SWITCH === undefined) {
      delete process.env.TAPS_VS_CONVERSIONS_WEEKLY_ENABLED;
    } else {
      process.env.TAPS_VS_CONVERSIONS_WEEKLY_ENABLED = OLD_SWITCH;
    }
  });

  function run() {
    const sendWeeklyReport = jest
      .fn()
      .mockResolvedValue({ shops: 2, status: 'sent' });
    return {
      sendWeeklyReport,
      done: new TapsVsConversionsWeeklyCron({
        sendWeeklyReport,
      } as never).run(),
    };
  }

  /**
   * Asserted from source because the failure is silent: a bare expression on a
   * UTC container still fires once a week, seven hours late.
   */
  it('runs on Monday at 06:45, pinned to Bangkok', () => {
    const source = readFileSync(
      join(__dirname, 'taps-vs-conversions-weekly.cron.ts'),
      'utf8',
    );
    expect(source).toContain(
      "@Cron('0 45 6 * * 1', { timeZone: 'Asia/Bangkok' })",
    );
  });

  it('does nothing while the switch is unset (opt-in)', async () => {
    process.env.CRON_ENABLED = 'true';
    delete process.env.TAPS_VS_CONVERSIONS_WEEKLY_ENABLED;
    const { sendWeeklyReport, done } = run();
    await done;
    expect(sendWeeklyReport).not.toHaveBeenCalled();
  });

  it('does nothing when the switch says true instead of the literal 1', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.TAPS_VS_CONVERSIONS_WEEKLY_ENABLED = 'true';
    const { sendWeeklyReport, done } = run();
    await done;
    expect(sendWeeklyReport).not.toHaveBeenCalled();
  });

  it('does nothing on a stack whose cron gate is off, even when switched on', async () => {
    process.env.CRON_ENABLED = 'false';
    process.env.TAPS_VS_CONVERSIONS_WEEKLY_ENABLED = '1';
    const { sendWeeklyReport, done } = run();
    await done;
    expect(sendWeeklyReport).not.toHaveBeenCalled();
  });

  it('sends the report on the cron owner when switched on', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.TAPS_VS_CONVERSIONS_WEEKLY_ENABLED = '1';
    const { sendWeeklyReport, done } = run();
    await done;
    expect(sendWeeklyReport).toHaveBeenCalledTimes(1);
  });

  it('swallows a failure so the scheduler keeps running', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.TAPS_VS_CONVERSIONS_WEEKLY_ENABLED = '1';
    const sendWeeklyReport = jest
      .fn()
      .mockRejectedValue(new Error('mongo down'));
    await expect(
      new TapsVsConversionsWeeklyCron({ sendWeeklyReport } as never).run(),
    ).resolves.toBeUndefined();
  });
});
