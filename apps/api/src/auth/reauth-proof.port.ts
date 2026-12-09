import type { Types } from 'mongoose';

import type {
  ReauthProofMethod,
  ReauthProofPurpose,
  ReauthProofStatus,
} from './schemas/reauth-proof.schema';

/** A stored proof, with the stored field names. */
export type ReauthProofRow = {
  _id: Types.ObjectId;
  proof_hash: string;
  user_id: Types.ObjectId;
  purpose: ReauthProofPurpose;
  method: ReauthProofMethod;
  subject_hash: string;
  status: ReauthProofStatus;
  issued_at: Date;
  expires_at: Date;
  consumed_at?: Date;
};

/** A proof to store as issued. Hashes only: never the proof or subject. */
export type ReauthProofIssue = {
  proofHash: string;
  userId: Types.ObjectId;
  purpose: ReauthProofPurpose;
  method: ReauthProofMethod;
  subjectHash: string;
  issuedAt: Date;
  expiresAt: Date;
};

/** Which proof to spend, and when. */
export type ReauthProofSpend = {
  proofHash: string;
  userId: Types.ObjectId;
  purpose: ReauthProofPurpose;
  now: Date;
  /** When set, only a proof issued at or after it is spent. */
  issuedAfter?: Date;
};

/**
 * The re-authentication proof store (#6399 Part 5). The service keeps the
 * hashing, the input checks and the subject comparison after the spend.
 * Every method propagates a store error.
 */
export abstract class ReauthProofPort {
  /**
   * Stores the proof as issued. A proof hash already stored is refused by
   * the store, and that error propagates.
   */
  abstract insertIssued(proof: ReauthProofIssue): Promise<void>;

  /**
   * Spends an issued proof once, in one atomic write: the proof hash, member
   * and purpose match, it expires after `now`, and it was issued at or after
   * `issuedAfter` when given. Marks it consumed at `now` and answers the row
   * after, or `null` with nothing written. Of concurrent spends of one proof,
   * exactly one gets the row.
   */
  abstract spend(spend: ReauthProofSpend): Promise<ReauthProofRow | null>;
}
