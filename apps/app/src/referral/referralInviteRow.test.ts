import { describe, expect, it } from "vitest";

import {
  formatReferralEarned,
  REFERRAL_INVITE_DOTS_MAX,
  referralFriendTally,
  referralInviteProgress,
} from "@mobile/referral/referralInviteRow";
import { REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT } from "@mobile/referral/referralRewardCards";
import { translateCopy } from "@mobile/i18n/messages";
import overlay from "@mobile/messages/mobile-overlay.th.json";

/**
 * One invitation is two stages: the friend made an account, then the friend
 * started buying. The second stage is also a counter — the cash bonus pays on
 * their first ten approved purchases and nothing after that — so the row draws
 * ten dots and fills one per purchase that paid.
 *
 * Quest points are deliberately absent. They are a separate system, they are
 * not what this screen is about, and the owner removed them from this row.
 */

const row = (over: Partial<Parameters<typeof referralInviteProgress>[0]> = {}) => ({
  category: "shop" as const,
  bonusConversionCount: 3,
  ...over,
});

describe("referral invite row > the ten dots", () => {
  it("draws no dots at all for a friend who has not shopped", () => {
    // The owner's call: an empty line of ten reads as a target they are failing
    // to hit, and a friend who joined has done nothing wrong.
    const progress = referralInviteProgress(row({ category: "account" }));
    expect(progress.dots).toBeNull();
    expect(progress.label.text).toBe("Not shopped");
  });

  it("fills one dot per purchase that paid the inviter", () => {
    const progress = referralInviteProgress(row({ bonusConversionCount: 3 }));
    expect(progress.dots).toEqual({ filled: 3, total: 10 });
  });

  it("counts up to the ceiling the payout engine actually enforces", () => {
    expect(REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT).toBe(10);
    expect(referralInviteProgress(row({ bonusConversionCount: 9 })).dots).toEqual({
      filled: 9,
      total: REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT,
    });
  });

  it("says Completed instead of a count once all ten are used", () => {
    const progress = referralInviteProgress(row({ bonusConversionCount: 10 }));
    expect(progress.dots).toEqual({ filled: 10, total: 10 });
    expect(progress.label.text).toBe("Completed");
    expect(progress.label.values).toBeUndefined();
  });

  it("never draws more than ten dots, whatever the server sends", () => {
    const progress = referralInviteProgress(row({ bonusConversionCount: 14 }));
    expect(progress.dots).toEqual({ filled: 10, total: 10 });
    expect(progress.label.text).toBe("Completed");
  });

  it("shows an empty ten for a friend who shopped but earned nothing", () => {
    /*
     * Real and not covered by the drawing: their eleventh purchase onwards pays
     * nothing, and a purchase made while the bonus was switched off pays
     * nothing either. They HAVE shopped, so the "Not shopped" pill would be a
     * lie — an honest "0 of 10" says this friend shops without earning.
     */
    const progress = referralInviteProgress(row({ bonusConversionCount: 0 }));
    expect(progress.dots).toEqual({ filled: 0, total: 10 });
    expect(progress.label.values).toMatchObject({ count: 0, limit: 10 });
  });
});

describe("referral invite row > the count is a template, never baked English", () => {
  it("carries the numbers as values so the lookup still finds Thai", () => {
    // tc() resolves a translation BY the English text. "3 of 10" is a key no
    // catalogue has, so baking the number in renders English to every Thai
    // reader — silently, and only for members who have invited someone.
    const progress = referralInviteProgress(row({ bonusConversionCount: 3 }));
    expect(progress.label.text).not.toMatch(/\d/);
    expect(progress.label.text).toContain("{count}");
    expect(progress.label.values).toMatchObject({ count: 3, limit: 10 });
  });
});

describe("referral invite row > the money", () => {
  it("writes the amount the way every other screen writes it", () => {
    // The wallet prints "120.00 THB". A ฿ symbol here would be a second
    // convention for the same thing, two taps apart.
    expect(formatReferralEarned(120, "THB")).toBe("120.00 THB");
  });

  it("keeps two decimals so a bonus of 4.5 does not read as 4.5 baht 50 satang", () => {
    expect(formatReferralEarned(4.5, "THB")).toBe("4.50 THB");
  });

  it("groups thousands", () => {
    expect(formatReferralEarned(1380.4, "THB")).toBe("1,380.40 THB");
  });

  it("shows a real zero rather than a blank for a friend who earned nothing", () => {
    expect(formatReferralEarned(0, "THB")).toBe("0.00 THB");
  });

  it("drops the currency rather than printing undefined when none is known", () => {
    // No bonus has ever been paid, so there is no currency to read off one.
    expect(formatReferralEarned(0, "")).toBe("0.00");
  });

  it("never renders NaN next to a member's money", () => {
    expect(formatReferralEarned(Number.NaN, "THB")).toBe("0.00 THB");
  });
});

