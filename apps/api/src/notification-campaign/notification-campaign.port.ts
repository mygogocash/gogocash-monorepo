import type { NotificationCampaignScheduleReviewReason } from '@gogocash/contracts';
import type { Types } from 'mongoose';

import type { MemberCampaignProjection } from './campaign-inbox-rules';
import type { NotificationCampaignAudienceAuditReport } from './notification-campaign-audience-audit';
import type { NotificationCampaignDoc } from './schemas/notification-campaign.schema';

/**
 * The notification campaigns, as a port of the data-access layer (#6400 Parts
 * 7, 9, 19, 21, 22 and 23).
 *
 * Behind the port:
 *  - the member export's read of a campaign's category and copy (Part 7);
 *  - the member feed's read (Part 9);
 *  - the three calls `CampaignOutboxConsumerService` makes on the campaign
 *    while it sends: the send-state read, the dispatched-count add and the
 *    compare-and-set that marks the campaign sent (Part 19);
 *  - four calls `NotificationCampaignService` makes on the campaign: its index
 *    build, the admin list, the creation and the read by id and market
 *    (Part 21);
 *  - the admin's six state changes on a campaign in `NotificationCampaignService`:
 *    the edit, the two cancels, the approval, the send-back and the retraction
 *    (Part 22). Each is one compare-and-set that answers the row after the
 *    write, or `null` when the campaign no longer matched.
 *  - the two paths that start a send and the scheduler's marks in
 *    `NotificationCampaignService` (Part 23): the explicit send's claim, the
 *    scheduler's lease on one due campaign, its claim of the leased campaign
 *    for sending, and the three review marks.
 *
 * `NotificationCampaignPort` (`auditAudience`) also handles the read-only
 * audience audit receipt when a send starts. `AdminEmailsService` does not
 * use the campaign model at all.
 *
 * `MongoNotificationCampaignAdapter` is the MongoDB side, and every adapter
 * runs `notification-campaign.port.contract.ts`.
 */

/** What an export reads of one campaign: its category and per-locale copy. */
export type NotificationCampaignCopyRow = {
  _id: Types.ObjectId;
  category?: string;
  copy?: Record<string, { title: string; body: string; cta_label?: string }>;
};

/**
 * What the consumer reads of one campaign while it sends: the nine fields it
 * decides and sends from, typed from the schema, and the `_id`. A field the
 * stored campaign lacks is absent.
 */
export type CampaignSendStateRow = { _id: Types.ObjectId } & Partial<
  Pick<
    NotificationCampaignDoc,
    | 'status'
    | 'send_token'
    | 'market'
    | 'copy'
    | 'audience'
    | 'channels'
    | 'path'
    | 'category'
    | 'expires_at'
  >
>;

/**
 * Whether a compare-and-set changed a campaign. `'lost'` means no campaign
 * with that id is still `sending` under that send token (cancelled, finished,
 * a newer attempt, or gone): nothing was written. Callers today do not act on
 * it.
 */
export type CampaignSendWrite = 'applied' | 'lost';

/**
 * One stored campaign as the admin service reads it: every field the schema
 * declares, each absent when the stored campaign lacks it, with the stamps the
 * schema maintains. Plain data, never a database document.
 */
export type NotificationCampaignRow = { _id: Types.ObjectId } & Partial<
  NotificationCampaignDoc & { createdAt: Date; updatedAt: Date }
>;

/**
 * The fields the service hands over to create a campaign. Everything else
 * (the send bookkeeping, the review marks) is left to the schema's defaults
 * and later writes.
 */
export type NewNotificationCampaign = Pick<
  NotificationCampaignDoc,
  | 'name'
  | 'market'
  | 'status'
  | 'copy'
  | 'audience'
  | 'channels'
  | 'approval_required'
  | 'scheduled_at'
> &
  Partial<
    Pick<
      NotificationCampaignDoc,
      | 'path'
      | 'category'
      | 'expires_at'
      | 'created_by'
      | 'updated_by'
      | 'scheduled_recipient_count'
    >
  >;

/**
 * What an admin's edit writes onto a campaign. The service builds every value;
 * an optional field that is absent is removed from the stored campaign, not
 * left as it was.
 */
export type CampaignEdit = Pick<
  NotificationCampaignDoc,
  'name' | 'copy' | 'audience'
> & {
  channels: string[];
  /** The trimmed path, or `''` when the edit gives none. */
  path: string;
  status: 'draft' | 'scheduled';
  scheduled_at: Date | null;
  scheduled_recipient_count?: number;
  category?: string;
  expires_at?: Date;
  updated_by?: string;
};

/** The approval a second admin records: who, when, and the content they saw. */
export type CampaignApproval = { by: string; at: Date; contentHash: string };

