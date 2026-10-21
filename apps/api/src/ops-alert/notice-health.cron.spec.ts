import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { InvolveNoticeSilenceCron } from './involve-notice-silence.cron';
import { OverdueConfirmationCron } from './overdue-confirmation.cron';
import {
  INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV,
  OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV,
} from './partner-order-notice';

/**
 * #3133 — the two notice-health crons. Each needs the cron gate AND its own
 * opt-in switch, and neither may ever throw into the scheduler.
 */
const CASES = [
  {
    name: 'InvolveNoticeSilenceCron',
    file: 'involve-notice-silence.cron.ts',
    schedule: "@Cron('0 15 * * * *', { timeZone: 'Asia/Bangkok' })",
    flag: INVOLVE_NOTICE_SILENCE_ALERT_ENABLED_ENV,
    make: (work: jest.Mock) =>
      new InvolveNoticeSilenceCron({ checkAndAlert: work } as never),
    result: { status: 'healthy', hoursSilent: 3 },
  },
  {
    name: 'OverdueConfirmationCron',
    file: 'overdue-confirmation.cron.ts',
    schedule: "@Cron('0 0 7 * * *', { timeZone: 'Asia/Bangkok' })",
    flag: OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV,
    make: (work: jest.Mock) =>
      new OverdueConfirmationCron({ sweepAndAlert: work } as never),
    result: { listed: 0, status: 'noop' },
  },
] as const;

describe.each(CASES)('$name (#3133)', (c) => {
  const OLD_CRON = process.env.CRON_ENABLED;
  const OLD_FLAG = process.env[c.flag];
  afterEach(() => {
    if (OLD_CRON === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = OLD_CRON;
    if (OLD_FLAG === undefined) delete process.env[c.flag];
    else process.env[c.flag] = OLD_FLAG;
  });

  // Asserted from source because the failure is SILENT: a bare schedule on a
  // UTC container still fires, seven hours off.
  it('is pinned to Bangkok time', () => {
    const source = readFileSync(join(__dirname, c.file), 'utf8');
    expect(source).toContain(c.schedule);
  });

  it('does nothing while its switch is off, even on the cron owner', async () => {
    process.env.CRON_ENABLED = 'true';
    delete process.env[c.flag];
    const work = jest.fn();
    await c.make(work).run();
    expect(work).not.toHaveBeenCalled();
  });

  it('does nothing with the switch set to true instead of 1', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env[c.flag] = 'true';
    const work = jest.fn();
    await c.make(work).run();
    expect(work).not.toHaveBeenCalled();
  });

  it('does nothing on a stack whose cron gate is off, even with the switch on', async () => {
    process.env.CRON_ENABLED = 'false';
    process.env[c.flag] = '1';
    const work = jest.fn();
    await c.make(work).run();
    expect(work).not.toHaveBeenCalled();
  });

  it('runs when both the cron gate and the switch are on', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env[c.flag] = '1';
    const work = jest.fn().mockResolvedValue(c.result);
    await c.make(work).run();
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('swallows a failure so the scheduler keeps running', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env[c.flag] = '1';
    const work = jest.fn().mockRejectedValue(new Error('mongo down'));
    await expect(c.make(work).run()).resolves.toBeUndefined();
  });
});
