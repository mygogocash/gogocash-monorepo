import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import {
  DEFAULT_SPONSOR_ATTR_WINDOW_DAYS,
  SPONSOR_CAMPAIGN_STATUSES,
  SPONSOR_CPA_TYPES,
  SPONSOR_SKUS,
  type SponsorCampaignStatus,
  type SponsorCpaType,
  type SponsorSku,
} from '../sponsor.contract';

import { SponsorAccount } from './sponsor-account.schema';

export type SponsorCampaignDocument = HydratedDocument<SponsorCampaign>;

export const SPONSOR_CAMPAIGN_COLLECTION = 'sponsor_campaigns';

/**
 * Affiliate networks supported for ecom `/go` mint (Involve-shaped offer
 * tuple). Excludes `manual` — campaigns mint live affiliate tracks only.
 */
export const SPONSOR_CAMPAIGN_AFFILIATE_SOURCES = [
  'involve',
  'optimise',
  'accesstrade',
  'impact',
] as const;
export type SponsorCampaignAffiliateSource =
  (typeof SPONSOR_CAMPAIGN_AFFILIATE_SOURCES)[number];

/**
 * Hybrid slot + CPA campaign terms for one account × quest × calendar month
 * (PRD §10.2). Money fields are integer satang (or basis points for percent).
 *
 * `autoIndex: false` — indexes are created by `migrate:sponsor-indexes`.
 */
@Schema({
  timestamps: true,
  collection: SPONSOR_CAMPAIGN_COLLECTION,
  autoIndex: false,
})
export class SponsorCampaign {
  @Prop({
    type: Types.ObjectId,
    required: true,
    ref: SponsorAccount.name,
  })
  account_id: Types.ObjectId;

  @Prop({ type: String, required: true, trim: true })
  quest_id: string;

  /** Calendar month `YYYY-MM` (Asia/Bangkok billing month). */
  @Prop({
    type: String,
    required: true,
    trim: true,
    match: /^\d{4}-\d{2}$/,
  })
  month: string;

  @Prop({
    type: String,
    required: true,
    enum: [...SPONSOR_SKUS],
    default: 'spark' as SponsorSku,
  })
  sku: SponsorSku;

  /** Private slot fee in satang (1 THB = 100 satang). */
  @Prop({ type: Number, required: true, min: 0 })
  slot_fee_satang: number;

  @Prop({
    type: String,
    required: true,
    enum: [...SPONSOR_CPA_TYPES],
  })
  cpa_type: SponsorCpaType;

  /**
   * Fixed CPA in satang when `cpa_type === 'fixed_thb'`. Service-layer
   * required for fixed; not used for percent_gmv.
   */
  @Prop({ type: Number, required: false, min: 0 })
  cpa_value_satang?: number;

  /**
   * Percent-of-GMV CPA in basis points (100 bps = 1%) when
   * `cpa_type === 'percent_gmv'`.
   */
  @Prop({ type: Number, required: false, min: 0 })
  cpa_percent_bps?: number;

  /** Optional SaaS paid-converted kicker in satang. */
  @Prop({ type: Number, required: false, min: 0 })
  paid_converted_kicker_satang?: number;

  @Prop({
    type: Number,
    required: true,
    min: 1,
    default: DEFAULT_SPONSOR_ATTR_WINDOW_DAYS,
  })
  attr_window_days: number;

  /** Safety cap on mission multiplier (≤ this value). */
  @Prop({ type: Number, required: true, min: 0 })
  multiplier_cap: number;

  /** SaaS activation definition text; required for saas partners at accept. */
  @Prop({ type: String, required: false, trim: true })
  activated_definition?: string;

  /** Kong margin worksheet URL — required before campaign accept. */
  @Prop({ type: String, required: true, trim: true })
  margin_worksheet_url: string;

  @Prop({
    type: String,
    required: true,
    enum: [...SPONSOR_CAMPAIGN_STATUSES],
    default: 'draft' as SponsorCampaignStatus,
  })
  status: SponsorCampaignStatus;

  /**
   * Kunanon/Wut-only exception: allow mission live while slot unpaid.
   * Default false — unpaid slot blocks live (PRD live gate).
   */
  @Prop({ type: Boolean, required: true, default: false })
  slot_exception_unpaid_live: boolean;

  /**
   * Ecom mint tuple for `/go` → affiliate wrap. Destination URL lives on the
   * mission; mint needs network + offer ids to call the existing Shop Now path.
   */
  @Prop({
    type: String,
    required: false,
    enum: [...SPONSOR_CAMPAIGN_AFFILIATE_SOURCES],
  })
  source?: SponsorCampaignAffiliateSource;

  @Prop({ type: Number, required: false })
  offer_id?: number;

  @Prop({ type: Number, required: false })
  merchant_id?: number;

  @Prop({ type: String, required: false, trim: true })
  deeplink?: string;
}

export const SponsorCampaignSchema =
  SchemaFactory.createForClass(SponsorCampaign);
