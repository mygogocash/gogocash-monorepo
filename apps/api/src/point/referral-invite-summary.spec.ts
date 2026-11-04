import {
  summariseReferralFriends,
  type ReferralFriendSummary,
} from './referral-invite-summary';

/**
 * The invitation list's two-stage question: has this friend only created an
 * account, or have they actually shopped?
 *
 * Until now the client answered it by hardcoding "account" on every row, so the
 * "Shopped with Us" tab was empty on live data for every member, always. The
 * answer has to come from here because nothing in the referral point payload
 * carries it.
 *
 * Two independent signals feed the answer, and they are NOT the same thing:
 *
 *  - an APPROVED, non-payout conversion on the friend's account — that is
 *    shopping, whether or not it earned the inviter anything;
 *  - a referral payout row — money the inviter was actually paid, which is what
 *    the row's dots and total are counting.
 *
 * A friend can have the first without the second (the bonus was switched off, the
 * bonus rounded to zero, or they are past their tenth purchase). Treating the
 * payout rows as the only signal would put those friends back in the wrong tab,
 * which is the bug being fixed here wearing a different hat.
 */

const summary = (
  over: Partial<Parameters<typeof summariseReferralFriends>[0]> = {},
) =>
  summariseReferralFriends({
    approvedPurchaserIds: [],
    payouts: [],
    ...over,
  });

const get = (
  result: ReadonlyMap<string, ReferralFriendSummary>,
  id: string,
): ReferralFriendSummary =>
  result.get(id) ?? {
    hasShopped: false,
    bonusConversionCount: 0,
    bonusEarned: 0,
    bonusPending: 0,
    bonusPendingCount: 0,
    bonusTakenBackCount: 0,
  };

describe('summariseReferralFriends > given an approved purchase > then the friend has shopped', () => {
  it('marks a friend with an approved purchase as shopped', () => {
    const result = summary({ approvedPurchaserIds: ['friend-a'] });
    expect(get(result, 'friend-a').hasShopped).toBe(true);
  });

  it('leaves a friend with no purchase as not shopped', () => {
    const result = summary({ approvedPurchaserIds: ['friend-a'] });
    expect(get(result, 'friend-b').hasShopped).toBe(false);
  });

  it('marks a friend who earned a bonus but is missing from the purchase set', () => {
    // A paid bonus PROVES an approved purchase happened — the money is only
    // released after approval. If the conversion query missed it (a legacy row
    // whose user_id was never backfilled, say), the payout is still proof.
    const result = summary({
      payouts: [{ refereeId: 'friend-c', state: 'paid', bonusAmount: 12 }],
    });
    expect(get(result, 'friend-c').hasShopped).toBe(true);
  });
});

describe('summariseReferralFriends > given referral payouts > then it counts and totals per friend', () => {
  it('counts one dot per payout and adds the money up', () => {
    const result = summary({
      approvedPurchaserIds: ['friend-a'],
      payouts: [
        { refereeId: 'friend-a', state: 'paid', bonusAmount: 10 },
        { refereeId: 'friend-a', state: 'paid', bonusAmount: 25.5 },
        { refereeId: 'friend-a', state: 'paid', bonusAmount: 4.5 },
      ],
    });
    expect(get(result, 'friend-a').bonusConversionCount).toBe(3);
    expect(get(result, 'friend-a').bonusEarned).toBe(40);
  });

  it('keeps each friend’s money separate', () => {
    const result = summary({
      payouts: [
        { refereeId: 'friend-a', state: 'paid', bonusAmount: 10 },
        { refereeId: 'friend-b', state: 'paid', bonusAmount: 70 },
      ],
    });
    expect(get(result, 'friend-a').bonusEarned).toBe(10);
    expect(get(result, 'friend-b').bonusEarned).toBe(70);
  });

  it('reports zero for a friend who shopped but earned the inviter nothing', () => {
    // Real case: the eleventh purchase onwards pays nothing, and a purchase
    // made while the bonus was switched off pays nothing either. They shopped.
    const result = summary({ approvedPurchaserIds: ['friend-a'] });
    expect(get(result, 'friend-a')).toEqual({
      hasShopped: true,
      bonusConversionCount: 0,
      bonusEarned: 0,
      bonusPending: 0,
      bonusPendingCount: 0,
      bonusTakenBackCount: 0,
    });
  });

  it('adds fractional bonuses without floating-point dust', () => {
    // 0.1 + 0.2 is 0.30000000000000004 in binary floating point, and this
    // number is rendered next to a member's money.
    const result = summary({
      payouts: [
        { refereeId: 'friend-a', state: 'paid', bonusAmount: 0.1 },
        { refereeId: 'friend-a', state: 'paid', bonusAmount: 0.2 },
      ],
    });
    expect(get(result, 'friend-a').bonusEarned).toBe(0.3);
  });

  it('cuts each bonus to whole satang before adding, never rounding (#3106)', () => {
    // 24.958 is 24.95 and 0.999 is 0.99 once cut; a rounding would show
    // 24.96 + 1.00 and invent two satang the member was never paid.
    const result = summary({
      payouts: [
        { refereeId: 'friend-a', state: 'paid', bonusAmount: 24.958 },
        { refereeId: 'friend-a', state: 'paid', bonusAmount: 0.999 },
        {
          refereeId: 'friend-a',
          state: 'paid',
          bonusAmount: 97.87000000000012,
        },
      ],
    });
    expect(get(result, 'friend-a').bonusEarned).toBe(123.81);
  });

  it('ignores a payout with an unusable amount rather than poisoning the total', () => {
    const result = summary({
      payouts: [
        { refereeId: 'friend-a', state: 'paid', bonusAmount: 10 },
        { refereeId: 'friend-a', state: 'paid', bonusAmount: Number.NaN },
      ],
    });
    expect(get(result, 'friend-a').bonusEarned).toBe(10);
    // The row still happened, so it still counts as a purchase that earned.
    expect(get(result, 'friend-a').bonusConversionCount).toBe(2);
  });
});

