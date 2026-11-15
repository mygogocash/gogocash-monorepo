import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { cutMoneyToMicro } from "./money-cut.ts";

/**
 * The 6-decimal cut on amounts that are exact at 6 decimals (#6377).
 *
 * An amount that prints with six decimals or fewer needs no cut: it counts
 * as itself, at every size. The cut used to multiply such an amount in
 * binary and was one millionth off on some of them from 8,388,608, and
 * further off once the count passes 2 to the power 53 (about nine billion).
 * Every other amount keeps the answer it had: the founder kept today's guard
 * ("#6350: A", 15 Nov 2026), so nothing below that size may move.
 */

/** The cut as it was before #6377, kept here to compare against. */
function cutBefore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const micro = Math.trunc(Number((value * 1_000_000).toFixed(3)));
  return micro === 0 ? 0 : micro;
}

/** A fixed sequence, so every run checks the same samples. */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

describe("the 6-decimal cut on exact amounts", () => {
  it("an amount exact at 6 decimals is cut to itself, from 8,388,608 to four billion", () => {
    // Above 2 to the power 32 a double no longer holds every 6-decimal
    // amount, so the samples stop below it.
    const next = sequence(6377);
    for (const [low, high] of [
      [8_388_608, 16_777_216],
      [16_777_216, 1_000_000_000],
      [1_000_000_000, 4_000_000_000],
    ] as const) {
      for (let i = 0; i < 100_000; i += 1) {
        const whole = Math.floor(low + next() * (high - low));
        const micro = Math.floor(next() * 1_000_000);
        const amount = Number(`${whole}.${String(micro).padStart(6, "0")}`);
        const sign = next() < 0.5 ? 1 : -1;
        assert.equal(
          cutMoneyToMicro(sign * amount),
          sign * (whole * 1_000_000 + micro),
          String(sign * amount),
        );
      }
    }
  });

  it("the four amounts of #6377", () => {
    assert.equal(cutMoneyToMicro(8388678.376786), 8388678376786);
    assert.equal(cutMoneyToMicro(8392961.280419), 8392961280419);
    assert.equal(cutMoneyToMicro(70032890.595123), 70032890595123);
    assert.equal(cutMoneyToMicro(8389270.50349), 8389270503490);
    assert.equal(cutMoneyToMicro(-8388678.376786), -8388678376786);
  });

  it("no answer moves below 8,388,608: exact amounts, dust, and values near the carry point", () => {
    const next = sequence(63770);
    let checked = 0;
    const same = (amount: number) => {
      checked += 1;
      assert.equal(cutMoneyToMicro(amount), cutBefore(amount), String(amount));
      assert.equal(
        cutMoneyToMicro(-amount),
        cutBefore(-amount),
        String(-amount),
      );
    };
    for (const [low, high] of [
      [0, 1],
      [1, 1_000],
      [1_000, 1_000_000],
      [1_000_000, 8_388_608],
    ] as const) {
      for (let i = 0; i < 250_000; i += 1) {
        const whole = Math.floor(low + next() * (high - low));
        const micro = String(Math.floor(next() * 1_000_000)).padStart(6, "0");
        // Exact at 6 decimals, and with fewer decimals.
        same(Number(`${whole}.${micro}`));
        same(Number(`${whole}.${micro.slice(0, 1 + Math.floor(next() * 5))}`));
        // A sum of two exact amounts, which can carry dust.
        const other = Math.floor(next() * 1_000 * 1_000_000) / 1_000_000;
        same(Number(`${whole}.${micro}`) + other);
        same(Math.abs(Number(`${whole}.${micro}`) - other));
        // Within 0.002 of the carry point.
        const below = String(9975 + Math.floor(next() * 40)).padStart(4, "0");
        same(Number(`${whole}.${micro}${below}`));
      }
    }
    assert.ok(checked >= 5_000_000, `checked ${checked}`);
  });

  it("whole numbers, tiny values and exponent forms keep their answers", () => {
    for (const amount of [
      0,
      -0,
      1,
      5,
      1e-7,
      9.9999995e-7,
      9.995e-7,
      1.5e-7,
      0.000001,
      0.0000019996,
      1e21,
      1.5e22,
      123456789012,
      Number.MAX_SAFE_INTEGER / 1_000_000,
    ]) {
      assert.equal(cutMoneyToMicro(amount), cutBefore(amount), String(amount));
      assert.equal(Object.is(cutMoneyToMicro(amount), -0), false);
    }
    assert.equal(cutMoneyToMicro(Number.NaN), 0);
    assert.equal(cutMoneyToMicro(Number.POSITIVE_INFINITY), 0);
  });

  it("never hands back negative zero, also for a tiny negative amount", () => {
    for (const amount of [-1e-7, -9.995e-7, -1.5e-7, -0.0000004, -0]) {
      assert.equal(
        Object.is(cutMoneyToMicro(amount), -0),
        false,
        String(amount),
      );
      assert.equal(cutMoneyToMicro(amount), 0, String(amount));
    }
  });

  it("past the largest safe count the answer is the nearest double to the exact one", () => {
    // From about nine billion the micro-units pass 2 to the power 53, so no
    // double holds every count. The digits path gives the double nearest to
    // the exact count. The product was up to a few units away from it.
    assert.equal(cutMoneyToMicro(453045164851.892), 453045164851892000);
    assert.equal(cutMoneyToMicro(18944331426202130), 1.894433142620213e22);
    assert.equal(cutMoneyToMicro(-18944331426202130), -1.894433142620213e22);
    assert.equal(
      cutMoneyToMicro(18014791689747850),
      Number("18014791689747850000000"),
    );
  });

  it("always hands back a whole number", () => {
    const next = sequence(7);
    for (let i = 0; i < 100_000; i += 1) {
      const amount = (next() - 0.5) * 10 ** Math.floor(next() * 14);
      assert.ok(Number.isInteger(cutMoneyToMicro(amount)), String(amount));
    }
  });
});
