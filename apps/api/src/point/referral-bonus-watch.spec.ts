import {
  bonusOwedSatang,
  classifyBonusDebt,
  readBonusHeartbeat,
} from './referral-bonus-watch';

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

describe('bonusOwedSatang', () => {
  it('given the worked example > then the inviter is owed thirty baht', () => {
    /*
     * The owner's own example, kept here as the anchor: a friend earns ฿200 of
     * cashback, so their inviter is owed ฿30. If this line ever changes, the
     * promise made to customers has changed with it.
     */
    expect(bonusOwedSatang(200, 15)).toBe(3000);
  });

  it('given a friend who earned one baht > then fifteen satang is owed, not nothing', () => {
    /*
     * The pile nobody can see. The payment engine floors the bonus to whole
     * baht, so this pays ฿0 and records it as a correct settlement. A member
     * can earn ฿0.15 of cashback in their own right, so ฿0.15 of bonus is
     * exactly as real. Counting it un-floored is the entire reason this
     * function does not reuse the engine's own maths.
     */
    expect(bonusOwedSatang(1, 15)).toBe(15);
  });
});

describe('bonusOwedSatang > refusing to guess', () => {
  it('given a reversed purchase > then nobody is owed anything, and the total never goes backwards', () => {
    /*
     * A reversed purchase carries a negative cashback. Nobody is owed a bonus
     * on it — but a negative number here would SUBTRACT from the nightly
     * total and quietly hide real debt sitting on other rows. Zero is both
     * the true answer and the safe one.
     */
    expect(bonusOwedSatang(-200, 15)).toBe(0);
  });

  it.each([[NaN], [Infinity]])(
    'given a cashback figure we cannot read (%p) > then it refuses rather than reporting zero',
    (bad) => {
      /*
       * The difference that matters: "we know it is nothing" is not the same
       * as "we could not work it out". Returning zero for an unreadable row
       * would understate the debt, which is the exact failure this whole step
       * exists to end. The caller has to see it and count it as unvalued.
       */
      expect(() => bonusOwedSatang(bad, 15)).toThrow();
    },
  );

  it('given a percentage we cannot read > then it refuses rather than reporting zero', () => {
    expect(() => bonusOwedSatang(200, NaN)).toThrow();
  });
});

describe('readBonusHeartbeat', () => {
  it('given purchases finished but not one was marked > then the machinery is dead and it is an alarm', () => {
    /*
     * The reason a heartbeat exists at all. The owed figure is counted from
     * marks, and marks only exist on purchases that got far enough to be
     * marked. If the step before stalls — which is exactly what happened last
     * time — nothing is marked, the count reads zero, and a naive watcher
     * reports all clear on the very night the money stopped.
     */
    expect(
      readBonusHeartbeat({ purchasesFinished: 140, recordsWritten: 0 }),
    ).toEqual({
      verdict: 'not_marking',
      trustworthy: false,
    });
  });

  it('given records were written > then the machinery is demonstrably alive', () => {
    expect(
      readBonusHeartbeat({ purchasesFinished: 140, recordsWritten: 140 }),
    ).toEqual({
      verdict: 'healthy',
      trustworthy: true,
    });
  });

  it('given a night where nothing happened at all > then zero proves nothing, and it does not claim all clear', () => {
    /*
     * Zero over zero is not the all-clear. It is also not worth waking anybody
     * for — a genuinely quiet night looks identical. So it says the one honest
     * thing: tonight's figure proves nothing either way.
     */
    expect(
      readBonusHeartbeat({ purchasesFinished: 0, recordsWritten: 0 }),
    ).toEqual({
      verdict: 'unproven',
      trustworthy: false,
    });
  });
});
