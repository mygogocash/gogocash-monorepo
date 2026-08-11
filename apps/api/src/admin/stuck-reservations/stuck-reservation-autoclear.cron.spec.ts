import {
  isStuckReservationAutoClearEnabled,
  StuckReservationAutoClearCron,
} from './stuck-reservation-autoclear.cron';

describe('StuckReservationAutoClearCron', () => {
  const build = (autoClear: jest.Mock) =>
    new StuckReservationAutoClearCron({ autoClear } as never);

  const ok = () =>
    jest.fn().mockResolvedValue({ adopted: 1, cleared: 0, refused: [] });

  afterEach(() => {
    delete process.env.CRON_ENABLED;
    delete process.env.STUCK_RESERVATION_AUTOCLEAR_ENABLED;
  });

  it('runs exact adoption on a tick when both gates allow it', async () => {
    const autoClear = ok();
    await build(autoClear).run();

    expect(autoClear).toHaveBeenCalledTimes(1);
  });

  it('skips when this stack does not own scheduled work', async () => {
    process.env.CRON_ENABLED = 'false';
    const autoClear = ok();

    await build(autoClear).run();

    expect(autoClear).not.toHaveBeenCalled();
  });

  /**
   * A kill switch distinct from CRON_ENABLED. An operator may need to stop automated
   * money-path recovery without also stopping the alert sweep that reports it.
   */
  it('skips when auto-clear is switched off, even though cron is on', async () => {
    process.env.STUCK_RESERVATION_AUTOCLEAR_ENABLED = 'false';
    const autoClear = ok();

    await build(autoClear).run();

    expect(autoClear).not.toHaveBeenCalled();
  });

  it('gate > given only the literal string false > then it disables', () => {
    expect(isStuckReservationAutoClearEnabled('false')).toBe(false);
    expect(isStuckReservationAutoClearEnabled('true')).toBe(true);
    expect(isStuckReservationAutoClearEnabled(undefined)).toBe(true);
    // Not "falsey" — an empty or misspelled value must not silently disable
    // automated recovery of a member's earning ability.
    expect(isStuckReservationAutoClearEnabled('')).toBe(true);
    expect(isStuckReservationAutoClearEnabled('FALSE')).toBe(true);
    expect(isStuckReservationAutoClearEnabled('0')).toBe(true);
  });

  /** A failed tick must never take the API process down with it. */
  it('survives a thrown error and does not rethrow', async () => {
    const autoClear = jest.fn().mockRejectedValue(new Error('mongo down'));

    await expect(build(autoClear).run()).resolves.toBeUndefined();
  });

  it('runs ahead of the alert sweep so exact recoveries are not paged', async () => {
    // The alert stamps ops_alerted_at at second 30 and adoption unsets it, so
    // adoption must happen first or a human is paged about a block that heals.
    const source = require('node:fs').readFileSync(
      require('node:path').join(
        __dirname,
        'stuck-reservation-autoclear.cron.ts',
      ),
      'utf8',
    ) as string;
    const alertSource = require('node:fs').readFileSync(
      require('node:path').join(
        __dirname,
        '../../ops-alert/stuck-mint-reservation.cron.ts',
      ),
      'utf8',
    ) as string;

    const clearSecond = Number(/@Cron\('(\d+)/.exec(source)?.[1]);
    const alertSecond = Number(/@Cron\('(\d+)/.exec(alertSource)?.[1]);

    expect(clearSecond).toBeLessThan(alertSecond);
  });
});
