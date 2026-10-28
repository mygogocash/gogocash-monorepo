import { describe, expect, it } from "vitest";

import type { ResponseFee } from "@/types/api";

import {
  cashbackPayload,
  describeFeeChange,
  membersExample,
  membersGet,
  newCountryDraft,
  processingDaysPayload,
  summaryTotals,
  toCents,
  toFeeStructure,
  toPercentHundredths,
  toWithdrawalDraft,
  validateWithdrawal,
  withdrawalChangeLines,
  withdrawalPayload,
  hasWithdrawalErrors,
} from "./feeModel";

const region = (
  id: string,
  countryCode: string,
  currency: string,
  feeWithdraw: number,
  minimumWithdraw: number,
) => ({
  id,
  countryCode,
  currency,
  feeWithdraw,
  minimumWithdraw,
  max_cap_mode: "percent" as const,
  max_cap_percent: 30,
  max_cap_amount: 0,
  max_cap_currency: currency,
});

/** The live values drawn on the board (23 Oct 2026). */
function liveFee(overrides: Partial<ResponseFee> = {}): ResponseFee {
  return {
    _id: "fee-1",
    system: 30,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-10-02T09:42:00.000Z"),
    __v: 0,
    minimum_withdraw_thb: 50,
    minimum_withdraw_usd: 5,
    fee_withdraw_thb: 20,
    fee_withdraw_usd: 1,
    global_withdraw_fee: 20,
    global_minimum_withdraw: 50,
    global_withdraw_currency: "THB",
    global_max_cap_mode: "percent",
    global_max_cap_percent: 30,
    referral_bonus_percent: 10,
    withdraw_regions: [
      region("r-th", "TH", "THB", 20, 50),
      region("r-us", "US", "USD", 1, 5),
      region("r-vn", "VN", "USD", 1, 5),
    ],
    ...overrides,
  };
}

describe("numbers", () => {
  it("reads typed amounts as whole cents, never through a float", () => {
    expect(toCents("20")).toBe(2000);
    expect(toCents("20.5")).toBe(2050);
    expect(toCents(" 0.07 ")).toBe(7);
    expect(toCents("1,000")).toBeNull();
    expect(toCents("1.005")).toBeNull();
    expect(toCents("-1")).toBeNull();
    expect(toCents("")).toBeNull();
  });

  it("reads a percent from 0 to 100 with up to 2 decimals", () => {
    expect(toPercentHundredths("28.5")).toBe(2850);
    expect(toPercentHundredths("100")).toBe(10_000);
    expect(toPercentHundredths("100.01")).toBeNull();
    expect(toPercentHundredths("28.555")).toBeNull();
  });
});

describe("summaryTotals", () => {
  it("draws the three frames from the live record", () => {
    const [cashback, fee, minimum] = summaryTotals(toFeeStructure(liveFee()));

    expect(cashback).toMatchObject({
      label: "Cashback fee",
      value: "30",
      unit: "%",
      sub: "Members get 70% of every partner payout. GoGoCash keeps 30%.",
      barLabel: "Members 70%, GoGoCash 30%",
    });
    expect(fee).toMatchObject({
      label: "Withdrawal fee",
      value: "20.00",
      unit: "THB",
      sub: "Out of each withdrawal. On a 50.00 THB withdrawal, the member gets 30.00 THB.",
    });
    expect(minimum).toMatchObject({
      label: "Withdrawal minimum amount",
      value: "50.00",
      unit: "THB",
      sub: "The default and Thailand. The other 2 countries: 5.00 USD.",
      barLabel: "1 country in THB, 2 in USD",
    });
  });
});

describe("summaryTotals, one other country", () => {
  it("names a single other country instead of counting it", () => {
    const fee = toFeeStructure(
      liveFee({
        withdraw_regions: [
          region("r-th", "TH", "THB", 20, 50),
          region("r-us", "US", "USD", 1, 5),
        ],
      }),
    );
    expect(summaryTotals(fee)[2].sub).toBe(
      "The default and Thailand. United States: 5.00 USD.",
    );
  });
});

