import type { CopyValues } from "@mobile/i18n/messages";

/**
 * The two rewards the referral screen has to sell, and the rules for when each
 * one is true.
 *
 * CASH shows only while the admin "Referral bonus" switch is on (#3101): the
 * caller passes the percentage through `referralCashBonusPercent`, which is
 * null while the switch is off or unknown, and a null percentage drops the
 * card. The brand pays, the friend keeps their usual share, and the inviter's
 * cut comes out of GoGoCash's own fee — so the friend is never worse off for
 * having been invited. It stops after that friend's tenth approved purchase.
 *
 * QUEST POINTS exist only while a referral quest is running. When the task asks
 * for a purchase as well as a sign-up the points arrive in two halves, and the
 * friend has a window to make that purchase.
 *
 * Every line is returned as English text plus values rather than an already
 * interpolated string. `tc()` resolves a translation BY the English text, so
 * "200 points a friend" is a key no catalogue holds and would silently render
 * in English for every Thai reader; "{points} points a friend" is a key that
 * exists, and `formatCopyValues` puts the number in after the lookup — where the
 * translator, not us, decides where it lands.
 */

/**
 * The shipped defaults for the purchase ceiling and the friend's window. Both
 * are admin settings the engine pays on (#2598), and `GET
 * /point/referral-programme` sends the live values; these numbers are used only
 * until that answer arrives, or when it carries none. They match the API's
 * `REFERRAL_REWARD_DEFAULTS` in point/referral-reward-settings.ts.
 */
export const REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT = 10;
export const REFERRAL_PURCHASE_WINDOW_DAYS = 90;

export type ReferralCopyLine = {
  text: string;
  values?: CopyValues;
  /**
   * Set only on a sentence an operator wrote in the admin Referral programme
   * page. It arrives already in the reader's language, so the screen fills its
   * numbers and renders it — no catalogue lookup, which would search for the
   * English they typed and could find an entry written for something else.
   */
  verbatim?: true;
};

/**
 * The number that leads a reward row, and the sentence that explains it.
 *
 * Split apart on purpose. `tc()` resolves a translation BY its English text, so
 * a figure baked into the string is a key no catalogue has — "15% of your
 * friend's cashback" would render English to every Thai reader. The percentage
 * is live data besides, read off the fee singleton.
 */
export type ReferralRewardLead = {
  /** Already formatted for display, e.g. "10%" or "200". Not translated. */
  value: string;
  /** Reads as a continuation of the number sitting before it. */
  label: ReferralCopyLine;
};

export type ReferralRewardCard = {
  kind: "cash" | "points";
  tag: ReferralCopyLine;
  /** What the row shows at rest: the number, and what it is. */
  lead: ReferralRewardLead;
  title: ReferralCopyLine;
  body: ReferralCopyLine;
  /** Null when the card has no qualifying rule to state. */
  fine: ReferralCopyLine | null;
};

export type ReferralQuestTaskInput = {
  taskType: string;
  pointsValue?: number;
  completionRule?: "account_created" | "first_earning_conversion" | null;
  state?: string;
  /** #2586 — present only while the server runs the approved rules. */
  referralRules?: "v2";
  maxReferrals?: number;
};

/** Payable range, matching `buildReferralCardCopy` — never advertise a 0%. */
export function payablePercent(percent: number | null | undefined): number | null {
  return typeof percent === "number" &&
    Number.isFinite(percent) &&
    percent > 0 &&
    percent <= 100
    ? percent
    : null;
}

/**
 * The live referral task, if a quest is running one worth points.
 *
 * Deliberately not filtered by the member's own progress state: a task they
 * have already completed for one friend still describes what the next friend
 * is worth. A quest that has ended is absent from these rows entirely.
 */
function liveReferralTask(
  tasks: readonly ReferralQuestTaskInput[],
): ReferralQuestTaskInput | null {
  return (
    tasks.find(
      (t) =>
        t.taskType === "friend_referral" &&
        typeof t.pointsValue === "number" &&
        Number.isFinite(t.pointsValue) &&
        t.pointsValue > 0,
    ) ?? null
  );
}

/**
 * #2586 — the referral rules the server says it runs, read off the same live
 * referral task the points card is built from, so the FAQ and the card can
 * never describe different rules. Null means the v1 copy.
 */
export function liveReferralRules(
  tasks: readonly ReferralQuestTaskInput[],
): "v2" | null {
  return liveReferralTask(tasks)?.referralRules === "v2" ? "v2" : null;
}

/**
 * How the engine splits a two-stage task: the sign-up half floors, so an odd
 * total gives the extra point to the purchase. Mirrors
 * `referralStageAwardPoints` in the API.
 */
function splitPoints(points: number): { joined: number; purchased: number } {
  const joined = Math.floor(points / 2);
  return { joined, purchased: points - joined };
}

function cashCard(percent: number, limit: number): ReferralRewardCard {
  return {
    kind: "cash",
    // Not "Always on": the web catalogue already maps that exact English to a
    // PDPA badge, and the lookup is by English value — this tag would have
    // silently rendered that badge's Thai instead of its own.
    tag: { text: "Always earning" },
    /*
     * "of their cashback", never "of what the shop pays" and never a share of
     * what the friend SPENT.
     *
     * The bonus used to be a percentage of the brand's raw payout, which no
     * member ever sees. Against what a member CAN see it is `0.1 x the brand's
     * rate` of the amount they paid — a different number at every store, so no
     * single honest figure could be printed. As a share of the friend's cashback
     * it is constant, which is why both the copy and the engine now use it.
     */
    lead: {
      value: `${percent}%`,
      label: { text: "of your friend's cashback, every time they shop" },
    },
    title: { text: "Cash, every time they shop" },
    body: {
      text: "When a friend you invited earns cashback, you get {percent}% of what they earned — as money in your wallet. Their own cashback is untouched; your share comes out of GoGoCash's fee.",
      values: { percent },
    },
    fine: {
      text: "Counts on their first {limit} approved purchases.",
      values: { limit },
    },
  };
}

