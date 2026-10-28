import { phoneSignInNumberReplaced } from './replaced-phone-login';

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
