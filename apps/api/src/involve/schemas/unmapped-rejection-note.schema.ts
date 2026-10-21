import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import {
  CONVERSION_REJECTION_REASON_TYPES,
  type ConversionRejectionReasonType,
} from 'src/common/conversion-rejection-reason';

/**
 * #3131 — partner notes on rejected orders that we could not sort into a type.
 *
 * One row per note key. Ingest upserts here when `classifyRejectionReason`
 * returns `unmapped: true`. The HQ admin list reads the open rows; saving a
 * type for a note closes its row and writes the mapping to
 * `rejection_reason_note_maps`, so the next ingest of that note is typed.
 *
 * Admin only: the sample note is the partner's own text and never reaches a
 * member. Conversion ids are kept for triage; member ids never are.
 *
 * `autoIndex: false`, the repo rule. Indexes are created by
 * `npm run migrate:rejection-reason-indexes`.
 */
export const UNMAPPED_REJECTION_NOTE_COLLECTION = 'unmapped_rejection_notes';
export const UNMAPPED_REJECTION_NOTE_KEY_INDEX =
  'uniq_unmapped_rejection_note_key';
export const UNMAPPED_REJECTION_NOTE_OPEN_INDEX =
  'unmapped_rejection_notes_open_recent';

export type UnmappedRejectionNoteDocument =
  HydratedDocument<UnmappedRejectionNote>;

@Schema({
  collection: UNMAPPED_REJECTION_NOTE_COLLECTION,
  timestamps: true,
  autoIndex: false,
})
export class UnmappedRejectionNote {
  /** `partnerNoteKey` of the note. Unique. */
  @Prop({ type: String, required: true })
  note_key: string;

  /** The latest note as the partner sent it (trimmed), for the team to read. */
  @Prop({ type: String, required: true })
  sample_note: string;

  @Prop({ type: String, required: true, default: 'involve' })
  source: string;

  /**
   * Rejected orders seen with this note. A re-read of an order still among
   * `example_conversion_ids` is not counted again.
   */
  @Prop({ type: Number, required: true, default: 0, min: 0 })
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

  /** The few most recent conversion ids carrying this note. */
  @Prop({ type: [Number], required: false, default: [] })
  example_conversion_ids?: number[];
}

export const UnmappedRejectionNoteSchema = SchemaFactory.createForClass(
  UnmappedRejectionNote,
);

UnmappedRejectionNoteSchema.index(
  { note_key: 1 },
  { unique: true, name: UNMAPPED_REJECTION_NOTE_KEY_INDEX },
);
UnmappedRejectionNoteSchema.index(
  { open: 1, last_seen_at: -1 },
  { name: UNMAPPED_REJECTION_NOTE_OPEN_INDEX },
);
