import type { Types } from 'mongoose';

/**
 * The notification campaigns, as a port of the data-access layer (#6400 Part
 * 7), read side only and only what the member export needs. The campaign's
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
}
