/**
 * The PDPA consent port (#6399 Part 3). Consent decisions and the
 * account-link rows go through it. `MongoPdpaConsentAdapter` is the MongoDB
 * side. Ids cross as 24-character hex strings. No Mongoose document and no
 * BSON value comes back. Writes here run outside a transaction. A store
 * failure throws, except a duplicate key on the account-link id: that one
 * answers the existing row when the stored tuple is the one asked for, and
 * rethrows the store's own error when it is not.
 */

export type ConsentPurposeInput = {
  purposeCode: string;
  granted: boolean;
  consentText?: string;
};

/** The decision row `recordConsent` inserts. Absent stays absent. */
export type ConsentDecisionInsert = {
  consentId: string;
  userId?: string;
  method: string;
  purposes: readonly ConsentPurposeInput[];
  locale?: string;
  policyVersion?: number;
};

/** The fields a purpose lookup reads. `purposeCode` and `granted` are stored on every purpose. */
export type ConsentPurposeRead = {
  purposeCode: string;
  granted: boolean;
  consentText?: string;
};

/**
 * Which latest decision to read. Each kind is one query the service sends
 * today, including the key order inside that query.
 */
export type LatestConsentQuery =
  | {
      kind: 'install-purpose';
      consentId: string;
      purposeCodes: readonly string[];
    }
  | { kind: 'install-decision'; consentId: string }
  | {
      kind: 'account-purpose';
      userId: string;
      purposeCodes: readonly string[];
    }
  | { kind: 'account-decision'; userId: string }
  | { kind: 'linked-decisions'; consentIds: readonly string[] };

export abstract class PdpaConsentPort {
  /**
   * Inserts one append-only decision and returns its id. Throws when the
   * store refuses the insert, and does not answer an id for that.
   */
  abstract insertDecision(row: ConsentDecisionInsert): Promise<{ id: string }>;

  /**
   * Inserts the account-link identity when that exact tuple is absent, and
   * answers the existing row when it is already there. A duplicate key whose
   * stored tuple is this one answers that row's id. A duplicate key whose
   * stored tuple is anything else rethrows the store's error. Any other
   * store failure throws. Returns null only when the store answers no row.
   */
  abstract upsertAccountLink(
    consentId: string,
    userId: string,
  ): Promise<{ id: string } | null>;

  /**
   * The newest matching decision, `createdAt` descending and a higher id
   * breaking a tie. The answer has `purposes` and no other field. No row
   * answers null. Throws when the store cannot be read, and does not answer
   * null for that.
   */
  abstract findLatest(
    query: LatestConsentQuery,
  ): Promise<{ purposes?: ConsentPurposeRead[] } | null>;

  /**
   * Account-link rows for the member, newest `createdAt` first and a higher
   * id breaking a tie, at most the scan cap. Each answer has `consentId`
   * only, untrimmed, duplicates included. Throws when the store cannot be
   * read, and does not answer an empty list for that.
   */
  abstract findLinkedConsentIds(
    userId: string,
  ): Promise<Array<{ consentId?: string }>>;

  /**
   * Deletes the member's account-link rows and no decision rows. Answers how
   * many were deleted. Zero is a real answer when the member has none.
   * Throws when the store refuses the delete, and does not answer zero for
   * that.
   */
  abstract deleteAccountLinks(userId: string): Promise<number>;
}
