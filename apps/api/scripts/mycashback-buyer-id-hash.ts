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
 * `/^[a-z]+\.\d+$/` and an allowlist of prefixes (legacy-reward-reconciliation.ts,
 * `isMyCashbackConversion` and `readMyCashbackLinks`). A hash with a letter in it
 * would stop being recognised, and its rows would be quarantined: that file
 * records that 28,067 such rows once blocked every quest payout. So the hash keeps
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

/** Plain: `tmn.` and digits, not exactly 32 of them. Case and spaces are exact. */
export const PLAIN_BUYER_ID_REGEX = `^(?:${PREFIXES})\\.(?!\\d{${HASHED_DIGITS}}${END})\\d+${END}`;
/** Hashed: `tmn.` and exactly 32 digits. */
export const HASHED_BUYER_ID_REGEX = `^(?:${PREFIXES})\\.\\d{${HASHED_DIGITS}}${END}`;
/** Every spelling of a phone id, case-insensitive (use with the `i` option): plain, hashed and the look-alikes. */
export const LOOK_ALIKE_BUYER_ID_REGEX = `^\\s*(?:${PREFIXES})\\.\\d+\\s*${END}`;

/**
 * Still carries a phone (use with the `i` option): any phone-shaped spelling
 * except an id with exactly 32 digits, which only a hash has. The Minimise
 * script counts these in the rows it strips.
 */
export const PHONE_BEARING_BUYER_ID_REGEX = `^\\s*(?:${PREFIXES})\\.(?!\\d{${HASHED_DIGITS}}\\s*${END})\\d+\\s*${END}`;
/** The right shape with a prefix that is not one of ours: letters, a dot, digits. */
export const OTHER_PREFIX_BUYER_ID_REGEX = `^(?!(?:${PREFIXES})\\.)[a-z]+\\.\\d+${END}`;

const PLAIN = new RegExp(PLAIN_BUYER_ID_REGEX);
const HASHED = new RegExp(HASHED_BUYER_ID_REGEX);
const LOOK_ALIKE = new RegExp(LOOK_ALIKE_BUYER_ID_REGEX, 'i');
const OTHER_PREFIX = new RegExp(OTHER_PREFIX_BUYER_ID_REGEX);

export function classifyBuyerId(value: unknown): BuyerIdClass {
  if (typeof value !== 'string') return 'other';
  if (HASHED.test(value)) return 'hashed';
  if (PLAIN.test(value)) return 'plain';
  if (LOOK_ALIKE.test(value)) return 'look_alike';
  if (OTHER_PREFIX.test(value)) return 'other_prefix';
  return 'other';
}

/**
 * At least 32 bytes, written as hex digits and nothing else (no spaces, no
 * quotes), with enough different digits to be random. No message carries the
 * text it was given.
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
  return Buffer.from(raw, 'hex');
}

// Names what the key signs, and its version, so the same key can never produce
// the same value for some other purpose. Changing it re-keys every id.
const LABEL = 'gogocash:mycashback-buyer-id:v1\n';
const MODULUS = BigInt(`1${'0'.repeat(HASHED_DIGITS)}`);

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
