import type {
  SupportChannel,
  SupportThreadStatus,
} from './schemas/support-thread.schema';

/**
 * The store port of the data-access layer (#6468 Part 9b).
 * `SupportInboxService` reads one chat for the thread views, a staff reply
 * and the chat writes, stores an inbound message and a page echo, and
 * gathers and erases a member's chats and messages only through it.
 * `MongoSupportInboxStoreAdapter` is the MongoDB side, and every adapter runs
 * the shared contract in `support-inbox-store.port.contract.ts`.
 *
 * A chat id crosses as 24 hex characters and comes back in lower case; a
 * member id crosses the same way. Times stay `Date`. The service still
 * decides every refusal and answer, what the export may show, whether a
 * chat is linked by its LINE id, the retention time and the stored text's
 * length, and writes every log line. No method opens a transaction and no
 * method logs. A store failure throws: no method answers `null`, an empty
 * list or `duplicate` to hide one.
 */

/**
 * The member a chat is linked to, as the chat stores it: an id (as hex) or
 * text, which a legacy link may be. A link of any other kind is answered as
 * its text.
 */
export type SupportChatLink = { id: string } | { text: string };

/**
 * One chat as the thread views, a staff reply and the chat writes read it:
 * the stored chat with the schema's defaults filled in (a chat that stores
 * no status is `open`; a field it does not store is null) and its typed
 * fields read as their type (a time stored as text is read as a time), the
 * way the stored document reads. Only these fields cross.
 */
export type SupportInboxStoredChat = {
  /** The chat, as hex. */
  _id: string;
  channel: SupportChannel;
  channel_user_id: string;
  /** Null when the chat stores no link: none, null or empty text. */
  link: SupportChatLink | null;
  linked_how: string | null;
  status: SupportThreadStatus;
  last_inbound_at: Date;
  messaging_window_ends_at: Date | null;
  last_message_at: Date | null;
  member_last_read_at: Date | null;
  staff_last_read_at: Date | null;
  closed_at: Date | null;
  resolved_via: string | null;
  csat: { score: string; reason: string | null; at: Date } | null;
  support_blocked_until: Date | null;
  support_block: {
    reason: string;
    at: Date;
    by_admin_id: string;
    by_label: string;
  } | null;
  staff_marked_unread: boolean | null;
  staff_following: boolean | null;
  staff_alerts_muted: boolean | null;
};

/**
 * A chat as the PDPA export reads it, as stored: a field the chat does not
 * store is left out (`undefined`). No id crosses.
 */
export type SupportInboxExportChat = {
  channel?: SupportChannel;
  status?: string;
  createdAt?: Date;
  last_inbound_at?: Date;
  last_message_at?: Date | null;
  closed_at?: Date | null;
  resolved_via?: string | null;
  csat?: {
    score?: string;
    reason?: string | null;
    at?: Date;
  } | null;
  support_blocked_until?: Date | null;
  support_block?: { reason?: string; at?: Date } | null;
};

/**
 * A message as the PDPA export reads it, as stored: a field the message
 * does not store is left out (`undefined`). No id, staff id, provider id or
 * attachment key crosses: only how many attachments it has.
 */
export type SupportInboxExportMessage = {
  channel?: string;
  direction?: string;
  kind?: string | null;
  body?: string;
  topic?: string | null;
  /** The context's type; null when the message has no context. */
  context_type?: string | null;
  outcome?: string | null;
  /** How many attachment keys it stores; undefined when it stores no list. */
  attachment_count?: number;
  delivery_state?: string | null;
  createdAt?: Date;
};

/** An inbound provider message, as the service has already shaped it. */
export type SupportInboundMessage = {
  channel: SupportChannel;
  channelUserId: string;
  providerMessageId: string;
  /** Already cut to the longest stored text. */
  body: string;
  inboundAt: Date;
  messagingWindowEndsAt: Date | null;
  retainUntil: Date;
};

