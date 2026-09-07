import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import {
  SPONSOR_LINK_DESTINATION_KINDS,
  type SponsorLinkDestinationKind,
} from '../sponsor.contract';

import { SponsoredMission } from './sponsored-mission.schema';

export type SponsorLinkDocument = HydratedDocument<SponsorLink>;

export const SPONSOR_LINK_COLLECTION = 'sponsor_links';

/**
 * Tracked `/go/{code}` link for a sponsored mission (PRD §10.4).
 * Unique `code` is the money-path pin for click → affiliate 302.
 *
 * `autoIndex: false` — `uniq_sponsor_link_code` via `migrate:sponsor-indexes`.
 */
@Schema({
  timestamps: true,
  collection: SPONSOR_LINK_COLLECTION,
  autoIndex: false,
})
export class SponsorLink {
  @Prop({
    type: Types.ObjectId,
    required: true,
    ref: SponsoredMission.name,
  })
  mission_id: Types.ObjectId;

  /** Public path segment for `GET /go/{code}`. */
  @Prop({ type: String, required: true, trim: true })
  code: string;

  @Prop({
    type: String,
    required: true,
    enum: [...SPONSOR_LINK_DESTINATION_KINDS],
  })
  destination_kind: SponsorLinkDestinationKind;

  /** Ecom network label for Tee subID mapping (e.g. involve). */
  @Prop({ type: String, required: false, trim: true })
  affiliate_network?: string;

  /** Snapshot of contracted subID mapping at mint time. */
  @Prop({ type: MongooseSchema.Types.Mixed, required: false })
  subid_map_json?: Record<string, unknown>;

  @Prop({ type: Boolean, required: true, default: true })
  is_active: boolean;
}

export const SponsorLinkSchema = SchemaFactory.createForClass(SponsorLink);

SponsorLinkSchema.index(
  { code: 1 },
  { unique: true, name: 'uniq_sponsor_link_code' },
);
