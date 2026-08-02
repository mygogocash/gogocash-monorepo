import { refereeQualifiesForReferralBonus } from './referral-bonus-eligibility';

describe('refereeQualifiesForReferralBonus', () => {
  it('given a referee with a Firebase-verified E.164 phone > then it qualifies', () => {
    expect(
      refereeQualifiesForReferralBonus({ verified_phone_e164: '+66811111111' }),
    ).toBe(true);
  });

  it('given a referee with no verified_phone_e164 field > then it does not qualify', () => {
    expect(refereeQualifiesForReferralBonus({})).toBe(false);
  });

  it('given a referee with an undefined verified_phone_e164 > then it does not qualify', () => {
    expect(
      refereeQualifiesForReferralBonus({ verified_phone_e164: undefined }),
    ).toBe(false);
  });

  it('given a referee with an explicit null verified_phone_e164 > then it does not qualify', () => {
    expect(
      refereeQualifiesForReferralBonus({ verified_phone_e164: null }),
    ).toBe(false);
  });

  it('given a referee with an empty string phone > then it does not qualify', () => {
    expect(refereeQualifiesForReferralBonus({ verified_phone_e164: '' })).toBe(
      false,
    );
  });

  it('given a referee with a whitespace-only phone > then it does not qualify', () => {
    expect(
      refereeQualifiesForReferralBonus({ verified_phone_e164: '   ' }),
    ).toBe(false);
  });

  it('given a null referee > then it does not qualify', () => {
    expect(refereeQualifiesForReferralBonus(null)).toBe(false);
  });

  it('given an undefined referee > then it does not qualify', () => {
    expect(refereeQualifiesForReferralBonus(undefined)).toBe(false);
  });
});
