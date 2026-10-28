import {
  otherProviderOnPhoneLogin,
  phoneSignInNumberReplaced,
  phoneSignUpLoginWithOtherProvider,
} from './replaced-phone-login';

describe('phoneSignInNumberReplaced (#2816)', () => {
  const moved = { verified_phone_e164: '+66899999999' };

  it('given a phone sign-in whose number is not the verified phone > then it is refused', () => {
    expect(phoneSignInNumberReplaced(moved, 'phone', '+66812345678')).toBe(
      true,
    );
  });

  it('given a phone sign-in with the verified phone > then it is not refused', () => {
    expect(phoneSignInNumberReplaced(moved, 'phone', '+66899999999')).toBe(
      false,
    );
    expect(
      phoneSignInNumberReplaced(
        { verified_phone_e164: ' +66899999999 ' },
        'phone',
        '+66899999999',
      ),
    ).toBe(false);
  });

  it("given an account with no verified phone > then it keeps today's path", () => {
    for (const verified of [undefined, null, '', '   ', 66812345678]) {
      expect(
        phoneSignInNumberReplaced(
          { verified_phone_e164: verified },
          'phone',
          '+66812345678',
        ),
      ).toBe(false);
    }
  });

  it('given a phone token with no number > then it is not refused here', () => {
    for (const phoneNumber of [undefined, null, '']) {
      expect(phoneSignInNumberReplaced(moved, 'phone', phoneNumber)).toBe(
        false,
      );
    }
  });

  it('given any other provider on an account that moved > then it is not refused', () => {
    for (const provider of [
      'password',
      'google.com',
      'facebook.com',
      'apple.com',
      undefined,
    ]) {
      expect(phoneSignInNumberReplaced(moved, provider, '+66812345678')).toBe(
        false,
      );
    }
  });

  it('given no account > then it is not refused', () => {
    expect(phoneSignInNumberReplaced(null, 'phone', '+66812345678')).toBe(
      false,
    );
    expect(phoneSignInNumberReplaced(undefined, 'phone', '+66812345678')).toBe(
      false,
    );
  });
});

describe('phoneSignUpLoginWithOtherProvider (#2816)', () => {
  const signUp = { id_firebase: 'phone-login-p', provider: 'phone' };

  it('given a non-phone sign-in on a phone sign-up own login > then it is refused', () => {
    for (const provider of [
      'password',
      'google.com',
      'facebook.com',
      'apple.com',
      undefined,
    ]) {
      expect(
        phoneSignUpLoginWithOtherProvider(signUp, 'phone-login-p', provider),
      ).toBe(true);
    }
    expect(
      phoneSignUpLoginWithOtherProvider(
        { id_firebase: 'phone-login-p', provider: ' Phone ' },
        'phone-login-p',
        'password',
      ),
    ).toBe(true);
  });

  it('given a phone or custom-token sign-in > then it is not refused', () => {
    for (const provider of ['phone', 'custom']) {
      expect(
        phoneSignUpLoginWithOtherProvider(signUp, 'phone-login-p', provider),
      ).toBe(false);
    }
  });

  it('given another login of the account, or an account that did not sign up by phone > then it is not refused', () => {
    expect(
      phoneSignUpLoginWithOtherProvider(
        signUp,
        'linked-google-uid',
        'google.com',
      ),
    ).toBe(false);
    for (const provider of ['google.com', 'password', 'line', undefined, '']) {
      expect(
        phoneSignUpLoginWithOtherProvider(
          { id_firebase: 'login-x', provider },
          'login-x',
          'password',
        ),
      ).toBe(false);
    }
    expect(
      phoneSignUpLoginWithOtherProvider(null, 'phone-login-p', 'password'),
    ).toBe(false);
    expect(phoneSignUpLoginWithOtherProvider(signUp, '', 'password')).toBe(
      false,
    );
  });
});

describe('otherProviderOnPhoneLogin (#2816)', () => {
  it('given a non-phone sign-in whose login holds a phone number > then it is true', () => {
    for (const provider of [
      'password',
      'google.com',
      'facebook.com',
      'apple.com',
      undefined,
    ]) {
      expect(otherProviderOnPhoneLogin(provider, '+66812345678')).toBe(true);
    }
  });

  it('given a phone or custom-token sign-in, or a login with no number > then it is false', () => {
    expect(otherProviderOnPhoneLogin('phone', '+66812345678')).toBe(false);
    expect(otherProviderOnPhoneLogin('custom', '+66812345678')).toBe(false);
    for (const phoneNumber of [undefined, null, '', '   ']) {
      expect(otherProviderOnPhoneLogin('password', phoneNumber)).toBe(false);
    }
  });
});
