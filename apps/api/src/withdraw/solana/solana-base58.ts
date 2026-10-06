/**
 * Base58 (Bitcoin alphabet) with the strict validator of contract v0 §5.4.
 *
 * Interim copy: the contract names one shared implementation in the public
 * SDK, and A0 (#2984) vendors it. Until then the rail validates every
 * configured key through this file, which follows §5.4 rule for rule. Values
 * are never trimmed, case-folded or otherwise normalized: base58 is
 * case-sensitive, and a value that needs fixing is a value that is wrong.
 */
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const STRICT_BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
const ALPHABET_INDEX = new Map(
  [...ALPHABET].map((char, index) => [char, BigInt(index)]),
);

/** §5.4 rule 2: the encodable length range for n = 32 and n = 64 bytes. */
const LENGTH_RANGE: Readonly<Record<32 | 64, readonly [number, number]>> = {
  32: [32, 44],
  64: [64, 88],
};

export function encodeBase58(bytes: Uint8Array): string {
  let leadingZeros = 0;
  while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) {
    leadingZeros += 1;
  }
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let encoded = '';
  while (value > 0n) {
    encoded = ALPHABET[Number(value % 58n)] + encoded;
    value /= 58n;
  }
  return '1'.repeat(leadingZeros) + encoded;
}

/**
 * The decoded bytes when `value` passes all four §5.4 rules for `n` bytes,
 * otherwise null. Never throws.
 */
export function decodeStrictBase58(
  value: unknown,
  n: 32 | 64,
): Uint8Array | null {
  if (typeof value !== 'string' || !STRICT_BASE58.test(value)) return null;
  const [min, max] = LENGTH_RANGE[n];
  if (value.length < min || value.length > max) return null;

  let leadingZeros = 0;
  while (leadingZeros < value.length && value[leadingZeros] === '1') {
    leadingZeros += 1;
  }
  let number = 0n;
  for (const char of value.slice(leadingZeros)) {
    number = number * 58n + ALPHABET_INDEX.get(char)!;
  }
  const body: number[] = [];
  while (number > 0n) {
    body.unshift(Number(number & 0xffn));
    number >>= 8n;
  }
  if (leadingZeros + body.length !== n) return null;
  const bytes = new Uint8Array(n);
  bytes.set(body, leadingZeros);
  // Rule 4: the bytes must re-encode to the identical string.
  return encodeBase58(bytes) === value ? bytes : null;
}

/** §5.4 `isStrictBase58(s, n)`. */
export function isStrictBase58(value: unknown, n: 32 | 64): value is string {
  return decodeStrictBase58(value, n) !== null;
}
