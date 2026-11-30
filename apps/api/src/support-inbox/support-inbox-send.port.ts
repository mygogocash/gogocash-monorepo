/**
 * The support send port of the data-access layer (#6468 Part 9a).
 * `SupportInboxService.sendReply` claims a staff reply and notes it on the
 * chat only through it. `MongoSupportInboxSendAdapter` is the MongoDB side,
 * and every adapter runs the shared contract in
 * `support-inbox-send.port.contract.ts`.
 *
 * Ids cross this boundary as 24-character hex strings. Times stay `Date`.
 * The service still decides whether a claim is delivered, reclaimed or
 * refused, mints the retry key, and talks to the provider. No method opens
 * a transaction. A row comes back as the fields the service already read,
 * never a document.
 */

/** The claim fields `sendReply` already reads. Nothing else crosses. */
export type SupportClaimRow = {
  id: string;
  threadId: string;
  providerMessageId: string;
  /** Null when the stored row has no retry key. */
  providerRetryKey: string | null;
  direction: string;
  body: string;
  /**
   * Null when the stored row has no delivery state. A pre-claim row has
   * none, and the service treats that as sent.
   */
  deliveryState: 'pending' | 'sent' | 'failed' | null;
  /** How the reply was routed. Null when the stored row has no kind. */
  deliveryKind: string | null;
};

/** One new pending staff claim. The service has already minted `retryKey`. */
export type SupportPendingClaim = {
  threadId: string;
  channel: string;
  providerMessageId: string;
  body: string;
  actorId: string;
  deliveryKind: string;
  retryKey: string;
};

/** The two thread writes after a reply was accepted, in that order. */
export type SupportReplyNote = {
  threadId: string;
  now: Date;
  retainUntil: Date;
  /** The status the chat had when the reply was read. */
  status: string;
  /** The last inbound time the chat had when the reply was read. */
  lastInboundAt: Date | null;
};

export abstract class SupportInboxSendPort {
  /**
   * The claim stored for this channel and provider message id, or null when
   * there is none. A row on another channel with the same id is not it.
   */
  abstract findClaim(
    channel: string,
    providerMessageId: string,
  ): Promise<SupportClaimRow | null>;

  /**
   * Moves `retain_until` forward on the chat, and no other field. False when
   * the chat is already gone. A store failure throws; it never answers false.
   */
  abstract holdThread(threadId: string, retainUntil: Date): Promise<boolean>;

  /**
   * Inserts the pending claim. `duplicate` when the channel and provider
   * message id are already stored (the unique index, including two inserts
   * at once). Any other store failure throws, and nothing is inserted.
   */
  abstract insertPendingClaim(
    claim: SupportPendingClaim,
  ): Promise<
    { outcome: 'inserted'; row: SupportClaimRow } | { outcome: 'duplicate' }
  >;

  /**
   * Moves a failed claim back to pending. Sets `retryKey` only when one is
   * given. Null when the row is gone or is no longer failed, and the row is
   * then left as it was. A store failure throws.
   */
  abstract reclaimFailedClaim(input: {
    messageId: string;
    actorId: string;
    retryKey: string | null;
  }): Promise<SupportClaimRow | null>;

  /**
   * Sets the claim's delivery state. When `visibleAt` is set, that becomes
   * the row's create time (an in-app reply becomes visible then). A store
   * failure throws.
   */
  abstract markClaimState(input: {
    messageId: string;
    state: 'sent' | 'failed';
    visibleAt: Date | null;
  }): Promise<void>;

  /**
   * After the provider accepted the reply: moves the chat's last message and
   * retain time forward, then sets `waiting_customer` only while the status
   * and last inbound time are still the ones just read. The second write does
   * not run when the first throws.
   */
  abstract noteReplyOnThread(note: SupportReplyNote): Promise<void>;
}
