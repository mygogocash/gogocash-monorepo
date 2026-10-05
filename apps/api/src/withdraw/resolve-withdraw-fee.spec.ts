import {
  applyWithdrawFeeCouponDiscount,
  isWithdrawAmountAboveAvailableBalance,
  isWithdrawFeeCouponOwnedBy,
  normalizeWithdrawFeeCouponCode,
  remainingWithdrawFeeCouponUses,
  resolveBaseWithdrawFee,
  resolveWithdrawFeePreview,
  toWithdrawMinorUnits,
  type WithdrawFeeCouponLike,
  type WithdrawFeeRateLike,
} from './resolve-withdraw-fee';

describe('normalizeWithdrawFeeCouponCode', () => {
  it('normalizeWithdrawFeeCouponCode > given mixed case and spaces > then uppercases and trims', () => {
    expect(normalizeWithdrawFeeCouponCode('  goGo20  ')).toBe('GOGO20');
  });
});

describe('toWithdrawMinorUnits', () => {
  // Exported for the Solana rail (contract v0 §6.5); behaviour is unchanged.
  it('toWithdrawMinorUnits > given THB > then it scales by 100 and rounds to the nearest satang', () => {
    expect(toWithdrawMinorUnits(88.39, 'THB')).toBe(8839);
    expect(toWithdrawMinorUnits(88.386, 'thb')).toBe(8839);
  });

  it('toWithdrawMinorUnits > given any other currency > then it scales by 10^6', () => {
    expect(toWithdrawMinorUnits(1.000001, 'USDC')).toBe(1_000_001);
  });
});

describe('isWithdrawAmountAboveAvailableBalance', () => {
  it('compares THB as exact satang and tokens as exact six-decimal minor units', () => {
    expect(
      isWithdrawAmountAboveAvailableBalance({
        amount: 88.39,
        availableBalance: 88.386,
        currency: 'THB',
      }),
    ).toBe(false);
    expect(
      isWithdrawAmountAboveAvailableBalance({
        amount: 1.000001,
        availableBalance: 1,
        currency: 'USDC',
      }),
    ).toBe(true);
  });
});

