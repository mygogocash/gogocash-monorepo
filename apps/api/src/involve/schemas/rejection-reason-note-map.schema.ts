import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import {
  CONVERSION_REJECTION_REASON_TYPES,
  type ConversionRejectionReasonType,
} from 'src/common/conversion-rejection-reason';

/**
 * #3131 — the team's own note-to-type mappings.
 *
 * Read when a rejected order is ingested, so the team can type a note the
 * built-in rules do not know without a deploy. A mapping here wins over the
 * built-in rules (`classifyRejectionReason` checks overrides first). It types
 * orders ingested after it is saved; already-stored orders keep their type
 * until `backfill:rejection-reason-types` re-types them.
 *
 * `autoIndex: false`, the repo rule. The unique note index is created by
 * `npm run migrate:rejection-reason-indexes`.
 */
export const REJECTION_REASON_NOTE_MAP_COLLECTION =
  'rejection_reason_note_maps';
export const REJECTION_REASON_NOTE_MAP_KEY_INDEX =
  'uniq_rejection_reason_note_map_key';

export type RejectionReasonNoteMapDocument =
  HydratedDocument<RejectionReasonNoteMap>;

@Schema({
  collection: REJECTION_REASON_NOTE_MAP_COLLECTION,
  timestamps: true,
  autoIndex: false,
})
export class RejectionReasonNoteMap {
  /** `partnerNoteKey` of the note. Unique. */
  @Prop({ type: String, required: true })
  note_key: string;

  @Prop({
    type: String,
    required: true,
    enum: CONVERSION_REJECTION_REASON_TYPES,
  })
  type: ConversionRejectionReasonType;

  /** Admin id of the person who saved the mapping. */
  @Prop({ type: String, required: true })
  mapped_by: string;

  @Prop({ type: Date, required: true })
  mapped_at: Date;
}

export const RejectionReasonNoteMapSchema = SchemaFactory.createForClass(
  RejectionReasonNoteMap,
);

RejectionReasonNoteMapSchema.index(
  { note_key: 1 },
  { unique: true, name: REJECTION_REASON_NOTE_MAP_KEY_INDEX },
);
