import type { Types } from 'mongoose';

import type { MemberCampaignProjection } from './campaign-inbox-rules';
import type { NotificationCampaignDoc } from './schemas/notification-campaign.schema';

/**
 * The notification campaigns, as a port of the data-access layer (#6400 Parts
 * 7, 9 and 19).
 *
 * Behind the port:
 *  - the member export's read of a campaign's category and copy (Part 7);
 *  - the member feed's read (Part 9);
 *  - the three calls `CampaignOutboxConsumerService` makes on the campaign
 *    while it sends: the send-state read, the dispatched-count add and the
 *    compare-and-set that marks the campaign sent (Part 19).
 *
 * Not behind the port: the campaign's own reads and writes in
 * `NotificationCampaignService` (create, list, update, the status changes,
 * the schedule claim, the index setup). That service still injects the model
 * until its own Parts. `AdminEmailsService` does not use the campaign model
 * at all.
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

export abstract class NotificationCampaignPort {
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
}