/** The note an admin sends a campaign back with. */
export type CampaignSendBack = { note: string; by: string; at: Date };

/** The record a retraction leaves on a sent campaign. */
export type CampaignRetraction = {
  at: Date;
  by: string;
  reason: string;
};

/**
 * The approval a send is pinned to: the approver and the content hash the
 * campaign must still carry when the claim lands. An edit removes both, so a
 * send racing an edit misses its claim even within the same millisecond.
 */
export type CampaignApprovalPin = {
  approvedBy: string;
  approvedContentHash: string;
};

/**
 * What starts a send, as the service decides it: the status (`'sent'` when
 * nobody is to be reached, else `'sending'`), the attempt's token, the start
 * and finish times, the count and, when the audit could be taken, the
 * audience receipt. The adapter writes these and decides none of them.
 */
export type CampaignSendStart = {
  status: 'sending' | 'sent';
  sendToken: string;
  startedAt: Date;
  recipientCount: number;
  /** The finish time of an empty send, else `null`. */
  sentAt: Date | null;
  audit?: NonNullable<NotificationCampaignDoc['audience_audit']>;
};

/** What an admin's explicit send writes: the start, and who sent it. */
export type CampaignExplicitSendStart = CampaignSendStart & {
  sentBy?: string;
};

export abstract class NotificationCampaignPort {
  /**
   * Builds the indexes the campaign schema declares and resolves when they
   * exist, also when they already did. Rejects when the store refuses them.
   * Nothing is deleted.
   */
  abstract ensureIndexes(): Promise<void>;

  /**
   * The newest campaigns of one market, at most `limit`, newest first by
   * `createdAt`, as plain rows with every stored field. Another market's
   * campaign never appears. A market with no campaign gives `[]`. A store
   * failure throws, and is never answered as `[]`.
   */
  abstract listNewestInMarket(
    market: string,
    limit: number,
  ): Promise<NotificationCampaignRow[]>;

  /**
   * Stores one campaign through the schema (defaults, timestamps and
   * validation apply) and answers the stored row as a plain object, the value
   * the document's own `toObject()` gives: an empty nested object is left out,
   * not kept. A document the schema refuses throws the validation error, and
   * nothing is stored.
   */
  abstract createCampaign(
    fields: NewNotificationCampaign,
  ): Promise<NotificationCampaignRow>;

  /**
   * The campaign with this id, only if it belongs to this market, as a plain
   * row with every stored field. Another market's campaign and an unknown id
   * answer `null`, never the row. A store failure throws, and is never
   * answered as `null`.
   */
  abstract findInMarket(
    id: Types.ObjectId,
    market: string,
  ): Promise<NotificationCampaignRow | null>;

  /**
   * The campaigns with these ids as `{ _id, category, copy }` and nothing
   * else (no operator field ever leaves through it). An id with no campaign
   * is simply absent. The order is not promised. An empty list gives `[]`. A
   * store failure throws.
   */
  abstract listCopyByIds(
    ids: readonly Types.ObjectId[],
  ): Promise<NotificationCampaignCopyRow[]>;

  /**
   * The campaigns with these ids as the fields a member's feed shows
   * (`MEMBER_CAMPAIGN_FIELDS`: status, channels, category, copy, path,
   * expires_at, retracted_at, and the `_id`) and nothing else (no operator
   * field ever leaves through it). A field the stored campaign lacks is left
   * out of its row. An id with no campaign is simply absent. The order is not
   * promised. An empty list gives `[]`. A store failure throws.
   */
  abstract listMemberViewByIds(
    ids: readonly Types.ObjectId[],
  ): Promise<MemberCampaignProjection[]>;

  /**
   * The campaign with this id as `{ _id, status, send_token, market, copy,
   * audience, channels, path, category, expires_at }` and nothing else (no
   * operator field ever leaves through it). A field the stored campaign lacks
   * is left out of the row. An id with no campaign, and a missing id
   * (`undefined`, `null`), answer `null`, never another campaign's row. The
   * row is plain. A store failure throws, and is never answered as `null`.
   */
  abstract readSendState(
    id: Types.ObjectId,
  ): Promise<CampaignSendStateRow | null>;

  /**
   * Adds `count` to the campaign's `dispatched_count` in one atomic step
   * (`$inc`), so two adds at once both count. A campaign with no counter
   * starts from 0. An id with no campaign changes nothing and creates
   * nothing. No other field is written, apart from the `updatedAt` stamp the
   * schema maintains. The caller sends only a positive count (it does not call
   * with 0). Answers nothing: callers today do not act on whether a campaign
   * matched. A store failure throws.
   */
  abstract addDispatched(id: Types.ObjectId, count: number): Promise<void>;

