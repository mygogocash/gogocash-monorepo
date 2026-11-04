/**
 * #3477 — the event types on one member's admin activity timeline.
 *
 * The admin client and its mock (`apps/admin/src/lib/api/memberActivityApi.ts`)
 * hold a copy of this list; `memberActivity.contract-parity.test.ts` there
 * parses this file, so keep it a plain string array.
 */
export const MEMBER_ACTIVITY_TYPES = [
  'withdrawal_requested',
  'withdrawal_approved',
  'withdrawal_paid',
  'withdrawal_rejected',
  'withdrawal_returned',
  'cashback_tracked',
  'cashback_approved',
  'reward',
  'invite_reward',
  'wallet_credit',
  'wallet_debit',
  'points_earned',
  'points_removed',
  'invite_joined',
] as const;

export type MemberActivityType = (typeof MEMBER_ACTIVITY_TYPES)[number];

export type MemberActivityRelatedType =
  'withdraw' | 'conversion' | 'wallet_adjustment' | 'point' | 'user';

/**
 * One row on the timeline. Every field is always present; `null` means the
 * record has no such value (a friend joining has no amount).
 *
 * Never carries a bank account number, an idempotency key, an email or a
 * phone number: each source is read with an explicit field list.
 */
export type MemberActivityEvent = {
  id: string;
  type: MemberActivityType;
  title: string;
  /** Major units in `currency`; points for the two points types. */
  amount: number | null;
  /** `THB`, `USD`, or `POINTS` for the points types. */
  currency: string | null;
  /** The record's current status, not the status at `occurred_at`. */
  status: string | null;
  related_type: MemberActivityRelatedType;
  related_id: string;
  /** Shop name for cashback, the admin's reason for a wallet adjustment. */
  detail: string | null;
  /** ISO 8601, UTC. */
  occurred_at: string;
};

export type MemberActivityPage = {
  data: MemberActivityEvent[];
  meta: { total: number; page: number; limit: number; totalPages: number };
};
