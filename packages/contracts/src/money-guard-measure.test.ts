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
 * TWO amounts, not a proof. A long sum made in binary can be a unit short
 * below the ceilings (the vector file has three sums of fifty amounts, and
 * the last test here measures it), and no guard that looks at the stored
 * value can repair that. The page says so.
 *
 * It also measures where today's 6-decimal answer can be read from the
 * printed digits, which is what Postgres will do: below 1,099,512 it can,
 * from there it cannot. That sets the 6-decimal ceiling.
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

/**
 * How many values placed within 0.002 of the 6-decimal carry point today's
 * cut answers differently from a reading of the printed digits (more than
 * 0.9995 of a millionth is carried, less is not). A value exactly on 0.9995
 * is skipped: it is listed.
 */
function carryNotInDigits(low: number, high: number, samples = 60_000): number {
  const next = sequence(40);
  let count = 0;
  for (let i = 0; i < samples; i += 1) {
    const whole = Math.floor(low + next() * (high - low));
    const micro = String(Math.floor(next() * 1_000_000)).padStart(6, "0");
    const below = String(9975 + Math.floor(next() * 40)).padStart(4, "0");
    const amount = Number(`${whole}.${micro}${below}`);
    const printed = /^(\d+)\.(\d{6})(\d+)$/.exec(String(amount));
    if (!printed) continue;
    const rest = (printed[3] ?? "").padEnd(20, "0");
    const point = "9995".padEnd(20, "0");
    if (rest === point) continue;
    const units = Number(printed[1]) * 1_000_000 + Number(printed[2]);
    const fromDigits = rest > point ? units + 1 : units;
    if (cutMoneyToMicro(amount) !== fromDigits) count += 1;
  }
  return count;
}

/** How many of `samples` sums of `terms` exact amounts a cut answers low. */
function lostInLongSums(
  guard: Guard,
  scale: number,
  terms: number,
  low: number,
  high: number,
  samples = 20_000,
): number {
  const next = sequence(50);
  const unit = 10 ** scale;
  let count = 0;
  for (let i = 0; i < samples; i += 1) {
    const target = low + next() * (high - low);
    let sum = 0;
    let exact = 0;
    for (let j = 0; j < terms; j += 1) {
      const units = Math.floor((target / terms) * (0.2 + 1.6 * next()) * unit);
      sum += units / unit;
      exact += units;
    }
    if (sum < low || sum >= high) continue;
    const answer = guard(sum);
    assert.ok(answer <= exact, `${sum}: ${answer} > ${exact}`);
    if (answer < exact) count += 1;
  }
  return count;
}

describe("the dust guards, measured on sums of exact amounts", () => {
  it("2 decimals: today's cut loses nothing on two-amount sums below 33,554,432, so nothing below the ceiling of 10 million", () => {
    assert.equal(lost(cutMoneyToMinor, 2, 0.01, 100_000), 0);
    assert.equal(lost(cutMoneyToMinor, 2, 100_000, 10_000_000), 0);
    // The ceiling is set below the measured start of the losses.
    assert.equal(lost(cutMoneyToMinor, 2, 10_000_000, 2 ** 25, 200_000), 0);
    assert.ok(lost(cutMoneyToMinor, 2, 2 ** 25, 2 ** 26) > 300);
    assert.ok(lost(cutMoneyToMinor, 2, 10_000_000, 100_000_000) > 500);
    assert.ok(lost(cutMoneyToMinor, 2, 100_000_000, 1_000_000_000) > 1_500);
  });

  it("6 decimals: today's cut loses nothing on two-amount sums below 4,194,304, so nothing below the ceiling of 1 million", () => {
    assert.equal(lost(cutMoneyToMicro, 6, 0.01, 1_000), 0);
    assert.equal(lost(cutMoneyToMicro, 6, 1_000, 100_000), 0);
    assert.equal(lost(cutMoneyToMicro, 6, 100_000, 4_000_000), 0);
    assert.equal(lost(cutMoneyToMicro, 6, 4_000_000, 2 ** 22), 0);
    assert.ok(lost(cutMoneyToMicro, 6, 2 ** 22, 8_000_000) > 1_500);
    assert.ok(lost(cutMoneyToMicro, 6, 4_200_000, 100_000_000) > 1_500);
  });

  it("6 decimals: today's answer can be read from the digits below 1,099,512, and not from there up", () => {
    assert.equal(carryNotInDigits(1, 1_000), 0);
    assert.equal(carryNotInDigits(1_000, 100_000), 0);
    assert.equal(carryNotInDigits(100_000, 1_000_000), 0);
    // The ceiling of 1,000,000 is set below the measured start.
    assert.equal(carryNotInDigits(1_000_000, 1_099_511), 0);
    assert.ok(carryNotInDigits(1_099_512, 2_000_000) > 300);
    assert.ok(carryNotInDigits(2_000_000, 4_000_000) > 1_000);
  });

  it("a long sum can be a unit short below the ceilings: fifty amounts, not three or ten", () => {
    assert.equal(lostInLongSums(cutMoneyToMicro, 6, 3, 500_000, 1_000_000), 0);
    assert.equal(lostInLongSums(cutMoneyToMicro, 6, 10, 500_000, 1_000_000), 0);
    assert.ok(
      lostInLongSums(cutMoneyToMicro, 6, 50, 500_000, 1_000_000, 60_000) > 0,
    );
    assert.equal(
      lostInLongSums(cutMoneyToMinor, 2, 3, 5_000_000, 10_000_000),
      0,
    );
    assert.equal(
      lostInLongSums(cutMoneyToMinor, 2, 10, 5_000_000, 10_000_000),
      0,
    );
    assert.ok(
      lostInLongSums(cutMoneyToMinor, 2, 50, 5_000_000, 10_000_000, 60_000) > 0,
    );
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
