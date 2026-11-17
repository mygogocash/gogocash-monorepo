import { createHash, randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import type { PlayIntegrityActionName } from './play-integrity-actions';
import { PlayIntegrityPort } from './play-integrity.port';
import { PLAY_INTEGRITY_CHALLENGE_TTL_MS } from './schemas/play-integrity-challenge.schema';

export type PlayIntegrityConsumeResult =
  | { ok: true; challengeCreatedAt: Date }
  | { ok: false; reason: 'NONCE_INVALID' | 'NONCE_BINDING_MISMATCH' };

/**
 * What the database stores instead of the nonce. Trailing `=` is stripped
 * first: the client may send the nonce padded, and it is the same nonce.
 */
export function hashPlayIntegrityNonce(nonce: string): string {
  return createHash('sha256')
    .update(nonce.trim().replace(/=+$/, ''))
    .digest('hex');
}

/**
 * Issues and redeems the single-use nonces Play Integrity tokens are bound to.
 *
 * A nonce is minted for one member and one money action (and, when the client
 * already holds one, one Idempotency-Key). It is 32 random bytes — 43 unpadded
 * base64url characters, inside Google's 16–500 character rule — and only its
 * SHA-256 is written down.
 */
@Injectable()
export class PlayIntegrityChallengeService {
  constructor(private readonly challenges: PlayIntegrityPort) {}

  async issue(input: {
    userId: string;
    action: PlayIntegrityActionName;
    idempotencyKey?: string;
    now?: Date;
  }): Promise<{ nonce: string; expiresAt: Date }> {
    const now = input.now ?? new Date();
    const nonce = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + PLAY_INTEGRITY_CHALLENGE_TTL_MS);
    await this.challenges.insertChallenge({
      nonceHash: hashPlayIntegrityNonce(nonce),
      userId: input.userId,
      action: input.action,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      expiresAt,
    });
    return { nonce, expiresAt };
  }

  /**
   * Redeem a nonce: exactly once, only by the member and for the action it was
   * minted for, only before it expires. The status flip IS the check — one
   * `findOneAndUpdate` — so two concurrent requests carrying the same nonce
   * cannot both pass.
   *
   * Called by the guard BEFORE Google is asked to decode anything, so a flood
   * of junk tokens is refused here and cannot spend the decode quota. Store
   * errors propagate; the guard classifies them as an outage.
   */
  async consume(input: {
    nonce: string;
    userId: string;
    action: PlayIntegrityActionName;
    idempotencyKey?: string;
    now?: Date;
  }): Promise<PlayIntegrityConsumeResult> {
    if (!Types.ObjectId.isValid(input.userId)) {
      return { ok: false, reason: 'NONCE_INVALID' };
    }
    const now = input.now ?? new Date();
    const challenge = await this.challenges.consumeIssuedChallenge({
      nonceHash: hashPlayIntegrityNonce(input.nonce),
      userId: input.userId,
      action: input.action,
      now,
    });
    if (!challenge) return { ok: false, reason: 'NONCE_INVALID' };

    // Checked after the flip on purpose: a mismatched request still burns the
    // nonce, so a token cannot be retried against a different command.
    if (
      challenge.idempotencyKey &&
      challenge.idempotencyKey !== input.idempotencyKey?.trim()
    ) {
      return { ok: false, reason: 'NONCE_BINDING_MISMATCH' };
    }

    const createdAt =
      challenge.createdAt instanceof Date
        ? challenge.createdAt
        : new Date(
            challenge.expiresAt.getTime() - PLAY_INTEGRITY_CHALLENGE_TTL_MS,
          );
    return { ok: true, challengeCreatedAt: createdAt };
  }
}
