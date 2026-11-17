import type {
  ShopOrdersWatchRunMode,
  ShopOrdersWatchRunStatus,
  ShopOrdersWatchTapReadReason,
  ShopOrdersWatchVerdict,
} from './schemas/shop-orders-watch-run.schema';

/**
 * Shop-orders watch runs, as a port of the data-access layer (#6401 Part 5).
 * `ShopOrdersWatchRunsService` saves and reads a Bangkok day through it.
 * `MongoShopOrdersWatchRunsAdapter` is the MongoDB side, and every adapter
 * runs `shop-orders-watch-runs.port.contract.ts`.
 *
 * `replaceDay` and `deleteOlderThan` are separate writes, so each one can
 * fail on its own. The list cap of 30 and the 3000 ms read limit live in
 * the adapter, as literals, not as arguments. The shop cap of 100 and the
 * 90-day cutoff stay in the service. A store failure throws. The service
 * is what swallows it.
 */

/** One judged shop, as the service stores it. */
export type ShopOrdersWatchRunShopWrite = {
  source: string;
  offer_id: number;
  shop: string;
  verdict: ShopOrdersWatchVerdict;
  baseline_taps: number;
  baseline_orders: number;
  recent_taps: number;
  recent_orders: number;
  expected: number;
  drop: number;
  z: number;
};

/** The whole day record `replaceDay` writes. `_id` is the Bangkok day. */
export type ShopOrdersWatchRunWrite = {
  _id: string;
  ran_at: Date;
  mode: ShopOrdersWatchRunMode;
  status: ShopOrdersWatchRunStatus;
  tap_read_reason?: ShopOrdersWatchTapReadReason;
  baseline_start: Date;
  recent_start: Date;
  recent_end: Date;
  programmes: number;
  judged: number;
  flagged: number;
  near_misses: number;
  shops: ShopOrdersWatchRunShopWrite[];
  shops_left_out: number;
};

export abstract class ShopOrdersWatchRunsPort {
  /**
   * Replaces the day whose id is `doc._id`, or inserts it. Other days stay,
   * including days older than retention. Throws when the store refuses.
   */
  abstract replaceDay(doc: ShopOrdersWatchRunWrite): Promise<void>;

  /**
   * Deletes days whose id is strictly older than `beforeDay`. The cutoff
   * day stays. Throws when the store refuses. Does not replace a day.
   */
  abstract deleteOlderThan(beforeDay: string): Promise<void>;

  /**
   * The newest 30 days, without their shops, `_id` descending. Throws when
   * the store cannot be read or the read passes its time limit, and does
   * not answer an empty list for that.
   */
  abstract listNewest(): Promise<Array<Record<string, unknown>>>;

  /**
   * One day in full, or `null` when that day is not stored. Throws when the
   * store cannot be read or the read passes its time limit, and does not
   * answer `null` for that.
   */
  abstract findDay(day: string): Promise<Record<string, unknown> | null>;
}
