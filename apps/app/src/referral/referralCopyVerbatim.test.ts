import { describe, expect, it } from "vitest";

import { formatCopyValues, translateCopy } from "@mobile/i18n/messages";
import { applyReferralCopyOverrides } from "@mobile/referral/referralRewardOverrides";
import { buildReferralRewardCards } from "@mobile/referral/referralRewardCards";

/**
 * An operator's sentence must reach the screen without passing through the
 * translation lookup.
 *
 * `tc()` resolves a translation BY its English text. An operator's new sentence
 * is a key no catalogue holds, so the lookup usually falls through harmlessly —
 * but "usually" is not a standard for a promise about money. If the English
 * they typed happens to match an entry written for something else, that
 * entry's translation is what a member reads: confident, fluent, and about a
 * different subject entirely.
 *
 * So an overridden line is marked, and the screen fills its numbers without
 * looking anything up.
 */

const cash = (payload: Parameters<typeof applyReferralCopyOverrides>[1]) =>
  applyReferralCopyOverrides(
    buildReferralRewardCards({ bonusPercent: 15, questTasks: [] }),
    payload,
    "en",
  ).find((c) => c.kind === "cash");

describe("referral copy > an overridden line is marked as the operator's own", () => {
  it("marks the line the operator wrote", () => {
    const card = cash({ en: { lead: "of the cashback they receive" }, th: { lead: "ของเงินคืน" } });
    expect(card?.lead.label.verbatim).toBe(true);
  });

  it("leaves the shipped lines unmarked, so they still get translated", () => {
    const card = cash({ en: { lead: "of the cashback they receive" }, th: { lead: "ของเงินคืน" } });
    expect(card?.body.verbatim).toBeUndefined();
    expect(card?.tag.verbatim).toBeUndefined();
  });

  it("marks nothing when there is no override at all", () => {
    const card = cash({ en: {}, th: {} });
    expect(card?.lead.label.verbatim).toBeUndefined();
  });
});

describe("referral copy > the danger the mark exists to stop", () => {
  it("shows what the lookup would do to a sentence that collides", () => {
    /*
     * Not hypothetical. "Referral code" is real English in this app's
     * catalogue; an operator typing a phrase that already exists elsewhere gets
     * that entry's Thai. This test states the behaviour the mark bypasses.
     */
    const collides = "Share your referral link";
    expect(translateCopy(collides, "th")).not.toBe(collides);
  });

  it("fills the numbers without any lookup", () => {
    expect(
      formatCopyValues("you get {percent}% of it", { percent: 15 }),
    ).toBe("you get 15% of it");
  });

  it("leaves a token nobody supplied alone rather than printing undefined", () => {
    expect(formatCopyValues("first {limit} orders", {})).toBe(
      "first {limit} orders",
    );
  });
});
