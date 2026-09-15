import { __resetAnalyticsActorSecretCacheForTests } from '../analytics/actor-key';
import {
  REFERRAL_VIEW_RETENTION_DAYS,
  isReferralViewTrackingEnabled,
  resolveReferralViewId,
} from './referral-view-id';

const CONSENT_ID = 'c_m1x2y3_abcdef123456';

describe('resolveReferralViewId', () => {
  const previousHmac = process.env.ANALYTICS_ACTOR_HMAC_SECRET;
  const previousJwt = process.env.JWT_SECRET;
  const previousNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    __resetAnalyticsActorSecretCacheForTests();
    process.env.ANALYTICS_ACTOR_HMAC_SECRET = 'test-analytics-hmac-secret';
    process.env.JWT_SECRET = 'test-jwt-secret';
    process.env.NODE_ENV = 'test';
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
    if (previousNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = previousNodeEnv;
    }
  });

  it('given a consent id > then returns a view id for it', () => {
    const viewId = resolveReferralViewId({
      headers: { 'x-pdpa-consent-id': CONSENT_ID },
    });
    expect(viewId).toEqual(expect.any(String));
  });

  /*
   * The whole ninety-day promise rests on this. If the raw consent id survived
   * inside the view id, deleting a visit would not delete the stranger's
   * identity — it would leave it sitting there in a slightly different shape.
   */
  it('given a consent id > then the view id does not carry it', () => {
    const viewId = resolveReferralViewId({
      headers: { 'x-pdpa-consent-id': CONSENT_ID },
    });
    expect(viewId).not.toContain(CONSENT_ID);
    expect(viewId).not.toContain('abcdef123456');
  });

  it('given the same phone twice > then the view id is the same both times', () => {
    const first = resolveReferralViewId({
      headers: { 'x-pdpa-consent-id': CONSENT_ID },
    });
    const second = resolveReferralViewId({
      headers: { 'x-pdpa-consent-id': CONSENT_ID },
    });
    expect(first).toBe(second);
  });

  it('given two different phones > then the view ids differ', () => {
    const first = resolveReferralViewId({
      headers: { 'x-pdpa-consent-id': CONSENT_ID },
    });
    const second = resolveReferralViewId({
      headers: { 'x-pdpa-consent-id': 'c_m9z8_zzzzzz999999' },
    });
    expect(first).not.toBe(second);
  });

  /*
   * A view id names a VISITOR — someone with no GoGoCash account. Owner's
   * correction, 2026-09-15: there is exactly one id for that person and it
   * stops the moment they become a member, because a member is already
   * identified by their user id and a third identifier for the same human is
   * one more thing to keep, leak, and forget to erase.
   */
  it('given a signed-in caller > then there is no view id, because they are not a visitor', () => {
    expect(
      resolveReferralViewId({
        headers: { 'x-pdpa-consent-id': CONSENT_ID },
        user: { sub: '507f1f77bcf86cd799439011' },
      }),
    ).toBeNull();
  });

  it('given any visitor at all > then the view id is only ever the one shape', () => {
    expect(
      resolveReferralViewId({ headers: { 'x-pdpa-consent-id': CONSENT_ID } }),
    ).toEqual(expect.stringMatching(/^c:/));
  });

  it('given no consent id at all > then returns null rather than inventing one', () => {
    expect(resolveReferralViewId({ headers: {} })).toBeNull();
    expect(resolveReferralViewId({})).toBeNull();
  });

  it('given a malformed consent id > then returns null', () => {
    expect(
      resolveReferralViewId({
        headers: { 'x-pdpa-consent-id': 'not a c_ id' },
      }),
    ).toBeNull();
    expect(
      resolveReferralViewId({ headers: { 'x-pdpa-consent-id': '' } }),
    ).toBeNull();
  });
});

describe('isReferralViewTrackingEnabled', () => {
  /*
   * Opt-in by the same rule as REFERRAL_BONUS_ENABLED. This subsystem records
   * strangers who have no account and, until the privacy notice catches up,
   * must not start doing that because a deploy happened.
   */
  it('given the literal string true > then enabled', () => {
    expect(isReferralViewTrackingEnabled('true')).toBe(true);
    expect(isReferralViewTrackingEnabled(' TRUE ')).toBe(true);
  });

  it('given anything else > then disabled', () => {
    expect(isReferralViewTrackingEnabled(undefined)).toBe(false);
    expect(isReferralViewTrackingEnabled('')).toBe(false);
    expect(isReferralViewTrackingEnabled('1')).toBe(false);
    expect(isReferralViewTrackingEnabled('yes')).toBe(false);
    expect(isReferralViewTrackingEnabled('false')).toBe(false);
  });
});

describe('REFERRAL_VIEW_RETENTION_DAYS', () => {
  it('is the ninety days the founder set', () => {
    expect(REFERRAL_VIEW_RETENTION_DAYS).toBe(90);
  });
});
