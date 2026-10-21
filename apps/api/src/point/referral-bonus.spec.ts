import * as referralBonus from './referral-bonus';
import {
  REFERRAL_BONUS_ACTION,
  calculateReferralBonusPoints,
  referralBonusPayoutKey,
  referralBonusSatang,
} from './referral-bonus';
import { bonusOwedSatang } from './referral-bonus-watch';

describe('the retired REFERRAL_BONUS_ENABLED gate (#3101)', () => {
  it('is no longer exported, so nothing can gate a payout on it again', () => {
    // The admin Referral bonus switch, copied onto each account at sign-up,
    // decides who earns. An environment reader here would be a second answer.
    expect(referralBonus).not.toHaveProperty('isReferralBonusEnabled');
  });
});

describe('calculateReferralBonusPoints', () => {
  it('keeps the satang rather than flooring to a whole baht', () => {
    // 10% of 265 = 26.50, and it used to pay 26. Changed 19 September 2026.
    expect(calculateReferralBonusPoints(265, 10)).toBe(26.5);
  });

  it('returns 0 when the percent is 0 (feature effectively disabled)', () => {
    expect(calculateReferralBonusPoints(1000, 0)).toBe(0);
  });

  it('returns 0 when the source cashback is 0', () => {
    expect(calculateReferralBonusPoints(0, 25)).toBe(0);
  });

  it('clamps percent above 100 down to 100 (never overpay past the source)', () => {
    expect(calculateReferralBonusPoints(200, 150)).toBe(200);
  });

  it('treats a negative percent as 0 rather than clawing back', () => {
    expect(calculateReferralBonusPoints(200, -10)).toBe(0);
  });

  it('rejects a non-finite or negative source amount (never pay on a reversal)', () => {
    expect(() => calculateReferralBonusPoints(-5, 10)).toThrow();
    expect(() => calculateReferralBonusPoints(Number.NaN, 10)).toThrow();
    expect(() => calculateReferralBonusPoints(Infinity, 10)).toThrow();
  });
});

describe('referralBonusPayoutKey', () => {
  it('derives a deterministic key namespaced off the referee source payout key', () => {
    expect(
      referralBonusPayoutKey('legacy:purchase:conversion:involve:44:default'),
    ).toBe(
      'referral:bonus:v1:source:legacy:purchase:conversion:involve:44:default',
    );
  });

  it('is stable across calls (same input -> same key)', () => {
    const a = referralBonusPayoutKey('legacy:purchase:conversion:x');
    const b = referralBonusPayoutKey('legacy:purchase:conversion:x');
    expect(a).toBe(b);
  });

  it('rejects an empty source payout key', () => {
    expect(() => referralBonusPayoutKey('')).toThrow();
    expect(() => referralBonusPayoutKey('   ')).toThrow();
  });
});

describe('REFERRAL_BONUS_ACTION', () => {
  it('is the ledger action string used for referral bonus Point rows', () => {
    expect(REFERRAL_BONUS_ACTION).toBe('referral_bonus');
  });
});

describe('calculateReferralBonusPoints > the bonus keeps its satang', () => {
  it('given a friend who earned one baht > then the inviter is owed fifteen satang, not nothing', () => {
    /*
     * The owner's call, 19 September 2026: 15% of whatever the friend earned,
     * whatever the number is.
     *
     * The friend's own cashback keeps its satang — a member can earn ฿0.15 in
     * their own right. The inviter's share was the only figure in the system
     * floored to whole baht, so anything under ฿1 paid nothing at all and was
     * recorded as a correct settlement. Same system, two different rules.
     */
    expect(calculateReferralBonusPoints(1, 15)).toBe(0.15);
  });

  it('given a friend who earned four baht > then sixty satang is owed', () => {
    expect(calculateReferralBonusPoints(4, 15)).toBe(0.6);
  });

  it('given a number with a long tail > then it lands on a whole satang', () => {
    /*
     * 6.67 x 15% is 1.0005 baht. Money stops at the satang, and one rounding
     * at the end keeps it off binary-fraction dust like 0.6000000000000001.
     */
    expect(calculateReferralBonusPoints(6.67, 15)).toBe(1);
  });
});

describe('calculateReferralBonusPoints > cut, never round (#3106)', () => {
  it('never rounds a share up', () => {
    // 0.666 → 0.66 cut; 15% of that is 0.099 → 0.09 (a round paid 0.10).
    expect(calculateReferralBonusPoints(0.666, 15)).toBe(0.09);
    // 6.669 → 6.66 cut; 15% is 0.999 → 0.99 (a round paid 1.00).
    expect(calculateReferralBonusPoints(6.669, 15)).toBe(0.99);
  });

  it('cuts the friend line first, then the share: 24.958 x 15% is 3.74', () => {
    expect(calculateReferralBonusPoints(24.958, 15)).toBe(3.74);
    expect(referralBonusSatang(24.958, 15)).toBe(374);
  });

  it('does not lose a satang to float noise', () => {
    // 4 x 15% = 0.6000000000000001 in binary; 20 x 15% = 3 exactly.
    expect(calculateReferralBonusPoints(4, 15)).toBe(0.6);
    expect(calculateReferralBonusPoints(20, 15)).toBe(3);
    expect(calculateReferralBonusPoints(97.87000000000012, 10)).toBe(9.78);
  });

  it('pays exactly what the unpaid-bonus report says is owed', () => {
    for (let satang = 1; satang <= 20000; satang += 37) {
      const net = satang / 100 + 0.0037;
      const paid = calculateReferralBonusPoints(net, 15);
      expect(paid).toBe(referralBonusSatang(net, 15) / 100);
      expect(bonusOwedSatang(net, 15)).toBe(referralBonusSatang(net, 15));
    }
  });
});
