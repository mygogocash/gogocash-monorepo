import {
  cutMoneyToSatang,
  isReferralBonusEligibleStamp,
  isReferralBonusSourceConfirmed,
} from './referral-bonus-eligibility';

describe('isReferralBonusEligibleStamp (#3101)', () => {
  it('only the literal true qualifies', () => {
    expect(isReferralBonusEligibleStamp(true)).toBe(true);
    expect(isReferralBonusEligibleStamp(false)).toBe(false);
    expect(isReferralBonusEligibleStamp(undefined)).toBe(false);
    expect(isReferralBonusEligibleStamp(null)).toBe(false);
  });
});

describe('cutMoneyToSatang (#3101 / #3106)', () => {
  it('cuts to 2 decimals and never rounds up', () => {
    expect(cutMoneyToSatang(97.87000000000012)).toBe(97.87);
    expect(cutMoneyToSatang(24.958)).toBe(24.95);
    expect(cutMoneyToSatang(0.735)).toBe(0.73);
    expect(cutMoneyToSatang(1)).toBe(1);
    expect(cutMoneyToSatang(0)).toBe(0);
  });

  it('refuses non-finite or negative amounts', () => {
    expect(() => cutMoneyToSatang(Number.NaN)).toThrow();
    expect(() => cutMoneyToSatang(-0.01)).toThrow();
  });
});

describe('isReferralBonusSourceConfirmed (#3101 ↔ #3107)', () => {
  it('accepts the platform settled spellings until #3107 splits paid from approved', () => {
    expect(isReferralBonusSourceConfirmed('approved')).toBe(true);
    expect(isReferralBonusSourceConfirmed('paid')).toBe(true);
    expect(isReferralBonusSourceConfirmed(' Approved ')).toBe(true);
  });

  it('refuses pending and rejected', () => {
    expect(isReferralBonusSourceConfirmed('pending')).toBe(false);
    expect(isReferralBonusSourceConfirmed('rejected')).toBe(false);
    expect(isReferralBonusSourceConfirmed('')).toBe(false);
    expect(isReferralBonusSourceConfirmed(undefined)).toBe(false);
  });
});