/** An inbound message that was stored, and the chat it went into. */
export type SupportInboundStored = {
  chat: {
    channel: SupportChannel;
    channelUserId: string;
    /** Whether the chat (as stored after the message) has a link. */
    linked: boolean;
  };
  /**
   * Links that same chat to member `memberId` by its LINE id: stores the
   * member (as an id) and `id_line` as how it was linked. Written on the chat
   * as this store call read it, so a chat that is gone since, or a stored
   * value the chat's schema refuses, is an error and nothing is written.
   */
  linkByLineId(memberId: string): Promise<void>;
};

export abstract class SupportInboxStorePort {
  /**
   * Builds the chat and message indexes once per process. Never throws: a
   * failed build is logged and retried after a pause.
   */
  abstract ensureIndexes(): Promise<void>;

  /**
   * Builds the indexes, then refuses with 503 `SUPPORT_STORAGE_NOT_READY`
   * until every one exists.
   */
  abstract assertStorageReady(): Promise<void>;

  /** Chat `chatId`, or null when it is not there. Nothing is written. */
  abstract findChat(chatId: string): Promise<SupportInboxStoredChat | null>;

  /**
   * The chat of channel `channel` and channel user id `channelUserId`
   * exactly, or null when there is none. A chat of another channel, or one
   * that stores no channel, is not it. Nothing is written.
   */
  abstract findChatByKey(
    channel: SupportChannel,
    channelUserId: string,
  ): Promise<{ id: string; channel: SupportChannel } | null>;

  /**
   * Every chat of member `memberId`: each chat linked to the member's id
   * (not to the id as text), and the member's in-app chat by its key
   * (channel `in_app`, channel user id the member's id), in the order the
   * store reads them; then every message of those chats, oldest `createdAt`
   * first and then the smaller id, a message with no `createdAt` first.
   * Nothing is written.
   */
  abstract gatherMemberChats(memberId: string): Promise<{
    chats: SupportInboxExportChat[];
    messages: SupportInboxExportMessage[];
  }>;

  /**
   * Deletes every chat of member `memberId` (as `gatherMemberChats` finds
   * them) and their messages; then the messages written meanwhile into a
   * chat that is now gone (a chat an inbound write made again keeps its
   * messages); then every in-app message keyed `in_app:<memberId>:`, which
   * reaches one whose chat is already gone. Answers how many chats and
   * messages were deleted. A failed write stops there and throws.
   */
  abstract eraseMemberChats(
    memberId: string,
  ): Promise<{ chatsDeleted: number; messagesDeleted: number }>;

  /**
   * Stores an inbound message. Null, and nothing more is written, when a
   * message of that channel and provider id is already stored (checked
   * first, then held by the unique key). Otherwise the chat of that channel
   * and channel user id is made if there is none, its retention moves to
   * `retainUntil` (when later; a chat with none takes it), the message is
   * stored, then the chat is opened with this inbound and window, its last
   * message moves to `inboundAt` (when later) and, when the chat was deleted
   * meanwhile, it is made again unlinked under the same id; when another
   * write made the chat again under a new id first, the message is moved to
   * that chat. A new chat stores no link. A chat that is there keeps its
   * link fields as stored, missing ones included.
   */
  abstract storeInbound(
    message: SupportInboundMessage,
  ): Promise<SupportInboundStored | null>;

  /**
   * Stores a page echo in chat `chatId` as an outbound text message with no
   * staff sender. `duplicate`, and nothing is written, when a message of
   * that channel and provider id is already stored; any other failure
   * throws.
   */
  abstract insertEcho(echo: {
    chatId: string;
    channel: SupportChannel;
    providerMessageId: string;
    /** Already cut to the longest stored text. */
    body: string;
  }): Promise<'inserted' | 'duplicate'>;

  /**
   * Moves chat `chatId`'s last message time to `at` and its retention to
   * `retainUntil`, each only when later (a chat with none takes it). A chat
   * that is not there is left as it is. Nothing is answered.
   */
  abstract noteEchoOnChat(echo: {
    chatId: string;
    at: Date;
    retainUntil: Date;
  }): Promise<void>;
}
