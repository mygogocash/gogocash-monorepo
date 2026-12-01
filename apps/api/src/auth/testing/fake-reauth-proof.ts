import { Types } from 'mongoose';

import {
  ReauthProofPort,
  type ReauthProofIssue,
  type ReauthProofRow,
  type ReauthProofSpend,
} from '../reauth-proof.port';

type Row = Record<string, unknown> & { _id: Types.ObjectId };

const isDate = (value: unknown): value is Date => value instanceof Date;

/**
 * #6399 Part 5: an in-memory `ReauthProofPort` for the shared contract in CI.
 * It compares as MongoDB does, never casting: a member id matches only an
 * equal ObjectId and a date bound only a stored `Date`. The proof hash is
 * unique, as the store's index makes it, and a repeat is refused with
 * MongoDB's duplicate-key error.
 */
export class FakeReauthProof extends ReauthProofPort {
  fail: Error | null = null;

  constructor(readonly rows: Row[] = []) {
    super();
  }

  async insertIssued(proof: ReauthProofIssue): Promise<void> {
    if (this.fail) throw this.fail;
    if (this.rows.some((row) => row.proof_hash === proof.proofHash)) {
      throw Object.assign(new Error('E11000 duplicate key error'), {
        name: 'MongoServerError',
        code: 11000,
      });
    }
    this.rows.push({
      _id: new Types.ObjectId(),
      proof_hash: proof.proofHash,
      user_id: proof.userId,
      purpose: proof.purpose,
      method: proof.method,
      subject_hash: proof.subjectHash,
      status: 'issued',
      issued_at: proof.issuedAt,
      expires_at: proof.expiresAt,
    });
  }

  async spend(spend: ReauthProofSpend): Promise<ReauthProofRow | null> {
    if (this.fail) throw this.fail;
    const row = this.rows.find(
      (stored) =>
        stored.proof_hash === spend.proofHash &&
        stored.user_id instanceof Types.ObjectId &&
        stored.user_id.equals(spend.userId) &&
        stored.purpose === spend.purpose &&
        stored.status === 'issued' &&
        isDate(stored.expires_at) &&
        stored.expires_at.getTime() > spend.now.getTime() &&
        (!spend.issuedAfter ||
          (isDate(stored.issued_at) &&
            stored.issued_at.getTime() >= spend.issuedAfter.getTime())),
    );
    if (!row) return null;
    Object.assign(row, { status: 'consumed', consumed_at: spend.now });
    return { ...row } as unknown as ReauthProofRow;
  }
}
