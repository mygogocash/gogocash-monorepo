import type { Types } from 'mongoose';

/**
 * A member's read position in the "GoGoCash updates" feed, as a port of the
 * data-access layer (#6400 Part 7). Only the member-data side is here: the
 * export reads the position and the erasure deletes it. The feed's `$max`
 * write stays in `CampaignUpdatesService` until the next Part.
 * `MongoCampaignInboxCursorAdapter` is the MongoDB side, and every adapter
 * runs `campaign-inbox-cursor.port.contract.ts`.
 */

/** What an export reads of the cursor. */
export type CampaignInboxCursorExportRow = {
  _id: Types.ObjectId;
  read_through_at?: Date;
  updatedAt?: Date;
};

export abstract class CampaignInboxCursorPort {
  /**
   * The member's cursor as `{ _id, read_through_at, updatedAt }` and nothing
   * else, or null when the member never opened the feed. Another member's
   * cursor is never returned. A store failure throws; it is never read as
   * "no cursor".
   */
  abstract findForMember(
    userId: Types.ObjectId,
  ): Promise<CampaignInboxCursorExportRow | null>;

  /**
   * Removes the member's cursor and no other row, and answers how many went
   * (0 or 1). A store failure throws.
   */
  abstract deleteForMember(userId: Types.ObjectId): Promise<number>;
}
