import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import {
  REJECTION_REASON_TYPES,
  type RejectionReasonType,
} from '../rejection-reason.types';

export type RejectionReasonNoteMapDocument =
  HydratedDocument<RejectionReasonNoteMap>;

/**
 * HQ override: normalised partner note → reason type (#3131).
 */
@Schema({
  timestamps: true,
  collection: 'rejection_reason_note_maps',
  autoIndex: false,
})
export class RejectionReasonNoteMap {
  @Prop({ type: String, required: true })
  note_key: string;

  @Prop({ type: String, required: true })
  sample_note: string;

  @Prop({
    type: String,
    required: true,
    enum: [...REJECTION_REASON_TYPES],
  })
  reason_type: RejectionReasonType;

  @Prop({ type: String, required: false })
  mapped_by?: string;

  @Prop({ type: Date, required: true })
  mapped_at: Date;
}

export const RejectionReasonNoteMapSchema = SchemaFactory.createForClass(
  RejectionReasonNoteMap,
);

RejectionReasonNoteMapSchema.index({ note_key: 1 }, { unique: true });
