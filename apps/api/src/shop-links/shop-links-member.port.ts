import type {
  ProgrammeForShop,
  ShopMarketplace,
} from 'src/admin/shop-links/shop-link.rules';

/**
 * The member shop-links port of the data-access layer (#6397 Part 1).
 * `liveShopsFor` reads the programme and its enabled shops through it.
 * `MongoShopLinksMemberAdapter` is the MongoDB side, and every adapter runs
 * the shared contract in `shop-links-member.port.contract.ts`.
 *
 * The programme id is passed through to the shop filter unchanged. A missing
 * programme is null. A store failure throws, and the service still answers
 * an empty list only when the programme itself is missing.
 */

/** The live programme the member list checks shops against. */
export type ShopLinksProgrammeRow = ProgrammeForShop & {
  _id: unknown;
  offer_id?: number;
  merchant_id?: number;
};

/** One stored shop row, before the coverage check. */
export type ShopLinksShopRow = {
  _id: unknown;
  shop_name: string;
  marketplace: ShopMarketplace;
  country: string;
  shop_url: string;
  logo_url?: string | null;
};

export abstract class ShopLinksMemberPort {
  /**
   * The live programme for this mint identity, or null. A plain row of the
   * named programme fields. Throws when the store cannot be read.
   */
  abstract findLiveProgramme(query: {
    source: string;
    offer_id: number;
    merchant_id: number;
  }): Promise<ShopLinksProgrammeRow | null>;

  /**
   * Enabled shops for this programme id, name order, at most 50. The id is
   * the programme row's `_id`, used as stored. Plain rows. Throws when the
   * store cannot be read.
   */
  abstract findEnabledShops(offerId: unknown): Promise<ShopLinksShopRow[]>;
}
