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
] as const;

export type MemberActivityType = (typeof MEMBER_ACTIVITY_TYPES)[number];

export type MemberActivityEvent = {
  id: string;
  type: MemberActivityType;
  title: string;
  /** Major units in `currency`; points for the two points types. */
  amount: number | null;
  /** `THB`, `USD`, or `POINTS` for the points types. */
  currency: string | null;
  /** The record's current status, not its status at `occurred_at`. */
  status: string | null;
  related_type:
    "withdraw" | "conversion" | "wallet_adjustment" | "point" | "user";
  related_id: string;
  /** Shop name for cashback, the admin's reason for a wallet adjustment. */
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
