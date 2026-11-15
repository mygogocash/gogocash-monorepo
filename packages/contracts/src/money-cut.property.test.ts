import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as fc from "fast-check";

import {
  cutMoney2,
  cutMoneyToMicro,
  cutMoneyToMinor,
  sumMoneyLines,
} from "./money-cut.ts";

/**
 * Property tests of the money rule (#6457, rule page in
 * `docs/migration/money-rule.md`).
 *
 * `money-guard-measure.test.ts` and `money-micro-exact.test.ts` already
 * measure the rule on fixed samples. These tests add two things they do not
 * have: a failing input is shrunk to a small one, and the seed is printed so
 * the run can be repeated. Each property has its own fixed seed and run
 * count, so every run checks the same inputs and a failure is reproducible
 * with `{ seed, path }` as fast-check prints it.
 *
 * Amounts are built from whole counts of minor units and from digit strings,
 * never drawn as doubles: a uniform double almost never lands near the carry
 * point, near a ceiling, or near a power of two, and those are the places
 * where the rule can break.
 */

/** The ceilings of the rule, in whole currency units ("#6350: A1"). */
const CEILING_2 = 10_000_000;
const CEILING_6 = 1_000_000;

/** The largest count of 6-decimal units a double holds for every amount: four billion. */
const MAX_COUNT_6 = 4_000_000_000 * 1_000_000;
// Up to 2^46 baht (7,036,874,417,766,400 satang) every 2-decimal amount is a
// double: the spacing there is 2^-7, under a satang. Above it `count / 100`
// is the nearest double, which prints as a different amount (73183319375131.68
// prints as 73183319375131.69), so it is no longer an exact amount.
const MAX_COUNT_2 = 2 ** 46 * 100;

// Property 3 holds for operands up to 2^50 minor units in either direction and
// failed at 2^51 at both scales (200,000-run sweep, seed 1). Above that the
// binary addition itself can land above the exact sum before any cut runs,
// because each operand is already off by up to half a double spacing.
const MAX_OPERAND = 2 ** 50;

type Scale = { name: string; unit: number; cut: (value: number) => number };
const TWO: Scale = { name: "2 decimals", unit: 100, cut: cutMoneyToMinor };
const SIX: Scale = {
  name: "6 decimals",
  unit: 1_000_000,
  cut: cutMoneyToMicro,
};

/** Run one property with a fixed seed. fast-check prints the seed, path and shrunk input on failure. */
function check<T>(
  seed: number,
  numRuns: number,
  property: fc.IPropertyWithHooks<T>,
) {
  fc.assert(property, { seed, numRuns });
}

/** A whole count in [0, max], biased to the edges, to powers of two and to values next to them. */
function counts(max: number): fc.Arbitrary<number> {
  const topPower = Math.floor(Math.log2(max));
  const nearPowerOfTwo = fc
    .tuple(
      fc.integer({ min: 1, max: topPower }),
      fc.integer({ min: -3, max: 3 }),
    )
    .map(([power, offset]) => Math.min(max, Math.max(0, 2 ** power + offset)));
  const nearMax = fc.integer({ min: 0, max: 5 }).map((below) => max - below);
  return fc.oneof(
    { arbitrary: fc.integer({ min: 0, max }), weight: 4 },
    { arbitrary: nearPowerOfTwo, weight: 3 },
    { arbitrary: nearMax, weight: 1 },
  );
}

/** A count of minor units, with a sign. */
function signedCounts(max: number): fc.Arbitrary<number> {
  return fc
    .tuple(counts(max), fc.boolean())
    .map(([count, negative]) => (negative ? -count : count));
}

/** Digits of a plain decimal string, such as "12.5" or "0.0000015". */
function decimalString(whole: number, fractionDigits: string): string {
  return fractionDigits === "" ? String(whole) : `${whole}.${fractionDigits}`;
}

/** `length` random decimal digits. */
function digits(min: number, max: number): fc.Arbitrary<string> {
  return fc
    .array(fc.integer({ min: 0, max: 9 }), { minLength: min, maxLength: max })
    .map((list) => list.join(""));
}

/**
 * A whole part below `ceiling`: uniform, close to the ceiling, or next to a
 * power of two. Close to the ceiling is where the largest dust sits.
 */
function wholeBelow(ceiling: number): fc.Arbitrary<number> {
  const nearPowerOfTwo = fc
    .tuple(
      fc.integer({ min: 0, max: Math.floor(Math.log2(ceiling)) }),
      fc.integer({ min: -2, max: 2 }),
    )
    .map(([power, offset]) =>
      Math.min(ceiling - 1, Math.max(0, 2 ** power + offset)),
    );
  return fc.oneof(
    { arbitrary: fc.integer({ min: 0, max: ceiling - 1 }), weight: 3 },
    {
      arbitrary: fc
        .integer({ min: 1, max: 1000 })
        .map((below) => ceiling - below),
      weight: 2,
    },
    { arbitrary: nearPowerOfTwo, weight: 2 },
    { arbitrary: fc.integer({ min: 0, max: 999 }), weight: 1 },
  );
}

