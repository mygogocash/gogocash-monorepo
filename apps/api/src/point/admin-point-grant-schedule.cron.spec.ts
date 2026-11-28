import 'reflect-metadata';

import { AdminPointGrantScheduleCron } from './admin-point-grant-schedule.cron';

/*
 * #4970 S2: the job is registered on every stack and writes nothing. It has
 * no dependencies, so there is no model, connection or service for it to
 * write through; the sweep itself arrives in a later slice.
 */

const SWITCH = 'ADMIN_POINT_GRANT_SCHEDULE_ENABLED';

describe('AdminPointGrantScheduleCron (#4970 S2)', () => {
  const saved = {
    cron: process.env.CRON_ENABLED,
    sw: process.env[SWITCH],
  };

  afterEach(() => {
    if (saved.cron === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = saved.cron;
    if (saved.sw === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = saved.sw;
  });

  it('is scheduled at second 45 of every minute', () => {
    const cron = Reflect.getMetadata(
      'SCHEDULE_CRON_OPTIONS',
      AdminPointGrantScheduleCron.prototype.run,
    ) as { cronTime?: string } | undefined;

    expect(cron?.cronTime).toBe('45 * * * * *');
  });

  it('takes no dependencies, so it cannot write', () => {
    expect(AdminPointGrantScheduleCron.length).toBe(0);
  });

  it.each([
    ['switch unset, CRON_ENABLED true', undefined, 'true'],
    ['switch 0, CRON_ENABLED true', '0', 'true'],
    ['switch 1, CRON_ENABLED false', '1', 'false'],
    ['switch unset, CRON_ENABLED false', undefined, 'false'],
    ['switch 1, CRON_ENABLED true', '1', 'true'],
  ])(
    '%s: a tick resolves and does nothing',
    async (_label, sw, cronEnabled) => {
      if (sw === undefined) delete process.env[SWITCH];
      else process.env[SWITCH] = sw;
      process.env.CRON_ENABLED = cronEnabled;

      await expect(
        new AdminPointGrantScheduleCron().run(),
      ).resolves.toBeUndefined();
    },
  );
});
