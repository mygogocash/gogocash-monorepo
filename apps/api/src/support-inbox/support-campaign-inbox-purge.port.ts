import type { Types } from 'mongoose';

/**
 * The "GoGoCash updates" purge of the support retention sweep, as a port of
 * the data-access layer (#6468 Part 10c). `SupportRetentionService` counts,
 * pages and deletes old feed items and read cursors only through it.
 * `MongoSupportCampaignInboxPurgeAdapter` is the MongoDB side, in this
 * module's own folder (founder rule A, 18 Nov 2026, #6402 question 2: the
 * inbox reaches other modules' records through its own adapter), and every
 * adapter runs `support-campaign-inbox-purge.port.contract.ts`.
 *
 * What "expired" means is fixed here, for a `cutoff` the service gives (12
 * months before the run):
 * - an item (`'items'`) is expired when it was delivered strictly before the
 *   cutoff (`created_at`) and its id was minted in an earlier second than the
 *   cutoff's (the id is minted in the same write that stamps `created_at`, so
 *   the id bound narrows the scan to the default id index; the time keeps the
 *   rule exact);
 * - a read cursor (`'cursors'`) is expired when it has neither moved
 *   (`read_through_at`) nor been written (`updatedAt`) since before the
 *   cutoff: both strictly before it.
 * A row with the time field missing, or not a date, is never expired.
 *
 * The rules of the sweep stay in the service: the cutoff, the per-run cap
 * and an uncapped run, the page size, the page loop and the report. Ids cross
 * as the store keeps them (`ObjectId`) and only come back to this port. No
 * method opens a transaction, logs, or reads a field other than the id and
 * the times of its rule. A store failure throws: no method answers zero, an
 * empty list or `false` in its place.
 */

/** Which "GoGoCash updates" rows a call is about: feed items or read cursors. */
export type SupportCampaignInboxTarget = 'items' | 'cursors';

export type SupportCampaignInboxExpiredPage = {
  /** The retention line: see the rule of each target above. */
  cutoff: Date;
  /**
   * Only rows whose id sorts strictly after this one, which is the last id
   * of the page before. `null` starts at the front.
   */
  after: Types.ObjectId | null;
  /**
   * The most ids the page holds. A positive whole number: the MongoDB adapter
   * hands it to the driver as the sweep did before the move, and the service
   * never passes less than 1.
   */
  limit: number;
};

export abstract class SupportCampaignInboxPurgePort {
  /**
   * How many rows of `target` are expired at `cutoff`, counting at most
   * `limit` of them; `null` counts them all. Nothing is written.
   */
  abstract countExpired(
    target: SupportCampaignInboxTarget,
    cutoff: Date,
    limit: number | null,
  ): Promise<number>;

  /**
   * The ids of one page of expired rows of `target`, in id order, after
   * `page.after`, at most `page.limit` of them. Nothing else of a row is
   * answered, and nothing is written.
   */
  abstract listExpiredIds(
    target: SupportCampaignInboxTarget,
    page: SupportCampaignInboxExpiredPage,
  ): Promise<Types.ObjectId[]>;

  /**
   * Deletes the rows of `target` among `ids` that are still expired at
   * `cutoff` by its time fields, in one write, and answers how many went. A
   * listed row that changed since its page was read (a cursor the member
   * just moved) is kept, and so is every row not listed. For an item, only
   * `created_at` is tested again here, not the id bound: an id from
   * `listExpiredIds` already met it, and the sweep deleted on the time alone
   * before the move.
   */
  abstract deleteExpired(
    target: SupportCampaignInboxTarget,
    cutoff: Date,
    ids: readonly Types.ObjectId[],
  ): Promise<number>;

  /**
   * Whether at least one more expired row of `target` sorts after `after`
   * (`null`: anywhere). Nothing is written.
   */
  abstract hasExpiredAfter(
    target: SupportCampaignInboxTarget,
    cutoff: Date,
    after: Types.ObjectId | null,
  ): Promise<boolean>;
}