/**
 * #2586 — the points card under the rules the owner approved on 2026-09-29.
 * The join half waits for the friend's verified phone, and at most
 * `maxReferrals` friends count per quest. Quest points only: nothing here
 * promises cash.
 */
function pointsCardV2(task: ReferralQuestTaskInput, days: number): ReferralRewardCard {
  const points = task.pointsValue as number;
  const isSplit = task.completionRule === "first_earning_conversion";
  const { joined, purchased } = splitPoints(points);
  const max = task.maxReferrals;
  const fine: ReferralCopyLine | null = isSplit
    ? max
      ? {
          text: "Up to {max} friends count in this quest. They have {days} days from signing up to shop.",
          values: { max, days },
        }
      : {
          text: "They have {days} days from signing up to shop.",
          values: { days },
        }
    : max
      ? { text: "Up to {max} friends count in this quest.", values: { max } }
      : null;
  return {
    kind: "points",
    tag: { text: "This quest only" },
    lead: {
      value: `${points}`,
      label: { text: "quest points per friend who joins" },
    },
    title: { text: "{points} points a friend", values: { points } },
    body: isSplit
      ? {
          text: "{joined} when they join and verify their phone, {purchased} more when their first cashback is approved.",
          values: { joined, purchased },
        }
      : { text: "Paid in full when they join and verify their phone." },
    fine,
  };
}

function pointsCard(task: ReferralQuestTaskInput, days: number): ReferralRewardCard {
  if (task.referralRules === "v2") return pointsCardV2(task, days);
  const points = task.pointsValue as number;
  const isSplit = task.completionRule === "first_earning_conversion";
  const { joined, purchased } = splitPoints(points);
  return {
    kind: "points",
    tag: { text: "This quest only" },
    lead: {
      value: `${points}`,
      label: { text: "quest points per friend who joins" },
    },
    title: { text: "{points} points a friend", values: { points } },
    body: isSplit
      ? {
          text: "{joined} when they create an account, {purchased} more when their first cashback is approved.",
          values: { joined, purchased },
        }
      : { text: "Paid in full when they create an account." },
    // An account-only task has no purchase to time, so it has no window.
    fine: isSplit
      ? {
          text: "They have {days} days from signing up to shop.",
          values: { days },
        }
      : null,
  };
}

export function buildReferralRewardCards(input: {
  bonusPercent: number | null | undefined;
  /** The live purchase ceiling; the shipped default when absent. */
  friendPurchaseLimit?: number | null;
  /** The live window for a newly referred friend; the shipped default when absent. */
  purchaseWindowDays?: number | null;
  questTasks: readonly ReferralQuestTaskInput[];
}): readonly ReferralRewardCard[] {
  const cards: ReferralRewardCard[] = [];
  const limit = input.friendPurchaseLimit ?? REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT;
  const days = input.purchaseWindowDays ?? REFERRAL_PURCHASE_WINDOW_DAYS;
  // Cash first, whenever the caller says it may be promised.
  const percent = payablePercent(input.bonusPercent);
  if (percent !== null) cards.push(cashCard(percent, limit));
  const task = liveReferralTask(input.questTasks);
  if (task) cards.push(pointsCard(task, days));
  return cards;
}

/**
 * The band subtitle, matched to whatever the cards below it actually promise.
 *
 * Never null. The screen's old fixed subtitle — "For each friend that you
 * invite" — stopped mid-sentence because the line that finished it was the ฿20
 * pill, and falling back to it while the rewards are still loading (or when the
 * percent fetch has failed) reproduces the exact defect this work exists to
 * remove. The no-rewards line is a complete sentence that promises nothing.
 */
export function referralEarnSubtitle(
  cards: readonly ReferralRewardCard[],
): ReferralCopyLine {
  const hasCash = cards.some((c) => c.kind === "cash");
  const hasPoints = cards.some((c) => c.kind === "points");
  if (hasCash && hasPoints) {
    return { text: "Two ways to earn when a friend joins you." };
  }
  if (hasCash) return { text: "Earn cash whenever a friend you invited shops." };
  if (hasPoints) return { text: "Earn quest points when a friend joins you." };
  return { text: "Share your link and invite your friends." };
}

/**
 * What the cards look like in fixtures mode.
 *
 * Fixtures mode is how this screen gets reviewed without a backend, and neither
 * input reaches it there: the percentage comes from an authenticated GET, and
 * the quest rows come from a quest the fixture set does not run. Without this
 * the reviewer sees the empty state and cannot judge the thing being changed.
 *
 * A split task at 200 points, at the 15% the fee page ships with — the shape a
 * live campaign actually has. The percentage has to track
 * REFERRAL_BONUS_DEFAULT_PERCENT: a reviewer judging this screen is judging the
 * promise, and a fixture quoting a rate the engine no longer pays sends them to
 * approve a sentence nobody will ever be shown.
 */
export const FIXTURE_REFERRAL_REWARD_INPUT = {
  bonusPercent: 15,
  questTasks: [
    {
      taskType: "friend_referral",
      pointsValue: 200,
      completionRule: "first_earning_conversion",
    },
  ],
} as const satisfies {
  bonusPercent: number;
  questTasks: readonly ReferralQuestTaskInput[];
};
