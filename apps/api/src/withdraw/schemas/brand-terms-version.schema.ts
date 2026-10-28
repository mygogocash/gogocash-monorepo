import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Types } from 'mongoose';

import {
  BRAND_TERMS_SCOPES,
  type BrandTermsScope,
  type FeeStructureTerms,
  type OfferTerms,
} from '../brand-terms-versions';

/**
 * #3106 — one admin save that moved a money term (see
 * `brand-terms-versions.ts`). Append-only: written once by
 * `AdminService.updateFeeRate` or the brand save, never updated or deleted.
 *
 * autoIndex stays on, as for `brand_groupings`: this is a new, empty
 * collection, so the index builds at once and every stamp read uses it.
 */
@Schema({
  collection: 'brand_terms_versions',
  timestamps: { createdAt: 'recorded_at', updatedAt: false },
})
export class BrandTermsVersion {
  @Prop({ type: String, required: true, enum: BRAND_TERMS_SCOPES })
  scope: BrandTermsScope;

  /** When the change took effect: the save time in this slice. */
  @Prop({ type: Date, required: true })
  effective_from: Date;

  /** The values the save replaced. */
  @Prop({ type: Object, required: true })
  before: FeeStructureTerms | OfferTerms;

  /** The values the save set. */
  @Prop({ type: Object, required: true })
  after: FeeStructureTerms | OfferTerms;

  @Prop({ type: String, default: null })
  actor_id: string | null;

  @Prop({ type: String, default: null })
  actor_label: string | null;

  @Prop({ type: String, default: null })
  actor_role: string | null;

  /** `fee_structure` only: the Fee Structure document saved. */
  @Prop({ type: String, required: false })
  fee_rate_id?: string;

  /** `offer` only: the offer document saved. */
  @Prop({ type: Types.ObjectId, required: false })
  offer_ref?: Types.ObjectId;

  /** `offer` only: the wallet join key, `source ?? 'involve'`. */
  @Prop({ type: String, required: false })
  offer_source?: string;

  /** `offer` only: the wallet join key; null when the offer id is not a number. */
  @Prop({ type: Number, required: false })
  offer_id?: number | null;
}

export const BrandTermsVersionSchema =
  SchemaFactory.createForClass(BrandTermsVersion);

// The stamp's read: the first version of one scope (and brand) after a time.
BrandTermsVersionSchema.index({
  scope: 1,
  offer_source: 1,
  offer_id: 1,
  effective_from: 1,
});
