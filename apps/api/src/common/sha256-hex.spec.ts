import { createHash } from 'node:crypto';

import { sha256HexDigest } from './sha256-hex';

describe('sha256HexDigest', () => {
  it.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    [
      'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    ],
  ])('matches NIST FIPS 180-4 test vector for %j', (input, expected) => {
    expect(sha256HexDigest(input)).toBe(expected);
  });

  it('matches node:crypto SHA-256 across UTF-8 and multi-block inputs', () => {
    for (const sample of [
      'synthetic-proof-fixture',
      'p'.repeat(43),
      'x'.repeat(55),
      'x'.repeat(56),
      'x'.repeat(64),
      'x'.repeat(128),
      'สวัสดี GoGoCash 🚀 #6399',
    ]) {
      const expected = createHash('sha256').update(sample).digest('hex');
      expect(sha256HexDigest(sample)).toBe(expected);
    }
  });
});
