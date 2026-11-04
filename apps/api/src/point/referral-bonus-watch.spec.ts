import {
  bonusDebtRowFrom,
  bonusOwedSatang,
  classifyBonusDebt,
  readBonusHeartbeat,
  summariseBonusDebt,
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
          // The friend DID earn cashback. That is what makes the zero wrong
          // rather than correct, now that the floor has been removed.
          netCashback: 4,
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
    // A purchase approved before the programme started. Nobody was ever owed
    // for it, so it must never reach the 6am note or the "Not paid yet"
    // screen — those are lists of money we failed to pay.
    ['before_launch'],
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

  it('given an unpaid bonus whose purchase the partner later rejected > then nothing is owed, however long it sat', () => {
    /*
     * The sweep only retries a bonus whose purchase is still approved, so a
     * reversed purchase's row never moves again. Counted by its clock alone it
     * would be "stuck" debt on every nightly report, forever.
     */
    for (const status of ['pending', 'failed', 'exhausted']) {
      expect(
        classifyBonusDebt(
          {
            referral_bonus_dispatch_status: status,
            referral_bonus_dispatch_next_attempt_at: new Date(
              '2026-09-01T00:00:00.000Z',
            ),
            conversion_status: 'rejected',
          },
          NOW,
        ),
      ).toEqual({ verdict: 'no_debt', reason: 'source_not_approved' });
    }
  });

  it('given a stuck bonus whose purchase is still approved, in either stored spelling > then it is still owed', () => {
    for (const conversion_status of ['approved', 'paid', ' Approved ']) {
      expect(
        classifyBonusDebt(
          {
            referral_bonus_dispatch_status: 'pending',
            referral_bonus_dispatch_next_attempt_at: new Date(
              '2026-09-01T00:00:00.000Z',
            ),
            conversion_status,
          },
          NOW,
        ),
      ).toEqual({ verdict: 'owed', reason: 'stuck' });
    }
  });

  it('given a settled bonus whose purchase was later rejected > then it is judged on its settlement, as before', () => {
    // Clawing back a bonus already paid is a separate question; this only
    // stops a reversed purchase from reading as unpaid debt.
    expect(
      classifyBonusDebt(
        {
          referral_bonus_dispatch_status: 'settled',
          referral_bonus_dispatch_outcome: 'paid',
          conversion_status: 'rejected',
        },
        NOW,
      ),
    ).toEqual({ verdict: 'no_debt', reason: 'paid' });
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

describe('summariseBonusDebt', () => {
  const counts = { purchasesFinished: 40, recordsWritten: 40 };

  it('given a normal night of rows > then it totals only what is owed, split by reason', () => {
    /*
     * The whole question in one batch. Most rows are correct answers and must
     * not be counted; the ones that are owed have to be valued and kept apart,
     * because "฿12 of rounding" and "฿12 that broke" call for completely
     * different reactions.
     */
    const summary = summariseBonusDebt({
      livePercent: 15,
      counts,
      now: NOW,
      rows: [
        // Paid. Not owed.
        {
          referral_bonus_dispatch_status: 'settled',
          referral_bonus_dispatch_outcome: 'paid',
          netCashback: 500,
        },
        // Never had an inviter. Not owed.
        {
          referral_bonus_dispatch_status: 'settled',
          referral_bonus_dispatch_outcome: 'no_referrer',
          netCashback: 500,
        },
        // Rounded away: friend earned ฿4, so ฿0.60 owed and invisible today.
        {
          referral_bonus_dispatch_status: 'settled',
          referral_bonus_dispatch_outcome: 'zero_bonus',
          netCashback: 4,
        },
        // Gave up after eight nights: friend earned ฿200, so ฿30 owed.
        {
          referral_bonus_dispatch_status: 'exhausted',
          netCashback: 200,
        },
        // Due tonight. Working as designed, not owed.
        {
          referral_bonus_dispatch_status: 'failed',
          referral_bonus_dispatch_next_attempt_at: new Date(
            '2026-09-18T23:45:00.000Z',
          ),
          netCashback: 90,
        },
      ],
    });

    expect(summary.owedSatang).toBe(3060);
    expect(summary.byReasonSatang).toEqual({ rounded_away: 60, gave_up: 3000 });
    expect(summary.owedCount).toBe(2);
    expect(summary.unvaluedCount).toBe(0);
  });

  it('given the rate that applied on the night > then it is used instead of the rate today', () => {
    /*
     * Your decision on the rate, carried through to the report. If somebody
     * edits the percentage on the admin screen, a bonus earned before that
     * edit is still owed at the old rate — so the figure has to be worked out
     * the same way the payment will be.
     */
    const summary = summariseBonusDebt({
      livePercent: 10,
      counts,
      now: NOW,
      rows: [
        {
          referral_bonus_dispatch_status: 'exhausted',
          referral_bonus_dispatch_percent: 15,
          netCashback: 200,
        },
      ],
    });

    expect(summary.owedSatang).toBe(3000);
  });

  it('given a row it cannot value > then it is counted separately, never quietly as zero', () => {
    /*
     * A row missing its cashback figure is not a row worth ฿0. Folding it in
     * as zero would understate the debt silently, which is the exact failure
     * this step exists to end. It gets counted where somebody can see it.
     */
    const summary = summariseBonusDebt({
      livePercent: 15,
      counts,
      now: NOW,
      rows: [{ referral_bonus_dispatch_status: 'exhausted' }],
    });

    expect(summary.owedSatang).toBe(0);
    expect(summary.unvaluedCount).toBe(1);
  });

  it('given nothing was marked all night > then the summary carries the alarm with it', () => {
    /*
     * The figure and the reason to doubt it travel together. A total that can
     * be read without its heartbeat is a total that will eventually be read
     * on the night it means nothing.
     */
    const summary = summariseBonusDebt({
      livePercent: 15,
      counts: { purchasesFinished: 140, recordsWritten: 0 },
      now: NOW,
      rows: [],
    });

    expect(summary.owedSatang).toBe(0);
    expect(summary.heartbeat.trustworthy).toBe(false);
    expect(summary.heartbeat.verdict).toBe('not_marking');
  });
});

describe('bonusDebtRowFrom', () => {
  it('given a purchase row > then the cashback it reports is the one the payment would use', () => {
    /*
     * The figure on the nightly report has to be the figure that will actually
     * be paid. It gets there by calling the payment engine's own formula
     * rather than repeating the arithmetic here — a second copy would drift,
     * and a report that quietly disagrees with the payment is worse than no
     * report.
     *
     * Brand pays ฿1,000, GoGoCash takes 20%, so the friend keeps ฿800 and
     * their inviter is owed 15% of that: ฿120.
     */
    const row = bonusDebtRowFrom(
      { system: 20 },
      {
        payout: 1000,
        referral_bonus_dispatch_status: 'exhausted',
      },
      // A partner row whose shop has no Max cap of its own.
      new Map(),
    );

    expect(row.netCashback).toBe(800);
    expect(
      summariseBonusDebt({
        rows: [row],
        livePercent: 15,
        counts: { purchasesFinished: 1, recordsWritten: 1 },
        now: NOW,
      }).owedSatang,
    ).toBe(12000);
  });

  it('#3106 > values a purchase with saved terms on those terms, cut, not on the live fee', () => {
    // Saved: 30% fee, no cap. Live: 40% and a 10 cap. The friend is paid
    // cut(50.935 x 0.7) = 35.65, so that is the debt's base.
    const row = bonusDebtRowFrom(
      { system: 40, max_cap: 10 },
      {
        payout: 50.935,
        terms_fee_percent: 30,
        datetime_conversion: new Date('2026-09-01T00:00:00.000Z'),
        referral_bonus_dispatch_status: 'exhausted',
      },
      new Map(),
    );
    expect(row.netCashback).toBe(35.65);
  });
});

describe('bonusOwedSatang > cut, never round (#3106)', () => {
  it('cuts the owed satang', () => {
    // 0.666 → 0.66; 15% is 9.9 satang → 9 (a round counted 10).
    expect(bonusOwedSatang(0.666, 15)).toBe(9);
    expect(bonusOwedSatang(24.958, 15)).toBe(374);
  });
});

describe('classifyBonusDebt > after the rounding was removed', () => {
  it('given a zero bonus on a friend who genuinely earned nothing > then nobody is owed anything', () => {
    /*
     * This changed under our feet. Before 19 September the bonus was floored to
     * whole baht, so 'zero_bonus' nearly always meant money had been rounded
     * away and somebody was owed it.
     *
     * The floor is gone now, so a fresh 'zero_bonus' means what it says: the
     * friend received no cashback, and a share of nothing is nothing. Counting
     * those as debt would put an invented number in the nightly report every
     * single night — the exact way an alert gets muted and stops working.
     */
    expect(
      classifyBonusDebt(
        {
          referral_bonus_dispatch_status: 'settled',
          referral_bonus_dispatch_outcome: 'zero_bonus',
          netCashback: 0,
        },
        NOW,
      ).verdict,
    ).toBe('no_debt');
  });

  it('given a zero bonus on a friend who did earn something > then it is still money owed', () => {
    /*
     * The other half, and the reason the fix is not simply "stop counting
     * zero_bonus". Every one of these written BEFORE the floor was removed is
     * real unpaid money, and the friend's cashback is what tells the two apart
     * without needing to know when anything was deployed.
     */
    expect(
      classifyBonusDebt(
        {
          referral_bonus_dispatch_status: 'settled',
          referral_bonus_dispatch_outcome: 'zero_bonus',
          netCashback: 4,
        },
        NOW,
      ),
    ).toEqual({ verdict: 'owed', reason: 'rounded_away' });
  });
});
