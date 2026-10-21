import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { customerFaqGroups } from "@mobile/design/faqCatalog";
import {
  REFERRAL_FRIEND_WINDOW_QUESTION,
  REFERRAL_V2_WHEN_PAID_QUESTION,
  referralFaqItems,
} from "@mobile/design/referralFaqVisibility";
import { translateCopy } from "@mobile/i18n/messages";

/**
 * #3101: the referral bonus (the inviter's share of a friend's cashback) is
 * switched on and off from admin, and the owner wants it off for now. While it
 * is off the app must not promise it anywhere.
 *
 * Off is the default for everything the app cannot confirm: the switch read as
 * off, an answer without the switch (an API older than #3786), or no answer at
 * all. That is the rule the cash card already applies to a missing percentage —
 * never promise money that may not be paid.
 */

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, "..", rel), "utf8");

const CASH_QUESTIONS = [
  REFERRAL_V2_WHEN_PAID_QUESTION,
  REFERRAL_FRIEND_WINDOW_QUESTION,
];

const questions = (items: readonly { question: string }[]) =>
  items.map((item) => item.question);

describe("referral FAQ > the two answers that describe the cash bonus (#3101)", () => {
  it("shows both while the bonus is promised", () => {
    expect(questions(referralFaqItems({ cashBonus: true }))).toEqual([
      ...CASH_QUESTIONS,
      "Tracking Disclaimers",
    ]);
  });

  it("drops both while the switch is off, keeping the tracking answer", () => {
    expect(questions(referralFaqItems({ cashBonus: false }))).toEqual([
      "Tracking Disclaimers",
    ]);
  });

  it("drops both when the caller does not know, so a forgotten argument promises nothing", () => {
    expect(questions(referralFaqItems())).toEqual(["Tracking Disclaimers"]);
    expect(questions(referralFaqItems({}))).toEqual(["Tracking Disclaimers"]);
  });

  it("drops the v2 payout answer too: it also opens with the cash bonus", () => {
    const off = referralFaqItems({ cashBonus: false, referralRules: "v2" });
    expect(questions(off)).toEqual(["Tracking Disclaimers"]);
    for (const item of off) expect(item.answer).not.toMatch(/cash bonus/i);
  });

  it("never leaves a cash-bonus sentence behind while off", () => {
    for (const item of referralFaqItems({ cashBonus: false })) {
      expect(item.answer).not.toMatch(/cash bonus|first \{limit\}/i);
    }
  });

  it("carries the same rule through the FAQs page", () => {
    const referral = (cashBonus?: boolean) =>
      customerFaqGroups(cashBonus === undefined ? {} : { cashBonus }).find(
        (group) => group.id === "referral",
      );
    expect(questions(referral(true)?.items ?? [])).toEqual([
      ...CASH_QUESTIONS,
      "Tracking Disclaimers",
    ]);
    expect(questions(referral(false)?.items ?? [])).toEqual([
      "Tracking Disclaimers",
    ]);
    expect(questions(referral()?.items ?? [])).toEqual([
      "Tracking Disclaimers",
    ]);
  });
});

/**
 * The words that stand in while the bonus is off are sentences the app already
 * ships, so nothing a Thai or Vietnamese member reads falls back to English.
 */
describe("the off-state words already have reviewed translations", () => {
  const OFF_STATE_WORDS = [
    // Invite guide hero title, Profile invite card title.
    "Invite friends",
    // Profile invite card line.
    "Share your link and invite your friends.",
    // Home quick card value.
    "Share now",
    // "Have an invite code?" answer, named and unnamed.
    "Invited by {name}",
    "Saved.",
  ];

  it.each(OFF_STATE_WORDS)("%s reaches Thai and Vietnamese", (english) => {
    for (const locale of ["th", "vi"] as const) {
      const translated = translateCopy(english, locale, { name: "Ann" });
      expect(translated, locale).not.toBe(
        translateCopy(english, "en", { name: "Ann" }),
      );
      expect(translated, locale).not.toMatch(/[{}]/);
    }
  });
});

/**
 * Every surface that shows or implies the cash bonus reads it through the one
 * rule, so no surface can promise it from the percentage alone.
 */
describe("every cash-bonus surface reads the admin switch (#3101)", () => {
  it.each([
    "screens/CustomerReferralScreen.tsx",
    "screens/guide/invite/InviteGuideScreen.tsx",
    "screens/CustomerFaqsScreen.tsx",
    "screens/guide/home/HomeGuide.tsx",
    "screens/guide/profile/ProfileGuide.tsx",
    "screens/CustomerShopDetailScreen.tsx",
    "referral/NameInviterCard.tsx",
    "components/InviteCodeField.tsx",
  ])("%s", (file) => {
    expect(read(file)).toContain("referralCashBonusPercent(");
  });

  it("the shop page no longer reads the percentage-only endpoint, which carries no switch", () => {
    const shop = read("screens/CustomerShopDetailScreen.tsx");
    expect(shop).not.toContain("useReferralBonusPercent");
    expect(shop).not.toContain("/admin/referral-bonus-percent");
  });
});
