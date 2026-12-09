import type { TransactionToken } from 'src/data-access/transaction.port';
import type { ClaimCandidate } from 'src/user/mycashback-claim';

/**
 * #6405 Part Q1b, PR B: the data access of the admin MyCashback claim
 * (`AdminMyCashbackClaimService`). The service keeps every rule: the HQ-only
 * check, the member and market checks, the contact rules, the code itself
 * (drawn, hashed and compared in the service), the attempt limit, which
 * accounts a claim may link and the audit rows. The port stores and reads the
 * link codes, reads the MyCashback accounts a contact names, and links an
 * account to a member, as the service did before the move.
 *
 * Ids are 24 hex digits; a member id names a GoGoCash member, an account id a
 * MyCashback account. A store failure rejects from every method; no method
 * answers false, null or an empty list when the store fails.
 */

/** The channel the operator proved the contact on. */
export type MyCashbackClaimChannel = 'email' | 'phone';

/**
 * The hash a spent code holds instead of a code's hash, so that it can never
 * be compared again. A live code is one that is not verified, does not hold
 * this hash and has not expired.
 */
export const SPENT_CLAIM_CODE_HASH = 'consumed';

/**
 * A member's code for one contact, as `findCode` read it. Opaque beyond its
 * fields: only the adapter that read it can count an attempt on it or spend
 * it, and it does so on the code as read.
 */
export interface MyCashbackClaimCode {
  readonly verified: boolean;
  /** The code's hash, or `SPENT_CLAIM_CODE_HASH` once spent. */
  readonly otpHash: string;
  readonly expiresAt: Date;
  /** Wrong codes counted so far. */
  readonly attempts: number;
  /** The address the code was mailed to, when one is stored. */
  readonly deliveryEmail?: string;
}

/** A new code for a member and a contact, as the service built it. */
export type NewMyCashbackClaimCode = {
  otpHash: string;
  deliveryEmail: string;
  expiresAt: Date;
};

/** How a link is stamped on the member. */
export type MyCashbackClaimLink = {
  linkedAt: Date;
  /** Who linked it (`admin:<id>`). */
  linkedBy: string;
};

/** What spending a code records: when, and what the claim did. */
export type MyCashbackClaimSpend = {
  verifiedAt: Date;
  /** The accounts the claim linked, as ids. */
  linked: readonly string[];
  /** The accounts another member already held, as ids. */
  conflicted: readonly string[];
};

export abstract class AdminMyCashbackClaimPort {
  /**
   * Deletes every code for the contact, of any member, that is not verified
   * and has expired by `now` (an expiry equal to `now` is expired). A
   * verified code and a code of another contact or channel are kept.
   */
  abstract deleteExpiredCodes(
    channel: MyCashbackClaimChannel,
    target: string,
    now: Date,
  ): Promise<void>;

  /**
   * Whether a member other than `memberId` holds a live code for the
   * contact at `now`: not verified, not spent, and expiring after `now`.
   */
  abstract hasLiveCodeOfAnotherMember(
    memberId: string,
    channel: MyCashbackClaimChannel,
    target: string,
    now: Date,
  ): Promise<boolean>;

  /**
   * Stores the member's new code for the contact: it replaces the member's
   * code for that contact (its hash, address and expiry; attempts back to 0;
   * not verified; every other stored field kept), or stores a new one with
   * the store's defaults. Answers `'duplicate'`, with nothing stored, when a
   * unique key refuses it (another member's live code for the contact).
   */
  abstract storeCode(
    memberId: string,
    channel: MyCashbackClaimChannel,
    target: string,
    code: NewMyCashbackClaimCode,
  ): Promise<'stored' | 'duplicate'>;

  /**
   * Gives up the member's code for the contact, only while it still holds
   * `otpHash`: a newer code that replaced it is kept.
   */
  abstract giveUpCode(
    memberId: string,
    channel: MyCashbackClaimChannel,
    target: string,
    otpHash: string,
  ): Promise<void>;

  /** The member's code for the contact, whatever its state, or null. */
  abstract findCode(
    memberId: string,
    channel: MyCashbackClaimChannel,
    target: string,
  ): Promise<MyCashbackClaimCode | null>;

  /**
   * Counts one wrong code on `code` as read: its attempts as read, plus one.
   * Rejects, writing nothing, when the code is no longer stored or the
   * stored code fails the store's checks. Rejects for a code this adapter
   * did not read.
   */
  abstract countWrongAttempt(code: MyCashbackClaimCode): Promise<void>;

  /**
   * The accounts whose stored phone number is one of `phoneNumbers`
   * (exactly), each with its id, phone number, email and banned flag as
   * stored, at most `limit`, in the store's order.
   */
  abstract findAccountsByPhone(
    phoneNumbers: readonly string[],
    limit: number,
  ): Promise<ClaimCandidate[]>;

  /**
   * The accounts whose stored email is one of `emails`, in any letter case,
   * as `findAccountsByPhone` answers them.
   */
  abstract findAccountsByEmail(
    emails: readonly string[],
    limit: number,
  ): Promise<ClaimCandidate[]>;

  /** In the run `tx`: the member that holds account `accountId`, or null. */
  abstract findLinkHolder(
    accountId: string,
    tx: TransactionToken,
  ): Promise<string | null>;

  /**
   * In the run `tx`: links account `accountId` to member `memberId` (once,
   * whatever the member already holds is kept), stamps `link` and clears
   * the member's release stamp. Answers false, writing nothing, when the
   * member is not stored, is disabled, is erased or asked for deletion.
   */
  abstract linkToMember(
    memberId: string,
    accountId: string,
    link: MyCashbackClaimLink,
    tx: TransactionToken,
  ): Promise<boolean>;

  /**
   * In the run `tx`: spends `code` as read: verified, the spent hash, the
   * time and the accounts the claim linked and found held. Rejects, writing
   * nothing, as `countWrongAttempt` does.
   */
  abstract spendCode(
    code: MyCashbackClaimCode,
    spend: MyCashbackClaimSpend,
    tx: TransactionToken,
  ): Promise<void>;
}
