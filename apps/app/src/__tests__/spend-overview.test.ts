import { describe, expect, it } from "vitest";

import {
  spendCashFlowWeeks,
  spendWalletNets,
} from "@mobile/spend/spendFrontPage";

type Row = Parameters<typeof spendCashFlowWeeks>[0][number];

function row(partial: Partial<Row>): Row {
  return {
    id: "tx",
    occurred_on: "2026-09-01",
    type: "expense",
    amount_minor: 1_000,
    category: "Food",
    source: "manual",
    ...partial,
  } as Row;
}

/*
 * Money in against money out, week by week — the reference's lower Overview
 * card. Bucketing happens here rather than in the component so the arithmetic
 * can be tested without mounting anything, the same split the donut already
 * uses.
 */
describe("spendCashFlowWeeks", () => {
  it("given a month > then every week of it gets a bucket, oldest first", () => {
    const weeks = spendCashFlowWeeks([], "2026-09");

    expect(weeks.length).toBeGreaterThanOrEqual(4);
    expect(weeks[0].week_start < weeks[weeks.length - 1].week_start).toBe(true);
    expect(weeks.every((w) => w.in_minor === 0 && w.out_minor === 0)).toBe(true);
  });

  it("given rows in different weeks > then each lands in its own bucket", () => {
    const weeks = spendCashFlowWeeks(
      [
        row({ occurred_on: "2026-09-01", type: "expense", amount_minor: 10_000 }),
        row({ occurred_on: "2026-09-02", type: "income", amount_minor: 40_000 }),
        row({ occurred_on: "2026-09-09", type: "expense", amount_minor: 5_000 }),
      ],
      "2026-09",
    );

    const first = weeks.find((w) => w.out_minor === 10_000);
    const second = weeks.find((w) => w.out_minor === 5_000);
    expect(first?.in_minor).toBe(40_000);
    expect(second?.in_minor).toBe(0);
    expect(first?.week_start).not.toBe(second?.week_start);
  });

  it("given a transfer > then neither side counts it, exactly like the pie", () => {
    const weeks = spendCashFlowWeeks(
      [row({ type: "transfer", amount_minor: 90_000 })],
      "2026-09",
    );

    expect(weeks.every((w) => w.in_minor === 0 && w.out_minor === 0)).toBe(true);
  });

  it("given a row from another month > then it is not counted", () => {
    const weeks = spendCashFlowWeeks(
      [row({ occurred_on: "2026-08-30", amount_minor: 77_000 })],
      "2026-09",
    );

    expect(weeks.every((w) => w.out_minor === 0)).toBe(true);
  });
});

/*
 * Each wallet's net for the month. NOT a balance — GoGoSpend stores no opening
 * balance, so the only honest number here is what moved this month.
 */
describe("spendWalletNets", () => {
  it("given rows across two wallets > then each nets separately", () => {
    const nets = spendWalletNets([
      row({ wallet: "Cash", type: "expense", amount_minor: 30_000 }),
      row({ wallet: "Cash", type: "income", amount_minor: 50_000 }),
      row({ wallet: "Bank", type: "expense", amount_minor: 10_000 }),
    ]);

    expect(nets).toEqual([
      { wallet: "Bank", net_minor: -10_000 },
      { wallet: "Cash", net_minor: 20_000 },
    ]);
  });

  it("given a row with no wallet > then it counts as Cash, addTx's own default", () => {
    const nets = spendWalletNets([
      row({ wallet: undefined, type: "expense", amount_minor: 2_500 }),
    ]);

    expect(nets).toEqual([{ wallet: "Cash", net_minor: -2_500 }]);
  });

  it("given a transfer > then it moves the member's own money and nets nothing", () => {
    const nets = spendWalletNets([
      row({ wallet: "Cash", type: "transfer", amount_minor: 80_000 }),
    ]);

    expect(nets).toEqual([]);
  });
});