describe("referral invite row > every line reaches Thai and Vietnamese", () => {
  const lines = [
    referralInviteProgress(row({ category: "account" })).label.text,
    referralInviteProgress(row({ bonusConversionCount: 3 })).label.text,
    referralInviteProgress(row({ bonusConversionCount: 10 })).label.text,
    "Joined {date}",
    "earned",
  ];

  for (const locale of ["th", "vi"] as const) {
    it(`resolves every row line in ${locale}`, () => {
      const untranslated = lines.filter(
        (text) => translateCopy(text, locale) === text,
      );
      expect(untranslated).toEqual([]);
    });
  }

  it("resolves each line to ITS OWN entry, not a stranger's", () => {
    // "Not equal to English" is too weak: the lookup is by English value and the
    // web catalogue wins ties, so a line whose English already exists elsewhere
    // resolves to that entry's Thai — translated, confident, and about
    // something else. This pins each line to the Thai written for it.
    const th = overlay as Record<string, string>;
    const expected: ReadonlyArray<readonly [string, string]> = [
      ["Not shopped", th.referralInviteNotShopped],
      ["{count} of {limit}", th.referralInviteCount],
      ["Completed", th.referralInviteCompleted],
      ["Joined {date}", th.referralInviteJoined],
      ["earned", th.referralInviteEarned],
    ];
    for (const [english, mine] of expected) {
      expect(mine, `no Thai written for "${english}"`).toBeTruthy();
      expect(translateCopy(english, "th"), english).toBe(mine);
    }
  });
});

/**
 * The two numbers above the list (owner's call, 2026-09-18: invited friends and
 * shopped friends, and nothing about link opens). Both are counts of rows the
 * member can already see, which is what makes them safe to show — no new
 * tracking, no strangers, nothing a friend did not do with an account.
 */
describe("referral friend tally > the summary above the list", () => {
  const joined = { category: "account" as const, bonusConversionCount: 0 };
  const shopped = { category: "shop" as const, bonusConversionCount: 3 };

  it("given nobody yet > then both counts are zero", () => {
    expect(referralFriendTally([])).toEqual({ invited: 0, shopped: 0 });
  });

  it("given friends who only joined > then none of them counts as shopped", () => {
    expect(referralFriendTally([joined, joined])).toEqual({ invited: 2, shopped: 0 });
  });

  it("given a mix > then invited is everyone and shopped is the shoppers", () => {
    expect(referralFriendTally([joined, shopped, joined, shopped])).toEqual({
      invited: 4,
      shopped: 2,
    });
  });

  it("given a friend who shops but earns nothing > then they still count as shopped", () => {
    // Past their tenth purchase, or shopping while the bonus was off. The row
    // already refuses to call that "Not shopped", and neither does this.
    const shopsButEarnsNothing = { category: "shop" as const, bonusConversionCount: 0 };
    expect(referralFriendTally([shopsButEarnsNothing])).toEqual({ invited: 1, shopped: 1 });
  });
});

/**
 * #2598: the dots count the live ceiling, not a copy of it. Past
 * REFERRAL_INVITE_DOTS_MAX a row of dots no longer fits a phone, so the row
 * says the count in words instead.
 */
describe("referral invite row > the live ceiling", () => {
  it("draws one dot per purchase the live ceiling pays", () => {
    const progress = referralInviteProgress(row({ bonusConversionCount: 2 }), 6);
    expect(progress.dots).toEqual({ filled: 2, total: 6 });
    expect(progress.label.values).toMatchObject({ count: 2, limit: 6 });
  });

  it("completes at the live ceiling", () => {
    expect(referralInviteProgress(row({ bonusConversionCount: 6 }), 6).label.text).toBe("Completed");
  });

  it("keeps the shipped ceiling when none is given", () => {
    expect(referralInviteProgress(row({ bonusConversionCount: 3 })).dots?.total).toBe(REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT);
  });

  it("says the count in words when the ceiling is too long to draw as dots", () => {
    const limit = REFERRAL_INVITE_DOTS_MAX + 1;
    const progress = referralInviteProgress(row({ bonusConversionCount: 4 }), limit);
    expect(progress.dots).toBeNull();
    expect(progress.label).toEqual({ text: "{count} of {limit}", values: { count: 4, limit } });
  });

  it("says Completed without dots past the drawable ceiling", () => {
    const limit = REFERRAL_INVITE_DOTS_MAX + 5;
    const progress = referralInviteProgress(row({ bonusConversionCount: limit }), limit);
    expect(progress.dots).toBeNull();
    expect(progress.label.text).toBe("Completed");
  });
});
