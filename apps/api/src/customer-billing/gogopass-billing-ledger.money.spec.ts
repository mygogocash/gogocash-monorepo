import {
  minorToMajorCut2,
  toMinorUnits,
} from './gogopass-billing-ledger.money';

describe('toMinorUnits', () => {
  it('converts THB prices to integer satang exactly', () => {
    expect(toMinorUnits(49, 'THB')).toBe(4_900);
    expect(toMinorUnits(490, 'thb')).toBe(49_000);
    expect(toMinorUnits(0.1 + 0.2, 'THB')).toBeNull();
    expect(toMinorUnits(19.99, 'THB')).toBe(1_999);
    expect(toMinorUnits(1.1, 'THB')).toBe(110);
    expect(toMinorUnits(0, 'THB')).toBe(0);
    expect(toMinorUnits(-0, 'THB')).toBe(0);
  });

  it('keeps the sign of a refund', () => {
    expect(toMinorUnits(-49, 'THB')).toBe(-4_900);
    expect(toMinorUnits(-19.99, 'THB')).toBe(-1_999);
  });

  it('uses the ISO 4217 exponent of the currency', () => {
    expect(toMinorUnits(1_200, 'JPY')).toBe(1_200);
    expect(toMinorUnits(25_000, 'VND')).toBe(25_000);
    expect(toMinorUnits(1.234, 'KWD')).toBe(1_234);
    expect(toMinorUnits(4.99, 'USD')).toBe(499);
  });

  it('refuses a value the currency cannot represent instead of rounding it', () => {
    expect(toMinorUnits(1.005, 'THB')).toBeNull();
    expect(toMinorUnits(12.5, 'JPY')).toBeNull();
    expect(toMinorUnits(1e-7, 'THB')).toBeNull();
  });

  it('refuses non-finite amounts and malformed currencies', () => {
    expect(toMinorUnits(Number.NaN, 'THB')).toBeNull();
    expect(toMinorUnits(Number.POSITIVE_INFINITY, 'THB')).toBeNull();
    expect(toMinorUnits(49, 'baht')).toBeNull();
    expect(toMinorUnits(49, '')).toBeNull();
    expect(toMinorUnits('49' as unknown as number, 'THB')).toBeNull();
    expect(toMinorUnits(Number.MAX_SAFE_INTEGER, 'THB')).toBeNull();
  });
});

describe('minorToMajorCut2 (#4069 S1d)', () => {
  it('converts 2-decimal currencies to exact major units with normalized code', () => {
    expect(minorToMajorCut2(9_900, 'THB')).toEqual({
      amount: 99,
      currency: 'THB',
    });
    expect(minorToMajorCut2(4_950, 'thb')).toEqual({
      amount: 49.5,
      currency: 'THB',
    });
    expect(minorToMajorCut2(1999, 'USD')).toEqual({
      amount: 19.99,
      currency: 'USD',
    });
    expect(minorToMajorCut2(0, 'THB')).toEqual({ amount: 0, currency: 'THB' });
    expect(minorToMajorCut2(-0, 'THB')).toEqual({ amount: 0, currency: 'THB' });
  });

  it('keeps negative sign for refunds', () => {
    expect(minorToMajorCut2(-9_900, 'THB')).toEqual({
      amount: -99,
      currency: 'THB',
    });
    expect(minorToMajorCut2(-4_999, 'THB')).toEqual({
      amount: -49.99,
      currency: 'THB',
    });
  });

  it('keeps 0-decimal currencies as integer major units', () => {
    expect(minorToMajorCut2(1_200, 'JPY')).toEqual({
      amount: 1_200,
      currency: 'JPY',
    });
    expect(minorToMajorCut2(-25_000, 'VND')).toEqual({
      amount: -25_000,
      currency: 'VND',
    });
  });

  it('cuts 3-decimal currencies toward zero (never rounds)', () => {
    expect(minorToMajorCut2(1_239, 'KWD')).toEqual({
      amount: 1.23,
      currency: 'KWD',
    });
    expect(minorToMajorCut2(-1_239, 'KWD')).toEqual({
      amount: -1.23,
      currency: 'KWD',
    });
    expect(minorToMajorCut2(-5, 'BHD')).toEqual({
      amount: 0,
      currency: 'BHD',
    });
    expect(Object.is(minorToMajorCut2(-5, 'BHD')!.amount, -0)).toBe(false);
  });

  it('returns null for non-integer amounts or missing/malformed currencies', () => {
    expect(minorToMajorCut2(null, 'THB')).toBeNull();
    expect(minorToMajorCut2(undefined, 'THB')).toBeNull();
    expect(minorToMajorCut2(99.5, 'THB')).toBeNull();
    expect(minorToMajorCut2(Number.NaN, 'THB')).toBeNull();
    expect(minorToMajorCut2(9_900, null)).toBeNull();
    expect(minorToMajorCut2(9_900, '')).toBeNull();
    expect(minorToMajorCut2(9_900, 'baht')).toBeNull();
  });
});
