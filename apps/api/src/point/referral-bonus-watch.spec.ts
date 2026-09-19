import { classifyBonusDebt } from './referral-bonus-watch';

const NOW = new Date('2026-09-19T00:00:00.000Z');

describe('classifyBonusDebt', () => {
  it('given the bonus rounded away to nothing > then it is money owed, not a correct answer', () => {
    /*
     * The one that hides. A bonus is currently rounded down to a whole baht, so
     * a friend who earned under about ฿6.67 of cashback leaves their inviter
     * ฿0 — and that is written down as a normal, successful settlement.
     *
     * A customer can earn ฿0.15 of cashback, so a bonus of ฿0.15 is just as
     * real. Every one of these is money somebody is owed, and today every
     * screen and every count calls it a correct answer.
     */
    expect(
      classifyBonusDebt(
        {
          referral_bonus_dispatch_status: 'settled',
          referral_bonus_dispatch_outcome: 'zero_bonus',
        },
        NOW,
      ),
    ).toEqual({ verdict: 'owed', reason: 'rounded_away' });
  });

  it.each([
    ['paid'],
    ['no_referrer'],
    ['self_referral'],
    ['friend_limit_reached'],
  ])('given %s > then nobody is owed anything', (outcome) => {
    /*
     * The other half of the question, and the reason a naive count is useless.
     * Most shoppers were never invited by anyone, so "purchases with no bonus"
     * is overwhelmingly made of correct answers. Counting those as misses would
     * produce an alarming number every single night and get the alert muted,
     * which is worse than having no alert at all.
     */
    expect(
      classifyBonusDebt(
        {
          referral_bonus_dispatch_status: 'settled',
          referral_bonus_dispatch_outcome: outcome,
        },
        NOW,
      ).verdict,
    ).toBe('no_debt');
  });

  it('given it gave up after eight tries > then it is money owed and nothing will self-heal it', () => {
    /*
     * The alarm case. Eight nights of failures and the retry has stopped. The
     * outcome was never written, so we do not even know what it would have
     * paid — which is exactly why a person has to look.
     */
    expect(
      classifyBonusDebt({ referral_bonus_dispatch_status: 'exhausted' }, NOW),
    ).toEqual({ verdict: 'owed', reason: 'gave_up' });
  });
});

describe('classifyBonusDebt > a bonus nothing is moving', () => {
  it('given the retry it was due days ago never happened > then it is money owed, not still waiting', () => {
    /*
     * The failure mode that started all of this. A bonus sits unpaid, its own
     * record says a retry was due, and that retry never came — because the
     * nightly job stopped running, or because the sweep cannot see this row at
     * all. Nothing about the row changes, so it never reaches 'gave up' and
     * never shows up as a failure. It is silent forever, which is exactly how
     * months went by before.
     */
    expect(
      classifyBonusDebt(
        {
          referral_bonus_dispatch_status: 'failed',
          referral_bonus_dispatch_next_attempt_at: new Date(
            '2026-09-01T00:15:00.000Z',
          ),
        },
        NOW,
      ),
    ).toEqual({ verdict: 'owed', reason: 'stuck' });
  });

  it('given a retry that falls due tonight > then it is still waiting, and nobody is woken', () => {
    /*
     * The opposite mistake, and the more dangerous one. A retry scheduled for
     * tonight is the system working. If those counted as owed, the report
     * would carry an alarming number every single night, somebody would mute
     * it, and we would be back to nobody watching — only now with an alert
     * that everyone ignores.
     */
    expect(
      classifyBonusDebt(
        {
          referral_bonus_dispatch_status: 'failed',
          referral_bonus_dispatch_next_attempt_at: new Date(
            '2026-09-18T23:45:00.000Z',
          ),
        },
        NOW,
      ).verdict,
    ).toBe('waiting');
  });

  it('given a purchase that finished tonight and has not had its first pass > then it is still waiting', () => {
    /*
     * A bonus written just before midnight has no retry time yet — nothing has
     * looked at it. It can legitimately wait almost a full day for the next
     * nightly pass, so the clock has to start from when the row was written,
     * not from nothing.
     */
    expect(
      classifyBonusDebt(
        {
          referral_bonus_dispatch_status: 'pending',
          updatedAt: new Date('2026-09-18T23:50:00.000Z'),
        },
        NOW,
      ).verdict,
    ).toBe('waiting');
  });
});
