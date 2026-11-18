import type {
  SupportContextType,
  SupportSelfServeOutcome,
  SupportTopic,
} from '@gogocash/contracts';

/**
 * The member support chat port of the data-access layer (#6468 Parts 4 and 5).
 * `SupportChatService` reads the member's thread, lists their messages, counts
 * the unread and the day's messages, stores and deletes a message they send,
 * sets the status of the thread, writes the auto-replies and moves their read
 * position only through it. `MongoSupportChatAdapter` is the MongoDB side, and
 * every adapter runs the shared contract in `support-chat.port.contract.ts`.
 *
 * A thread id, a message id and a member id cross this boundary as 24
 * character hex strings, in lower case. Times stay `Date`. A message comes
 * back as `SupportChatMessage`, which holds only the fields the member routes
 * read: no staff id or name, no provider id, no delivery state and no
 * attachment. A thread comes back as `SupportChatThread`: the status, the
 * times and the owner the member routes read, and whether staff blocked the
 * chat, never why or by whom. A method that reads or writes by a thread or
 * message id that is not 24 hex characters throws, before any row is touched.
 * A member id is the text of the thread's key: it is not checked here, and one
 * that no thread holds finds nothing.
 *
 * What stays in the service: whether a thread's owner is the member, the
 * idempotency key and its fingerprint, the text rules, the caps and the
 * windows (the day's cap, the 99 of the badge, the 12 hours of an ack, the
 * 730 days of retention), which status a message gives and which
 * auto-reply it earns. No method opens a transaction and no method logs. A
 * store failure throws: none of these methods answers an empty list, zero,
 * `false`, `null` or a duplicate to hide one.
 */

/** The place a page of messages starts after, or ends before: a time and an id. */
export type SupportChatCursor = {
  at: Date;
  /** The message the cursor names, as 24 hex characters. */
  id: string;
};

/** The copy of a claim or withdrawal that a context message carries. */
export type SupportChatContextSnapshot = {
  shop_name: string | null;
  source_status: string | null;
  amount_minor: number | null;
  currency: string | null;
  occurred_at: Date | null;
};

/**
 * A message as the member routes read it. A field the stored row does not
 * have is absent here, and a field it stores as null is null.
 */
export type SupportChatMessage = {
  _id: string;
  thread_id: string;
  direction: string;
  body: string;
  kind?: string | null;
  system_code?: string | null;
  system_vars?: Record<string, unknown> | null;
  topic?: string | null;
  context?: {
    type: string;
    ref_id: string;
    snapshot?: SupportChatContextSnapshot | null;
  } | null;
  outcome?: string | null;
  createdAt?: Date;
};

/** The kinds of message a member sends. */
export type SupportChatSendKind =
  'text' | 'topic' | 'context' | 'self_serve_outcome';

/** A message a member sends, to store. The store mints the id and the creation time. */
export type NewMemberMessage = {
  /** The member's thread, as 24 hex characters. */
  threadId: string;
  /** The idempotency key, `in_app:<member>:<client message id>`. */
  providerMessageId: string;
  /** The text the member wrote, or the English fallback for a structured tap. */
  body: string;
  kind: SupportChatSendKind;
  topic: SupportTopic | null;
  /** The claim or withdrawal the message is about, with its snapshot. */
  context: {
    type: SupportContextType;
    refId: string;
    snapshot: SupportChatContextSnapshot;
  } | null;
  outcome: SupportSelfServeOutcome | null;
};

/**
 * What storing a member message answers. `duplicate` means the idempotency key
 * was already taken: nothing was written, and `winner` is the stored message
 * that holds the key, whichever thread it is in.
 */
export type InsertMemberMessageResult =
  | { outcome: 'inserted'; message: SupportChatMessage }
  | { outcome: 'duplicate'; winner: SupportChatMessage };

/** The member's thread a read position moves on: the thread and the member it belongs to. */
export type SupportChatReadThread = {
  id: string;
  memberId: string;
};

/**
 * A thread as the member routes read it (#6468 Part 5). A field the stored row
 * does not have is absent here, and a field it stores as null is null. The
 * channel and its user id, the staff's names, the close fields, the ack time,
 * the CSAT and the retention date never cross.
 */
export type SupportChatThread = {
  _id: string;
  /** The member the thread belongs to, as stored. Whether it is the caller is the caller's to check. */
  gogocash_user_id?: string | null;
  status?: string | null;
  last_message_at?: Date | null;
  member_last_read_at?: Date | null;
  /** The message the stored read position names, as hex; null when the position has no id. */
  member_last_read_id?: string | null;
  staff_last_read_at?: Date | null;
  /** A staff mute: the member's sends are refused until this time. */
  support_blocked_until?: Date | null;
  /** True while staff block the chat. Why, when and by whom never cross. */
  support_blocked: boolean;
};

/** Where a member has read to: a time and an id, or a time alone (every message at that millisecond). */
export type SupportChatReadPosition = { at: Date; id: string | null };

