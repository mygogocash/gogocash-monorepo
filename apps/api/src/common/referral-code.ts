import { randomInt } from 'crypto';

export type ReferralCodeFormat = {
  alphabet: string;
  length: number;
};

/**
 * Crockford Base32: the digits plus the uppercase letters plus, minus the four
 * that people misread or mistype — I, L, O and U. Excluding U also keeps
 * generated codes clear of accidental profanity.
 */
const CROCKFORD_BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * The single knob for referral code shape. 6 Crockford characters gives ~1.07
 * billion codes while staying short enough to read aloud. Switching to, say,
 * `{ alphabet: '0123456789', length: 4 }` changes the whole system — generation,
 * validation and lookup all read this one value.
 */
export const REFERRAL_CODE_FORMAT: ReferralCodeFormat = {
  alphabet: CROCKFORD_BASE32,
  length: 6,
};

/** Longest user-typed value we will even look at, before it reaches a query. */
const MAX_INPUT_LENGTH = 64;

/** Crockford's documented decoding rule for the excluded look-alikes. */
const LOOKALIKE_REPLACEMENTS: ReadonlyArray<[RegExp, string]> = [
  [/O/g, '0'],
  [/[IL]/g, '1'],
];

/**
 * A fresh random code. Uses `crypto.randomInt` rather than `Math.random` — a
 * referral code is guessable by design, so the generator must not also be
 * predictable. `randomInt` is uniform, so no modulo bias across the alphabet.
 */
export function generateReferralCode(
  format: ReferralCodeFormat = REFERRAL_CODE_FORMAT,
): string {
  const { alphabet, length } = format;
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += alphabet[randomInt(0, alphabet.length)];
  }
  return code;
}

/**
 * Fold a user-typed code into its canonical stored form: uppercase, separators
 * dropped, look-alikes mapped. Returns '' for anything unusable so callers can
 * treat "no code" and "junk code" identically — neither should ever block a
 * sign-up. The length guard keeps oversized input away from Mongo.
 */
export function normalizeReferralCode(value?: string | null): string {
  if (typeof value !== 'string') {
    return '';
  }

  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_INPUT_LENGTH) {
    return '';
  }

  const compact = trimmed.toUpperCase().replace(/[^0-9A-Z]/g, '');
  return LOOKALIKE_REPLACEMENTS.reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    compact,
  );
}
