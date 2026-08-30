import {
  PUSH_ENABLED_MARKETS_ENV,
  PUSH_ENABLED_ENV,
  PUSH_INTERNAL_USER_IDS_ENV,
  isPushRolloutAllowed,
  isPushEnabled,
  maskPushToken,
  resolveExpoPushCredentials,
  resolveWebPushCredentials,
} from './push-enabled';

/**
 * The fail-closed half of push. Every case here is one where the wrong answer
 * either sends a member a notification we were told not to send, or puts a
 * bearer credential in a log.
 */
describe('isPushEnabled', () => {
  it('pins the variable name an operator will flip', () => {
    expect(PUSH_ENABLED_ENV).toBe('PUSH_ENABLED');
  });

  it("enables ONLY on the literal string '1'", () => {
    expect(isPushEnabled({ PUSH_ENABLED: '1' })).toBe(true);
  });

  // The repo's generic resolveFeatureEnabled would return true for every one of
  // these, which is the documented fail-open incident class this avoids.
  it.each([
    ['unset', undefined],
    ["'0'", '0'],
    ["'true'", 'true'],
    ["'yes'", 'yes'],
    ["' 1 ' (whitespace)", ' 1 '],
    ['empty string', ''],
  ])('stays dark for %s', (_label, value) => {
    const env = value === undefined ? {} : { PUSH_ENABLED: value };
    expect(isPushEnabled(env)).toBe(false);
  });
});

describe('isPushRolloutAllowed', () => {
  const internalUserId = '65f0c0ffee1234567890abce';
  const externalUserId = '65f0c0ffee1234567890abcf';

  it('pins the independently configurable internal and market allowlists', () => {
    expect(PUSH_INTERNAL_USER_IDS_ENV).toBe('PUSH_INTERNAL_USER_IDS');
    expect(PUSH_ENABLED_MARKETS_ENV).toBe('PUSH_ENABLED_MARKETS');
  });

  it('stays dark when both rollout allowlists are absent or empty', () => {
    expect(
      isPushRolloutAllowed({ userId: externalUserId, market: 'TH' }, {}),
    ).toBe(false);
    expect(
      isPushRolloutAllowed(
        { userId: externalUserId, market: 'TH' },
        {
          PUSH_INTERNAL_USER_IDS: '',
          PUSH_ENABLED_MARKETS: '',
        },
      ),
    ).toBe(false);
  });

  it('admits an explicitly listed internal account before any market opens', () => {
    expect(
      isPushRolloutAllowed(
        { userId: internalUserId, market: 'TH' },
        { PUSH_INTERNAL_USER_IDS: internalUserId },
      ),
    ).toBe(true);
    expect(
      isPushRolloutAllowed(
        { userId: externalUserId, market: 'TH' },
        { PUSH_INTERNAL_USER_IDS: internalUserId },
      ),
    ).toBe(false);
  });

  it('admits an external account only when its exact market is listed', () => {
    expect(
      isPushRolloutAllowed(
        { userId: externalUserId, market: 'VN' },
        { PUSH_ENABLED_MARKETS: 'TH,VN' },
      ),
    ).toBe(true);
    expect(
      isPushRolloutAllowed(
        { userId: externalUserId, market: 'PH' },
        { PUSH_ENABLED_MARKETS: 'TH,VN' },
      ),
    ).toBe(false);
  });

  it.each([
    ['lowercase', 'th'],
    ['unknown', 'TH,ZZ'],
    ['blank entry', 'TH,,VN'],
    ['whitespace', ' TH'],
    ['truthy prose', 'true'],
  ])(
    'treats a %s market allowlist as wholly invalid, while preserving an explicit internal allowlist',
    (_label, markets) => {
      const env = {
        PUSH_INTERNAL_USER_IDS: internalUserId,
        PUSH_ENABLED_MARKETS: markets,
      };
      expect(
        isPushRolloutAllowed({ userId: externalUserId, market: 'TH' }, env),
      ).toBe(false);
      expect(
        isPushRolloutAllowed({ userId: internalUserId, market: 'TH' }, env),
      ).toBe(true);
    },
  );

  it('ignores malformed internal ids instead of widening the cohort', () => {
    expect(
      isPushRolloutAllowed(
        { userId: externalUserId, market: 'TH' },
        { PUSH_INTERNAL_USER_IDS: `not-an-id,${internalUserId.slice(0, 23)}` },
      ),
    ).toBe(false);
  });
});

describe('resolveExpoPushCredentials', () => {
  it('resolves the access token when present', () => {
    expect(resolveExpoPushCredentials({ EXPO_ACCESS_TOKEN: 'tok' })).toEqual({
      accessToken: 'tok',
    });
  });

  it.each([
    ['unset', {}],
    ['empty', { EXPO_ACCESS_TOKEN: '' }],
    ['whitespace only', { EXPO_ACCESS_TOKEN: '   ' }],
  ])('is null when the token is %s', (_label, env) => {
    expect(resolveExpoPushCredentials(env)).toBeNull();
  });
});

describe('resolveWebPushCredentials', () => {
  const complete = {
    VAPID_SUBJECT: 'mailto:ops@gogocash.co',
    VAPID_PUBLIC_KEY: 'pub',
    VAPID_PRIVATE_KEY: 'priv',
  };

  it('resolves a complete triple', () => {
    expect(resolveWebPushCredentials(complete)).toEqual({
      subject: 'mailto:ops@gogocash.co',
      publicKey: 'pub',
      privateKey: 'priv',
    });
  });

  it('falls back to the public client variable for the public key', () => {
    // apps/app already ships EXPO_PUBLIC_VAPID_PUBLIC_KEY; the server may reuse
    // it rather than requiring the same value under a second name.
    expect(
      resolveWebPushCredentials({
        VAPID_SUBJECT: 'https://gogocash.co/contact',
        EXPO_PUBLIC_VAPID_PUBLIC_KEY: 'pub',
        VAPID_PRIVATE_KEY: 'priv',
      }),
    ).toEqual({
      subject: 'https://gogocash.co/contact',
      publicKey: 'pub',
      privateKey: 'priv',
    });
  });

  // A partial triple makes `web-push` THROW, and a throw inside the
  // notification fan-out is the one thing dispatch() may never do.
  it.each([
    ['no subject', { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' }],
    [
      'no public key',
      { VAPID_SUBJECT: 'mailto:a@b.co', VAPID_PRIVATE_KEY: 'priv' },
    ],
    [
      'no private key',
      { VAPID_SUBJECT: 'mailto:a@b.co', VAPID_PUBLIC_KEY: 'pub' },
    ],
    ['nothing at all', {}],
  ])('is null with %s', (_label, env) => {
    expect(resolveWebPushCredentials(env)).toBeNull();
  });

  it('rejects a subject that is not a mailto: or https: contact', () => {
    expect(
      resolveWebPushCredentials({
        ...complete,
        VAPID_SUBJECT: 'ops@gogocash.co',
      }),
    ).toBeNull();
  });
});

describe('maskPushToken', () => {
  it('keeps only the last six characters, preserving length', () => {
    const token = 'ExponentPushToken[abcdef123456]';

    const masked = maskPushToken(token);

    expect(masked).toHaveLength(token.length);
    expect(masked).toBe(`${'*'.repeat(token.length - 6)}23456]`);
    // The identifying part of the token must not survive the mask.
    expect(masked).not.toContain('abcdef');
  });

  it('reveals nothing at all from a short value', () => {
    expect(maskPushToken('abc123')).toBe('******');
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a number', 12345],
  ])('returns an empty mask for %s', (_label, value) => {
    expect(maskPushToken(value)).toBe('');
  });
});
