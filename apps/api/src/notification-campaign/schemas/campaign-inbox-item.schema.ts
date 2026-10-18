import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type CampaignInboxItemDocument = HydratedDocument<CampaignInboxItem>;

/**
 * One "GoGoCash updates" item: campaign X was delivered to member Y's in-app
 * feed at `created_at`.
 *
 * Ids and a timestamp only. The copy stays on the campaign and is resolved per
 * read, so a retract, a cancel or an expiry takes effect on every member at
 * once, and nothing member-specific is copied here.
 *
 * `created_at` is the member-facing `sent_at` and the unread comparison point.
 * The channel usage ledger (S3) counts this collection by raw name and
 * `created_at`, so neither may be renamed.
 *
 * Retention: purge 12 months after `created_at` (plan §14), behind the
 * retention sweep flag. PDPA delete and export cover it (plan S14).
 */
@Schema({
  timestamps: false,
  collection: 'campaign_inbox_items',
  autoIndex: false,
  autoCreate: false,
})
export class CampaignInboxItem {
  @Prop({ type: Types.ObjectId, required: true, immutable: true, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, immutable: true })
  campaign_id: Types.ObjectId;

  @Prop({ type: Date, required: true, immutable: true })
  created_at: Date;
}

export const CampaignInboxItemSchema =
  SchemaFactory.createForClass(CampaignInboxItem);

// LOAD-BEARING: exactly one item per (campaign, member), even when a batch is
// replayed or two drains race. Delivery is an upsert on these two fields.
CampaignInboxItemSchema.index(
  { campaign_id: 1, user_id: 1 },
  { name: 'uniq_campaign_inbox_item', unique: true },
);

// The member feed: newest first, paged on (created_at, _id).
CampaignInboxItemSchema.index(
  { user_id: 1, created_at: -1, _id: -1 },
  { name: 'campaign_inbox_items_user_recent' },
);
