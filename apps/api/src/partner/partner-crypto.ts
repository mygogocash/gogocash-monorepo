/**
 * Crypto helpers for the partner subsystem.
 *
 * Two orthogonal primitives live here:
 *
 * 1. **Shared-secret hashing** via scrypt. Used for the API credential
 *    plaintext: hash+salt is stored, plaintext is returned exactly once at
 *    issue-time, and `verifySecret` does the constant-time comparison. A
 *    leaked Mongo dump therefore doesn't yield working credentials.
 *
 * 2. **AES-256-GCM envelope encryption** under `PARTNER_SIGNING_KEK`. Used
 *    for the optional HMAC signing secret we may hand a partner for webhook
 *    signing later. Fail-closed: if the KEK env var is missing, encrypt and
 *    decrypt throw — the caller is responsible for gating credential issue
 *    on `isHmacEnvelopeAvailable()` before offering that path.
 *
 * Neither primitive is exported through a mock — the same code runs in
 * every environment, so drift between test and prod on the money path is
 * impossible by construction.
 */
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scrypt,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';

const SCRYPT_KEYLEN = 64;
const SCRYPT_COST = 16_384; // N=2^14; matches Node's recommended default.
const SCRYPT_BLOCK = 8;
const SCRYPT_PARALLEL = 1;
const SALT_BYTES = 16;
const SCRYPT_OPTIONS: ScryptOptions = {
  N: SCRYPT_COST,
  r: SCRYPT_BLOCK,
  p: SCRYPT_PARALLEL,
};

const AES_KEY_BYTES = 32;
const AES_IV_BYTES = 12;
const AES_TAG_BYTES = 16;

