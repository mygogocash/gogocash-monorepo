/**
 * FindCampaignPort: the data-access port of `admin/find-campaign` (#6402
 * Part 41). `FindCampaignService` reads the store only through it, and
 * `MongoFindCampaignAdapter` is the MongoDB side. Every adapter runs
 * `find-campaign.port.contract.ts`. Nothing here writes.
 *
 * Each method is one read the service sent before the move, call for call.
 * The programmes belong to `offer` and the brands to `brand`; the admin
 * module reads them here as it did before the move (#6402 question 2,
 * option A).
 *
 * No method returns a store type: every ObjectId in a row, at any depth,
 * crosses as its 24 lower-case hex characters, and every other stored value
 * crosses as stored. A field the stored row lacks is absent. An id handed to
 * a method is the value a row of this port gave, and the store reads it as
 * it read the stored id before the move.
 *
 * A store failure rejects: no method answers an empty list or null for a
 * database that is down. No method throws at once (a read that cannot even
 * be built rejects too), and no method logs.
 */

/**
 * A partner's synced programme or a manual one, cut to the fields Find
 * presents: `_id`, the partner's fields (`offer_id`, `offer_name`,
 * `partner_display_name`, `commissions`, `countries`, `tracking_days`,
 * `confirm_days`, `validation_terms`, `payment_terms`,
 * `partner_description`, `description`, `source`, `tracking_link`,
 * `commission_tracking`, `max_cap`, `currency`, `categories`) and the
 * holder's (`brand_id`, `offer_name_display`, `countries_iso`,
 * `is_global`). A manual holder is cut to `_id`, the holder's fields and
 * `tracking_link`.
 */
export type FindCampaignRow = Record<string, unknown>;

/** A brand that holds a link, cut to `_id`, `brand_name`, `disabled` and `switched_off`. */
export type FindCampaignBrandRow = {
  _id: unknown;
  brand_name?: unknown;
  disabled?: unknown;
  switched_off?: unknown;
};

export abstract class FindCampaignPort {
  /**
   * Every programme of the partner whose stored `tracking_link` is text and
   * not empty, in no promised order. For `involve` that is a row whose
   * `source` is `involve` or is missing or null (a legacy row); for any
   * other partner, a row whose `source` is that partner.
   */
  abstract findPartnerRows(partner: string): Promise<FindCampaignRow[]>;

  /**
   * The manual programmes in a brand (`source` `manual`, `brand_id` set)
   * whose stored `tracking_link` is text on the pasted link's host, as
   * `trackingLinkHostPattern` reads it, in no promised order. None, and
   * nothing read, when the paste has no host to read.
   */
  abstract findManualHolders(pasted: string): Promise<FindCampaignRow[]>;

  /** The brand whose `_id` is `brandId` (a holder's `brand_id`), or null. */
  abstract findBrand(brandId: unknown): Promise<FindCampaignBrandRow | null>;
}
