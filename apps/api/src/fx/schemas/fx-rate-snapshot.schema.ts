import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type FxRateSnapshotDocument = HydratedDocument<FxRateSnapshot>;

/**
 * #3097 — last-good FX table for one ISO base currency.
 *
 * `_id` is the uppercase base (e.g. `EUR`, `USD`). Survives deploys so a cold
 * in-memory cache can still price non-THB/USD conversions when
 * `api.exchangerate-api.com` is unreachable. `source` names the provider that
 * filled the row; optional `period` is the BOT published day when that
 * provider is the Bank of Thailand daily average.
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

  /**
   * BOT published calendar day actually used (weekends/holidays fall back to
   * the latest prior row in the lookback window). Absent for the free-source
   * fallback and for snapshots written before this field existed.
   */
  @Prop({ type: String, required: false })
  period?: string;
}

export const FxRateSnapshotSchema =
  SchemaFactory.createForClass(FxRateSnapshot);
