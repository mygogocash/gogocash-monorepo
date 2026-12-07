import type { Types } from 'mongoose';

/** The MobileSession fields a hand-off carries; never a secret. */
export type MobileAuthHandoffSession = Record<string, string | boolean | null>;

/** A stored hand-off, with the stored field names. */
export type MobileAuthHandoffRow = {
  _id: Types.ObjectId;
  code_hash: string;
  state_hash: string;
  code_challenge: string;
  user_id: string;
  session: MobileAuthHandoffSession;
  createdAt?: Date;
  updatedAt?: Date;
};

/** A hand-off to store. Hashes only: never the code or the state. */
export type MobileAuthHandoffIssue = {
  codeHash: string;
  codeChallenge: string;
  stateHash: string;
  /** The member's id as 24 hex characters, stored as text. */
  userId: string;
  session: MobileAuthHandoffSession;
};

/** Which hand-off to redeem. */
export type MobileAuthHandoffConsume = {
  codeHash: string;
  codeChallenge: string;
  stateHash: string;
  /** Only a hand-off stored at or after this time is redeemed. */
  notBefore: Date;
};

/**
 * The single-use native sign-in hand-off store (#6399 Part 11). The service
 * draws the code, hashes the code and the state, builds the session and
 * computes the time bound. Every method propagates a store error; none reads
 * it as a missing hand-off.
 */
export abstract class MobileAuthHandoffPort {
  /**
   * Stores the hand-off, stamped with the store's time. A code hash already
   * stored is refused by the store, and that error propagates.
   */
  abstract issue(issue: MobileAuthHandoffIssue): Promise<void>;

  /**
   * Redeems a hand-off once, in one atomic delete: the code hash, code
   * challenge and state hash all match, and it was stored at or after
   * `notBefore`. Answers the row it removed, or `null` with nothing removed.
   * Of concurrent redemptions of one code, exactly one gets the row.
   */
  abstract consume(
    consume: MobileAuthHandoffConsume,
  ): Promise<MobileAuthHandoffRow | null>;
}
