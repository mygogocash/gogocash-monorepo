import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/**
 * Stored counters for the partner re-read health alert (#3110).
 *
 * One document per partner, keyed by `_id` (`involve`, `optimise`,
 * `accesstrade`). Reads and writes go by `_id` only, which MongoDB always
 * indexes, so this collection needs no index migration. `autoIndex` stays off
 * like every other schema here.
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

  @Prop({ type: String, required: false, enum: ['ok', 'failed'] })
  last_outcome?: 'ok' | 'failed';
}

export const PartnerRereadHealthSchema = SchemaFactory.createForClass(
  PartnerRereadHealthRecord,
);