describe("cashback fee", () => {
  it("members get the rest, and the example is cut to 2 decimals, never rounded", () => {
    expect(membersGet(2800)).toBe("72%");
    expect(membersExample(2800)).toBe(
      "Partner pays 10.00% → members get 7.20%",
    );
    // 10 × (1 − 0.3333) = 6.667: cut to 6.66, not rounded to 6.67.
    expect(membersExample(3333)).toBe(
      "Partner pays 10.00% → members get 6.66%",
    );
  });

  it("saves only the cashback fee", () => {
    expect(cashbackPayload(2850)).toEqual({ system: 28.5 });
  });
});

describe("withdrawal fees", () => {
  it("refuses a minimum that is not more than the fee, on the default and on a row", () => {
    const draft = toWithdrawalDraft(toFeeStructure(liveFee()));
    draft.minimum = "20.00";
    draft.countries[1] = { ...draft.countries[1], minimum: "0.50" };

    const errors = validateWithdrawal(draft);

    expect(errors.minimum).toBe("More than the fee");
    expect(errors.countries["r-us"]).toEqual({ minimum: "More than the fee" });
    expect(hasWithdrawalErrors(errors)).toBe(true);
  });

  it("refuses more than 2 decimals, commas, an empty new row and a country twice", () => {
    const draft = toWithdrawalDraft(toFeeStructure(liveFee()));
    draft.fee = "1,000";
    draft.countries[0] = { ...draft.countries[0], fee: "20.005" };
    draft.countries.push(newCountryDraft("new-1"));
    draft.countries.push({
      ...newCountryDraft("new-2"),
      countryCode: "VN",
      fee: "1.00",
      minimum: "5.00",
    });

    const errors = validateWithdrawal(draft);

    expect(errors.fee).toMatch(/up to 2 decimals, no commas/);
    expect(errors.countries["r-th"].fee).toMatch(/up to 2 decimals/);
    expect(errors.countries["new-1"].country).toBe("Pick a country");
    expect(errors.countries["new-2"].country).toBe(
      "Vietnam in USD is already in the list",
    );
  });

  it("accepts the live record as it is", () => {
    const draft = toWithdrawalDraft(toFeeStructure(liveFee()));
    expect(hasWithdrawalErrors(validateWithdrawal(draft))).toBe(false);
    expect(withdrawalChangeLines(toFeeStructure(liveFee()), draft)).toEqual([]);
  });

  it("builds the save body: the default, every row with its stored max cap, new rows with defaults, and the legacy columns", () => {
    const fee = toFeeStructure(liveFee());
    const draft = toWithdrawalDraft(fee);
    draft.fee = "25";
    draft.countries[0] = { ...draft.countries[0], minimum: "100.50" };
    draft.countries = draft.countries.filter((row) => row.key !== "r-vn");
    draft.countries.push({
      ...newCountryDraft("new-kh"),
      countryCode: "KH",
      fee: "1.00",
      minimum: "5.00",
    });

    expect(withdrawalChangeLines(fee, draft)).toEqual([
      "Default fee: 20.00 THB → 25.00 THB",
      "Thailand minimum: 50.00 THB → 100.50 THB",
      "Add Cambodia: 1.00 USD fee, 5.00 USD minimum",
      "Remove Vietnam: it uses the default after the save",
    ]);
    expect(withdrawalPayload(draft)).toEqual({
      global_withdraw_fee: 25,
      global_minimum_withdraw: 50,
      global_withdraw_currency: "THB",
      withdraw_regions: [
        region("r-th", "TH", "THB", 20, 100.5),
        region("r-us", "US", "USD", 1, 5),
        {
          id: "new-kh",
          countryCode: "KH",
          currency: "USD",
          feeWithdraw: 1,
          minimumWithdraw: 5,
          max_cap_mode: "percent",
          max_cap_percent: 0,
          max_cap_amount: 0,
          max_cap_currency: "USD",
        },
      ],
      fee_withdraw_thb: 20,
      minimum_withdraw_thb: 100.5,
      fee_withdraw_usd: 1,
      minimum_withdraw_usd: 5,
    });
  });

  it("does not round a stored amount with more than 2 decimals: the field shows it and flags it", () => {
    const fee = toFeeStructure(
      liveFee({ withdraw_regions: [region("r-th", "TH", "THB", 20.005, 50)] }),
    );
    const draft = toWithdrawalDraft(fee);
    expect(draft.countries[0].fee).toBe("20.005");
    expect(validateWithdrawal(draft).countries["r-th"].fee).toMatch(
      /up to 2 decimals/,
    );
  });
});

