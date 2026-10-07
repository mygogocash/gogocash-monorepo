import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type UnmappedRejectionNoteDocument =
  HydratedDocument<UnmappedRejectionNote>;

/**
 * Partner notes that classified as `other` with no exact/keyword/override hit
 * (#3131). HQ maps them via POST /admin/rejection-reasons/map — API only, no UI.
 */
@Schema({
  timestamps: true,
  collection: 'unmapped_rejection_notes',
  autoIndex: false,
})
export class UnmappedRejectionNote {
  @Prop({ type: String, required: true })
  note_key: string;

  @Prop({ type: String, required: true })
  sample_note: string;

  @Prop({ type: Number, required: true, default: 1 })
  hit_count: number;

  @Prop({ type: Date, required: true })
  first_seen_at: Date;

  @Prop({ type: Date, required: true })
  last_seen_at: Date;

  @Prop({ type: Date, required: false })
  mapped_at?: Date;
}

export const UnmappedRejectionNoteSchema = SchemaFactory.createForClass(
  UnmappedRejectionNote,
);

UnmappedRejectionNoteSchema.index({ note_key: 1 }, { unique: true });
UnmappedRejectionNoteSchema.index({ mapped_at: 1, last_seen_at: -1 });
