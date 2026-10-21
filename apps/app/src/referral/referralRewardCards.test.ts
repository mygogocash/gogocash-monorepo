import { describe, expect, it } from "vitest";

import {
  buildReferralRewardCards,
  referralEarnSubtitle,
  REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT,
  REFERRAL_PURCHASE_WINDOW_DAYS,
} from "@mobile/referral/referralRewardCards";
import { translateCopy } from "@mobile/i18n/messages";
import overlay from "@mobile/messages/mobile-overlay.th.json";

/**
 * The referral screen has two rewards to sell and they are not the same shape.
 *
 * Cash is always on: a share of the cashback the friend actually receives, paid
 * out of GoGoCash's own fee, on that friend's first ten approved purchases.
 * Quest points exist only while a referral quest is running, and split in half
 * when the task asks for a purchase as well as a sign-up.
 *
 * Every line is returned as English + values rather than an interpolated
 * string, because `tc()` looks a translation up BY the English text — baking a
 * number in produces a key no catalogue has, and the line silently renders in
 * English for every Thai reader.
 */

const referralTask = (over: Record<string, unknown> = {}) => ({
  taskType: "friend_referral" as const,
  pointsValue: 200,
  completionRule: "first_earning_conversion" as const,
  state: "in_progress",
  ...over,
});

const cards = (input: Parameters<typeof buildReferralRewardCards>[0]) =>
  buildReferralRewardCards(input);

const find = (
  list: ReturnType<typeof buildReferralRewardCards>,
  kind: "cash" | "points",
) => list.find((c) => c.kind === kind);

describe("referral reward cards > the cash card", () => {
  it("shows whenever the live percentage is payable", () => {
    const cash = find(cards({ bonusPercent: 10, questTasks: [] }), "cash");
    expect(cash).toBeDefined();
    expect(cash?.body.values).toMatchObject({ percent: 10 });
  });

  it("carries the percentage as a value, never baked into the English", () => {
    const cash = find(cards({ bonusPercent: 12, questTasks: [] }), "cash");
    // If "12" appeared in the text, the Thai lookup would miss and fall back.
    expect(cash?.body.text).not.toMatch(/12/);
    expect(cash?.body.text).toContain("{percent}");
  });

  it("names the ten-purchase ceiling the payout engine enforces", () => {
    const cash = find(cards({ bonusPercent: 10, questTasks: [] }), "cash");
    expect(REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT).toBe(10);
    expect(cash?.fine?.values).toMatchObject({
      limit: REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT,
    });
  });

  it("says the friend keeps their own cashback", () => {
    const cash = find(cards({ bonusPercent: 10, questTasks: [] }), "cash");
    // The promise, not one phrasing of it: the friend must be told, in the
    // sentence that quotes the inviter's share, that their own money is not
    // where that share comes from.
    expect(cash?.body.text).toMatch(/(cashback (is )?untouched|stays exactly the same)/i);
  });

  for (const bad of [null, 0, -5, 101, Number.NaN]) {
    it(`stays off rather than promising a broken ${String(bad)}%`, () => {
      expect(find(cards({ bonusPercent: bad, questTasks: [] }), "cash")).toBeUndefined();
    });
  }
});

