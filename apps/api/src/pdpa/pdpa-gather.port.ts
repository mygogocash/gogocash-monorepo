/**
 * The PDPA gather port (#6399 Part 4): the 20 reads the s.30 data export
 * makes while it gathers a member's copy. `MongoPdpaGatherAdapter` is the
 * MongoDB side, and every adapter runs the shared contract in
 * `pdpa-gather.port.contract.ts`. The records belong to other modules; under
 * Fronk's 18 Nov 2026 option A this module reads them in its own adapter.
 *
 * A row is the record as the store holds it, because the export writes most
 * of them whole: every stored field comes back, a field no schema lists any
 * more and a key named `__proto__` included. The one exception is a field the
 * store hides from every default read: a withdrawal never brings back its
 * admin-only return reason or return evidence. An id the store keeps as an
 * ObjectId comes back as its 24-hex text wherever it sits in the row, a date
 * stays a date, and every other value comes back as stored. No Mongoose
 * document and no ObjectId crosses the port.
 *
 * Member ids cross as the text the export was asked for. No method promises
 * an order: the rows come back in the store's own order. Every method reads
 * only, outside a transaction. A store failure throws; no method answers an
 * empty list or null for it.
 */

/** A stored record as plain data: every stored field, ids as 24-hex text. */
export type PdpaGatherRow = Record<string, unknown>;

export abstract class PdpaGatherPort {
  /**
   * The member's whole stored row, or null when no member has the id. An id
   * that cannot be a member id throws, and the read is not sent.
   */
  abstract findMember(userId: string): Promise<PdpaGatherRow | null>;

  /**
   * The MyCashback accounts whose ids are in `ids`, each at most once. An id
   * with no account adds nothing, and no ids answer no rows. The ids are
   * 24-hex text.
   */
  abstract listMyCashbacks(ids: readonly string[]): Promise<PdpaGatherRow[]>;

  /** The member's saved payout methods. */
  abstract listWithdrawMethods(userId: string): Promise<PdpaGatherRow[]>;

  /**
   * The member's withdrawals, without the admin-only `return_reason` and
   * `return_evidence_file`, even where they are stored.
   */
  abstract listWithdrawals(userId: string): Promise<PdpaGatherRow[]>;

  /** The member's favourite offers. */
  abstract listFavoriteOffers(userId: string): Promise<PdpaGatherRow[]>;

  /** The member's missing-order claims. */
  abstract listMissingOrderClaims(userId: string): Promise<PdpaGatherRow[]>;

  /** The member's point rows. */
  abstract listPoints(userId: string): Promise<PdpaGatherRow[]>;

  /** The member's social rewards. */
  abstract listSocialRewards(userId: string): Promise<PdpaGatherRow[]>;

  /** The member's tracked deeplinks. */
  abstract listDeeplinks(userId: string): Promise<PdpaGatherRow[]>;

  /** The member's affiliate mint reservations. */
  abstract listAffiliateMintReservations(
    userId: string,
  ): Promise<PdpaGatherRow[]>;

  /**
   * The member's offer activations of the manual source
   * (`MANUAL_OFFER_ACTIVATION_SOURCE`) only.
   */
  abstract listManualOfferActivations(userId: string): Promise<PdpaGatherRow[]>;

  /** The member's GoGoTrack settings row, or null. */
  abstract findGototrackSettings(userId: string): Promise<PdpaGatherRow | null>;

  /** The member's Terms acceptances. */
  abstract listTermsAcceptances(userId: string): Promise<PdpaGatherRow[]>;

  /** The member's Terms decisions. */
  abstract listTermsDecisions(userId: string): Promise<PdpaGatherRow[]>;

  /** The member's GoGoPass membership row, or null. */
  abstract findGoGoPassMembership(
    userId: string,
  ): Promise<PdpaGatherRow | null>;

  /** The member's GoGoPass enrollment permit, or null. */
  abstract findGoGoPassEnrollmentPermit(
    userId: string,
  ): Promise<PdpaGatherRow | null>;

  /** The member's spending wallets. */
  abstract listSpendWallets(userId: string): Promise<PdpaGatherRow[]>;

  /** The member's spending categories. */
  abstract listSpendCategories(userId: string): Promise<PdpaGatherRow[]>;

  /** The member's spending transactions. */
  abstract listSpendTransactions(userId: string): Promise<PdpaGatherRow[]>;

  /** The member's catalog orders. */
  abstract listCommerceOrders(userId: string): Promise<PdpaGatherRow[]>;
}
