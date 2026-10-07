import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import {
  CONVERSION_REJECTION_REASON_TYPES,
  type ConversionRejectionReasonType,
} from 'src/common/conversion-rejection-reason';

export type UnmappedRejectionNoteDocument =
  HydratedDocument<UnmappedRejectionNote>;

/**
 * #3131 — partner notes we could not sort into a reason type.
 *
 * One row per normalised note key. Ingest upserts here when
 * `classifyRejectionReason` returns `unmapped: true`. The admin list reads
 * this collection; assigning a type clears `open` and is also written to
 * `rejection_reason_note_maps` so the next ingest uses the override.
 */
@Schema({
  collection: 'unmapped_rejection_notes',
  timestamps: true,
  autoIndex: false,
})
export class UnmappedRejectionNote {
  /** Normalised partner note (`partnerNoteKey`). Unique. */
  @Prop({ type: String, required: true })
  note_key: string;

  /** Latest raw sample (trimmed, not normalised) for the team to read. */
  @Prop({ type: String, required: true })
  sample_note: string;

  @Prop({ type: String, required: true, default: 'involve' })
  source: string;

  @Prop({ type: Number, required: true, default: 1, min: 1 })
  sightings: number;

  @Prop({ type: Date, required: true })
  first_seen_at: Date;

  @Prop({ type: Date, required: true })
  last_seen_at: Date;

  /** Still waiting for a team mapping. */
  @Prop({ type: Boolean, required: true, default: true })
  open: boolean;

  @Prop({
    type: String,
    required: false,
    enum: CONVERSION_REJECTION_REASON_TYPES,
  })
  mapped_type?: ConversionRejectionReasonType;

  @Prop({ type: String, required: false })
  mapped_by?: string;

  @Prop({ type: Date, required: false })
  mapped_at?: Date;

  /** Up to a handful of recent conversion ids for triage (never member ids). */
  @Prop({ type: [Number], required: false, default: [] })
  example_conversion_ids?: number[];
}

export const UnmappedRejectionNoteSchema = SchemaFactory.createForClass(
  UnmappedRejectionNote,
);

UnmappedRejectionNoteSchema.index(
  { note_key: 1 },
  { unique: true, name: 'uniq_unmapped_rejection_note_key' },
);
UnmappedRejectionNoteSchema.index(
  { open: 1, last_seen_at: -1 },
  { name: 'unmapped_rejection_notes_open_recent' },
);
