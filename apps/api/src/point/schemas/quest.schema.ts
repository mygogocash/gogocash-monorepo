import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  QuestMediaAsset,
  QuestMediaAssetSchema,
} from './quest-media-asset.schema';

export type QuestDocument = HydratedDocument<Quest>;

@Schema({ _id: false })
export class QuestTask {
  @Prop({ required: false })
  task_key?: string;

  @Prop({
    type: String,
    required: false,
    enum: [
      'brand_purchase',
      'friend_referral',
      'spend_target',
      'partner_action',
    ],
  })
  task_type?:
    'brand_purchase' | 'friend_referral' | 'spend_target' | 'partner_action';

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: Offer.name,
    required: false,
  })
  offer?: Types.ObjectId;

  @Prop({ required: false })
  offer_id?: number;

  @Prop({ required: false })
  merchant_id?: number;

  // partner_action only — registered PartnerAppConfig.partner_key.
  // Not enumerated at the schema level because the registry is admin-managed;
  // validation (pattern + registry membership) happens in publish preflight
  // and the ingest path.
  @Prop({ type: String, required: false, maxlength: 64 })
  partner_key?: string;

  // partner_action only — the PartnerAction.action_key on that partner.
  @Prop({ type: String, required: false, maxlength: 64 })
  action_key?: string;

  /**
   * Internal revision-recovery marker. A frozen source can reference an Offer
   * that was later retired; cloning it disabled lets Admin replace/remove the
   * row while publish preflight remains fail-closed.
   */
  @Prop({ required: false, default: false })
  source_offer_remediation_required?: boolean;

  @Prop({ required: false, min: 2, max: 10000 })
  extra_point?: number;

  @Prop({ required: false, min: 2, max: 10000 })
  points?: number;

  @Prop({
    type: String,
    required: false,
    enum: ['account_created', 'first_earning_conversion'],
  })
  completion_rule?: 'account_created' | 'first_earning_conversion';

  @Prop({ type: String, required: false, enum: ['any_shop_via_ggc'] })
  spend_scope?: 'any_shop_via_ggc';

  @Prop({ required: false, min: 1, max: Number.MAX_SAFE_INTEGER })
  target_thb_minor?: number;

  @Prop({ required: true, default: 0 })
  sort_order: number;

  @Prop({ required: true, default: true })
  enabled: boolean;

  @Prop({ required: false, default: '', maxlength: 140 })
  wording: string;

  @Prop({ required: false, default: '', maxlength: 140 })
  wording_en: string;

  @Prop({ required: false, default: '', maxlength: 140 })
  wording_th: string;

  @Prop({ required: false, default: '' })
  notes: string;
}

export const QuestTaskSchema = SchemaFactory.createForClass(QuestTask);

@Schema({ _id: false })
export class QuestReward {
  @Prop({ required: true, min: 1 })
  rank: number;

  @Prop({ required: true, min: 0 })
  reward: number;

  @Prop({ required: true, default: 'THB' })
  currency: string;
}

export const QuestRewardSchema = SchemaFactory.createForClass(QuestReward);

@Schema({ _id: false })
export class QuestAudience {
  @Prop({
    type: String,
    required: true,
    default: 'all',
    enum: ['all', 'membership_tiers'],
  })
  kind: 'all' | 'membership_tiers';

  @Prop({ type: [String], required: true, default: [] })
  tier_ids: string[];
}

export const QuestAudienceSchema = SchemaFactory.createForClass(QuestAudience);

@Schema({ _id: false })
export class QuestRewardCaps {
  @Prop({ type: Number, required: false, default: null, min: 1 })
  max_awards_per_user: number | null;

  @Prop({ type: Number, required: false, default: null, min: 1 })
  max_referrals_per_user: number | null;
}

export const QuestRewardCapsSchema =
  SchemaFactory.createForClass(QuestRewardCaps);

export type QuestRewardDistributionMode =
  'manual' | 'campaign_end' | 'after_days';

@Schema({ _id: false })
export class QuestBannerAssets {
  @Prop({ type: QuestMediaAssetSchema, required: false })
  banner_en?: QuestMediaAsset;

  @Prop({ type: QuestMediaAssetSchema, required: false })
  banner_th?: QuestMediaAsset;

  @Prop({ type: QuestMediaAssetSchema, required: false })
  sub_banner_en?: QuestMediaAsset;

  @Prop({ type: QuestMediaAssetSchema, required: false })
  sub_banner_th?: QuestMediaAsset;

  // Right-hand sub banner (the tips card). Optional — quests without it render
  // no right card rather than duplicating the left one.
  @Prop({ type: QuestMediaAssetSchema, required: false })
  sub_banner_right_en?: QuestMediaAsset;

  @Prop({ type: QuestMediaAssetSchema, required: false })
  sub_banner_right_th?: QuestMediaAsset;

