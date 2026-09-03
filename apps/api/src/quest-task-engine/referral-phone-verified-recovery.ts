import { Types } from 'mongoose';

/**
 * #2345 — recover deferred referral payouts after a later phone verify.
 *
 * Signup without Firebase phone OTP leaves the sybil gate closed. The first
 * `account_registration` outbox drain then stamps `completed` / settles the
 * quest ingestion as `ignored`, so the base 50-point bonus and
 * `friend_referral` / `account_created` quest never settle — even after the
 * friend verifies a phone in Profile.
 *
 * Recovery emits a *new* outbox row (new `source_event_id`, `transition_version`
 * 2). The original completed row stays immutable. Ledger + contribution
 * uniqueness keep a second drain from double-paying.
 */
export const REFERRAL_PHONE_VERIFIED_TRANSITION_VERSION = 2;

export function referralPhoneVerifiedSourceEventId(userIdHex: string): string {
  return `account:${userIdHex}:phone_verified:v1`;
}

export function buildReferralPhoneVerifiedOutboxDoc(input: {
  userId: Types.ObjectId;
  referrerId: Types.ObjectId;
  occurredAt?: Date;
}): {
  source_type: 'account_registration';
  source_event_id: string;
  aggregate_id: string;
  event_type: 'phone_verified';
  transition_version: number;
  occurred_at: Date;
  payload: {
    user_id: string;
    referrer_id: string;
    base_referral_reconciliation_required: true;
  };
  status: 'pending';
  attempts: 0;
  available_at: Date;
} {
  const userIdHex = input.userId.toHexString();
  const occurredAt = input.occurredAt ?? new Date();
  return {
    source_type: 'account_registration',
    source_event_id: referralPhoneVerifiedSourceEventId(userIdHex),
    aggregate_id: userIdHex,
    event_type: 'phone_verified',
    transition_version: REFERRAL_PHONE_VERIFIED_TRANSITION_VERSION,
    occurred_at: occurredAt,
    payload: {
      user_id: userIdHex,
      referrer_id: input.referrerId.toHexString(),
      base_referral_reconciliation_required: true,
    },
    status: 'pending',
    attempts: 0,
    available_at: occurredAt,
  };
}

/** Parse `users.referred_by` (hex string) into an ObjectId, or null. */
export function parseReferredBy(value: unknown): Types.ObjectId | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^[a-fA-F0-9]{24}$/.test(trimmed)) return null;
  return new Types.ObjectId(trimmed);
}
