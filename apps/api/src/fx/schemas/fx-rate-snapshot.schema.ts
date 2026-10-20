import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type FxRateSnapshotDocument = HydratedDocument<FxRateSnapshot>;

/**
 * #3097 — the last good FX table for one ISO base currency.
 *
 * `_id` is the uppercase base (e.g. `PHP`, `USD`), so there is one row per base
 * and the built-in `_id` index is the only index: no secondary index, nothing
 * to migrate. The row survives deploys so a restarted server can still price
 * non-THB/USD conversions while the free upstream is unreachable — but only
 * while `fetched_at` is younger than the helper's age limit. It persists
 * whatever the free upstream last returned; it is not a contracted rate.
 */
@Schema({ collection: 'fx_rate_snapshots', versionKey: false })
export class FxRateSnapshot {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: Object, required: true })
  rates: Record<string, number>;

  /** When OUR server fetched the table, not the upstream's publication time. */
  @Prop({ type: Date, required: true })
  fetched_at: Date;

  @Prop({ type: String, required: true })
  source: string;
}

export const FxRateSnapshotSchema =
  SchemaFactory.createForClass(FxRateSnapshot);
