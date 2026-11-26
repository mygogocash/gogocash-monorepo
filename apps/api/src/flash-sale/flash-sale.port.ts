import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * Flash Sale's port of the data-access layer (#6396 Part 6). Both services
 * read and write only through it. `MongoFlashSaleAdapter` is the MongoDB
 * side, and every adapter runs the shared contract in
 * `flash-sale.port.contract.ts`.
 *
 * A row is plain. `_id` and every other identifier are hex strings. Dates
 * stay dates. No Mongoose document and no bson value crosses this boundary.
 *
 * A campaign write runs only inside a transaction (`TransactionPort.run`),
 * so the campaign and its admin activity row commit together. The market
 * lock provision runs outside that transaction, as it does today.
 */
export type FlashSaleRow = Record<string, unknown> & { _id: string };

/** The campaign document a create stores, identifiers already hex. */
export type FlashSaleCampaignInsert = {
  market: string;
  title: string;
  subtitle: string | null;
  appearance?: unknown;
  starts_at: Date;
  ends_at: Date;
  enabled: boolean;
  items: { kind: string; ref_id: string; position: number }[];
  created_by: string;
  updated_by: string;
};

/** The `$set` of an update. Identifiers inside `items` are hex. */
export type FlashSaleCampaignReplace = Record<string, unknown>;

export abstract class FlashSalePort {
  /** Admin list. Sort `starts_at` desc, `_id` desc, at most `limit` rows. */
  abstract listCampaigns(
    filter: Record<string, unknown>,
    limit: number,
  ): Promise<FlashSaleRow[]>;

  /** The campaign with this id, inside `tx` when one is given, or null. */
  abstract findCampaignById(
    id: string,
    tx: TransactionToken,
  ): Promise<FlashSaleRow | null>;

  /** Inserts one campaign inside `tx` and returns the stored row. */
  abstract insertCampaign(
    doc: FlashSaleCampaignInsert,
    tx: TransactionToken,
  ): Promise<FlashSaleRow>;

  /**
   * Replaces the campaign bound to this id and market. Null when that pair
   * is gone. Runs inside `tx`.
   */
  abstract replaceCampaign(
    id: string,
    market: string,
    set: FlashSaleCampaignReplace,
    tx: TransactionToken,
  ): Promise<FlashSaleRow | null>;

  /** Deletes the campaign bound to this id and market. Returns deletedCount. */
  abstract deleteCampaign(
    id: string,
    market: string,
    tx: TransactionToken,
  ): Promise<number>;

  /**
   * An enabled campaign in `market` whose window overlaps
   * `[startsAt, endsAt)`, other than `excludeId`. Title and window only.
   */
  abstract findEnabledOverlap(
    market: string,
    startsAt: Date,
    endsAt: Date,
    excludeId: string | undefined,
    tx: TransactionToken,
  ): Promise<FlashSaleRow | null>;

  /**
   * Ensures the market lock exists, outside a transaction:
   * `updateOne({ _id: market }, { $setOnInsert: { rev: 0 } }, { upsert: true })`.
   */
  abstract provisionMarketLock(market: string): Promise<void>;

  /**
   * Bumps the market lock inside `tx`:
   * `updateOne({ _id: market }, { $inc: { rev: 1 } }, { session, upsert: true })`.
   */
  abstract bumpMarketLock(market: string, tx: TransactionToken): Promise<void>;

  /** Admin coupon read: those ids, not archived, `_id` and `offer_id`. */
  abstract findAdminCoupons(ids: readonly string[]): Promise<FlashSaleRow[]>;

  /**
   * Admin offer read: those ids that sell in `market`
   * (`countryEligibilityClause`), `_id source offer_id merchant_id`.
   */
  abstract findAdminOffers(
    ids: readonly string[],
    market: string,
  ): Promise<FlashSaleRow[]>;

  /**
   * The public current campaign: enabled, not ended, opening within the
   * upcoming lead, earliest `starts_at` then `_id`.
   */
  abstract findCurrentCampaign(
    market: string,
    now: Date,
  ): Promise<FlashSaleRow | null>;

  /** Public coupon read: those ids, not archived, the card select. */
  abstract findPublicCoupons(ids: readonly string[]): Promise<FlashSaleRow[]>;

  /**
   * Public offer read: those ids, the active and shop-detail gates, and the
   * market clause. The card select.
   */
  abstract findPublicOffers(
    ids: readonly string[],
    market: string,
  ): Promise<FlashSaleRow[]>;

  /** Enabled brands for those ids, the presentation select. */
  abstract findLinkedBrands(ids: readonly string[]): Promise<FlashSaleRow[]>;
}
