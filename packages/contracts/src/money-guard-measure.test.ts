import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { cutMoneyToMicro, cutMoneyToMinor } from "./money-cut.ts";

/**
 * Where a dust guard holds and where it does not, measured (#6350).
 *
 * `docs/migration/money-rule.md` gives the founder numbers for the guard he
 * has to decide. This test is where they come from, so the page cannot drift
 * from the code. Each sample is `a + b` or `a - b` in binary, where both are
 * exact at the scale and `b` is below 1,000. The exact answer is known,
 * because the same sum is made in whole minor units. A guard "loses" when it
 * answers one unit below the exact sum.
 *
 * It measures today's two cuts and one candidate: the seven-digit guard of
 * the 2-decimal cut, applied at 6 decimals. It is a measurement of sums of
 * TWO amounts, not a proof. A sum of three or more amounts made in binary can
 * be a unit short well below the ceilings (the vector file has three), and no
 * guard that looks at the stored value can repair that. The page says so.
 */

const PRINTED = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/;

/** The seven-digit guard on the printed digits, at any scale. */
function sevenDigitGuard(amount: number, scale: number): number {
  const printed = PRINTED.exec(String(amount));
  if (!printed) return 0;
  const whole = printed[1] ?? "0";
  const point = whole.length + Number(printed[3] ?? "0");
  const lead = point < 1 ? 1 - point : 0;
  const digits = `${"0".repeat(lead)}${whole}${printed[2] ?? ""}`.padEnd(
    point + lead + scale + 7,
    "0",
  );
  const end = point + lead + scale;
  const units = Number(digits.slice(0, end));
  return digits.slice(end, end + 7) >= "9999995" ? units + 1 : units;
}

/** A fixed sequence, so every run measures the same samples. */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

type Guard = (amount: number) => number;

/** How many of `samples` sums in `[low, high)` a guard answers one unit low. */
function lost(
  guard: Guard,
  scale: number,
  low: number,
  high: number,
  samples = 20_000,
): number {
  const next = sequence(6350);
  const unit = 10 ** scale;
  let count = 0;
  for (let i = 0; i < samples; i += 1) {
    const a = Math.floor((low + next() * (high - low)) * unit);
    const b = Math.floor(next() * 1000 * unit);
    const sign = next() < 0.5 ? 1 : -1;
    const exact = a + sign * b;
    if (exact <= 0) continue;
    const answer = guard(a / unit + sign * (b / unit));
    // No guard here ever answers above the exact sum.
    assert.ok(answer <= exact, `${a} ${sign} ${b}: ${answer} > ${exact}`);
    if (answer < exact) count += 1;
  }
  return count;
}

describe("the dust guards, measured on sums of exact amounts", () => {
  it("2 decimals: today's cut loses nothing below the ceiling of 10 million; losses start at 2 to the power 24", () => {
    assert.equal(lost(cutMoneyToMinor, 2, 0.01, 100_000), 0);
    assert.equal(lost(cutMoneyToMinor, 2, 100_000, 10_000_000), 0);
    // The ceiling is set below the measured start of the losses.
    assert.equal(lost(cutMoneyToMinor, 2, 10_000_000, 2 ** 24), 0);
    assert.ok(lost(cutMoneyToMinor, 2, 2 ** 24, 34_000_000, 200_000) > 50);
    assert.ok(lost(cutMoneyToMinor, 2, 10_000_000, 100_000_000) > 500);
    assert.ok(lost(cutMoneyToMinor, 2, 100_000_000, 1_000_000_000) > 1_500);
  });

  it("6 decimals: today's cut loses nothing below the ceiling of 4 million; losses start at 2 to the power 22", () => {
    assert.equal(lost(cutMoneyToMicro, 6, 0.01, 1_000), 0);
    assert.equal(lost(cutMoneyToMicro, 6, 1_000, 100_000), 0);
    assert.equal(lost(cutMoneyToMicro, 6, 100_000, 4_000_000), 0);
    assert.equal(lost(cutMoneyToMicro, 6, 4_000_000, 2 ** 22), 0);
    assert.ok(lost(cutMoneyToMicro, 6, 2 ** 22, 8_000_000) > 1_500);
    assert.ok(lost(cutMoneyToMicro, 6, 4_200_000, 100_000_000) > 1_500);
  });

  it("6 decimals: the seven-digit guard loses from 2,048, and one sum in eight from 4,096", () => {
    const seven: Guard = (amount) => sevenDigitGuard(amount, 6);
    assert.equal(lost(seven, 6, 0.01, 1_000), 0);
    assert.equal(lost(seven, 6, 1_000, 2_048), 0);
    assert.ok(lost(seven, 6, 2_048, 4_096) > 20);
    assert.ok(lost(seven, 6, 4_096, 100_000) > 1_500);
    assert.ok(lost(seven, 6, 100_000, 4_000_000) > 1_500);
  });

  it("the seven-digit guard here is the 2-decimal cut's own", () => {
    for (const amount of [
      6.369999999999999, 0.009999995, 0.009999994, 24.958,
    ]) {
      assert.equal(sevenDigitGuard(amount, 2), cutMoneyToMinor(amount));
    }
  });
});
