/**
 * #2229 decision 1 (founder, 13 Nov 2026): `usermycashbacks.buyerId` and
 * `conversions.aff_sub1` get one keyed hash, applied the same way to both, so
 * the reward join keeps working. For a MyCashBack buyer both hold `tmn.` plus the
 * member's phone number.
 *
 * Pure functions, no I/O and no environment: the migration script
 * (migrate-mycashback-buyer-id-hash.ts) and the Minimise script's phone count
 * share them, and a future runtime caller could too.
 *
 * THE SHAPE IS THE POINT. The reward reconciler recognises a MyCashback id by
 * `/^[a-z]+\.\d+$/` and an allowlist of prefixes (`isMyCashbackConversion` in
 * legacy-reward-reconciliation.ts, and `readMyCashbackLinks` in
 * legacy-reward-reconciliation.mongo.ts). A hash with a letter in it would stop
 * being recognised, and its rows would be quarantined: that file records that
 * 28,067 such rows once blocked every quest payout. So the hash keeps
 * the prefix and is written as digits: `tmn.` and 32 of them.
 *
 * 32 digits also marks a value as already hashed. A phone has at most 15 digits
 * (E.164), so a run that finds 32 can skip the value, and a second run never
 * hashes a hash.
 */
import { createHmac } from 'node:crypto';

/** The environment variable the migration reads the key from. Never a flag. */
export const HASH_KEY_ENV = 'MYCASHBACK_BUYER_ID_HASH_KEY';

/**
 * The prefixes whose ids carry a phone: `MYCASHBACK_BUYER_PREFIXES` in the
 * reward reconciler. A spec compares the two, so a prefix added there without a
 * decision here fails a test.
 */
export const BUYER_ID_PREFIXES: readonly string[] = ['tmn'];

/** Digits in a hashed id. 10^32 is about 2^106: no two of 1.4 million collide in practice. */
export const HASHED_DIGITS = 32;

export type BuyerIdClass =
  /** An id with a phone in it: this is what the migration rewrites. */
  | 'plain'
  /** Already hashed: left alone. */
  | 'hashed'
  /** The right shape, a prefix nobody has decided about: counted, not rewritten. */
  | 'other_prefix'
  /** Padded or upper case: a reader somewhere treats it as a phone id, so a person decides. */
  | 'look_alike'
  /**
   * Begins like a phone id, after any padding and in any case, and is none: a space
   * or a dash inside the number, a sign, a trailing letter, digits of another
   * script, nothing after the dot. The repository's own personal-data rule
   * (`MYCASHBACK_PHONE_SUB`) treats every one as phone-bearing, so it is counted in
   * the report and never rewritten: a person decides.
   */
  | 'tmn_other'
  /** Anything else: a member id, free text, a number. */
  | 'other';

export class HashKeyError extends Error {
  override name = 'HashKeyError';
}

export class HashInputError extends Error {
  override name = 'HashInputError';
}

// The absolute end of the text. `$` is not used: in Mongo's regex engine it also
// matches before a final newline, in JavaScript it does not, and these sources run
// on both. `(?![\s\S])` means the same in each.
const END = '(?![\\s\\S])';
const PREFIXES = BUYER_ID_PREFIXES.join('|');

// WHITE SPACE, SPELLED OUT. JavaScript's `\s` and `trim()` know 25 characters in
// the BMP: the six ASCII ones and 19 more (the no-break space, the byte order
// mark, the line and paragraph separators, the ideographic space, the en and em
// spaces, and so on). MongoDB's regex engine (PCRE2, without UCP) reads `\s` as the
// six ASCII ones only. The reward reconciler and Transactions `trim()` an id before
// they join on it, so a value padded with one of the 19 joined a phone id there and
// was invisible to a server filter that said `\s`: the census counted nothing, an
// apply was not refused, and a join that works today was lost (#2229 reviews).
//
// So the class holds the characters themselves: `\s` for the ASCII ones and the
// other 19 as real characters, and one source string means the same on both
// engines. They are built from code points because an escape typed into a source
// file can be turned into an invisible character by an editor, and nobody can
// review that. A spec lists the same code points by hand and proves the list
// against the engine over the whole BMP.
const NON_ASCII_WHITE_SPACE = [
  0x00a0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006,
  0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
  0xfeff,
];
const WHITE_SPACE = `[\\s${String.fromCharCode(...NON_ASCII_WHITE_SPACE)}]`;