/**
 * The digits below the scale, built around the carry point so that the
 * interesting region is hit on most draws. `threshold` is the digit string of
 * the carry point, `reach` how far on each side to walk, `extra` how many
 * more random digits may follow.
 */
function aroundCarry(
  threshold: string,
  reach: number,
  extra: number,
): fc.Arbitrary<string> {
  const base = BigInt(threshold);
  const limit = 10n ** BigInt(threshold.length) - 1n;
  return fc
    .tuple(fc.integer({ min: -reach, max: reach }), digits(0, extra))
    .map(([offset, more]) => {
      let tail = base + BigInt(offset);
      if (tail < 0n) tail = 0n;
      if (tail > limit) tail = limit;
      return `${String(tail).padStart(threshold.length, "0")}${more}`;
    });
}

/** The decimal digits JavaScript prints for a positive amount, as an exact scaled integer. */
const DIGITS_KEPT = 30;
const SCALE_FACTOR = 10n ** BigInt(DIGITS_KEPT);

function exactScaled(printed: string): bigint {
  const parsed = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(printed);
  assert.ok(parsed, `unexpected print: ${printed}`);
  const fraction = parsed[2] ?? "";
  const mantissa = BigInt(`${parsed[1]}${fraction}`);
  const shift = DIGITS_KEPT + Number(parsed[3] ?? "0") - fraction.length;
  assert.ok(shift >= 0, `amount too small for the reference: ${printed}`);
  return mantissa * 10n ** BigInt(shift);
}

