/**
 * MemberMessagesPort: the data-access port of the admin member page's
 * Messages tab (#6402 Part 7). `MemberMessagesService` reads the member
 * delivery ledger (`notificationdeliveries`, owned by `notification`) only
 * through it, and `MongoMemberMessagesAdapter` is the MongoDB side. Every
 * adapter runs `member-activity.port.contract.ts`. Nothing here writes.
 *
 * The two methods are the page and the count the service sent before the
 * move, call for call. A member id crosses as text, 24 hex characters in lower
 * case. A row has the fields the read projects, the delivery's own id as text
 * in `_id`, and never `vars` (the in-app row's amount, merchant and reason),
 * `idempotency_key` (it names the withdrawal or order the message was about)
 * or `user_id` (the route already names the member).
 *
 * Each read stops after `MEMBER_MESSAGES_MAX_TIME_MS` and then fails: a slow
 * read never answers an empty page. A store failure rejects. No method logs.
 */
import type {
  AdminV2MemberMessageChannel,
  AdminV2MemberMessageOutcomeTimes,
} from '@gogocash/contracts';

/** A slow read fails; it never answers an empty page. */
export const MEMBER_MESSAGES_MAX_TIME_MS = 5_000;

/** One member's deliveries on one channel, or on all four. */
export type MemberMessagesQuery = {
  /** The member, 24 hex characters in lower case. */
  memberId: string;
  /** One of the four channels, or null for every one of them. */
  channel: AdminV2MemberMessageChannel | null;
};

/** A page of them: `limit` rows after the first `(page - 1) * limit`. */
export type MemberMessagesPageQuery = MemberMessagesQuery & {
  page: number;
  limit: number;
};

/** One delivery as the read projects it. */
export type MemberMessageRow = {
  _id: string;
  event_key?: unknown;
  channel?: unknown;
  status?: unknown;
  provider_error_kind?: unknown;
  provider_message_id?: unknown;
  provider_outcome?: AdminV2MemberMessageOutcomeTimes | null;
  sent_at?: unknown;
  createdAt?: unknown;
};

export abstract class MemberMessagesPort {
  /**
   * One page of the member's deliveries on the channel (on any of the four
   * when it is null): newest `createdAt` first, a row with none last, and the
   * higher id first when two share a time. A read that cannot even be built
   * throws at once, before any read is sent.
   */
  abstract messageRows(
    query: MemberMessagesPageQuery,
  ): Promise<MemberMessageRow[]>;

  /** How many deliveries the same member and channel have, on every page. */
  abstract countMessages(query: MemberMessagesQuery): Promise<number>;
}
