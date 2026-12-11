/**
 * #3477 — one member's activity timeline
 * (`GET /admin/members/:userId/activity`), newest first.
 *
 * Types only, with no imports, so the mock router can use them without
 * importing the axios client (which imports the mock router).
 *
 * Copy of `MEMBER_ACTIVITY_TYPES` in
 * `apps/api/src/admin/member-activity/member-activity.types.ts`;
 * `memberActivity.contract-parity.test.ts` fails when the two differ.
 */
export const MEMBER_ACTIVITY_TYPES = [
  "withdrawal_requested",
  "withdrawal_approved",
  "withdrawal_paid",
  "withdrawal_rejected",
  "withdrawal_returned",
  "cashback_tracked",
  "cashback_approved",
  "reward",
  "invite_reward",
  "wallet_credit",
  "wallet_debit",
  "points_earned",
  "points_removed",
  "invite_joined",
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
] as const;

export type MemberActivityType = (typeof MEMBER_ACTIVITY_TYPES)[number];

export type MemberActivityEvent = {
  id: string;
  type: MemberActivityType;
  title: string;
  /** Major units in `currency`; points for the two points types. */
  amount: number | null;
  /** `THB`, `USD`, another ISO 4217 currency code, or `POINTS` for the points types. */
  currency: string | null;
  /** The record's current status, not its status at `occurred_at`. */
  status: string | null;
  related_type:
    | "withdraw"
    | "conversion"
    | "wallet_adjustment"
    | "point"
    | "user"
    | "gogopass_billing";
  related_id: string;
  /** Shop name for cashback, admin reason for a wallet adjustment, or store/plan summary for GoGoPass billing. */
  detail: string | null;
  /** ISO 8601, UTC. Show it in Bangkok time. */
  occurred_at: string;
};

export type MemberActivityPage = {
  data: MemberActivityEvent[];
  meta: { total: number; page: number; limit: number; totalPages: number };
};

export type MemberActivityQuery = {
  types?: MemberActivityType[];
  /** Bangkok calendar day, `YYYY-MM-DD`, inclusive. */
  from?: string;
  /** Bangkok calendar day, `YYYY-MM-DD`, inclusive. */
  to?: string;
  search?: string;
  page?: number;
  /** At most 100; the API refuses more. */
  limit?: number;
};
