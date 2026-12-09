/**
 * The market-availability port of the data-access layer (Neon move, #6396
 * Part 3). `MarketAvailabilityService` reads and writes the one row per
 * market only through it. Since Part 9 it also reads, through this port,
 * the two documents its readiness report needs from other modules: the
 * withdraw fee document and the legal documents that name a market. Those
 * modules still own and write them; this port only reads.
 *
 * No method runs in a transaction. A market write is one document upsert,
 * which the server already applies atomically.
 *
 * Rows come back as stored. The service decides what an absent flag means.
 */

/** One stored market row, read lean (no document methods). */
export type StoredMarketAvailabilityRow = {
  market?: unknown;
  launched?: unknown;
  withdrawals_enabled?: unknown;
  hold_reason?: unknown;
  updated_at?: unknown;
  updated_by?: unknown;
};

/**
 * The `$set` document `MarketAvailabilityService` builds for one market.
 * Only the flags the request named are present, so a partial edit does not
 * reset the flag it left out. Key order is the service's.
 */
export type MarketAvailabilitySet = {
  market: string;
  updated_at: Date;
  updated_by: string;
  launched?: boolean;
  withdrawals_enabled?: boolean;
  hold_reason?: string;
};

/**
 * The withdraw fee document as stored (the withdraw module's `feerates`),
 * read lean. The service reads it as `WithdrawFeeRateLike`.
 */
export type StoredFeeRate = Record<string, unknown>;

/** A legal document that names a market: only its `market`, as stored. */
export type StoredLegalDocumentMarket = { market?: unknown };

export abstract class MarketAvailabilityPort {
  /**
   * Every stored row, in the store's own order, with no filter and no
   * projection. A store failure throws: an empty answer would look like
   * "no opinion recorded", and that is not the same as "the store is down".
   */
  abstract readRows(): Promise<StoredMarketAvailabilityRow[]>;

  /**
   * Upserts the one row whose market is `market`, setting exactly `set`.
   * A second call for the same market updates that row. A store failure
   * throws.
   */
  abstract writeRow(market: string, set: MarketAvailabilitySet): Promise<void>;

  /**
   * The first withdraw fee document in the store's own order, or null when
   * there is none, whole and as stored. A store failure throws: readiness
   * must not report a market as missing a fee rule because the read failed.
   */
  abstract readFeeRate(): Promise<StoredFeeRate | null>;

  /**
   * One entry per legal document whose `market` is set (neither missing nor
   * null), carrying only that `market` as stored: no folding of case or
   * padding, which the service does. In the store's own order. A store
   * failure throws.
   */
  abstract readLegalDocumentMarkets(): Promise<StoredLegalDocumentMarket[]>;
}
