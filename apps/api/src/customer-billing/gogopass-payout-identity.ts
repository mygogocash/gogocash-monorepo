import {
  PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS,
  PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS,
} from '@gogocash/contracts';

/**
 * Canonical identity of the account a withdrawal pays to, for the GoGoPass
 * rule "one trial waiver per payout bank account" (owner decision).
 *
 * The identity is the account number's digits alone; the bank name is not
 * part of it. Staff pay bank transfers by hand from the free text a member
 * typed, and a bank name has no canonical spelling: an alias table read
 * 'BKK Bank' as Kasikorn ('bkkbank' contains 'kbank') and let a branch
 * suffix change the match, splitting one real account into one identity per
 * spelling, each earning another trial waiver.
 *
 * - Digits: NFKC (full-width digits), Thai and Arabic-Indic digits mapped to
 *   ASCII, then every other character dropped; 4 to 20 digits.
 * - A Thai mobile reads as its 10-digit form whatever bank name came with it
 *   ('+66 81 234 5678', '66812345678' and '812345678' are '0812345678'), so
 *   a PromptPay mobile and the same number typed as a bank account are one
 *   identity in one digits space.
 *
 * Tradeoff (accepted): accounts at two different banks that share the same
 * digits, or an 11-digit account starting '66' and the mobile it would read
 * as, are one identity. Such a match only denies a ฿20 trial waiver (fails
 * closed); it never grants one and never affects the payout itself. Keeping
 * the bank in the identity instead would hand out a waiver per spelling.
 *
 * Fails closed: null means the caller grants no trial waiver (no digits, too
 * few or too many, or a digit from a script this does not map, which is
 * refused rather than dropped so part of a number is never fingerprinted).
 */

/** Zero of each non-ASCII decimal digit block a Thai member may type. */
const MAPPED_DIGIT_ZEROS = [
  0x0e50, // Thai ๐-๙
  0x0660, // Arabic-Indic
  0x06f0, // Extended Arabic-Indic
] as const;

const DECIMAL_DIGIT = /\p{Nd}/u;

/** Every digit read as ASCII, or null when one cannot be read. */
function asciiDigits(raw: string): string | null {
  let digits = '';
  for (const char of raw.normalize('NFKC')) {
    if (char >= '0' && char <= '9') {
      digits += char;
      continue;
    }
    if (!DECIMAL_DIGIT.test(char)) continue;
    const codePoint = char.codePointAt(0) ?? 0;
    const zero = MAPPED_DIGIT_ZEROS.find(
      (candidate) => codePoint >= candidate && codePoint <= candidate + 9,
    );
    if (zero === undefined) return null;
    digits += String(codePoint - zero);
  }
  return digits;
}

/** A Thai mobile in its 10-digit form; any other number unchanged. */
function thaiMobileDigits(digits: string): string {
  if (digits.length === 11 && digits.startsWith('66')) {
    return `0${digits.slice(2)}`;
  }
  if (digits.length === 9 && !digits.startsWith('0')) return `0${digits}`;
  return digits;
}

/** The canonical digits of a payout account, or null (fail closed). */
export function canonicalGoGoPassPayoutAccount(
  accountNumber: string,
): string | null {
  const digits = asciiDigits(accountNumber);
  if (
    digits === null ||
    digits.length < PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS ||
    digits.length > PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS
  ) {
    return null;
  }
  return thaiMobileDigits(digits);
}