  /**
   * Marks the campaign sent, only if it is still the attempt the caller ran:
   * its status is `sending` AND its `send_token` is `sendToken`. Then it sets
   * `status: 'sent'` and `sent_at: at` and answers `'applied'`. Any other
   * status (`cancelled`, `draft`, `scheduled`, `sent`, anything else), any
   * other token, a campaign with no token and an id with no campaign change
   * nothing and answer `'lost'`. It is one compare-and-set, so of two finishes
   * at once exactly one answers `'applied'`, and a cancel that lands first
   * wins. The time is the caller's `at`: the clock is never read here. A store
   * failure throws, and is never answered as `'lost'`. Callers today do not
   * act on the answer.
   */
  abstract finishSending(
    id: Types.ObjectId,
    sendToken: string,
    at: Date,
  ): Promise<CampaignSendWrite>;

  /**
   * Saves an admin's edit, only if the campaign is still in this market and
   * still in one of `fromStatuses`. Then it writes exactly the fields of
   * `edit`, sets `approval_required: true` and `schedule_attempts: 0`, and
   * removes the optional fields `edit` leaves out (`scheduled_recipient_count`,
   * `category`, `expires_at`) together with every approval, send-back and
   * schedule-review mark (`approved_by`, `approved_at`,
   * `approved_content_hash`, `send_back`, `schedule_actual_recipient_count`,
   * `schedule_review_reason`, `schedule_lease_token`,
   * `schedule_lease_expires_at`). Any other field is untouched. Answers the
   * campaign as it is after the write, or `null` when no campaign matched
   * (another market, an unknown id, or a status outside `fromStatuses`), and
   * then nothing is written. It is one compare-and-set, so of two edits at
   * once exactly one answers the row. A store failure throws.
   */
  abstract saveEdits(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    edit: CampaignEdit,
  ): Promise<NotificationCampaignRow | null>;

  /**
   * Cancels a campaign that has not started sending, only if it is in this
   * market and in one of `fromStatuses`. Sets `status: 'cancelled'`,
   * `cancelled_at: at` and `approval_required: true`. Answers the row after
   * the write, or `null` when no campaign matched (nothing is written). The
   * time is the caller's `at`: the clock is never read here. A store failure
   * throws.
   */
  abstract cancelUnsent(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    at: Date,
  ): Promise<NotificationCampaignRow | null>;

  /**
   * Cancels a campaign that is already in flight, only if it is in this market
   * and in one of `fromStatuses`. Sets `status: 'cancelled'` and
   * `cancelled_at: at` and nothing else (the campaign keeps the approval rule
   * it started under). Answers the row after the write, or `null` when no
   * campaign matched (nothing is written). The time is the caller's `at`. A
   * store failure throws.
   */
  abstract cancelInFlight(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    at: Date,
  ): Promise<NotificationCampaignRow | null>;

  /**
   * Records a second admin's approval, only if the campaign is in this market,
   * in one of `fromStatuses` and, when `expectedUpdatedAt` is given, still at
   * that `updatedAt`. Sets `approved_by`, `approved_at` and
   * `approved_content_hash` from `approval` and removes `send_back`. Answers
   * the row after the write, or `null` when no campaign matched (nothing is
   * written). With no `expectedUpdatedAt` the version is not checked. A store
   * failure throws.
   */
  abstract approve(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    expectedUpdatedAt: Date | undefined,
    approval: CampaignApproval,
  ): Promise<NotificationCampaignRow | null>;

  /**
   * Sends a campaign back to its writer, only if it is in this market, in one
   * of `fromStatuses` and, when `expectedUpdatedAt` is given, still at that
   * `updatedAt`. Sets `status: 'draft'`, `scheduled_at: null`,
   * `schedule_attempts: 0` and `send_back` from `sendBack`, and removes the
   * approval and schedule marks (`approved_by`, `approved_at`,
   * `approved_content_hash`, `scheduled_recipient_count`,
   * `schedule_actual_recipient_count`, `schedule_review_reason`,
   * `schedule_lease_token`, `schedule_lease_expires_at`). Answers the row
   * after the write, or `null` when no campaign matched (nothing is written).
   * A store failure throws.
   */
  abstract sendBack(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    expectedUpdatedAt: Date | undefined,
    sendBack: CampaignSendBack,
  ): Promise<NotificationCampaignRow | null>;

  /**
   * Retracts a sent campaign, only if it is in this market, its status is
   * `sent` and it was not retracted yet (`retracted_at` is `null` or absent).
   * Sets `retracted_at`, `retracted_by` and `retract_reason` from `retraction`.
   * Answers the row after the write, or `null` when no campaign matched
   * (nothing is written), so of two retractions at once exactly one answers
   * the row. A store failure throws.
   */
  abstract retract(
    id: Types.ObjectId,
    market: string,
    retraction: CampaignRetraction,
  ): Promise<NotificationCampaignRow | null>;

