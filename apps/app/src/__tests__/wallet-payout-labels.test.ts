import { describe, expect, it } from "vitest";

import {
  formatWalletTxBrand,
  mapListCheckToWalletTxRows,
} from "@mobile/api/walletTransactions";

/**
 * A referral bonus and a quest prize reach the wallet as real approved
 * conversions, minted by us rather than earned at a shop. They carry a
 * reserved `offer_name` and join no offer, so the brand column has nothing to
 * fall back on but that raw sentinel — and the customer sees
 * "referral_bonus_conversion" where a shop name belongs.
 *
 * These rows are ours to name. Everything else keeps the shop's own name,
 * untranslated, exactly as before.
 */

const conv = (o: Record<string, unknown>) => ({
  conversion_id: 1,
  offer_name: "Nike",
  payoutNew: 120,
  currency: "THB",
  conversion_status: "approved",
  datetime_conversion: "2026-03-28T00:00:00.000Z",
  ...o,
});

const rowsFor = (o: Record<string, unknown>) =>
  mapListCheckToWalletTxRows({ allConversions: [conv(o)], withdrawList: [] });

describe("wallet brand > given a payout we minted > then it reads as a payout", () => {
  it("names a referral bonus instead of printing the database sentinel", () => {
    const [row] = rowsFor({ offer_name: "referral_bonus_conversion" });
    expect(row.brand).toBe("Referral bonus");
    expect(row.brandIsLabel).toBe(true);
  });

  it("names a quest prize instead of printing the database sentinel", () => {
    const [row] = rowsFor({ offer_name: "reward_conversion_quest" });
    expect(row.brand).toBe("GoGoQuest prize");
    expect(row.brandIsLabel).toBe(true);
  });

  it("names a quest prize carrying only the marker, with no reserved name", () => {
    const [row] = rowsFor({
      offer_name: "",
      quest_synthetic_reward: true,
    });
    expect(row.brand).toBe("GoGoQuest prize");
    expect(row.brandIsLabel).toBe(true);
  });
});

describe("wallet brand > given real shopping cashback > then nothing changes", () => {
  it("keeps the shop's own name and does not mark it translatable", () => {
    const [row] = rowsFor({});
    expect(row.brand).toBe("Nike");
    expect(row.brandIsLabel).toBe(false);
  });

  it("still prefers the admin catalogue name over the network name", () => {
    const [row] = rowsFor({
      offer_name: "nike-th-cps",
      offer_name_display: "Nike Thailand",
    });
    expect(row.brand).toBe("Nike Thailand");
    expect(row.brandIsLabel).toBe(false);
  });

  it("still falls back to Cashback when a real conversion has no name at all", () => {
    const [row] = rowsFor({ offer_name: "" });
    expect(row.brand).toBe("Cashback");
    expect(row.brandIsLabel).toBe(true);
  });
});

describe("formatWalletTxBrand", () => {
  const tc = (english: string) => `TH:${english}`;

  it("translates a label we wrote", () => {
    expect(
      formatWalletTxBrand({ brand: "Referral bonus", brandIsLabel: true }, tc),
    ).toBe("TH:Referral bonus");
  });

  it("leaves a real shop name alone", () => {
    // Translating a merchant name would turn "Nike" into a lookup miss.
    expect(
      formatWalletTxBrand({ brand: "Nike", brandIsLabel: false }, tc),
    ).toBe("Nike");
  });
});
