import { Types } from 'mongoose';
import { __resetAnalyticsActorSecretCacheForTests } from '../analytics/actor-key';
import { REFERRAL_VISIT_DEVICES } from './referral-device';
import { convertReferralVisitToMember } from './referral-visit-conversion';

const CONSENT_ID = 'c_m1x2y3_abcdef123456';
const USER_ID = '507f1f77bcf86cd799439011';
const NOW = new Date('2026-09-15T04:00:00.000Z');

function deps(matched = 1) {
  return {
    funnelModel: { updateOne: jest.fn().mockResolvedValue({}) },
    visitModel: {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: matched }),
    },
  };
}

describe('convertReferralVisitToMember', () => {
  const previousHmac = process.env.ANALYTICS_ACTOR_HMAC_SECRET;
  const previousJwt = process.env.JWT_SECRET;

  beforeEach(() => {
    __resetAnalyticsActorSecretCacheForTests();
    process.env.ANALYTICS_ACTOR_HMAC_SECRET = 'test-analytics-hmac-secret';
    process.env.JWT_SECRET = 'test-jwt-secret';
  });

  afterAll(() => {
    __resetAnalyticsActorSecretCacheForTests();
    if (previousHmac === undefined) {
      delete process.env.ANALYTICS_ACTOR_HMAC_SECRET;
    } else {
      process.env.ANALYTICS_ACTOR_HMAC_SECRET = previousHmac;
    }
    if (previousJwt === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = previousJwt;
    }
  });

  it('given a visitor who signed up > then their rows are stamped with the real user id', async () => {
    const d = deps();
    await convertReferralVisitToMember(d, {
      consentId: CONSENT_ID,
      now: NOW,
      userId: USER_ID,
    });

    const [filter, update] = d.visitModel.updateMany.mock.calls[0];
    expect(filter.view_id).toEqual(expect.stringMatching(/^c:/));
    expect(update.$set.converted_user_id).toEqual(new Types.ObjectId(USER_ID));
    expect(update.$set.converted_at).toEqual(NOW);
  });

  /*
   * The self-destruct exists to clear away strangers. This row stopped
   * describing one the moment they created an account, so the expiry has to go
   * with the conversion — not on a later sweep that might never run.
   */
  it('given a conversion > then the row stops expiring', async () => {
    const d = deps();
    await convertReferralVisitToMember(d, {
      consentId: CONSENT_ID,
      now: NOW,
      userId: USER_ID,
    });

    const [, update] = d.visitModel.updateMany.mock.calls[0];
    expect(update.$unset).toEqual({ expires_at: '' });
    expect(update.$addToSet).toEqual({ steps_reached: 'signup_completed' });
  });

  /*
   * Only rows that have not converted already. Every login holds the same pair,
   * so without this an account created in March would be re-stamped — and
   * re-counted — on every sign-in afterwards.
   */
  it('given a row already converted > then it is left alone', async () => {
    const d = deps();
    await convertReferralVisitToMember(d, {
      consentId: CONSENT_ID,
      now: NOW,
      userId: USER_ID,
    });

    const [filter] = d.visitModel.updateMany.mock.calls[0];
    expect(filter.converted_user_id).toEqual({ $exists: false });
  });

  it('given rows were converted > then the day tally counts the account once', async () => {
    const d = deps(2);
    await convertReferralVisitToMember(d, {
      consentGranted: true,
      consentId: CONSENT_ID,
      device: 'iphone',
      now: NOW,
      userId: USER_ID,
    });

    expect(d.funnelModel.updateOne).toHaveBeenCalledTimes(1);
    const [filter, update] = d.funnelModel.updateOne.mock.calls[0];
    expect(filter).toEqual({
      consent_granted: true,
      day: '2026-09-15',
      device: 'iphone',
      step: 'signup_completed',
    });
    expect(update.$inc).toEqual({ count: 1 });
  });

  /*
   * The last bar has to be comparable with the five above it, so both of its
   * dimensions must stay inside the same vocabularies. A tally row carrying a
   * value that is not a device would silently break every split by device.
   */
  it('given no device was passed > then it files under a real device value, never an invented one', async () => {
    const d = deps(1);
    await convertReferralVisitToMember(d, {
      consentId: CONSENT_ID,
      now: NOW,
      userId: USER_ID,
    });

    const [filter] = d.funnelModel.updateOne.mock.calls[0];
    expect(REFERRAL_VISIT_DEVICES).toContain(filter.device);
    expect(filter.consent_granted).toBe(false);
  });

  it('given nothing was converted > then nothing is counted', async () => {
    const d = deps(0);
    await convertReferralVisitToMember(d, {
      consentId: CONSENT_ID,
      now: NOW,
      userId: USER_ID,
    });

    expect(d.funnelModel.updateOne).not.toHaveBeenCalled();
  });

  it('given no consent id or a bad user id > then nothing is written', async () => {
    const d = deps();
    await convertReferralVisitToMember(d, { consentId: '', userId: USER_ID });
    await convertReferralVisitToMember(d, {
      consentId: CONSENT_ID,
      userId: 'nope',
    });

    expect(d.visitModel.updateMany).not.toHaveBeenCalled();
  });

  /*
   * Identity plumbing must never block or roll back a sign-in, by the same rule
   * the consent account-link already follows.
   */
  it('given the database fails > then it never throws', async () => {
    const d = {
      funnelModel: { updateOne: jest.fn() },
      visitModel: {
        updateMany: jest.fn().mockRejectedValue(new Error('down')),
      },
    };
    await expect(
      convertReferralVisitToMember(d, {
        consentId: CONSENT_ID,
        userId: USER_ID,
      }),
    ).resolves.toBeUndefined();
  });
});
