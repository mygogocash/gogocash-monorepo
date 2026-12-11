import { Types } from 'mongoose';
import { bangkokDayKey } from '../ads/rewarded-ads-day';
import { __resetAnalyticsActorSecretCacheForTests } from '../analytics/actor-key';
import { REFERRAL_VISIT_DEVICES } from './referral-device';
import {
  convertReferralVisitToMember,
  type ReferralVisitConversionDeps,
} from './referral-visit-conversion';
import { resolveReferralViewId } from './referral-view-id';

const CONSENT_ID = 'c_m1x2y3_abcdef123456';
const USER_ID = '507f1f77bcf86cd799439011';
const NOW = new Date('2026-09-15T04:00:00.000Z');
/** When the member's account was created: a few minutes before this sign-in. */
const JOINED = new Date('2026-09-15T03:55:00.000Z');

function userModelReturning(doc: unknown) {
  return {
    findById: jest.fn((_id: unknown) => ({
      select: (_fields: string) => ({
        lean: () => ({ exec: () => Promise.resolve(doc) }),
      }),
    })),
  };
}

function deps(matched = 1) {
  return {
    funnelModel: { updateOne: jest.fn().mockResolvedValue({}) },
    userModel: userModelReturning({ createdAt: JOINED }),
    visitModel: {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: matched }),
    },
  };
}

/*
 * A stand-in for the visit collection that actually applies the filter, so a
 * test can say which rows converted rather than only what was asked for. It
 * knows the three filter shapes the conversion uses and refuses any other, so
 * a new condition cannot pass here by being silently ignored.
 */
function visitStore(rows: Record<string, unknown>[]) {
  const matches = (row: Record<string, unknown>, filter: object) =>
    Object.entries(filter).every(([key, want]) => {
      const have = row[key];
      if (want && typeof want === 'object' && !(want instanceof Date)) {
        if ('$exists' in want) return (have !== undefined) === want.$exists;
        if ('$lte' in want) {
          return (
            have instanceof Date &&
            have.getTime() <= (want.$lte as Date).getTime()
          );
        }
        throw new Error(`visitStore: unsupported filter on ${key}`);
      }
      return have === want;
    });

  return {
    updateMany: jest.fn(
      async (
        filter: Record<string, unknown>,
        update: Record<string, Record<string, unknown>>,
      ) => {
        let modifiedCount = 0;
        for (const row of rows) {
          if (!matches(row, filter)) continue;
          Object.assign(row, update.$set);
          for (const key of Object.keys(update.$unset ?? {})) delete row[key];
          modifiedCount += 1;
        }
        return { modifiedCount };
      },
    ),
  };
}

