import type { ReferralBonusState } from 'src/point/referral-bonus-state';
import {
  friendConversionBand,
  summariseFriendEarnings,
} from './referral-friend-earnings';

/**
 * What the admin Referrals table shows for one friend: how many of their
 * purchases paid the inviter, and how much the inviter was actually paid.
 *
 * MONEY (R0), but read-only. This is a reporting figure, not a payout — it can
 * never move money. It can still mislead, which is the risk being pinned here:
 * an operator reads these two numbers side by side and judges the referral
 * programme by them, so a count that does not match the money beside it reads
 * as a bug in the payout engine rather than a bug in this summary.
 *
 * Both numbers therefore come from ONE source — the payout ledger. A payout row
 * exists only after the inviter's wallet was credited, so counting rows and
 * summing their amounts can never disagree.
 */

/** A paid bonus unless a test says otherwise (#3484 S2b: state is required). */
function row(
  refereeId: string,
  amount: unknown,
  state: ReferralBonusState = 'paid',
) {
  return { referee_id: refereeId, bonus_amount: amount, state };
}

describe('summariseFriendEarnings', () => {
  it('given no payout rows > then every friend reads zero', () => {
    const out = summariseFriendEarnings([], ['friend-a', 'friend-b']);

    expect(out.get('friend-a')).toEqual({
      conversions: 0,
      earned: 0,
      pending: 0,
    });
    expect(out.get('friend-b')).toEqual({
      conversions: 0,
      earned: 0,
      pending: 0,
    });
  });

  it('given several payouts for one friend > then it counts the rows and sums the money', () => {
    const out = summariseFriendEarnings(
      [row('friend-a', 18), row('friend-a', 42), row('friend-a', 36)],
      ['friend-a'],
    );

    expect(out.get('friend-a')).toEqual({
      conversions: 3,
      earned: 96,
      pending: 0,
    });
  });

  it('given payouts for two friends > then neither total leaks into the other', () => {
    const out = summariseFriendEarnings(
      [row('friend-a', 18), row('friend-b', 500), row('friend-a', 12)],
      ['friend-a', 'friend-b'],
    );

    expect(out.get('friend-a')).toEqual({
      conversions: 2,
      earned: 30,
      pending: 0,
    });
    expect(out.get('friend-b')).toEqual({
      conversions: 1,
      earned: 500,
      pending: 0,
    });
  });

  it('given a friend on the page with no payouts > then they still get a row, not undefined', () => {
    const out = summariseFriendEarnings(
      [row('friend-a', 18)],
      ['friend-a', 'friend-quiet'],
    );

    expect(out.get('friend-quiet')).toEqual({
      conversions: 0,
      earned: 0,
      pending: 0,
    });
  });

  /*
   * Mongo hands ObjectIds back as objects, not strings. A summary keyed on the
   * raw value would miss every row and report a page of honest-looking zeros —
   * the worst failure here, because nothing on screen would look wrong.
   */
  it('given ObjectId-shaped ids > then they match the string ids the page carries', () => {
    const objectIdish = {
      toString: () => 'friend-a',
    };
    const out = summariseFriendEarnings(
      [{ referee_id: objectIdish, bonus_amount: 25, state: 'paid' }],
      ['friend-a'],
    );

    expect(out.get('friend-a')).toEqual({
      conversions: 1,
      earned: 25,
      pending: 0,
    });
  });

  it('given a payout for someone not on this page > then it is ignored', () => {
    const out = summariseFriendEarnings(
      [row('friend-a', 10), row('friend-elsewhere', 999)],
      ['friend-a'],
    );

    expect(out.get('friend-a')).toEqual({
      conversions: 1,
      earned: 10,
      pending: 0,
    });
    expect(out.get('friend-elsewhere')).toBeUndefined();
  });

  /*
   * An unreadable amount must not poison the total. The row still happened —
   * the inviter's wallet was credited — so it counts as a conversion; only the
   * money it contributes is dropped. Silently discarding the row instead would
   * make the count disagree with a payout that really exists.
   */
  it('given an unreadable amount > then the conversion still counts and the money does not', () => {
    const out = summariseFriendEarnings(
      [row('friend-a', 20), row('friend-a', null), row('friend-a', 'nonsense')],
      ['friend-a'],
    );

    expect(out.get('friend-a')).toEqual({
      conversions: 3,
      earned: 20,
      pending: 0,
    });
  });

  it('given a negative amount > then it is not subtracted from what was paid', () => {
    const out = summariseFriendEarnings(
      [row('friend-a', 20), row('friend-a', -50)],
      ['friend-a'],
    );

    expect(out.get('friend-a')).toEqual({
      conversions: 2,
      earned: 20,
      pending: 0,
    });
  });

  it('given fractional amounts > then the total is not left with floating-point dust', () => {
    const out = summariseFriendEarnings(
      [row('friend-a', 0.1), row('friend-a', 0.2)],
      ['friend-a'],
    );

    expect(out.get('friend-a')?.earned).toBe(0.3);
  });

  it('#3106 > adds the paid bonuses in whole satang and never rounds the total', () => {
    const lines = Array.from({ length: 300 }, () => row('friend-a', 0.07));
    expect(
      summariseFriendEarnings(lines, ['friend-a']).get('friend-a'),
    ).toEqual({
      conversions: 300,
      earned: 21,
      pending: 0,
    });
  });
});

