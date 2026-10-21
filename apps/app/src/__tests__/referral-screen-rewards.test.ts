import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { webReferralPage } from "@mobile/design/webDesignParity";
import { REFERRAL_FRIEND_WINDOW_QUESTION, referralFaqItems } from "@mobile/design/referralFaqVisibility";
import { translateCopy } from "@mobile/i18n/messages";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, "..", rel), "utf8");

const screenSource = read("screens/CustomerReferralScreen.tsx");
const paritySource = read("design/webDesignParity.ts");

/**
 * The ฿20 signup bonus was deleted from the payout engine. Four places on this
 * screen still promised it, one of them only to a screen reader, and the screen
 * had nothing else to offer in its place — its headline stops mid-sentence at
 * "For each friend that you invite".
 *
 * What replaces it is two cards built from what is actually true right now:
 * cash always, quest points only while a quest runs.
 */

describe("referral screen > the ฿20 promise is gone", () => {
  it("no longer offers a ฿20 pill", () => {
    expect(screenSource).not.toContain("Earn ฿20 for every friend who joins");
  });

  it("does not promise 20 THB in the hero read aloud to screen readers", () => {
    expect(webReferralPage.hero.alt).not.toMatch(/20\s*THB/i);
  });

  it("does not promise 20 THB anywhere else in the referral parity copy", () => {
    const referralBlock = paritySource.slice(
      paritySource.indexOf("export const webReferralPage"),
    );
    const end = referralBlock.indexOf("\n} as const;");
    expect(referralBlock.slice(0, end)).not.toMatch(/20\s*THB/i);
  });

  it("keeps no reward-flag branch on the screen — there is no flagged reward left", () => {
    expect(screenSource).not.toContain("rewardEnabled");
  });
});

describe("referral screen > it renders the two reward cards", () => {
  it("builds them from the shared rule, not from copy pasted into the view", () => {
    expect(screenSource).toContain("buildReferralRewardCards");
  });

  it("takes the subtitle from the same source, so it cannot contradict the cards", () => {
    expect(screenSource).toContain("referralEarnSubtitle");
  });

  it("reads the live percentage rather than hardcoding one", () => {
    // One read for the whole offer: the percentage and the operator's own
    // sentences arrive together, so the card can never show a rate from one
    // moment beside wording from another. The percentage reaches the card only
    // through the admin bonus switch (#3101).
    expect(screenSource).toContain("useReferralProgramme");
    expect(screenSource).toContain("referralCashBonusPercent(programme)");
  });

  it("lays the operator's admin wording over the copy that ships here", () => {
    expect(screenSource).toContain("applyReferralCopyOverrides");
  });

  it("reads live quest tasks, so the points card follows the running quest", () => {
    expect(screenSource).toContain("useQuestTaskRows");
  });

  it("fills the numbers after translation, never before", () => {
    /*
     * Every reward line goes through tcLine, which fills `{placeholder}` after
     * the lookup so Thai and Vietnamese can put the number where their grammar
     * wants it — and skips the lookup entirely for a sentence an operator wrote,
     * which is already in the reader's language and could otherwise collide
     * with a catalogue entry written for something else.
     *
     * Passing `card.body.text` alone to tc() is the bug this pins: the values
     * would be dropped and "{percent}" would render literally.
     */
    expect(screenSource).toMatch(/tcLine\(card\.\w+(\.\w+)?\)/);
    expect(screenSource).not.toMatch(/tc\(card\.\w+\.text/);
  });
});

describe("referral screen > the FAQs answer the rules we actually run", () => {
  it("drops every answer that presupposes the deleted reward", () => {
    const questions = referralFaqItems().map((item) => item.question);
    expect(questions).not.toContain("Exclusions");
    expect(questions).not.toContain("Refunds, Cancellations, & no-shows");
    expect(questions).not.toContain("Other terms and conditions");
  });

  it("keeps the tracking answer, which was never about the reward", () => {
    expect(referralFaqItems().map((i) => i.question)).toContain(
      "Tracking Disclaimers",
    );
  });

  it("answers the two questions the new rules actually raise, while the bonus is promised (#3101)", () => {
    const questions = referralFaqItems({ cashBonus: true }).map((item) => item.question);
    expect(questions).toContain("When do I get paid?");
    expect(questions).toContain("How long does my friend have to shop?");
  });

  it("takes no required argument", () => {
    // #2586's optional `referralRules` only swaps the payout answer; #3101's
    // optional `cashBonus` is off when left out, so a forgotten argument
    // promises nothing.
    expect(referralFaqItems).toHaveLength(0);
  });
});

/**
 * #2598: "How long does my friend have to shop?" quotes the purchase ceiling and
 * the window, which are admin settings. The answer is a template filled in after
 * the catalogue lookup, so every language shows the live numbers and none shows
 * a raw placeholder.
 */
describe("referral FAQ > live ceiling and window", () => {
  // The answer describes the cash bonus too, so it shows only while that is promised (#3101).
  const windowItem = (options?: Parameters<typeof referralFaqItems>[0]) =>
    referralFaqItems({ cashBonus: true, ...options }).find((item) => item.question === REFERRAL_FRIEND_WINDOW_QUESTION);

  it("carries the shipped 90 days and 10 purchases when nothing live is known", () => {
    expect(windowItem()?.values).toEqual({ days: 90, limit: 10 });
  });

  it("carries the live numbers when the programme read has them", () => {
    expect(windowItem({ friendPurchaseLimit: 6, purchaseWindowDays: 45 })?.values).toEqual({ days: 45, limit: 6 });
  });

  it.each(["en", "th", "vi"] as const)("fills both numbers in %s, with no placeholder left", (locale) => {
    const item = windowItem({ friendPurchaseLimit: 6, purchaseWindowDays: 45 });
    const text = translateCopy(item?.answer ?? "", locale, item?.values);
    expect(text).toContain("45");
    expect(text).toContain("6");
    expect(text).not.toMatch(/[{}]/);
    if (locale !== "en") expect(text).not.toBe(translateCopy(item?.answer ?? "", "en", item?.values));
  });
});
