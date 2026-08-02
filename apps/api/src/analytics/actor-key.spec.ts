import { createHmac } from 'node:crypto';
import {
  __resetAnalyticsActorSecretCacheForTests,
  actorKeyForUserId,
  hashAnalyticsId,
  resolveAnalyticsActor,
} from './actor-key';

describe('resolveAnalyticsActor', () => {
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

  it('returns null when neither user nor consent id is present', () => {
    expect(resolveAnalyticsActor({ headers: {} })).toBeNull();
  });

  it('hashes a signed-in user as a stable u: actor key', () => {
    const first = resolveAnalyticsActor({
      headers: {},
      user: { sub: '68bf99fed9667685c1637607' },
    });
    const second = resolveAnalyticsActor({
      headers: {},
      user: { sub: '68bf99fed9667685c1637607' },
    });

    expect(first).toEqual(second);
    expect(first?.actorKind).toBe('user');
    expect(first?.actorKey.startsWith('u:')).toBe(true);
    expect(first?.actorKey).toHaveLength(34);
    expect(first?.actorKey.includes('68bf99fed9667685c1637607')).toBe(false);
  });

  it('hashes a PDPA consent id as a stable c: actor key', () => {
    const consentId = 'c_mabc12_def456ghi789jkl';
    const actor = resolveAnalyticsActor({
      headers: { 'x-pdpa-consent-id': consentId },
    });

    expect(actor?.actorKind).toBe('anonymous');
    expect(actor?.actorKey.startsWith('c:')).toBe(true);
    expect(actor?.actorKey.includes(consentId)).toBe(false);
  });

  it('ignores malformed or unbounded consent ids (cardinality guard)', () => {
    expect(
      resolveAnalyticsActor({
        headers: { 'x-pdpa-consent-id': 'not-a-consent-id' },
      }),
    ).toBeNull();
    expect(
      resolveAnalyticsActor({
        headers: { 'x-pdpa-consent-id': `c_ab_${'x'.repeat(200)}` },
      }),
    ).toBeNull();
  });

  it('produces different prefixes for the same raw input under user vs consent', () => {
    const raw = 'c_sameid_rawidentifier01';
    const asUser = resolveAnalyticsActor({
      headers: {},
      user: { sub: raw },
    });
    const asConsent = resolveAnalyticsActor({
      headers: { 'x-pdpa-consent-id': raw },
    });

    expect(asUser?.actorKey).not.toEqual(asConsent?.actorKey);
    expect(asUser?.actorKey.slice(2)).not.toEqual(asConsent?.actorKey.slice(2));
  });

  it('prefers the signed-in user over a consent header', () => {
    const actor = resolveAnalyticsActor({
      headers: { 'x-pdpa-consent-id': 'c_mabc12_def456ghi789jkl' },
      user: { sub: '68bf99fed9667685c1637607' },
    });
    expect(actor?.actorKind).toBe('user');
    expect(actor?.actorKey.startsWith('u:')).toBe(true);
  });

  it('derives from JWT_SECRET with a production warn when HMAC secret is missing', () => {
    delete process.env.ANALYTICS_ACTOR_HMAC_SECRET;
    process.env.NODE_ENV = 'production';
    __resetAnalyticsActorSecretCacheForTests();
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);

    const expectedDigest = createHmac('sha256', 'test-jwt-secret')
      .update('analytics-actor-v1')
      .digest('hex');
    const expectedKey =
      'u:' +
      createHmac('sha256', expectedDigest)
        .update('user:user-1')
        .digest('hex')
        .slice(0, 32);

    const actor = resolveAnalyticsActor({
      headers: {},
      user: { sub: 'user-1' },
    });

    expect(actor?.actorKey).toBe(expectedKey);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('actorKeyForUserId > given a user id > then matches resolveAnalyticsActor user key', () => {
    process.env.ANALYTICS_ACTOR_HMAC_SECRET = 'purge-secret';
    __resetAnalyticsActorSecretCacheForTests();

    const fromHelper = actorKeyForUserId('68bf99fed9667685c1637607');
    const fromResolver = resolveAnalyticsActor({
      headers: {},
      user: { sub: '68bf99fed9667685c1637607' },
    });

    expect(fromHelper).toBe(fromResolver?.actorKey);
    expect(fromHelper.startsWith('u:')).toBe(true);
    expect(fromHelper.includes('68bf99fed9667685c1637607')).toBe(false);
  });
});

describe('hashAnalyticsId', () => {
  const previousHmac = process.env.ANALYTICS_ACTOR_HMAC_SECRET;

  beforeEach(() => {
    __resetAnalyticsActorSecretCacheForTests();
    process.env.ANALYTICS_ACTOR_HMAC_SECRET = 'test-analytics-hmac-secret';
  });

  afterAll(() => {
    __resetAnalyticsActorSecretCacheForTests();
    if (previousHmac === undefined) {
      delete process.env.ANALYTICS_ACTOR_HMAC_SECRET;
    } else {
      process.env.ANALYTICS_ACTOR_HMAC_SECRET = previousHmac;
    }
  });

  it('given the same raw id and kind > then returns a stable, non-reversible hash', () => {
    const first = hashAnalyticsId('conversion', 'conv-12345');
    const second = hashAnalyticsId('conversion', 'conv-12345');

    expect(first).toBe(second);
    expect(first).not.toContain('conv-12345');
    expect(first).toHaveLength(32);
  });

  it('given the same raw id but different kinds > then returns different hashes (domain separation)', () => {
    const rawId = 'shared-raw-id-001';
    const asConversion = hashAnalyticsId('conversion', rawId);
    const asWithdrawal = hashAnalyticsId('withdrawal', rawId);
    const asAffiliateClick = hashAnalyticsId('affiliate_click', rawId);
    const asActivation = hashAnalyticsId('activation', rawId);

    const hashes = new Set([
      asConversion,
      asWithdrawal,
      asAffiliateClick,
      asActivation,
    ]);
    expect(hashes.size).toBe(4);
  });

  it('given an empty id > then throws instead of hashing an empty string', () => {
    expect(() => hashAnalyticsId('conversion', '')).toThrow();
    expect(() => hashAnalyticsId('conversion', '   ')).toThrow();
  });

  it('given raw ids that differ only by whitespace > then trims before hashing', () => {
    expect(hashAnalyticsId('conversion', '  conv-1  ')).toBe(
      hashAnalyticsId('conversion', 'conv-1'),
    );
  });
});
