/**
 * GoGoLink's port of the data-access layer (#6397 Part 1). The resolver's
 * catalog reads go through it. ExploreService stays a separate dependency.
 * `MongoGolinkAdapter` is the MongoDB side, and every adapter runs the
 * shared contract in `golink.port.contract.ts`.
 *
 * No match, a country miss, and two domain rows are all null. A store
 * failure throws, and the service still turns that into a null decision.
 */

/** Display and mint identity the resolver already read from a catalog offer. */
export type GolinkOfferRow = {
  _id: { toString(): string };
  offer_id?: unknown;
  merchant_id?: unknown;
  source?: unknown;
  offer_name?: string;
  offer_name_display?: string;
  lookup_value?: string;
  commission_store?: unknown;
  product_type?: unknown;
  logo?: unknown;
  logo_circle?: unknown;
  logo_mobile?: unknown;
  logo_desktop?: unknown;
  banner?: unknown;
  banner_mobile?: unknown;
};

export abstract class GolinkPort {
  /**
   * The shortest live offer whose name contains the brand token in this
   * country, or null. A plain row. Throws when the store cannot be read.
   */
  abstract findBrandTokenOffer(
    brandToken: string,
    country: string | null,
  ): Promise<GolinkOfferRow | null>;

  /**
   * The one live offer whose reviewed merchant domain names this host, or
   * null when none or two claim it. A plain row. Throws when the store
   * cannot be read.
   */
  abstract findMerchantDomainOffer(
    hostname: string,
    country: string | null,
  ): Promise<GolinkOfferRow | null>;
}
