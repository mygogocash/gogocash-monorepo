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
 *
 * 18B (#4812, R119): the same line for an inviter's referral bonus
 * (`partner_reversal_subject: "referral_bonus"`) reads as Referral bonus taken
 * back or Referral bonus given back, never in the partner's words. Its Type
 * pill says the shorter Bonus taken back or Bonus given back, which fits the
 * pill (founder, 1 Nov 2026, #4812).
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
  "referral_take_back",
  "referral_restore",
] as const;

export type ConversionType = (typeof CONVERSION_TYPES)[number];

const QUEST_REWARD_OFFER_NAME = "reward_conversion_quest";
const REFERRAL_BONUS_OFFER_NAME = "referral_bonus_conversion";
const EXTRA_CASHBACK_OFFER_NAME = "Extra cashback";
const REWARD_KINDS = new Set(["prize", "giveaway", "compensation"]);

/**
 * 18B (#4812, R119): the titles of a referral bonus take-back and give-back
 * line.
 */
const REFERRAL_BONUS_TAKEN_BACK = "Referral bonus taken back";
const REFERRAL_BONUS_GIVEN_BACK = "Referral bonus given back";

/**
 * 18B: the Type pill words of those two lines, short so they fit the pill
 * (founder, 1 Nov 2026, #4812). The titles above stay on every other surface.
 */
const REFERRAL_BONUS_TAKEN_BACK_PILL = "Bonus taken back";
const REFERRAL_BONUS_GIVEN_BACK_PILL = "Bonus given back";

/**
 * 18B (#4812, R119): the fields that tell a take-back or restore line apart.
 */
type PartnerReversalFields = {
  row_kind?: unknown;
  partner_reversal_kind?: unknown;
  partner_reversal_subject?: unknown;
};

/**
 * 18B (#4812, R119): the title of an inviter's referral bonus take-back or
 * give-back line, as the API marks it (`partner_reversal_subject:
 * "referral_bonus"`), or null for every other row, a partner (D3-B)
 * take-back or restore line included. Never a shop name, never the partner's
 * Take-back or Restore.
 */
export function referralBonusLineTitle(
  row: PartnerReversalFields | null | undefined,
): string | null {
  if (
    row?.row_kind !== "partner_reversal" ||
    row.partner_reversal_subject !== "referral_bonus"
  ) {
    return null;
  }
  if (row.partner_reversal_kind === "take_back") {
    return REFERRAL_BONUS_TAKEN_BACK;
  }
  if (row.partner_reversal_kind === "restore") return REFERRAL_BONUS_GIVEN_BACK;
  return null;
}

export function classifyConversionType(
  row: PartnerReversalFields & {
    offer_name?: unknown;
    quest_synthetic_reward?: unknown;
    reward_kind?: unknown;
  },
): ConversionType {
  // #3107 review r2 LOW 5: a partner take-back or restore line is its own
  // type, never a reward. 18B (#4812, R119): so is a referral bonus's.
  if (row.row_kind === "partner_reversal") {
    const referral = row.partner_reversal_subject === "referral_bonus";
    if (row.partner_reversal_kind === "take_back") {
      return referral ? "referral_take_back" : "take_back";
    }
    if (row.partner_reversal_kind === "restore") {
      return referral ? "referral_restore" : "restore";
    }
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
  // 18B (#4812, R119): the colours of the partner's lines; the words are the
  // referral bonus's own.
  referral_take_back: {
    label: REFERRAL_BONUS_TAKEN_BACK_PILL,
    pill: ADJUSTMENT_PILL,
    title:
      "Automatic line: the invited friend's order was reversed or rejected after the bonus was paid, so the inviter's referral bonus is taken back from the balance",
  },
  referral_restore: {
    label: REFERRAL_BONUS_GIVEN_BACK_PILL,
    pill: REFERRAL_PILL,
    title:
      "Automatic line: the invited friend's order was confirmed again, so the referral bonus taken back is given back",
  },
};
