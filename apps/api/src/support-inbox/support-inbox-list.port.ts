import type { SupportChannel } from '@gogocash/contracts';

import type { AdminCountrySet } from '../admin/scope/admin-geo-scope';

/**
 * The inbox list port of the data-access layer (#6468 Part 7a and 7b).
 * `SupportInboxService` reads the admin inbox list (the legacy array and the
 * paged list with its search), its side-menu counts (with and without a
 * search), each chat's newest messages and its member's username only through
 * it. `MongoSupportInboxListAdapter` is the MongoDB side, and every adapter
 * runs the shared contract in `support-inbox-list.port.contract.ts`.
 *
 * Ids cross this boundary as 24 hex characters in lower case, both ways. A
 * thread id or a cursor id that is not 24 hex characters makes the read
 * throw. Times stay `Date`. The market scope crosses as the admin's country
 * set; the caller answers an empty assignment itself and never passes one.
 *
 * What stays in the service: the empty-assignment answers, the cursor's
 * decoding (a bad cursor is a 400 before any read) and encoding, which
 * statuses a filter means, which filter each side-menu item applies, the
 * page cut, the 503 of a search past its time limit, and every serializer
 * and answer. No method writes, opens a transaction or logs. A store failure
 * throws, and no method answers an empty list or a count of 0 to hide one.
 *
 * Members are records of the user module. The inbox reads their market and
 * username here, in its own adapter, call for call as the service did before
 * the move (#6402, 18 Nov 2026).
 */

/** A read with a search stops after this long and throws (#4273). */
export const SUPPORT_SEARCH_MAX_TIME_MS = 5_000;

/**
 * A chat as the inbox list shows it: the fields its row, its member's name
 * and its unread mark read, and no others. A field the stored chat lacks is
 * `null`. `channel`, `channel_user_id`, `status` and `last_inbound_at` are
 * every chat's own and are answered as stored.
 */
export type SupportInboxListThread = {
  /** The chat, as hex. */
  _id: string;
  channel: SupportChannel;
  /** The LINE or Messenger user id, or the member's id for an in-app chat. */
  channel_user_id: string;
  /** The linked member, as hex, or `null` for an unlinked chat. */
  gogocash_user_id: string | null;
  linked_how: string | null;
  status: string;
  last_inbound_at: Date;
  messaging_window_ends_at: Date | null;
  last_message_at: Date | null;
  member_last_read_at: Date | null;
  staff_last_read_at: Date | null;
  closed_at: Date | null;
  resolved_via: string | null;
  csat: { score: string; reason: string | null; at: Date } | null;
  support_blocked_until: Date | null;
  /** A staff block: the reason, when, and the admin's label. */
  support_block: { reason: string; at: Date; by_label: string } | null;
  staff_marked_unread: boolean | null;
  staff_following: boolean | null;
  staff_alerts_muted: boolean | null;
};

/** A chat of the paged list, with the time it is sorted by. */
export type SupportInboxPageThread = SupportInboxListThread & {
  /** `last_message_at`, or `last_inbound_at` for a chat without one. */
  sort_at: Date | null;
};

/** What the paged list reads. Every field narrows; none widens. */
export type SupportInboxPageQuery = {
  /** Only chats of this channel; every channel when absent or empty. */
  channel?: string;
  /**
   * Only chats whose status is one of these; every status when absent. An
   * empty list matches no chat.
   */
  statuses?: readonly string[];
  /**
   * Only chats after this position in the list's order: sorted earlier, or
   * sorted at the same time with a smaller id. From the top when absent.
   */
  before?: { at: Date; id: string };
  /**
   * `'all'` for head office. Otherwise only chats linked to a member who
   * still exists and whose market is in the set; a member with no market, or
   * a null one, is in the home market (TH).
   */
  countrySet: AdminCountrySet;
  /**
   * Only chats where this text, matched as written and ignoring case, is in
   * the member's username, the member's id, the LINE or Messenger id, or the
   * newest delivered message. No search when absent or empty. A read with a
   * search stops after `SUPPORT_SEARCH_MAX_TIME_MS` and throws.
   */
  search?: string;
  /** At most this many chats. */
  limit: number;
};

/**
 * A chat's newest message as the list row reads it: these six fields only.
 * One the stored message lacks is `null`, but `direction` and `createdAt` are
 * every message's own and are answered as stored.
 */
export type SupportInboxLatestMessage = {
  direction: string;
  kind: string | null;
  body: string | null;
  topic: string | null;
  attachment_ids: string[] | null;
  createdAt: Date;
};

