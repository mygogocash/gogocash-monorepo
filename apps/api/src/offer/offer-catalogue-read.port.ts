/**
 * The offer reads behind the extra-store list, the extra-point list, the
 * claim-brand options and the category summary counts (#6463 Part 9):
 * `GET /offer/extra`, `GET /offer/extra-point`, `GET /offer/claim-brands` and
 * `GET /offer/admin/category/list/summary`, the names of a member's links
 * (#6463 Part 11), and the extra-point list's quest and the member's links
 * themselves (#6463 Part 18): `POST /offer/my-offers`.
 * `MongoOfferCatalogueReadAdapter` is the MongoDB side. Every adapter runs
 * `offer-catalogue-read.port.contract.ts`.
 *
 * "Live" is the catalogue's one rule (`ACTIVE_OFFER_FILTER`): not disabled,
 * a status other than `pending_review` and `rejected` (a row with no status
 * is live), a partner availability other than `unavailable`, and cashback not
 * switched off (`cashback_allowed` other than `false`).
 *
 * The quest and the links are records of other modules (`Quest`, #6403;
 * `Deeplink`, #6398), read here by the founder's rule for such records
 * (#6402 question 2, option A).
 *
 * Brand presentation, the shop names, the auto card tags and the shaping of
 * each public row stay in `OfferService`.
 *
 * Rows are plain objects. Identifiers are hex strings. Dates stay dates.
 * A store failure, or a count past its time bound, throws. An empty list is a
 * real empty answer, never a hidden failure.
 */

/** A lean offer row. Identifiers are strings. No bson value. */
export type OfferCatalogueRow = Record<string, unknown>;

/** A category as the summary names it: its id and its name. */
export type OfferCategoryRef = { id: string; name: string };

/**
 * A member's link as stored (#6463 Part 18): every field it stores, its ids
 * as hex. The fields the my-offers list reads are named with the types the
 * link schema declares.
 */
export type MemberLinkRow = OfferCatalogueRow & {
  offer_id: number;
  source?: string;
  deeplink?: string;
  destination_url?: string;
};

/** Which of a member's links one page holds. */
export interface MemberLinksPage {
  /** How many of the member's links, newest first, come before the page. */
  skip: number;
  /** The most links the page holds. */
  limit: number;
}

export abstract class OfferCatalogueReadPort {
  /**
   * Live offers flagged `extra_store`, by `extra_store_sort` ascending (an
   * offer with no sort comes first). Equal sorts have no promised order.
   * Public list fields only: no tracking link, no commission list.
   */
  abstract findExtraStoreOffers(): Promise<OfferCatalogueRow[]>;

  /**
   * The offers a member may name on the missing-order claim form, live or
   * not, by shown name (`offer_name_display`) and then `offer_name`
   * ascending. With a non-blank `country`, only the offers available in
   * that market: flagged `is_global`, or listing the market, `INTERNATIONAL`
   * or `GLOBAL` in `countries_iso`. The market is an ISO-2 code in any case
   * or a known English name ("Thailand" is TH). Text that is neither names a
   * market no offer lists, so only the global and wildcard offers remain. A
   * blank or missing country keeps every offer. Name fields only:
   * `offer_name_display`, `offer_name`, `disabled`, `status` and `brand_id`.
   */
  abstract findClaimBrandOffers(
    country: string | undefined,
  ): Promise<OfferCatalogueRow[]>;

  /**
   * The live offers among these ids (a quest's task offers). An id that is
   * not an offer, or is not live, is absent. No order promised. Public list
   * fields only. An empty list of ids answers `[]`.
   */
  abstract findLiveOffersByIds(
    ids: readonly string[],
  ): Promise<OfferCatalogueRow[]>;

  /**
   * Live offers whose stored `extra_point` is more than 1, by `extra_point`
   * descending and then `offer_name` ascending. Public list fields and
   * `extra_point`.
   */
  abstract findLegacyExtraPointOffers(): Promise<OfferCatalogueRow[]>;

  /**
   * How many live offers the customer browse lists for this category name
   * with no country and no search: the partner feed `categories` contains the
   * name, or the shown brand-category label does, ignoring case, the name
   * read as plain text. Bounded at five seconds: a count that runs past it
   * throws.
   */
  abstract countLiveBrandsInCategory(categoryName: string): Promise<number>;

  /**
   * How many live offers use this category's terms: the offer picked this
   * category (`policy_category_id` is its id), or picked none (no value, or
   * an empty one) and its brand-category label, else its partner feed
   * category when the label has no text, is this category's name, compared on
   * the whole trimmed name ignoring case. Custom terms count under no
   * category. Bounded at five seconds: a count that runs past it throws.
   */
  abstract countTermsBrandsOfCategory(
    category: OfferCategoryRef,
  ): Promise<number>;

  /**
   * The shown names of the offers a member's links point at
   * (`POST /offer/my-offers`, #6463 Part 11): every offer, live or not, whose
   * provider `offer_id` is one of these numbers. `_id`, `offer_id`,
   * `offer_name` and `source` only. Two offers of different networks can share an `offer_id`,
   * so the answer holds each of them and the caller matches on `source` too.
   * An id that names no offer is absent, and nothing is left out for being
   * disabled or not live. No order promised. An empty list answers `[]`.
   */
  abstract findNamesByProviderOfferIds(
    offerIds: readonly number[],
  ): Promise<OfferCatalogueRow[]>;

  /**
   * The GoGoQuest the extra-point list reads its tasks from
   * (`GET /offer/extra-point`, #6463 Part 18): of the quests live at `now`,
   * the one with the latest `start_date`, and of two that start together the
   * one with the greater `_id`. A quest with no start date (none stored, or
   * null) comes after every dated one. Live at `now` is each of:
   * - a GoGoQuest: `quest_type` is `ggq`, null or not stored;
   * - not a draft: `publication_status` other than `draft`, or none;
   * - not closed: `status` other than `close`, or none;
   * - started: no `start_date`, a null one, or one at or before `now`;
   * - not ended: no `end_date`, a null one, or one at or after `now`.
   * Every field the quest stores, as stored, with its ids as hex (a task's
   * `offer` too). `null` when no quest is live.
   */
  abstract findCurrentGgqQuest(now: Date): Promise<OfferCatalogueRow | null>;

  /**
   * One page of a member's links (`POST /offer/my-offers`, #6463 Part 18):
   * the links whose `user_id` is this member, newest first by `_id`, passing
   * over `page.skip` of them and holding at most `page.limit`. Another
   * member's link is never read. Every field a link stores, as stored, with
   * its ids as hex. A page past the last link is `[]`. An id that is not an
   * id throws and reads nothing.
   */
  abstract findMemberLinks(
    memberId: string,
    page: MemberLinksPage,
  ): Promise<MemberLinkRow[]>;
}
