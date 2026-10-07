import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/**
 * Persistent counters for partner re-read health alerts (#3110).
 *
 * One document per partner key (e.g. `involve`). Upsert-by-`_id` is race-safe
 * without a unique index. autoIndex stays off: the collection is tiny and the
 * money-path index rollout process does not need a new migration for this.
 */
export const PARTNER_REREAD_HEALTH_COLLECTION = 'partner_reread_health';

export type PartnerRereadHealthDocument =
  HydratedDocument<PartnerRereadHealthRecord>;

@Schema({
  collection: PARTNER_REREAD_HEALTH_COLLECTION,
  autoIndex: false,
  timestamps: true,
})
export class PartnerRereadHealthRecord {
  /** Partner key, e.g. `involve`. */
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: Number, required: true, default: 0 })
  consecutive_failures: number;

  @Prop({ type: Number, required: true, default: 0 })
  consecutive_zero_row_runs: number;

  @Prop({ type: Date, required: false, default: null })
  first_zero_row_at?: Date | null;

  @Prop({
    type: String,
    required: false,
    enum: ['ok', 'failed', 'skipped'],
  })
  last_outcome?: 'ok' | 'failed' | 'skipped';
}

export const PartnerRereadHealthSchema = SchemaFactory.createForClass(
  PartnerRereadHealthRecord,
);
