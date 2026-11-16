import type { Types } from 'mongoose';

/**
 * A member's read position in the "GoGoCash updates" feed, as a port of the
 * data-access layer (#6400 Parts 7 and 9). The member export reads the whole
 * position and the erasure deletes it; the feed reads the instant and moves it
 * forward. `MongoCampaignInboxCursorAdapter` is the MongoDB side, and every
 * adapter runs `campaign-inbox-cursor.port.contract.ts`.
 */

/** What an export reads of the cursor. */
export type CampaignInboxCursorExportRow = {
  _id: Types.ObjectId;
  read_through_at?: Date;
  updatedAt?: Date;
};

/** What the feed reads of the cursor: the instant and nothing else. */
export type CampaignInboxReadThroughRow = {
  _id: Types.ObjectId;
  read_through_at?: Date;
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

  /**
   * The member's `{ _id, read_through_at }` and nothing else (no `updatedAt`,
   * no `user_id`), or null when the member never opened the feed. Another
   * member's cursor is never returned. A store failure throws.
   */
  abstract findReadThroughForMember(
    userId: Types.ObjectId,
  ): Promise<CampaignInboxReadThroughRow | null>;

  /**
   * Moves the member's read position to `through` and never backwards: a
   * missing cursor is created at `through`, an earlier one moves to it, a
   * later one stays. Safe to call at once from several requests, including the
   * first use of a new member: every call ends with the cursor at the latest
   * instant given and none fails on the lost race to create it. Any other
   * store failure throws.
   */
  abstract advanceReadThrough(
    userId: Types.ObjectId,
    through: Date,
  ): Promise<void>;

  /**
   * Makes sure the store enforces one cursor per member. Safe to call again
   * and from several callers. A failure throws.
   */
  abstract ensureIndexes(): Promise<void>;
}
