import { buildReferralReceipt } from 'src/admin/referrals/referral-receipt';
import { summariseFriendEarnings } from 'src/admin/referrals/referral-friend-earnings';

import { referralBonusTakenBackOf } from './referral-bonus-state';
import { summariseReferralFriends } from './referral-invite-summary';

/**
 * 18B (#4812) slice 3b (founder, R119): a paid bonus the clawback took back
 * stays paid and in every gross total, and says so beside its amount. A final
 * take-back frees the friend's slot (the clawback freed it); an open one keeps
 * it while it can still be given back.
 */
const OPEN_AT = new Date('2026-11-03T17:00:05.000Z');
const FINAL_AT = new Date('2026-11-04T17:00:05.000Z');
const paidBonus = (over: Record<string, unknown> = {}) => ({
  conversion_status: 'approved',
  referral_bonus_settled_at: new Date('2026-10-30T02:00:00.000Z'),
  ...over,
});
const payoutRow = { createdAt: new Date('2026-10-29T03:00:00.000Z') };

describe('referralBonusTakenBackOf (18B slice 3b, #4812)', () => {
  it('reads final first, then open, and nothing for a bonus not taken back', () => {
    const of = (bonus: Record<string, unknown>) =>
      referralBonusTakenBackOf({ bonus, payout: payoutRow });
    expect(
      of(
        paidBonus({
          referral_bonus_reversal_open_at: OPEN_AT,
          referral_bonus_reversal_final_at: FINAL_AT,
        }),
      ),
    ).toBe('final');
    expect(of(paidBonus({ referral_bonus_reversal_open_at: OPEN_AT }))).toBe(
      'open',
    );
    expect(of(paidBonus())).toBeUndefined();
    expect(
      of(paidBonus({ referral_bonus_reversal_open_at: 'not a date' })),
    ).toBeUndefined();
  });

  it('reads a final marker that is not a valid date as absent', () => {
    const of = (bonus: Record<string, unknown>) =>
      referralBonusTakenBackOf({ bonus, payout: payoutRow });
    // Only a valid date is a marker, as the clawback reads it by type: a
    // final take-back frees the slot, so a stray value must never do that.
    expect(
      of(
        paidBonus({
          referral_bonus_reversal_open_at: OPEN_AT,
          referral_bonus_reversal_final_at: 'not a date',
        }),
      ),
    ).toBe('open');
    expect(
      of(
        paidBonus({
          referral_bonus_reversal_open_at: OPEN_AT,
          referral_bonus_reversal_final_at: new Date('not a date'),
        }),
      ),
    ).toBe('open');
    expect(
      of(paidBonus({ referral_bonus_reversal_final_at: 'not a date' })),
    ).toBeUndefined();
  });

  it('never marks a bonus that is not paid', () => {
    for (const conversion_status of ['pending', 'rejected']) {
      expect(
        referralBonusTakenBackOf({
          bonus: paidBonus({
            conversion_status,
            referral_bonus_reversal_open_at: OPEN_AT,
            referral_bonus_reversal_final_at: FINAL_AT,
          }),
          payout: payoutRow,
        }),
      ).toBeUndefined();
    }
  });
});

describe('summariseReferralFriends > a taken-back bonus (18B slice 3b, #4812)', () => {
  const friend = 'friend-1';
  const summary = summariseReferralFriends({
    approvedPurchaserIds: [friend],
    payouts: [
      { refereeId: friend, bonusAmount: 10, state: 'paid' },
      { refereeId: friend, bonusAmount: 20, state: 'paid', takenBack: 'open' },
      { refereeId: friend, bonusAmount: 40, state: 'paid', takenBack: 'final' },
      { refereeId: friend, bonusAmount: 80, state: 'voided' },
    ],
  }).get(friend);

  it('keeps every paid bonus in earned: the total is gross', () => {
    expect(summary?.bonusEarned).toBe(70);
  });

  it('frees the dot of a final take-back and keeps the dot of an open one', () => {
    expect(summary?.bonusConversionCount).toBe(2);
  });

  it('counts both take-backs, open and final, for the row to say Taken back', () => {
    expect(summary?.bonusTakenBackCount).toBe(2);
  });
});

describe('summariseFriendEarnings > a taken-back bonus (18B slice 3b, #4812)', () => {
  const earnings = summariseFriendEarnings(
    [
      { referee_id: 'f1', bonus_amount: 10, state: 'paid' },
      { referee_id: 'f1', bonus_amount: 20, state: 'paid', taken_back: 'open' },
      {
        referee_id: 'f1',
        bonus_amount: 40,
        state: 'paid',
        taken_back: 'final',
      },
    ],
    ['f1'],
  ).get('f1');

  it('frees the slot of a final take-back only, and keeps all three earned', () => {
    expect(earnings).toMatchObject({ conversions: 2, earned: 70 });
  });
});

describe('buildReferralReceipt > a taken-back bonus (18B slice 3b, #4812)', () => {
  const rows = [
    {
      idempotency_key: 'k1',
      source_conversion_id: 701,
      bonus_amount: 10,
      percent: 15,
    },
    {
      idempotency_key: 'k2',
      source_conversion_id: 702,
      bonus_amount: 20,
      percent: 15,
    },
    {
      idempotency_key: 'k3',
      source_conversion_id: 703,
      bonus_amount: 40,
      percent: 15,
    },
  ];
  const bonusByKey = new Map([
    ['k1', paidBonus()],
    ['k2', paidBonus({ referral_bonus_reversal_open_at: OPEN_AT })],
    [
      'k3',
      paidBonus({
        referral_bonus_reversal_open_at: OPEN_AT,
        referral_bonus_reversal_final_at: FINAL_AT,
      }),
    ],
  ]);
  const receipt = buildReferralReceipt(rows, bonusByKey);
  const lineOf = (id: string) =>
    receipt.lines.find((line) => line.conversion_id === id);

  it('marks each taken-back line, open or final, and leaves the others alone', () => {
    expect([lineOf('701'), lineOf('702'), lineOf('703')]).toEqual([
      expect.not.objectContaining({ taken_back: expect.anything() }),
      expect.objectContaining({ state: 'paid', taken_back: 'open' }),
      expect.objectContaining({ state: 'paid', taken_back: 'final' }),
    ]);
  });

  it('keeps every paid line in the totals, and frees only the final slot', () => {
    expect(receipt.totals).toMatchObject({
      slots: 2,
      conversions: 3,
      earned: 70,
    });
  });
});