describe("referral reward cards > the points card", () => {
  it("stays off when no referral quest is running", () => {
    const list = cards({ bonusPercent: 10, questTasks: [] });
    expect(find(list, "points")).toBeUndefined();
  });

  it("ignores quest tasks that are not referrals", () => {
    const list = cards({
      bonusPercent: 10,
      questTasks: [referralTask({ taskType: "brand_purchase" })],
    });
    expect(find(list, "points")).toBeUndefined();
  });

  it("appears with the live task's own points when one is running", () => {
    const points = find(
      cards({ bonusPercent: 10, questTasks: [referralTask()] }),
      "points",
    );
    expect(points?.title.values).toMatchObject({ points: 200 });
  });

  it("splits an account-plus-purchase task into its two halves", () => {
    const points = find(
      cards({ bonusPercent: 10, questTasks: [referralTask()] }),
      "points",
    );
    // Mirrors referralStageAwardPoints in the API: the joined half floors.
    expect(points?.body.values).toMatchObject({ joined: 100, purchased: 100 });
  });

  it("gives the odd point to the purchase half, exactly as the engine does", () => {
    const points = find(
      cards({ bonusPercent: 10, questTasks: [referralTask({ pointsValue: 201 })] }),
      "points",
    );
    expect(points?.body.values).toMatchObject({ joined: 100, purchased: 101 });
  });

  it("names the 90-day window only when a purchase is required", () => {
    const split = find(
      cards({ bonusPercent: 10, questTasks: [referralTask()] }),
      "points",
    );
    expect(REFERRAL_PURCHASE_WINDOW_DAYS).toBe(90);
    expect(split?.fine?.values).toMatchObject({
      days: REFERRAL_PURCHASE_WINDOW_DAYS,
    });
  });

  it("drops the window on an account-only task, which has no purchase to time", () => {
    const accountOnly = find(
      cards({
        bonusPercent: 10,
        questTasks: [referralTask({ completionRule: "account_created" })],
      }),
      "points",
    );
    expect(accountOnly).toBeDefined();
    expect(accountOnly?.fine).toBeNull();
    expect(accountOnly?.body.text).toMatch(/paid in full/i);
  });

  it("stays off for a task worth no points", () => {
    const list = cards({
      bonusPercent: 10,
      questTasks: [referralTask({ pointsValue: 0 })],
    });
    expect(find(list, "points")).toBeUndefined();
  });
});

describe("referral reward cards > order and subtitle", () => {
  it("puts cash first, because cash is the one that is always true", () => {
    const list = cards({ bonusPercent: 10, questTasks: [referralTask()] });
    expect(list.map((c) => c.kind)).toEqual(["cash", "points"]);
  });

  it("promises two ways to earn when both are live", () => {
    const list = cards({ bonusPercent: 10, questTasks: [referralTask()] });
    expect(referralEarnSubtitle(list)?.text).toBe(
      "Two ways to earn when a friend joins you.",
    );
  });

  it("promises only cash between quests", () => {
    const list = cards({ bonusPercent: 10, questTasks: [] });
    expect(referralEarnSubtitle(list)?.text).toBe(
      "Earn cash whenever a friend you invited shops.",
    );
  });

  it("promises only points when the percentage has not arrived yet", () => {
    // Reachable on any build where the quest rows resolve before the
    // authenticated percentage GET does, and permanently if that GET fails —
    // the hook swallows its errors and returns undefined.
    const list = cards({ bonusPercent: undefined, questTasks: [referralTask()] });
    expect(list.map((c) => c.kind)).toEqual(["points"]);
    expect(referralEarnSubtitle(list).text).toBe(
      "Earn quest points when a friend joins you.",
    );
  });

  it("still says something complete when neither reward is live", () => {
    // Never null: the screen's old fixed subtitle stopped mid-sentence at "For
    // each friend that you invite", which is the defect this work removes.
    const list = cards({ bonusPercent: null, questTasks: [] });
    expect(list).toEqual([]);
    expect(referralEarnSubtitle(list).text).toBe(
      "Share your link and invite your friends.",
    );
  });
});

