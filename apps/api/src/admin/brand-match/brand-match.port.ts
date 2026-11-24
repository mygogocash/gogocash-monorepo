/**
 * BrandMatchPort: the data-access port of `admin/brand-match` (#6402 Part
 * 41). `BrandMatchService` reads the store only through it, and
 * `MongoBrandMatchAdapter` is the MongoDB side. Every adapter runs
 * `brand-match.port.contract.ts`. Nothing here writes.
 *
 * Each method is the read (for the brand names, the pair of reads) the
 * service sent before the move, call for call. The programmes belong to
 * `offer` and the brands to `brand`; the admin module reads them here as it
 * did before the move (#6402 question 2, option A).
 *
 * No method returns a store type: every ObjectId in a row, at any depth,
 * crosses as its 24 lower-case hex characters, and every other stored value
 * crosses as stored. A field the stored row lacks is absent. An id handed to
 * a method is the value a row of this port gave, and the store reads it as
 * it read the stored id before the move.
 *
 * A store failure rejects: no method answers an empty list for a database
 * that is down. No method throws at once (a read that cannot even be built
 * rejects too), and no method logs.
 */

/**
 * Most brands the same-name read returns: brands whose whole name reads as
 * the compared name. Read on its own, so close names never push one out.
 */
export const BRAND_MATCH_SAME_NAME_READ_LIMIT = 50;
/**
 * Most brands the close-name read returns: the same first word as a whole
 * word, or the same letters and digits. Far above any real set; a brand
 * this cuts can only be a similar name (or a same name stored with
 * programme text, "Shopee TH"), never one the same-name read finds.
 */
export const BRAND_MATCH_CLOSE_NAME_READ_LIMIT = 100;

/**
 * A synced programme of the campaign, cut to `_id`, `source`, `offer_id`,
 * `brand_id`, `offer_name`, `partner_display_name`, `countries`,
 * `countries_iso`, `is_global`, `merchant_domains` and `preview_url`.
 */
export type BrandMatchCampaignRow = Record<string, unknown>;

/**
 * One of our brands, cut to `_id`, `brand_name`, `logo`, `is_global`,
 * `default_country`, `disabled` and `switched_off`.
 */
export type BrandMatchBrandRow = {
  _id: unknown;
  brand_name?: unknown;
  logo?: unknown;
  is_global?: unknown;
  default_country?: unknown;
  disabled?: unknown;
  switched_off?: unknown;
};

/**
 * A programme of one of our brands, cut to `_id`, `brand_id`, `source`,
 * `countries`, `countries_iso`, `is_global`, `merchant_domains` and
 * `preview_url`.
 */
export type BrandMatchProgrammeRow = Record<string, unknown>;

export abstract class BrandMatchPort {
  /**
   * The partner's synced programmes whose `offer_id` is `campaignId`, at most
   * two, in no promised order. For `involve` that is a row whose `source` is
   * `involve` or is missing or null (a legacy row); for any other partner,
   * a row whose `source` is that partner.
   */
  abstract findCampaignRows(
    partner: string,
    campaignId: number,
  ): Promise<BrandMatchCampaignRow[]>;

  /**
   * Two lists of brands for the name key `key` (`brandNameKey`): first the
   * brands whose whole name reads as the key (at most
   * `BRAND_MATCH_SAME_NAME_READ_LIMIT`), then the brands with a close name
   * (at most `BRAND_MATCH_CLOSE_NAME_READ_LIMIT`), each sorted by
   * `brand_name` then `_id`. The names are compared case-insensitively, with
   * accents on Latin letters folded and leading punctuation skipped, as
   * `brandNameReadPatterns` reads them. A brand is listed only when it is
   * live (`disabled` false) or switched off (`disabled` true with a
   * `switched_off` record); a deleted brand (`disabled` true and no record)
   * never is. No list at all when the key gives no name to read. The two
   * reads are sent together, so one that fails does not stop the other.
   */
  abstract findBrandsByName(key: string): Promise<BrandMatchBrandRow[][]>;

  /** Every programme whose `brand_id` is one of `brandIds`. */
  abstract findProgrammesOfBrands(
    brandIds: readonly unknown[],
  ): Promise<BrandMatchProgrammeRow[]>;
}
