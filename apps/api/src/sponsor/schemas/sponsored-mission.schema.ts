import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import {
  SPONSORED_MISSION_STATUSES,
  SPONSOR_PLACEMENTS,
  type SponsoredMissionStatus,
  type SponsorPlacement,
} from '../sponsor.contract';

import { SponsorCampaign } from './sponsor-campaign.schema';

export type SponsoredMissionDocument = HydratedDocument<SponsoredMission>;

export const SPONSORED_MISSION_COLLECTION = 'sponsored_missions';

/**
 * Quest-board sponsored mission creative + CTA (PRD §10.3). Cannot go
 * `live` while the parent campaign slot is unpaid unless
 * `slot_exception_unpaid_live` is set (assertMissionLiveGate).
 *
 * `autoIndex: false` — indexes are created by `migrate:sponsor-indexes`.
 */
@Schema({
  timestamps: true,
  collection: SPONSORED_MISSION_COLLECTION,
  autoIndex: false,
})
export class SponsoredMission {
  @Prop({
    type: Types.ObjectId,
    required: true,
    ref: SponsorCampaign.name,
  })
  campaign_id: Types.ObjectId;

  /** Ecom merchant catalog id when mapped (string, not Involve merchant_id). */
  @Prop({ type: String, required: false, trim: true })
  merchant_id?: string;

  @Prop({ type: String, required: false, trim: true })
  saas_app_id?: string;

  @Prop({ type: String, required: true, trim: true })
  title_th: string;

  @Prop({ type: String, required: false, trim: true })
  title_en?: string;

  @Prop({ type: String, required: false, trim: true })
  description_th?: string;

  @Prop({ type: String, required: true, trim: true })
  cta_label_th: string;

  @Prop({ type: String, required: true, trim: true })
  creative_url: string;

  /** Final merchant / SaaS destination URL (affiliate wrap or saas redirect). */
  @Prop({ type: String, required: true, trim: true })
  destination_url: string;

  /** Must be ≤ parent campaign.multiplier_cap at publish time. */
  @Prop({ type: Number, required: true, min: 0 })
  multiplier: number;

  /**
   * Sponsored badge art must be satisfiable before publish (#2465).
   * Data path defaults true so publish fails closed without badge wiring.
   */
  @Prop({ type: Boolean, required: true, default: true })
  sponsored_badge_required: boolean;

  @Prop({
    type: String,
    required: true,
    enum: [...SPONSOR_PLACEMENTS],
    default: 'quest_board' as SponsorPlacement,
  })
  placement: SponsorPlacement;

  @Prop({
    type: String,
    required: true,
    enum: [...SPONSORED_MISSION_STATUSES],
    default: 'draft' as SponsoredMissionStatus,
  })
  status: SponsoredMissionStatus;
}

export const SponsoredMissionSchema =
  SchemaFactory.createForClass(SponsoredMission);
