import type { AdminCountrySet } from 'src/admin/scope/admin-geo-scope';

/**
 * The offer reads behind the browse list, the market dedupe, the mintability
 * lookup and the two detail reads (#6463 Part 10): `GET /offer`,
 * `GET /offer/admin`, `GET /offer/:id` and `GET /offer/admin/:id`.
 * `MongoOfferBrowseReadAdapter` is the MongoDB side. Every adapter runs
 * `offer-browse-read.port.contract.ts`.
 *
 * A query is described here, not written: which offers a list holds is this
 * port's promise, and the filter that keeps it is the adapter's. What the list
 * is for stays in `OfferService`: the admin's country clamp, the one-card-per-
 * shop dedupe and its brand reads, the search ranking and its rule reads, the
 * brand presentation, the automatic card tags, the customer name and the
 * shaping of each public row.
 *
 * "Live" is the customer catalogue's one rule: not disabled, a status other
 * than `pending_review` and `rejected` (a row with no status is live), a
 * partner availability other than `unavailable`, and cashback not switched off
 * (`cashback_allowed` other than `false`).
 *
 * Rows are plain objects. Identifiers are hex strings. Dates stay dates. A
 * store failure throws. An empty list, `0` and `null` are real answers, never a
 * hidden failure.
 */

/**
 * A stored offer. Identifiers are strings. No bson value, no document method.
 * Every offer has its `_id`; the other fields are whatever the read returned.
 */
export type OfferBrowseRow = { _id: string } & Record<string, unknown>;

/**
 * Who is reading, and so which offers and which fields come back.
 *
 * - `public` is the customer catalogue: live offers only, and only the public
 *   list fields (the fields the list shows, and the ones its presentation
 *   reads: `brand_id` and the upsize window).
 * - `admin` is the console: every offer, live or not, with every stored
 *   field. `status` and `source`, when not empty, keep the offers that equal
 *   them. `countrySet` is the countries the admin may see: `'all'` (or
 *   missing) is no rule, and a list keeps the offers available in one of them,
 *   by the rule `country` follows below. `market`, when it is two letters in
 *   any case (spaces ignored), keeps the offers that list that market,
 *   `INTERNATIONAL` or `GLOBAL` in `countries_iso`; any other value is ignored.
 */
export type OfferBrowseScope =
  | { kind: 'public' }
  | {
      kind: 'admin';
      status?: string;
      source?: string;
      market?: string;
      countrySet?: AdminCountrySet;
    };

/**
 * Which offers a list holds. Every rule below narrows the others.
 *
 * - `search`: empty is no rule. Otherwise it keeps the offers whose
 *   `offer_name`, `offer_name_display`, `categories`, `lookup_value` or
 *   `countries` contains the text (and, in the admin scope only,
 *   `partner_display_name`). The text is plain text, never a pattern; the case
 *   is ignored; it is not trimmed. The trimmed text also keeps the offer whose
 *   `offer_id` is that number when it is a whole number in its plainest
 *   writing (`424` and `-5` are; `0424`, `+5`, `5.0`, `1e3` and `5abc` are
 *   not), and the offer whose id is that text when it is a 24-character hex id.
 * - `category`: empty is no rule. Otherwise it keeps the offers whose
 *   `categories` contains the name (plain text, ignoring case) or whose shown
 *   brand-category label (`offer_display_tags.brand_category_label`) does while
 *   `offer_display_tags.brand_category_enabled` is true.
 * - `country`: blank or missing is no rule. Otherwise it keeps the offers
 *   available there: flagged `is_global`, or listing the market,
 *   `INTERNATIONAL` or `GLOBAL` in `countries_iso`. The market is an ISO-2 code
 *   in any case or a known English name ("Thailand" is TH). Text that is
 *   neither names a market no offer lists, so only the global and the wildcard
 *   offers remain.
 */
export interface OfferBrowseQuery {
  scope: OfferBrowseScope;
  search: string;
  category: string;
  country: string | undefined;
}

/** Which rows of a query's offers one page holds. */
export interface OfferBrowsePage {
  /** How many of the query's offers, in the list order, come before the page. */
  skip: number;
  /** The most offers the page holds. */
  limit: number;
  /**
   * Offers (24-hex ids) the page leaves out, and the count with it. An id that
   * names no offer of the query is ignored; none leaves nothing out.
   */
  excludeIds: readonly string[];
}

export abstract class OfferBrowseReadPort {
  /**
   * The offers the query holds, with only the fields the one-card-per-shop
   * dedupe reads: `_id`, `offer_id`, `merchant_id`, `source`, `brand_id`,
   * `offer_name`, `offer_name_display`, `commission_store`, `cashback_allowed`,
   * `consecutive_mint_failures` and `mint_circuit_last_failure_at`. Every such
   * offer, with no limit and no order promised.
   */
  abstract findMarketDedupeCandidates(
    query: OfferBrowseQuery,
  ): Promise<OfferBrowseRow[]>;

  /**
   * One page of the offers the query holds, minus `page.excludeIds`.
   *
   * The public scope lists by `_id` ascending, which is unique, so a page
   * boundary never repeats or loses an offer. The admin scope lists the newest
   * `datetime_created` first (an offer with none comes last), then by
   * `offer_name_display` ascending, then by `offer_name` ascending; offers
   * equal on all three have no promised order. A schema default is filled in
   * for a field the stored offer lacks (among the fields the page returns), as
   * the offer reads when it is loaded as a document. `skip` past the offers
   * answers `[]`.
   */
  abstract findPage(
    query: OfferBrowseQuery,
    page: OfferBrowsePage,
  ): Promise<OfferBrowseRow[]>;

  /**
   * How many offers the query holds, minus `excludeIds`: the number
   * `findPage` pages through.
   */
  abstract countMatching(
    query: OfferBrowseQuery,
    excludeIds: readonly string[],
  ): Promise<number>;

  /**
   * Which of these ids (24-hex) are live offers. An id that names no offer, or
   * an offer that is not live, is absent. Each live id is answered once, in no
   * order. An empty list answers `[]`.
   */
  abstract findLiveOfferIds(ids: readonly string[]): Promise<string[]>;

  /**
   * The offer the shop page may show for this id: live, not a manual
   * programme (`source` other than `manual`), and with an `offer_id` and a
   * `merchant_id` that are both numbers above zero (a text number is not a
   * number). The public detail fields, and the fields the customer values are
   * derived from, and no other field: no tracking link, no partner terms.
   * `null` when no such offer exists.
   */
  abstract findPublicDetail(id: string): Promise<OfferBrowseRow | null>;

  /**
   * The offer with this id, live or not, with every stored field, as stored:
   * no schema default is filled in (the list read fills them, this one does
   * not). `null` when there is none.
   */
  abstract findAdminDetail(id: string): Promise<OfferBrowseRow | null>;
}
