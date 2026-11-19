import type { SpecificPageBannerTarget } from './specific-page-banner.contract';
import type { TopBrandEntryLike } from './top-brand.contract';

/**
 * The reads behind the public home CMS, the curated rails and the top brands
 * (#6463 Part 8): `GET /offer/banner-home`, `GET /offer/banner-all-brand-page`,
 * `GET /offer/banner-specific-page/:target`, `GET /offer/landing-rails` and
 * `GET /offer/top-brands`. `MongoOfferPublicCmsReadAdapter` is the MongoDB
 * side. Every adapter runs `offer-public-cms-read.port.contract.ts`.
 *
 * A market ladder is the caller's: each read takes one market, or `null` for
 * the legacy document that was stored before markets existed (no `market`
 * field at all; a stored `null` is neither a market nor that document, so no
 * read finds it). The cache of the conversion ranking, the card shaping and
 * every fallback stay in `OfferService`.
 *
 * A document is answered as the schema reads it: a field the schema declares
 * with a default, stored without a value, reads as that default, and a list
 * the schema declares, stored without a value, reads as an empty list. So a
 * curated document stored with only the legacy `brands` list answers empty
 * device lists too. A field the schema does not declare is kept.
 *
 * Rows are plain objects. Identifiers are hex strings. Dates stay dates.
 * A store failure throws; it is never an empty answer.
 */

/** One curated entry as stored: the offer's id and a saved cashback text. */
export type CuratedEntryRow = Record<string, unknown> & TopBrandEntryLike;

/** A document with curated lists: the top-brand config or one landing rail. */
export type CuratedListRow = Record<string, unknown> & {
  brands?: CuratedEntryRow[] | null;
  brandsDesktop?: CuratedEntryRow[] | null;
  brandsMobile?: CuratedEntryRow[] | null;
};

/** One landing rail: its curated lists, its rail id and its position. */
export type LandingRailRow = CuratedListRow & {
  railId?: unknown;
  position?: unknown;
};

/** A banner document, an offer card row or a brand row. */
export type PublicCmsRow = Record<string, unknown>;

/**
 * The offer fields a card reads, besides `_id`. #3129: the card's rate reads
 * the member-rate fields (`commission_store`, `product_type`) only; the
 * partner's `commissions` are not read.
 */
export const TOP_BRAND_CARD_FIELDS = [
  'brand_id',
  'offer_id',
  'offer_name',
  'offer_name_display',
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'banner',
  'banner_mobile',
  'commission_store',
  'product_type',
] as const;

/** The brand fields a card reads, besides `_id`. */
export const CARD_BRAND_FIELDS = [
  'brand_name',
  'logo',
  'logo_asset',
  'logo_circle',
  'logo_circle_asset',
  'banner',
  'banner_asset',
] as const;

export abstract class OfferPublicCmsReadPort {
  /**
   * The home banner document of `market`, or the legacy one for `null`.
   * The answer when several match is not promised (the market is unique).
   */
  abstract findHomeBanner(market: string | null): Promise<PublicCmsRow | null>;

  /**
   * The page banner document of `target` in `market`, or the legacy one of
   * `target` for `null`. A document of another target is never answered.
   */
  abstract findPageBanner(
    target: SpecificPageBannerTarget,
    market: string | null,
  ): Promise<PublicCmsRow | null>;

  /**
   * A document of the legacy all-brands carousel, whatever its market: the
   * collection is read with no condition. `null` when it holds none.
   */
  abstract findLegacyAllBrandsBanner(): Promise<PublicCmsRow | null>;

  /** The top-brand curation of `market`, or the legacy one for `null`. */
  abstract findTopBrandConfig(
    market: string | null,
  ): Promise<CuratedListRow | null>;

  /**
   * The landing rails of `market`, or the legacy rails for `null`, that are
   * not switched off: `enabled` other than `false` (no value, `null` and
   * `true` all count). No order promised.
   */
  abstract findEnabledLandingRails(
    market: string | null,
  ): Promise<LandingRailRow[]>;

  /**
   * The live offers among these ids, as card rows. "Live" is the catalogue's
   * rule (`ACTIVE_OFFER_FILTER`): not disabled, a status other than
   * `pending_review` and `rejected`, a partner availability other than
   * `unavailable`, cashback not switched off. A card row holds `_id` and the
   * card fields (`TOP_BRAND_CARD_FIELDS`) and nothing else. No order
   * promised. An id that cannot name a stored offer fails the read.
   */
  abstract findLiveCardOffersByIds(
    ids: readonly string[],
  ): Promise<PublicCmsRow[]>;

  /**
   * The live offers whose provider `offer_id` is one of these numbers, as
   * card rows (see `findLiveCardOffersByIds`). No order promised.
   */
  abstract findLiveCardOffersByOfferIds(
    offerIds: readonly number[],
  ): Promise<PublicCmsRow[]>;

  /**
   * The brands among these ids that are not switched off (`disabled` other
   * than `true`), with `_id` and the presentation fields a card reads (name,
   * logos, banner) only. No order promised.
   */
  abstract findCardBrands(brandIds: readonly string[]): Promise<PublicCmsRow[]>;

  /**
   * The offer ids of the approved conversions (`approved`, or the legacy
   * spelling `paid`, exactly) dated at or after `since`, one per offer id,
   * the most conversions first, at most `limit`. An offer id is answered as
   * stored: a number, or the text a legacy row holds. Two offer ids with the
   * same count have no promised order.
   */
  abstract rankApprovedConversionOfferIds(
    since: Date,
    limit: number,
  ): Promise<unknown[]>;
}
