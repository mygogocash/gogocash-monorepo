import {
  hasAnySignInMethod,
  isCountedMobile,
  type SignInFields,
} from './sign-in-methods';

const LIVE_UID = '7Xk2mQpLrS3tUv9wYz';
const NO_ENV = {} as NodeJS.ProcessEnv;
const READ_PRIMARY_ON = {
  USER_IDENTITIES_READ_PRIMARY: 'true',
} as NodeJS.ProcessEnv;

/** The rule reads only the sign-in fields, so other document fields pass through unread. */
const member = (fields: Record<string, unknown>): SignInFields => fields;

describe('hasAnySignInMethod', () => {
  it.each<[string, Record<string, unknown>]>([
    ['a real Firebase uid', { id_firebase: LIVE_UID }],
    ['id_google', { id_firebase: 'email_6f2c', id_google: 'google-uid' }],
    ['id_facebook', { id_firebase: 'email_6f2c', id_facebook: 'facebook-uid' }],
    ['id_password', { id_firebase: 'email_6f2c', id_password: 'password-uid' }],
    [
      'verified_phone_e164',
      { id_firebase: 'email_6f2c', verified_phone_e164: '+66812345678' },
    ],
    ['id_line', { id_firebase: 'line_U9f', id_line: 'U9f' }],
    ['id_telegram', { id_firebase: 'telegram_42', id_telegram: '42' }],
    ['a line_ id_firebase', { id_firebase: 'line_123' }],
    ['a telegram_ id_firebase', { id_firebase: 'telegram_42' }],
  ])('given only %s > then the member can sign in', (_method, fields) => {
    expect(hasAnySignInMethod(member(fields), [], NO_ENV)).toBe(true);
  });

  it.each<[string, Record<string, unknown>]>([
    ['email_', { id_firebase: 'email_6f2c' }],
    ['deleted:', { id_firebase: 'deleted:6f2c' }],
    ['email_ with surrounding spaces', { id_firebase: '  email_6f2c  ' }],
  ])(
    'given only a stand-in id_firebase (%s) > then the member cannot sign in',
    (_prefix, fields) => {
      expect(hasAnySignInMethod(member(fields), [], NO_ENV)).toBe(false);
    },
  );

  it("given id_firebase 'minipay:<address>' > then the member can sign in through MiniPay", () => {
    expect(
      hasAnySignInMethod(
        member({ id_firebase: 'minipay:0xabc123' }),
        [],
        NO_ENV,
      ),
    ).toBe(true);
  });

  it.each<[string, Record<string, unknown>]>([
    ['email', { email: 'member@example.com' }],
    ['provider', { provider: 'line' }],
    ['firebase_phone_uids', { firebase_phone_uids: ['+66812345678'] }],
    ['address', { address: '0xabc123' }],
  ])('given only %s > then the member cannot sign in', (_field, fields) => {
    expect(hasAnySignInMethod(member(fields), [], NO_ENV)).toBe(false);
  });

  it('given a MiniPay row and USER_IDENTITIES_READ_PRIMARY is true > then the member can sign in', () => {
    expect(
      hasAnySignInMethod(
        member({ id_firebase: 'email_6f2c' }),
        [{ provider: 'minipay' }],
        READ_PRIMARY_ON,
      ),
    ).toBe(true);
  });

  it.each<[string, NodeJS.ProcessEnv]>([
    ['is unset', NO_ENV],
    ['is TRUE', { USER_IDENTITIES_READ_PRIMARY: 'TRUE' } as NodeJS.ProcessEnv],
    ['is 1', { USER_IDENTITIES_READ_PRIMARY: '1' } as NodeJS.ProcessEnv],
  ])(
    'given a MiniPay row and USER_IDENTITIES_READ_PRIMARY %s > then the row does not count',
    (_state, env) => {
      expect(
        hasAnySignInMethod(
          member({ id_firebase: 'email_6f2c' }),
          [{ provider: 'minipay' }],
          env,
        ),
      ).toBe(false);
    },
  );

  it('given only non-MiniPay identity rows > then none of them count', () => {
    expect(
      hasAnySignInMethod(
        member({ id_firebase: 'email_6f2c' }),
        [
          { provider: 'line' },
          { provider: 'telegram' },
          { provider: 'google' },
        ],
        READ_PRIMARY_ON,
      ),
    ).toBe(false);
  });

  it.each<[string, boolean]>([
    ['0812345678', true],
    ['+66812345678', true],
    [' 0812345678 ', false],
    ['tel:0812345678', false],
    ['abc', false],
  ])(
    'given mobile %s > then the legacy phone fallback answers %s',
    (mobile, expected) => {
      expect(
        hasAnySignInMethod(
          member({ id_firebase: 'email_6f2c', mobile }),
          [],
          NO_ENV,
        ),
      ).toBe(expected);
    },
  );

  it('given blank sign-in values > then they do not count', () => {
    expect(
      hasAnySignInMethod(
        member({
          id_firebase: '  ',
          id_google: '',
          id_line: ' ',
          verified_phone_e164: '   ',
          mobile: '',
        }),
        [],
        NO_ENV,
      ),
    ).toBe(false);
  });
});

describe('isCountedMobile', () => {
  it.each<[unknown, boolean]>([
    ['0812345678', true],
    ['+66812345678', true],
    [' 0812345678 ', false],
    ['tel:0812345678', false],
    ['', false],
    [null, false],
    [812345678, false],
  ])('given mobile %p > then isCountedMobile answers %s', (value, expected) => {
    expect(isCountedMobile(value)).toBe(expected);
  });
});