  // The quest card on the list screen. Optional — every quest that predates
  // the slot falls back to its hero banner, which is 16:9 and crops.
  @Prop({ type: QuestMediaAssetSchema, required: false })
  card_banner_en?: QuestMediaAsset;

  @Prop({ type: QuestMediaAssetSchema, required: false })
  card_banner_th?: QuestMediaAsset;
}

export const QuestBannerAssetsSchema =
  SchemaFactory.createForClass(QuestBannerAssets);

@Schema({ _id: false })
export class QuestProvisionalScoring {
  @Prop({
    type: String,
    required: true,
    enum: ['tracked_pending_v1'],
  })
  policy: 'tracked_pending_v1';

  @Prop({
    type: String,
    required: true,
    enum: ['shadow', 'live', 'frozen'],
  })
  state: 'shadow' | 'live' | 'frozen';

  @Prop({ type: Number, required: true, min: 1 })
  projection_version: number;

  @Prop({ type: Date, required: true })
  window_start_at: Date;

  @Prop({ type: Date, required: true })
  window_end_exclusive_at: Date;

  @Prop({ type: Date, required: true })
  arrival_grace_end_at: Date;

  @Prop({ type: Date, required: false, default: null })
  frozen_at: Date | null;

  /**
   * Generation counter for task economics (issue #1300). Absent means epoch 1,
   * so existing documents need no backfill. Bumped whenever an admin mutates
   * task economics mid-campaign; the scorer prices awards from the price book
   * stored against the epoch rather than from live `tasks`.
   */
  @Prop({ type: Number, required: false, default: null, min: 1 })
  economics_epoch?: number | null;
}

export const QuestProvisionalScoringSchema = SchemaFactory.createForClass(
  QuestProvisionalScoring,
);

@Schema({ timestamps: true })
export class Quest {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Quest', required: false })
  revision_of?: Types.ObjectId;

  @Prop({ type: Number, required: false, min: 1 })
  revision_number?: number;

  @Prop({ type: Number, required: false, min: 0 })
  revision_source_campaign_revision?: number;

  @Prop({ type: Number, required: false, min: 0 })
  revision_source_config_revision?: number;

  @Prop({ type: String, required: false, maxlength: 500 })
  revision_reason?: string;

  @Prop({ type: String, required: false })
  revision_created_by?: string;

  @Prop({ type: String, required: false })
  revision_request_key?: string;

  @Prop({ type: String, required: false, match: /^[a-f0-9]{64}$/ })
  revision_payload_hash?: string;

  @Prop({
    type: String,
    required: false,
    enum: ['draft', 'published'],
  })
  publication_status?: 'draft' | 'published';

  @Prop({ type: Date, required: false })
  published_at?: Date;

  @Prop({ type: String, required: false })
  published_by?: string;

  @Prop({ type: String, required: false })
  publish_request_key?: string;

  @Prop({ type: String, required: false, match: /^[a-f0-9]{64}$/ })
  publish_payload_hash?: string;

  @Prop({ type: [String], required: true, default: [] })
  blocked_decisions: string[];

  @Prop({ required: true, default: 0, min: 0 })
  campaign_revision: number;

  @Prop({ required: true, default: 0, min: 0 })
  config_revision: number;

  @Prop({
    type: String,
    required: false,
    enum: ['legacy_v1', 'task_v2'],
  })
  reward_model?: 'legacy_v1' | 'task_v2';

  /**
   * What KIND of campaign this is. See `quest-type.ts`.
   *
   * Absent means GGQ — every quest that predates the field is one, and reading
   * it that way avoids a migration that would have to touch every row of a
   * money-path collection to change nothing.
   */
  @Prop({ type: String, required: false, enum: ['ggq', 'sponsor'] })
  quest_type?: 'ggq' | 'sponsor';

  /**
   * One line explaining what this quest is, shown on the customer's quest
   * card. Distinct from `name`, which is the operator's internal label and
   * never leaves the admin.
   *
   * With two quests live at once the card has to say more than "GoGoQuest" or
   * "Sponsor quest" for anyone to choose between them.
   */
  @Prop({ required: false, maxlength: 160 })
  description_en?: string;

  @Prop({ required: false, maxlength: 160 })
  description_th?: string;

  /**
   * Offers whose BACKUP row this Quest switches off.
   *
   * Backup rows are computed from the live Offer catalogue rather than stored
   * in `tasks`, so removing one cannot be a delete. Both the task catalogue
   * (what the customer sees) and the merchant bonus overlay (what the customer
   * earns) read this list, and they must never disagree.
   */
  @Prop({ type: [String], required: false, default: undefined })
  hidden_backup_offer_ids?: string[];

  @Prop({
    type: String,
    required: true,
    default: 'Asia/Bangkok',
    enum: ['Asia/Bangkok'],
  })
  timezone: 'Asia/Bangkok';

  @Prop({ type: QuestAudienceSchema, required: true, default: { kind: 'all' } })
  audience: QuestAudience;

