import type { AddSignInPurpose } from './schemas/reauth-proof.schema';

/** A MiniPay sign-in nonce to store: no member and no purpose. */
export type SiweSignInNonceIssue = {
  /** The wallet, already trimmed and lower-cased by the service. */
  address: string;
  nonce: string;
};

/** A "prove it's you" nonce to store for one member, wallet and purpose. */
export type SiweProofNonceIssue = {
  nonce: string;
  /** The account's main MiniPay wallet, lower-case. */
  address: string;
  /** The member's id as 24 hex characters. */
  userId: string;
  purpose: AddSignInPurpose;
};

/** Which sign-in nonce to spend. */
export type SiweSignInNonceSpend = {
  nonce: string;
  /** The wallet as signed; the store matches it lower-cased. */
  address: string;
  /** Only a nonce stored at or after this time is spent. */
  notBefore: Date;
};

/** Which proof nonce to spend. */
export type SiweProofNonceSpend = {
  nonce: string;
  /** Matched as given (the service passes it lower-case). */
  address: string;
  /** The member's id as 24 hex characters. */
  userId: string;
  purpose: AddSignInPurpose;
  /** Only a nonce stored at or after this time is spent. */
  notBefore: Date;
};

/**
 * The single-use SIWE nonce store of MiniPay sign-in, wallet linking and the
 * MiniPay "prove it's you" (#6399 Part 11). A sign-in nonce has no member
 * and no purpose; a proof nonce has both, and neither kind ever spends as
 * the other. The service draws the nonce, checks the wallet and computes
 * every time bound. Every method propagates a store error; none reads it as
 * a missing nonce.
 */
export abstract class SiweNoncePort {
  /**
   * Stores a sign-in nonce, stamped with the store's time. A nonce already
   * stored is refused by the store, and that error propagates.
   */
  abstract issueSignIn(issue: SiweSignInNonceIssue): Promise<void>;

  /**
   * Stores a proof nonce, the member as an id (never as text), stamped with
   * the store's time. A nonce already stored is refused by the store, and
   * that error propagates.
   */
  abstract issueProof(issue: SiweProofNonceIssue): Promise<void>;

  /**
   * Spends a sign-in nonce once, in one atomic delete: the nonce matches,
   * the wallet matches lower-cased, it was stored at or after `notBefore`,
   * and it has no purpose. Answers `true` when it removed the nonce, `false`
   * with nothing removed. Of concurrent spends of one nonce, exactly one
   * answers `true`.
   */
  abstract spendSignIn(spend: SiweSignInNonceSpend): Promise<boolean>;

  /**
   * Spends a proof nonce once, in one atomic delete: the nonce, wallet,
   * member and purpose match, and it was stored at or after `notBefore`.
   * Answers `true` when it removed the nonce, `false` with nothing removed.
   */
  abstract spendProof(spend: SiweProofNonceSpend): Promise<boolean>;
}
