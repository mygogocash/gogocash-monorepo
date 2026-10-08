import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Byte-exact hold encryption (decision 14). AES-256-GCM over the captured
 * request bytes. The 32-byte key comes from a 0600 hex file; ciphertext is
 * `iv || tag || body`. Values never leave this module as plaintext except to
 * the drain that replays them into the unchanged handler.
 */

export type InboundHoldCryptoErrorCode =
  'HOLD_KEY_INVALID' | 'HOLD_CIPHERTEXT_INVALID';

class InboundHoldCryptoError extends Error {
  override name = 'InboundHoldCryptoError';

  constructor(
    readonly code: InboundHoldCryptoErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
  }
}

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEX_KEY = new RegExp(`^[0-9a-fA-F]{${KEY_BYTES * 2}}$`);

export function parseHoldKey(hex: string): Buffer {
  const trimmed = hex.trim();
  if (!HEX_KEY.test(trimmed)) {
    throw new InboundHoldCryptoError(
      'HOLD_KEY_INVALID',
      'the hold key must be exactly 64 hex characters.',
    );
  }
  return Buffer.from(trimmed, 'hex');
}

export function encryptHoldPayload(
  key: Buffer,
  plaintext: Uint8Array,
): Uint8Array {
  assertKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: TAG_BYTES,
  });
  const body = Buffer.concat([
    cipher.update(Buffer.from(plaintext)),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, body]);
}

export function decryptHoldPayload(
  key: Buffer,
  ciphertext: Uint8Array,
): Uint8Array {
  assertKey(key);
  if (ciphertext.length < IV_BYTES + TAG_BYTES) {
    throw new InboundHoldCryptoError(
      'HOLD_CIPHERTEXT_INVALID',
      'the ciphertext is shorter than the iv and tag.',
    );
  }
  const buf = Buffer.from(ciphertext);
  const iv = buf.subarray(0, IV_BYTES);
  const tag = buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const body = buf.subarray(IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', key, iv, {
    authTagLength: TAG_BYTES,
  });
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new InboundHoldCryptoError(
      'HOLD_CIPHERTEXT_INVALID',
      'the ciphertext failed authentication.',
    );
  }
}

function assertKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) {
    throw new InboundHoldCryptoError(
      'HOLD_KEY_INVALID',
      'the hold key must be 32 bytes.',
    );
  }
}
