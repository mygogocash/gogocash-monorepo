import { createHmac } from 'node:crypto';

/**
 * Keyed pseudonymous ids for migration reports (#3011).
 *
 * Post-flip monitors and the per-user parity oracle report which rows or
 * members are affected without naming them: an id goes out as a keyed
 * HMAC-SHA256, so a report can be pasted into a ticket or a ledger entry, and
 * only someone holding the key can test whether a given member is in it.
 *
 * Both stores must hash a member to the same value, or a Mongo-side finding
 * could never be matched to its Postgres row. A Mongo ObjectId and its 24-hex
 * spelling (in either case) are therefore normalized to the same lowercase hex
 * before hashing. Any other string is hashed exactly as given.
 *
 * The key is never echoed: errors carry a code and a fixed sentence only.
 */
export const HMAC_ID_MIN_KEY_BYTES = 32;

export type HmacIdErrorCode =
  'HMAC_KEY_MISSING' | 'HMAC_KEY_TOO_SHORT' | 'HMAC_ID_INVALID';

export class HmacIdError extends Error {
  override name = 'HmacIdError';

  constructor(
    readonly code: HmacIdErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
  }
}

/** Raw key bytes, or a string taken as its UTF-8 bytes. */
export type HmacKey = Uint8Array | string;

/** A Mongo ObjectId (any bson copy) or a string id. */
export type HmacIdInput = string | { toHexString(): string };

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** Keyed HMAC-SHA256 of a normalized id, as 64 lowercase hex characters. */
export function hmacId(key: HmacKey, id: HmacIdInput): string {
  return createHmac('sha256', keyBytes(key))
    .update(normalizeHmacIdInput(id), 'utf8')
    .digest('hex');
}

/**
 * The exact string an id is hashed as: lowercase hex for an ObjectId or a
 * 24-hex string, the string itself otherwise.
 */
function normalizeHmacIdInput(id: HmacIdInput): string {
  if (typeof id === 'string') {
    if (id.length === 0) {
      throw new HmacIdError('HMAC_ID_INVALID', 'the id is empty.');
    }
    return OBJECT_ID_HEX.test(id) ? id.toLowerCase() : id;
  }
  if (
    id !== null &&
    typeof id === 'object' &&
    typeof (id as { toHexString?: unknown }).toHexString === 'function'
  ) {
    const hex = id.toHexString();
    if (typeof hex === 'string' && OBJECT_ID_HEX.test(hex)) {
      return hex.toLowerCase();
    }
  }
  throw new HmacIdError(
    'HMAC_ID_INVALID',
    'the id must be a non-empty string or an ObjectId.',
  );
}

function keyBytes(key: HmacKey): Buffer {
  let bytes: Buffer;
  if (typeof key === 'string') {
    bytes = Buffer.from(key, 'utf8');
  } else if (key instanceof Uint8Array) {
    bytes = Buffer.from(key.buffer, key.byteOffset, key.byteLength);
  } else {
    throw new HmacIdError('HMAC_KEY_MISSING', 'no HMAC key was provided.');
  }
  if (bytes.length === 0) {
    throw new HmacIdError('HMAC_KEY_MISSING', 'no HMAC key was provided.');
  }
  if (bytes.length < HMAC_ID_MIN_KEY_BYTES) {
    throw new HmacIdError(
      'HMAC_KEY_TOO_SHORT',
      `the HMAC key must be at least ${HMAC_ID_MIN_KEY_BYTES} bytes.`,
    );
  }
  return bytes;
}
