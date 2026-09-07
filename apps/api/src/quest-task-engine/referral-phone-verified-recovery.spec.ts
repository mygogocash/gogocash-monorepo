import { Types } from 'mongoose';

import {
  buildReferralPhoneVerifiedOutboxDoc,
  parseReferredBy,
  referralPhoneVerifiedSourceEventId,
  REFERRAL_PHONE_VERIFIED_TRANSITION_VERSION,
} from './referral-phone-verified-recovery';

describe('referral-phone-verified-recovery (#2345)', () => {
  const userId = new Types.ObjectId('64b000000000000000000001');
  const referrerId = new Types.ObjectId('64b000000000000000000002');

  it('builds a distinct account_registration outbox for later phone verify', () => {
    const occurredAt = new Date('2026-09-03T12:00:00.000Z');
    const doc = buildReferralPhoneVerifiedOutboxDoc({
      userId,
      referrerId,
      occurredAt,
    });

    expect(doc).toEqual({
      source_type: 'account_registration',
      source_event_id: `account:${userId.toHexString()}:phone_verified:v1`,
      aggregate_id: userId.toHexString(),
      event_type: 'phone_verified',
      transition_version: REFERRAL_PHONE_VERIFIED_TRANSITION_VERSION,
      occurred_at: occurredAt,
      payload: {
        user_id: userId.toHexString(),
        referrer_id: referrerId.toHexString(),
        base_referral_reconciliation_required: true,
      },
      status: 'pending',
      attempts: 0,
      available_at: occurredAt,
    });
    expect(doc.source_event_id).not.toBe(
      `account:${userId.toHexString()}:created:v1`,
    );
    expect(doc.transition_version).toBeGreaterThan(1);
  });

  it('parses referred_by hex and rejects junk', () => {
    expect(parseReferredBy(referrerId.toHexString())?.equals(referrerId)).toBe(
      true,
    );
    expect(parseReferredBy(null)).toBeNull();
    expect(parseReferredBy('')).toBeNull();
    expect(parseReferredBy('not-an-object-id')).toBeNull();
  });

  it('keeps the recovery source_event_id stable for idempotent upserts', () => {
    expect(referralPhoneVerifiedSourceEventId(userId.toHexString())).toBe(
      `account:${userId.toHexString()}:phone_verified:v1`,
    );
  });
});
