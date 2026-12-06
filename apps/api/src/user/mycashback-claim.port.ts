/**
 * #6399 Part 12, PR B: the data access of the member MyCashback claim
 * (`MyCashbackClaimService`). The service keeps every rule: the closed gate,
 * the member check (through `UserReadPort`), the contact rules, the code
 * itself (drawn, hashed and compared in the service), the attempt limit and
 * which accounts a claim may link. The port reads the MyCashback accounts a
 * proven contact names, links an account to a member, and stores and reads
 * the member's email claim codes, as the service did before the move.
 *
 * Ids are 24 hex digits; a member id names a GoGoCash member, an account id a
 * MyCashback account. A store failure rejects from every method; no method
 * answers null, an empty list or a refusal when the store fails.
 */

/**
 * The hash a spent code holds instead of a code's hash, so that it can never
 * be compared again.
 */
export const SPENT_EMAIL_CLAIM_CODE_HASH = 'consumed';

/**
 * A MyCashback account a contact read found: its id and the one contact
 * field the read asked for, as stored (no other field of the account).
 */
export type MyCashbackClaimAccount = {
  /** `usermycashbacks._id`, as 24 hex digits. */
  id: string;
  phoneNumber?: string | null;
  email?: string | null;
};

/**
 * A member's email claim code, as `findEmailCode` read it. Opaque beyond its
 * fields: only the adapter that read it can count an attempt on it or spend
 * it, and it does so on the code as read.
 */
export interface MemberEmailClaimCode {
  readonly verified: boolean;
  /** The code's hash, or `SPENT_EMAIL_CLAIM_CODE_HASH` once spent. */
  readonly otpHash: string;
  readonly expiresAt: Date;
  /** Wrong codes counted so far. */
  readonly attempts: number;
}

/** A new code for a member and an address, as the service built it. */
export type NewMemberEmailClaimCode = {
  otpHash: string;
  expiresAt: Date;
};

/** What spending a code records: when, and what the claim did. */
export type MemberEmailClaimSpend = {
  verifiedAt: Date;
  /** The accounts the claim linked, as ids. */
  linked: readonly string[];
  /** The accounts another member already held, as ids. */
  conflicted: readonly string[];
};

export abstract class MyCashbackClaimPort {
  /**
   * The accounts whose stored phone number is one of `phoneNumbers`
   * (exactly), each with its id and phone number as stored and no other
   * field, at most `limit`, in the store's order.
   */
  abstract findAccountsByPhone(
    phoneNumbers: readonly string[],
    limit: number,
  ): Promise<MyCashbackClaimAccount[]>;

  /**
   * The accounts whose stored email is one of `emails`, exactly, each with
   * its id and email as stored and no other field, at most `limit`, in the
   * store's order. An address stored with a capital letter is never found.
   * MongoDB: the schema's `email` path is `lowercase`, so Mongoose lower-cases
   * every given address in the query; a given address in mixed case finds
   * the account stored under its lower-case form.
   */
  abstract findAccountsByEmail(
    emails: readonly string[],
    limit: number,
  ): Promise<MyCashbackClaimAccount[]>;

  /** The member that holds account `accountId`, or null. */
  abstract findLinkHolder(accountId: string): Promise<string | null>;

  /**
   * Adds account `accountId` to member `memberId`'s linked accounts (once;
   * what the member already holds is kept) and answers `'linked'` once the
   * write is sent, whether or not a member was stored. Answers `'held'`,
   * writing nothing, when the store's unique key refuses it because another
   * member already holds the account (MongoDB's duplicate key, 11000). Any
   * other failure rejects.
   */
  abstract linkToMember(
    memberId: string,
    accountId: string,
  ): Promise<'linked' | 'held'>;

  /**
   * Stores the member's new code for the address: it replaces the member's
   * email code for that address (its hash and expiry; attempts back to 0;
   * not verified; every other stored field kept), or stores a new one with
   * the store's defaults. A unique key's refusal rejects.
   */
  abstract storeEmailCode(
    memberId: string,
    target: string,
    code: NewMemberEmailClaimCode,
  ): Promise<void>;

  /**
   * Gives up the member's email code for the address, only while it still
   * holds `otpHash`: a newer code that replaced it is kept.
   */
  abstract giveUpEmailCode(
    memberId: string,
    target: string,
    otpHash: string,
  ): Promise<void>;

  /** The member's email code for the address, whatever its state, or null. */
  abstract findEmailCode(
    memberId: string,
    target: string,
  ): Promise<MemberEmailClaimCode | null>;

  /**
   * Counts one wrong code on `code` as read: its attempts as read, plus one.
   * Rejects, writing nothing, when the code is no longer stored or the
   * stored code fails the store's checks. Rejects for a code this adapter
   * did not read.
   */
  abstract countWrongAttempt(code: MemberEmailClaimCode): Promise<void>;

  /**
   * Spends `code` as read: verified, the spent hash, the time and the
   * accounts the claim linked and found held. Rejects, writing nothing, as
   * `countWrongAttempt` does. Rejects, writing nothing, when the spend
   * changes the code's lists and another write changed them since the read
   * (MongoDB: the save's version filter); a spend that changes no list has
   * no such guard and lands.
   */
  abstract spendCode(
    code: MemberEmailClaimCode,
    spend: MemberEmailClaimSpend,
  ): Promise<void>;
}
