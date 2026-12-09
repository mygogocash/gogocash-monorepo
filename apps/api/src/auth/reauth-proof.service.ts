import { createHash, randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import { sha256HexDigest } from '../common/sha256-hex';

import { ReauthProofPort } from './reauth-proof.port';
import {
  REAUTH_PROOF_TTL_MS,
  type ReauthProofMethod,
  type ReauthProofPurpose,
} from './schemas/reauth-proof.schema';

export type ReauthProofConsumeResult =
  | { ok: true; method: ReauthProofMethod }
  | { ok: false; reason: 'PROOF_INVALID' | 'PROOF_SUBJECT_MISMATCH' };

/** What the database stores instead of the 256-bit random proof token itself. */
export function hashReauthProof(proof: string): string {
  return sha256HexDigest(proof.trim());
}

/**
 * What the database stores instead of the proven identifier. Normalized so an
 * E.164 number or an email compares the same however it was cased or padded.
 */
export function hashReauthSubject(subject: string): string {
  return createHash('sha256')
    .update(subject.trim().toLowerCase())
    .digest('hex');
}

/**
 * Issues and spends single-use "it's really you" proofs (#3665).
 *
 * A caller first checks that the member just passed a fresh check on a sign-in
 * method the account already holds (a text-message code to the current phone
 * for #3665; a code to the current email or the account's password for the
 * email change in #3664), then calls `issue`. The sensitive change calls
 * `consume` before it writes. Nothing here knows about phones or emails: a
 * later change (add phone #3670) adds a purpose and a method and reuses both
 * calls as they are.
 *
 * A proof is 32 random bytes as unpadded base64url, and only its SHA-256 is
 * written down. Neither the proof nor the subject is ever logged.
 */
@Injectable()
export class ReauthProofService {
  // #6399 Part 5: the store is reached only through the port.
  constructor(private readonly proofStore: ReauthProofPort) {}

  async issue(input: {
    userId: string;
    purpose: ReauthProofPurpose;
    method: ReauthProofMethod;
    subject: string;
    now?: Date;
  }): Promise<{ proof: string; expiresAt: Date }> {
    const now = input.now ?? new Date();
    const proof = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + REAUTH_PROOF_TTL_MS);
    await this.proofStore.insertIssued({
      proofHash: hashReauthProof(proof),
      userId: new Types.ObjectId(input.userId),
      purpose: input.purpose,
      method: input.method,
      subjectHash: hashReauthSubject(input.subject),
      issuedAt: now,
      expiresAt,
    });
    return { proof, expiresAt };
  }

  /**
   * Spend a proof: exactly once, only by the member and for the purpose it was
   * issued for, only before it expires, and only when it was issued after
   * `issuedAfter` (the account's last sign-out everywhere). The status flip IS
   * the check, in one `findOneAndUpdate`, so two concurrent requests carrying
   * the same proof cannot both pass.
   *
   * The subject is compared after the flip on purpose: a proof for a number the
   * account no longer holds is burned, not left to retry. Store errors
   * propagate to the caller.
   */
  async consume(input: {
    proof: string;
    userId: string;
    purpose: ReauthProofPurpose;
    subject: string;
    issuedAfter?: Date;
    now?: Date;
  }): Promise<ReauthProofConsumeResult> {
    const proof = typeof input.proof === 'string' ? input.proof.trim() : '';
    if (!proof || !Types.ObjectId.isValid(input.userId)) {
      return { ok: false, reason: 'PROOF_INVALID' };
    }
    const now = input.now ?? new Date();
    const issuedAfter =
      input.issuedAfter instanceof Date &&
      Number.isFinite(input.issuedAfter.getTime())
        ? input.issuedAfter
        : undefined;
    const spent = await this.proofStore.spend({
      proofHash: hashReauthProof(proof),
      userId: new Types.ObjectId(input.userId),
      purpose: input.purpose,
      now,
      ...(issuedAfter ? { issuedAfter } : {}),
    });
    if (!spent) return { ok: false, reason: 'PROOF_INVALID' };
    if (spent.subject_hash !== hashReauthSubject(input.subject)) {
      return { ok: false, reason: 'PROOF_SUBJECT_MISMATCH' };
    }
    return { ok: true, method: spent.method };
  }
}
