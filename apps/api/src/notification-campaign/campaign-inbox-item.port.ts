import type { Types } from 'mongoose';

/**
 * The "GoGoCash updates" items, as a port of the data-access layer (#6400
 * Parts 7 and 9), in the collection's owner's folder.
 * `CampaignInboxMemberDataService` exports and erases a member's items
 * through it, and `CampaignUpdatesService` delivers items to members and reads
 * the member's feed through it.
 * `MongoCampaignInboxItemAdapter` is the MongoDB side, and every adapter runs
 * `campaign-inbox-item.port.contract.ts`.
 */

/** What an export reads of one item: the two fields it lists, and the row id. */
export type CampaignInboxItemExportRow = {
  _id: Types.ObjectId;
  campaign_id: Types.ObjectId;
  created_at?: Date;
};

/**
 * One item as the feed reads it: the whole stored row (no projection), so
 * `user_id` comes with the three fields the feed uses.
 */
export type CampaignInboxFeedRow = {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  campaign_id: Types.ObjectId;
  created_at: Date;
};

/** A place in the feed: the item the previous page ended on. */
export type CampaignInboxFeedPosition = {
  createdAt: Date;
  id: Types.ObjectId;
};

export type CampaignInboxFeedQuery = {
  /** Only items strictly older than this place, in feed order; null for the newest. */
  after: CampaignInboxFeedPosition | null;
  /** Only items delivered strictly after this instant; null for all. */
  deliveredAfter: Date | null;
  /** The most rows to read. */
  limit: number;
};

export abstract class CampaignInboxItemPort {
  /**
   * The member's items, newest first (`created_at` then `_id`, both
   * descending), as `{ _id, campaign_id, created_at }` and nothing else. Only
   * this member's rows; a member with none gets `[]`. A store failure throws.
   */
  abstract listForMember(
    userId: Types.ObjectId,
  ): Promise<CampaignInboxItemExportRow[]>;

  /**
   * Removes every item of this member and no other row, and answers how many
   * went (0 for a member with none). A store failure throws, so an erasure is
   * never read as done.
   */
  abstract deleteForMember(userId: Types.ObjectId): Promise<number>;

  /**
   * One page of this member's feed, newest first (`created_at` then `_id`,
   * both descending), at most `limit` rows. Only this member's rows. `after`
   * keeps the rows strictly past that place in the order (an older
   * `created_at`, or the same `created_at` with a smaller `_id`).
   * `deliveredAfter` keeps rows whose `created_at` is strictly later. Both
   * filters may be set. A member with none, or a page past the end, gets
   * `[]`. A store failure throws.
   */
  abstract listFeedPage(
    userId: Types.ObjectId,
    query: CampaignInboxFeedQuery,
  ): Promise<CampaignInboxFeedRow[]>;

  /**
   * This member's item for this campaign, or null. Another member's item for
   * the same campaign is never returned. A store failure throws; it is never
   * read as "no item".
   */
  abstract findForMemberAndCampaign(
    userId: Types.ObjectId,
    campaignId: Types.ObjectId,
  ): Promise<CampaignInboxFeedRow | null>;

  /**
   * Puts this campaign in each of these members' feeds: one item per member
   * with `created_at` = `now`, for every member who has none for the campaign
   * yet, and answers how many items it wrote (the new ones only). A member who
   * already has the item is left as it is, with its original `created_at`; a
   * member listed twice gets one item. An empty list writes nothing and
   * answers 0.
   *
   * Idempotent and safe at once from several callers: the same batch from two
   * drains ends with exactly one item per member and campaign, no call fails
   * because the other won a race for a member, and the counts the calls answer
   * add up to the items written. Any other failure throws as it came, so a
   * delivery is never read as done. The one item per member and campaign is
   * the store's own unique key, built by `ensureIndexes`.
   */
  abstract deliver(
    campaignId: Types.ObjectId,
    userIds: readonly Types.ObjectId[],
    now: Date,
  ): Promise<number>;

  /**
   * Makes sure the store enforces what the port relies on (one item per
   * member and campaign, and a fast feed read). Safe to call again and from
   * several callers. A failure throws, and nothing may be delivered after it.
   */
  abstract ensureIndexes(): Promise<void>;
}
