import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/**
 * #3109 — Bangkok-day counter of tracking taps dropped when the in-flight
 * write queue exceeds {@link TRACKING_TAP_MAX_IN_FLIGHT}. The daily ops email
 * (#2878) reads yesterday's count. Counts only; no member data.
 */
export const TRACKING_TAP_DROP_COUNTS_COLLECTION = 'tracking_tap_drop_counts';

export type TrackingTapDropCountDocument =
  HydratedDocument<TrackingTapDropCount>;

@Schema({
  collection: TRACKING_TAP_DROP_COUNTS_COLLECTION,
  versionKey: false,
})
export class TrackingTapDropCount {
  /** Bangkok calendar day `YYYY-MM-DD`. */
  @Prop({ type: String, required: true })
  day: string;

  @Prop({ type: Number, required: true, min: 0, default: 0 })
  count: number;

  @Prop({ type: Date, required: true })
  updated_at: Date;
}

export const TrackingTapDropCountSchema = SchemaFactory.createForClass(
  TrackingTapDropCount,
);

TrackingTapDropCountSchema.index(
  { day: 1 },
  { name: 'tracking_tap_drop_day_unique_v1', unique: true },
);
