import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import {
  CONVERSION_REJECTION_REASON_TYPES,
  type ConversionRejectionReasonType,
} from 'src/common/conversion-rejection-reason';

export type RejectionReasonNoteMapDocument =
  HydratedDocument<RejectionReasonNoteMap>;

/**
 * #3131 — team-authored note → reason-type overrides.
 *
 * Loaded at classify time so ops can map an unknown Involve note without a
 * deploy. Built-in `KNOWN_NOTE_TYPES` still win only when no override exists
 * (overrides are checked first in `classifyRejectionReason`).
 */
@Schema({
  collection: 'rejection_reason_note_maps',
  timestamps: true,
  autoIndex: false,
})
export class RejectionReasonNoteMap {
  @Prop({ type: String, required: true })
  note_key: string;

  @Prop({
    type: String,
    required: true,
    enum: CONVERSION_REJECTION_REASON_TYPES,
  })
  type: ConversionRejectionReasonType;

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
  { unique: true, name: 'uniq_rejection_reason_note_map_key' },
);
