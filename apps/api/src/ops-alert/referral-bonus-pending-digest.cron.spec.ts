import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ReferralBonusPendingDigestCron } from './referral-bonus-pending-digest.cron';

/*
 * #3484 S2b: the digest runs behind the same switch as the settle step, so it is
 * sent only where that step is applying (CRON_ENABLED on, and the literal 1).
 */
describe('ReferralBonusPendingDigestCron (#3484 S2b)', () => {
  const OLD_CRON = process.env.CRON_ENABLED;
  const OLD_SETTLE = process.env.REFERRAL_BONUS_SETTLE_ENABLED;
  afterEach(() => {
    if (OLD_CRON === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = OLD_CRON;
    if (OLD_SETTLE === undefined)
      delete process.env.REFERRAL_BONUS_SETTLE_ENABLED;
    else process.env.REFERRAL_BONUS_SETTLE_ENABLED = OLD_SETTLE;
  });

  /**
   * Asserted from source because the failure it guards is silent: a bare cron on
   * a UTC container still fires once a day, at the wrong hour in Bangkok.
   */
  it('runs at 08:00 pinned to Bangkok, after the nightly settle', () => {
    const source = readFileSync(
      join(__dirname, 'referral-bonus-pending-digest.cron.ts'),
      'utf8',
    );

    expect(source).toContain(
      "@Cron('0 0 8 * * *', { timeZone: 'Asia/Bangkok' })",
    );
  });

  it('does nothing on a stack whose cron gate is off', async () => {
    process.env.CRON_ENABLED = 'false';
    process.env.REFERRAL_BONUS_SETTLE_ENABLED = '1';
    const sweepAndAlert = jest.fn();

    await new ReferralBonusPendingDigestCron({ sweepAndAlert } as never).run();

    expect(sweepAndAlert).not.toHaveBeenCalled();
  });

  it.each([['dry-run'], ['true'], [undefined]])(
    'does nothing unless the settle switch is the literal 1 (switch: %s)',
    async (setting) => {
      process.env.CRON_ENABLED = 'true';
      if (setting === undefined)
        delete process.env.REFERRAL_BONUS_SETTLE_ENABLED;
      else process.env.REFERRAL_BONUS_SETTLE_ENABLED = setting;
      const sweepAndAlert = jest.fn();

      await new ReferralBonusPendingDigestCron({
        sweepAndAlert,
      } as never).run();

      expect(sweepAndAlert).not.toHaveBeenCalled();
    },
  );

  it('sweeps once when both gates are on', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.REFERRAL_BONUS_SETTLE_ENABLED = '1';
    const sweepAndAlert = jest
      .fn()
      .mockResolvedValue({ listed: 2, status: 'sent' });

    await new ReferralBonusPendingDigestCron({ sweepAndAlert } as never).run();

    expect(sweepAndAlert).toHaveBeenCalledTimes(1);
  });

  /** A failing digest must not take the scheduler down with it. */
  it('swallows a digest failure', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.REFERRAL_BONUS_SETTLE_ENABLED = '1';
    const sweepAndAlert = jest.fn().mockRejectedValue(new Error('mongo down'));

    await expect(
      new ReferralBonusPendingDigestCron({ sweepAndAlert } as never).run(),
    ).resolves.toBeUndefined();
  });
});
