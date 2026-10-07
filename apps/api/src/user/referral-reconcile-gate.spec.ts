import { referralReconcileMode } from './referral-reconcile-gate';

describe('deciding whether the reconciler runs, and whether it writes', () => {
  /*
   * Two switches, and the order matters. The first says whether this stack owns
   * scheduled work at all; the second says whether the funnel it reads is even
   * being written. Running against a funnel nobody is filling would credit
   * nobody and log a reassuring zero every night.
   */
  it('given the cron owner gate is off > then it does not run', () => {
    expect(
      referralReconcileMode({
        cronEnabled: false,
        trackingEnabled: true,
        apply: 'true',
      }),
    ).toBe('off');
  });

  it('given trackingEnabled is false > then it still runs (#3101 tracking always on)', () => {
    expect(
      referralReconcileMode({
        cronEnabled: true,
        trackingEnabled: false,
        apply: 'true',
      }),
    ).toBe('apply');
  });

  /*
   * The important default. This job writes `referred_by`, which decides who
   * earns from whom — so deploying it must not start moving money. Absent means
   * report what you WOULD do, and somebody reads that before flipping the
   * switch.
   */
  it('given no apply switch > then it runs but only reports', () => {
    expect(
      referralReconcileMode({ cronEnabled: true, trackingEnabled: true }),
    ).toBe('dry');
  });

  it('given the apply switch is exactly true > then it writes', () => {
    expect(
      referralReconcileMode({
        cronEnabled: true,
        trackingEnabled: true,
        apply: 'true',
      }),
    ).toBe('apply');
  });

  /*
   * Only the literal word enables it, the same idiom every money-adjacent
   * switch in this repo uses. A typo, a "1", a "yes" or a stray quote must fall
   * back to reporting rather than to writing.
   */
  it('given anything other than true > then it still only reports', () => {
    for (const apply of ['1', 'yes', 'on', '', '  ', 'false', 'true-ish']) {
      expect(
        referralReconcileMode({
          cronEnabled: true,
          trackingEnabled: true,
          apply,
        }),
      ).toBe('dry');
    }
  });

  it('given surrounding whitespace and case > then true is still true', () => {
    expect(
      referralReconcileMode({
        cronEnabled: true,
        trackingEnabled: true,
        apply: '  TRUE  ',
      }),
    ).toBe('apply');
  });
});