// #1888: `you_will_receive` was computed by `roundMoney` (always 2dp) on the
// no-benefit path and by `normalizeWithdrawAmount` (6dp for USD) on the
// GoGoPass path. One field, two formulas, at two precisions — the shape that
// turns a sub-cent discrepancy into a large one after the next edit.
describe('USD quote precision (#1888)', () => {
  const usdFeeRate: WithdrawFeeRateLike = {
    fee_withdraw_usd: 0.5,
    minimum_withdraw_usd: 1,
  };

  it('preserves micro-USD precision on you_will_receive', () => {
    const result = resolveWithdrawFeePreview({
      feeRate: usdFeeRate,
      amount: 10.123456,
      availableBalance: 100,
      currency: 'USDC',
      method: 'minipay_manual',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 2dp rounding would report 9.62 and quietly keep 0.003456 USD.
    expect(result.you_will_receive).toBeCloseTo(9.623456, 9);
  });

  it('preserves micro-USD precision on remaining_cashback', () => {
    const result = resolveWithdrawFeePreview({
      feeRate: usdFeeRate,
      amount: 10.123456,
      availableBalance: 25.7654321,
      currency: 'USDC',
      method: 'minipay_manual',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.remaining_cashback).toBeCloseTo(15.641976, 9);
  });

  it('keeps THB quotes at satang precision', () => {
    const result = resolveWithdrawFeePreview({
      feeRate: { fee_withdraw_thb: 20, minimum_withdraw_thb: 50 },
      amount: 100.55,
      availableBalance: 500.25,
      currency: 'THB',
      method: 'bank_transfer',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.you_will_receive).toBeCloseTo(80.55, 9);
    expect(result.remaining_cashback).toBeCloseTo(399.7, 9);
  });

  it('preserves micro-USD precision through a percent coupon discount', () => {
    const result = resolveWithdrawFeePreview({
      feeRate: usdFeeRate,
      amount: 10,
      availableBalance: 100,
      currency: 'USDC',
      method: 'minipay_manual',
      coupon: {
        _id: 'c1',
        code: 'HALF',
        name: 'Half off',
        discount_mode: 'percent',
        // 33% of a 0.5 USD fee = 0.165 USD — a value 2dp cannot hold.
        discount_value: 33,
        currency: 'USD',
        disabled: false,
        start_at: new Date('2020-01-01'),
        end_at: new Date('2100-01-01'),
        unlimited_quantity: true,
        quantity_used: 0,
        usage_per_user: 5,
        applies_to: ['minipay_manual'],
      },
      userRedemptionCount: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.discount).toBeCloseTo(0.165, 9);
    expect(result.final_fee).toBeCloseTo(0.335, 9);
    expect(result.you_will_receive).toBeCloseTo(9.665, 9);
  });
});

describe('resolveBaseWithdrawFee', () => {
  const feeRate: WithdrawFeeRateLike = {
    fee_withdraw_thb: 20,
    fee_withdraw_usd: 1,
    minimum_withdraw_thb: 300,
    minimum_withdraw_usd: 10,
    global_withdraw_fee: 20,
    global_minimum_withdraw: 300,
    global_withdraw_currency: 'THB',
  };

  it('resolveBaseWithdrawFee > given THB > then uses fee_withdraw_thb and minimum_withdraw_thb', () => {
    expect(resolveBaseWithdrawFee(feeRate, 'THB')).toEqual({
      baseFee: 20,
      minWithdraw: 300,
      currency: 'THB',
    });
  });

  it('resolveBaseWithdrawFee > given USDT > then uses USD fee lane', () => {
    expect(resolveBaseWithdrawFee(feeRate, 'USDT')).toEqual({
      baseFee: 1,
      minWithdraw: 10,
      currency: 'USD',
    });
  });

  it('resolveBaseWithdrawFee > given a matching market region rule > then the rule wins over scalars', () => {
    const withRegions: WithdrawFeeRateLike = {
      ...feeRate,
      withdraw_regions: [
        {
          countryCode: 'VN',
          currency: 'USD',
          feeWithdraw: 0.5,
          minimumWithdraw: 5,
        },
      ],
    };
    expect(resolveBaseWithdrawFee(withRegions, 'USDT', 'VN')).toEqual({
      baseFee: 0.5,
      minWithdraw: 5,
      currency: 'USD',
    });
  });

  it('resolveBaseWithdrawFee > given the shared USD 1 / min 5 crypto lane > then quotes it for MM', () => {
    const withRegions: WithdrawFeeRateLike = {
      ...feeRate,
      withdraw_regions: [
        {
          countryCode: 'MM',
          currency: 'USD',
          feeWithdraw: 1,
          minimumWithdraw: 5,
        },
      ],
    };
    expect(resolveBaseWithdrawFee(withRegions, 'USDT', 'MM')).toEqual({
      baseFee: 1,
      minWithdraw: 5,
      currency: 'USD',
    });
  });

  it('resolveBaseWithdrawFee > given a USD-lane market with no authored rule > then uses usd-lane-default ($1 / min $5)', () => {
    const withRegions: WithdrawFeeRateLike = {
      ...feeRate,
      withdraw_regions: [
        {
          countryCode: 'VN',
          currency: 'USD',
          feeWithdraw: 0.5,
          minimumWithdraw: 5,
        },
      ],
    };
    // PH is on the USD fee lane with no authored row → shared stablecoin
    // constants, not the scalar minimum_withdraw_usd (10).
    expect(resolveBaseWithdrawFee(withRegions, 'USDT', 'PH')).toEqual({
      baseFee: 1,
      minWithdraw: 5,
      currency: 'USD',
    });
    // THB requests never take the USD lane default.
    expect(resolveBaseWithdrawFee(withRegions, 'THB', 'VN')).toEqual({
      baseFee: 20,
      minWithdraw: 300,
      currency: 'THB',
    });
  });

  // #2185 Phase 1b: the whole point of usd-lane-default is the ~190 markets
  // that exist ONLY in the live Mongo registry. The compiled SEEDED_COUNTRIES
  // fallback holds eight, so a caller that forgets to thread the live registry
  // silently drops every new market onto the scalar lane while admin readiness
  // (which does pass the registry) reports `lane-default` and clears Resume.
  it('resolveBaseWithdrawFee > given a registry-only USD-lane market > then uses usd-lane-default', () => {
    expect(
      resolveBaseWithdrawFee(feeRate, 'USDT', 'BR', [
        {
          iso2: 'BR',
          name: 'Brazil',
          timezone: 'America/Sao_Paulo',
          locale_ids: ['en'],
          payout_rails: ['crypto'],
          fee_lane: 'USD',
        },
      ]),
    ).toEqual({
      baseFee: 1,
      minWithdraw: 5,
      currency: 'USD',
    });
  });

  it('resolveBaseWithdrawFee > given a market absent from the passed registry > then falls through to the scalar lane', () => {
    expect(resolveBaseWithdrawFee(feeRate, 'USDT', 'BR', [])).toEqual({
      baseFee: 1,
      minWithdraw: 10,
      currency: 'USD',
    });
  });

  it('resolveBaseWithdrawFee > given an authored region row > then it still wins over usd-lane-default', () => {
    const withRegions: WithdrawFeeRateLike = {
      fee_withdraw_usd: 9,
      minimum_withdraw_usd: 99,
      withdraw_regions: [
        {
          countryCode: 'VN',
          currency: 'USD',
          feeWithdraw: 0.5,
          minimumWithdraw: 7,
        },
      ],
    };
    expect(resolveBaseWithdrawFee(withRegions, 'USDT', 'VN')).toEqual({
      baseFee: 0.5,
      minWithdraw: 7,
      currency: 'USD',
    });
  });

  it('resolveBaseWithdrawFee > given no market (TH legacy callers) > then behavior is unchanged even with rules present', () => {
    const withRegions: WithdrawFeeRateLike = {
      ...feeRate,
      withdraw_regions: [
        {
          countryCode: 'TH',
          currency: 'THB',
          feeWithdraw: 99,
          minimumWithdraw: 999,
        },
      ],
    };
    expect(resolveBaseWithdrawFee(withRegions, 'THB')).toEqual({
      baseFee: 20,
      minWithdraw: 300,
      currency: 'THB',
    });
  });

  // #1905: `withdraw_regions` has been admin-editable since the schema shipped
  // but was never read, so production may already hold a TH row authored with
  // no effect. Letting it outrank the global override would change live Thai
  // fees on deploy. Founder decision 2026-08-16: global wins for TH, region
  // rules apply only to non-default markets.
  it('resolveBaseWithdrawFee > given an authored TH region rule and a global override > then the global override still wins', () => {
    const withThRegion: WithdrawFeeRateLike = {
      ...feeRate,
      withdraw_regions: [
        {
          countryCode: 'TH',
          currency: 'THB',
          feeWithdraw: 99,
          minimumWithdraw: 999,
        },
      ],
    };
    expect(resolveBaseWithdrawFee(withThRegion, 'THB', 'TH')).toEqual({
      baseFee: 20,
      minWithdraw: 300,
      currency: 'THB',
    });
  });

  it('resolveBaseWithdrawFee > given an authored TH region rule and no global override > then the THB scalar lane still wins', () => {
    const withThRegion: WithdrawFeeRateLike = {
      fee_withdraw_thb: 20,
      minimum_withdraw_thb: 300,
      withdraw_regions: [
        {
          countryCode: 'TH',
          currency: 'THB',
          feeWithdraw: 99,
          minimumWithdraw: 999,
        },
      ],
    };
    expect(resolveBaseWithdrawFee(withThRegion, 'THB', 'TH')).toEqual({
      baseFee: 20,
      minWithdraw: 300,
      currency: 'THB',
    });
  });

  it('resolveBaseWithdrawFee > given a non-default market region rule > then it still outranks the global override', () => {
    const withVnRegion: WithdrawFeeRateLike = {
      ...feeRate,
      global_withdraw_fee: 2,
      global_withdraw_currency: 'USD',
      global_minimum_withdraw: 20,
      withdraw_regions: [
        {
          countryCode: 'VN',
          currency: 'USD',
          feeWithdraw: 0.5,
          minimumWithdraw: 5,
        },
      ],
    };
    expect(resolveBaseWithdrawFee(withVnRegion, 'USDT', 'VN')).toEqual({
      baseFee: 0.5,
      minWithdraw: 5,
      currency: 'USD',
    });
  });

  it('resolveBaseWithdrawFee > given lowercase or padded market input > then TH is still recognised as the default market', () => {
    const withThRegion: WithdrawFeeRateLike = {
      ...feeRate,
      withdraw_regions: [
        {
          countryCode: 'TH',
          currency: 'THB',
          feeWithdraw: 99,
          minimumWithdraw: 999,
        },
      ],
    };
    expect(resolveBaseWithdrawFee(withThRegion, 'THB', ' th ')).toEqual({
      baseFee: 20,
      minWithdraw: 300,
      currency: 'THB',
    });
  });

  it('resolveBaseWithdrawFee > given an incomplete region rule > then ignores it and uses usd-lane-default', () => {
    const withRegions: WithdrawFeeRateLike = {
      ...feeRate,
      withdraw_regions: [{ countryCode: 'VN', currency: 'USD' }],
    };
    expect(resolveBaseWithdrawFee(withRegions, 'USDT', 'VN')).toEqual({
      baseFee: 1,
      minWithdraw: 5,
      currency: 'USD',
    });
  });

  it('resolveBaseWithdrawFee > given a global fee without a global minimum > then keeps the currency minimum', () => {
    expect(
      resolveBaseWithdrawFee(
        {
          ...feeRate,
          global_minimum_withdraw: undefined,
        },
        'THB',
      ),
    ).toEqual({
      baseFee: 20,
      minWithdraw: 300,
      currency: 'THB',
    });
  });
});

describe('applyWithdrawFeeCouponDiscount', () => {
  const now = new Date('2026-07-18T00:00:00.000Z');

  function coupon(
    overrides: Partial<WithdrawFeeCouponLike> = {},
  ): WithdrawFeeCouponLike {
    return {
      _id: 'c1',
      code: 'SAVE10',
      name: 'Save 10',
      discount_mode: 'fixed',
      discount_value: 10,
      currency: 'THB',
      disabled: false,
      start_at: new Date('2026-01-01T00:00:00.000Z'),
      end_at: new Date('2026-12-31T00:00:00.000Z'),
      unlimited_quantity: true,
      quantity_used: 0,
      usage_per_user: 1,
      applies_to: ['bank_transfer'],
      ...overrides,
    };
  }

  it('applyWithdrawFeeCouponDiscount > given fixed discount > then subtracts value capped at base fee', () => {
    expect(
      applyWithdrawFeeCouponDiscount({
        baseFee: 20,
        currency: 'THB',
        method: 'bank_transfer',
        coupon: coupon({ discount_mode: 'fixed', discount_value: 10 }),
        userRedemptionCount: 0,
        now,
      }),
    ).toEqual({
      ok: true,
      discount: 10,
      finalFee: 10,
      couponCode: 'SAVE10',
      couponId: 'c1',
      couponName: 'Save 10',
    });
  });

  it('applyWithdrawFeeCouponDiscount > given fixed larger than fee > then caps discount at base fee', () => {
    const result = applyWithdrawFeeCouponDiscount({
      baseFee: 20,
      currency: 'THB',
      method: 'bank_transfer',
      coupon: coupon({ discount_mode: 'fixed', discount_value: 50 }),
      userRedemptionCount: 0,
      now,
    });
    expect(result).toMatchObject({ ok: true, discount: 20, finalFee: 0 });
  });

  it('applyWithdrawFeeCouponDiscount > given percent > then applies percent of fee', () => {
    const result = applyWithdrawFeeCouponDiscount({
      baseFee: 20,
      currency: 'THB',
      method: 'bank_transfer',
      coupon: coupon({ discount_mode: 'percent', discount_value: 50 }),
      userRedemptionCount: 0,
      now,
    });
    expect(result).toMatchObject({ ok: true, discount: 10, finalFee: 10 });
  });

  it('applyWithdrawFeeCouponDiscount > given waive > then zeroes fee', () => {
    const result = applyWithdrawFeeCouponDiscount({
      baseFee: 20,
      currency: 'THB',
      method: 'bank_transfer',
      coupon: coupon({ discount_mode: 'waive', discount_value: 0 }),
      userRedemptionCount: 0,
      now,
    });
    expect(result).toMatchObject({ ok: true, discount: 20, finalFee: 0 });
  });

  it('applyWithdrawFeeCouponDiscount > given disabled coupon > then rejects', () => {
    const result = applyWithdrawFeeCouponDiscount({
      baseFee: 20,
      currency: 'THB',
      method: 'bank_transfer',
      coupon: coupon({ disabled: true }),
      userRedemptionCount: 0,
      now,
    });
    expect(result).toEqual({ ok: false, reason: 'coupon_disabled' });
  });

  it('applyWithdrawFeeCouponDiscount > given expired window > then rejects', () => {
    const result = applyWithdrawFeeCouponDiscount({
      baseFee: 20,
      currency: 'THB',
      method: 'bank_transfer',
      coupon: coupon({
        end_at: new Date('2026-01-01T00:00:00.000Z'),
      }),
      userRedemptionCount: 0,
      now,
    });
    expect(result).toEqual({ ok: false, reason: 'coupon_expired' });
  });

  it('applyWithdrawFeeCouponDiscount > given exhausted quantity > then rejects', () => {
    const result = applyWithdrawFeeCouponDiscount({
      baseFee: 20,
      currency: 'THB',
      method: 'bank_transfer',
      coupon: coupon({
        unlimited_quantity: false,
        quantity: 5,
        quantity_used: 5,
      }),
      userRedemptionCount: 0,
      now,
    });
    expect(result).toEqual({ ok: false, reason: 'coupon_exhausted' });
  });

  it('applyWithdrawFeeCouponDiscount > given limited coupon without quantity > then rejects as exhausted', () => {
    const result = applyWithdrawFeeCouponDiscount({
      baseFee: 20,
      currency: 'THB',
      method: 'bank_transfer',
      coupon: coupon({
        unlimited_quantity: false,
        quantity: undefined,
        quantity_used: 0,
      }),
      userRedemptionCount: 0,
      now,
    });
    expect(result).toEqual({ ok: false, reason: 'coupon_exhausted' });
  });

  it('remainingWithdrawFeeCouponUses > given 12 uses and 1 redemption > then 11 remain', () => {
    expect(remainingWithdrawFeeCouponUses(12, 1)).toBe(11);
    expect(remainingWithdrawFeeCouponUses(12, 12)).toBe(0);
    expect(remainingWithdrawFeeCouponUses(12, 20)).toBe(0);
  });

  it('applyWithdrawFeeCouponDiscount > given usage_per_user reached > then rejects', () => {
    const result = applyWithdrawFeeCouponDiscount({
      baseFee: 20,
      currency: 'THB',
      method: 'bank_transfer',
      coupon: coupon({ usage_per_user: 1 }),
      userRedemptionCount: 1,
      now,
    });
    expect(result).toEqual({ ok: false, reason: 'coupon_user_limit' });
  });

  it('applyWithdrawFeeCouponDiscount > given currency mismatch > then rejects', () => {
    const result = applyWithdrawFeeCouponDiscount({
      baseFee: 1,
      currency: 'USD',
      method: 'bank_transfer',
      coupon: coupon({ currency: 'THB' }),
      userRedemptionCount: 0,
      now,
    });
    expect(result).toEqual({ ok: false, reason: 'coupon_currency_mismatch' });
  });

  it('applyWithdrawFeeCouponDiscount > given method not in applies_to > then rejects', () => {
    const result = applyWithdrawFeeCouponDiscount({
      baseFee: 20,
      currency: 'THB',
      method: 'on_chain',
      coupon: coupon({ applies_to: ['bank_transfer'] }),
      userRedemptionCount: 0,
      now,
    });
    expect(result).toEqual({ ok: false, reason: 'coupon_method_mismatch' });
  });

  describe('member-assigned coupons (Daily Rewards, D6/D7)', () => {
    const owner = '65f0c0ffee1234567890a001';
    const stranger = '65f0c0ffee1234567890a002';
    const assigned = (overrides: Partial<WithdrawFeeCouponLike> = {}) =>
      coupon({
        discount_mode: 'waive',
        discount_value: 0,
        unlimited_quantity: false,
        quantity: 1,
        assigned_user_id: owner,
        ...overrides,
      });

    it('applyWithdrawFeeCouponDiscount > given the owner > then waives the fee', () => {
      expect(
        applyWithdrawFeeCouponDiscount({
          baseFee: 30,
          currency: 'THB',
          method: 'bank_transfer',
          coupon: assigned(),
          userRedemptionCount: 0,
          userId: owner,
          now,
        }),
      ).toMatchObject({ ok: true, discount: 30, finalFee: 0 });
    });

    it.each([
      ['another member', stranger],
      ['no member at all', undefined],
      ['an empty member id', ''],
    ])(
      'applyWithdrawFeeCouponDiscount > given %s > then refuses with the internal coupon_not_owned reason',
      (_label, userId) => {
        expect(
          applyWithdrawFeeCouponDiscount({
            baseFee: 30,
            currency: 'THB',
            method: 'bank_transfer',
            coupon: assigned(),
            userRedemptionCount: 0,
            userId,
            now,
          }),
        ).toEqual({ ok: false, reason: 'coupon_not_owned' });
      },
    );

    it('applyWithdrawFeeCouponDiscount > given a stranger and a disabled or expired coupon > then ownership is checked first so no state leaks', () => {
      for (const overrides of [
        { disabled: true },
        { end_at: new Date('2026-01-02T00:00:00.000Z') },
        { quantity_used: 1 },
      ]) {
        expect(
          applyWithdrawFeeCouponDiscount({
            baseFee: 30,
            currency: 'THB',
            method: 'bank_transfer',
            coupon: assigned(overrides),
            userRedemptionCount: 0,
            userId: stranger,
            now,
          }),
        ).toEqual({ ok: false, reason: 'coupon_not_owned' });
      }
    });

    it('applyWithdrawFeeCouponDiscount > given an admin-authored coupon (no assignee) > then any member may redeem it exactly as before', () => {
      for (const userId of [owner, stranger, undefined]) {
        expect(
          applyWithdrawFeeCouponDiscount({
            baseFee: 20,
            currency: 'THB',
            method: 'bank_transfer',
            coupon: coupon({ assigned_user_id: undefined }),
            userRedemptionCount: 0,
            userId,
            now,
          }),
        ).toEqual({
          ok: true,
          discount: 10,
          finalFee: 10,
          couponCode: 'SAVE10',
          couponId: 'c1',
          couponName: 'Save 10',
        });
      }
    });

    it('isWithdrawFeeCouponOwnedBy > matches the assignee by string identity and treats unassigned coupons as public', () => {
      expect(isWithdrawFeeCouponOwnedBy(assigned(), owner)).toBe(true);
      expect(isWithdrawFeeCouponOwnedBy(assigned(), stranger)).toBe(false);
      expect(isWithdrawFeeCouponOwnedBy(assigned(), undefined)).toBe(false);
      expect(
        isWithdrawFeeCouponOwnedBy({ assigned_user_id: null }, stranger),
      ).toBe(true);
      expect(isWithdrawFeeCouponOwnedBy({}, undefined)).toBe(true);
    });

    it('resolveWithdrawFeePreview > given a stranger > then refuses before quoting', () => {
      expect(
        resolveWithdrawFeePreview({
          feeRate: { fee_withdraw_thb: 30, minimum_withdraw_thb: 100 },
          amount: 500,
          availableBalance: 1000,
          currency: 'THB',
          method: 'bank_transfer',
          coupon: assigned(),
          userRedemptionCount: 0,
          userId: stranger,
          now,
        }),
      ).toEqual({ ok: false, reason: 'coupon_not_owned' });
      expect(
        resolveWithdrawFeePreview({
          feeRate: { fee_withdraw_thb: 30, minimum_withdraw_thb: 100 },
          amount: 500,
          availableBalance: 1000,
          currency: 'THB',
          method: 'bank_transfer',
          coupon: assigned(),
          userRedemptionCount: 0,
          userId: owner,
          now,
        }),
      ).toMatchObject({ ok: true, final_fee: 0, you_will_receive: 500 });
    });
  });
});

describe('resolveWithdrawFeePreview', () => {
  const feeRate: WithdrawFeeRateLike = {
    fee_withdraw_thb: 20,
    fee_withdraw_usd: 1,
    minimum_withdraw_thb: 300,
    minimum_withdraw_usd: 10,
  };

  it('resolveWithdrawFeePreview > given amount and balance > then computes receive and remaining cashback', () => {
    const result = resolveWithdrawFeePreview({
      feeRate,
      amount: 500,
      availableBalance: 1000,
      currency: 'THB',
      method: 'bank_transfer',
    });
    expect(result).toEqual({
      ok: true,
      available_balance: 1000,
      min_withdraw: 300,
      base_fee: 20,
      discount: 0,
      final_fee: 20,
      you_will_receive: 480,
      remaining_cashback: 500,
      currency: 'THB',
    });
  });

  it('resolveWithdrawFeePreview > given waive coupon > then zeroes fee in preview', () => {
    const result = resolveWithdrawFeePreview({
      feeRate,
      amount: 500,
      availableBalance: 1000,
      currency: 'THB',
      method: 'bank_transfer',
      coupon: {
        _id: 'c1',
        code: 'FREEFEE',
        name: 'Free fee',
        discount_mode: 'waive',
        discount_value: 0,
        currency: 'THB',
        disabled: false,
        start_at: new Date('2020-01-01T00:00:00.000Z'),
        end_at: new Date('2099-01-01T00:00:00.000Z'),
        unlimited_quantity: true,
        quantity_used: 0,
        usage_per_user: 1,
        applies_to: ['bank_transfer'],
      },
      userRedemptionCount: 0,
      now: new Date('2026-07-18T00:00:00.000Z'),
    });
    expect(result).toMatchObject({
      ok: true,
      base_fee: 20,
      discount: 20,
      final_fee: 0,
      you_will_receive: 500,
      remaining_cashback: 500,
      coupon: { code: 'FREEFEE', name: 'Free fee' },
    });
  });

  it('resolveWithdrawFeePreview > given amount below min > then rejects', () => {
    const result = resolveWithdrawFeePreview({
      feeRate,
      amount: 100,
      availableBalance: 1000,
      currency: 'THB',
      method: 'bank_transfer',
    });
    expect(result).toEqual({ ok: false, reason: 'below_minimum' });
  });

  it('resolveWithdrawFeePreview > given amount above balance > then rejects', () => {
    const result = resolveWithdrawFeePreview({
      feeRate,
      amount: 1500,
      availableBalance: 1000,
      currency: 'THB',
      method: 'bank_transfer',
    });
    expect(result).toEqual({ ok: false, reason: 'insufficient_balance' });
  });

  it('resolveWithdrawFeePreview > given displayed full THB balance with fractional satang > then returns the canonical quote', () => {
    const result = resolveWithdrawFeePreview({
      feeRate: {
        fee_withdraw_thb: 20,
        minimum_withdraw_thb: 50,
      },
      amount: 88.39,
      availableBalance: 88.386,
      currency: 'THB',
      method: 'bank_transfer',
    });

    expect(result).toMatchObject({
      ok: true,
      available_balance: 88.39,
      final_fee: 20,
      remaining_cashback: 0,
      you_will_receive: 68.39,
    });
  });

  it('resolveWithdrawFeePreview > given a THB amount one satang above balance > then rejects', () => {
    expect(
      resolveWithdrawFeePreview({
        feeRate: {
          fee_withdraw_thb: 20,
          minimum_withdraw_thb: 50,
        },
        amount: 88.4,
        availableBalance: 88.39,
        currency: 'THB',
        method: 'bank_transfer',
      }),
    ).toEqual({ ok: false, reason: 'insufficient_balance' });
  });
});
