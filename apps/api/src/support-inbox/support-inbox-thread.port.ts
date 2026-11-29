import type { AdminCountrySet } from '../admin/scope/admin-geo-scope';

/**
 * The thread port of the data-access layer (#6468 Part 8). `SupportInboxService`
 * reads one chat's messages (the thread views), reads a member for the market
 * scope and for a link, and writes a chat's link, closure, closing line, read
 * time, team flags, block and mute, and the member's own in-app chat, only
 * through it. `MongoSupportInboxThreadAdapter` is the MongoDB side, and every
 * adapter runs the shared contract in `support-inbox-thread.port.contract.ts`.
 *
 * A chat id crosses as 24 hex characters, and a member id the same way unless
 * a method says otherwise; ids come back in lower case. Times stay `Date`.
 * What stays in the service: the chat read itself (it hands a stored document
 * to the snapshot and to a staff reply, Part 9), every refusal and answer, the
 * cursor's decoding, the page cut, the mute's limits, the closing line's key
 * and words, and every log line. No method opens a transaction and no method
 * logs. A store failure throws: no method answers `false`, `null`, an empty
 * list or `duplicate` to hide one.
 *
 * Members are records of the user module. The inbox reads them here, in its
 * own adapter, call for call as the service did before the move (#6402, 18
 * Nov 2026).
 */

/**
 * A message as the thread views show it to staff. `direction` and `body` are
 * every message's own and are answered as stored. Of the other fields, one the
 * stored message lacks is left out, one it stores as null is null, and a value
 * it stores of another kind is answered as stored; `system_vars` and a
 * context's `snapshot` are answered as stored.
 */
export type SupportInboxThreadMessage = {
  /** The message, as hex. */
  _id: string;
  direction: string;
  body: string;
  createdAt?: Date;
  sent_by_admin_id?: string | null;
  kind?: string | null;
  system_code?: string | null;
  system_vars?: Record<string, unknown> | null;
  topic?: string | null;
  context?: {
    type: string;
    /** The claim or withdrawal, as text. */
    ref_id: string;
    snapshot?: Record<string, unknown> | null;
  } | null;
  outcome?: string | null;
  attachment_ids?: string[] | null;
  sender_display_name?: string | null;
  delivery_kind?: string | null;
  delivery_state?: string | null;
};

/** A member's own in-app chat, as its caller reads it. */
export type SupportInboxMemberThread = {
  /** The chat, as hex. */
  _id: string;
  /**
   * The member it is linked to, as the chat stores it: an id as hex, text as
   * the text, and `null` for none.
   */
  gogocash_user_id: string | null;
};

/** A member's LINE chat, as a late Messenger reply reads it (#4273). */
export type SupportInboxLineChat = {
  /** The chat, as hex. */
  _id: string;
  /** The LINE user the chat belongs to. */
  channel_user_id: string;
};

/** A staff block of an in-app chat. */
export type SupportInboxThreadBlock = {
  reason: string;
  at: Date;
  byAdminId: string;
  byLabel: string;
};

/** The team flags of a chat (#4273), shared by every admin. */
export type SupportInboxTeamFlag =
  'staff_marked_unread' | 'staff_following' | 'staff_alerts_muted';

export abstract class SupportInboxThreadPort {
  /**
   * Every delivered message of chat `threadId` (any direction and kind, not
   * `pending` or `failed`; a message with no delivery state is delivered),
   * oldest `createdAt` first, a message with no `createdAt` before every
   * other. Messages with the same `createdAt` come in no promised order.
   */
  abstract listDeliveredMessages(
    threadId: string,
  ): Promise<SupportInboxThreadMessage[]>;

  /**
   * The newest `limit` messages of chat `threadId`, whatever their delivery
   * state, newest `createdAt` first and then the larger id. With `before`,
   * only messages sorted after it: an earlier `createdAt`, or the same one
   * with a smaller id. A message with no `createdAt` sorts after every other
   * and is never after a `before`.
   */
  abstract listMessagePage(query: {
    threadId: string;
    before?: { at: Date; id: string };
    limit: number;
  }): Promise<SupportInboxThreadMessage[]>;

  /**
   * Whether member `memberId` exists and its market is in `countrySet`; a
   * member with no market, or a null one, is in the home market (TH), and an
   * empty set holds no market. `memberId` is the link a chat stores, which on
   * a legacy row may be text: on MongoDB it is read as an `_id` filter reads
   * text, so text that is no id throws. Nothing is written.
   */
  abstract isMemberInMarkets(query: {
    memberId: string;
    countrySet: AdminCountrySet;
  }): Promise<boolean>;

  /**
   * The id of member `memberId` as hex, or `null` when there is no such
   * member. Nothing else of the member crosses, and nothing is written.
   */
  abstract findMemberId(memberId: string): Promise<string | null>;

