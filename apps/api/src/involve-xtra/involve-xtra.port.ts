/**
 * Involve Xtra's port of the data-access layer (#6398 Part 8). Explore
 * serving reads and commission-xtra sync writes go through it.
 * `MongoInvolveXtraAdapter` is the MongoDB side; every adapter runs the shared
 * contract in `involve-xtra.port.contract.ts`.
 *
 * Involve HTTP and analytics stay in their services. Every read and write
 * rejects on store failure. `readSystemFeePercent` answers `undefined` when
 * FeeRate is absent or the row lacks `system`, and still rejects on a failed
 * store read.
 */
export abstract class InvolveXtraPort {
  /**
   * Fee Structure's `system` percent, or `undefined` when FeeRate is absent or
   * the row lacks `system`; rejects on store failure.
   */
  abstract readSystemFeePercent(): Promise<number | undefined>;

  /** Count shops matching `filter`. */
  abstract countShops(filter: Record<string, unknown>): Promise<number>;

  /**
   * Read matching shops as plain objects with only `projection` fields (plus
   * `_id` unless excluded). Orders by `sort` with `null` and missing values
   * comparing equal and sorting lowest (last on `-1`, first on `1`), ties
   * broken by later keys in `sort`. Skips `skip` rows when defined (omits skip
   * when `undefined`, e.g. coverage lookup), and returns at most `limit` rows.
   */
  abstract findShops(
    filter: Record<string, unknown>,
    projection: string,
    sort: Record<string, 1 | -1>,
    skip: number | undefined,
    limit: number,
  ): Promise<Record<string, unknown>[]>;

  /**
   * Read all matching shops without paging or ordering, returning plain objects
   * with only `projection` fields (plus `_id` unless excluded).
   */
  abstract findShopsUnpaged(
    filter: Record<string, unknown>,
    projection: string,
  ): Promise<Record<string, unknown>[]>;

  /** Count campaigns matching `filter`. */
  abstract countCampaigns(filter: Record<string, unknown>): Promise<number>;

  /**
   * Read matching campaigns as plain objects with only `projection` fields
   * (plus `_id` unless excluded). Orders by `sort` with `null` and missing
   * values comparing equal and sorting lowest, skips `skip` rows, and returns
   * at most `limit` rows.
   */
  abstract findCampaigns(
    filter: Record<string, unknown>,
    projection: string,
    sort: Record<string, 1 | -1>,
    skip: number,
    limit: number,
  ): Promise<Record<string, unknown>[]>;

  /** Update the matched shop row in place, or insert when `upsert` is true. */
  abstract upsertShop(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    upsert: boolean,
  ): Promise<void>;

  /** Apply `update` to every shop matching `filter`; returns modified count. */
  abstract softDeleteShops(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<number>;

  /** Update the matched campaign row in place, or insert when `upsert` is true. */
  abstract upsertCampaign(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    upsert: boolean,
  ): Promise<void>;

  /** Apply `update` to every campaign matching `filter`; returns modified count. */
  abstract softDeleteCampaigns(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<number>;

  /** Parent Offer `_id` as hex, or null when none matches. */
  abstract resolveOfferObjectId(
    filter: Record<string, unknown>,
  ): Promise<string | null>;
}
