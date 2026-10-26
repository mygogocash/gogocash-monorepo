import {
  UNIQUE_SPARSE_CONTACT_FIELDS,
  isBlankContactValue,
  isDuplicateKeyError,
  routeBlankContactsToUnset,
} from './unique-contact-fields';

/**
 * #2812 — production `users` carries UNIQUE sparse `email_1`, `mobile_1` and
 * `uniq_user_verified_phone_e164`. A sparse index skips only documents where
 * the field is MISSING; `''` and `null` are both indexed values, so the first
 * account written with either claims it and every later one fails with E11000.
 * A cleared contact must therefore leave the document, never be blanked.
 */
describe('unique-contact-fields (#2812)', () => {
  it('covers exactly the unique sparse contact fields on the User schema', () => {
    expect([...UNIQUE_SPARSE_CONTACT_FIELDS]).toEqual([
      'email',
      'mobile',
      'verified_phone_e164',
    ]);
  });

  describe('isBlankContactValue', () => {
    it.each([[''], ['   '], ['\t\n'], [null]])(
      'given %j > then it is a clear',
      (value) => {
        expect(isBlankContactValue(value)).toBe(true);
      },
    );

    it.each([['a@b.co'], [' 0812345678 '], [undefined], [0]])(
      'given %j > then it is not a clear',
      (value) => {
        expect(isBlankContactValue(value)).toBe(false);
      },
    );
  });

  describe('routeBlankContactsToUnset', () => {
    it('given a blank top-level contact > then it moves to $unset', () => {
      expect(
        routeBlankContactsToUnset({ email: '', mobile: '  ', username: 'x' }),
      ).toEqual({ username: 'x', $unset: { email: '', mobile: '' } });
    });

    it('given a null contact inside $set > then it moves to $unset (sparse indexes null)', () => {
      expect(
        routeBlankContactsToUnset({
          $set: { verified_phone_e164: null, gender: 'f' },
        }),
      ).toEqual({
        $set: { gender: 'f' },
        $unset: { verified_phone_e164: '' },
      });
    });

    it('given an existing $unset > then it merges rather than replaces', () => {
      expect(
        routeBlankContactsToUnset({ email: '', $unset: { id_line: '' } }),
      ).toEqual({ $unset: { id_line: '', email: '' } });
    });

    it('given a $set left empty > then it drops the empty operator', () => {
      expect(routeBlankContactsToUnset({ $set: { mobile: '' } })).toEqual({
        $unset: { mobile: '' },
      });
    });

    it('given the same field at the top level and in $set > then the top-level value wins and the $set copy is dropped', () => {
      expect(
        routeBlankContactsToUnset({ email: 'a@b.co', $set: { email: '' } }),
      ).toEqual({ email: 'a@b.co' });
    });

    it('given a blank top-level contact and a value for it in $set > then the top-level blank wins and only $unset carries it', () => {
      expect(
        routeBlankContactsToUnset({ email: '', $set: { email: 'a@b.co' } }),
      ).toEqual({ $unset: { email: '' } });
    });

    it('given an undefined top-level key (not provided) > then a blank in $set is still unset', () => {
      expect(
        routeBlankContactsToUnset({ email: undefined, $set: { email: '' } }),
      ).toEqual({ $unset: { email: '' } });
    });

    it('given a real $set value and a blank $set value on other fields > then the real value stays in $set', () => {
      expect(
        routeBlankContactsToUnset({ $set: { email: 'a@b.co', mobile: '' } }),
      ).toEqual({ $set: { email: 'a@b.co' }, $unset: { mobile: '' } });
    });

    it('given no blank contact > then it returns the same object untouched', () => {
      const update = { email: 'a@b.co', mobile: undefined, username: '' };
      expect(routeBlankContactsToUnset(update)).toBe(update);
    });
  });

  describe('isDuplicateKeyError', () => {
    it.each([[{ code: 11000 }], [{ code: 11001 }]])(
      'given %j > then true',
      (err) => {
        expect(isDuplicateKeyError(err)).toBe(true);
      },
    );

    it.each([[null], [new Error('x')], [{ code: 121 }]])(
      'given %j > then false',
      (err) => {
        expect(isDuplicateKeyError(err)).toBe(false);
      },
    );
  });
});
