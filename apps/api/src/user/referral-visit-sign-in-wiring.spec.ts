import { Types } from 'mongoose';

import { UserService } from './user.service';

/*
 * #2819 — the visit conversion reads the member's creation time to refuse
 * links tapped by people who were already members. It reads it through the
 * user model its caller hands it, and converts nothing without one, so the one
 * production caller must pass it. Without this, invitation tracking would stop
 * every invite-link referral from being credited, silently.
 */
describe('UserService.convertReferralVisitOnSignIn', () => {
  const CONSENT_ID = 'c_m1x2y3_abcdef123456';
  const previous = process.env.REFERRAL_VIEW_TRACKING_ENABLED;

  beforeEach(() => {
    // Retired by #3101: tracking is always on. Held at 'false' to prove the
    // conversion no longer reads it.
    process.env.REFERRAL_VIEW_TRACKING_ENABLED = 'false';
  });

  afterAll(() => {
    if (previous === undefined)
      delete process.env.REFERRAL_VIEW_TRACKING_ENABLED;
    else process.env.REFERRAL_VIEW_TRACKING_ENABLED = previous;
  });

  function serviceWith(createdAt: unknown) {
    const updateMany = jest.fn(async () => ({ modifiedCount: 1 }));
    const findById = jest.fn(() => ({
      select: () => ({ lean: () => ({ exec: async () => ({ createdAt }) }) }),
    }));
    const service = Object.create(UserService.prototype) as UserService;
    Object.assign(service, {
      referralVisitModel: { updateMany },
      referralFunnelDayModel: { updateOne: jest.fn(async () => ({})) },
      userModel: { findById },
      hasReferralTrackingConsent: jest.fn(async () => true),
    });
    return { service, updateMany, findById };
  }

  it('reads the new member from the user model and converts links opened before they joined', async () => {
    const userId = new Types.ObjectId();
    const joinedAt = new Date('2026-09-20T10:00:00.000Z');
    const { service, updateMany, findById } = serviceWith(joinedAt);

    await service.convertReferralVisitOnSignIn({
      consentId: CONSENT_ID,
      userId: userId.toHexString(),
      userAgent: 'Mozilla/5.0',
    });

    expect(findById).toHaveBeenCalledWith(userId);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ first_seen_at: { $lte: joinedAt } }),
      expect.anything(),
    );
  });
});
