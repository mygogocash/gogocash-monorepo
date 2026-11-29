import type { MarketDedupeBrand } from './offer-market-dedupe';

/**
 * The reads behind the public catalogue's search ranking and its one-card-
 * per-shop dedupe (#6463). `MongoOfferSearchCatalogueReadAdapter` is the
 * MongoDB side, and every adapter runs the shared contract in
 * `offer-search-catalogue-read.port.contract.ts`.
 *
 * The three search collections (blacklist, boost rules, featured terms) are
 * owned by the admin search module (#6402) and Brand by #6464. The offer
 * module reads them in its own adapter, so this adapter is the offer module's
 * named exception for them, as the category and brand-name ports are.
 *
 * What a rule means (a blacklisted term hides an offer, a pinned rule lifts
 * one, a featured term seeds the ranking) stays in `OfferService` and
 * `search-ranking.ts`. Rows are plain objects: identifiers are strings and
 * dates stay dates. A store failure throws, so a caller never reads "the
 * store is down" as "no rule".
 */

/** A blacklisted search term, every stored field. */
export type SearchBlacklistRow = {
  _id: string;
  term: string;
  reason?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

/** A search boost rule, every stored field. */
export type SearchBoostRuleRow = {
  _id: string;
  offer_id: string;
  treatment?: string;
  keywords?: string[];
  weight?: number;
  boost_weight?: number;
  reason?: string;
  is_active?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
};

/** A featured search term, every stored field. */
export type FeaturedSearchTermRow = {
  _id: string;
  term: string;
  sort_order?: number;
  is_active?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
};

/** The rule lists one search ranking reads together. */
export type SearchRankingRules = {
  blacklist: SearchBlacklistRow[];
  boosts: SearchBoostRuleRow[];
  featured: FeaturedSearchTermRow[];
};

/** An enabled Brand with only the fields the market dedupe reads. */
export type MarketDedupeBrandRow = MarketDedupeBrand & { _id: string };

export abstract class OfferSearchCatalogueReadPort {
  /**
   * The three rule lists the search ranking applies, read together:
   * `blacklist` is every blacklisted term, as stored, in no promised order;
   * `boosts` is every boost rule that is not switched off (`is_active` other
   * than `false`, so a rule with no `is_active` field counts as active), in no
   * promised order; `featured` is the same list `findActiveFeaturedTerms`
   * returns. An empty list is an answer: no rule of that kind is stored. One
   * failing read fails the whole call.
   */
  abstract findSearchRankingRules(): Promise<SearchRankingRules>;

  /**
   * Every featured search term that is not switched off (`is_active` other
   * than `false`), `sort_order` ascending. Terms equal on `sort_order` have no
   * promised order.
   */
  abstract findActiveFeaturedTerms(): Promise<FeaturedSearchTermRow[]>;

  /**
   * The enabled brands (`disabled` other than `true`) of these ids (24-hex),
   * with `brand_name`, `main_links` and `program_orders` only, and each
   * brand's `_id`. A disabled brand, or an id that names no brand, is absent.
   */
  abstract findMarketDedupeBrands(
    brandIds: readonly string[],
  ): Promise<MarketDedupeBrandRow[]>;
}