  /**
   * Claims a campaign for an admin's explicit send, only if it is in this
   * market, in one of `fromStatuses`, still at `expectedUpdatedAt` when one is
   * given (with none the version is not checked) and still carrying exactly
   * the approval in `pin`. Then it sets `status`,
   * `send_token`, `send_started_at`, `recipient_count`, `dispatched_count: 0`,
   * `sent_at`, `cancelled_at: null` and `approval_required: true` from
   * `start`, plus `sent_by` when `start.sentBy` is given and `audience_audit`
   * when `start.audit` is given. Any other field is untouched. Answers the row
   * after the write, or `null` when no campaign matched (another market, an
   * unknown id, a status outside `fromStatuses`, another version, another
   * approver or hash), and then nothing is written. It is one compare-and-set,
   * so of several sends at once exactly one answers the row. The times are the
   * caller's: the clock is never read here. A store failure throws.
   */
  abstract claimForSend(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    expectedUpdatedAt: Date | undefined,
    pin: CampaignApprovalPin,
    start: CampaignExplicitSendStart,
  ): Promise<NotificationCampaignRow | null>;

  /**
   * Leases the due scheduled campaign that was scheduled earliest: one whose
   * status is `scheduled`, whose `scheduled_at` is not after `now` and whose
   * lease has expired (`schedule_lease_expires_at` not after `now`) or was
   * never taken (the field is absent; a stored `null` is not taken). Sets
   * `schedule_lease_token` and `schedule_lease_expires_at` from the arguments,
   * adds 1 to `schedule_attempts` (a campaign with no counter starts from 0)
   * and answers the row after the write, or `null` when nothing is due. It
   * is one compare-and-set, so of several callers at once each due campaign is
   * leased by exactly one, and a live lease is never taken. The times and the
   * token are the caller's: the clock is never read here. A store failure
   * throws.
   */
  abstract leaseDueSchedule(
    now: Date,
    leaseToken: string,
    leaseExpiresAt: Date,
  ): Promise<NotificationCampaignRow | null>;

  /**
   * Claims a leased scheduled campaign for sending, only if its status is
   * `scheduled`, it still holds `leaseToken` and still carries exactly the
   * approval in `pin`. Sets `status`, `send_token`, `send_started_at`,
   * `recipient_count`, `dispatched_count: 0`, `sent_at` and
   * `approval_required: true` from `start`, plus `audience_audit` when
   * `start.audit` is given, and removes `schedule_lease_token` and
   * `schedule_lease_expires_at`. Answers the row after the write, or `null`
   * when no campaign matched (a stale or foreign lease token, another status,
   * another approver or hash, an unknown id), and then nothing is written.
   * The times and tokens are the caller's. A store failure throws.
   */
  abstract claimScheduledSend(
    id: Types.ObjectId,
    leaseToken: string,
    pin: CampaignApprovalPin,
    start: CampaignSendStart,
  ): Promise<NotificationCampaignRow | null>;

  /**
   * Marks a campaign that started sending as needing review, only if its
   * status is still `sending` under `sendToken`: sets `status:
   * 'review_required'`, `schedule_review_reason: reason` and
   * `schedule_actual_recipient_count: actualRecipientCount`, and answers
   * `'applied'`. Any other status, any other token and an unknown id write
   * nothing and answer `'lost'`. Callers today do not act on the answer. A
   * store failure throws, and is never answered as `'lost'`.
   */
  abstract markSendNeedsReview(
    id: Types.ObjectId,
    sendToken: string,
    reason: NotificationCampaignScheduleReviewReason,
    actualRecipientCount: number,
  ): Promise<CampaignSendWrite>;

  /**
   * Marks a leased scheduled campaign as needing review, only if its status is
   * still `scheduled` and it still holds `leaseToken`: sets `status:
   * 'review_required'` and `schedule_review_reason: reason`, sets
   * `schedule_actual_recipient_count` only when `actualRecipientCount` is given
   * (a given 0 is written), removes `schedule_lease_token` and
   * `schedule_lease_expires_at`, and answers `'applied'`. Any other status,
   * any other token and an unknown id write nothing and answer `'lost'`.
   * Callers today do not act on the answer. A store failure throws.
   */
  abstract markScheduleNeedsReview(
    id: Types.ObjectId,
    leaseToken: string,
    reason: NotificationCampaignScheduleReviewReason,
    actualRecipientCount?: number,
  ): Promise<CampaignSendWrite>;

  /**
   * Read-only campaign audience receipt, captured when a send starts.
   * Returns `null` if the store cannot perform an independent audit read.
   */
  abstract auditAudience(
    campaignId: string,
  ): Promise<NotificationCampaignAudienceAuditReport | null>;
}
