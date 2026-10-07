import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type FxRateSnapshotDocument = HydratedDocument<FxRateSnapshot>;

/**
 * #3097 — last-good FX table for one ISO base currency.
 *
 * `_id` is the uppercase base (e.g. `EUR`, `USD`). Survives deploys so a cold
 * in-memory cache can still price non-THB/USD conversions when
 * `api.exchangerate-api.com` is unreachable. Not a vendor contract — it only
 * persists whatever the free upstream last returned.
 */
@Schema({ collection: 'fx_rate_snapshots', versionKey: false })
export class FxRateSnapshot {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: Object, required: true })
  rates: Record<string, number>;

  @Prop({ type: Date, required: true })
  fetched_at: Date;

  @Prop({ type: String, required: true })
  source: string;
}

export const FxRateSnapshotSchema =
  SchemaFactory.createForClass(FxRateSnapshot);
