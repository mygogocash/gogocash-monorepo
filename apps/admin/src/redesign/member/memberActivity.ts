import type {
  MemberActivityQuery,
  MemberActivityType,
} from "@/types/memberActivity";

/**
 * Board 6A, "Activity" (MemberC, activity view): the Type and Date filters in
 * plain words, turned into the activity read's own filters (#3477).
 */

export const ACTIVITY_TYPES: readonly {
  label: string;
  types: readonly MemberActivityType[];
}[] = [
  {
    label: "Withdrawals",
    types: [
      "withdrawal_requested",
      "withdrawal_approved",
      "withdrawal_paid",
      "withdrawal_rejected",
      "withdrawal_returned",
    ],
  },
  { label: "Cashback", types: ["cashback_tracked", "cashback_approved"] },
  { label: "Rewards", types: ["reward"] },
  { label: "Invites", types: ["invite_joined", "invite_reward"] },
  { label: "Wallet changes", types: ["wallet_credit", "wallet_debit"] },
  { label: "Points", types: ["points_earned", "points_removed"] },
  {
    label: "GoGoPass",
    types: [
      "gogopass_initial",
      "gogopass_renewal",
      "gogopass_product_change",
      "gogopass_cancel",
      "gogopass_uncancel",
      "gogopass_billing_issue",
      "gogopass_expiration",
      "gogopass_refund",
      "gogopass_refund_reversed",
      "gogopass_transfer",
    ],
  },
];

const PERIOD_DAYS: Readonly<Record<string, number | null>> = {
  "Last 7 days": 7,
  "Last 30 days": 30,
  "Last 90 days": 90,
  "Last 12 months": 365,
  "All time": null,
};

export const ACTIVITY_PERIODS = Object.keys(PERIOD_DAYS);

/** The most the activity read returns at once. */
const ACTIVITY_LIMIT = 100;

const DAY_MS = 24 * 60 * 60 * 1000;
// Bangkok keeps UTC+7 all year, so its calendar day is a fixed shift away.
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/** The first Bangkok day ("YYYY-MM-DD") a Date window keeps; null for all. */
export function periodStartDay(period: string, now: Date): string | null {
  const days = PERIOD_DAYS[period] ?? null;
  if (!days) return null;
  return new Date(now.getTime() + BANGKOK_OFFSET_MS - (days - 1) * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

export type ActivityFilter = { type: string; period: string; search: string };

export function activityQuery(
  filter: ActivityFilter,
  now: Date,
): MemberActivityQuery {
  const from = periodStartDay(filter.period, now);
  const types = ACTIVITY_TYPES.find((group) => group.label === filter.type);
  const search = filter.search.trim();
  return {
    ...(types ? { types: [...types.types] } : {}),
    ...(from ? { from } : {}),
    ...(search ? { search } : {}),
    limit: ACTIVITY_LIMIT,
  };
}
