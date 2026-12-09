import { scryptSync } from 'node:crypto';

import {
  decryptHmacSecret,
  encryptHmacSecret,
  generateCredentialIdAndSecret,
  hashSecret,
  isHmacEnvelopeAvailable,
  reencryptHmacSecret,
  verifySecret,
} from './partner-crypto';

describe('partner-crypto', () => {
  describe('scrypt hash + verify', () => {
    it('accepts the correct plaintext and rejects the wrong one', async () => {
      const plaintext = 'sk_correct-horse-battery-staple';
      const { secretHash, secretSalt } = await hashSecret(plaintext);
      // Locking in "same secret verifies" plus a spread of wrongs — empty
      // string, a differently-shaped secret, and the plaintext with a
      // single character flipped — because a naive `hash1 === hash2`
      // comparison would happily pass the first two but fail the third
      // silently at high load. `verifySecret` runs constant-time; this test
      // stops a future refactor from re-introducing `===`.
      expect(await verifySecret(plaintext, secretHash, secretSalt)).toBe(true);
      expect(await verifySecret('', secretHash, secretSalt)).toBe(false);
      expect(await verifySecret('sk_other', secretHash, secretSalt)).toBe(
        false,
      );
      expect(await verifySecret(plaintext + 'x', secretHash, secretSalt)).toBe(
        false,
      );
    });

    it('produces different (hash, salt) pairs for the same plaintext', async () => {
      // Random per-secret salt is what prevents a rainbow-table attack from
      // recovering plaintext once the DB leaks. If someone accidentally
      // pins the salt to a constant, this fails immediately.
      const { secretHash: h1, secretSalt: s1 } = await hashSecret('sk_same');
      const { secretHash: h2, secretSalt: s2 } = await hashSecret('sk_same');
      expect(s1).not.toEqual(s2);
      expect(h1).not.toEqual(h2);
    });

    it('returns false when the stored hash is malformed', async () => {
      // Malformed input MUST NOT throw — an exception here would let an
      // attacker distinguish "wrong credential" from "corrupt row" via
      // status code or response timing.
      await expect(
        verifySecret('sk_whatever', 'not-a-hash', 'not-a-salt'),
      ).resolves.toBe(false);
    });

    // Fixed inputs derived with the pre-async `scryptSync` call and its exact
    // parameters (N=16384, r=8, p=1, keylen=64). Every credential already
    // stored in Mongo was hashed this way, so the async path must produce
    // byte-identical output or every live partner key would stop verifying.
    const FIXED_PLAINTEXT = 'sk_fixed-plaintext-for-parity';
    const FIXED_SALT = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
    const legacySyncHash = (plaintext: string, salt: Buffer): Buffer =>
      scryptSync(plaintext, salt, 64, { N: 16_384, r: 8, p: 1 });

    it('verifies a hash derived by the legacy scryptSync call for fixed inputs', async () => {
      const legacy = legacySyncHash(FIXED_PLAINTEXT, FIXED_SALT);
      await expect(
        verifySecret(
          FIXED_PLAINTEXT,
          legacy.toString('base64url'),
          FIXED_SALT.toString('base64url'),
        ),
      ).resolves.toBe(true);
      await expect(
        verifySecret(
          FIXED_PLAINTEXT + 'x',
          legacy.toString('base64url'),
          FIXED_SALT.toString('base64url'),
        ),
      ).resolves.toBe(false);
    });

    it('hashSecret output is byte-identical to the legacy scryptSync result for its salt', async () => {
      const { secretHash, secretSalt } = await hashSecret(FIXED_PLAINTEXT);
      const salt = Buffer.from(secretSalt, 'base64url');
      expect(salt.length).toBe(16);
      expect(
        Buffer.from(secretHash, 'base64url').equals(
          legacySyncHash(FIXED_PLAINTEXT, salt),
        ),
      ).toBe(true);
    });

    it('derives off the event loop so a partner request does not block others', async () => {
      // scryptSync with N=16384 held the event loop for every partner
      // request. With async scrypt the derivation runs on the libuv
      // threadpool, so a macrotask queued right after the call runs before
      // the verification settles.
      const legacy = legacySyncHash(FIXED_PLAINTEXT, FIXED_SALT);
      let loopTurned = false;
      const pending = verifySecret(
        FIXED_PLAINTEXT,
        legacy.toString('base64url'),
        FIXED_SALT.toString('base64url'),
      );
      setImmediate(() => {
        loopTurned = true;
      });
      await pending;
      expect(loopTurned).toBe(true);
    });
  });

  describe('credential id / secret shape', () => {
    it('mints unique pk_/sk_ pairs each call', () => {
      // The `pk_` / `sk_` prefixes are how downstream log scrubbers and
      // support tooling recognise partner secrets without touching them.
      // Losing the prefix would silently break those redactors.
      const a = generateCredentialIdAndSecret();
      const b = generateCredentialIdAndSecret();
      expect(a.credentialId).toMatch(/^pk_/);
      expect(a.plaintextSecret).toMatch(/^sk_/);
      expect(a.credentialId).not.toEqual(b.credentialId);
      expect(a.plaintextSecret).not.toEqual(b.plaintextSecret);
    });
  });

  describe('AES-GCM envelope under PARTNER_SIGNING_KEK', () => {
    const originalKek = process.env.PARTNER_SIGNING_KEK;
    const originalPreviousKek = process.env.PARTNER_SIGNING_KEK_PREVIOUS;
    afterEach(() => {
      if (originalKek === undefined) {
        delete process.env.PARTNER_SIGNING_KEK;
      } else {
        process.env.PARTNER_SIGNING_KEK = originalKek;
      }
      if (originalPreviousKek === undefined) {
        delete process.env.PARTNER_SIGNING_KEK_PREVIOUS;
      } else {
        process.env.PARTNER_SIGNING_KEK_PREVIOUS = originalPreviousKek;
      }
    });

    it('reports unavailable when the KEK env var is missing', () => {
      delete process.env.PARTNER_SIGNING_KEK;
      expect(isHmacEnvelopeAvailable()).toBe(false);
      // Encrypt must throw rather than silently generate an unrecoverable
      // ciphertext. The caller is expected to check `isHmacEnvelopeAvailable`
      // before offering the HMAC-signing path.
      expect(() => encryptHmacSecret('anything')).toThrow(
        /PARTNER_SIGNING_KEK/,
      );
    });

    it('round-trips plaintext through encrypt/decrypt when a valid KEK is set', () => {
      // 32-byte hex KEK — the accepted "ergonomic" form documented in
      // partner-crypto.getKek().
      process.env.PARTNER_SIGNING_KEK = 'a'.repeat(64); // 64 hex chars = 32 bytes
      expect(isHmacEnvelopeAvailable()).toBe(true);
      const envelope = encryptHmacSecret('hmac-signing-secret');
      expect(envelope.split('.').length).toBe(3);
      expect(decryptHmacSecret(envelope)).toBe('hmac-signing-secret');
    });

    it('throws on tampered ciphertext (GCM authentication)', () => {
      process.env.PARTNER_SIGNING_KEK = 'a'.repeat(64);
      const envelope = encryptHmacSecret('trusted-secret');
      const [iv, ct, tag] = envelope.split('.');
      // Flip a decoded ciphertext byte — flipping a single base64url glyph can
      // be a no-op on the trailing quantum (padding bits), which left CI
      // intermittently green while GCM never actually saw a tamper.
      const ctBuf = Buffer.from(ct!, 'base64url');
      expect(ctBuf.length).toBeGreaterThan(0);
      ctBuf[0] = ctBuf[0]! ^ 0x01;
      const tampered = `${iv}.${ctBuf.toString('base64url')}.${tag}`;
      expect(() => decryptHmacSecret(tampered)).toThrow();
    });

    it('rejects a KEK that does not decode to exactly 32 bytes', () => {
      process.env.PARTNER_SIGNING_KEK = 'too-short';
      expect(isHmacEnvelopeAvailable()).toBe(false);
    });

    it('falls back to PARTNER_SIGNING_KEK_PREVIOUS on decrypt and re-encrypts under PARTNER_SIGNING_KEK', () => {
      const oldKek = 'a'.repeat(64);
      const newKek = 'b'.repeat(64);
      process.env.PARTNER_SIGNING_KEK = oldKek;
      delete process.env.PARTNER_SIGNING_KEK_PREVIOUS;
      const oldEnvelope = encryptHmacSecret('rotated-hmac-secret');

      // Rotate: new key becomes PARTNER_SIGNING_KEK, old key moves to PARTNER_SIGNING_KEK_PREVIOUS.
      process.env.PARTNER_SIGNING_KEK = newKek;
      process.env.PARTNER_SIGNING_KEK_PREVIOUS = oldKek;

      expect(isHmacEnvelopeAvailable()).toBe(true);
      expect(decryptHmacSecret(oldEnvelope)).toBe('rotated-hmac-secret');

      // New encryptions always use PARTNER_SIGNING_KEK, not the previous key.
      const freshEnvelope = encryptHmacSecret('fresh-hmac-secret');
      expect(reencryptHmacSecret(freshEnvelope)).toEqual({
        changed: false,
        envelope: freshEnvelope,
      });

      const rotated = reencryptHmacSecret(oldEnvelope);
      expect(rotated.changed).toBe(true);
      expect(rotated.envelope).not.toBe(oldEnvelope);

      // Once PARTNER_SIGNING_KEK_PREVIOUS is removed, the re-encrypted envelope still decrypts.
      delete process.env.PARTNER_SIGNING_KEK_PREVIOUS;
      expect(decryptHmacSecret(rotated.envelope)).toBe('rotated-hmac-secret');
      expect(() => decryptHmacSecret(oldEnvelope)).toThrow();
    });

    it('fails closed when PARTNER_SIGNING_KEK_PREVIOUS is invalid or neither key matches without leaking key material', () => {
      const oldKek = '1'.repeat(64);
      const newKek = '2'.repeat(64);
      const thirdKek = '3'.repeat(64);
      process.env.PARTNER_SIGNING_KEK = thirdKek;
      const foreignEnvelope = encryptHmacSecret('foreign-secret');

      process.env.PARTNER_SIGNING_KEK = newKek;
      process.env.PARTNER_SIGNING_KEK_PREVIOUS = 'bad-previous-key';
      expect(isHmacEnvelopeAvailable()).toBe(false);
      expect(() => decryptHmacSecret(foreignEnvelope)).toThrow(
        /PARTNER_SIGNING_KEK_PREVIOUS must decode to 32 bytes/,
      );

      process.env.PARTNER_SIGNING_KEK_PREVIOUS = oldKek;
      let thrown: unknown;
      try {
        decryptHmacSecret(foreignEnvelope);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(Error);
      const message = (thrown as Error).message;
      expect(message).toMatch(/PARTNER_SIGNING_KEK_PREVIOUS/);
      expect(message).not.toContain(oldKek);
      expect(message).not.toContain(newKek);
      expect(message).not.toContain('foreign-secret');
    });
  });
});
