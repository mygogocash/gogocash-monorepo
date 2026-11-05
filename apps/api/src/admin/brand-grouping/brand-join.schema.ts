import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';
import type {
  AdminV2BrandJoinStatus,
  AdminV2BrandMatchPartner,
} from '@gogocash/contracts';

import type { BrandGroupingActor } from './brand-grouping.schema';

/**
 * The program fields a join reads before it writes, exactly as they were.
 * The join writes only `brand_id` (none to the picked brand); `status` and
 * `disabled` are kept so Undo can tell the program went live or changed
 * since, and refuse instead of leaving a live program with no brand.
 */
export type BrandJoinProgramBefore = {
  brand_id: null;
  status: string | null;
  disabled: boolean | null;
};

/**
 * One join of a partner link (our synced program row) into a brand, for
 * every country the link works in (#5486 slice C): who did it, when, what
 * changed, and whether it was undone. Like a brand grouping record it is the
 * undo record and the audit trail at once, written in the same unit as the
 * change.
 *
 * Its own collection, not `brand_groupings`: a grouping record is one market
 * and its Undo moves links back and reports what it skipped, while a join
 * covers every country of one link and its Undo refuses when the link
 * changed since.
 *
 * autoIndex stays on: this is a new, empty collection and the unique
 * `request_id` index is what makes a repeated join a no-op (as
 * `brand_groupings`).
 */
@Schema({ timestamps: true, collection: 'brand_joins' })
export class BrandJoin {
  /** Client-made id of the join; a repeat returns this record. */
  @Prop({ required: true, trim: true })
  request_id!: string;

  /** Hash of the join request, so a reused id with other picks is refused. */
  @Prop({ required: true })
  payload_hash!: string;

  @Prop({ type: String, required: true })
  partner!: AdminV2BrandMatchPartner;

  /** The partner's campaign id, as Find returned it (digits). */
  @Prop({ required: true })
  campaign_id!: string;

  /** Our program row that joined. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Offer', required: true })
  program_id!: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Brand', required: true })
  brand_id!: Types.ObjectId;

  /** The brand's name when the link joined it. */
  @Prop({ required: true })
  brand_name!: string;

  /** The countries the link joined the brand in, ISO-2, in tab order. */
  @Prop({ type: [String], required: true })
  countries!: string[];

  @Prop({ type: MongooseSchema.Types.Mixed, required: true })
  program_before!: BrandJoinProgramBefore;

  @Prop({ type: String, enum: ['joined', 'undone'], default: 'joined' })
  status!: AdminV2BrandJoinStatus;

  @Prop({ type: { _id: false, id: String, label: String }, required: true })
  joined_by!: BrandGroupingActor;

  @Prop({ type: Date, required: true })
  joined_at!: Date;

  @Prop({ type: { _id: false, id: String, label: String }, default: null })
  undone_by?: BrandGroupingActor | null;

  @Prop({ type: Date, default: null })
  undone_at?: Date | null;
}

export const BrandJoinSchema = SchemaFactory.createForClass(BrandJoin);

BrandJoinSchema.index({ request_id: 1 }, { unique: true });
BrandJoinSchema.index({ program_id: 1, joined_at: -1 });
BrandJoinSchema.index({ brand_id: 1, joined_at: -1 });
