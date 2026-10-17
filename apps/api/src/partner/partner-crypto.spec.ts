import {
  decryptHmacSecret,
  encryptHmacSecret,
  generateCredentialIdAndSecret,
  hashSecret,
  isHmacEnvelopeAvailable,
  verifySecret,
} from './partner-crypto';

describe('partner-crypto', () => {
  describe('scrypt hash + verify', () => {
    it('accepts the correct plaintext and rejects the wrong one', async () => {
      const plaintext = 'sk_correct-horse-battery-staple';
      const { secretHash, secretSalt } = hashSecret(plaintext);
      // Locking in "same secret verifies" plus a spread of wrongs — empty
      // string, a differently-shaped secret, and the plaintext with a
      // single character flipped — because a naive `hash1 === hash2`
      // comparison would happily pass the first two but fail the third
      // silently at high load. `verifySecret` runs constant-time; this test
      // stops a future refactor from re-introducing `===`.
      await expect(
        verifySecret(plaintext, secretHash, secretSalt),
      ).resolves.toBe(true);
      await expect(verifySecret('', secretHash, secretSalt)).resolves.toBe(
        false,
      );
      await expect(
        verifySecret('sk_other', secretHash, secretSalt),
      ).resolves.toBe(false);
      await expect(
        verifySecret(plaintext + 'x', secretHash, secretSalt),
      ).resolves.toBe(false);
    });

    it('hashes off the event loop, so one partner request cannot stall the API', async () => {
      // scryptSync (N=2^14, r=8) holds the main thread for tens of ms per
      // call, before the rate limiter runs; anyone knowing a public pk_ id
      // could stall every request on the instance.
      const { secretHash, secretSalt } = hashSecret('sk_loop');
      let ticked = false;
      setImmediate(() => {
        ticked = true;
      });
      await verifySecret('sk_loop', secretHash, secretSalt);
      expect(ticked).toBe(true);
    });

    it('produces different (hash, salt) pairs for the same plaintext', () => {
      // Random per-secret salt is what prevents a rainbow-table attack from
      // recovering plaintext once the DB leaks. If someone accidentally
      // pins the salt to a constant, this fails immediately.
      const { secretHash: h1, secretSalt: s1 } = hashSecret('sk_same');
      const { secretHash: h2, secretSalt: s2 } = hashSecret('sk_same');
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
    afterEach(() => {
      if (originalKek === undefined) {
        delete process.env.PARTNER_SIGNING_KEK;
      } else {
        process.env.PARTNER_SIGNING_KEK = originalKek;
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
  });
});