/*
 * #3484 S2b: a bonus waiting for the partner is money the inviter has not been
 * paid, so it is not earned. It is shown beside the earned total as pending. A
 * voided bonus is neither.
 */
describe('summariseReferralFriends > given bonuses waiting for the partner > then earned and pending are kept apart', () => {
  it('counts a paid bonus as earned and a pending one as pending, and marks the friend as shopped', () => {
    const result = summary({
      payouts: [
        { refereeId: 'friend-a', state: 'paid', bonusAmount: 10 },
        { refereeId: 'friend-a', state: 'pending', bonusAmount: 25.5 },
      ],
    });
    expect(get(result, 'friend-a')).toEqual({
      hasShopped: true,
      bonusConversionCount: 2,
      bonusEarned: 10,
      bonusPending: 25.5,
      bonusPendingCount: 1,
      bonusTakenBackCount: 0,
    });
  });

  it('leaves a voided bonus out of both the earned and the pending totals', () => {
    const result = summary({
      payouts: [
        { refereeId: 'friend-a', state: 'voided', bonusAmount: 4.5 },
        { refereeId: 'friend-a', state: 'paid', bonusAmount: 10 },
      ],
    });
    expect(get(result, 'friend-a').bonusEarned).toBe(10);
    expect(get(result, 'friend-a').bonusPending).toBe(0);
  });

  /*
   * #3484 S2b: a dot is one of the friend's slots. A voided bonus frees its slot,
   * so it draws no dot.
   */
  it('a voided bonus draws no dot', () => {
    const result = summary({
      payouts: [
        { refereeId: 'friend-a', state: 'paid', bonusAmount: 10 },
        { refereeId: 'friend-a', state: 'voided', bonusAmount: 4.5 },
      ],
    });
    expect(get(result, 'friend-a').bonusConversionCount).toBe(1);
  });

  /*
   * #3484 S2b: a waiting bonus holds its slot and draws a dot beside a paid one.
   * Only a voided bonus frees its slot.
   */
  it('a waiting bonus holds a dot beside the paid ones, and a voided one frees its own', () => {
    const result = summary({
      payouts: [
        { refereeId: 'friend-a', state: 'paid', bonusAmount: 10 },
        { refereeId: 'friend-a', state: 'pending', bonusAmount: 25.5 },
        { refereeId: 'friend-a', state: 'voided', bonusAmount: 4.5 },
      ],
    });
    expect(get(result, 'friend-a').bonusConversionCount).toBe(2);
  });
});

/*
 * #3484 S2b (L2): a voided bonus is proof of a rejected purchase, so it does not
 * mark the friend as having shopped. A waiting one was minted on an approved order.
 */
describe('summariseReferralFriends > given only a voided bonus > then the friend has not shopped (#3484 S2b L2)', () => {
  it('does not mark the friend as shopped when the only bonus is voided', () => {
    const result = summary({
      payouts: [{ refereeId: 'friend-a', state: 'voided', bonusAmount: 4.5 }],
    });

    expect(get(result, 'friend-a').hasShopped).toBe(false);
  });

  it('still marks the friend as shopped when a waiting bonus is the only one', () => {
    const result = summary({
      payouts: [{ refereeId: 'friend-a', state: 'pending', bonusAmount: 4.5 }],
    });

    expect(get(result, 'friend-a').hasShopped).toBe(true);
  });
});

describe('summariseReferralFriends > given nothing at all > then it answers empty, not undefined', () => {
  it('returns an empty map for a member who has invited nobody', () => {
    expect(summary().size).toBe(0);
  });

  it('never returns a negative or fractional count', () => {
    const result = summary({
      payouts: [{ refereeId: 'friend-a', state: 'paid', bonusAmount: 5 }],
    });
    const count = get(result, 'friend-a').bonusConversionCount;
    expect(Number.isInteger(count)).toBe(true);
    expect(count).toBeGreaterThan(0);
  });
});
