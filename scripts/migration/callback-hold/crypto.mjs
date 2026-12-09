/**
 * WebCrypto AES-256-GCM encryption/decryption for held partner callbacks.
 * Compatible with both Cloudflare Workers (workerd) and Node 24+.
 */

const textEncoder = new TextEncoder();

function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeKeyBytes(rawKey) {
  if (rawKey instanceof Uint8Array) {
    return rawKey;
  }
  if (typeof rawKey === 'string') {
    const trimmed = rawKey.trim();
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      const out = new Uint8Array(32);
      for (let i = 0; i < 32; i += 1) {
        out[i] = Number.parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
      }
      return out;
    }
    return fromBase64(trimmed);
  }
  throw new Error('Hold encryption key must be a 32-byte Uint8Array, base64, or hex string');
}

export async function importHoldKey(rawKey) {
  const keyBytes = decodeKeyBytes(rawKey);
  if (keyBytes.byteLength !== 32) {
    throw new Error(`Hold encryption key must be exactly 32 bytes (got ${keyBytes.byteLength})`);
  }
  return globalThis.crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function buildHoldAad({ seq, route, receivedAt }) {
  if (!Number.isInteger(seq) || seq < 1) {
    throw new Error('AAD seq must be a positive integer');
  }
  if (typeof route !== 'string' || route.length === 0) {
    throw new Error('AAD route must be a non-empty string');
  }
  if (typeof receivedAt !== 'string' || receivedAt.length === 0) {
    throw new Error('AAD receivedAt must be a non-empty string');
  }
  return textEncoder.encode(JSON.stringify({ seq, route, receivedAt }));
}

export async function encryptHeldPayload({ key, plaintextBytes, seq, route, receivedAt }) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const additionalData = buildHoldAad({ seq, route, receivedAt });
  const ciphertext = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData },
    key,
    plaintextBytes,
  );
  return {
    version: 1,
    alg: 'AES-256-GCM',
    seq,
    route,
    receivedAt,
    ivBase64: toBase64(iv),
    ciphertextBase64: toBase64(new Uint8Array(ciphertext)),
  };
}

export async function decryptHeldPayload({ key, record }) {
  if (!record || record.alg !== 'AES-256-GCM' || record.version !== 1) {
    throw new Error('Unsupported held payload envelope');
  }
  const iv = fromBase64(record.ivBase64);
  if (iv.byteLength !== 12) {
    throw new Error('Invalid AES-GCM IV length');
  }
  const additionalData = buildHoldAad({
    seq: record.seq,
    route: record.route,
    receivedAt: record.receivedAt,
  });
  const ciphertext = fromBase64(record.ciphertextBase64);
  const plaintext = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData },
    key,
    ciphertext,
  );
  return new Uint8Array(plaintext);
}
