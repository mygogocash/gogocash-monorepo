import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const SHOP_ORDERS_WATCH_RUN_COLLECTION = 'shop_orders_watch_runs';

/** The outcome of one run, as the watch returns it. */
export const SHOP_ORDERS_WATCH_RUN_STATUSES = [
  'not_enough_history',
  'taps_unreadable',
  'noop',
  'nothing_judged',
  'dry_run',
  'sent',
  'skipped',
  'failed',
] as const;

/** `dry-run` logs and saves; `apply` also emails. */
export const SHOP_ORDERS_WATCH_RUN_MODES = ['dry-run', 'apply'] as const;

/** flagged: the email's list. near_miss: logged for tuning only. ok: judged and neither. */
export const SHOP_ORDERS_WATCH_VERDICTS = [
  'flagged',
  'near_miss',
  'ok',
] as const;

/** Why the tap read was refused: a missing index, a timeout, or anything else. */
export const SHOP_ORDERS_WATCH_TAP_READ_REASONS = [
  'missing_index',
  'timeout',
  'other',
] as const;

export type ShopOrdersWatchRunStatus =
  (typeof SHOP_ORDERS_WATCH_RUN_STATUSES)[number];
export type ShopOrdersWatchRunMode =
  (typeof SHOP_ORDERS_WATCH_RUN_MODES)[number];
export type ShopOrdersWatchVerdict =
  (typeof SHOP_ORDERS_WATCH_VERDICTS)[number];
export type ShopOrdersWatchTapReadReason =
  (typeof SHOP_ORDERS_WATCH_TAP_READ_REASONS)[number];

/** One judged shop as stored: counts, the scores, and the shop name. No member, link or order number. */
@Schema({ _id: false, versionKey: false })
class ShopOrdersWatchRunShop {
  @Prop({ type: String, required: true })
  source: string;

  @Prop({ type: Number, required: true })
  offer_id: number;

  @Prop({ type: String, required: true })
  shop: string;

  @Prop({
    type: String,
    required: true,
    enum: [...SHOP_ORDERS_WATCH_VERDICTS],
  })
  verdict: ShopOrdersWatchVerdict;

  @Prop({ type: Number, required: true })
  baseline_taps: number;

  @Prop({ type: Number, required: true })
  baseline_orders: number;

  @Prop({ type: Number, required: true })
  recent_taps: number;

  @Prop({ type: Number, required: true })
  recent_orders: number;

  /** Orders expected from the recent taps at the baseline rate, to 2 dp. */
  @Prop({ type: Number, required: true })
  expected: number;

  /** The share of the expected orders that did not arrive, to 2 dp. */
  @Prop({ type: Number, required: true })
  drop: number;

  /** The standard deviations below expected, to 2 dp. */
  @Prop({ type: Number, required: true })
  z: number;
}

const ShopOrdersWatchRunShopSchema = SchemaFactory.createForClass(
  ShopOrdersWatchRunShop,
);

/**
 * #3133 F2: one document per Bangkok day, keyed by the day string as `_id`.
 *
 * A re-run on the same day replaces the record, so the day shows the last
 * run. Counts, outcome and the shop names of the judged programmes only: no
 * member id, link, order number or amount. The run removes records older than
 * 90 days by `_id`, which the built-in `_id` index serves; this collection has
 * no index of its own (`autoIndex` is off) and no migration.
 */
@Schema({
  collection: SHOP_ORDERS_WATCH_RUN_COLLECTION,
  autoIndex: false,
  versionKey: false,
  timestamps: false,
})
export class ShopOrdersWatchRun {
  /** The Bangkok day, `yyyy-mm-dd`. */
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: Date, required: true })
  ran_at: Date;

  @Prop({
    type: String,
    required: true,
    enum: [...SHOP_ORDERS_WATCH_RUN_MODES],
  })
  mode: ShopOrdersWatchRunMode;

  @Prop({
    type: String,
    required: true,
    enum: [...SHOP_ORDERS_WATCH_RUN_STATUSES],
  })
  status: ShopOrdersWatchRunStatus;

  @Prop({
    type: String,
    enum: [...SHOP_ORDERS_WATCH_TAP_READ_REASONS],
  })
  tap_read_reason?: ShopOrdersWatchTapReadReason;

  @Prop({ type: Date, required: true })
  baseline_start: Date;

  @Prop({ type: Date, required: true })
  recent_start: Date;

  @Prop({ type: Date, required: true })
  recent_end: Date;

  /** Programmes the taps and orders reads produced. */
  @Prop({ type: Number, required: true })
  programmes: number;

  /** Programmes with enough taps and orders to judge. */
  @Prop({ type: Number, required: true })
  judged: number;

  @Prop({ type: Number, required: true })
  flagged: number;

  @Prop({ type: Number, required: true })
  near_misses: number;

  /** The first 100 judged shops, flagged first (see the runs service). */
  @Prop({ type: [ShopOrdersWatchRunShopSchema], default: [] })
  shops: ShopOrdersWatchRunShop[];

  /** Judged shops past the 100 kept above. */
  @Prop({ type: Number, required: true })
  shops_left_out: number;
}

export const ShopOrdersWatchRunSchema =
  SchemaFactory.createForClass(ShopOrdersWatchRun);
