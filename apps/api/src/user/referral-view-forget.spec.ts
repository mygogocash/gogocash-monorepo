import { __resetAnalyticsActorSecretCacheForTests } from '../analytics/actor-key';
import {
  forgetReferralView,
  summariseReferralView,
} from './referral-view-forget';

const CONSENT_ID = 'c_m1x2y3_abcdef123456';
const EXPIRES = new Date('2026-12-14T04:00:00.000Z');

function deps(held: { expires_at?: Date | null }[] = [], deleted = 0) {
  return {
    visitModel: {
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: deleted }),
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(held),
      }),
    },
  };
}

function withAnalyticsSecrets(): void {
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
}

describe('summariseReferralView', () => {
  withAnalyticsSecrets();

  it('given nothing recorded for this device > then it reports nothing held', async () => {
    const d = deps([]);

    await expect(
      summariseReferralView(d, { consentId: CONSENT_ID }),
    ).resolves.toEqual({ deletesOn: null, held: 0 });
  });

  it('given two visits > then it reports the date the last one disappears', async () => {
    const d = deps([
      { expires_at: new Date('2026-11-01T04:00:00.000Z') },
      { expires_at: EXPIRES },
    ]);

    await expect(
      summariseReferralView(d, { consentId: CONSENT_ID }),
    ).resolves.toEqual({ deletesOn: EXPIRES, held: 2 });
  });

  /*
   * The summary exists to answer "what do you still have on me", so it may only
   * count rows the forget button can actually remove. A converted row is a
   * member's own record and is out of both scopes.
   */
  it('given a converted visit > then it is not counted, because forgetting cannot remove it', async () => {
    const d = deps([]);
    await summariseReferralView(d, { consentId: CONSENT_ID });

    const [filter] = d.visitModel.find.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(filter.converted_user_id).toEqual({ $exists: false });
    expect(filter.view_id).toEqual(expect.stringMatching(/^c:/));
  });

  it('given no consent id > then it reads nothing, because there is nobody to answer about', async () => {
    const d = deps([]);

    await expect(
      summariseReferralView(d, { consentId: null }),
    ).resolves.toEqual({ deletesOn: null, held: 0 });
    expect(d.visitModel.find).not.toHaveBeenCalled();
  });

  it('given the read fails > then it answers nothing held rather than throwing', async () => {
    const d = deps([]);
    d.visitModel.find.mockImplementation(() => {
      throw new Error('mongo down');
    });

    await expect(
      summariseReferralView(d, { consentId: CONSENT_ID }),
    ).resolves.toEqual({ deletesOn: null, held: 0 });
  });
});

describe('forgetReferralView', () => {
  withAnalyticsSecrets();

  it('given a visitor who asks to be forgotten > then their rows go', async () => {
    const d = deps([], 2);

    await expect(
      forgetReferralView(d, { consentId: CONSENT_ID }),
    ).resolves.toEqual({ deleted: 2 });

    const [filter] = d.visitModel.deleteMany.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(filter.view_id).toEqual(expect.stringMatching(/^c:/));
  });

  /*
   * Once they created an account the row stopped being anonymous: it names a
   * member and carries the referral that pays their inviter. An unauthenticated
   * call from one device must never be able to erase that — account deletion is
   * the route for it, and that route asks who you are first.
   */
  it('given a converted visit > then it survives, because it is a member record now', async () => {
    const d = deps([], 0);
    await forgetReferralView(d, { consentId: CONSENT_ID });

    const [filter] = d.visitModel.deleteMany.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(filter.converted_user_id).toEqual({ $exists: false });
  });

  it('given no consent id > then nothing is deleted, because the filter would be everyone', async () => {
    const d = deps([], 0);

    await expect(forgetReferralView(d, { consentId: null })).resolves.toEqual({
      deleted: 0,
    });
    expect(d.visitModel.deleteMany).not.toHaveBeenCalled();
  });

  it('given a blank consent id > then nothing is deleted', async () => {
    const d = deps([], 0);

    await expect(forgetReferralView(d, { consentId: '   ' })).resolves.toEqual({
      deleted: 0,
    });
    expect(d.visitModel.deleteMany).not.toHaveBeenCalled();
  });

  it('given the delete fails > then it answers zero rather than throwing at a privacy screen', async () => {
    const d = deps([], 0);
    d.visitModel.deleteMany.mockRejectedValue(new Error('mongo down'));

    await expect(
      forgetReferralView(d, { consentId: CONSENT_ID }),
    ).resolves.toEqual({ deleted: 0 });
  });
});