describe("referral reward cards > every line reaches Thai and Vietnamese", () => {
  const everyLine = () => {
    const list = cards({ bonusPercent: 10, questTasks: [referralTask()] });
    const accountOnly = cards({
      bonusPercent: 10,
      questTasks: [referralTask({ completionRule: "account_created" })],
    });
    const lines = [...list, ...accountOnly].flatMap((c) =>
      [c.tag, c.title, c.body, c.fine].filter(Boolean),
    );
    const subtitles = [
      referralEarnSubtitle(list),
      referralEarnSubtitle(cards({ bonusPercent: 10, questTasks: [] })),
      referralEarnSubtitle(cards({ bonusPercent: null, questTasks: [referralTask()] })),
      referralEarnSubtitle(cards({ bonusPercent: null, questTasks: [] })),
    ];
    return [...lines, ...subtitles].map((l) => l!.text);
  };

  for (const locale of ["th", "vi"] as const) {
    it(`resolves every card line in ${locale}`, () => {
      const untranslated = [...new Set(everyLine())].filter(
        (text) => translateCopy(text, locale) === text,
      );
      expect(untranslated).toEqual([]);
    });
  }

  it("resolves each line to ITS OWN entry, not a stranger's", () => {
    // "Not English" is too weak a check. The lookup is by English value and the
    // web catalogue wins ties, so a line whose English already exists elsewhere
    // resolves to that entry's Thai — translated, confident, and about
    // something else entirely. "Always on" was exactly that: already a PDPA
    // badge. This pins each line to the Thai written for it.
    const overlayTh = overlay as Record<string, string>;
    const expected: ReadonlyArray<readonly [string, string]> = [
      ["Always earning", overlayTh.referralCardCashTag],
      ["Cash, every time they shop", overlayTh.referralCardCashTitle],
      ["Counts on their first {limit} approved purchases.", overlayTh.referralCardCashFine],
      ["This quest only", overlayTh.referralCardPointsTag],
      ["{points} points a friend", overlayTh.referralCardPointsTitle],
      ["Paid in full when they create an account.", overlayTh.referralCardPointsFull],
      ["They have {days} days from signing up to shop.", overlayTh.referralCardPointsWindow],
      ["Two ways to earn when a friend joins you.", overlayTh.referralEarnSubtitleBoth],
      ["Earn cash whenever a friend you invited shops.", overlayTh.referralEarnSubtitleCash],
      // The three that were left on the weak check, including both sentences
      // that carry a number — the ones where resolving to a stranger's entry
      // would also drop the {placeholder} and lose the figure entirely.
      [
        "When a friend you invited earns cashback, you get {percent}% of what they earned — as money in your wallet. Their own cashback is untouched; your share comes out of GoGoCash's fee.",
        overlayTh.referralCardCashBody,
      ],
      [
        "{joined} when they create an account, {purchased} more when their first cashback is approved.",
        overlayTh.referralCardPointsSplit,
      ],
      ["Earn quest points when a friend joins you.", overlayTh.referralEarnSubtitlePoints],
      ["Share your link and invite your friends.", overlayTh.referralEarnSubtitleNone],
    ];
    for (const [english, mine] of expected) {
      expect(mine, `no Thai written for "${english}"`).toBeTruthy();
      expect(translateCopy(english, "th"), english).toBe(mine);
    }
  });
});

/**
 * Design C, owner call 2026-09-10: each reward becomes a row led by its own
 * NUMBER, set large, because the number is the reason anyone shares. The
 * sentence beside it explains what the number is; the full rule opens on a tap.
 *
 * The number is split OUT of the copy rather than formatted inside it. A figure
 * baked into an English string is a key no catalogue has — `tc()` resolves by
 * the English text — so "15% of your friend's cashback" would render English to
 * every Thai reader, and the percentage is live data besides.
 */
describe("referral reward cards > the number that leads the row", () => {
  it("leads the cash row with the live percentage", () => {
    const cash = find(cards({ bonusPercent: 10, questTasks: [] }), "cash");
    expect(cash?.lead.value).toBe("10%");
  });

  it("follows the live percentage rather than a hardcoded 10", () => {
    const cash = find(cards({ bonusPercent: 12, questTasks: [] }), "cash");
    expect(cash?.lead.value).toBe("12%");
  });

  it("leads the points row with the task's own points", () => {
    const points = find(
      cards({ bonusPercent: 10, questTasks: [referralTask({ pointsValue: 200 })] }),
      "points",
    );
    expect(points?.lead.value).toBe("200");
  });

  it("keeps the number out of the sentence beside it", () => {
    const list = cards({ bonusPercent: 10, questTasks: [referralTask()] });
    for (const card of list) {
      expect(card.lead.label.text, card.kind).not.toMatch(/\d/);
    }
  });

  it("still carries the full explanation for when the row is opened", () => {
    const cash = find(cards({ bonusPercent: 10, questTasks: [] }), "cash");
    expect(cash?.body.text).toContain("{percent}");
    expect(cash?.fine?.values).toMatchObject({ limit: 10 });
  });

  it("writes both lead sentences in Thai and Vietnamese, each to its own entry", () => {
    const th = overlay as Record<string, string>;
    const expected: ReadonlyArray<readonly [string, string]> = [
      [
        "of your friend's cashback, every time they shop",
        th.referralLeadCashLabel,
      ],
      // #2819: referral points are capped per inviter now, so "every friend"
      // over-promised. Thai and Vietnamese already read "per friend" and keep
      // their reviewed text under the same key.
      ["quest points per friend who joins", th.referralLeadPointsLabel],
    ];
    for (const [english, mine] of expected) {
      expect(mine, `no Thai written for "${english}"`).toBeTruthy();
      expect(translateCopy(english, "th"), english).toBe(mine);
      expect(translateCopy(english, "vi")).not.toBe(english);
    }
  });
});

