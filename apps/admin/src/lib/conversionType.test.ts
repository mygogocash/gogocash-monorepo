import { describe, expect, it } from "vitest";
import {
  classifyConversionType,
  CONVERSION_TYPE_META,
  CONVERSION_TYPES,
} from "@/lib/conversionType";

describe("classifyConversionType", () => {
  it("given a brand purchase > then Affiliate", () => {
    expect(classifyConversionType({ offer_name: "Shopee TH - CPS" })).toBe(
      "affiliate",
    );
  });

  it("given the quest sentinel > then GoGoQuest", () => {
    expect(
      classifyConversionType({ offer_name: "reward_conversion_quest" }),
    ).toBe("quest");
  });

  it("given the synthetic flag without the sentinel name > then GoGoQuest", () => {
    expect(
      classifyConversionType({
        offer_name: "something-else",
        quest_synthetic_reward: true,
      }),
    ).toBe("quest");
  });

  it("given the referral sentinel (even flagged) > then Referral, not Quest", () => {
    expect(
      classifyConversionType({
        offer_name: "referral_bonus_conversion",
        quest_synthetic_reward: true,
      }),
    ).toBe("referral");
  });

  it("given a manual credit > then Adjustment", () => {
    expect(classifyConversionType({ offer_name: "Extra cashback" })).toBe(
      "adjustment",
    );
  });

  it("given missing fields > then Affiliate, never invented", () => {
    expect(classifyConversionType({})).toBe("affiliate");
  });

  it("given a near-miss name > then Affiliate (exact match like the backend)", () => {
    expect(
      classifyConversionType({ offer_name: "Reward_Conversion_Quest" }),
    ).toBe("affiliate");
  });

  it("reads a take-back line as Take-back and a restore line as Restore, never as an adjustment (#3107)", () => {
    expect(
      classifyConversionType({
        row_kind: "partner_reversal",
        partner_reversal_kind: "take_back",
        offer_name: "Lazada",
      }),
    ).toBe("take_back");
    expect(
      classifyConversionType({
        row_kind: "partner_reversal",
        partner_reversal_kind: "restore",
        offer_name: "Lazada",
      }),
    ).toBe("restore");
    expect(CONVERSION_TYPE_META.take_back.label).toBe("Take-back");
    expect(CONVERSION_TYPE_META.restore.label).toBe("Restore");
  });

  it("every type has a label, colours and tooltip", () => {
    for (const type of CONVERSION_TYPES) {
      expect(CONVERSION_TYPE_META[type].label).toBeTruthy();
      expect(CONVERSION_TYPE_META[type].pill).toContain("bg-");
      expect(CONVERSION_TYPE_META[type].pill).toContain("text-");
      expect(CONVERSION_TYPE_META[type].title).toBeTruthy();
    }
  });

  it("reads a labelled reward row as its type, and an untyped one as an adjustment (#3483)", () => {
    expect(
      classifyConversionType({
        row_kind: "reward",
        reward_kind: "compensation",
        offer_name: "Wallet credit",
      }),
    ).toBe("compensation");
    expect(
      classifyConversionType({
        row_kind: "reward",
        reward_kind: "prize",
        offer_name: "reward_conversion_quest",
      }),
    ).toBe("prize");
    expect(
      classifyConversionType({
        row_kind: "reward",
        reward_kind: null,
        offer_name: "Wallet credit",
      }),
    ).toBe("adjustment");
    expect(CONVERSION_TYPE_META.giveaway.label).toBe("Giveaway");
  });
});
