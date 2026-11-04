import { describe, expect, it } from "vitest";

import {
  addWithdrawAmounts,
  formatWithdrawAmount,
  formatWithdrawTransferCopyAmount,
  resolveWithdrawAmountBreakdown,
  sumPendingTransfersByCurrency,
} from "./withdrawAmountBreakdown";

describe("resolveWithdrawAmountBreakdown", () => {
  // The founder's real case: 2,233.94 GGC + 58.29 MCB, 20 THB fee.
  it("given a GGC row with an MCB companion > then splits both legs and nets the fee", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 2233.94,
        percent_fee: 0,
        withdraw_fee_final: 20,
        currency: "THB",
        mycashback_companion: { amount_total: 58.29 },
      }),
    ).toEqual({
      ggc: 2233.94,
      mcb: 58.29,
      fee: 20,
      total: 2272.23,
      currency: "THB",
    });
  });

  // "MCB only appears for the conversion that included MCB amount."
  it("given no companion > then mcb is null so the line is not rendered", () => {
    const result = resolveWithdrawAmountBreakdown({
      amount_total: 500,
      percent_fee: 0,
      withdraw_fee_final: 20,
      currency: "THB",
    });
    expect(result.mcb).toBeNull();
    expect(result.total).toBe(480);
  });

  it("given a companion of 0 THB > then mcb is null so the line is not rendered", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 500,
        percent_fee: 0,
        withdraw_fee_final: 20,
        currency: "THB",
        mycashback_companion: { amount_total: 0 },
      }).mcb,
    ).toBeNull();
  });

  // percent_fee is hardcoded to 0 on bank transfers, so `withdraw_fee_final`
  // must win whenever it is present — otherwise every bank transfer reads as a
  // zero-fee payout.
  it("given both fee fields > then the absolute final fee wins over the percentage", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 1000,
        percent_fee: 5,
        withdraw_fee_final: 20,
        currency: "THB",
      }).fee,
    ).toBe(20);
  });

  // Crypto rows carry a percentage and no withdraw_fee_final.
  it("given only a percentage fee > then converts it to an absolute amount", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 500,
        percent_fee: 5,
        currency: "USD",
      }),
    ).toEqual({
      ggc: 500,
      mcb: null,
      fee: 25,
      total: 475,
      currency: "USD",
    });
  });

  it("given no fee information at all > then charges nothing", () => {
    expect(
      resolveWithdrawAmountBreakdown({ amount_total: 300, currency: "THB" }),
    ).toMatchObject({ ggc: 300, fee: 0, total: 300 });
  });

  it("given a fee larger than the amount > then floors the total at 0 instead of going negative", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 10,
        withdraw_fee_final: 20,
        currency: "THB",
      }).total,
    ).toBe(0);
  });

  it("given missing or malformed amounts > then degrades to zeros rather than NaN", () => {
    expect(resolveWithdrawAmountBreakdown({ currency: "THB" })).toEqual({
      ggc: 0,
      mcb: null,
      fee: 0,
      total: 0,
      currency: "THB",
    });
  });

  // Floating-point guard: 0.1 + 0.2 style drift must not leak into a payout
  // figure an operator reads before releasing money.
  it("given values that drift in binary floating point > then rounds to 2dp", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 0.1,
        currency: "THB",
        mycashback_companion: { amount_total: 0.2 },
      }).total,
    ).toBe(0.3);
  });

  // #3106 (founder approval 2026-10-21): the operator pastes this amount into
  // the bank app, so each leg is cut to 2 decimals, never rounded, and matches
  // the amounts shown everywhere else.
  it("given legs past 2 decimals > then cuts each leg and the transfer, never rounds up", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 2233.949,
        percent_fee: 0,
        withdraw_fee_final: 20,
        currency: "THB",
        mycashback_companion: { amount_total: 58.299 },
      }),
    ).toEqual({
      ggc: 2233.94,
      mcb: 58.29,
      fee: 20,
      total: 2272.23,
      currency: "THB",
    });
  });

  it("given a companion below one satang > then it adds nothing and renders no MCB line", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 100,
        withdraw_fee_final: 20,
        currency: "THB",
        mycashback_companion: { amount_total: 0.009 },
      }),
    ).toMatchObject({ mcb: null, total: 80 });
  });

  it("given a fee > then the fee keeps its own arithmetic", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 100,
        withdraw_fee_final: 20.006,
        currency: "THB",
      }),
    ).toMatchObject({ fee: 20.01, total: 79.99 });
  });

  it("given a USD row past 2 decimals with only a percentage > then six decimals, cut (#3106 owner call 3)", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 500.009,
        percent_fee: 5,
        currency: "USD",
      }),
    ).toMatchObject({ ggc: 500.009, fee: 25.00045, total: 475.00855 });
  });

  it("given a USDC row past 2 decimals > then each leg, the fee and the transfer keep six decimals, cut (#3106 owner call 3)", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 10.555,
        withdraw_fee_final: 0.335,
        currency: "USDC",
        mycashback_companion: { amount_total: 0.1234567 },
      }),
    ).toEqual({
      ggc: 10.555,
      mcb: 0.123456,
      fee: 0.335,
      total: 10.343456,
      currency: "USDC",
    });
  });

  it("given a cUSD or USD code in lower case > then it is a six-decimal row too (#3106 owner call 3)", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 1.0000019,
        currency: "cusd",
      }),
    ).toMatchObject({ ggc: 1.000001, total: 1.000001 });
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 1.0000019,
        currency: "usd",
      }),
    ).toMatchObject({ ggc: 1.000001, total: 1.000001 });
  });

  it("given a token fee above the amount > then the six-decimal transfer floors at 0, never negative (#3106 owner call 3)", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 0.1,
        withdraw_fee_final: 0.335,
        currency: "USDC",
      }),
    ).toMatchObject({ total: 0 });
  });

  it("given a negative MyCashback companion on a token row > then it adds nothing and renders no MCB line (#3106 owner call 3)", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 1,
        currency: "USDC",
        mycashback_companion: { amount_total: -0.5 },
      }),
    ).toMatchObject({ mcb: null, total: 1 });
  });

  it("given a padded token code like ' USD ' > then it is a six-decimal row too (#3106 owner call 3)", () => {
    expect(
      resolveWithdrawAmountBreakdown({
        amount_total: 1.0000019,
        currency: " USD ",
      }),
    ).toMatchObject({ ggc: 1.000001 });
  });
});

