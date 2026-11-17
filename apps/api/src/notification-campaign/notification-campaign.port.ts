import type { Types } from 'mongoose';

import type { MemberCampaignProjection } from './campaign-inbox-rules';
import type { NotificationCampaignDoc } from './schemas/notification-campaign.schema';

/**
 * The notification campaigns, as a port of the data-access layer (#6400 Parts
 * 7, 9, 19, 21 and 22).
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
 *
 * Not behind the port: the send's own transition, the schedule claim and
 * lease, the review marks and the audit's raw handle in
 * `NotificationCampaignService`. That service still injects the model for
 * those until its own Parts. `AdminEmailsService` does not use the campaign
 * model at all.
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
}
