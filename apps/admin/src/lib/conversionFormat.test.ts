import { describe, expect, it } from "vitest";
import {
  conversionAdvSummary,
  conversionGgcEarning,
  conversionUserEarning,
} from "@/lib/conversionFormat";

describe("reward rows in All conversions (#3483)", () => {
  const reward = {
    row_kind: "reward",
    reason: "Order not tracked",
    reference: "Shopee #EXAMPLE123",
    given_by: "Admin A",
    payout: 50,
    systemFeePct: 30,
  };

  it("reads 'reason, ref <reference> · given by <admin>'", () => {
    expect(conversionAdvSummary(reward)).toBe(
      "Order not tracked, ref Shopee #EXAMPLE123 · given by Admin A",
    );
    expect(
      conversionAdvSummary({
        row_kind: "reward",
        reason: "Giveaway",
        reference: null,
        given_by: null,
      }),
    ).toBe("Giveaway · given by Not recorded");
  });

  it("pays the member in full and earns GoGoCash nothing", () => {
    expect(conversionUserEarning(reward)).toBe(50);
    expect(conversionGgcEarning(reward)).toBe(0);
  });
});

describe("conversionAdvSummary", () => {
  it("given all parts present > then joins them with ' , '", () => {
    expect(
      conversionAdvSummary({
        adv_sub1: "banana_it",
        adv_sub2: "order_0001",
        adv_sub3: "TH",
        adv_sub4: "flash_sale",
      }),
    ).toBe("banana_it , order_0001 , TH , flash_sale");
  });

  it("given trailing parts empty/null > then drops them (no dangling separator)", () => {
    expect(
      conversionAdvSummary({
        adv_sub1: "banana_it",
        adv_sub2: "order_0001",
        adv_sub3: "TH",
        adv_sub4: "",
      }),
    ).toBe("banana_it , order_0001 , TH");
  });

  it("given gaps in the middle > then keeps order and skips blanks", () => {
    expect(
      conversionAdvSummary({
        adv_sub1: "banana_it",
        adv_sub2: null,
        adv_sub3: "TH",
      }),
    ).toBe("banana_it , TH");
  });

  it("given all empty > then returns an empty string", () => {
    expect(conversionAdvSummary({})).toBe("");
  });

  it("trims surrounding whitespace on each part", () => {
    expect(conversionAdvSummary({ adv_sub1: "  a  ", adv_sub2: " b " })).toBe(
      "a , b",
    );
  });
});

describe("conversionUserEarning", () => {
  it("given a normal conversion with a system fee > then deducts the fee", () => {
    expect(
      conversionUserEarning({
        payout: 100,
        systemFeePct: 10,
        offer_name: "AirAsia Travel - CPS",
      }),
    ).toBeCloseTo(90, 5);
  });

  it("given a normal conversion with no fee > then equals the full payout", () => {
    expect(
      conversionUserEarning({
        payout: 75,
        systemFeePct: 0,
        offer_name: "AirAsia Travel - CPS",
      }),
    ).toBe(75);
  });

  it("given an Extra cashback conversion > then equals the full payout (no fee)", () => {
    expect(
      conversionUserEarning({
        payout: 75,
        systemFeePct: 5,
        offer_name: "Extra cashback",
      }),
    ).toBe(75);
  });

  it("given an Extra cashback conversion with a string payout > then parses it and applies no fee", () => {
    expect(
      conversionUserEarning({
        payout: "120.00",
        systemFeePct: 5,
        offer_name: "Extra cashback",
      }),
    ).toBe(120);
  });

  it("given a non-finite or non-positive payout > then returns 0", () => {
    expect(conversionUserEarning({ payout: "abc", systemFeePct: 5 })).toBe(0);
    expect(
      conversionUserEarning({
        payout: 0,
        systemFeePct: 5,
        offer_name: "Extra cashback",
      }),
    ).toBe(0);
  });
});

