import {
  gogopassWaiverMinorUnits,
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

describe('gogopassWaiverMinorUnits', () => {
  it('records the float waiver fields as integer satang', () => {
    expect(
      gogopassWaiverMinorUnits({ baseFee: 30, discount: 20, finalFee: 10 }),
    ).toEqual({
      base_fee_minor: 3_000,
      discount_minor: 2_000,
      final_fee_minor: 1_000,
    });
    expect(
      gogopassWaiverMinorUnits({ baseFee: 25.5, discount: 20, finalFee: 5.5 }),
    ).toEqual({
      base_fee_minor: 2_550,
      discount_minor: 2_000,
      final_fee_minor: 550,
    });
  });

  it('holds base = discount + final for every fee the waiver can see', () => {
    for (let baseSatang = 1; baseSatang <= 10_000; baseSatang += 1) {
      const baseFee = baseSatang / 100;
      const discount = Math.round(Math.min(baseFee, 20) * 100) / 100;
      const finalFee = Math.round((baseFee - discount) * 100) / 100;
      const minor = gogopassWaiverMinorUnits({ baseFee, discount, finalFee });
      expect(minor).not.toBeNull();
      expect(minor!.base_fee_minor).toBe(baseSatang);
      expect(minor!.discount_minor + minor!.final_fee_minor).toBe(
        minor!.base_fee_minor,
      );
    }
  });

  it('returns null rather than a guessed amount when any field is unrepresentable', () => {
    expect(
      gogopassWaiverMinorUnits({
        baseFee: 12.345,
        discount: 12.345,
        finalFee: 0,
      }),
    ).toBeNull();
    expect(
      gogopassWaiverMinorUnits({ baseFee: -1, discount: 0, finalFee: -1 }),
    ).toBeNull();
    expect(
      gogopassWaiverMinorUnits({ baseFee: 30, discount: 20, finalFee: 9 }),
    ).toBeNull();
  });
});