/**
 * The status a member's message gives the thread it lands in:
 * - `open_for_staff`: the thread is open, whatever it was, and a staff close
 *   is wiped (a text or "I still need help");
 * - `close_as_self_served`: a thread that is not closed is closed as
 *   self-served (the member said "that answers it");
 * - `keep_out_of_queue`: a closed thread becomes `self_serve` and loses its
 *   close, any other thread keeps its status (a topic or a claim the member
 *   picked).
 */
export type SupportChatStatusRule =
  'open_for_staff' | 'close_as_self_served' | 'keep_out_of_queue';

/** An auto-reply to store. The store mints the id and the creation time. */
export type NewAutoReply = {
  /** The member's thread, as 24 hex characters. */
  threadId: string;
  /** The idempotency key, `auto:<kind>:<the member message it answers>`. */
  providerMessageId: string;
  /** The English fallback shown in the staff inbox. */
  body: string;
  /** The system code the app renders the text from. */
  systemCode: string;
  systemVars: Record<string, string | number | boolean>;
  /** A status answer names the claim or withdrawal it quotes. At most one of `context` and `topic` is set. */
  context?: {
    type: SupportContextType;
    refId: string;
    snapshot: SupportChatContextSnapshot;
  };
  /** The coupon help card names its topic. */
  topic?: SupportTopic;
};

/**
 * What storing an auto-reply answers. `duplicate` means the key was already
 * taken: nothing was written.
 */
export type InsertAutoReplyResult =
  | { outcome: 'inserted'; message: SupportChatMessage }
  | { outcome: 'duplicate' };

export abstract class SupportChatPort {
  /**
   * The messages of thread `threadId` that the member may see and that sort
   * strictly after `after` in (creation time, id) order, oldest first, at most
   * `limit`. A message the member may not see is one whose delivery state is
   * `pending` or `failed` (a staff claim in flight or not delivered); a
   * message with no delivery state, or with any other, is visible. Another
   * thread's messages are never listed. When the same time ties, the smaller id
   * comes first. A message with the cursor's own id is not listed, and the
   * cursor need not be stored. `limit` is a positive whole number. Nothing is
   * written.
   */
  abstract listNewerMessages(query: {
    threadId: string;
    after: SupportChatCursor;
    limit: number;
  }): Promise<SupportChatMessage[]>;

  /**
   * The messages of thread `threadId` that the member may see, that sort
   * strictly before `before` in (creation time, id) order, and whose creation
   * time is not earlier than `notBefore`, newest first, at most `limit`. A
   * message created exactly at `notBefore` is listed. When the same time
   * ties, the larger id comes first. The visibility, thread and cursor rules
   * are those of `listNewerMessages`. Nothing is written.
   */
  abstract listOverlapMessages(query: {
    threadId: string;
    before: SupportChatCursor;
    notBefore: Date;
    limit: number;
  }): Promise<SupportChatMessage[]>;

  /**
   * The messages of thread `threadId` that the member may see, newest first,
   * at most `limit`. With `before` set, only those that sort strictly before
   * it in (creation time, id) order. The thread, visibility, cursor and tie
   * rules are those of `listOverlapMessages`, with no lower time bound.
   * Nothing is written.
   */
  abstract listMessagePage(query: {
    threadId: string;
    before: SupportChatCursor | null;
    limit: number;
  }): Promise<SupportChatMessage[]>;

  /**
   * The in-app message whose idempotency key is `providerMessageId`, or
   * `null` when there is none. A message of another channel with the same key
   * is not it. The message may be in any thread and in either direction.
   * Nothing is written.
   */
  abstract findMessageByProviderId(
    providerMessageId: string,
  ): Promise<SupportChatMessage | null>;

  /**
   * Stores one in-app message from the member: channel `in_app`, direction
   * `inbound`, a staff sender stored as null, no delivery state, with the
   * fields of `message` and nothing else. Answers the stored message.
   *
   * The key is the channel and the provider message id. When an in-app message
   * already holds it, nothing is written and the answer is `duplicate` with
   * that message, read after the refusal. A message of another channel with
   * the same provider id does not hold the key. If the key is taken but its
   * holder can no longer be read, the method throws the store's refusal, as the
   * send did before the move. Any other failure throws unchanged, and is
   * never taken for a duplicate.
   */
  abstract insertMemberMessage(
    message: NewMemberMessage,
  ): Promise<InsertMemberMessageResult>;

  /**
   * Deletes the one message `messageId`, whatever its thread, and answers
   * whether a message went. Every other message stays, and so does the thread.
   */
  abstract deleteMessage(messageId: string): Promise<boolean>;

  /**
   * Moves the member's read position on `thread` forward, and answers whether
   * it moved. The thread must be the one with id `thread.id` that is the
   * in-app thread of member `thread.memberId`: any other thread is left alone,
   * and so is a thread that is not there.
   *
   * A position is a time and an id, or a time and no id, which covers every
   * message at that millisecond. The position moves only to a later one: to a
   * later time, with any id or none, from a thread with no position or an
   * earlier one; or, at the same time, to a larger id, or to no id when the
   * stored position has one. It never moves back, never to the same position
   * (the stored row is not written at all), and never to an id from no id at
   * the same time. A thread whose position was never stored counts as having
   * none. Two writes are sent, the first for a later time, and the second
   * only when the first matched nothing.
   */
  abstract advanceReadPosition(
    thread: SupportChatReadThread,
    position: { at: Date; id: string | null },
  ): Promise<boolean>;