describe("conversionGgcEarning", () => {
  it("given a payout > then returns 30% of it", () => {
    expect(conversionGgcEarning({ payout: 100 })).toBeCloseTo(30, 5);
  });

  it("given a larger payout > then returns 30%", () => {
    expect(conversionGgcEarning({ payout: 200 })).toBeCloseTo(60, 5);
  });

  it("given a string payout > then parses it and returns 30%", () => {
    expect(conversionGgcEarning({ payout: "50.00" })).toBeCloseTo(15, 5);
  });

  it("given a non-finite or non-positive payout > then returns 0", () => {
    expect(conversionGgcEarning({ payout: "abc" })).toBe(0);
    expect(conversionGgcEarning({ payout: 0 })).toBe(0);
    expect(conversionGgcEarning({ payout: -10 })).toBe(0);
  });
});

describe("take-back and restore lines (#3107)", () => {
  it("a take-back line earns the member minus its amount and GoGoCash nothing", () => {
    expect(
      conversionUserEarning({
        payout: -50,
        row_kind: "partner_reversal",
        systemFeePct: 30,
      }),
    ).toBe(-50);
    expect(
      conversionGgcEarning({ payout: -50, row_kind: "partner_reversal" }),
    ).toBe(0);
  });

  it("a restore line earns the member its amount in full and GoGoCash nothing", () => {
    expect(
      conversionUserEarning({
        payout: 50,
        row_kind: "partner_reversal",
        systemFeePct: 30,
      }),
    ).toBe(50);
    expect(
      conversionGgcEarning({ payout: 50, row_kind: "partner_reversal" }),
    ).toBe(0);
  });

  it("the description is the line's reason, and 'Partner notice' when it has none", () => {
    expect(
      conversionAdvSummary({
        row_kind: "partner_reversal",
        reason: " Lazada notice: confirmed again ",
      }),
    ).toBe("Lazada notice: confirmed again");
    expect(conversionAdvSummary({ row_kind: "partner_reversal" })).toBe(
      "Partner notice",
    );
  });
});

/*
 * 18B (#4812, R119): an inviter's referral bonus take-back or give-back line
 * (`partner_reversal_subject: "referral_bonus"`) is money like a partner's
 * line: signed, no fee, nothing for GoGoCash. With no reason it reads its own
 * title, never "Partner notice".
 */
describe("referral bonus take-back and give-back lines (18B #4812, R119)", () => {
  const line = (kind: string, reason?: string) => ({
    row_kind: "partner_reversal",
    partner_reversal_kind: kind,
    partner_reversal_subject: "referral_bonus",
    reason,
  });

  it("the description is the line's reason, and its title when it has none (R119)", () => {
    expect(
      conversionAdvSummary(
        line(
          "take_back",
          " Referral bonus taken back: the friend's order 4419023 was rejected ",
        ),
      ),
    ).toBe(
      "Referral bonus taken back: the friend's order 4419023 was rejected",
    );
    expect([
      conversionAdvSummary(line("take_back")),
      conversionAdvSummary(line("restore", "  ")),
    ]).toEqual(["Referral bonus taken back", "Referral bonus given back"]);
  });

  it("a partner's line with no subject still reads Partner notice (R119)", () => {
    expect(
      conversionAdvSummary({
        row_kind: "partner_reversal",
        partner_reversal_kind: "take_back",
      }),
    ).toBe("Partner notice");
  });

  it("a take-back earns the member minus its amount, a give-back plus it, and GoGoCash nothing (R119)", () => {
    expect([
      conversionUserEarning({
        ...line("take_back"),
        payout: -32,
        systemFeePct: 30,
      }),
      conversionUserEarning({
        ...line("restore"),
        payout: 32,
        systemFeePct: 30,
      }),
      conversionGgcEarning({ ...line("take_back"), payout: -32 }),
      conversionGgcEarning({ ...line("restore"), payout: 32 }),
    ]).toEqual([-32, 32, 0, 0]);
  });
});