function visitRow(firstSeenAt: Date, over: Record<string, unknown> = {}) {
  return {
    expires_at: new Date('2026-12-14T00:00:00.000Z'),
    first_seen_at: firstSeenAt,
    last_seen_at: firstSeenAt,
    referral_code: 'K7M2QX',
    view_id: resolveReferralViewId({
      headers: { 'x-pdpa-consent-id': CONSENT_ID },
    }),
    ...over,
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

  describe('signup tally through the referral port (#6467)', () => {
    const input = {
      consentGranted: true,
      consentId: CONSENT_ID,
      device: 'iphone' as const,
      now: NOW,
      userId: USER_ID,
    };

    function port(converted: number) {
      return {
        convertAnonymousVisitsOfView: jest.fn().mockResolvedValue(converted),
        countFunnelStep: jest.fn().mockResolvedValue(undefined),
      };
    }

    function convert(referrals: ReturnType<typeof port>) {
      // The injected-port path has no visit or funnel model on UserService.
      const portDeps: ReferralVisitConversionDeps = {
        funnelModel: undefined as never,
        referrals,
        userModel: userModelReturning({ createdAt: JOINED }),
        visitModel: undefined as never,
      };
      return convertReferralVisitToMember(portDeps, input);
    }

    it('counts one signup in the caller’s consent and device cell', async () => {
      const referrals = port(1);
      await convert(referrals);

      expect(referrals.convertAnonymousVisitsOfView).toHaveBeenCalledTimes(1);
      expect(referrals.countFunnelStep).toHaveBeenCalledTimes(1);
      expect(referrals.countFunnelStep).toHaveBeenCalledWith({
        consent_granted: input.consentGranted,
        day: bangkokDayKey(NOW),
        device: input.device,
        step: 'signup_completed',
      });
    });

    it('counts no signup when the port converts no visits', async () => {
      const referrals = port(0);
      await convert(referrals);

      expect(referrals.convertAnonymousVisitsOfView).toHaveBeenCalledTimes(1);
      expect(referrals.countFunnelStep).not.toHaveBeenCalled();
    });

    it('resolves even if the signup tally rejects', async () => {
      const referrals = port(1);
      referrals.countFunnelStep.mockRejectedValueOnce(new Error('down'));

      await expect(convert(referrals)).resolves.toBeUndefined();
      expect(referrals.countFunnelStep).toHaveBeenCalledTimes(1);
    });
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
      userModel: userModelReturning({ createdAt: JOINED }),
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

/*
 * Only a visitor can be converted, and somebody who already had an account
 * when they opened the link was never a visitor.
 *
 * The link beacon fires for signed-in members too, and this runs on every
 * sign-in AND every token refresh. Without the account-age check, an existing
 * member who tapped a friend's link had that visit stamped with their own id,
 * and the nightly reconcile could then make them the friend's referee — which
 * the app's own rule forbids (a signed-in member never adopts a pending
 * invite). The row is left exactly as it was, so its ninety-day expiry still
 * clears it away.
 */
describe('convertReferralVisitToMember > only visits from before the account existed', () => {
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

  it("given an existing member who opened a friend's link after joining > then neither sign-in nor refresh converts it", async () => {
    const memberSince = new Date('2026-03-01T00:00:00.000Z');
    const tapped = visitRow(new Date('2026-09-15T03:00:00.000Z'));
    const store = visitStore([tapped]);
    const funnelModel = { updateOne: jest.fn().mockResolvedValue({}) };
    const userModel = userModelReturning({ createdAt: memberSince });

    // The sign-in, then the refresh a day later: the same pair both times.
    for (const now of [NOW, new Date('2026-09-16T04:00:00.000Z')]) {
      await convertReferralVisitToMember(
        { funnelModel, userModel, visitModel: store },
        { consentId: CONSENT_ID, now, userId: USER_ID },
      );
    }

    expect(tapped).not.toHaveProperty('converted_user_id');
    expect(tapped).not.toHaveProperty('converted_at');
    expect(tapped.expires_at).toEqual(new Date('2026-12-14T00:00:00.000Z'));
    expect(funnelModel.updateOne).not.toHaveBeenCalled();
    // Judged against THIS member's own account, not some other one.
    expect(String(userModel.findById.mock.calls[0][0])).toBe(USER_ID);
  });

  it('given a visit first seen before the account was created > then it still converts, and a later one on the same install does not', async () => {
    const before = visitRow(new Date('2026-09-15T03:40:00.000Z'), {
      referral_code: 'BEFORE',
    });
    // The same instant counts as before: the link was open as the account
    // was made.
    const sameInstant = visitRow(JOINED, { referral_code: 'SAMEAT' });
    const after = visitRow(new Date('2026-09-15T03:58:00.000Z'), {
      referral_code: 'AFTERX',
    });
    const store = visitStore([before, sameInstant, after]);
    const funnelModel = { updateOne: jest.fn().mockResolvedValue({}) };

    await convertReferralVisitToMember(
      {
        funnelModel,
        userModel: userModelReturning({ createdAt: JOINED }),
        visitModel: store,
      },
      { consentId: CONSENT_ID, now: NOW, userId: USER_ID },
    );

    expect(before).toHaveProperty(
      'converted_user_id',
      new Types.ObjectId(USER_ID),
    );
    expect(before).not.toHaveProperty('expires_at');
    expect(sameInstant).toHaveProperty(
      'converted_user_id',
      new Types.ObjectId(USER_ID),
    );
    expect(after).not.toHaveProperty('converted_user_id');
    expect(after.expires_at).toEqual(new Date('2026-12-14T00:00:00.000Z'));
    expect(funnelModel.updateOne).toHaveBeenCalledTimes(1);
  });

  /*
   * Unknown is not "old enough". A member whose creation time cannot be read
   * cannot be told apart from one who joined years before the click, so the
   * rows stay as they are rather than being handed to them on a guess.
   */
  it.each([
    ['the account has no creation time', userModelReturning({})],
    ['the creation time is not a date', userModelReturning({ createdAt: 'x' })],
    ['the account is not found', userModelReturning(null)],
    ['nothing can look the account up', undefined],
  ])('given %s > then nothing converts', async (_label, userModel) => {
    const d = { ...deps(), userModel };

    await convertReferralVisitToMember(d, {
      consentId: CONSENT_ID,
      now: NOW,
      userId: USER_ID,
    });

    expect(d.visitModel.updateMany).not.toHaveBeenCalled();
    expect(d.funnelModel.updateOne).not.toHaveBeenCalled();
  });

  it('given the account lookup fails > then it never throws and converts nothing', async () => {
    const d = {
      ...deps(),
      userModel: {
        findById: jest.fn(() => ({
          select: () => ({
            lean: () => ({
              exec: () => Promise.reject(new Error('users down')),
            }),
          }),
        })),
      },
    };

    await expect(
      convertReferralVisitToMember(d, {
        consentId: CONSENT_ID,
        now: NOW,
        userId: USER_ID,
      }),
    ).resolves.toBeUndefined();
    expect(d.visitModel.updateMany).not.toHaveBeenCalled();
  });
});