describe("the money rule, as properties", () => {
  // 1. Exact amounts count as themselves.
  for (const [scale, max, seed] of [
    [TWO, MAX_COUNT_2, 645701],
    [SIX, MAX_COUNT_6, 645702],
  ] as const) {
    it(`1. an exact amount counts as itself at ${scale.name}`, () => {
      check(
        seed,
        20_000,
        fc.property(counts(max), (count) => {
          assert.equal(scale.cut(count / scale.unit), count);
          assert.equal(scale.cut(-count / scale.unit), -count + 0);
        }),
      );
    });
  }

  it("1. cutMoney2 returns an exact 2-decimal amount unchanged", () => {
    check(
      645703,
      20_000,
      fc.property(counts(MAX_COUNT_2), (count) => {
        assert.equal(cutMoney2(count / 100), count / 100);
      }),
    );
  });

  // 2. Reversal.
  const anyAmount = (scale: Scale, max: number) =>
    fc.oneof(
      {
        arbitrary: signedCounts(max).map((count) => count / scale.unit),
        weight: 3,
      },
      {
        arbitrary: fc
          .tuple(wholeBelow(CEILING_2), digits(0, 14))
          .map(([whole, tail]) => Number(decimalString(whole, tail))),
        weight: 3,
      },
      {
        arbitrary: fc.double({ noNaN: true, noDefaultInfinity: true }),
        weight: 2,
      },
      {
        arbitrary: fc.constantFrom(0, -0, 0.005, -0.005, 1e-7, -1e-7, 5e-324),
        weight: 1,
      },
    );
  for (const [scale, max, seed] of [
    [TWO, MAX_COUNT_2, 645711],
    [SIX, MAX_COUNT_6, 645712],
  ] as const) {
    it(`2. a reversal is the cut with the sign turned, never negative zero, at ${scale.name}`, () => {
      check(
        seed,
        20_000,
        fc.property(anyAmount(scale, max), (amount) => {
          const forward = scale.cut(amount);
          const reversed = scale.cut(-amount);
          assert.equal(Object.is(forward, -0), false);
          assert.equal(Object.is(reversed, -0), false);
          assert.equal(reversed, -forward + 0);
        }),
      );
    });
  }

  // 3. Never above the exact answer, for operands up to 2^50 minor units.
  for (const [scale, max, seed] of [
    [TWO, MAX_OPERAND, 645721],
    [SIX, MAX_OPERAND, 645722],
  ] as const) {
    it(`3. the cut of a sum or difference is never above the exact answer at ${scale.name}`, () => {
      check(
        seed,
        20_000,
        fc.property(
          signedCounts(max),
          signedCounts(max),
          fc.boolean(),
          (a, b, subtract) => {
            const exact = BigInt(a) + BigInt(subtract ? -b : b);
            const answer = BigInt(
              scale.cut(
                subtract
                  ? a / scale.unit - b / scale.unit
                  : a / scale.unit + b / scale.unit,
              ),
            );
            // Toward zero: the size of the answer is never above the exact size.
            const size = (value: bigint) => (value < 0n ? -value : value);
            assert.equal(size(answer) <= size(exact), true);
            // And never on the other side of zero.
            assert.equal(answer === 0n || answer < 0n === exact < 0n, true);
          },
        ),
      );
    });
  }

  // 4. Inside the ceiling, the answer is a function of the printed digits.
  const digitsRule = (
    scale: Scale,
    ceiling: number,
    threshold: string,
    reach: number,
    seed: number,
    decide: (rest: bigint, unit: bigint) => 0 | 1 | "listed",
  ) => {
    it(`4. at ${scale.name} below ${ceiling.toLocaleString("en-US")} the answer is read from the printed digits`, () => {
      const decimals = Math.log10(scale.unit);
      check(
        seed,
        30_000,
        fc.property(
          wholeBelow(ceiling),
          fc.oneof(
            {
              arbitrary: fc
                .tuple(
                  digits(decimals, decimals),
                  aroundCarry(threshold, reach, 8),
                )
                .map(([base, tail]) => `${base}${tail}`),
              weight: 4,
            },
            { arbitrary: digits(0, 15), weight: 1 },
          ),
          fc.boolean(),
          (whole, fractionDigits, negative) => {
            const magnitude = Number(decimalString(whole, fractionDigits));
            const scaled = exactScaled(String(magnitude));
            const unit = 10n ** BigInt(DIGITS_KEPT - decimals);
            const count = scaled / unit;
            const decision = decide(scaled % unit, unit);
            if (decision === "listed") return;
            const expected = Number(count) + decision;
            const amount = negative ? -magnitude : magnitude;
            assert.equal(
              scale.cut(amount),
              (negative ? -expected : expected) + 0,
              `${amount}: the digits of ${magnitude} give ${expected}`,
            );
          },
        ),
      );
    });
  };
  // 2 decimals: the seven digits below the satang, 9999995 or more carries.
  digitsRule(TWO, CEILING_2, "9999995", 40, 645731, (rest, unit) =>
    (rest * 10_000_000n) / unit >= 9_999_995n ? 1 : 0,
  );
  // 6 decimals: more than 0.9995 of a millionth carries; exactly 0.9995 is listed.
  digitsRule(SIX, CEILING_6, "9995", 40, 645732, (rest, unit) => {
    const left = rest * 10_000n;
    const right = 9_995n * unit;
    if (left === right) return "listed";
    return left > right ? 1 : 0;
  });

  // 5. Two-amount sums inside the ceilings equal the exact sum.
  for (const [scale, ceiling, seed] of [
    [TWO, CEILING_2, 645741],
    [SIX, CEILING_6, 645742],
  ] as const) {
    it(`5. a sum or difference of two exact amounts inside the ceiling is exact at ${scale.name}`, () => {
      const max = ceiling * scale.unit - 1;
      check(
        seed,
        30_000,
        fc.property(
          counts(max),
          counts(max),
          fc.boolean(),
          (a, b, subtract) => {
            const exact = subtract ? a - b : a + b;
            const amount = subtract
              ? a / scale.unit - b / scale.unit
              : a / scale.unit + b / scale.unit;
            assert.equal(scale.cut(amount), exact);
          },
        ),
      );
    });
  }

  it("5. sumMoneyLines of two exact 2-decimal lines is their exact total", () => {
    const max = CEILING_2 * 100 - 1;
    check(
      645743,
      20_000,
      fc.property(counts(max), counts(max), (a, b) => {
        assert.equal(sumMoneyLines([a / 100, b / 100]), (a + b) / 100);
      }),
    );
  });

  // 6. Whole numbers and non-finite values.
  for (const [scale, max, seed] of [
    [TWO, Math.floor(Number.MAX_SAFE_INTEGER / 100), 645751],
    [SIX, Math.floor(Number.MAX_SAFE_INTEGER / 1_000_000), 645752],
  ] as const) {
    it(`6. a whole number in range is cut to the number times ${scale.unit} at ${scale.name}`, () => {
      check(
        seed,
        20_000,
        fc.property(signedCounts(max), (whole) => {
          const answer = scale.cut(whole);
          assert.equal(answer, whole * scale.unit + 0);
          assert.equal(Object.is(answer, -0), false);
        }),
      );
    });
  }

  it("6. NaN and the infinities are 0 in every cut", () => {
    check(
      645753,
      30,
      fc.property(fc.constantFrom(Number.NaN, Infinity, -Infinity), (value) => {
        for (const cut of [cutMoneyToMinor, cutMoneyToMicro, cutMoney2]) {
          assert.equal(Object.is(cut(value), 0), true);
        }
        assert.equal(Object.is(sumMoneyLines([value]), 0), true);
      }),
    );
  });

  // Known behaviour above the bound of property 3. These two inputs are the
  // shrunk counterexamples of the sweep. The cut is not at fault: the binary
  // sum is already above the exact sum when it reaches the cut.
  it("3. above 2^50 the binary sum itself can be above the exact sum (pinned)", () => {
    // 2 decimals: 5 + -4503599627370495 satang; the exact sum is -...90.
    const sum2 = 5 / 100 + -4503599627370495 / 100;
    assert.equal(String(sum2), "-45035996273704.91");
    assert.equal(5 + -4503599627370495, -4503599627370490);
    assert.equal(cutMoneyToMinor(sum2), -4503599627370491);
    // 6 decimals: -3999999999999997 + -2872300419159367 micro; the exact sum is -...64.
    const sum6 = -3999999999999997 / 1_000_000 + -2872300419159367 / 1_000_000;
    assert.equal(String(sum6), "-6872300419.159365");
    assert.equal(-3999999999999997 + -2872300419159367, -6872300419159364);
    assert.equal(cutMoneyToMicro(sum6), -6872300419159365);
  });
});