function toBase64Url(buf: Buffer): string {
  return buf
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function fromBase64Url(value: string): Buffer {
  const pad = value.length % 4 === 0 ? '' : '='.repeat(4 - (value.length % 4));
  return Buffer.from(
    value.replaceAll('-', '+').replaceAll('_', '/') + pad,
    'base64',
  );
}

/**
 * scrypt on the libuv threadpool. The synchronous variant held the event loop
 * for the full N=16384 derivation on every partner request; the parameters and
 * output bytes are identical, only the scheduling differs.
 */
function deriveScrypt(plaintext: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(plaintext, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

/** Issue a fresh (public credential_id, plaintext secret) pair. */
export function generateCredentialIdAndSecret(): {
  credentialId: string;
  plaintextSecret: string;
} {
  return {
    credentialId: `pk_${toBase64Url(randomBytes(12))}`,
    plaintextSecret: `sk_${toBase64Url(randomBytes(32))}`,
  };
}

/** Derive a scrypt hash + salt from a plaintext secret. Deterministic per (secret,salt). */
export async function hashSecret(plaintext: string): Promise<{
  secretHash: string;
  secretSalt: string;
}> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await deriveScrypt(plaintext, salt);
  return {
    secretHash: toBase64Url(hash),
    secretSalt: toBase64Url(salt),
  };
}

/**
 * Constant-time verify of a plaintext secret against a stored scrypt hash.
 * Returns false on ANY error (malformed hash, mismatched salt, unexpected
 * length) — an exception here would let an attacker distinguish "wrong
 * credential" from "credential shape corrupt" via response time.
 *
 * Async on purpose: this runs on every partner request before the rate
 * limiter, and scryptSync at these parameters holds the event loop for tens
 * of milliseconds — anyone knowing a public credential id could stall the
 * whole instance with garbage secrets.
 */
export async function verifySecret(
  plaintext: string,
  secretHash: string,
  secretSalt: string,
): Promise<boolean> {
  try {
    const salt = fromBase64Url(secretSalt);
    const expected = fromBase64Url(secretHash);
    if (expected.length !== SCRYPT_KEYLEN) return false;
    const actual = await deriveScrypt(plaintext, salt);
    if (actual.length !== expected.length) return false;
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function parseKek(raw: string | undefined, envName: string): Buffer {
  const trimmed = raw?.trim();
  if (!trimmed) {
    throw new Error(
      `${envName} is not configured — HMAC envelope encryption is unavailable.`,
    );
  }
  // Accept either 32-byte base64/base64url or 64-char hex to make .env edits
  // ergonomic; reject anything that doesn't decode to exactly 32 bytes.
  const candidate = /^[0-9a-fA-F]+$/.test(trimmed)
    ? Buffer.from(trimmed, 'hex')
    : fromBase64Url(trimmed);
  if (candidate.length !== AES_KEY_BYTES) {
    throw new Error(
      `${envName} must decode to ${AES_KEY_BYTES} bytes (got ${candidate.length}).`,
    );
  }
  return candidate;
}

function getKek(): Buffer {
  return parseKek(process.env.PARTNER_SIGNING_KEK, 'PARTNER_SIGNING_KEK');
}

function getPreviousKek(): Buffer | null {
  const raw = process.env.PARTNER_SIGNING_KEK_PREVIOUS;
  if (!raw || !raw.trim()) {
    return null;
  }
  return parseKek(raw, 'PARTNER_SIGNING_KEK_PREVIOUS');
}

export function isHmacEnvelopeAvailable(): boolean {
  try {
    getKek();
    getPreviousKek();
    return true;
  } catch {
    return false;
  }
}

function encryptWithKey(plaintext: string, kek: Buffer): string {
  const iv = randomBytes(AES_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', kek, iv, {
    authTagLength: AES_TAG_BYTES,
  });
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${toBase64Url(iv)}.${toBase64Url(ciphertext)}.${toBase64Url(tag)}`;
}

function parseEnvelope(envelope: string): {
  iv: Buffer;
  ciphertext: Buffer;
  tag: Buffer;
} {
  const parts = envelope.split('.');
  if (parts.length !== 3) {
    throw new Error('Encrypted HMAC envelope must be <iv>.<ciphertext>.<tag>.');
  }
  const [ivPart, ctPart, tagPart] = parts;
  const iv = fromBase64Url(ivPart!);
  const ciphertext = fromBase64Url(ctPart!);
  const tag = fromBase64Url(tagPart!);
  if (iv.length !== AES_IV_BYTES) {
    throw new Error(
      `Encrypted HMAC envelope IV must be ${AES_IV_BYTES} bytes (got ${iv.length}).`,
    );
  }
  if (tag.length !== AES_TAG_BYTES) {
    throw new Error(
      `Encrypted HMAC envelope tag must be ${AES_TAG_BYTES} bytes (got ${tag.length}).`,
    );
  }
  return { iv, ciphertext, tag };
}

function decryptWithKey(
  parsed: { iv: Buffer; ciphertext: Buffer; tag: Buffer },
  kek: Buffer,
): string {
  const decipher = createDecipheriv('aes-256-gcm', kek, parsed.iv, {
    authTagLength: AES_TAG_BYTES,
  });
  decipher.setAuthTag(parsed.tag);
  return Buffer.concat([
    decipher.update(parsed.ciphertext),
    decipher.final(),
  ]).toString('utf8');
}

/**
 * Envelope-encrypt an HMAC secret with AES-256-GCM under the KEK. Format is
 * `<iv>.<ciphertext>.<tag>` with every part base64url — keeps the whole
 * envelope in one string, so a Mongo dump reveals only opaque bytes.
 */
export function encryptHmacSecret(plaintext: string): string {
  return encryptWithKey(plaintext, getKek());
}

function decryptWithRotation(envelope: string): {
  plaintext: string;
  usedPreviousKek: boolean;
} {
  const kek = getKek();
  const previousKek = getPreviousKek();
  const parsed = parseEnvelope(envelope);
  try {
    return {
      plaintext: decryptWithKey(parsed, kek),
      usedPreviousKek: false,
    };
  } catch (currentError) {
    if (!previousKek) {
      throw currentError;
    }
    try {
      return {
        plaintext: decryptWithKey(parsed, previousKek),
        usedPreviousKek: true,
      };
    } catch {
      throw new Error(
        'Encrypted HMAC envelope could not be authenticated with PARTNER_SIGNING_KEK or PARTNER_SIGNING_KEK_PREVIOUS.',
      );
    }
  }
}

/**
 * Reverse `encryptHmacSecret`. Supports dual-key rotation: tries
 * `PARTNER_SIGNING_KEK` first and falls back to `PARTNER_SIGNING_KEK_PREVIOUS`
 * if configured. Throws on tag mismatch (tamper), invalid key config, or
 * malformed envelope.
 */
export function decryptHmacSecret(envelope: string): string {
  return decryptWithRotation(envelope).plaintext;
}

/**
 * Re-encrypts an existing HMAC envelope under the current `PARTNER_SIGNING_KEK`
 * if it was decrypted via `PARTNER_SIGNING_KEK_PREVIOUS`. Returns
 * `{ changed: false, envelope }` when already encrypted under the current KEK.
 */
export function reencryptHmacSecret(envelope: string): {
  changed: boolean;
  envelope: string;
} {
  const { plaintext, usedPreviousKek } = decryptWithRotation(envelope);
  if (!usedPreviousKek) {
    return { changed: false, envelope };
  }
  return {
    changed: true,
    envelope: encryptWithKey(plaintext, getKek()),
  };
}
