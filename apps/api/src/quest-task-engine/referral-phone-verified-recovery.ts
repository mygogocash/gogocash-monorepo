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

export interface ReferralRecoveryOutboxDoc {
  source_type: 'account_registration';
  source_event_id: string;
  aggregate_id: string;
  event_type: string;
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
}

/**
 * The row both rescue doors write. One shape, so a change to how a recovered
 * referral is queued cannot reach one door and miss the other.
 */
function referralRecoveryOutboxDoc(input: {
  sourceEventId: string;
  eventType: string;
  transitionVersion: number;
  userIdHex: string;
  referrerIdHex: string;
  occurredAt: Date;
}): ReferralRecoveryOutboxDoc {
  return {
    source_type: 'account_registration',
    source_event_id: input.sourceEventId,
    aggregate_id: input.userIdHex,
    event_type: input.eventType,
    transition_version: input.transitionVersion,
    occurred_at: input.occurredAt,
    payload: {
      user_id: input.userIdHex,
      referrer_id: input.referrerIdHex,
      base_referral_reconciliation_required: true,
    },
    status: 'pending',
    attempts: 0,
    available_at: input.occurredAt,
  };
}

export function buildReferralPhoneVerifiedOutboxDoc(input: {
  userId: Types.ObjectId;
  referrerId: Types.ObjectId;
  occurredAt?: Date;
}): ReferralRecoveryOutboxDoc {
  const userIdHex = input.userId.toHexString();
  const occurredAt = input.occurredAt ?? new Date();
  return referralRecoveryOutboxDoc({
    sourceEventId: referralPhoneVerifiedSourceEventId(userIdHex),
    eventType: 'phone_verified',
    transitionVersion: REFERRAL_PHONE_VERIFIED_TRANSITION_VERSION,
    userIdHex,
    referrerIdHex: input.referrerId.toHexString(),
    occurredAt,
  });
}

/**
 * #2607 follow-up — the OTHER rescue door.
 *
 * A lost invitation gets repaired two ways. The one above fires when a friend
 * verifies a phone later. The other is the nightly reconciler, which reads our
 * own funnel and writes `referred_by` for a friend whose phone forgot the link.
 *
 * That repair paid the inviter cash and nothing else: the bonus engine reads
 * `referred_by` at the friend's next purchase, so the money arrived, but the
 * join points settle from an outbox row written at SIGN-UP — and at sign-up
 * this friend had no inviter on record. Two inviters who did exactly the same
 * thing ended up with different quest scores.
 *
 * Same row, same consumer, its own event id so the two doors can never collide.
 */
const REFERRAL_ATTRIBUTION_REPAIRED_TRANSITION_VERSION = 1;

function referralAttributionRepairedSourceEventId(userIdHex: string): string {
  return `account:${userIdHex}:attribution_repaired:v1`;
}

export function buildReferralAttributionRepairedOutboxDoc(input: {
  userId: Types.ObjectId;
  referrerId: Types.ObjectId;
  occurredAt?: Date;
}): ReferralRecoveryOutboxDoc {
  const userIdHex = input.userId.toHexString();
  return referralRecoveryOutboxDoc({
    sourceEventId: referralAttributionRepairedSourceEventId(userIdHex),
    /*
     * Named for what actually happened. The consumer keys on `source_type` and
     * the payload and never reads this field, so calling it `phone_verified`
     * would work — and would leave a record that quietly lies about why the
     * inviter was paid.
     */
    eventType: 'attribution_repaired',
    transitionVersion: REFERRAL_ATTRIBUTION_REPAIRED_TRANSITION_VERSION,
    userIdHex,
    referrerIdHex: input.referrerId.toHexString(),
    occurredAt: input.occurredAt ?? new Date(),
  });
}

/** Parse `users.referred_by` (hex string) into an ObjectId, or null. */
export function parseReferredBy(value: unknown): Types.ObjectId | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^[a-fA-F0-9]{24}$/.test(trimmed)) return null;
  return new Types.ObjectId(trimmed);
}