/**
 * The wording rule, owner's call 2026-09-10, and the reason it is a test.
 *
 * The bonus may only be quoted as a share of the friend's CASHBACK. Not a share
 * of what the shop pays us — no member ever sees that figure. And never a share
 * of what the friend SPENT: against the amount paid the bonus is
 * `percent x the brand's own rate`, a different number at every store, so there
 * is no single honest figure to print. On a low-rate brand a published "15% of
 * your spending" would promise more than the brand ever paid us.
 *
 * A rewrite that reaches for either phrasing reads perfectly well, which is
 * exactly why prose review misses it. This fails instead.
 */
describe("referral reward cards > the bonus is quoted against the friend's cashback", () => {
  const cash = find(cards({ bonusPercent: 15, questTasks: [] }), "cash");
  const sentences = [cash?.lead.label.text ?? "", cash?.body.text ?? ""];

  it("says whose cashback the share comes out of", () => {
    for (const line of sentences) {
      expect(line.toLowerCase()).toMatch(/cashback|they earned/);
    }
  });

  it("never quotes it against what the shop pays us", () => {
    for (const line of sentences) {
      expect(line.toLowerCase(), line).not.toMatch(/shop (pays|paid)/);
    }
  });

  it("never quotes it against what the friend spent", () => {
    // "15% of your friend's spending" over-promises on every low-rate brand.
    for (const line of sentences) {
      expect(line.toLowerCase(), line).not.toMatch(/spen[dt]|purchase amount|order/);
    }
  });

  it("promises the friend loses nothing, since the share is ours to give", () => {
    expect(cash?.body.text.toLowerCase()).toMatch(/untouched|stays|same/);
  });
});

/**
 * #2598: the ceiling and the window are admin settings, so the cards quote the
 * values the engine runs on and fall back to the shipped numbers only when the
 * API has not said.
 */
describe("referral reward cards > live ceiling and window", () => {
  it("quotes the live purchase ceiling on the cash card", () => {
    const cash = find(cards({ bonusPercent: 10, friendPurchaseLimit: 6, questTasks: [] }), "cash");
    expect(cash?.fine?.values).toMatchObject({ limit: 6 });
  });

  it("quotes the live window on the points card", () => {
    const points = find(cards({ bonusPercent: 10, purchaseWindowDays: 45, questTasks: [referralTask()] }), "points");
    expect(points?.fine?.values).toMatchObject({ days: 45 });
  });

  it("quotes the live window on a v2 points card", () => {
    const points = find(
      cards({ bonusPercent: 10, purchaseWindowDays: 30, questTasks: [referralTask({ referralRules: "v2" })] }),
      "points",
    );
    expect(points?.fine?.values).toMatchObject({ days: 30 });
  });

  it("keeps the shipped numbers when the API has not sent them", () => {
    const list = cards({ bonusPercent: 10, questTasks: [referralTask()] });
    expect(find(list, "cash")?.fine?.values).toMatchObject({ limit: REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT });
    expect(find(list, "points")?.fine?.values).toMatchObject({ days: REFERRAL_PURCHASE_WINDOW_DAYS });
  });
});
