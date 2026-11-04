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
 * while `fetched_at` is younger than the helper's age limit. `source` names
 * the provider that priced the table: the Bank of Thailand daily average
 * (#3097 D7, when switched on) or the free exchangerate-api.com.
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

  /**
   * #3097 — the Bank of Thailand day (YYYY-MM-DD) the table was published
   * for, when BOT priced it; null when exchangerate-api.com did. Absent on a
   * row stored before this field. A conversion priced from this stored table
   * copies it to `ingest_fx_bot_day`.
   */
  @Prop({ type: String, required: false })
  bot_day?: string | null;
}

export const FxRateSnapshotSchema =
  SchemaFactory.createForClass(FxRateSnapshot);
