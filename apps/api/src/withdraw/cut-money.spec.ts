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

/** A seeded PRNG (mulberry32), so a failing amount reproduces exactly. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 2^53 / 100, which prints as 90071992547409.92: its satang are 2^53. */
const SAFE_AMOUNT = 2 ** 53 / 100;

/**
 * The property tests below cut hundreds of thousands of amounts each, which
 * takes about a second; a loaded machine (the pre-push gate runs many
 * workspaces at once) can stretch that past Jest's 5 second default.
 */
const PROPERTY_TIMEOUT_MS = 60_000;

/**
 * The decimal reference: the satang an amount's own digits spell (its
 * shortest round-trip string, `String(amount)`), cut toward zero on the digits
 * with BigInt, plus the one satang the float guard grants when the digits
 * below the satang read 0.9999995 or more. No float arithmetic at all.
 */
function digitsReferenceMinor(amount: number): bigint {
  const text = String(Math.abs(amount));
  if (!/^\d+(\.\d+)?$/.test(text)) {
    throw new Error(`reference needs a plain decimal, got ${text}`);
  }
  const [whole, fraction = ''] = text.split('.');
  const cut = BigInt(whole + `${fraction}00`.slice(0, 2));
  const below = `${fraction.slice(2)}0000000`.slice(0, 7);
  const minor = below >= '9999995' ? cut + BigInt(1) : cut;
  return amount < 0 ? -minor : minor;
}

/** The pre-#5322 cut (float multiply, then a six-place guard), for parity. */
function floatScaledMinor(value: number): number {
  const minor = Math.trunc(Number((value * 100).toFixed(6)));
  return minor === 0 ? 0 : minor;
}

