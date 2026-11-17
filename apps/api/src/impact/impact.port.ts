import type { ImpactRefreshSet } from './impact-catalogue-refresh';

/**
 * Impact's port of the data-access layer (#6398 Part 3). The catalogue
 * refresh, the offer reads and the issued-link receipt go through it.
 * `MongoImpactAdapter` is the MongoDB side, and every adapter runs the shared
 * contract in `impact.port.contract.ts`.
 *
 * The Partner API calls stay in `ImpactService` and the provider. They are
 * not port methods. The provider takes every date and passes it in; an
 * adapter never reads the clock.
 *
 * Offer and Deeplink rows belong to other modules, and the provider only
 * sees the fields it reads. A store failure throws from the port with the
 * store's own error. The two exceptions are the fee percent and the fee-flag
 * read, which log and answer "nothing" where the provider always swallowed
 * the failure: that swallowing stays in the helpers in
 * `offer/program-fee-mode.ts`, which the adapter calls.
 */

/** A stored Impact programme as the refresh plan reads it: the id and the stored terms. */
export type ImpactStoredProgramme = {
  offer_id?: unknown;
  commissions?: unknown;
};

/** The Impact offer fields a mint or a re-read uses. A field the row lacks is absent. */
export type ImpactOfferRow = {
  tracking_link?: unknown;
  allows_deep_linking?: unknown;
  commissions?: unknown;
};

/** What one refresh write did. See `ImpactPort.refreshProgramme`. */
export type ImpactRefreshOutcome = 'written' | 'unmatched' | 'unchanged';

/**
 * The receipt of an issued link: one row per member, programme, merchant and
 * destination. `userId` is a member id in object id form. `destinationHash`
 * is the sha256 of `destinationUrl`.
 */
export type ImpactMintReceipt = {
  userId: string;
  offerId: number;
  merchantId: number;
  destinationHash: string;
  deeplink: string;
  destinationUrl: string;
};

export abstract class ImpactPort {
  /**
   * Fee Structure's system percent while the manual-fee switch is on, or
   * undefined when the switch is off, the model is absent, or the read
   * fails. Never throws.
   */
  abstract manualFeePercent(): Promise<number | undefined>;

  /**
   * The stored Impact programmes a refresh may rewrite: source impact and not
   * in manual sync mode, as `{ offer_id, commissions }`. At most `limit`
   * rows, with no promise about which when there are more. The caller asks
   * for one more than it accepts, so it can tell "too many" apart. Another
   * network's row with the same `offer_id` is not returned. Throws when the
   * store cannot be read.
   */
  abstract readStoredProgrammes(
    limit: number,
  ): Promise<ImpactStoredProgramme[]>;

  /**
   * The programme as the next `refreshProgramme` for this `offer_id` finds
   * it, read just before that write, for the Manual fee flag. Null when
   * `feePercent` is undefined (nothing is read), when no row matches, or
   * when the read fails: a failed read is logged and swallowed. Never
   * throws. The row is the lean read as stored, with its own `_id`.
   */
  abstract manualFeeBefore(
    offerId: number,
    feePercent: number | undefined,
  ): Promise<Record<string, unknown> | null>;

  /**
   * Set exactly the keys of `set` on the Impact programme with this
   * `offer_id` that is not in manual sync mode. Never inserts, and leaves
   * `updatedAt` as it was, because the refresh's own clock is
   * `partner_last_synced_at`. Answers `written` when a row changed,
   * `unmatched` when no row matched (the programme is gone, or turned
   * manual since the read), and `unchanged` when a row matched and already
   * held these values. Throws when the write fails, and then nothing is
   * changed.
   */
  abstract refreshProgramme(
    offerId: number,
    set: ImpactRefreshSet,
  ): Promise<ImpactRefreshOutcome>;

  /**
   * The Impact offer with this `offer_id`, or null. A plain row of
   * `tracking_link`, `allows_deep_linking` and `commissions`, each present
   * only when stored. An offer of another network with the same `offer_id`
   * is not this offer. Throws when the store cannot be read.
   */
  abstract readOffer(offerId: number): Promise<ImpactOfferRow | null>;

  /**
   * Record that this link was issued, in one upsert on the receipt's
   * identity (source impact, member, offer, merchant, destination hash).
   * The first call stores the row with one tap time (`tappedAt`). A later
   * call for the same identity overwrites `deeplink` and `destination_url`
   * and appends one more tap time. Any other member, merchant, offer or
   * destination is another row. Throws when the write fails, or when
   * `userId` is not an object id, and then nothing is stored.
   */
  abstract recordMintReceipt(
    receipt: ImpactMintReceipt,
    tappedAt: Date,
  ): Promise<void>;
}
