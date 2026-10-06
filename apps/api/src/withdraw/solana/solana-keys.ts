import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';

import { decodeStrictBase58, encodeBase58 } from './solana-base58';

/** PKCS#8 DER prefix for a raw 32-byte Ed25519 seed (RFC 8410). */
const ED25519_PKCS8_PREFIX = Buffer.from(
  '302e020100300506032b657004220420',
  'hex',
);
const PDA_MARKER = Buffer.from('ProgramDerivedAddress');

/**
 * The Ed25519 public key of a 32-byte seed, derived with node:crypto. The
 * seed buffer handed to OpenSSL is zeroed before returning.
 */
export function ed25519PublicKeyFromSeed(seed: Uint8Array): Uint8Array {
  if (seed.length !== 32) throw new Error('seed must be 32 bytes');
  const der = Buffer.concat([ED25519_PKCS8_PREFIX, seed]);
  try {
    const privateKey = createPrivateKey({
      key: der,
      format: 'der',
      type: 'pkcs8',
    });
    const spki = createPublicKey(privateKey).export({
      format: 'der',
      type: 'spki',
    });
    return new Uint8Array(spki.subarray(spki.length - 32));
  } finally {
    der.fill(0);
  }
}

// Curve25519 field arithmetic for the on-curve test below.
const P = 2n ** 255n - 19n;
const mod = (value: bigint) => ((value % P) + P) % P;
function pow(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  let b = mod(base);
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return result;
}
const D = mod(-121665n * pow(121666n, P - 2n));

/**
 * Whether 32 bytes decompress to an Ed25519 point, with the semantics of
 * curve25519-dalek's `CompressedEdwardsY::decompress` that Solana's
 * `is_on_curve` uses: the sign bit is ignored, y is reduced mod p, and the
 * point exists when (y² − 1) / (d·y² + 1) has a square root.
 */
export function isOnEd25519Curve(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false;
  let y = 0n;
  for (let i = 31; i >= 0; i -= 1) {
    y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i]);
  }
  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  const v3 = mod(v * v * v);
  const v7 = mod(v3 * v3 * v);
  const r = mod(u * v3 * pow(u * v7, (P - 5n) / 8n));
  const check = mod(v * r * r);
  return check === u || check === mod(-u);
}

/**
 * Solana `find_program_address`: the first bump from 255 down whose
 * `sha256(seeds ‖ bump ‖ program_id ‖ "ProgramDerivedAddress")` is off the
 * curve. Returns the raw address and the canonical bump.
 */
export function findProgramAddress(
  seeds: readonly Uint8Array[],
  programId: Uint8Array,
): [Uint8Array, number] {
  for (let bump = 255; bump >= 0; bump -= 1) {
    const hash = createHash('sha256');
    for (const seed of seeds) hash.update(seed);
    hash.update(Uint8Array.of(bump));
    hash.update(programId);
    hash.update(PDA_MARKER);
    const candidate = new Uint8Array(hash.digest());
    if (!isOnEd25519Curve(candidate)) return [candidate, bump];
  }
  throw new Error('no viable program address bump');
}

/**
 * The Vault PDA `["vault", mint]` of contract §3.2, or null when either input
 * is not a strict 32-byte base58 key.
 */
export function deriveVaultAddress(
  programId: string | null,
  mint: string | null,
): string | null {
  const program = decodeStrictBase58(programId, 32);
  const mintBytes = decodeStrictBase58(mint, 32);
  if (!program || !mintBytes) return null;
  const [address] = findProgramAddress(
    [Buffer.from('vault'), mintBytes],
    program,
  );
  return encodeBase58(address);
}
