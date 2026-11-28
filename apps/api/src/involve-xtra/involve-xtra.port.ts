/**
 * Involve Xtra's port of the data-access layer (#6398 Part 8). Explore
 * serving reads and commission-xtra sync writes go through it.
 * `MongoInvolveXtraAdapter` is the MongoDB side; every adapter runs the shared
 * contract in `involve-xtra.port.contract.ts`.
 *
 * Involve HTTP and analytics stay in their services. A store read or write that
 * fails throws; the fee percent read answers `undefined` when FeeRate is
 * absent or the row cannot be read.
 */
export abstract class InvolveXtraPort {
  /** Fee Structure's `system` percent, or `undefined` when unavailable. */
  abstract readSystemFeePercent(): Promise<number | undefined>;

  abstract countShops(filter: Record<string, unknown>): Promise<number>;

  abstract findShops(
    filter: Record<string, unknown>,
    projection: string,
    sort: Record<string, 1 | -1>,
    skip: number | undefined,
    limit: number,
  ): Promise<Record<string, unknown>[]>;

  abstract findShopsUnpaged(
    filter: Record<string, unknown>,
    projection: string,
  ): Promise<Record<string, unknown>[]>;

  abstract countCampaigns(filter: Record<string, unknown>): Promise<number>;

  abstract findCampaigns(
    filter: Record<string, unknown>,
    projection: string,
    sort: Record<string, 1 | -1>,
    skip: number,
    limit: number,
  ): Promise<Record<string, unknown>[]>;

  abstract upsertShop(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    upsert: boolean,
  ): Promise<void>;

  abstract softDeleteShops(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<number>;

  abstract upsertCampaign(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    upsert: boolean,
  ): Promise<void>;

  abstract softDeleteCampaigns(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<number>;

  /** Parent Offer `_id` as hex, or null when none matches. */
  abstract resolveOfferObjectId(
    filter: Record<string, unknown>,
  ): Promise<string | null>;
}