/** Plain: `tmn.` and digits, not exactly 32 of them. Case and spaces are exact. */
export const PLAIN_BUYER_ID_REGEX = `^(?:${PREFIXES})\\.(?!\\d{${HASHED_DIGITS}}${END})\\d+${END}`;
/** Hashed: `tmn.` and exactly 32 digits. */
export const HASHED_BUYER_ID_REGEX = `^(?:${PREFIXES})\\.\\d{${HASHED_DIGITS}}${END}`;
/** Every spelling of a phone id, case-insensitive (use with the `i` option): plain, hashed and the look-alikes. */
export const LOOK_ALIKE_BUYER_ID_REGEX = `^${WHITE_SPACE}*(?:${PREFIXES})\\.\\d+${WHITE_SPACE}*${END}`;
/**
 * Begins like a phone id (use with the `i` option): any padding, the prefix and
 * the dot, whatever follows. Every phone-shaped value matches it, so the census
 * reports `tmn_other` as this count minus the phone-shaped ones.
 */
export const TMN_PREFIXED_BUYER_ID_REGEX = `^${WHITE_SPACE}*(?:${PREFIXES})\\.`;

/**
 * Still carries a phone (use with the `i` option): any phone-shaped spelling
 * except an id with exactly 32 digits, which only a hash has. The Minimise
 * script counts these in the rows it strips.
 */
export const PHONE_BEARING_BUYER_ID_REGEX = `^${WHITE_SPACE}*(?:${PREFIXES})\\.(?!\\d{${HASHED_DIGITS}}${WHITE_SPACE}*${END})\\d+${WHITE_SPACE}*${END}`;
/** The right shape with a prefix that is not one of ours: letters, a dot, digits. */
export const OTHER_PREFIX_BUYER_ID_REGEX = `^(?!(?:${PREFIXES})\\.)[a-z]+\\.\\d+${END}`;

const PLAIN = new RegExp(PLAIN_BUYER_ID_REGEX);
const HASHED = new RegExp(HASHED_BUYER_ID_REGEX);
const LOOK_ALIKE = new RegExp(LOOK_ALIKE_BUYER_ID_REGEX, 'i');
const OTHER_PREFIX = new RegExp(OTHER_PREFIX_BUYER_ID_REGEX);
const TMN_PREFIXED = new RegExp(TMN_PREFIXED_BUYER_ID_REGEX, 'i');

export function classifyBuyerId(value: unknown): BuyerIdClass {
  if (typeof value !== 'string') return 'other';
  if (HASHED.test(value)) return 'hashed';
  if (PLAIN.test(value)) return 'plain';
  if (LOOK_ALIKE.test(value)) return 'look_alike';
  if (OTHER_PREFIX.test(value)) return 'other_prefix';
  if (TMN_PREFIXED.test(value)) return 'tmn_other';
  return 'other';
}

/**
 * A key that is only a shorter block written again and again: `ab12ab12...`, the
 * 16-digit blocks of an example, one half of a good key doubled. Such a key has far
 * less in it than its length says, and the keys that this repository's own specs
 * once used are of this kind, so a key copied from them (or from an example) is
 * public. A random key is never one: the chance for 64 digits is about 16^-32.
 */
function repeatsAShorterBlock(digits: string): boolean {
  for (let size = 1; size <= digits.length / 2; size += 1) {
    if (
      digits.length % size === 0 &&
      digits.slice(0, size).repeat(digits.length / size) === digits
    ) {
      return true;
    }
  }
  return false;
}

/**
 * The key check values of the keys that this PR committed to its specs. Those keys
 * stay in the branch history, so anyone with the repository can read them, and the
 * parser refuses a key by its check value, not its text: it cannot match them in
 * any spelling. Two are periodic (refused by shape as well), four were valid to
 * every shape rule. The check value is 32 bits, so a fresh random key meets one of
 * these six with a chance of about 1.4 in a billion: the operator makes another.
 * Never add a value for a real key: this list is public.
 */
