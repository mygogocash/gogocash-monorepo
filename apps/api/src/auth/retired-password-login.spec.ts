import {
  currentPasswordLoginOf,
  oldPasswordLoginsOf,
  passwordSignInRetired,
} from './retired-password-login';

describe('oldPasswordLoginsOf (#3664)', () => {
  it('queues a password login only id_password named (a LINE member who linked email)', () => {
    expect(
      oldPasswordLoginsOf(
        { id_firebase: 'line_a', provider: 'line', id_password: 'pw-a' },
        'pw-new',
      ),
    ).toEqual({ remove: ['pw-a'], retire: [] });
  });

  it("retires a password sign-up's main login instead of queueing it", () => {
    expect(
      oldPasswordLoginsOf(
        { id_firebase: 'pw-b', provider: 'password' },
        'pw-new',
      ),
    ).toEqual({ remove: [], retire: ['pw-b'] });
    expect(
      oldPasswordLoginsOf(
        { id_firebase: 'pw-b', provider: ' Password ', id_password: 'pw-b' },
        'pw-new',
      ),
    ).toEqual({ remove: [], retire: ['pw-b'] });
  });

  it('queues the linked login and retires the main one when a password sign-up has both', () => {
    expect(
      oldPasswordLoginsOf(
        { id_firebase: 'pw-b', provider: 'password', id_password: 'pw-c' },
        'pw-new',
      ),
    ).toEqual({ remove: ['pw-c'], retire: ['pw-b'] });
  });

  it('retires a password login that is also a linked Google or Facebook login', () => {
    expect(
      oldPasswordLoginsOf(
        {
          id_firebase: 'line_a',
          provider: 'line',
          id_google: 'g-1',
          id_password: 'g-1',
        },
        'pw-new',
      ),
    ).toEqual({ remove: [], retire: ['g-1'] });
    expect(
      oldPasswordLoginsOf(
        {
          id_firebase: 'line_a',
          provider: 'line',
          id_facebook: 'f-1',
          id_password: 'f-1',
        },
        'pw-new',
      ),
    ).toEqual({ remove: [], retire: ['f-1'] });
  });

  it('retires a Google sign-up main login too, and never lists the new login', () => {
    expect(
      oldPasswordLoginsOf(
        { id_firebase: 'g-main', provider: 'google.com' },
        undefined,
      ),
    ).toEqual({ remove: [], retire: ['g-main'] });
    expect(
      oldPasswordLoginsOf(
        { id_firebase: 'line_a', provider: 'line', id_password: ' pw-new ' },
        'pw-new',
      ),
    ).toEqual({ remove: [], retire: [] });
  });

  it('never lists a stand-in or an erased marker', () => {
    expect(
      oldPasswordLoginsOf(
        {
          id_firebase: 'telegram_1',
          provider: 'password',
          id_password: 'deleted:abc',
        },
        'pw-new',
      ),
    ).toEqual({ remove: [], retire: [] });
    expect(
      oldPasswordLoginsOf(
        {
          id_firebase: 'line_a',
          provider: 'line',
          id_password: 'email_a@b.co',
        },
        'pw-new',
      ),
    ).toEqual({ remove: [], retire: [] });
  });

  // #4430 item 1: every sign-in rewrites provider (auth.service.ts
  // signInFirebase), so a password sign-up whose last sign-in was Google
  // reads 'google.com' while its password still reaches it.
  it.each(['google.com', 'facebook.com', 'apple.com', 'phone', 'line'])(
    'retires the main login whatever the last sign-in wrote to provider (%s)',
    (provider) => {
      expect(
        oldPasswordLoginsOf({ id_firebase: 'pw-b', provider }, 'pw-new'),
      ).toEqual({ remove: [], retire: ['pw-b'] });
    },
  );

  it('PIN: a row with no recorded provider keeps its main login, as before', () => {
    for (const provider of [undefined, null, '', '   ', 42]) {
      expect(
        oldPasswordLoginsOf({ id_firebase: 'uid-legacy', provider }, 'pw-new'),
      ).toEqual({ remove: [], retire: [] });
    }
  });

  it('PIN: never lists the main login when it is the new address login', () => {
    expect(
      oldPasswordLoginsOf(
        { id_firebase: 'pw-b', provider: 'google.com' },
        'pw-b',
      ),
    ).toEqual({ remove: [], retire: [] });
  });
});

describe('passwordSignInRetired (#3664)', () => {
  const account = {
    id_password: 'pw-new',
    retired_password_uids: [' pw-old '],
  };

  it('is true for a password sign-in through a retired login', () => {
    expect(passwordSignInRetired(account, 'pw-old', 'password')).toBe(true);
  });

  it('PIN-style: is false for any other provider on the same uid', () => {
    for (const provider of ['google.com', 'facebook.com', 'phone', undefined]) {
      expect(passwordSignInRetired(account, 'pw-old', provider)).toBe(false);
    }
  });

  it('is false when the uid is the account password login again', () => {
    expect(
      passwordSignInRetired(
        { id_password: 'pw-old', retired_password_uids: ['pw-old'] },
        'pw-old',
        'password',
      ),
    ).toBe(false);
  });

  it('is false for an unlisted uid, a missing or malformed list, a blank uid and no account', () => {
    expect(passwordSignInRetired(account, 'pw-new', 'password')).toBe(false);
    expect(
      passwordSignInRetired({ id_password: 'x' }, 'pw-old', 'password'),
    ).toBe(false);
    expect(
      passwordSignInRetired(
        { retired_password_uids: 'pw-old' },
        'pw-old',
        'password',
      ),
    ).toBe(false);
    expect(passwordSignInRetired(account, '  ', 'password')).toBe(false);
    expect(passwordSignInRetired(null, 'pw-old', 'password')).toBe(false);
  });
});

describe('currentPasswordLoginOf (#3664)', () => {
  it('is id_password when the account has one, even a uid an email change retired', () => {
    expect(
      currentPasswordLoginOf({
        id_firebase: 'line_a',
        provider: 'line',
        id_password: 'pw-a',
        retired_password_uids: ['pw-a'],
      }),
    ).toBe('pw-a');
  });

  it("is a password sign-up's main login, trimmed, with the provider in any case", () => {
    expect(
      currentPasswordLoginOf({ id_firebase: ' pw-b ', provider: ' Password ' }),
    ).toBe('pw-b');
  });

  it('is empty when an email change retired the main login and nothing replaced it', () => {
    expect(
      currentPasswordLoginOf({
        id_firebase: 'pw-b',
        provider: 'password',
        retired_password_uids: ['pw-b'],
      }),
    ).toBe('');
  });

  it('is empty for a non-password provider with no id_password', () => {
    expect(
      currentPasswordLoginOf({ id_firebase: 'g-1', provider: 'google.com' }),
    ).toBe('');
  });

  it('is empty for no account, and for an account with no fields', () => {
    expect(currentPasswordLoginOf(null)).toBe('');
    expect(currentPasswordLoginOf(undefined)).toBe('');
    expect(currentPasswordLoginOf({})).toBe('');
  });

  it('ignores a non-string id_password and falls back to the main login', () => {
    expect(
      currentPasswordLoginOf({
        id_password: 42,
        id_firebase: 'pw-c',
        provider: 'password',
      }),
    ).toBe('pw-c');
  });
});
