import { createHash } from 'node:crypto';

import {
  SOLANA_IDEMPOTENCY_KEY_PATTERN,
  decideSolanaCommandReplay,
  solanaWithdrawEffectHash,
} from './solana-command-replay';

const CHALLENGE_ID = 'bc01b9050c0f77c14430cea2';
const ADDRESS = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
const SIGNATURE =
  '5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru';

describe('Solana command replay (contract v0 §7.4, D-A3)', () => {
  describe('solanaWithdrawEffectHash', () => {
    it('is sha256 of the versioned, LF-joined challenge id, address and signature, as lowercase hex', () => {
      const expected = createHash('sha256')
        .update(
          `gogocash-solana-withdraw-effect-v0\n${CHALLENGE_ID}\n${ADDRESS}\n${SIGNATURE}`,
          'utf8',
        )
        .digest('hex');

      expect(
        solanaWithdrawEffectHash({
          challengeId: CHALLENGE_ID,
          address: ADDRESS,
          signature: SIGNATURE,
        }),
      ).toBe(expected);
      expect(expected).toMatch(/^[0-9a-f]{64}$/);
    });

    it('never folds case: a lower-cased address is a different effect', () => {
      const a = solanaWithdrawEffectHash({
        challengeId: CHALLENGE_ID,
        address: ADDRESS,
        signature: SIGNATURE,
      });
      const b = solanaWithdrawEffectHash({
        challengeId: CHALLENGE_ID,
        address: ADDRESS.toLowerCase(),
        signature: SIGNATURE,
      });
      expect(a).not.toBe(b);
    });

    it('returns null for a field that is not a string, so it can never equal a stored hash', () => {
      expect(
        solanaWithdrawEffectHash({
          challengeId: CHALLENGE_ID,
          address: 42 as unknown as string,
          signature: SIGNATURE,
        }),
      ).toBeNull();
    });
  });

  describe('SOLANA_IDEMPOTENCY_KEY_PATTERN', () => {
    it.each([
      [`solana-${CHALLENGE_ID}`, true],
      [`solana-${CHALLENGE_ID.toUpperCase()}`, false],
      [`Solana-${CHALLENGE_ID}`, false],
      [`solana-${CHALLENGE_ID} `, false],
      [`solana-${CHALLENGE_ID}0`, false],
      [CHALLENGE_ID, false],
    ])('%s > %s', (key, ok) => {
      expect(SOLANA_IDEMPOTENCY_KEY_PATTERN.test(key)).toBe(ok);
    });
  });

  describe('decideSolanaCommandReplay', () => {
    const hash = solanaWithdrawEffectHash({
      challengeId: CHALLENGE_ID,
      address: ADDRESS,
      signature: SIGNATURE,
    });

    // The opposite of the bank lane's IDEMPOTENCY_KEY_ALREADY_SETTLED rule:
    // the key names one challenge, which can only ever describe one payout.
    it.each(['pending', 'paid', 'rejected', 'approved', 'anything'])(
      'same key and same effect, row %s > replays the row',
      (status) => {
        expect(
          decideSolanaCommandReplay({
            storedMethod: 'solana_usdc',
            storedEffectHash: hash,
            incomingEffectHash: hash,
            storedStatus: status,
          }),
        ).toEqual({ kind: 'replay' });
      },
    );

    it('a different effect > 409 IDEMPOTENCY_KEY_EFFECT_MISMATCH', () => {
      const other = solanaWithdrawEffectHash({
        challengeId: CHALLENGE_ID,
        address: ADDRESS,
        signature: `${SIGNATURE.slice(0, -1)}v`,
      });
      expect(
        decideSolanaCommandReplay({
          storedMethod: 'solana_usdc',
          storedEffectHash: hash,
          incomingEffectHash: other,
          storedStatus: 'pending',
        }),
      ).toMatchObject({
        kind: 'conflict',
        code: 'IDEMPOTENCY_KEY_EFFECT_MISMATCH',
      });
    });

    it.each([
      ['an absent stored hash', { storedEffectHash: undefined }],
      ['an absent incoming hash', { incomingEffectHash: null }],
      [
        'a row of another lane that reused the key text',
        { storedMethod: 'bank_transfer' },
      ],
    ])('%s > conflict, never a replay', (_label, override) => {
      expect(
        decideSolanaCommandReplay({
          storedMethod: 'solana_usdc',
          storedEffectHash: hash,
          incomingEffectHash: hash,
          storedStatus: 'pending',
          ...override,
        }),
      ).toMatchObject({
        kind: 'conflict',
        code: 'IDEMPOTENCY_KEY_EFFECT_MISMATCH',
      });
    });
  });
});
