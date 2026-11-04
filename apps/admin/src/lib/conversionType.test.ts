import { describe, expect, it } from "vitest";
import {
  classifyConversionType,
  CONVERSION_TYPE_META,
  CONVERSION_TYPES,
  referralBonusLineTitle,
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

/*
 * 18B (#4812, R119): the API marks an inviter's referral bonus take-back or
 * give-back line `partner_reversal_subject: "referral_bonus"`. Its offer name
 * is the label "Referral bonus", never a shop, and the partner's Take-back and
 * Restore words are wrong for it. A partner's own line (D3-B) has no subject
 * and reads exactly as before.
 */
describe("referral bonus take-back and give-back lines (18B #4812, R119)", () => {
  const line = (kind: string, subject?: unknown) => ({
    row_kind: "partner_reversal",
    partner_reversal_kind: kind,
    ...(subject === undefined ? {} : { partner_reversal_subject: subject }),
    offer_name: "Referral bonus",
  });

  it("classifies the referral bonus's lines as their own types, whose pills say Bonus taken back and Bonus given back (founder, 1 Nov 2026, #4812)", () => {
    expect([
      classifyConversionType(line("take_back", "referral_bonus")),
      classifyConversionType(line("restore", "referral_bonus")),
    ]).toEqual(["referral_take_back", "referral_restore"]);
    expect([
      CONVERSION_TYPE_META.referral_take_back.label,
      CONVERSION_TYPE_META.referral_restore.label,
    ]).toEqual(["Bonus taken back", "Bonus given back"]);
  });

  it("keeps the partner's colours: a take-back in the take-back pill, a give-back in the restore pill (R119)", () => {
    expect(CONVERSION_TYPE_META.referral_take_back.pill).toBe(
      CONVERSION_TYPE_META.take_back.pill,
    );
    expect(CONVERSION_TYPE_META.referral_restore.pill).toBe(
      CONVERSION_TYPE_META.restore.pill,
    );
  });

  it("never uses the partner's words or the offer name for the referral bonus's lines (R119)", () => {
    for (const type of ["referral_take_back", "referral_restore"] as const) {
      const meta = CONVERSION_TYPE_META[type];
      expect(`${meta.label} ${meta.title}`).not.toMatch(
        /Take-back|Restore|partner/,
      );
    }
  });

  it("keeps a partner's Take-back and Restore pills byte for byte (founder, 1 Nov 2026, #4812)", () => {
    expect(CONVERSION_TYPE_META.take_back).toEqual({
      label: "Take-back",
      pill: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-amber-600",
      title:
        "Automatic line: the partner reversed this order after it was Confirmed, so its cashback is taken back from the balance",
    });
    expect(CONVERSION_TYPE_META.restore).toEqual({
      label: "Restore",
      pill: "bg-success-50 text-green-700 dark:bg-success-500/15 dark:text-success-600",
      title:
        "Automatic line: the partner confirmed the order again, so the take-back is given back",
    });
  });

  it("reads a partner's line with no subject, or another subject, exactly as before (R119)", () => {
    const lazada = (kind: string, subject?: unknown) => ({
      ...line(kind, subject),
      offer_name: "Lazada",
    });
    expect([
      classifyConversionType(lazada("take_back")),
      classifyConversionType(lazada("restore")),
      classifyConversionType(lazada("take_back", "partner")),
      classifyConversionType(lazada("restore", "REFERRAL_BONUS")),
    ]).toEqual(["take_back", "restore", "take_back", "restore"]);
  });

  it("titles only a referral bonus's take-back or give-back line (R119)", () => {
    expect([
      referralBonusLineTitle(line("take_back", "referral_bonus")),
      referralBonusLineTitle(line("restore", "referral_bonus")),
    ]).toEqual(["Referral bonus taken back", "Referral bonus given back"]);
    expect([
      referralBonusLineTitle(line("take_back")),
      referralBonusLineTitle(line("restore", "partner")),
      referralBonusLineTitle(line("other", "referral_bonus")),
      referralBonusLineTitle({
        partner_reversal_kind: "take_back",
        partner_reversal_subject: "referral_bonus",
      }),
      referralBonusLineTitle({
        row_kind: "reward",
        partner_reversal_kind: "take_back",
        partner_reversal_subject: "referral_bonus",
      }),
      referralBonusLineTitle(null),
      referralBonusLineTitle(undefined),
    ]).toEqual([null, null, null, null, null, null, null]);
  });
});
