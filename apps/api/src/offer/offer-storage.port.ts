/**
 * Storage readiness for the offer module (#6463 Part 7). Three startup
 * routines move here: the landing-rail market backfill and index, the
 * specific-page banner index, and the legacy `offer_id_1` drop.
 *
 * Each method sends the commands the caller sent before the move, then
 * returns only what that caller logged. A store failure throws. The caller
 * still catches it and logs the same warning. Nothing here logs.
 *
 * `MongoOfferStorageAdapter` is the MongoDB side. Every adapter runs
 * `offer-storage.port.contract.ts`.
 */

/** What the landing-rail reporter logs after a successful readiness check. */
export type LandingRailStorageReady = {
  /** `model.db.name`, the database the log line names. */
  dbName: string;
  /**
   * The legacy unique `{ railId: 1 }` index that was dropped, or `null`
   * when none qualified. The reporter logs this name and no other.
   */
  droppedLegacyName: string | null;
};

/** What the specific-page banner reporter logs after a successful check. */
export type SpecificPageBannerStorageReady = {
  dbName: string;
  /**
   * Legacy indexes dropped, in the order the store listed them. Empty when
   * none qualified. The reporter logs each name and no other.
   */
  droppedNames: readonly string[];
};

export abstract class OfferStoragePort {
  /**
   * Backfills an absent, null or empty `market` to `TH`, drops one legacy
   * unique `{ railId: 1 }` index whose name is not `uniq_railid_market`,
   * and creates the unique `{ railId: 1, market: 1 }` index of that name.
   * Safe to call again. Throws when the store refuses any of those commands.
   */
  abstract ensureLandingRailMarketIndex(): Promise<LandingRailStorageReady>;

  /**
   * Drops a legacy unique `{ target: 1 }` index whose name is not
   * `uniq_specific_page_banner_target_market`, and every unique
   * `{ market: 1 }` index, then creates the sparse unique
   * `{ target: 1, market: 1 }` index. Safe to call again. Throws when the
   * store refuses any of those commands.
   */
  abstract ensureSpecificPageBannerMarketIndex(): Promise<SpecificPageBannerStorageReady>;

  /**
   * Drops the index named `offer_id_1` when it is present, and no other
   * index. Answers `true` only when that index was dropped. Answers `false`
   * when the name is absent. Throws when the store cannot list or drop.
   * Never drops by any other name, and never drops every index.
   */
  abstract dropLegacyOfferIndex(): Promise<boolean>;
}
