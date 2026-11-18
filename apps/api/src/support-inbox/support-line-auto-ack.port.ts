/**
 * The LINE auto-ack port of the data-access layer (#6468 Part 6).
 * `SupportInboxService` reads the sender's thread, claims and releases the
 * 12-hour ack slot, reads the member's language, stores the ack it sent and
 * moves the thread's activity forward only through it. `MongoSupportLineAutoAckAdapter`
 * is the MongoDB side, and every adapter runs the shared contract in
 * `support-line-auto-ack.port.contract.ts`.
 *
 * A thread id and a member id cross this boundary as 24 character hex
 * strings, in lower case. A method that reads or writes by one that is not 24
 * hex characters throws, before any row is touched. A sender id is the text of
 * the thread's key: it is not checked here, and one that no thread holds finds
 * nothing. Times stay `Date`.
 *
 * What stays in the service: the signature check, the channel token and the
 * `LINE_REPLY_ACK_ENABLED` gate, whether the ack is due (the 12 hours), the
 * language and the text, the call to LINE, and which of its answers releases
 * the slot. No signature check, no provider call and no HTTP request is here:
 * a method only reads or writes a row. No method opens a transaction and no
 * method logs. A store failure throws: none of these methods answers `null`,
 * `false`, `inserted` or `duplicate` to hide one.
 *
 * The member's language is read from the member row, which the user module
 * owns. The support inbox reads it here, in its own adapter, call for call as
 * the service did before the move, until the user module has a port of its
 * own (#6399).
 */

/**
 * The LINE thread of one sender as the ack reads it: only what the ack needs.
 * The thread's status, its times other than the last ack, and everything else
 * it stores never cross.
 */
export type LineAckThread = {
  /** The thread's id, as 24 hex characters. */
  _id: string;
  /**
   * The time of the last ack sent on the thread, or `null` when it never had
   * one: a thread with no such field stored reads as `null`, like a stored
   * `null`.
   */
  last_auto_ack_at: Date | null;
  /** The member the thread is linked to, as 24 hex characters, or `null` when it is not linked. */
  gogocash_user_id: string | null;
};

/** The slot of one thread, claimed for `now`. */
export type LineAckClaim = {
  /** The thread, as 24 hex characters. */
  threadId: string;
  /** The last ack the caller read: `null` for none. The claim wins only against this value. */
  previous: Date | null;
  /** The time to store as the thread's last ack. */
  now: Date;
};

/** A claimed slot, put back. */
export type LineAckRelease = {
  /** The thread, as 24 hex characters. */
  threadId: string;
  /** The time the claim stored. Only a thread still holding it is put back. */
  claimedAt: Date;
  /** The value to put back: the last ack from before the claim, or `null` for none. */
  previous: Date | null;
};

/** The ack to store, as a LINE reply the member was sent. The store mints the id and the creation time. */
export type NewLineAutoAck = {
  /** The thread the ack is in, as 24 hex characters. */
  threadId: string;
  /** The idempotency key, `ack:<the inbound message it answers>`. */
  providerMessageId: string;
  /** The text that was sent. */
  body: string;
  /** The language the text is in, as stored in the row's variables. */
  locale: string;
  /** Which hours line the text carried, as stored in the row's variables. */
  hours: string;
};

/**
 * What storing an ack answers. `duplicate` means the idempotency key was
 * already taken: nothing was written.
 */
export type InsertLineAutoAckResult = 'inserted' | 'duplicate';

export abstract class SupportLineAutoAckPort {
  /**
   * The LINE thread of sender `channelUserId`, or `null` when there is none:
   * the thread whose channel is `line_oa` and whose channel user id is
   * `channelUserId`. A thread of another channel under the same user id is not
   * it, and neither is another sender's. Nothing is written.
   */
  abstract findLineThread(channelUserId: string): Promise<LineAckThread | null>;

  /**
   * Claims the ack slot of thread `threadId` in one write and answers whether
   * it won: when the thread is there and its last ack equals `previous` (`null`
   * matches a thread with no last ack, whether the field is missing or stored
   * as `null`), its last ack becomes `now` and the answer is `true`. When the
   * last ack is anything else (another webhook claimed first), or there is no
   * such thread, nothing is written and the answer is `false`. Nothing else on
   * the thread changes but its last ack and, where the store keeps one, its
   * update time, and no other thread is touched. Of claims at once on one
   * thread, one wins.
   */
  abstract claimAckSlot(claim: LineAckClaim): Promise<boolean>;

  /**
   * Puts the slot of thread `threadId` back: when the thread is there and its
   * last ack still equals `claimedAt`, its last ack becomes `previous`, and a
   * `previous` of `null` is stored as `null`. A thread whose last ack is
   * anything else (a later claim) or that is not there is left as it is. Only
   * the last ack and, where the store keeps one, the update time change, and
   * no other thread is touched. Nothing is answered.
   */
  abstract releaseAckSlot(release: LineAckRelease): Promise<void>;

  /**
   * The language text stored on member `memberId`, or `null` when there is no
   * such member, the member has none, or what is stored is not text. A text
   * that is not a language support writes (`vi`, say) is answered as stored:
   * the caller decides what it means. No other field of the member crosses.
   * Nothing is written.
   */
  abstract findMemberLocale(memberId: string): Promise<string | null>;

  /**
   * Stores one ack in thread `threadId`: channel `line_oa`, direction
   * `outbound`, no staff sender, kind `auto_reply`, system code `ack`,
   * delivery kind `line_reply`, delivery state `sent`, with the fields of `ack`
   * and nothing else. The key is the channel and the provider message id: when
   * a message already holds it, nothing is written and the answer is
   * `duplicate`. Any other failure throws unchanged, and is never taken for a
   * duplicate. The thread is not touched.
   */
  abstract insertAck(ack: NewLineAutoAck): Promise<InsertLineAutoAckResult>;

  /**
   * Moves thread `threadId`'s `last_message_at` forward to `at` and its
   * `retain_until` forward to `retainUntil`, each only when later than the
   * stored time (a thread with none takes the new one), and answers whether
   * the thread is there. Nothing else changes, and no other thread is touched.
   */
  abstract extendThreadActivity(query: {
    threadId: string;
    at: Date;
    retainUntil: Date;
  }): Promise<boolean>;
}
