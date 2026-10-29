import { cutMoneyToMicro } from '@gogocash/contracts';

import {
  cutMoney2,
  cutMoney2Expression,
  cutMoneyToMinor,
  cutMoneyToMinorExpression,
  sumMoneyLines,
} from './cut-money';

describe('cutMoneyToMicro: six-decimal lanes, cut, never round (#3106)', () => {
  it('cutMoneyToMicro > given amounts past 6 decimals > then cuts to whole micro-units', () => {
    expect(cutMoneyToMicro(0.1234567)).toBe(123_456);
    expect(cutMoneyToMicro(10.5555559)).toBe(10_555_555);
  });

  it('cutMoneyToMicro > given binary float noise > then settles it before the cut', () => {
    expect(cutMoneyToMicro(0.5 - 0.165)).toBe(335_000);
    expect(cutMoneyToMicro(0.1 + 0.2)).toBe(300_000);
  });

  it('cutMoneyToMicro > given a large amount > then keeps every micro-unit', () => {
    expect(cutMoneyToMicro(12345.678901)).toBe(12_345_678_901);
  });

  it('cutMoneyToMicro > given a negative, a tiny negative or a non-finite amount > then cuts toward zero, never -0, and reads non-finite as 0', () => {
    expect(cutMoneyToMicro(-0.0000019)).toBe(-1);
    expect(Object.is(cutMoneyToMicro(-0.0000001), 0)).toBe(true);
    expect(cutMoneyToMicro(Number.NaN)).toBe(0);
    expect(cutMoneyToMicro(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe('cutMoney2 — cut to 2 decimals, never round (#3106)', () => {
  it('cuts the owner examples', () => {
    expect(cutMoney2(97.87000000000012)).toBe(97.87);
    expect(cutMoney2(24.958)).toBe(24.95);
  });

  it('never rounds up', () => {
    expect(cutMoney2(0.099)).toBe(0.09);
    expect(cutMoney2(35.6545)).toBe(35.65);
    expect(cutMoney2(1.005)).toBe(1);
    expect(cutMoney2(0.9872)).toBe(0.98);
  });

  it('does not lose a satang to binary noise (float guard)', () => {
    // 0.1 + 0.2 is 0.30000000000000004; 6.37 x 100 is 636.9999999999999.
    expect(cutMoney2(0.1 + 0.2)).toBe(0.3);
    expect(cutMoney2(6.37)).toBe(6.37);
    expect(cutMoney2(9.1 * 0.7)).toBe(6.37);
    expect(cutMoney2(0.29)).toBe(0.29);
    expect(cutMoney2(1.15)).toBe(1.15);
  });

  it('keeps a tiny real amount (no minimum per order, #3127)', () => {
    expect(cutMoney2(0.03)).toBe(0.03);
    expect(cutMoney2(0.001)).toBe(0);
  });

  it('cuts a reversal toward zero, so it cancels its line exactly', () => {
    expect(cutMoney2(-24.958)).toBe(-24.95);
    expect(cutMoney2(24.958) + cutMoney2(-24.958)).toBe(0);
    expect(Object.is(cutMoney2(-0.001), -0)).toBe(false);
  });

  it('treats an unreadable amount as 0', () => {
    expect(cutMoney2(Number.NaN)).toBe(0);
    expect(cutMoney2(Number.POSITIVE_INFINITY)).toBe(0);
    expect(cutMoney2(Number.NEGATIVE_INFINITY)).toBe(0);
  });

  it('is idempotent on an amount that is already cut', () => {
    for (const value of [0.01, 0.29, 6.37, 24.95, 97.87, 12345.67]) {
      expect(cutMoney2(cutMoney2(value))).toBe(cutMoney2(value));
      expect(cutMoney2(value)).toBe(value);
    }
  });

  it('gives whole satang', () => {
    expect(cutMoneyToMinor(97.87000000000012)).toBe(9787);
    expect(cutMoneyToMinor(24.958)).toBe(2495);
    expect(cutMoneyToMinor(0.1 + 0.2)).toBe(30);
  });
});

describe('sumMoneyLines — totals add cut lines and are never cut again', () => {
  it('adds already-cut lines exactly, with no binary dust', () => {
    expect(sumMoneyLines([0.1, 0.2])).toBe(0.3);
    expect(sumMoneyLines([24.95, 97.87, 0.03])).toBe(122.85);
    const many = Array.from({ length: 1000 }, () => 0.07);
    expect(sumMoneyLines(many)).toBe(70);
  });

  it('is the sum of the lines, not a cut of a raw sum', () => {
    // Lines 0.005 + 0.005 are each 0 once cut; a cut of the raw sum (0.01)
    // would invent a satang no line has.
    expect(sumMoneyLines([0.005, 0.005])).toBe(0);
    expect(cutMoney2(0.005 + 0.005)).toBe(0.01);
  });

  it('is 0 for no lines', () => {
    expect(sumMoneyLines([])).toBe(0);
  });
});

describe('cutMoney2Expression — the MongoDB twin', () => {
  it('scales to satang, settles noise at six places, cuts, scales back', () => {
    expect(cutMoney2Expression('$amount')).toEqual({
      $divide: [
        { $trunc: { $round: [{ $multiply: ['$amount', 100] }, 6] } },
        100,
      ],
    });
  });
});

describe('cutMoneyToMinorExpression — whole satang in MongoDB', () => {
  it('is cutMoney2Expression without the scale back', () => {
    expect(cutMoneyToMinorExpression('$amount')).toEqual({
      $trunc: { $round: [{ $multiply: ['$amount', 100] }, 6] },
    });
    expect(cutMoney2Expression('$amount')).toEqual({
      $divide: [cutMoneyToMinorExpression('$amount'), 100],
    });
  });
});
