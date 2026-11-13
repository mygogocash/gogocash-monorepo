import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import {
  ATTRIBUTION_EVENT_TYPES,
  type AttributionEventType,
} from '../sponsor.contract';

import { SponsorCampaign } from './sponsor-campaign.schema';
import { SponsorLink } from './sponsor-link.schema';
import { SponsoredMission } from './sponsored-mission.schema';

export type AttributionEventDocument = HydratedDocument<AttributionEvent>;

export const ATTRIBUTION_EVENT_COLLECTION = 'attribution_events';

/**
 * Click / track / confirm / reject (+ SaaS vocabulary reserved) attribution
 * row (PRD §10.5). Ecom billable only on `confirm` with click join in window.
 *
 * `autoIndex: false` — unique confirm + scan indexes via migrate:sponsor-indexes.
 */
@Schema({
  timestamps: true,
  collection: ATTRIBUTION_EVENT_COLLECTION,
  autoIndex: false,
})
export class AttributionEvent {
  /** Present for clicks; webhook may join via click_id only. */
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    required: false,
    ref: SponsorLink.name,
  })
  link_id?: Types.ObjectId;

  @Prop({
    type: String,
    required: true,
    enum: [...ATTRIBUTION_EVENT_TYPES],
  })
  type: AttributionEventType;

  @Prop({ type: String, required: true, trim: true })
  quest_id: string;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    required: true,
    ref: SponsoredMission.name,
  })
  mission_id: Types.ObjectId;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    required: true,
    ref: SponsorCampaign.name,
  })
  sponsor_campaign_id: Types.ObjectId;

  @Prop({ type: String, required: false, trim: true })
  click_id?: string;

  @Prop({ type: String, required: false, trim: true })
  conversion_id?: string;

  @Prop({ type: Number, required: false, min: 0 })
  gmv_satang?: number;

  @Prop({ type: String, required: false, trim: true })
  idempotency_key?: string;

  /** Internal user id string — never on partner-facing CSV. */
  @Prop({ type: String, required: false, trim: true })
  user_id_internal?: string;

  /** Anon hash ref — omit from partner CSV. */
  @Prop({ type: String, required: false, trim: true })
  user_ref?: string;

  @Prop({ type: Boolean, required: false })
  signature_valid?: boolean;

  @Prop({ type: Boolean, required: true, default: false })
  billable: boolean;

  @Prop({ type: String, required: false, trim: true })
  billable_reason?: string;

  @Prop({ type: Date, required: true })
  occurred_at: Date;

  @Prop({ type: Date, required: true })
  received_at: Date;

  @Prop({ type: MongooseSchema.Types.Mixed, required: false })
  meta_json?: Record<string, unknown>;

  /** Sandbox rows never billable in prod CSV. */
  @Prop({ type: Boolean, required: true, default: false })
  sandbox: boolean;
}

export const AttributionEventSchema =
  SchemaFactory.createForClass(AttributionEvent);

// One billable confirm row per conversion_id (ecom idempotency).
AttributionEventSchema.index(
  { conversion_id: 1 },
  {
    unique: true,
    name: 'uniq_attribution_conversion_confirm',
    partialFilterExpression: {
      type: 'confirm',
      conversion_id: { $type: 'string' },
    },
  },
);

AttributionEventSchema.index(
  { click_id: 1 },
  { name: 'attribution_click_id_1' },
);

AttributionEventSchema.index(
  { user_id_internal: 1, mission_id: 1, occurred_at: -1 },
  { name: 'attribution_user_mission_occurred' },
);

// One SaaS partner-event row per idempotency_key (OpenQuok / MVP-S #2467).
AttributionEventSchema.index(
  { idempotency_key: 1 },
  {
    unique: true,
    name: 'uniq_attribution_saas_idempotency',
    partialFilterExpression: {
      type: { $in: ['trial_started', 'activated', 'paid_converted'] },
      idempotency_key: { $type: 'string' },
    },
  },
);
