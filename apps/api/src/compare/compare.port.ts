import type { CompetitorRate } from 'src/offer/competitor-rates';

/**
 * Compare's port of the data-access layer (#6397 Part 1). Rank reads the
 * fee row and the catalog offer through it. `MongoCompareAdapter` is the
 * MongoDB side, and every adapter runs the shared contract in
 * `compare.port.contract.ts`.
 *
 * The fee read is one unprojected `findOne().lean()`, the same call rank
 * sent before the move. An empty fee store is null. A missing or inactive
 * offer is null. A store failure throws.
 */

/** The fee fields rank already reads. Other stored fields stay on the row. */
export type CompareFeeRow = {
  system?: unknown;
  max_cap?: unknown;
  [key: string]: unknown;
};

/** The catalog fields rank already reads from a matched offer. */
export type CompareOfferRow = {
  _id: { toString(): string };
  offer_id?: number;
  merchant_id?: number;
  source?: string;
  offer_name?: string;
  offer_name_display?: string;
  lookup_value?: string;
  commission_store?: unknown;
  product_type?: unknown;
  max_cap?: unknown;
  upsize_max_cap?: unknown;
  upsize_start_date?: unknown;
  upsize_end_date?: unknown;
  upsize_start_time?: unknown;
  upsize_end_time?: unknown;
  disabled?: boolean;
  status?: string;
  competitor_rates?: CompetitorRate[];
};

export abstract class ComparePort {
  /**
   * The one fee row, or null when the store is empty. A plain row, with no
   * projection added. Throws when the store cannot be read.
   */
  abstract readFee(): Promise<CompareFeeRow | null>;

  /**
   * The live offer with this catalog id, or null. A plain row of the named
   * rank fields. Throws when the store cannot be read.
   */
  abstract findOfferById(shopId: string): Promise<CompareOfferRow | null>;

  /**
   * The shortest live offer whose name contains the brand token in this
   * country, or null. A plain row. Throws when the store cannot be read.
   */
  abstract findBrandTokenOffer(
    brandToken: string,
    country: string,
  ): Promise<CompareOfferRow | null>;
}
