import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { OnHoldConversionDigestCron } from './on-hold-conversion-digest.cron';

describe('OnHoldConversionDigestCron', () => {
  const OLD = process.env.CRON_ENABLED;
  afterEach(() => {
    if (OLD === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = OLD;
  });

  /**
   * Asserted from source because the failure it guards is SILENT: a bare
   * '0 0 6 * * *' on a UTC container still fires once a day, so every
   * behavioural test passes while the digest lands at 13:00 Bangkok.
   */
  it('runs at 06:00 pinned to Bangkok, not to the container clock', () => {
    const source = readFileSync(
      join(__dirname, 'on-hold-conversion-digest.cron.ts'),
      'utf8',
    );

    expect(source).toContain(
      "@Cron('0 0 6 * * *', { timeZone: 'Asia/Bangkok' })",
    );
  });

  it('does nothing on a stack whose cron gate is off', async () => {
    process.env.CRON_ENABLED = 'false';
    const sweepAndAlert = jest.fn();
    await new OnHoldConversionDigestCron({ sweepAndAlert } as never).run();
    expect(sweepAndAlert).not.toHaveBeenCalled();
  });

  it('sweeps when the gate is on', async () => {
    process.env.CRON_ENABLED = 'true';
    const sweepAndAlert = jest
      .fn()
      .mockResolvedValue({ listed: 2, status: 'sent' });
    await new OnHoldConversionDigestCron({ sweepAndAlert } as never).run();
    expect(sweepAndAlert).toHaveBeenCalledTimes(1);
  });

  /** A failing sweep must not take the scheduler down with it. */
  it('swallows a sweep failure', async () => {
    process.env.CRON_ENABLED = 'true';
    const sweepAndAlert = jest.fn().mockRejectedValue(new Error('mongo down'));
    await expect(
      new OnHoldConversionDigestCron({ sweepAndAlert } as never).run(),
    ).resolves.toBeUndefined();
  });
});