/**
 * Which newest message: the newest one delivered (any direction, any kind,
 * not `pending` or `failed`), the member's newest topic tap (inbound, kind
 * `topic`, with a topic), or the member's newest message of any kind.
 */
export type SupportInboxLatestKind =
  'delivered' | 'topic_tap' | 'member_message';

export type SupportInboxLatestRow = {
  /** The chat, as hex. */
  threadId: string;
  message: SupportInboxLatestMessage;
};

export type SupportInboxUsername = {
  /** The member, as hex. */
  userId: string;
  /** The stored username, or `''` when the member has none or it is not text. */
  username: string;
};

/**
 * A side-menu item's filter (#4361): the paged list's channel and statuses,
 * read as the paged list reads them, so a count never filters differently
 * from the rows its item opens.
 */
export type SupportInboxThreadFilter = Pick<
  SupportInboxPageQuery,
  'channel' | 'statuses'
>;

/** The side menu's items (#4361), in the order their counts are read. */
export const SUPPORT_INBOX_COUNT_KEYS = [
  'all',
  'waiting',
  'in_app',
  'line_oa',
  'messenger',
] as const;

export type SupportInboxCountKey = (typeof SUPPORT_INBOX_COUNT_KEYS)[number];

/** What the searched side-menu counts read (#4273 slice 3). */
export type SupportInboxSearchCountQuery = {
  /** As in `SupportInboxPageQuery`. */
  countrySet: AdminCountrySet;
  /**
   * Only chats this text matches, as in `SupportInboxPageQuery`. Not empty:
   * a count without a search is `countThreads`.
   */
  search: string;
  /** Each item's filter, applied to the chats the scope and the search keep. */
  filters: Readonly<Record<SupportInboxCountKey, SupportInboxThreadFilter>>;
  /** At most this many members are named. */
  memberLimit: number;
};

/** The searched side-menu counts, and the members whose chats they count. */
export type SupportInboxSearchCounts = {
  /** For each item, how many chats its filter keeps: 0 for none. */
  counts: Record<SupportInboxCountKey, number>;
  /**
   * The members linked to the chats the scope and the search keep, whatever
   * the filters, as hex: each once, the larger id first, at most
   * `memberLimit`. An unlinked chat names nobody; a member who no longer
   * exists is named by the link the chat keeps.
   */
  memberIds: string[];
};

export abstract class SupportInboxListPort {
  /**
   * The legacy list: the chats in `countrySet`, newest `last_inbound_at`
   * first, at most `limit`. Chats with the same `last_inbound_at` come in no
   * promised order.
   */
  abstract listNewestInbound(query: {
    countrySet: AdminCountrySet;
    limit: number;
  }): Promise<SupportInboxListThread[]>;

  /**
   * The paged list: the chats `query` matches, newest `sort_at` first, then
   * the larger id first, at most `query.limit`.
   */
  abstract listPage(
    query: SupportInboxPageQuery,
  ): Promise<SupportInboxPageThread[]>;

  /**
   * The newest message of `kind` in each of `threadIds`: newest `createdAt`
   * first, then the larger id. A chat with no such message, or one not
   * asked for, is not answered, and none is answered twice. In no promised
   * order. Nothing is read for an empty list.
   */
  abstract newestMessagePerThread(
    threadIds: readonly string[],
    kind: SupportInboxLatestKind,
  ): Promise<SupportInboxLatestRow[]>;

  /**
   * The username of each member in `userIds` that exists, once each. An
   * empty id is skipped, and nothing is read when no id is left. In no
   * promised order. No other field of a member crosses.
   */
  abstract usernamesByUserId(
    userIds: readonly string[],
  ): Promise<SupportInboxUsername[]>;

  /**
   * One side-menu count without a search: how many chats in `countrySet`
   * `filter` keeps, whatever their sort time, 0 for none. A count stops after
   * `ADMIN_V2_SUMMARY_MAX_TIME_MS` and throws.
   */
  abstract countThreads(query: {
    filter: SupportInboxThreadFilter;
    countrySet: AdminCountrySet;
  }): Promise<number>;

  /**
   * The five side-menu counts for a search, read in one pass with the members
   * they count. The read stops after `SUPPORT_SEARCH_MAX_TIME_MS` and throws.
   */
  abstract countSearchedThreads(
    query: SupportInboxSearchCountQuery,
  ): Promise<SupportInboxSearchCounts>;
}
