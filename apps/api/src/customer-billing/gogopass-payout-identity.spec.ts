import {
  PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS,
  PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS,
} from '@gogocash/contracts';

import { canonicalGoGoPassPayoutAccount } from './gogopass-payout-identity';

/**
 * One GoGoPass trial waiver per payout bank account: the identity must merge
 * every spelling of one account (so a member cannot farm waivers) and must
 * fail closed (null = no waiver) on anything it cannot read in full.
 */
describe('canonicalGoGoPassPayoutAccount', () => {
  describe('digits only, whatever the formatting', () => {
    it.each([
      ['123-4-56789-0', '1234567890'],
      [' 123 456 7890 ', '1234567890'],
      ['123.456.7890', '1234567890'],
      ['Acc: 123/456/7890', '1234567890'],
    ])('%j → %s', (input, expected) => {
      expect(canonicalGoGoPassPayoutAccount(input)).toBe(expected);
    });

    it('keeps leading zeros (they are part of the account)', () => {
      expect(canonicalGoGoPassPayoutAccount('0012345678')).toBe('0012345678');
    });
  });

  describe('non-ASCII digits a Thai member may type', () => {
    it('reads full-width digits through NFKC', () => {
      expect(canonicalGoGoPassPayoutAccount('１２３４５６７８９０')).toBe(
        '1234567890',
      );
    });

    it('reads Thai digits', () => {
      expect(canonicalGoGoPassPayoutAccount('๑๒๓๔๕๖๗๘๙๐')).toBe('1234567890');
    });

    it('reads Arabic-Indic and Extended Arabic-Indic digits', () => {
      expect(canonicalGoGoPassPayoutAccount('١٢٣٤٥٦٧٨٩٠')).toBe('1234567890');
      expect(canonicalGoGoPassPayoutAccount('۱۲۳۴۵۶۷۸۹۰')).toBe('1234567890');
    });

    it('merges a mixed-script spelling with the ASCII one', () => {
      expect(canonicalGoGoPassPayoutAccount('๑๒๓-456-７８９0')).toBe(
        canonicalGoGoPassPayoutAccount('1234567890'),
      );
    });

    it('refuses a digit from an unmapped script instead of dropping it', () => {
      // Devanagari ५ is a decimal digit (\p{Nd}) the mapping does not cover;
      // dropping it would fingerprint only part of the number.
      expect(canonicalGoGoPassPayoutAccount('12345६7890')).toBeNull();
      // Bengali digits likewise.
      expect(canonicalGoGoPassPayoutAccount('১২৩৪৫৬৭৮৯০')).toBeNull();
    });
  });

  describe('Thai mobile numbers are one identity with their 10-digit form', () => {
    it.each([
      ['+66 81 234 5678', '0812345678'],
      ['66812345678', '0812345678'],
      ['812345678', '0812345678'],
      ['081-234-5678', '0812345678'],
    ])('%j → %s', (input, expected) => {
      expect(canonicalGoGoPassPayoutAccount(input)).toBe(expected);
    });

    it('leaves a 9-digit number that already starts with 0 alone', () => {
      expect(canonicalGoGoPassPayoutAccount('012345678')).toBe('012345678');
    });

    it('leaves a 10-digit number starting 66 alone (not a +66 mobile)', () => {
      expect(canonicalGoGoPassPayoutAccount('6612345678')).toBe('6612345678');
    });

    it('accepted tradeoff: an 11-digit account starting 66 reads as the mobile', () => {
      expect(canonicalGoGoPassPayoutAccount('66123456789')).toBe('0123456789');
    });
  });

  describe('length bounds (fail closed)', () => {
    it('accepts exactly the minimum and maximum digit counts', () => {
      const min = '1'.repeat(PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS);
      const max = '1'.repeat(PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS);
      expect(canonicalGoGoPassPayoutAccount(min)).toBe(min);
      expect(canonicalGoGoPassPayoutAccount(max)).toBe(max);
    });

    it('refuses one digit too few or too many', () => {
      expect(
        canonicalGoGoPassPayoutAccount(
          '1'.repeat(PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS - 1),
        ),
      ).toBeNull();
      expect(
        canonicalGoGoPassPayoutAccount(
          '1'.repeat(PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS + 1),
        ),
      ).toBeNull();
    });

    it('counts digits, not characters, against the bounds', () => {
      expect(canonicalGoGoPassPayoutAccount('1-2-3')).toBeNull();
      expect(canonicalGoGoPassPayoutAccount('1 2 3 4')).toBe('1234');
    });

    it.each(['', '   ', 'no digits here', '---', 'บัญชี'])(
      'refuses input with no digits: %j',
      (input) => {
        expect(canonicalGoGoPassPayoutAccount(input)).toBeNull();
      },
    );
  });

  it('is idempotent on its own output', () => {
    for (const input of ['+66 81 234 5678', '๑๒๓๔๕๖๗๘๙๐', '0012345678']) {
      const once = canonicalGoGoPassPayoutAccount(input);
      expect(once).not.toBeNull();
      expect(canonicalGoGoPassPayoutAccount(once as string)).toBe(once);
    }
  });
});
