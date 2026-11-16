import type { Types } from 'mongoose';

/**
 * The "GoGoCash updates" items, as a port of the data-access layer (#6400
 * Part 7), in the collection's owner's folder. Only the member-data side is
 * here: `CampaignInboxMemberDataService` exports and erases a member's items
 * through it. `CampaignUpdatesService` (the feed, the delivery bulk write)
 * still uses the model; its methods join this port in the next Part.
 * `MongoCampaignInboxItemAdapter` is the MongoDB side, and every adapter runs
 * `campaign-inbox-item.port.contract.ts`.
 */

/** What an export reads of one item: the two fields it lists, and the row id. */
export type CampaignInboxItemExportRow = {
  _id: Types.ObjectId;
  campaign_id: Types.ObjectId;
  created_at?: Date;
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
}
