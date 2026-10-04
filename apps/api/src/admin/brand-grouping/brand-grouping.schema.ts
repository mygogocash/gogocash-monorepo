import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';

import type { CategoryMediaAsset } from 'src/offer/schemas/category.schema';

export type BrandGroupingStatus = 'applied' | 'undone';

export type BrandGroupingActor = { id: string; label: string };

export type BrandGroupingLink = {
  offer_id: Types.ObjectId;
  /** The link's brand before grouping; null when it had none. */
  before_brand_id: Types.ObjectId | null;
};

/** Brand fields grouping may write, exactly as they were or became. */
export type BrandGroupingBrandSnapshot = {
  brand_name?: string;
  brand_slug?: string;
  logo?: string | null;
  logo_asset?: CategoryMediaAsset | null;
  banner?: string | null;
  banner_asset?: CategoryMediaAsset | null;
};

export type BrandGroupingUndoResult = {
  /** Links put back to their old brand. */
  reverted: string[];
  /**
   * Links not put back: they had moved since grouping and were left alone,
   * or are in `source_deleted`.
   */
  skipped: string[];
  /**
   * The links in `skipped` that stayed in the grouped brand because the
   * brand they came from was deleted. Absent from undos before #2875 slice B
   * hardening.
   */
  source_deleted?: string[];
  /** The brand grouping created was removed (it had no links left). */
  brand_removed: boolean;
  /** The brand's logo and cover were put back. */
  media_restored: boolean;
  /** Why the brand or its media stayed, in words. */
  notes: string[];
};

/**
 * One grouping of links into a Brand (#2875): who did it, when, exactly what
 * changed (before and after), and whether it was undone. It is the undo
 * record and the audit trail at once, written in the same unit as the change.
 *
 * autoIndex stays on: this is a new, empty collection and the unique
 * `request_id` index is what makes a repeated Apply a no-op.
 */
@Schema({ timestamps: true, collection: 'brand_groupings' })
export class BrandGrouping {
  /** Client-generated id of the Apply; a repeat returns this record. */
  @Prop({ required: true, trim: true })
  request_id!: string;

  /** Hash of the Apply request, so a reused id with other links is refused. */
  @Prop({ required: true })
  payload_hash!: string;

  @Prop({ required: true, trim: true })
  country!: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Brand', required: true })
  brand_id!: Types.ObjectId;

  /** Grouping created the brand, so Undo may remove it again. */
  @Prop({ required: true })
  brand_created!: boolean;

  @Prop({
    type: [
      {
        _id: false,
        offer_id: {
          type: MongooseSchema.Types.ObjectId,
          ref: 'Offer',
          required: true,
        },
        before_brand_id: {
          type: MongooseSchema.Types.ObjectId,
          ref: 'Brand',
          default: null,
        },
      },
    ],
    required: true,
  })
  links!: BrandGroupingLink[];

  /** Brand fields before grouping; null when grouping created the brand. */
  @Prop({ type: MongooseSchema.Types.Mixed, default: null })
  brand_before!: BrandGroupingBrandSnapshot | null;

  @Prop({ type: MongooseSchema.Types.Mixed, required: true })
  brand_after!: BrandGroupingBrandSnapshot;

  @Prop({ type: String, enum: ['applied', 'undone'], default: 'applied' })
  status!: BrandGroupingStatus;

  @Prop({ type: { _id: false, id: String, label: String }, required: true })
  applied_by!: BrandGroupingActor;

  @Prop({ type: Date, required: true })
  applied_at!: Date;

  @Prop({ type: { _id: false, id: String, label: String }, default: null })
  undone_by?: BrandGroupingActor | null;

  @Prop({ type: Date, default: null })
  undone_at?: Date | null;

  @Prop({ type: MongooseSchema.Types.Mixed, default: null })
  undo_result?: BrandGroupingUndoResult | null;
}

export const BrandGroupingSchema = SchemaFactory.createForClass(BrandGrouping);

BrandGroupingSchema.index({ request_id: 1 }, { unique: true });
BrandGroupingSchema.index({ country: 1, applied_at: -1 });
BrandGroupingSchema.index({ brand_id: 1, applied_at: -1 });