  @Prop({ type: QuestRewardCapsSchema, required: true, default: {} })
  reward_caps: QuestRewardCaps;

  @Prop({ type: Date, required: false })
  task_v2_state_frozen_at?: Date;

  @Prop({ type: Number, required: false, min: 0 })
  task_v2_state_frozen_revision?: number;

  @Prop({
    type: String,
    required: false,
    enum: ['outbox', 'progress', 'award'],
  })
  task_v2_state_frozen_reason?: 'outbox' | 'progress' | 'award';

  @Prop({
    type: String,
    required: false,
    enum: ['pending', 'ready', 'quarantined'],
  })
  legacy_payout_reconciliation_status?: 'pending' | 'ready' | 'quarantined';

  @Prop({ type: Number, required: false, min: 1 })
  legacy_payout_reconciliation_version?: number;

  @Prop({ type: Date, required: false })
  legacy_payout_reconciled_at?: Date;

  /** Immutable legacy eligibility/task/schedule/reward/social economics hash. */
  @Prop({ type: String, required: false, match: /^[a-f0-9]{64}$/ })
  legacy_payout_config_checksum?: string;

  /** Standalone-safe resolution fence; once set legacy economics are frozen. */
  @Prop({ type: String, required: false })
  legacy_payout_resolution_command_key?: string;

  @Prop({ type: String, required: false, match: /^[a-f0-9]{64}$/ })
  legacy_payout_resolution_plan_checksum?: string;

  @Prop({ type: Date, required: false })
  legacy_payout_resolution_started_at?: Date;

  @Prop({ type: Date, required: false })
  legacy_special_point_completed_at?: Date;

  @Prop({ type: Date, required: false })
  legacy_rank_payout_completed_at?: Date;

  @Prop({ required: false, index: true })
  media_command_key?: string;

  @Prop({ required: false, index: true })
  media_attempt_token?: string;

  @Prop({ required: false, index: true })
  qa_marker?: string;

  /**
   * Operator-facing label, e.g. "GGQ August 2026". Admin only — deliberately
   * absent from PUBLIC_QUEST_FIELDS, so it never reaches the customer app.
   * Optional: every quest that existed before this field has no name.
   */
  @Prop({ required: false, trim: true, maxlength: 120 })
  name?: string;

  @Prop({ required: true })
  start_date: Date;

  @Prop({ required: true })
  end_date: Date;

  @Prop({ required: true })
  status: string; // 'open' | 'close' | 'scheduled'

  @Prop({ required: true, default: false })
  reward_status: boolean;

  @Prop({ type: String, required: true, default: 'campaign_end' })
  reward_distribution_mode: QuestRewardDistributionMode;

  @Prop({ required: true, default: 0 })
  reward_distribution_delay_days: number;

  @Prop({ type: Date, required: false, default: null })
  reward_distribution_scheduled_at: Date | null;

  @Prop({ required: false })
  facebook_post: string;

  @Prop({ required: false })
  facebook_page: string;

  @Prop({ required: false })
  line: string;

  @Prop({ required: false })
  banner_en: string;

  @Prop({ required: false })
  banner_th: string;

  @Prop({ required: false })
  sub_banner_en: string;

  @Prop({ required: false })
  sub_banner_th: string;

  // Right-hand sub banner public URLs. Optional and additive: existing quest
  // documents stay valid with no migration, and the customer app hides the
  // right card when these are absent.
  @Prop({ required: false })
  sub_banner_right_en?: string;

  @Prop({ required: false })
  sub_banner_right_th?: string;

  // Quest card public URLs. Optional and additive, like the right sub banner:
  // existing documents stay valid with no migration.
  @Prop({ required: false })
  card_banner_en?: string;

  @Prop({ required: false })
  card_banner_th?: string;

  @Prop({ type: QuestBannerAssetsSchema, required: true, default: {} })
  banner_assets: QuestBannerAssets;

  @Prop({ type: [QuestTaskSchema], default: [] })
  tasks: QuestTask[];

  @Prop({ type: [QuestRewardSchema], default: [] })
  rewards: QuestReward[];

  /**
   * Quest-only ranking policy. This is deliberately separate from reward_model
   * and the Point/wallet ledger so a pending conversion can affect rank without
   * becoming withdrawable cashback.
   */
  @Prop({ type: QuestProvisionalScoringSchema, required: false })
  provisional_scoring?: QuestProvisionalScoring;
}

export const QuestSchema = SchemaFactory.createForClass(Quest);

QuestSchema.index({ revision_request_key: 1 }, { unique: true, sparse: true });
QuestSchema.index({ publish_request_key: 1 }, { unique: true, sparse: true });
QuestSchema.index(
  { revision_of: 1, revision_number: 1 },
  { unique: true, sparse: true },
);
QuestSchema.index({ publication_status: 1, start_date: 1, end_date: 1 });
