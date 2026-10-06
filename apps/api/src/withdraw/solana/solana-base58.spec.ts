import { generateKeyPairSync, sign } from 'node:crypto';

import {
  decodeStrictBase58,
  encodeBase58,
  isStrictBase58,
} from './solana-base58';

/** Contract §5.4 self-check key (fixture test_key_1). */
const TEST_KEY_1 = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
const SYSTEM_PROGRAM = '11111111111111111111111111111111';

describe('strict base58 (contract §5.4)', () => {
  it('given test key 1 > then it validates as a 32-byte address and round-trips', () => {
    expect(isStrictBase58(TEST_KEY_1, 32)).toBe(true);
    const bytes = decodeStrictBase58(TEST_KEY_1, 32);
    expect(bytes).toHaveLength(32);
    expect(encodeBase58(bytes!)).toBe(TEST_KEY_1);
  });

  it('given the all-zero key > then each leading 1 is one zero byte', () => {
    expect(isStrictBase58(SYSTEM_PROGRAM, 32)).toBe(true);
    expect([...decodeStrictBase58(SYSTEM_PROGRAM, 32)!]).toEqual(
      Array.from({ length: 32 }, () => 0),
    );
    expect(encodeBase58(new Uint8Array(32))).toBe(SYSTEM_PROGRAM);
  });

  it('given the §5.4 negative cases > then every one fails', () => {
    // The 31-byte value: drop one leading zero byte from the all-zero key.
    expect(isStrictBase58('1'.repeat(31), 32)).toBe(false);
    expect(isStrictBase58(encodeBase58(new Uint8Array(31).fill(7)), 32)).toBe(
      false,
    );
    // A value containing 0 (not in the alphabet).
    expect(isStrictBase58(`0${TEST_KEY_1.slice(1)}`, 32)).toBe(false);
    // The lower-cased address.
    expect(isStrictBase58(TEST_KEY_1.toLowerCase(), 32)).toBe(false);
    // The address with an extra leading 1 (33 bytes).
    expect(isStrictBase58(`1${TEST_KEY_1}`, 32)).toBe(false);
  });

  it('given padding, whitespace or excluded letters > then it never normalizes', () => {
    expect(isStrictBase58(` ${TEST_KEY_1}`, 32)).toBe(false);
    expect(isStrictBase58(`${TEST_KEY_1}\n`, 32)).toBe(false);
    for (const excluded of ['O', 'I', 'l']) {
      expect(isStrictBase58(`${excluded}${TEST_KEY_1.slice(1)}`, 32)).toBe(
        false,
      );
    }
    expect(isStrictBase58('', 32)).toBe(false);
  });

  it('given a non-string or an out-of-range length > then it fails before decoding', () => {
    expect(isStrictBase58(undefined, 32)).toBe(false);
    expect(isStrictBase58(42, 32)).toBe(false);
    expect(isStrictBase58('2'.repeat(45), 32)).toBe(false);
    expect(decodeStrictBase58('2'.repeat(45), 32)).toBeNull();
  });

  it('given a 64-byte signature > then n = 64 accepts it and n = 32 refuses it', () => {
    const { privateKey } = generateKeyPairSync('ed25519');
    const signature = sign(null, Buffer.from('gogocash'), privateKey);
    const encoded = encodeBase58(signature);

    expect(isStrictBase58(encoded, 64)).toBe(true);
    expect(isStrictBase58(encoded, 32)).toBe(false);
    expect(Buffer.from(decodeStrictBase58(encoded, 64)!)).toEqual(signature);
  });
});
