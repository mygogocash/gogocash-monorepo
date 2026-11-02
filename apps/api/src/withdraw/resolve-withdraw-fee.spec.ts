import {
  applyWithdrawFeeCouponDiscount,
  formatWithdrawableBalance,
  isWithdrawAmountAboveAvailableBalance,
  normalizeWithdrawFeeCouponCode,
  remainingWithdrawFeeCouponUses,
  resolveBaseWithdrawFee,
  resolveWithdrawFeePreview,
  type WithdrawFeeCouponLike,
  type WithdrawFeeRateLike,
} from './resolve-withdraw-fee';

describe('normalizeWithdrawFeeCouponCode', () => {
  it('normalizeWithdrawFeeCouponCode > given mixed case and spaces > then uppercases and trims', () => {
    expect(normalizeWithdrawFeeCouponCode('  goGo20  ')).toBe('GOGO20');
  });
});

describe('isWithdrawAmountAboveAvailableBalance', () => {
  it('compares THB as exact satang and tokens as exact six-decimal minor units', () => {
    // #3106: a balance of 88.386 is shown as 88.38, so 88.38 is the most it
    // allows (it allowed 88.39 while the gate rounded).
    expect(
      isWithdrawAmountAboveAvailableBalance({
        amount: 88.38,
        availableBalance: 88.386,
        currency: 'THB',
      }),
    ).toBe(false);
    expect(
      isWithdrawAmountAboveAvailableBalance({
        amount: 88.39,
        availableBalance: 88.386,
        currency: 'THB',
      }),
    ).toBe(true);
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

  it('applyWithdrawFeeCouponDiscount > given a base fee past 2 decimals > then cuts the base fee, never rounds it up (#3106 owner call 1)', () => {
    const result = applyWithdrawFeeCouponDiscount({
      baseFee: 20.006,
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

  describe('the coupon window edges (#5170)', () => {
    // A coupon for 1 to 30 Nov on Bangkok days (UTC+7, no daylight saving):
    // it starts at 00:00 on 1 Nov and ends at the last millisecond of 30 Nov,
    // Bangkok time. The engine compares instants, so both edges count and the
    // millisecond outside each edge does not. Every test passes `now`, so none
    // reads the clock.
    const startAt = new Date('2026-10-31T17:00:00.000Z');
    const endAt = new Date('2026-11-30T16:59:59.999Z');
    const applied = {
      ok: true,
      discount: 10,
      finalFee: 10,
      couponCode: 'SAVE10',
      couponId: 'c1',
      couponName: 'Save 10',
    };

    function applyAt(when: Date) {
      return applyWithdrawFeeCouponDiscount({
        baseFee: 20,
        currency: 'THB',
        method: 'bank_transfer',
        coupon: coupon({ start_at: startAt, end_at: endAt }),
        userRedemptionCount: 0,
        now: when,
      });
    }

    it('applyWithdrawFeeCouponDiscount > given 1 ms before the start > then coupon_not_started', () => {
      expect(applyAt(new Date('2026-10-31T16:59:59.999Z'))).toEqual({
        ok: false,
        reason: 'coupon_not_started',
      });
    });

    it('applyWithdrawFeeCouponDiscount > given now is exactly the start > then the coupon applies', () => {
      expect(applyAt(new Date('2026-10-31T17:00:00.000Z'))).toEqual(applied);
    });

    it('applyWithdrawFeeCouponDiscount > given 23:30 on 30 Nov in Bangkok > then the coupon applies', () => {
      const when = new Date('2026-11-30T23:30:00.000+07:00');
      expect(when.toISOString()).toBe('2026-11-30T16:30:00.000Z');
      expect(applyAt(when)).toEqual(applied);
    });

    it('applyWithdrawFeeCouponDiscount > given now is exactly the end > then the coupon applies', () => {
      expect(applyAt(new Date('2026-11-30T16:59:59.999Z'))).toEqual(applied);
    });

    it('applyWithdrawFeeCouponDiscount > given 1 ms after the end > then coupon_expired', () => {
      expect(applyAt(new Date('2026-11-30T17:00:00.000Z'))).toEqual({
        ok: false,
        reason: 'coupon_expired',
      });
    });

    it('applyWithdrawFeeCouponDiscount > given 00:30 on 1 Dec in Bangkok, still 30 Nov in UTC > then coupon_expired', () => {
      const when = new Date('2026-12-01T00:30:00.000+07:00');
      expect(when.toISOString()).toBe('2026-11-30T17:30:00.000Z');
      expect(applyAt(when)).toEqual({ ok: false, reason: 'coupon_expired' });
    });

    describe('a coupon on UTC days, as the classic page saved it before #5157 (#5215)', () => {
      // Before #5157 the classic page saved a 1 to 30 Nov coupon on UTC days,
      // from 00:00:00.000Z on 1 Nov to 23:59:59.000Z on 30 Nov, and such a row
      // keeps that window until its dates change. Both edges fall inside a
      // Bangkok day (07:00 on 1 Nov and 06:59:59 on 1 Dec), so comparing
      // Bangkok calendar days would let this coupon apply 7 hours before its
      // start and about 17 hours after its end. The engine compares instants.
      // Every test passes `now`, so none reads the clock.
      const utcStartAt = new Date('2026-11-01T00:00:00.000Z');
      const utcEndAt = new Date('2026-11-30T23:59:59.000Z');

      function applyUtcDayCouponAt(when: Date) {
        return applyWithdrawFeeCouponDiscount({
          baseFee: 20,
          currency: 'THB',
          method: 'bank_transfer',
          coupon: coupon({ start_at: utcStartAt, end_at: utcEndAt }),
          userRedemptionCount: 0,
          now: when,
        });
      }

      it('applyWithdrawFeeCouponDiscount > given 1 ms before a UTC-day start, the same Bangkok day (1 Nov) > then coupon_not_started', () => {
        const when = new Date('2026-10-31T23:59:59.999Z');
        expect(applyUtcDayCouponAt(when)).toEqual({
          ok: false,
          reason: 'coupon_not_started',
        });
      });

      // The stored edges count too (#5222): reading either edge as a calendar
      // day must not shrink this window and overcharge the member.
      it('applyWithdrawFeeCouponDiscount > given now is exactly a UTC-day start, 07:00 on 1 Nov in Bangkok > then the coupon applies', () => {
        const when = new Date('2026-11-01T00:00:00.000Z');
        expect(applyUtcDayCouponAt(when)).toEqual(applied);
      });

      it('applyWithdrawFeeCouponDiscount > given now is exactly a UTC-day end, 06:59:59 on 1 Dec in Bangkok > then the coupon applies', () => {
        const when = new Date('2026-11-30T23:59:59.000Z');
        expect(applyUtcDayCouponAt(when)).toEqual(applied);
      });

      it('applyWithdrawFeeCouponDiscount > given 1 s after a UTC-day end, the same Bangkok day (1 Dec) > then coupon_expired', () => {
        const when = new Date('2026-12-01T00:00:00.000Z');
        expect(applyUtcDayCouponAt(when)).toEqual({
          ok: false,
          reason: 'coupon_expired',
        });
      });
    });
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

  it('applyWithdrawFeeCouponDiscount > given 33.32% off a 20 THB fee > then the member pays the fee cut, 13.33, and the discount reads 6.67 (#3106 owner call 1)', () => {
    expect(
      applyWithdrawFeeCouponDiscount({
        baseFee: 20,
        currency: 'THB',
        method: 'bank_transfer',
        coupon: coupon({ discount_mode: 'percent', discount_value: 33.32 }),
        userRedemptionCount: 0,
        now,
      }),
    ).toMatchObject({ ok: true, discount: 6.67, finalFee: 13.33 });
  });

  it('applyWithdrawFeeCouponDiscount > given 33.3% off a 15 THB fee > then the 10.005 left is cut to 10.00 and the discount reads 5.00 (#3106 owner call 1)', () => {
    expect(
      applyWithdrawFeeCouponDiscount({
        baseFee: 15,
        currency: 'THB',
        method: 'bank_transfer',
        coupon: coupon({ discount_mode: 'percent', discount_value: 33.3 }),
        userRedemptionCount: 0,
        now,
      }),
    ).toMatchObject({ ok: true, discount: 5, finalFee: 10 });
  });

  it('applyWithdrawFeeCouponDiscount > given 33.334% off a 30 THB fee > then 19.99, never the rounded 20.00 (#3106 owner call 1)', () => {
    expect(
      applyWithdrawFeeCouponDiscount({
        baseFee: 30,
        currency: 'THB',
        method: 'bank_transfer',
        coupon: coupon({ discount_mode: 'percent', discount_value: 33.334 }),
        userRedemptionCount: 0,
        now,
      }),
    ).toMatchObject({ ok: true, discount: 10.01, finalFee: 19.99 });
  });

  it('applyWithdrawFeeCouponDiscount > given a fixed coupon past 2 decimals > then the fee left is cut (#3106 owner call 1)', () => {
    expect(
      applyWithdrawFeeCouponDiscount({
        baseFee: 20,
        currency: 'THB',
        method: 'bank_transfer',
        coupon: coupon({ discount_mode: 'fixed', discount_value: 3.333 }),
        userRedemptionCount: 0,
        now,
      }),
    ).toMatchObject({ ok: true, discount: 3.34, finalFee: 16.66 });
  });

  it('applyWithdrawFeeCouponDiscount > given 33.33333% off a 1 USD fee > then the micro-USD fee is cut, 0.666666 (#3106 owner call 1)', () => {
    expect(
      applyWithdrawFeeCouponDiscount({
        baseFee: 1,
        currency: 'USD',
        method: 'bank_transfer',
        coupon: coupon({
          currency: 'USD',
          discount_mode: 'percent',
          discount_value: 33.33333,
        }),
        userRedemptionCount: 0,
        now,
      }),
    ).toMatchObject({ ok: true, discount: 0.333334, finalFee: 0.666666 });
  });

  it('applyWithdrawFeeCouponDiscount > given 3% off a 10 THB fee > then 9.70, float noise never costs a satang (#3106 owner call 1)', () => {
    expect(
      applyWithdrawFeeCouponDiscount({
        baseFee: 10,
        currency: 'THB',
        method: 'bank_transfer',
        coupon: coupon({ discount_mode: 'percent', discount_value: 3 }),
        userRedemptionCount: 0,
        now,
      }),
    ).toMatchObject({ ok: true, discount: 0.3, finalFee: 9.7 });
  });

  it('applyWithdrawFeeCouponDiscount > given any percent coupon > then discount + fee is the base fee and the fee is never above the exact fee (#3106 owner call 1)', () => {
    const percents = [
      ...Array.from({ length: 99 }, (_, index) => index + 1),
      12.5,
      33.32,
      33.33,
      66.67,
      33.334,
    ];
    for (const baseFee of [10, 15, 20, 25, 30, 12.5]) {
      for (const percent of percents) {
        const r = applyWithdrawFeeCouponDiscount({
          baseFee,
          currency: 'THB',
          method: 'bank_transfer',
          coupon: coupon({ discount_mode: 'percent', discount_value: percent }),
          userRedemptionCount: 0,
          now,
        });
        if (!r.ok) throw new Error(`refused ${baseFee} ${percent}`);
        const exact = baseFee - (baseFee * percent) / 100;
        expect({
          base: baseFee,
          percent,
          sumMinor: Math.round((r.discount + r.finalFee) * 100),
        }).toEqual({
          base: baseFee,
          percent,
          sumMinor: Math.round(baseFee * 100),
        });
        expect({
          base: baseFee,
          percent,
          overExact: r.finalFee > exact + 1e-9,
        }).toEqual({ base: baseFee, percent, overExact: false });
        expect({
          base: baseFee,
          percent,
          underByASatang: exact - r.finalFee >= 0.01 - 1e-9,
        }).toEqual({ base: baseFee, percent, underByASatang: false });
      }
    }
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
    // #3106: the balance 88.386 is shown cut, as 88.38, and that is the full
    // balance a member can withdraw.
    const result = resolveWithdrawFeePreview({
      feeRate: {
        fee_withdraw_thb: 20,
        minimum_withdraw_thb: 50,
      },
      amount: 88.38,
      availableBalance: 88.386,
      currency: 'THB',
      method: 'bank_transfer',
    });

    expect(result).toMatchObject({
      ok: true,
      available_balance: 88.38,
      final_fee: 20,
      remaining_cashback: 0,
      you_will_receive: 68.38,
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

// #3106 (founder approval 2026-10-21): every screen shows the balance cut to
// 2 decimals, never rounded, so the gate cuts it too. A member can withdraw
// at most what they are shown; at most one satang less than when the gate
// rounded. The requested amount, the fee and the minimum keep main's rules.
describe('the balance gate cuts the available balance (#3106)', () => {
  const thbFeeRate: WithdrawFeeRateLike = {
    fee_withdraw_thb: 20,
    minimum_withdraw_thb: 50,
  };

  function aboveBalance(
    amount: number,
    availableBalance: number,
    currency = 'THB',
  ): boolean {
    return isWithdrawAmountAboveAvailableBalance({
      amount,
      availableBalance,
      currency,
    });
  }

  it('given a balance of 10.555 THB > then allows 10.55 and refuses 10.56', () => {
    expect(aboveBalance(10.55, 10.555)).toBe(false);
    expect(aboveBalance(10.56, 10.555)).toBe(true);
  });

  it('given a balance of exactly 10.55 THB > then still allows 10.55 exactly', () => {
    expect(aboveBalance(10.55, 10.55)).toBe(false);
    expect(aboveBalance(10.56, 10.55)).toBe(true);
  });

  it('given a balance of 0.005 THB > then allows nothing, not 0.01', () => {
    expect(aboveBalance(0.01, 0.005)).toBe(true);
  });

  it('given float noise in the balance > then never cuts a whole satang away', () => {
    expect(aboveBalance(0.3, 0.1 + 0.2)).toBe(false);
    expect(aboveBalance(88.39, 88.38999999999999)).toBe(false);
    expect(aboveBalance(6.37, 6.37)).toBe(false);
  });

  // The approval covers whole satang. Token lanes keep main's six-decimal
  // comparison, which never loses a micro-unit at large balances.
  it('given a six-decimal token balance > then keeps the six-decimal comparison', () => {
    expect(aboveBalance(1.000001, 1.0000009, 'USDC')).toBe(false);
    expect(aboveBalance(1.000002, 1.0000009, 'USDC')).toBe(true);
    expect(aboveBalance(10.555, 10.555, 'USD')).toBe(false);
    expect(aboveBalance(12345.000007, 12345.000007, 'USDT')).toBe(false);
  });

  it('given 49.999 THB and the 50 THB minimum > then the minimum is not withdrawable', () => {
    expect(
      resolveWithdrawFeePreview({
        feeRate: thbFeeRate,
        amount: 50,
        availableBalance: 49.999,
        currency: 'THB',
        method: 'bank_transfer',
      }),
    ).toEqual({ ok: false, reason: 'insufficient_balance' });
  });

  it('given 70.555 THB > then the fee-inclusive quote is built on 70.55', () => {
    expect(
      resolveWithdrawFeePreview({
        feeRate: thbFeeRate,
        amount: 70.55,
        availableBalance: 70.555,
        currency: 'THB',
        method: 'bank_transfer',
      }),
    ).toEqual({
      ok: true,
      available_balance: 70.55,
      min_withdraw: 50,
      base_fee: 20,
      discount: 0,
      final_fee: 20,
      you_will_receive: 50.55,
      remaining_cashback: 0,
      currency: 'THB',
    });
    expect(
      resolveWithdrawFeePreview({
        feeRate: thbFeeRate,
        amount: 70.56,
        availableBalance: 70.555,
        currency: 'THB',
        method: 'bank_transfer',
      }),
    ).toEqual({ ok: false, reason: 'insufficient_balance' });
  });

  it('given a fee coupon > then the fee and discount are unchanged and only the balance is cut', () => {
    const result = resolveWithdrawFeePreview({
      feeRate: thbFeeRate,
      amount: 60.55,
      availableBalance: 60.559,
      currency: 'THB',
      method: 'bank_transfer',
      coupon: {
        _id: 'c1',
        code: 'HALF',
        name: 'Half fee',
        discount_mode: 'percent',
        discount_value: 50,
        currency: 'THB',
        disabled: false,
        start_at: new Date('2026-01-01T00:00:00.000Z'),
        end_at: new Date('2026-12-31T00:00:00.000Z'),
        unlimited_quantity: true,
        quantity_used: 0,
        usage_per_user: 1,
        applies_to: ['bank_transfer'],
      },
      now: new Date('2026-07-18T00:00:00.000Z'),
    });
    expect(result).toMatchObject({
      ok: true,
      available_balance: 60.55,
      base_fee: 20,
      discount: 10,
      final_fee: 10,
      you_will_receive: 50.55,
      remaining_cashback: 0,
    });
  });
});

describe('formatWithdrawableBalance: the refusal text prints what the gate allows (#3106 owner call 3)', () => {
  it('formatWithdrawableBalance > given a THB balance past 2 decimals > then prints it cut', () => {
    expect(formatWithdrawableBalance(24.958, 'THB')).toBe('24.95');
    expect(formatWithdrawableBalance(0.1 + 0.2, 'THB')).toBe('0.30');
    expect(formatWithdrawableBalance(1234.5, 'THB')).toBe('1234.50');
  });

  it('formatWithdrawableBalance > given a token balance past 2 decimals > then prints the six-decimal maximum', () => {
    expect(formatWithdrawableBalance(10.559, 'USD')).toBe('10.559');
    expect(formatWithdrawableBalance(10.559, 'USDT')).toBe('10.559');
    expect(formatWithdrawableBalance(45, 'USDC')).toBe('45.00');
    expect(formatWithdrawableBalance(0.000001, 'cUSD')).toBe('0.000001');
    expect(formatWithdrawableBalance(1234.567891, 'USDT')).toBe('1234.567891');
  });

  it('formatWithdrawableBalance > given a token balance > then the printed amount is allowed and one micro-unit more is refused', () => {
    const balance = 10.5555555;
    const text = formatWithdrawableBalance(balance, 'USDC');
    expect({
      text,
      allowed: !isWithdrawAmountAboveAvailableBalance({
        amount: Number(text),
        availableBalance: balance,
        currency: 'USDC',
      }),
      oneMore: isWithdrawAmountAboveAvailableBalance({
        amount: Number(text) + 0.000001,
        availableBalance: balance,
        currency: 'USDC',
      }),
    }).toEqual({ text: '10.555556', allowed: true, oneMore: true });
  });

  it('formatWithdrawableBalance > given a balance that is not a finite number or a tiny negative > then prints 0.00', () => {
    expect(formatWithdrawableBalance(Number.NaN, 'THB')).toBe('0.00');
    expect(formatWithdrawableBalance(Number.NaN, 'USD')).toBe('0.00');
    expect(formatWithdrawableBalance(-0.0000001, 'USD')).toBe('0.00');
  });
});
