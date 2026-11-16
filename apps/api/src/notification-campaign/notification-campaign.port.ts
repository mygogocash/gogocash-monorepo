import type { Types } from 'mongoose';

import type { MemberCampaignProjection } from './campaign-inbox-rules';

/**
 * The notification campaigns, as a port of the data-access layer (#6400 Parts
 * 7 and 9), read side only and only what the member export and the member's
 * feed need. The campaign's
 * writes, its status reads and the fan-out stay on the model
 * (`NotificationCampaignService`, `CampaignOutboxConsumerService`,
 * `AdminEmailsService`) until their own Parts. `MongoNotificationCampaignAdapter`
 * is the MongoDB side, and every adapter runs
 * `notification-campaign.port.contract.ts`.
 */

/** What an export reads of one campaign: its category and per-locale copy. */
export type NotificationCampaignCopyRow = {
  _id: Types.ObjectId;
  category?: string;
  copy?: Record<string, { title: string; body: string; cta_label?: string }>;
};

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
}