/*
 * #3484 S2b: a bonus still waiting for the partner is not earned, and a voided one
 * is earned by nobody. The row still counts as a conversion, as it always has: the
 * count is the friend's slots, and it has never been money.
 */
describe('summariseFriendEarnings > given bonuses in each state > then only the paid ones are earned (#3484 S2b)', () => {
  it('reports a bonus waiting for the partner as pending, beside what is earned', () => {
    const out = summariseFriendEarnings(
      [row('friend-a', 10), row('friend-a', 25.5, 'pending')],
      ['friend-a'],
    );

    expect(out.get('friend-a')).toEqual({
      conversions: 2,
      earned: 10,
      pending: 25.5,
    });
  });

  it('leaves a voided bonus out of the money and out of the slots', () => {
    const out = summariseFriendEarnings(
      [row('friend-a', 10), row('friend-a', 4.5, 'voided')],
      ['friend-a'],
    );

    expect(out.get('friend-a')).toEqual({
      conversions: 1,
      earned: 10,
      pending: 0,
    });
  });

  /*
   * #3484 S2b: a waiting bonus holds one of the friend's slots, and a voided one
   * frees its slot. The friend's band is read from these counts.
   */
  it('a waiting bonus holds its slot, and a voided one frees it', () => {
    const out = summariseFriendEarnings(
      [
        row('friend-a', 10),
        row('friend-a', 25.5, 'pending'),
        row('friend-a', 4.5, 'voided'),
      ],
      ['friend-a'],
    );

    expect(out.get('friend-a')?.conversions).toBe(2);
  });

  it('a voided bonus frees the band slot, and a waiting one holds it', () => {
    const voidedOnly = summariseFriendEarnings(
      [row('friend-a', 4.5, 'voided')],
      ['friend-a'],
    ).get('friend-a');
    const waiting = summariseFriendEarnings(
      [row('friend-a', 25.5, 'pending')],
      ['friend-a'],
    ).get('friend-a');

    expect(friendConversionBand(voidedOnly?.conversions ?? 0, 2)).toBe('none');
    expect(friendConversionBand(waiting?.conversions ?? 0, 2)).toBe(
      'under_limit',
    );
  });

  /*
   * A row whose state is not known adds to the count and to no money total, so a
   * caller that forgets the state shows zero rather than an overstated figure.
   */
  it('never reads a row whose state is unknown as earned', () => {
    const out = summariseFriendEarnings(
      [{ referee_id: 'friend-a', bonus_amount: 7 }],
      ['friend-a'],
    );

    expect(out.get('friend-a')).toEqual({
      conversions: 1,
      earned: 0,
      pending: 0,
    });
  });
});

describe('friendConversionBand (#4067)', () => {
  it('reads a paid count against the paying limit the way the table prints it', () => {
    expect(friendConversionBand(0, 10)).toBe('none');
    expect(friendConversionBand(1, 10)).toBe('under_limit');
    expect(friendConversionBand(9, 10)).toBe('under_limit');
    expect(friendConversionBand(10, 10)).toBe('at_limit');
    expect(friendConversionBand(12, 10)).toBe('at_limit');
  });

  it('with no limit set, nobody reaches it', () => {
    expect(friendConversionBand(25, 0)).toBe('under_limit');
  });
});
