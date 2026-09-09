/**
 * An "account + purchase" friend referral pays in two halves — one when the
 * friend's account appears, one when their first cashback is approved. The
 * operator sets one number; this is what actually reaches the referrer, so the
 * form says it out loud rather than leaving them to divide it themselves.
 *
 * The API refuses an odd value for this rule
 * (`QUEST_REVISION_REFERRAL_SPLIT_UNEVEN`). Naming it here means the operator
 * finds out while typing instead of at publish.
 */
/**
 * How long the friend has to make the qualifying purchase. Mirrors
 * `REFERRAL_PURCHASE_WINDOW_DAYS` in the API's quest-task-progress service,
 * which is where it is enforced.
 */
const REFERRAL_PURCHASE_WINDOW_DAYS = 90;

export type ReferralSplitNotice = {
  even: boolean;
  joined: number;
  purchased: number;
  message: string;
};

type ReferralSplitTask = {
  task_type?: string | null;
  completion_rule?: "account_created" | "first_earning_conversion";
  points?: number;
};

export function referralSplitNotice(
  task: ReferralSplitTask,
): ReferralSplitNotice | null {
  if (task.task_type !== "friend_referral") return null;
  if (task.completion_rule !== "first_earning_conversion") return null;
  const points = Number(task.points);
  if (!Number.isFinite(points) || points <= 0) return null;
  const joined = Math.floor(points / 2);
  const purchased = points - joined;
  const even = points % 2 === 0;
  return {
    even,
    joined,
    purchased,
    message: even
      ? `Splits in half: ${joined} points when the friend joins, ${purchased} more when their cashback is approved. The friend has ${REFERRAL_PURCHASE_WINDOW_DAYS} days from signing up to buy.`
      : `${points} cannot split in half. Use an even number of points for this rule.`,
  };
}