describe("sumPendingTransfersByCurrency", () => {
  it("given pending rows in one currency > then sums the transfer amounts", () => {
    expect(
      sumPendingTransfersByCurrency([
        {
          amount_total: 88.39,
          withdraw_fee_final: 20,
          currency: "THB",
        },
        {
          amount_total: 226.84,
          withdraw_fee_final: 20,
          currency: "THB",
        },
        {
          amount_total: 117.87,
          withdraw_fee_final: 20,
          currency: "THB",
        },
        {
          amount_total: 133.18,
          withdraw_fee_final: 20,
          currency: "THB",
        },
      ]),
    ).toEqual([{ currency: "THB", amount: 486.28 }]);
  });

  it("given mixed currencies > then groups each currency separately", () => {
    expect(
      sumPendingTransfersByCurrency([
        { amount_total: 100, withdraw_fee_final: 20, currency: "THB" },
        { amount_total: 50, withdraw_fee_final: 5, currency: "USD" },
        { amount_total: 40, withdraw_fee_final: 0, currency: "thb" },
      ]),
    ).toEqual([
      { currency: "THB", amount: 120 },
      { currency: "USD", amount: 45 },
    ]);
  });

  it("given an empty queue > then returns no sums", () => {
    expect(sumPendingTransfersByCurrency([])).toEqual([]);
  });

  it("given rows past 2 decimals > then sums the cut transfer amounts (#3106)", () => {
    expect(
      sumPendingTransfersByCurrency([
        { amount_total: 264.557, withdraw_fee_final: 20, currency: "THB" },
        { amount_total: 100.009, withdraw_fee_final: 20, currency: "THB" },
        { amount_total: 0.1, currency: "THB" },
        { amount_total: 0.2, currency: "THB" },
      ]),
    ).toEqual([{ currency: "THB", amount: 324.85 }]);
  });

  it("given token rows past 2 decimals > then sums at six decimals (#3106 owner call 3)", () => {
    expect(
      sumPendingTransfersByCurrency([
        { amount_total: 10.555, withdraw_fee_final: 0.335, currency: "USDC" },
        { amount_total: 0.0000019, currency: "usdc" },
      ]),
    ).toEqual([{ currency: "USDC", amount: 10.220001 }]);
  });
});

describe("formatWithdrawTransferCopyAmount", () => {
  it("copies a 2dp amount without grouping commas", () => {
    expect(formatWithdrawTransferCopyAmount(2272.23)).toBe("2272.23");
  });

  it("given an amount past 2 decimals > then copies it cut, never rounded (#3106)", () => {
    expect(formatWithdrawTransferCopyAmount(2272.239)).toBe("2272.23");
    expect(formatWithdrawTransferCopyAmount(0.1 + 0.2)).toBe("0.30");
  });

  it("given a six-decimal row > then copies up to six decimals, cut, no grouping (#3106 owner call 3)", () => {
    expect(formatWithdrawTransferCopyAmount(10.343456, "USDC")).toBe(
      "10.343456",
    );
    expect(formatWithdrawTransferCopyAmount(1234.5, "USDT")).toBe("1234.50");
    expect(formatWithdrawTransferCopyAmount(0.1 + 0.2, "cUSD")).toBe("0.30");
    expect(formatWithdrawTransferCopyAmount(10.5555559, "USDC")).toBe(
      "10.555555",
    );
  });

  it("given a THB row > then copies 2 decimals exactly as before (#3106 owner call 3)", () => {
    expect(formatWithdrawTransferCopyAmount(2272.239, "THB")).toBe("2272.23");
    expect(formatWithdrawTransferCopyAmount(2272.239)).toBe("2272.23");
  });
});

describe("formatWithdrawAmount", () => {
  it("given a THB amount > then 2 decimals with grouping, as before", () => {
    expect(formatWithdrawAmount(1500, "THB")).toBe("1,500.00");
  });

  it("given no currency > then 2 decimals cut", () => {
    expect(formatWithdrawAmount(24.958, "")).toBe("24.95");
  });

  it("given a six-decimal row > then up to 6 decimals, cut, with grouping (#3106 owner call 3)", () => {
    expect(formatWithdrawAmount(10.555, "USDC")).toBe("10.555");
    expect(formatWithdrawAmount(12345.678901, "USD")).toBe("12,345.678901");
    expect(formatWithdrawAmount(45, "USDC")).toBe("45.00");
  });
});

describe("addWithdrawAmounts", () => {
  it("given THB amounts > then adds them in whole satang", () => {
    expect(addWithdrawAmounts([0.1, 0.2], "THB")).toBe(0.3);
    expect(addWithdrawAmounts([10.555, 0.000001], "THB")).toBe(10.55);
  });

  it("given six-decimal amounts > then adds them in whole micro-units (#3106 owner call 3)", () => {
    expect(addWithdrawAmounts([10.555, 0.000001], "USDC")).toBe(10.555001);
  });
});
