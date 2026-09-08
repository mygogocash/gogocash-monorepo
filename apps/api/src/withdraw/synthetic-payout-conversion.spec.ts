import {
  isFeeExemptConversion,
  isSyntheticPayoutConversion,
  notASyntheticPayoutFilter,
  QUEST_REWARD_OFFER_NAME,
  REFERRAL_BONUS_OFFER_NAME,
} from './synthetic-payout-conversion';

describe('telling a payout apart from a purchase', () => {
  it('given a quest prize > is a payout', () => {
    expect(
      isSyntheticPayoutConversion({ offer_name: QUEST_REWARD_OFFER_NAME }),
    ).toBe(true);
  });

  it('given a referral bonus > is a payout', () => {
    expect(
      isSyntheticPayoutConversion({ offer_name: REFERRAL_BONUS_OFFER_NAME }),
    ).toBe(true);
  });

  it('given the older quest marker alone > is still a payout', () => {
    expect(
      isSyntheticPayoutConversion({
        offer_name: 'anything',
        quest_synthetic_reward: true,
      }),
    ).toBe(true);
  });

  it('given a real shopping conversion > is not a payout', () => {
    expect(
      isSyntheticPayoutConversion({
        offer_name: 'Agoda',
        quest_synthetic_reward: false,
      }),
    ).toBe(false);
  });

  it('given a row with no offer name at all > is not a payout', () => {
    expect(isSyntheticPayoutConversion({})).toBe(false);
  });

  it('does not match on a name that merely contains the payout name', () => {
    expect(
      isSyntheticPayoutConversion({
        offer_name: `not_a_${REFERRAL_BONUS_OFFER_NAME}`,
      }),
    ).toBe(false);
  });
});

describe('the mongo fragment that keeps payouts out of purchase queries', () => {
  it('excludes both payout kinds and the legacy marker', () => {
    expect(notASyntheticPayoutFilter).toEqual({
      quest_synthetic_reward: { $ne: true },
      offer_name: {
        $nin: [QUEST_REWARD_OFFER_NAME, REFERRAL_BONUS_OFFER_NAME],
      },
    });
  });
});

describe('which conversions escape the withdrawal fee', () => {
  /*
   * A payout is GoGoCash's own share being handed on — the fee has already been
   * taken out of the brand's cashback that funded it. Charging the fee again
   * would take it twice, and the inviter would receive less than the share they
   * were promised.
   */
  it('given a referral bonus > the fee does not apply', () => {
    expect(
      isFeeExemptConversion({ offer_name: REFERRAL_BONUS_OFFER_NAME }),
    ).toBe(true);
  });

  it('given a quest prize > the fee does not apply, as before', () => {
    expect(isFeeExemptConversion({ offer_name: QUEST_REWARD_OFFER_NAME })).toBe(
      true,
    );
  });

  it('given real shopping cashback > the fee applies', () => {
    expect(isFeeExemptConversion({ offer_name: 'Shopee' })).toBe(false);
  });
});
