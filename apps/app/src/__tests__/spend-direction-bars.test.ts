import { describe, expect, it } from "vitest";

import {
  spendDirectionBars,
  spendGroupedSlices,
} from "@mobile/spend/spendFrontPage";

/*
 * Owner call 2026-09-07: on "All" the ring only ever drew expenses, so a month
 * with ฿33,601.50 coming in named that figure at the top and then dropped it.
 *
 * A ring was the wrong answer as well as an incomplete one — two arcs need a
 * whole to be parts of, and income plus spending only adds up to "money that
 * moved", which is not a thing anyone tracks. Design A of two: both figures as
 * lengths on one scale, where longer simply means more.
 */
describe("spendDirectionBars — money in against money out", () => {
  it("given a month in the black > then the bigger one fills the scale", () => {
    const bars = spendDirectionBars(3360150, 1884600);
    expect(bars.inWidth).toBe("100%");
    expect(bars.outWidth).toBe("56.1%");
  });

  it("given a month in the black > then the balance is what is left over", () => {
    const bars = spendDirectionBars(3360150, 1884600);
    expect(bars.balance_minor).toBe(1475550);
    expect(bars.short).toBe(false);
  });

  it("given a month that went over > then spending fills the scale instead", () => {
    const bars = spendDirectionBars(2000000, 2640000);
    expect(bars.outWidth).toBe("100%");
    expect(bars.inWidth).toBe("75.8%");
  });

  it("given a month that went over > then the balance says so", () => {
    const bars = spendDirectionBars(2000000, 2640000);
    expect(bars.balance_minor).toBe(-640000);
    expect(bars.short).toBe(true);
  });

  it("given the two are equal > then both fill it", () => {
    const bars = spendDirectionBars(500000, 500000);
    expect(bars.inWidth).toBe("100%");
    expect(bars.outWidth).toBe("100%");
    expect(bars.short).toBe(false);
  });

  it("given a month with nothing in it > then no bar and no divide by zero", () => {
    const bars = spendDirectionBars(0, 0);
    expect(bars.inWidth).toBe("0%");
    expect(bars.outWidth).toBe("0%");
    expect(bars.balance_minor).toBe(0);
  });
});

/*
 * The list under the chart keeps every category from BOTH directions on All,
 * grouped so a salary is never mistaken for a bill.
 *
 * Money IN leads, because the chart directly above it puts money in on the top
 * bar (owner call 2026-09-07). Reading the two halves in one order and then the
 * other made the card feel like two separate things.
 */
describe("spendGroupedSlices — both directions, kept apart", () => {
  const out = [
    { category: "Bills", amount_minor: 234900 },
    { category: "Household", amount_minor: 1292000 },
  ];
  const income = [
    { category: "Bonus", amount_minor: 250000 },
    { category: "Salary", amount_minor: 3000000 },
  ];

  it("given all mode > then the groups follow the chart: money in, then out", () => {
    const groups = spendGroupedSlices("all", income, out);
    expect(groups.map((group) => group.direction)).toEqual(["in", "out"]);
  });

  it("given all mode > then each group is biggest first", () => {
    const groups = spendGroupedSlices("all", income, out);
    expect(groups[0].slices.map((s) => s.category)).toEqual([
      "Salary",
      "Bonus",
    ]);
    expect(groups[1].slices.map((s) => s.category)).toEqual([
      "Household",
      "Bills",
    ]);
  });

  it("given a group > then its bars scale within itself, not across both", () => {
    // Otherwise a ฿30,000 salary would flatten every expense bar to a sliver.
    const groups = spendGroupedSlices("all", income, out);
    expect(groups[0].total_minor).toBe(3250000);
    expect(groups[1].total_minor).toBe(1526900);
  });

  it("given one direction empty > then that group is left out entirely", () => {
    const groups = spendGroupedSlices("all", [], out);
    expect(groups.map((group) => group.direction)).toEqual(["out"]);
  });

  it("given money in mode > then only income, and no heading to group under", () => {
    const groups = spendGroupedSlices("in", income, out);
    expect(groups.map((group) => group.direction)).toEqual(["in"]);
    expect(groups[0].slices).toHaveLength(2);
  });

  it("given money out mode > then only expenses", () => {
    const groups = spendGroupedSlices("out", income, out);
    expect(groups.map((group) => group.direction)).toEqual(["out"]);
  });
});
