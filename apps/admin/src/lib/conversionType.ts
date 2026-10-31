/**
 * Client-side mirror of the API's `isSyntheticPayoutConversion`
 * (apps/api/src/withdraw/synthetic-payout-conversion.ts). Admin must not
 * import the API package.
 *
 * Every conversion in the ledger is either a brand purchase or money GoGoCash
 * minted to pay somebody. The pills exist so an operator can tell at a
 * glance why a row looks the way it does — e.g. a GoGoQuest prize carries no
 * affiliate sale, so its Sale Amount is 0 by design, not by breakage.
 *
 * Name matching is exact, like the backend's `$nin` list: inventing case
 * folding here would classify a row the money pipeline treats differently.
 *
 * #3483: the admin list-check marks every reward with `row_kind: "reward"`
 * and a `reward_kind`. Those rows read as Prize, Giveaway or Compensation;
 * an old reward with no recorded type keeps its old pill.
 *
 * #3107: a partner take-back or restore line (`row_kind: "partner_reversal"`)
 * reads as Take-back or Restore.
 */
export const CONVERSION_TYPES = [
  "affiliate",
  "quest",
  "referral",
  "adjustment",
  "prize",
  "giveaway",
  "compensation",
  "take_back",
  "restore",
] as const;

export type ConversionType = (typeof CONVERSION_TYPES)[number];

const QUEST_REWARD_OFFER_NAME = "reward_conversion_quest";
const REFERRAL_BONUS_OFFER_NAME = "referral_bonus_conversion";
const EXTRA_CASHBACK_OFFER_NAME = "Extra cashback";
const REWARD_KINDS = new Set(["prize", "giveaway", "compensation"]);

export function classifyConversionType(row: {
  offer_name?: unknown;
  quest_synthetic_reward?: unknown;
  row_kind?: unknown;
  reward_kind?: unknown;
  partner_reversal_kind?: unknown;
}): ConversionType {
  // #3107 review r2 LOW 5: a partner take-back or restore line is its own
  // type, never a reward.
  if (row.row_kind === "partner_reversal") {
    if (row.partner_reversal_kind === "take_back") return "take_back";
    if (row.partner_reversal_kind === "restore") return "restore";
  }
  if (
    row.row_kind === "reward" &&
    typeof row.reward_kind === "string" &&
    REWARD_KINDS.has(row.reward_kind)
  ) {
    return row.reward_kind as ConversionType;
  }
  const name = String(row.offer_name ?? "");
  if (name === REFERRAL_BONUS_OFFER_NAME) return "referral";
  if (name === QUEST_REWARD_OFFER_NAME) return "quest";
  // The flag is the backend's own synthetic marker; a flagged row that is not
  // a referral is quest-family money, never a purchase.
  if (row.quest_synthetic_reward === true) return "quest";
  if (name === EXTRA_CASHBACK_OFFER_NAME) return "adjustment";
  // An old wallet credit with no recorded type is still a manual credit.
  if (row.row_kind === "reward") return "adjustment";
  return "affiliate";
}

// One literal per pill colour, shared by the meanings that look alike.
const QUEST_PILL =
  "bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300";
const REFERRAL_PILL =
  "bg-success-50 text-green-700 dark:bg-success-500/15 dark:text-success-600";
const ADJUSTMENT_PILL =
  "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-amber-600";

export const CONVERSION_TYPE_META: Record<
  ConversionType,
  { label: string; pill: string; title: string }
> = {
  affiliate: {
    label: "Affiliate",
    pill: "bg-gray-100 text-gray-800 dark:bg-white/[0.06] dark:text-gray-300",
    title: "Brand purchase via affiliate tracking",
  },
  quest: {
    label: "GoGoQuest",
    pill: QUEST_PILL,
    title: "GoGoQuest prize payout — no affiliate sale behind it",
  },
  referral: {
    label: "Referral",
    pill: REFERRAL_PILL,
    title: "Referral bonus — 15% of the invited friend's cashback",
  },
  adjustment: {
    label: "Adjustment",
    pill: ADJUSTMENT_PILL,
    title: "Manual admin wallet credit (Extra cashback)",
  },
  prize: {
    label: "Prize",
    pill: QUEST_PILL,
    title: "Reward given by an admin: a prize",
  },
  giveaway: {
    label: "Giveaway",
    pill: REFERRAL_PILL,
    title: "Reward given by an admin: a giveaway",
  },
  compensation: {
    label: "Compensation",
    pill: ADJUSTMENT_PILL,
    title: "Compensation given by an admin, with its reference",
  },
  take_back: {
    label: "Take-back",
    pill: ADJUSTMENT_PILL,
    title:
      "Automatic line: the partner reversed this order after it was Confirmed, so its cashback is taken back from the balance",
  },
  restore: {
    label: "Restore",
    pill: REFERRAL_PILL,
    title:
      "Automatic line: the partner confirmed the order again, so the take-back is given back",
  },
};
