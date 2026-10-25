import { UnauthorizedException } from '@nestjs/common';
import {
  isLinkableSecondaryLogin,
  secondaryLoginLogLine,
  secondaryLoginRefused,
} from './firebase-secondary-login';

describe('isLinkableSecondaryLogin', () => {
  const cases = [
    {
      label: '28 lowercase letters with phone',
      uid: 'a'.repeat(28),
      provider: 'phone',
      expected: true,
    },
    {
      label: '28 mixed-case alphanumerics with google.com',
      uid: 'AZaz09'.repeat(4) + 'AZaz',
      provider: 'google.com',
      expected: true,
    },
    {
      label: '28 characters with facebook.com',
      uid: 'a'.repeat(28),
      provider: 'facebook.com',
      expected: true,
    },
    {
      label: '28 characters with password',
      uid: 'a'.repeat(28),
      provider: 'password',
      expected: true,
    },
    {
      label: '27 characters',
      uid: 'a'.repeat(27),
      provider: 'phone',
      expected: false,
    },
    {
      label: '29 characters',
      uid: 'a'.repeat(29),
      provider: 'phone',
      expected: false,
    },
    {
      label: '28 characters plus an underscore and four more',
      uid: `${'a'.repeat(28)}_abcd`,
      provider: 'phone',
      expected: false,
    },
    {
      label: '28 characters plus a trailing newline',
      uid: `${'a'.repeat(28)}\n`,
      provider: 'phone',
      expected: false,
    },
    {
      label: 'an email-shaped id',
      uid: 'email_victim@x.com',
      provider: 'password',
      expected: false,
    },
    {
      label: 'a telegram-shaped id',
      uid: 'telegram_123456',
      provider: 'phone',
      expected: false,
    },
    {
      label: 'a minipay-shaped id',
      uid: 'minipay:0xabc',
      provider: 'phone',
      expected: false,
    },
    {
      label: 'a line-shaped id',
      uid: 'line_U123',
      provider: 'oidc.line',
      expected: false,
    },
    {
      label: 'a deleted-shaped id',
      uid: 'deleted:abc',
      provider: 'phone',
      expected: false,
    },
    {
      label: '28 characters with the custom provider',
      uid: 'a'.repeat(28),
      provider: 'custom',
      expected: false,
    },
    {
      label: '28 characters with the anonymous provider',
      uid: 'a'.repeat(28),
      provider: 'anonymous',
      expected: false,
    },
    {
      label: 'a missing uid',
      uid: undefined,
      provider: 'phone',
      expected: false,
    },
    {
      label: 'a numeric uid',
      uid: 12345678,
      provider: 'phone',
      expected: false,
    },
    {
      label: 'a missing provider',
      uid: 'a'.repeat(28),
      provider: undefined,
      expected: false,
    },
    {
      label: 'a non-string provider',
      uid: 'a'.repeat(28),
      provider: 42,
      expected: false,
    },
  ];

  it.each(cases)(
    'given $label > then linkable is $expected',
    ({ uid, provider, expected }) => {
      expect(
        isLinkableSecondaryLogin({
          uid,
          firebase: { sign_in_provider: provider },
        }),
      ).toBe(expected);
    },
  );

  it('given a token with no firebase claim at all > then it is not linkable', () => {
    expect(isLinkableSecondaryLogin({ uid: 'a'.repeat(28) })).toBe(false);
  });
});

describe('secondaryLoginLogLine', () => {
  const USER_ID = '507f191e810c19729de860ea';

  it('given an allowed sign-in > then writes the fixed key=value line with the account id', () => {
    expect(
      secondaryLoginLogLine({
        path: 'sign_in',
        outcome: 'allowed',
        provider: 'phone',
        userId: USER_ID,
      }),
    ).toBe(
      `firebase_secondary_login path=sign_in outcome=allowed reason=- provider=phone user=${USER_ID}`,
    );
  });

  it('given a refusal with no account > then names the reason and writes a dash for the account', () => {
    expect(
      secondaryLoginLogLine({
        path: 'guard',
        outcome: 'refused',
        reason: 'unlinked',
        provider: 'google.com',
      }),
    ).toBe(
      'firebase_secondary_login path=guard outcome=refused reason=unlinked provider=google.com user=-',
    );
  });

  it('given a provider containing a newline > then writes a dash, so the line cannot be split or extended', () => {
    expect(
      secondaryLoginLogLine({
        path: 'sign_in',
        outcome: 'refused',
        reason: 'unlinkable_uid',
        provider: 'evil\nx',
      }),
    ).toBe(
      'firebase_secondary_login path=sign_in outcome=refused reason=unlinkable_uid provider=- user=-',
    );
  });

  it('given a provider outside lowercase letters and dots > then writes a dash', () => {
    expect(
      secondaryLoginLogLine({
        path: 'sign_in',
        outcome: 'allowed',
        provider: 'Phone1',
        userId: USER_ID,
      }),
    ).toBe(
      `firebase_secondary_login path=sign_in outcome=allowed reason=- provider=- user=${USER_ID}`,
    );
  });

  it('given an account id that is not 24 lowercase hex characters > then writes a dash', () => {
    expect(
      secondaryLoginLogLine({
        path: 'sign_in',
        outcome: 'allowed',
        provider: 'phone',
        userId: 'not-hex',
      }),
    ).toBe(
      'firebase_secondary_login path=sign_in outcome=allowed reason=- provider=phone user=-',
    );
  });
});

describe('secondaryLoginRefused', () => {
  it('given a staging login that cannot sign in > then an unauthorized error asks the app to update, with a stable code', () => {
    const error = secondaryLoginRefused();

    expect(error).toBeInstanceOf(UnauthorizedException);
    expect(error.getResponse()).toEqual({
      code: 'APP_UPDATE_REQUIRED',
      message:
        "Sign-in isn't available in this version of the app. Please update GoGoCash from the store, then try again.",
    });
  });
});
