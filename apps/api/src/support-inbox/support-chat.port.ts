import type {
  SupportContextType,
  SupportSelfServeOutcome,
  SupportTopic,
} from '@gogocash/contracts';

/**
 * The member support chat port of the data-access layer (#6468 Part 4).
 * `SupportChatService` lists a member's messages, stores and deletes a message
 * they send, and moves their read position only through it, for the nine
 * calls of the list, send and read routes. `MongoSupportChatAdapter` is the
 * MongoDB side, and every adapter runs the shared contract in
 * `support-chat.port.contract.ts`.
 *
 * A thread id, a message id and a member id cross this boundary as 24
 * character hex strings, in lower case. Times stay `Date`. A message comes
 * back as `SupportChatMessage`, which holds only the fields the member routes
 * read: no staff id or name, no provider id, no delivery state and no
 * attachment. A method that reads or writes by an id that is not 24 hex
 * characters throws, before any row is touched.
 *
 * What stays in the service: which thread is the member's (a read this Part
 * leaves where it is), the idempotency key and its fingerprint, the text
 * rules, the daily cap, the status of the thread, the auto-replies, and the
 * unread count. No method opens a transaction and no method logs. A store
 * failure throws: none of these methods answers an empty list, zero, `false`
 * or a duplicate to hide one.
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
}
