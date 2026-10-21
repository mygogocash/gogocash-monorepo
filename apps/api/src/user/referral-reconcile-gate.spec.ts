import { referralReconcileMode } from './referral-reconcile-gate';

describe('deciding whether the reconciler runs, and whether it writes', () => {
  /*
   * One ownership question, then one write question. The first says whether
   * this stack owns scheduled work at all. Invitation tracking is not a third
   * question: it is always on (#3101), so the funnel this job reads is always
   * being written.
   */
  it('given the cron owner gate is off > then it does not run', () => {
    expect(
      referralReconcileMode({
        cronEnabled: false,
        apply: 'true',
      }),
    ).toBe('off');
  });

  it('given this stack owns the crons > then it runs, with no tracking switch to consult (#3101)', () => {
    expect(
      referralReconcileMode({
        cronEnabled: true,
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
    expect(referralReconcileMode({ cronEnabled: true })).toBe('dry');
  });

  it('given the apply switch is exactly true > then it writes', () => {
    expect(
      referralReconcileMode({
        cronEnabled: true,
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
          apply,
        }),
      ).toBe('dry');
    }
  });

  it('given surrounding whitespace and case > then true is still true', () => {
    expect(
      referralReconcileMode({
        cronEnabled: true,
        apply: '  TRUE  ',
      }),
    ).toBe('apply');
  });
});