describe("describeFeeChange", () => {
  it("names the setting and the country, and formats money and percent by the guide", () => {
    expect(
      describeFeeChange({
        field: "withdraw_regions.minimumWithdraw",
        country: "TH",
        from: 100,
        to: 50,
        from_unit: "THB",
        to_unit: "THB",
      }),
    ).toEqual({
      title: "Minimum withdrawal · Thailand",
      detail: "100.00 THB → 50.00 THB",
    });
    expect(
      describeFeeChange({
        field: "system",
        from: 30,
        to: 28.5,
        from_unit: "%",
        to_unit: "%",
      }),
    ).toEqual({ title: "Cashback fee", detail: "30% → 28.5%" });
  });

  it("reads an added and a removed country with its fee and minimum", () => {
    expect(
      describeFeeChange({
        field: "withdraw_regions",
        country: "KH",
        from: null,
        to: { currency: "USD", feeWithdraw: 1, minimumWithdraw: 5 },
      }),
    ).toEqual({
      title: "Added Cambodia",
      detail: "1.00 USD fee · 5.00 USD minimum",
    });
    expect(
      describeFeeChange({
        field: "withdraw_regions",
        country: "KH",
        from: { currency: "USD", feeWithdraw: 1, minimumWithdraw: 5 },
        to: null,
      }).title,
    ).toBe("Removed Cambodia");
  });

  it("says Not set for a value that was never stored", () => {
    expect(
      describeFeeChange({
        field: "global_withdraw_fee",
        from: null,
        to: 20,
        to_unit: "THB",
      }).detail,
    ).toBe("Not set → 20.00 THB");
  });
});

describe("withdrawal processing time", () => {
  it("reads the two keys as a range, and null when the API does not carry them", () => {
    expect(
      toFeeStructure(
        liveFee({
          withdraw_processing_days_min: 3,
          withdraw_processing_days_max: 5,
        }),
      ).processingDays,
    ).toEqual({ from: 3, to: 5 });
    expect(toFeeStructure(liveFee()).processingDays).toBeNull();
  });

  it("reads a null or text value as no range, so the page never shows null to null", () => {
    // hasProcessingDays accepts numbers only; the response is cast because the type says number.
    const nulls = {
      ...liveFee(),
      withdraw_processing_days_min: null,
      withdraw_processing_days_max: null,
    } as unknown as ResponseFee;
    const text = {
      ...liveFee(),
      withdraw_processing_days_min: "3",
      withdraw_processing_days_max: "5",
    } as unknown as ResponseFee;
    expect(toFeeStructure(nulls).processingDays).toBeNull();
    expect(toFeeStructure(text).processingDays).toBeNull();
  });

  it("saves the two keys and nothing else", () => {
    expect(processingDaysPayload(4, 7)).toEqual({
      withdraw_processing_days_min: 4,
      withdraw_processing_days_max: 7,
    });
  });

  it("names the two history rows, and keeps the day counts plain numbers, not money or percent", () => {
    expect(
      describeFeeChange({
        field: "withdraw_processing_days_max",
        from: 5,
        to: 7,
        from_unit: "business days",
        to_unit: "business days",
      }),
    ).toEqual({ title: "Withdrawal processing time, to", detail: "5 → 7" });
    expect(
      describeFeeChange({
        field: "withdraw_processing_days_min",
        from: 3,
        to: 4,
        from_unit: "business days",
        to_unit: "business days",
      }),
    ).toEqual({ title: "Withdrawal processing time, from", detail: "3 → 4" });
  });
});
