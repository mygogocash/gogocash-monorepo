/**
 * When a quest's winner list may be read as an answer rather than a guess.
 *
 * The leaderboard has always been readable at any moment, which quietly makes
 * every reading look equally final. It is not. A quest's points keep moving
 * after its end date, because a purchase made on the last day can be approved
 * days later and still counts. Announcing between those two moments names the
 * wrong person, and nothing said afterwards unnames them.
 *
 * So the list is a door, and the door has an hour. Everything here is derived
 * from dates the quest already stores — there is no new field, and no switch
 * for an operator to remember to flip:
 *
 * - `reward_status` is the server saying the money moved. Once it has, the
 *   list stays open forever: it is the record of what was paid, and hiding it
 *   again would hide the evidence.
 * - `reward_distribution_scheduled_at` is the server's own answer to "when".
 *   It wins over any arithmetic here, because the screen must never promise an
 *   earlier moment than the system that actually pays.
 * - Otherwise the settling window is `end_date + reward_distribution_delay_days`,
 *   the same delay the rewards editor writes. Zero is a legitimate answer: an
 *   operator who chose campaign-end distribution asked for exactly that.
 *
 * `open` gates the winners' EMAIL ADDRESSES and the copy buttons, not the
 * screen. Names and points stay visible while a quest runs, because watching a
 * race is useful; taking a contact list out of it is what has to wait.
 *
 * A quest whose end date cannot be read reports `not_started` and stays shut.
 * That is the one honest answer: failing open would print real addresses for a
 * round we cannot place in time, and the wording says so rather than pretending
 * the round is merely early.
 */

/**
 * The default settling window, and the rewards editor's default delay.
 *
 * That is the existing month-end rhythm, not a round number: a quest closes on
 * the last of the month, late-approved conversions keep landing against it for
 * seven more days, and the rank-payout cron fires on the 7th. Defaulting to 0
 * would pay from standings still taking arrivals — and, here, would open the
 * winner list the instant the quest ended, the exact mistake this module
 * exists to stop. An existing quest keeps whatever it was saved with.
 */
export const DEFAULT_REWARD_DELAY_DAYS = 7;

const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * 09:00 Asia/Bangkok (02:00 UTC) on the Bangkok calendar day `days` after the
 * day the quest ended (#3370). Gives operators 3 hours to review the settled
 * winner list before the noon announcement.
 */
function bangkokMorningSettleAt(endMs: number, days: number): number {
  const endBangkok = new Date(endMs - 1 + BANGKOK_UTC_OFFSET_MS);
  return Date.UTC(
    endBangkok.getUTCFullYear(),
    endBangkok.getUTCMonth(),
    endBangkok.getUTCDate() + days,
    2,
    0,
    0,
    0,
  );
}

export type QuestWinnerGateState =
  "not_started" | "running" | "settling" | "final" | "paid";

export type QuestWinnerGateInput = {
  startDate: Date | string;
  endDate: Date | string;
  rewardDistributionDelayDays?: number;
  rewardDistributionScheduledAt?: Date | string | null;
  rewardStatus?: boolean;
  /**
   * Whether this quest ran an "account + purchase" friend referral task.
   * Those pay their second half when the friend's cashback is approved, which
   * can be months after the quest closed — and late referral points are
   * allowed to join a closed quest's score. So the board can still move after
   * this gate opens, and whoever announces the winners should know that.
   */
  hasReferralPurchaseTask?: boolean;
  now?: Date;
};

export type QuestWinnerGate = {
  state: QuestWinnerGateState;
  /** Whether winner contact details may be shown and copied. */
  open: boolean;
  /** When the gate opens. Null once it already has, or when it never will. */
  opensAt: Date | null;
  /** One line, in the operator's words, stating where the round stands. */
  title: string;
  /** What that means for announcing, and why. */
  body: string;
};

function instantOf(value: Date | string | null | undefined): number | null {
  if (value == null) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

/**
 * Whether a quest runs an "account + purchase" referral task — the one whose
 * second half can land after the quest closes. Tolerates a partly-typed quest
 * because these rows come from `.lean()` reads that do no casting.
 */
export function questHasReferralPurchaseTask(
  quest: { tasks?: readonly unknown[] } | null | undefined,
): boolean {
  const tasks = quest?.tasks;
  if (!Array.isArray(tasks)) return false;
  return tasks.some((task) => {
    if (typeof task !== "object" || task === null) return false;
    const row = task as { task_type?: unknown; completion_rule?: unknown };
    return (
      row.task_type === "friend_referral" &&
      row.completion_rule === "first_earning_conversion"
    );
  });
}

export function questWinnerGate(input: QuestWinnerGateInput): QuestWinnerGate {
  const now = (input.now ?? new Date()).getTime();
  const start = instantOf(input.startDate);
  const end = instantOf(input.endDate);

  if (input.rewardStatus === true) {
    return {
      state: "paid",
      open: true,
      opensAt: null,
      title: "Winners — prizes sent",
      body: "The record of who was paid this round.",
    };
  }

  if (end == null) {
    return {
      state: "not_started",
      open: false,
      opensAt: null,
      title: "Winners — unavailable",
      body: "This round's dates can't be read, so there is no way to tell if it has settled.",
    };
  }

  if (start != null && now < start) {
    return {
      state: "not_started",
      open: false,
      opensAt: null,
      title: "Winners — not yet",
      body: "This round hasn't started, so nobody has a point.",
    };
  }

  if (now <= end) {
    return {
      state: "running",
      open: false,
      opensAt: null,
      title: "Winners — not final",
      body: "Round still running, so the standings will still change.",
    };
  }

  const scheduled = instantOf(input.rewardDistributionScheduledAt);
  const delayDays =
    typeof input.rewardDistributionDelayDays === "number" &&
    Number.isFinite(input.rewardDistributionDelayDays)
      ? input.rewardDistributionDelayDays
      : DEFAULT_REWARD_DELAY_DAYS;
  const opensAt =
    scheduled ??
    (delayDays <= 0 ? end : bangkokMorningSettleAt(end, delayDays));

  if (now < opensAt) {
    return {
      state: "settling",
      open: false,
      opensAt: new Date(opensAt),
      title: "Winners — locked",
      body: "Still settling: late approvals can still move the order.",
    };
  }

  return {
    state: "final",
    open: true,
    opensAt: null,
    title: "Winners — final",
    // Still open — this is a caveat, not a block. A referral purchase half can
    // arrive up to the friend's 90-day window and is allowed to join a closed
    // quest's score, so "final" is final for everything except that.
    body: input.hasReferralPurchaseTask
      ? "Safe to announce, with one exception: a referral second half can still land and move the order. The friend has 90 days to buy, and their cashback is approved weeks after that — so the window is longer than 90 days from the quest closing. Contact details ready to copy."
      : "Safe to announce. Contact details ready to copy.",
  };
}
