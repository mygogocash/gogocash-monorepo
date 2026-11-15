import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/**
 * Stored counters for the partner re-read health alert (#3110).
 *
 * One document per partner, keyed by `_id` (`involve`, `optimise`,
 * `accesstrade`, `impact`). Reads and writes go by `_id` only, which MongoDB always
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

  @Prop({ type: String, required: false, enum: ['ok', 'failed', 'skipped'] })
  last_outcome?: 'ok' | 'failed' | 'skipped';

  /** The closed reason of the last failed or skipped run (#3111); null after an ok run. */
  @Prop({ type: String, required: false, default: null })
  last_reason?: string | null;

  /** Impact Actions the last run dropped for a missing currency: a count (#3111). */
  @Prop({ type: Number, required: true, default: 0 })
  dropped_no_currency: number;

  /**
   * #6358 Part 2 A4 (A3 review M1): the orders whose write failed on a
   * recent run of the 12-hour pull, by the partner's id only, with how many
   * runs each failed in (`partner-reread-health.ts`, `foldFailedOrders`).
   * At most 50. Absent on a partner that never had one.
   */
  @Prop({
    type: [
      {
        _id: false,
        conversion_id: { type: String, required: true },
        runs: { type: Number, required: true, min: 1 },
        last_failed_at: { type: Date, required: true },
      },
    ],
    required: false,
    default: undefined,
  })
  failed_orders?: Array<{
    conversion_id: string;
    runs: number;
    last_failed_at: Date;
  }>;
}

export const PartnerRereadHealthSchema = SchemaFactory.createForClass(
  PartnerRereadHealthRecord,
);