  /**
   * Links chat `threadId` to member `memberId`, stored as an id, by `admin`,
   * when the chat is there, is not an in-app chat and has no member (none
   * stored, or null): the answer is `true`. Otherwise nothing is written and
   * the answer is `false`. Only the link, how it was made and, where the
   * store keeps one, the update time change. Of links at once, one wins.
   */
  abstract linkMember(query: {
    threadId: string;
    memberId: string;
  }): Promise<boolean>;

  /**
   * The member's own in-app chat: channel `in_app` and channel user id
   * `memberId` exactly as given, which a unique key holds once. When there is
   * none it is made, linked to the member (stored as an id, by
   * `app_session`), with status `self_serve`, last inbound and last message
   * at `now`, no messaging window and retention at `retainUntil`. When it is
   * there, only its retention moves to `retainUntil` (when later; a chat with
   * none takes it) and, where the store keeps one, its update time. Answers
   * the chat after the write, or `null` when the store answers none. When the
   * store refuses the write as a duplicate of the key (two first messages at
   * once), nothing is written and the answer is `duplicate`; any other
   * failure throws unchanged.
   */
  abstract openMemberThread(query: {
    memberId: string;
    now: Date;
    retainUntil: Date;
  }): Promise<SupportInboxMemberThread | null | 'duplicate'>;

  /**
   * The member's own in-app chat (channel `in_app`, channel user id
   * `memberId` exactly as given), or `null` when there is none. A chat of
   * another channel under the same id is not it. Nothing is written.
   */
  abstract findMemberThread(
    memberId: string,
  ): Promise<SupportInboxMemberThread | null>;

  /**
   * The newest LINE chat (channel `line_oa`) linked to `memberId`: the latest
   * `last_inbound_at`, then the larger id. A chat of another member, another
   * channel, no link, or a link stored as text is not it. `null` when there
   * is none. Nothing is written.
   */
  abstract findNewestLineChat(
    memberId: string,
  ): Promise<SupportInboxLineChat | null>;

  /**
   * Closes chat `threadId` when it is there and not closed: status `closed`,
   * closed at `now` by `actorId`, resolved by staff, its retention moved to
   * `retainUntil` and, with `stampLastMessage`, its last message time moved
   * to `now` (each only when later; a chat with none takes it). The answer is
   * `true`. When the chat is closed already or not there, nothing is written
   * and the answer is `false`. Of closes at once, one closes.
   */
  abstract closeThread(query: {
    threadId: string;
    actorId: string;
    now: Date;
    retainUntil: Date;
    stampLastMessage: boolean;
  }): Promise<boolean>;

  /**
   * Stores the line that tells an in-app member the chat was closed, in chat
   * `threadId`: channel `in_app`, direction `outbound`, no staff sender, kind
   * `system`, delivery kind `in_app`, with these words and variables. The key
   * is the channel and the provider message id: when a message holds it
   * already, nothing is written and the answer is `duplicate`. Any other
   * failure throws unchanged, and is never taken for a duplicate.
   */
  abstract insertClosedLine(line: {
    threadId: string;
    providerMessageId: string;
    body: string;
    systemCode: string;
    /** Ids and fixed values only, never free text, as the message schema says. */
    systemVars: Record<string, string | number | boolean>;
  }): Promise<'inserted' | 'duplicate'>;

  /**
   * Moves chat `threadId`'s staff read time to `at` (when later; a chat with
   * none takes it) and sets its mark as unread to `false`. Only those and,
   * where the store keeps one, the update time change; a chat that is not
   * there is left as it is. Nothing is answered.
   */
  abstract markStaffRead(query: { threadId: string; at: Date }): Promise<void>;

  /**
   * Stores `block` on chat `threadId` when the chat is there and is an in-app
   * chat, in place of any block it had: the answer is `true`. Otherwise
   * nothing is written and the answer is `false`.
   */
  abstract setBlock(query: {
    threadId: string;
    block: SupportInboxThreadBlock;
  }): Promise<boolean>;

  /**
   * Lifts the block of chat `threadId` (stores null) when it has one: the
   * answer is `true`. When it has none (none stored, or null) or is not
   * there, nothing is written and the answer is `false`.
   */
  abstract clearBlock(threadId: string): Promise<boolean>;

  /**
   * Sets team flag `flag` of chat `threadId` to `value` only when it differs
   * (a flag never stored, or null, reads as `false`): the answer is `true`.
   * When the chat has the value already or is not there, nothing is written
   * and the answer is `false`. Of writes at once, one changes the flag.
   */
  abstract setTeamFlag(query: {
    threadId: string;
    flag: SupportInboxTeamFlag;
    value: boolean;
  }): Promise<boolean>;

  /** Whether chat `threadId` is there. Nothing is written. */
  abstract threadExists(threadId: string): Promise<boolean>;

  /**
   * Stores `until` (a time, or `null` for no mute) as chat `threadId`'s mute
   * end, whatever it held. Only that and, where the store keeps one, the
   * update time change; a chat that is not there is left as it is. Nothing is
   * answered.
   */
  abstract setMuteUntil(query: {
    threadId: string;
    until: Date | null;
  }): Promise<void>;
}