export const PUBLISHED_KEY_CHECK_VALUES: ReadonlySet<string> = new Set([
  '215469ee',
  'c259a202',
  '08493309',
  'ffe88f85',
  'f65f19d9',
  'f37b53f3',
]);

/**
 * At least 32 bytes, written as hex digits and nothing else (no spaces, no
 * quotes), with enough different digits to be random (8, counted in lower case),
 * not a shorter block repeated, and not one of the keys that were committed to
 * this PR's specs. No message carries the text it was given.
 */
export function parseHashKey(raw: string | undefined): Buffer {
  if (raw === undefined || raw === '') {
    throw new HashKeyError(`${HASH_KEY_ENV} is not set.`);
  }
  if (!/^[0-9a-fA-F]{64,}$/.test(raw) || raw.length % 2 !== 0) {
    throw new HashKeyError(
      `${HASH_KEY_ENV} must be an even number of at least 64 hexadecimal digits (32 bytes), with nothing around them. Make one with a secure random generator, for example "openssl rand -hex 32".`,
    );
  }
  if (new Set(raw.toLowerCase()).size < 8) {
    throw new HashKeyError(
      `${HASH_KEY_ENV} has too few different digits to be random. Make a new one with a secure random generator.`,
    );
  }
  if (repeatsAShorterBlock(raw.toLowerCase())) {
    throw new HashKeyError(
      `${HASH_KEY_ENV} repeats a shorter block of digits, so it is not random, and a key copied from an example is public. Make a new one with a secure random generator.`,
    );
  }
  const key = Buffer.from(raw, 'hex');
  if (PUBLISHED_KEY_CHECK_VALUES.has(keyCheckValue(key))) {
    throw new HashKeyError(
      `${HASH_KEY_ENV} is a key that was committed to this repository's tests, so it is public. Make a new one with a secure random generator.`,
    );
  }
  return key;
}

// Names what the key signs, and its version, so the same key can never produce
// the same value for some other purpose. Changing it re-keys every id.
const LABEL = 'gogocash:mycashback-buyer-id:v1\n';
// The same, for the key check value: another label, so the check value and an id's
// hash are two different things made from one key.
const KEY_CHECK_LABEL = 'gogocash:mycashback-buyer-id:key-check:v1';
const MODULUS = BigInt(`1${'0'.repeat(HASHED_DIGITS)}`);

/**
 * The first 8 hex digits of HMAC-SHA256 of a fixed public label under the key. A
 * run prints it whenever it has the key, and an apply must be given it back
 * (`--confirm-key-check`), so a second step cannot use another key without the
 * operator seeing it. It tells nothing about a phone or about the key: 32 bits of a
 * keyed hash of a public string (any hashed id already lets someone test a
 * candidate key, so this adds nothing to that).
 */
export function keyCheckValue(key: Buffer): string {
  return createHmac('sha256', key)
    .update(KEY_CHECK_LABEL)
    .digest('hex')
    .slice(0, 8);
}

/**
 * HMAC-SHA256 over the label and the id exactly as stored, the first 16 bytes
 * read as a number, modulo 10^32, written with leading zeros. The prefix is kept
 * as it is. The input is the whole id, so two ids that differ anywhere hash
 * apart, and the same id hashes the same in both collections.
 *
 * Only a plain id is accepted: a hashed one is refused, never hashed twice.
 */
export function hashBuyerId(key: Buffer, plain: string): string {
  if (classifyBuyerId(plain) !== 'plain') {
    throw new HashInputError(
      'Only a plain MyCashBack buyer id can be hashed: a hashed, padded, upper-case or other id is refused.',
    );
  }
  const prefix = plain.slice(0, plain.indexOf('.'));
  const mac = createHmac('sha256', key).update(`${LABEL}${plain}`).digest();
  const digits = (BigInt(`0x${mac.subarray(0, 16).toString('hex')}`) % MODULUS)
    .toString()
    .padStart(HASHED_DIGITS, '0');
  return `${prefix}.${digits}`;
}