describe('cutMoneyToMinor / cutMoney2 — cut on the decimal digits, so large amounts keep every satang (#5322)', () => {
  it('keeps the satang a float multiply lost above about 68 million', () => {
    // 74835839.85 x 100 is 7483583984.999999 in binary; the old cut gave .84.
    expect(cutMoneyToMinor(74835839.85)).toBe(7_483_583_985);
    expect(cutMoney2(74835839.85)).toBe(74835839.85);
    expect(cutMoneyToMinor(657474605.56)).toBe(65_747_460_556);
    expect(cutMoneyToMinor(67170051.07)).toBe(6_717_005_107);
    expect(cutMoneyToMinor(-74835839.85)).toBe(-7_483_583_985);
    expect(cutMoney2(-74835839.85)).toBe(-74835839.85);
  });

  it('cuts the card examples exactly', () => {
    expect(cutMoneyToMinor(999999999.99)).toBe(99_999_999_999);
    expect(cutMoney2(999999999.99)).toBe(999999999.99);
    expect(cutMoneyToMinor(68000000.01)).toBe(6_800_000_001);
    expect(cutMoney2(68000000.01)).toBe(68000000.01);
    expect(cutMoneyToMinor(999999999.999)).toBe(99_999_999_999);
    expect(cutMoneyToMinor(74835839.859)).toBe(7_483_583_985);
  });

  it('cuts near 2^53 / 100 without losing or inventing a satang', () => {
    expect(cutMoneyToMinor(90071992547409.92)).toBe(2 ** 53);
    expect(cutMoney2(90071992547409.92)).toBe(90071992547409.92);
    expect(cutMoneyToMinor(SAFE_AMOUNT)).toBe(2 ** 53);
    expect(cutMoneyToMinor(70368744177663.99)).toBe(7_036_874_417_766_399);
    // This number prints as 90071992547409.9; the old cut read a 1 satang that
    // its digits do not have.
    expect(String(90071992547409.9)).toBe('90071992547409.9');
    expect(cutMoneyToMinor(90071992547409.9)).toBe(9_007_199_254_740_990);
  });

  it('keeps the whole-number behaviour: a whole amount is scaled as it is', () => {
    expect(cutMoneyToMinor(2 ** 53)).toBe(2 ** 53 * 100);
    expect(cutMoneyToMinor(2 ** 53 - 1)).toBe((2 ** 53 - 1) * 100);
    expect(cutMoneyToMinor(-(2 ** 53))).toBe(-(2 ** 53) * 100);
    expect(cutMoneyToMinor(1e21)).toBe(1e23);
    // Prints as 1152921504606847200, not its exact digits: a whole amount is
    // never read off its printed digits.
    expect(cutMoneyToMinor(2 ** 60 + 2 ** 8)).toBe((2 ** 60 + 2 ** 8) * 100);
    expect(cutMoneyToMinor(90071992547409)).toBe(9_007_199_254_740_900);
    expect(Object.is(cutMoneyToMinor(-0), 0)).toBe(true);
    expect(cutMoney2(1_000_000_000)).toBe(1_000_000_000);
  });

  it('reads an amount JavaScript prints with an exponent (1.5e-7) as its digits', () => {
    expect(String(1.5e-7)).toBe('1.5e-7');
    expect(cutMoneyToMinor(1.5e-7)).toBe(0);
    expect(cutMoneyToMinor(9.99999999e-7)).toBe(0);
    expect(Object.is(cutMoneyToMinor(-1e-7), 0)).toBe(true);
    expect(cutMoneyToMinor(Number.MIN_VALUE)).toBe(0);
    expect(Object.is(cutMoney2(-Number.MIN_VALUE), 0)).toBe(true);
  });

  it('applies the float guard to the digits: 0.9999995 of a satang or more counts as the next satang', () => {
    // 0.009999995 is 0.9999995 satang: it rounds to 1.000000 at six places.
    // The old cut read 0.009999995 x 100 as 0.9999994999999999 and gave 0, so
    // the exact boundary is now decided by the digits, not by binary noise.
    expect(cutMoneyToMinor(0.009999995)).toBe(1);
    expect(cutMoneyToMinor(0.009999994)).toBe(0);
    expect(cutMoneyToMinor(12345.679999995)).toBe(1_234_568);
    expect(cutMoneyToMinor(12345.679999994)).toBe(1_234_567);
    expect(cutMoneyToMinor(-0.7999999999999999)).toBe(-80);
  });

  it('still reads an amount that is not a number as 0', () => {
    expect(cutMoneyToMinor('74835839.85' as unknown as number)).toBe(0);
    expect(cutMoney2(undefined as unknown as number)).toBe(0);
  });

  it('adds large lines in whole satang', () => {
    expect(sumMoneyLines([74835839.85, 0.01])).toBe(74835839.86);
    expect(sumMoneyLines([999999999.99, 999999999.99])).toBe(1999999999.98);
  });

  it(
    'property: every exact 2-decimal amount from 68 million to 1 billion keeps every satang',
    () => {
      const random = seededRandom(5322);
      const checked: string[] = [];
      for (let i = 0; i < 200_000; i += 1) {
        const whole = 68_000_000 + Math.floor(random() * 932_000_000);
        const cents = Math.floor(random() * 100);
        checked.push(`${whole}.${String(cents).padStart(2, '0')}`);
      }
      // Every satang of a run around the card example, and the 1 billion edge.
      for (let cents = 0; cents < 20_000; cents += 1) {
        const minor = 7_483_500_000 + cents;
        checked.push(
          `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`,
        );
      }
      checked.push('68000000.00', '999999999.99', '1000000000.00');

      const lost: string[] = [];
      for (const text of checked) {
        const exact = BigInt(text.replace('.', ''));
        const amount = Number(text);
        if (
          BigInt(cutMoneyToMinor(amount)) !== exact ||
          BigInt(cutMoneyToMinor(-amount)) !== -exact ||
          cutMoney2(amount) !== amount ||
          cutMoney2(cutMoney2(amount)) !== cutMoney2(amount)
        ) {
          lost.push(text);
        }
      }
      expect(lost.slice(0, 5)).toEqual([]);
      expect(checked.length).toBe(220_003);
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    'property: any finite amount up to 2^53 / 100 cuts to the satang its digits spell, and cutting twice changes nothing',
    () => {
      const random = seededRandom(20261102);
      const mismatched: number[] = [];
      let checked = 0;
      for (let i = 0; i < 200_000; i += 1) {
        // A magnitude from a millionth to 2^53 / 100, with every binary digit
        // random, so each number prints with as many digits as it needs.
        const exponent = -6 + random() * (Math.log10(SAFE_AMOUNT) + 5);
        const amount = Math.min(
          SAFE_AMOUNT,
          10 ** exponent * (1 + 9 * random()),
        );
        for (const value of [amount, -amount]) {
          checked += 1;
          const minor = cutMoneyToMinor(value);
          if (
            BigInt(minor) !== digitsReferenceMinor(value) ||
            cutMoney2(cutMoney2(value)) !== cutMoney2(value) ||
            cutMoneyToMinor(cutMoney2(value)) !== minor
          ) {
            mismatched.push(value);
          }
        }
      }
      expect(mismatched.slice(0, 5)).toEqual([]);
      expect(checked).toBe(400_000);
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    'property: past 2^53 / 100 a non-whole amount already prints with 2 decimals, so it is its own cut and cutting twice changes nothing',
    () => {
      // Doubles there sit more than a satang apart (2^-6 = 0.015625 and up), so
      // satang counts are no longer exact; the amount's digits still are.
      expect(cutMoney2(4503599627370495.5)).toBe(4503599627370495.5);
      expect(cutMoney2(-90071992547410.03)).toBe(-90071992547410.03);
      const random = seededRandom(4503);
      const moved: number[] = [];
      let checked = 0;
      while (checked < 50_000) {
        const amount = SAFE_AMOUNT + random() * (2 ** 52 - SAFE_AMOUNT);
        if (Number.isInteger(amount)) continue;
        checked += 1;
        for (const value of [amount, -amount]) {
          if (
            !/^-?\d+(\.\d{1,2})?$/.test(String(value)) ||
            cutMoney2(value) !== value ||
            cutMoney2(cutMoney2(value)) !== cutMoney2(value)
          ) {
            moved.push(value);
          }
        }
      }
      expect(moved.slice(0, 5)).toEqual([]);
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    'property: a whole amount is its own cut at any size, so cutting twice changes nothing for every finite amount',
    () => {
      // x 100 then / 100 moved a whole amount past 2^53 / 100 by binary noise,
      // and past about 1.8e306 the x 100 overflowed to Infinity, which a second
      // cut then read as 0.
      expect(cutMoney2(1145570044088987900)).toBe(1145570044088987900);
      expect(cutMoney2(Number.MAX_VALUE)).toBe(Number.MAX_VALUE);
      expect(cutMoney2(-Number.MAX_VALUE)).toBe(-Number.MAX_VALUE);
      expect(cutMoney2(2 ** 53)).toBe(2 ** 53);
      expect(Object.is(cutMoney2(-0), 0)).toBe(true);
      const random = seededRandom(53220);
      const moved: number[] = [];
      let checked = 0;
      while (checked < 100_000) {
        // A magnitude from 10 trillion to the largest double, whole or not.
        const magnitude = 10 ** (13 + random() * 296) * (1 + random());
        if (!Number.isFinite(magnitude)) continue;
        const amount = random() < 0.5 ? Math.floor(magnitude) : magnitude;
        checked += 1;
        for (const value of [amount, -amount]) {
          const cut = cutMoney2(value);
          if (
            (Number.isInteger(value) && cut !== value) ||
            cutMoney2(cut) !== cut
          ) {
            moved.push(value);
          }
        }
      }
      expect(moved.slice(0, 5)).toEqual([]);
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    'property: below 10 million it cuts exactly as the float-scaled cut did',
    () => {
      const random = seededRandom(3106);
      const changed: number[] = [];
      for (let i = 0; i < 100_000; i += 1) {
        const payout = Math.floor(random() * 1_000_000_000) / 100;
        const rate = Math.floor(random() * 10_000) / 10_000;
        for (const value of [
          payout * rate,
          payout * (1 - rate),
          payout + rate,
          -payout * rate,
        ]) {
          if (cutMoneyToMinor(value) !== floatScaledMinor(value)) {
            changed.push(value);
          }
        }
      }
      expect(changed.slice(0, 5)).toEqual([]);
    },
    PROPERTY_TIMEOUT_MS,
  );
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
