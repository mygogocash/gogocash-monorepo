/**
 * The support-inbox notes port of the data-access layer (#6468 Part 1).
 * `SupportInboxNotesService` reads and writes member notes and saved replies
 * only through it. `MongoSupportInboxNotesAdapter` is the MongoDB side, and
 * every adapter runs the shared contract in
 * `support-inbox-notes.port.contract.ts`.
 *
 * Ids cross this boundary as 24-character hex strings, in lower case, the
 * spelling user ids already use. Times stay `Date`.
 * The member check, the saved-reply cap, and the title sort stay in the
 * service. No method opens a transaction. A store failure throws; none of
 * these methods answers an empty list, zero, or null to hide one.
 */

/** A member note as stored, with no document methods and no store-only fields. */
export type StoredMemberNote = {
  _id: string;
  user_id: string;
  text: string;
  author_id: string;
  author_label: string;
  createdAt: Date;
};

/** A note to add. The store mints `_id` and `createdAt`. */
export type NewMemberNote = {
  userId: string;
  text: string;
  authorId: string;
  authorLabel: string;
};

/** A saved reply as stored. The admin id that last edited it stays in the store. */
export type StoredSavedReply = {
  _id: string;
  title: string;
  body: string;
  updated_by_label: string;
  updatedAt: Date;
};

/** A saved reply to add or to put in place of an existing one. */
export type NewSavedReply = {
  title: string;
  body: string;
  updatedByAdminId: string;
  updatedByLabel: string;
};

export abstract class SupportInboxNotesPort {
  /**
   * Notes whose `user_id` is one of `accountIds`, newest first, at most 200.
   * The read carries a time limit.
   */
  abstract listMemberNotes(
    accountIds: readonly string[],
  ): Promise<StoredMemberNote[]>;

  /** Adds one note on `userId`. Answers the stored row. A store failure throws. */
  abstract addMemberNote(note: NewMemberNote): Promise<StoredMemberNote>;

  /**
   * Deletes the note `noteId` when its `user_id` is one of `accountIds`.
   * Answers how many rows went (0 when there was none). A store failure throws.
   */
  abstract deleteMemberNote(
    noteId: string,
    accountIds: readonly string[],
  ): Promise<number>;

  /**
   * Saved replies in `_id` order, at most twice the cap. The read carries a
   * time limit. The service sorts the answer by title.
   */
  abstract listSavedReplies(): Promise<StoredSavedReply[]>;

  /** How many saved replies are stored. The read carries a time limit. */
  abstract countSavedReplies(): Promise<number>;

  /** Adds one saved reply. Answers the stored row. A store failure throws. */
  abstract addSavedReply(reply: NewSavedReply): Promise<StoredSavedReply>;

  /**
   * Replaces the title, the words, and who saved them. Answers the row after
   * the write, or `null` when `replyId` is not there. A store failure throws.
   */
  abstract updateSavedReply(
    replyId: string,
    reply: NewSavedReply,
  ): Promise<StoredSavedReply | null>;

  /**
   * Deletes the saved reply `replyId`. Answers how many rows went (0 when
   * there was none). A store failure throws.
   */
  abstract deleteSavedReply(replyId: string): Promise<number>;

  /**
   * Deletes every note about `userId`. Answers how many rows went. A store
   * failure throws, so a purge can retry the member.
   */
  abstract deleteNotesForUser(userId: string): Promise<number>;
}