  /**
   * The in-app thread of member `memberId`, or `null` when there is none: the
   * thread whose channel is `in_app` and whose channel user id is `memberId`.
   * A thread of another channel under the same user id is not it, and neither
   * is another member's. The thread is answered whoever its `gogocash_user_id`
   * names; whether that is the member is the caller's to check. `memberId` is
   * 24 hex characters. Nothing is written.
   */
  abstract findMemberThread(
    memberId: string,
  ): Promise<SupportChatThread | null>;

  /**
   * How many messages of thread `threadId` the member has not read, counting
   * at most `limit`. A message counts when it is outbound (from staff or the
   * system), the member may see it (its delivery state is not `pending` or
   * `failed`) and it sorts after `readPosition` in (creation time, id) order.
   * With no position, every such message counts. A position with an id counts
   * a message at the same time only when its id is larger, and not the message
   * the position names. A position with no id counts only a message created
   * strictly after its time: it covers every message at that millisecond. The
   * member's own messages, another thread's messages and messages the member
   * may not see never count. `limit` is a positive whole number, and a count
   * is never above it. Nothing is written.
   */
  abstract countUnreadMessages(query: {
    threadId: string;
    readPosition: SupportChatReadPosition | null;
    limit: number;
  }): Promise<number>;

  /**
   * How many inbound messages (the member's own) thread `threadId` holds that
   * were created at or after `since`, counting at most `limit`. A message
   * created exactly at `since` counts, and one a millisecond earlier does not.
   * Whatever a message's kind or delivery state, it counts. Staff and system
   * messages, and another thread's messages, never count. `limit` is a
   * positive whole number, and a count is never above it. Nothing is written.
   */
  abstract countMemberMessagesSince(query: {
    threadId: string;
    since: Date;
    limit: number;
  }): Promise<number>;

  /**
   * Applies the status a member's message gives thread `threadId`, then stamps
   * the message on it, and answers the thread as it is after the stamp, or
   * `null` when there is no such thread (nothing is created for it).
   *
   * The status, by `rule` (see `SupportChatStatusRule`):
   * - `open_for_staff`: the status becomes `open`, and `closed_at`,
   *   `closed_by_admin_id` and `resolved_via` become null;
   * - `close_as_self_served`: a thread whose status is not `closed` becomes
   *   `closed`, with `closed_at` at `stamp.now`, no staff member and
   *   `resolved_via` `self_serve`; a closed thread stays exactly as it is;
   * - `keep_out_of_queue`: a `closed` thread becomes `self_serve` and its three
   *   close fields become null; a thread with any other status stays as it is.
   *
   * The stamp: `last_inbound_at` becomes `stamp.now`, whatever it was.
   * `last_message_at` becomes `stamp.now` and `retain_until` becomes
   * `stamp.retainUntil`, each only when later than the stored time, so a later
   * stored time stays and a thread with none takes the new one. Nothing else
   * changes, and no other thread is touched.
   *
   * Two writes are sent, the status and then the stamp, and no transaction
   * joins them: a store failure of the first throws and the stamp is not sent;
   * a failure of the stamp throws. Two calls at once on one thread each apply
   * their own two writes and leave the one thread, in a whole state of one
   * order or the other, with `last_message_at` and `retain_until` at the later
   * of the two.
   */
  abstract applyMemberMessage(
    threadId: string,
    rule: SupportChatStatusRule,
    stamp: { now: Date; retainUntil: Date },
  ): Promise<SupportChatThread | null>;

  /**
   * Claims the auto-ack slot of thread `threadId` for `now` and answers whether
   * it was claimed: when the thread has never had an ack (none stored, or null)
   * or its last ack is strictly earlier than `cutoff`, `last_auto_ack_at`
   * becomes `now` and the answer is `true`. When the last ack is at `cutoff` or
   * later, or there is no such thread, nothing is written and the answer is
   * `false`. Of calls at once on one thread whose last ack is outside the
   * window, one answers `true`, and the others `false`. Only that thread and
   * only that field change.
   */
  abstract claimAutoAck(query: {
    threadId: string;
    cutoff: Date;
    now: Date;
  }): Promise<boolean>;

  /**
   * Stores one auto-reply in thread `threadId`: channel `in_app`, direction
   * `outbound`, no staff sender, kind `auto_reply`, delivery kind `in_app`, with
   * the fields of `reply` and nothing else. Answers the stored message. The key
   * is the channel and the provider message id: when a message already holds
   * it, nothing is written and the answer is `duplicate`. Any other failure
   * throws unchanged, and is never taken for a duplicate, even while the key is
   * held. The thread is not touched.
   */
  abstract insertAutoReply(reply: NewAutoReply): Promise<InsertAutoReplyResult>;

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
