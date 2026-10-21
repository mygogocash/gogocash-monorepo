import {
  applyBulkPlatformFee,
  buildBulkCommissionPatch,
  DEFAULT_BULK_PLATFORM_FEE_PERCENT,
  parseBulkCommissionIntent,
  resolveBulkFeePercent,
} from './bulk-attach-commission';

describe('bulk-attach-commission fee math', () => {
  it('applyBulkPlatformFee > 10% raw at 30% fee → 7 commission_store', () => {
    expect(applyBulkPlatformFee(10, 30)).toBe(7);
  });

  it('applyBulkPlatformFee > uses configured fee (20% → factor 0.8)', () => {
    expect(applyBulkPlatformFee(10, 20)).toBe(8);
  });

  it('applyBulkPlatformFee > cuts to 2 decimals, never rounds (#3106)', () => {
    expect(applyBulkPlatformFee(3.33, 30)).toBe(2.33);
    // 1.234 x 0.8 = 0.9872 → 0.98 (a round would store 0.99).
    expect(applyBulkPlatformFee(1.234, 20)).toBe(0.98);
    // 9.1 x 0.7 = 6.369999999999999 in binary: still 6.37.
    expect(applyBulkPlatformFee(9.1, 30)).toBe(6.37);
  });

  it('resolveBulkFeePercent > falls back to 30 when missing / invalid', () => {
    expect(resolveBulkFeePercent(undefined)).toBe(
      DEFAULT_BULK_PLATFORM_FEE_PERCENT,
    );
    expect(resolveBulkFeePercent(null)).toBe(DEFAULT_BULK_PLATFORM_FEE_PERCENT);
    expect(resolveBulkFeePercent(NaN)).toBe(DEFAULT_BULK_PLATFORM_FEE_PERCENT);
    expect(resolveBulkFeePercent(100)).toBe(DEFAULT_BULK_PLATFORM_FEE_PERCENT);
    expect(resolveBulkFeePercent(25)).toBe(25);
  });
});

describe('parseBulkCommissionIntent', () => {
  it('blank / zero rate → no intent (no commission change)', () => {
    expect(parseBulkCommissionIntent({})).toEqual({ ok: true, intent: null });
    expect(
      parseBulkCommissionIntent({
        commission_type: 'percent',
        default_rate: 0,
      }),
    ).toEqual({ ok: true, intent: null });
    expect(
      parseBulkCommissionIntent({
        commission_type: 'percent',
        default_rate: undefined,
      }),
    ).toEqual({ ok: true, intent: null });
  });

  it('percent > 100 → error', () => {
    expect(
      parseBulkCommissionIntent({
        commission_type: 'percent',
        default_rate: 101,
      }),
    ).toEqual({
      ok: false,
      reason: 'percent_default_rate_must_be_0_to_100',
    });
  });

  it('percent 0–100 with optional max_rate + currency', () => {
    expect(
      parseBulkCommissionIntent({
        commission_type: 'percent',
        default_rate: 10,
        max_rate: 15,
        currency: 'thb',
      }),
    ).toEqual({
      ok: true,
      intent: {
        type: 'percent',
        defaultRate: 10,
        maxRate: 15,
        currency: 'THB',
      },
    });
  });

  it('flat intent keeps currency optional', () => {
    expect(
      parseBulkCommissionIntent({
        commission_type: 'flat',
        default_rate: 12,
        currency: 'USD',
      }),
    ).toEqual({
      ok: true,
      intent: { type: 'flat', defaultRate: 12, currency: 'USD' },
    });
  });

  it('rejects unknown commission_type', () => {
    expect(
      parseBulkCommissionIntent({
        commission_type: 'cpa',
        default_rate: 5,
      }),
    ).toEqual({
      ok: false,
      reason: 'commission_type_must_be_percent_or_flat',
    });
  });
});

describe('buildBulkCommissionPatch', () => {
  it('percent → only default in commissions; max_rate stays metadata', () => {
    expect(
      buildBulkCommissionPatch(
        { type: 'percent', defaultRate: 10, maxRate: 15 },
        30,
      ),
    ).toEqual({
      ok: true,
      type: 'percent',
      commissions: [{ Commission: '10%' }],
      commission_store: 7,
      fee_percent: 30,
      max_rate: 15,
    });
  });

  it('flat → commissions with currency, no commission_store, flat – manual note', () => {
    expect(
      buildBulkCommissionPatch(
        { type: 'flat', defaultRate: 12, currency: 'USD' },
        30,
      ),
    ).toEqual({
      ok: true,
      type: 'flat',
      commissions: [{ Commission: '12 USD' }],
      commission_store: undefined,
      fee_percent: 30,
      note: 'flat – manual',
    });
  });
});
