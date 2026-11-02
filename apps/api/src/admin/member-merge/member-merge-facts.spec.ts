import {
  memberMergeDeletion,
  memberMergeMarket,
  memberMergeSignInMethods,
} from './member-merge-facts';

/** #4336 slice A: the pure rules behind three facts on the compare sheet. */
describe('member merge facts (#4336)', () => {
  describe('memberMergeSignInMethods', () => {
    it.each([
      [
        'an Apple registration',
        { id_firebase: 'uid-1', provider: 'apple.com' },
        ['apple'],
      ],
      [
        'a Google registration',
        { id_firebase: 'uid-1', provider: 'google.com' },
        ['google'],
      ],
      [
        'an email and password registration',
        { id_firebase: 'uid-1', provider: 'password' },
        ['email'],
      ],
      [
        'a Firebase phone registration',
        { id_firebase: 'uid-1', provider: 'phone' },
        ['phone'],
      ],
      [
        'a LINE registration (stand-in Firebase id)',
        { id_firebase: 'line_U1', provider: 'line', id_line: 'U1' },
        ['line'],
      ],
      [
        'an email stand-in that never signed in with Firebase',
        { id_firebase: 'email_a@b.c', provider: 'password' },
        [],
      ],
      [
        'an erased login',
        { id_firebase: 'deleted:uid-1', provider: 'apple.com' },
        [],
      ],
      [
        'linked logins in the contract order',
        {
          id_firebase: 'uid-1',
          provider: 'apple.com',
          id_google: 'g1',
          id_password: 'p1',
          id_line: 'U1',
          verified_phone_e164: '+66812345678',
        },
        ['email', 'phone', 'line', 'google', 'apple'],
      ],
      [
        'a legacy local mobile the phone lookup still finds',
        { id_firebase: 'telegram_1', mobile: '0812345678' },
        ['phone'],
      ],
      [
        'a padded mobile the exact lookup cannot find',
        { id_firebase: 'telegram_1', mobile: ' 0812345678' },
        [],
      ],
      // The contract has no name for these two yet; they still sign in.
      [
        'Facebook and Telegram only',
        {
          id_firebase: 'uid-1',
          provider: 'facebook.com',
          id_facebook: 'f1',
          id_telegram: 't1',
        },
        [],
      ],
    ])('%s', (_name, user, methods) => {
      expect(memberMergeSignInMethods({ _id: 'x', ...user })).toEqual(methods);
    });
  });

  describe('memberMergeMarket', () => {
    it('reads no stored market as null (Thailand by the storage contract), and any value upper case', () => {
      expect(memberMergeMarket({ _id: 'x' })).toBeNull();
      expect(memberMergeMarket({ _id: 'x', market: '  ' })).toBeNull();
      expect(memberMergeMarket({ _id: 'x', market: 'th' })).toBe('TH');
      expect(memberMergeMarket({ _id: 'x', market: 'Vietnam' })).toBe(
        'VIETNAM',
      );
    });
  });

  describe('memberMergeDeletion', () => {
    it('is erased once personal data is removed, scheduled once asked for, else none', () => {
      const at = new Date('2026-10-01T00:00:00Z');
      expect(memberMergeDeletion({ _id: 'x' })).toBe('none');
      expect(memberMergeDeletion({ _id: 'x', deletion_requested_at: at })).toBe(
        'scheduled',
      );
      expect(
        memberMergeDeletion({ _id: 'x', deletion_scheduled_for: at }),
      ).toBe('scheduled');
      expect(
        memberMergeDeletion({
          _id: 'x',
          deletion_scheduled_for: at,
          anonymized_at: at,
        }),
      ).toBe('erased');
    });
  });
});
