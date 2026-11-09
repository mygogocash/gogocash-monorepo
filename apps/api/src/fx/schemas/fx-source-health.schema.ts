import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/**
 * #3097 (D7 follow-up) — an FX source that is failing right now.
 *
 * `_id` names what is failing. The Bank of Thailand row is the source string
 * stored on rate snapshots (`BOT_FX_SOURCE`). Since #5862 (#5869 review R7),
 * a currency whose exchangerate-api.com rates are refused as implausible has a
 * row of its own, `fallback-fx-refused:<CODE>` (`fallbackFxRefusalHealthId`),
 * listing the refused pairs in `refused_pairs`. A row exists only while it is
 * failing: a failure keeps the earliest `failing_since` while the previous
 * failure (`last_failed_at`) is within the gap, and starts a new count after a
 * longer silence; the next answer deletes the row (for a currency, once every
 * listed pair has been accepted again). Upsert by `_id` is race-safe without a
 * secondary index or a migration, and the API and the worker share the row, so
 * a deploy does not restart the count. No member data, no rates, no key.
 */
@Schema({
  collection: 'fx_source_health',
  versionKey: false,
  timestamps: true,
})
export class FxSourceHealth {
  @Prop({ type: String, required: true })
  _id: string;

  /** The first failure of the current outage, by the clock of the server that saw it. */
  @Prop({ type: Date, required: true })
  failing_since: Date;

  /** The latest failure of the current outage, by the same clock. Only moves forward. */
  @Prop({ type: Date, required: true })
  last_failed_at: Date;

  /**
   * A refused fallback currency's row only: the table entries refused because
   * of it in this episode, as `<BASE>:<CODE>` (e.g. `USD:VND`). Currency codes
   * only, never a rate.
   */
  @Prop({ type: [String], required: false, default: undefined })
  refused_pairs?: string[];
}

export const FxSourceHealthSchema =
  SchemaFactory.createForClass(FxSourceHealth);
