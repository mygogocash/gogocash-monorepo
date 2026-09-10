import { describe, expect, it } from "vitest";

import {
  applyReferralCopyOverrides,
  pickReferralOverrideLocale,
  type ReferralCopyOverridePayload,
} from "@mobile/referral/referralRewardOverrides";
import {
  buildReferralRewardCards,
  type ReferralRewardCard,
} from "@mobile/referral/referralRewardCards";

/**
 * An operator can now write the sentences on this card. What arrives from the
 * API is an OVERRIDE — one line, in one language — and everything it does not
 * mention keeps the copy that ships with the app.
 *
 * The overrides arrive already resolved per locale, so they must NOT go through
 * `tc()`. `tc()` looks a translation up BY its English text, and an operator's
 * new sentence is a key no catalogue has: passing it through would render the
 * English they typed to every reader, silently, and only after they edited it.
 */

const cards = (): readonly ReferralRewardCard[] =>
  buildReferralRewardCards({ bonusPercent: 15, questTasks: [] });

const cash = (list: readonly ReferralRewardCard[]) =>
  list.find((c) => c.kind === "cash");

const payload = (
  over: Partial<ReferralCopyOverridePayload> = {},
): ReferralCopyOverridePayload => ({
  en: { lead: "of the cashback your friend receives" },
  th: { lead: "ของเงินคืนที่เพื่อนได้รับ" },
  ...over,
});

describe("referral card overrides > nothing set", () => {
  it("leaves the shipped card exactly as it is", () => {
    const before = cards();
    const after = applyReferralCopyOverrides(before, { en: {}, th: {} }, "en");
    expect(after).toEqual(before);
  });

  it("survives a payload the API never sent", () => {
    // The fetch fails, the member is offline, the endpoint is not deployed yet.
    // None of those may blank the card.
    const before = cards();
    expect(applyReferralCopyOverrides(before, undefined, "en")).toEqual(before);
    expect(applyReferralCopyOverrides(before, null, "th")).toEqual(before);
  });
});

describe("referral card overrides > one line replaced", () => {
  it("takes the operator's sentence for the line they wrote", () => {
    const after = applyReferralCopyOverrides(cards(), payload(), "en");
    expect(cash(after)?.lead.label.text).toBe(
      "of the cashback your friend receives",
    );
  });

  it("keeps the shipped sentence for every line they did not", () => {
    const after = applyReferralCopyOverrides(cards(), payload(), "en");
    expect(cash(after)?.body.text).toBe(cash(cards())?.body.text);
    expect(cash(after)?.tag.text).toBe(cash(cards())?.tag.text);
  });

  it("gives a Thai reader the Thai they wrote, not the English", () => {
    const after = applyReferralCopyOverrides(cards(), payload(), "th");
    expect(cash(after)?.lead.label.text).toBe("ของเงินคืนที่เพื่อนได้รับ");
  });

  it("leaves the points row alone — an operator cannot edit it", () => {
    const list = buildReferralRewardCards({
      bonusPercent: 15,
      questTasks: [
        { taskType: "friend_referral", pointsValue: 200, completionRule: null },
      ],
    });
    const after = applyReferralCopyOverrides(list, payload(), "en");
    const points = after.find((c) => c.kind === "points");
    expect(points).toEqual(list.find((c) => c.kind === "points"));
  });
});

describe("referral card overrides > the numbers still come from the engine", () => {
  it("keeps the values beside an overridden body so {percent} is still filled", () => {
    const after = applyReferralCopyOverrides(
      cards(),
      {
        en: { body: "Your friend earns cashback; you get {percent}% of it." },
        th: { body: "เพื่อนได้เงินคืน คุณได้ {percent}% ของยอดนั้น" },
      },
      "en",
    );
    expect(cash(after)?.body.text).toContain("{percent}");
    expect(cash(after)?.body.values).toMatchObject({ percent: 15 });
  });

  it("keeps the limit beside an overridden fine print", () => {
    const after = applyReferralCopyOverrides(
      cards(),
      {
        en: { fine: "Only their first {limit} approved orders count." },
        th: { fine: "นับเฉพาะ {limit} รายการแรก" },
      },
      "en",
    );
    expect(cash(after)?.fine?.values).toMatchObject({ limit: 10 });
  });

  it("leads the row with the live percentage, whatever the words say", () => {
    const after = applyReferralCopyOverrides(cards(), payload(), "en");
    expect(cash(after)?.lead.value).toBe("15%");
  });
});

describe("referral card overrides > which language an override is read in", () => {
  it("reads Thai for a Thai member", () => {
    expect(pickReferralOverrideLocale("th")).toBe("th");
  });

  it("reads English for an English member", () => {
    expect(pickReferralOverrideLocale("en")).toBe("en");
  });

  it("gives Vietnamese the English override rather than the shipped Vietnamese", () => {
    /*
     * Vietnamese has no editable field — the owner scoped this to English and
     * Thai on 2026-09-10. Falling back to the app's own Vietnamese would leave
     * a Vietnamese reader on the PREVIOUS offer while everyone else reads the
     * new one: two live promises at once. One promise in the wrong language is
     * the lesser failure, and it is visible.
     */
    expect(pickReferralOverrideLocale("vi")).toBe("en");
  });

  it("treats a region tag as its language, so th-TH is still Thai", () => {
    expect(pickReferralOverrideLocale("th-TH")).toBe("th");
  });

  it("falls back to English for a language nobody wrote", () => {
    expect(pickReferralOverrideLocale("ja")).toBe("en");
  });
});
