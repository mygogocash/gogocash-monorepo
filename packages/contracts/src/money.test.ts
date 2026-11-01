import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  fromMinorUnits,
  fromSatang,
  minorUnits,
  sumByCurrency,
  sumSameCurrency,
  toMinorUnits,
  toSatang,
  zeroMinor,
} from "./money.ts";

describe("toSatang / fromSatang round-trip", () => {
  it("round-trips integer satang through major units", () => {
    for (const satang of [0, 1, 99, 100, 101, 12_345, 1_000_000]) {
      assert.equal(toSatang(fromSatang(satang)), satang);
    }
  });

  it("rounds major units to the nearest satang (IEEE half cases use clear fractions)", () => {
    // Avoid binary 1.005 traps; pin unambiguous fractions instead.
    assert.equal(toSatang(1.006), 101);
    assert.equal(toSatang(10.994), 1099);
    assert.equal(toSatang(0.015), 2);
  });

  it("rejects negative and non-finite major units", () => {
    assert.throws(() => toSatang(-0.01), /non-negative/);
    assert.throws(() => toSatang(Number.NaN), /finite/);
    assert.throws(() => toSatang(Number.POSITIVE_INFINITY), /finite/);
  });

  it("rejects non-integer satang on the way back", () => {
    assert.throws(() => fromSatang(1.5), /integer/);
  });
});

describe("minorUnits branding helpers", () => {
  it("accepts safe integers only", () => {
    assert.equal(minorUnits(0, "THB"), 0);
    assert.equal(minorUnits(-50, "USD"), -50);
    assert.throws(() => minorUnits(1.1, "THB"), /integer/);
    assert.throws(() => minorUnits(Number.MAX_SAFE_INTEGER + 2, "THB"), /safe/);
  });

  it("zeroMinor is 0 of the named currency", () => {
    assert.equal(zeroMinor("THB"), 0);
  });

  it("toMinorUnits / fromMinorUnits round-trip for 2-decimal currencies", () => {
    for (const major of [0, 0.01, 1, 19.99, 1000]) {
      const minor = toMinorUnits(major, "USD");
      assert.equal(fromMinorUnits(minor), major);
    }
  });
});

describe("sumByCurrency — mixed currencies never collapse", () => {
  it("keeps THB and USD in separate buckets", () => {
    const summed = sumByCurrency([
      { amount: 100, currency: "THB" },
      { amount: 50, currency: "USD" },
      { amount: 25, currency: "thb" },
    ]);
    assert.deepEqual(summed, [
      { currency: "THB", amount: 125 },
      { currency: "USD", amount: 50 },
    ]);
    // Property: the helper never returns a single mixed-currency total.
    assert.equal(summed.length, 2);
    assert.ok(summed.every((row) => typeof row.currency === "string"));
  });

  it("returns empty for empty input", () => {
    assert.deepEqual(sumByCurrency([]), []);
  });

  it("property: for any same-currency bag, sum equals arithmetic total", () => {
    const bags = [
      [10, 20, 30],
      [0],
      [1, 1, 1, 1],
      [-5, 5, 100],
    ];
    for (const amounts of bags) {
      const rows = amounts.map((amount) => ({ amount, currency: "THB" }));
      const [only] = sumByCurrency(rows);
      assert.equal(
        only?.amount,
        amounts.reduce((a, b) => a + b, 0),
      );
      assert.equal(only?.currency, "THB");
    }
  });

  it("property: shuffling rows does not change per-currency totals", () => {
    const rows = [
      { amount: 7, currency: "THB" },
      { amount: 3, currency: "USD" },
      { amount: 11, currency: "THB" },
      { amount: 2, currency: "EUR" },
      { amount: 5, currency: "USD" },
    ];
    const forward = sumByCurrency(rows);
    const reverse = sumByCurrency([...rows].reverse());
    assert.deepEqual(forward, reverse);
  });

  it("rejects non-integer amounts", () => {
    assert.throws(
      () => sumByCurrency([{ amount: 1.5, currency: "THB" }]),
      /integer/,
    );
  });
});

describe("sumSameCurrency", () => {
  it("sums a homogeneous list", () => {
    const total = sumSameCurrency(
      [
        { amount: minorUnits(10, "THB"), currency: "THB" },
        { amount: minorUnits(15, "THB"), currency: "THB" },
      ],
      "THB",
    );
    assert.equal(total, 25);
  });

  it("refuses a mixed bag — use sumByCurrency instead", () => {
    assert.throws(
      () =>
        sumSameCurrency(
          [
            { amount: minorUnits(10, "THB"), currency: "THB" },
            { amount: minorUnits(5, "USD"), currency: "USD" },
          ],
          "THB",
        ),
      /use sumByCurrency/,
    );
  });
});
