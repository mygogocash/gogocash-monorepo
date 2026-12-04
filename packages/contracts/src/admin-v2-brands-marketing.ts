/**
 * Admin redesign v2, Phase 3 contracts (#4377): the requests and responses
 * the Brands and Marketing pages read, agreed before the server work so the
 * pages build against the admin mock
 * (`apps/admin/src/lib/mockAdminV2BrandsMarketing.ts`) while the API
 * implements the same types.
 *
 * - #3971: the Brands list (page 6): today's `GET /admin/brand-pages`, its
 *   NEW state, partner and sort filters and Top brand flag, and a NEW summary
 *   for the count frames and the country tabs.
 * - BE-16 (#4216): the category order members see (page 33), and the search
 *   rule clash check (page 35). Discover item fields moved to #4972 (parked).
 * - BE-26 (#4365): brand countries, countries-with-regions, Create brand
 *   category refusal, shop slug check while typing, upsize Max cap currency.
 *   Add program is #3983.
 * - BE-26 fee (#4969): a program's GoGoCash fee mode, Auto or Manual.
 * - #3890: Find campaign from a pasted tracking link. #5486 slice A: Find
 *   also says which program already holds the link, and returns the
 *   partner's tracking model, max cap, currency and category. #5486 slice B:
 *   the brand match per country (board 4B) and the Create new duplicate
 *   check (boards 4E, 4F).
 * - BE-18 (#4232): Send back with a note on notification campaigns. The BE-07
 *   remainder report is covered by `GET /admin/referral-unpaid?reason=rounded_away`
 *   (D7, satang cut already live).
 * - BE-19 (#4971): search one invite code on the Invite funnel (page 46,
 *   board 1B) and read the steps, with their times, of each friend who opened
 *   it before joining. Founder privacy call, 1 Nov 2026: joined friends only;
 *   a visitor who never joined is counted on the funnel, never listed.
 * - #3960 item 3: the optional reason Pause and Resume payouts send on the
 *   Referral program page (page 44, board 1D), saved to Platform activity.
 *
 * Field case follows the API module a route lives in: the brand pages answer
 * in snake_case; the summary keeps `asOf`, as every BE-02 summary does.
 * Erasable TypeScript only: the API loads this file at Node runtime.
 */
import type { NotificationCampaign } from "./notification-campaign.ts";
import type { AdminV2SummaryNone } from "./admin-v2-shared.ts";

/* ---------- Errors (every route below) ---------- */

/**
 * What a refused or failed request answers with: the envelope of the API's
 * global filter (`apps/api/src/common/sanitised-exception.filter.ts`),
 * `{ statusCode, message, timestamp, path }`. `message` is one string; a list
 * of validation messages is joined with ", ". There is no `error` key. `path`
 * is the request path with each query value redacted (`?country=[redacted]`).
 * Pages show `message` as it is; a 5xx or a network failure is the drawn
 * "Could not load" or "Could not save" state.
 * - 400 validation: the ValidationPipe's messages, the DTO's keys in order
 *   and each key's checks as the pipe reports them; a route's own check
 *   answers its own message.
 * - 403 refused and 409 changed: the same envelope. The brand join adds an
 *   allowlisted `code` to its own refusals (#5486 slice C).
 * - 500: `{ statusCode: 500, message: "Internal server error", timestamp, path }`.
 */
export interface AdminV2BrandsMarketingErrorBody {
  statusCode: number;
  /** One string; a list of validation messages is joined with ", ". */
  message: string;
  /** Stamped on every error by the API's filter. */
  timestamp: string;
  /** The request path, query values redacted, stamped by the API's filter. */
  path: string;
  /**
   * An allowlisted code: a rate-limit 429, and the brand join's refusals
   * (`ADMIN_V2_BRAND_JOIN_ERROR_CODES`, #5486 slice C).
   */
  code?: string;
  retry_after_seconds?: number;
  bucket?: string;
}

/* ---------- #3971: the Brands list (page 6) ---------- */

/**
 * Today's route, `viewer`. A country outside the admin's markets is 403
 * "This record is outside your assigned markets.".
 */
export const ADMIN_V2_BRAND_LIST_PATH = "/admin/brand-pages";
/** NEW route, with the list's guards. */
export const ADMIN_V2_BRAND_LIST_SUMMARY_PATH = "/admin/brand-pages/summary";
/** Rows a page answers when `limit` is not sent, and the most it answers (today). */
export const ADMIN_V2_BRAND_LIST_DEFAULT_LIMIT = 20;
export const ADMIN_V2_BRAND_LIST_MAX_LIMIT = 100;
/** The country of links used everywhere (today's GLOBAL tab; INTERNATIONAL reads the same). */
export const ADMIN_V2_BRAND_LIST_WORLDWIDE = "GLOBAL";
/** Today's 400 for a country that is not an ISO-2 code, a known country name or GLOBAL. */
export const ADMIN_V2_BRAND_LIST_BAD_COUNTRY_MESSAGE =
  "Pick a country, e.g. TH.";

/** A programme's state as the API names it (`ProgrammeState`), in its order. */
export const ADMIN_V2_PROGRAM_STATES = [
  "live",
  "inactive",
  "hidden_by_partner",
  "pending_review",
  "rejected",
  "cashback_not_allowed",
] as const;
export type AdminV2ProgramState = (typeof ADMIN_V2_PROGRAM_STATES)[number];

/** The partner key a programme's source reads as (`PARTNER_LABELS`); no source reads as `manual`. */
export const ADMIN_V2_BRAND_PARTNERS = [
  "involve",
  "accesstrade",
  "optimise",
  "impact",
  "manual",
] as const;
export type AdminV2BrandPartner = (typeof ADMIN_V2_BRAND_PARTNERS)[number];

/**
 * NEW. `name`: A to Z, today's order and the default. `live_rate`: live rows
 * first, then the higher `customer_rate` (a row without one after), then A
 * to Z.
 */
export const ADMIN_V2_BRAND_LIST_SORTS = ["name", "live_rate"] as const;
export type AdminV2BrandListSort = (typeof ADMIN_V2_BRAND_LIST_SORTS)[number];

/**
 * `GET /admin/brand-pages` query: today's keys, then the NEW `state`,
 * `partner` and `sort`, which the server appends to `ListBrandPagesQueryDto`
 * in this order, each `@IsOptional() @IsIn(<its constant>)`, so a value
 * outside its list is 400 "<key> must be one of the following values: <the
 * list joined with ", ">". Each filter narrows the rows on its own: `state`
 * keeps a row when one of its programmes has that state, `partner` when one
 * of its programmes is from that partner.
 */
export interface AdminV2BrandListQuery {
  /** Required, at most 40 characters: an ISO-2 code in any case, or GLOBAL; a known country name also reads. */
  country: string;
  /** Matches the row name, a programme name or a partner label, without case; at most 100 characters. */
  search?: string;
  /** "true": only rows with more than one programme. */
  multi?: "true" | "false";
  /** A row is live when one of its programmes is live. */
  status?: "live" | "inactive";
  /** 1 to 100000. */
  page?: number;
  /** 1 to 100. */
  limit?: number;
  /** NEW. The Waiting for review (`pending_review`) and Paused (`hidden_by_partner`) frames. */
  state?: AdminV2ProgramState;
  /** NEW. */
  partner?: AdminV2BrandPartner;
  /** NEW. `name` when not sent. */
  sort?: AdminV2BrandListSort;
}

/** One programme of a row, in the row's order: the main link first. */
export interface AdminV2BrandListProgram {
  /** The programme's offer id (24 hex). */
  offer_id: string;
  name: string;
  /** The partner's label, for example "Involve Asia"; "Manual link" without a partner. */
  partner: string;
  state: AdminV2ProgramState;
}

export interface AdminV2BrandListMainLink {
  offer_id: string;
  name: string;
}

/** One row (today's `BrandListRow`, plus the NEW `top_brand`). */
export interface AdminV2BrandListRow {
  /** `programme`: a link with no brand, or the only link of its brand; it opens its own page. */
  kind: "brand" | "programme";
  brand_id: string | null;
  /** Set on a `programme` row; null on a `brand` row. */
  offer_id: string | null;
  name: string;
  /** The brand category label when it is on, else the first stored category; "" when none. */
  category: string;
  logo: string;
  programmes: AdminV2BrandListProgram[];
  /** The live programme members get in this country; null when none is chosen. */
  main_link: AdminV2BrandListMainLink | null;
  /** The main link's rate (`commission_store`); null without a main link. */
  customer_rate: number | null;
  status: "live" | "inactive";
  /** Every programme of the row is used worldwide. */
  worldwide: boolean;
  /**
   * NEW. The brand shows in Top Brands: one of its programmes, in any
   * country, is its Top Brands link (`extra_store`), as the brand page's
   * `info.top_brands` reads it.
   */
  top_brand: boolean;
}

/** `GET /admin/brand-pages`: one country's rows, filtered, sorted, then paged. */
export interface AdminV2BrandListResponse {
  data: AdminV2BrandListRow[];
  page: number;
  limit: number;
  /** Rows after the filters, before paging. */
  total: number;
  totalPages: number;
}

/** `GET /admin/brand-pages/summary` query (NEW): the country only; any other key is 400. */
export interface AdminV2BrandListSummaryQuery {
  /** Read as the list reads it, with the same messages. */
  country: string;
}

/**
 * NEW. One country's frames, over every row the list shows there with no
 * other filter, so the frames do not move with the search or the filters.
 * Rows count by their status, programmes by their state.
 */
export interface AdminV2BrandListCounts {
  brands_live: number;
  brands_inactive: number;
  programs_live: number;
  programs_inactive: number;
  programs_hidden_by_partner: number;
  programs_pending_review: number;
  programs_rejected: number;
  programs_cashback_not_allowed: number;
}

export interface AdminV2BrandCountryCounts {
  /** The list's `total` for this country with no filter. */
  brands: number;
}

export interface AdminV2BrandCountrySummaryItem {
  counts: AdminV2BrandCountryCounts;
}

/**
 * NEW, answered as `AdminV2SummaryResponse<AdminV2BrandListSummary>`
 * (`{ summary }`), like the BE-02 summaries. `items` is keyed by country,
 * for the count beside each country tab: for an admin with every market,
 * each ISO-2 code a programme names, plus GLOBAL when a worldwide programme
 * exists; for a country or region admin, each country of their markets. A
 * country no programme names shows the worldwide rows only.
 */
export interface AdminV2BrandListSummary {
  counts: AdminV2BrandListCounts;
  totals: AdminV2SummaryNone;
  items: Record<string, AdminV2BrandCountrySummaryItem>;
  /** When the block was counted (ISO 8601). */
  asOf: string;
}

/* ---------- BE-16 (#4216): the category order members see (page 33) ---------- */

/**
 * NEW route, `PUT`: `support` + brands:manage and head office only, as
 * `PATCH /admin/update-category/:id` (a country team gets 403 "Country teams
 * cannot change worldwide brand settings."). The body lists every category
 * the admin list shows, each once, first shown first. Anything else (a
 * category added or removed since the page loaded, a repeat, an unknown id)
 * is 409 `ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE`, and nothing is saved.
 * After a save, `GET /offer/admin/category/list` and the public
 * `GET /offer/get-category/list` answer in this order; a category without a
 * place (created after the save, or before any save) follows, oldest first.
 * One order for every country.
 */
export const ADMIN_V2_CATEGORY_ORDER_PATH = "/admin/category-order";
export const ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE =
  "The categories changed after this page loaded. Reload the page, then save the order again.";

/**
 * `PUT /admin/category-order` body. The DTO is `@IsArray() @ArrayNotEmpty()
 * @IsString({ each: true })`, so a body without a list is 400 with the
 * pipe's words, in this order: "each value in order must be a string",
 * "order should not be empty", "order must be an array".
 */
export interface AdminV2CategoryOrderRequest {
  /** Category ids (`_id`), first shown first. */
  order: string[];
}

/** The saved order. */
export interface AdminV2CategoryOrderResponse {
  order: string[];
}

/* ---------- #3981: switch a brand off and on again (page 6) ---------- */

/**
 * NEW route, `PATCH`: `support` + brands:manage and the admin's markets, as
 * `DELETE /brand/:id` (a country team outside the brand gets 403 "This record
 * is outside your assigned markets."). `DELETE /brand/:id` is unchanged.
 *
 * Off (`on: false`, a reason required): members stop seeing the brand. Member
 * reads hide a program by its own `disabled` flag, so every program of the
 * brand that is on is switched off, and the brand records exactly which,
 * with the reason and the admin. Links, main links, review status,
 * conversions and missing-conversion claims are not touched.
 *
 * On (`on: true`, a reason optional): members see the brand again, with the
 * programs the switch-off hid that are still linked to it and still off. A
 * program that was off before the switch-off stays off.
 *
 * Each switch writes one Platform activity event (`brand.switched_off` or
 * `brand.switched_on`) with the reason, under the admin's name.
 *
 * Refusals: 400 `ADMIN_V2_BRAND_SWITCH_REASON_REQUIRED_MESSAGE`, 400 "reason
 * must be shorter than or equal to 500 characters", 400 "on must be a
 * boolean value"; 404 "Brand not found."; 409 "<brand> is already switched
 * off." (also for a deleted brand); 409 "<brand> is already on.",
 * "<brand> was deleted, not switched off, so there is no record of which
 * programs to switch back on." (`code` BRAND_NOT_SWITCHED_OFF); 409 "<brand>
 * was deleted after it was switched off, so it cannot be switched on again
 * here." (`code` BRAND_DELETED_AFTER_SWITCH_OFF): `DELETE /brand/:id` clears
 * the switch-off record, so a brand deleted after its switch-off answers the
 * "was deleted, not switched off" 409 above. The second 409 is kept for a
 * brand deleted before DELETE cleared the record (it still carries one): a
 * delete since the switch-off is read from the delete's activity events,
 * inside the switch-on's write.
 *
 * The activity event is written before the data; once integrity v2 is active
 * the event and the writes are one transaction.
 */
export function adminV2BrandSwitchPath(brandId: string): string {
  return `/brand/${encodeURIComponent(brandId)}/switch`;
}

/**
 * Today's route, `GET`, `viewer`, the admin's markets: the admin brand
 * record. It carries `disabled` and, while the brand is switched off,
 * `switched_off` (`AdminV2BrandSwitchedOff`). The brand page reads the two as
 * `AdminV2BrandSwitchState`.
 */
export function adminV2BrandPath(brandId: string): string {
  return `/brand/${encodeURIComponent(brandId)}`;
}

/** The 400 when a brand is switched off without a reason (after trimming). */
export const ADMIN_V2_BRAND_SWITCH_REASON_REQUIRED_MESSAGE =
  "Say why the brand is switched off.";
/** The most characters a reason may have. */
export const ADMIN_V2_BRAND_SWITCH_REASON_MAX_LENGTH = 500;

/** `PATCH /brand/:id/switch` body. Any other key is 400. */
export interface AdminV2BrandSwitchRequest {
  /** `false` switches the brand off; `true` switches it on again. */
  on: boolean;
  /** Trimmed. Required to switch off; optional to switch on. */
  reason?: string;
}

/** Why, who and when, while a brand is switched off. */
export interface AdminV2BrandSwitchedOff {
  reason: string;
  /** The admin's name as recorded: their email, else their username. */
  by: string;
  /** ISO 8601. */
  at: string;
  /** The programs the switch-off hid; switching on shows these again. */
  program_count: number;
}

/** `PATCH /brand/:id/switch` answer. */
export interface AdminV2BrandSwitchResponse {
  id: string;
  /** The brand's state after the request. */
  on: boolean;
  /** Programs this request switched off (`on: false`) or back on (`on: true`). */
  programs: number;
  /** The record while the brand is switched off; null once it is on. */
  switched_off: AdminV2BrandSwitchedOff | null;
}

/**
 * What the brand page reads from `GET /brand/:id` to draw the switch:
 * `disabled` with no `switched_off` is a deleted brand, which has no switch.
 */
export interface AdminV2BrandSwitchState {
  /** True for a switched-off brand, and for a brand deleted with `DELETE /brand/:id`. */
  disabled: boolean;
  /** Null when the brand is on, or deleted (before or after a switch-off). */
  switched_off: AdminV2BrandSwitchedOff | null;
}

/* ---------- #3890: Find campaign from a pasted tracking link ---------- */

/**
 * NEW route, `POST`: `support` + brands:manage, as Create brand. Given a
 * partner and a pasted tracking link, returns the matching synced campaign
 * (name, id, rate, countries, approval, tracking and confirm days, cashback
 * rule) or "not found in this partner's campaigns". Impact answers
 * not_supported (no campaign API). Fields a partner does not give come back
 * empty (`""`, `[]`, or `null`), never guessed. Optimise's cashback rule is
 * filled from one live `findOfferByOfferId` call; when that call fails the
 * rule is null and `cashback_rule_note` says so.
 *
 * #5486 slice A (additive): the answer also carries the tracking model,
 * currency, category and max cap when the matched row holds them (each key is
 * left out when it does not; never 0, "" or a default currency), and, when a
 * program in one of our brands already carries this exact link, `owner`
 * (board 4D). Followed markets: a program outside the admin's markets is told
 * as taken, and nothing of ours is sent, neither in `owner` nor in the
 * campaign fields: they come from a matching row no brand holds, or else only
 * the partner's own fields are sent (name from the partner's display name or
 * "", no countries, category or max cap).
 */
export const ADMIN_V2_FIND_CAMPAIGN_PATH = "/admin/find-campaign";

/** Partners Find accepts. `manual` is not a partner feed. */
export const ADMIN_V2_FIND_CAMPAIGN_PARTNERS = [
  "involve",
  "accesstrade",
  "optimise",
  "impact",
] as const;
export type AdminV2FindCampaignPartner =
  (typeof ADMIN_V2_FIND_CAMPAIGN_PARTNERS)[number];

export const ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE =
  "not found in this partner's campaigns";
export const ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE =
  "Impact is not supported for Find (no campaign API).";
export const ADMIN_V2_FIND_CAMPAIGN_CASHBACK_UNAVAILABLE_MESSAGE =
  "Could not load the cashback rule from Optimise.";
/** Longest pasted tracking link the DTO accepts. */
export const ADMIN_V2_FIND_CAMPAIGN_LINK_MAX_LENGTH = 2048;

/** What the partner's cashback rule says, when the partner gives one. */
export const ADMIN_V2_FIND_CAMPAIGN_CASHBACK_RULES = [
  "allowed",
  "prohibited",
] as const;
export type AdminV2FindCampaignCashbackRule =
  (typeof ADMIN_V2_FIND_CAMPAIGN_CASHBACK_RULES)[number];

/** `POST /admin/find-campaign` body. Any other key is 400. */
export interface AdminV2FindCampaignRequest {
  partner: AdminV2FindCampaignPartner;
  /** The pasted tracking link, trimmed. */
  link: string;
}

/** A matched campaign. Empty fields stay empty; nothing is invented. */
export interface AdminV2FindCampaignFound {
  status: "found";
  name: string;
  /** The partner's campaign / offer id, as a string. */
  campaign_id: string;
  /** Partner rate labels joined with ", "; "" when the partner gave none. */
  rate: string;
  /** ISO-2 or partner market names as stored; [] when the partner gave none. */
  countries: string[];
  /** Null when the partner does not tell us approval. */
  approved: boolean | null;
  /** Null when the partner does not give tracking days. */
  tracking_days: number | null;
  /** Null when the partner does not give confirm / payment days. */
  confirm_days: number | null;
  /** Null when the partner does not give a cashback rule, or Optimise's live call failed. */
  cashback_rule: AdminV2FindCampaignCashbackRule | null;
  /**
   * Set when Optimise's live cashback lookup failed; otherwise null. The page
   * shows this next to the empty cashback rule.
   */
  cashback_rule_note: string | null;
  /**
   * #5486: the partner's tracking model as its feed spells it (for example
   * "CPS", "CPA_SALES"), from the synced row's `commission_tracking`. Left
   * out when the partner gave none.
   */
  tracking_model?: string;
  /**
   * #5486: the max cap stored on our program row, a number above 0: the
   * admin's cap once set, not read from the partner's feed. Left out when
   * none, and outside the admin's markets.
   */
  max_cap?: number;
  /** #5486: the partner's currency as stored (for example "THB"). Left out when none. */
  currency?: string;
  /**
   * #5486: the category stored on our program row (Attach sets the brand's);
   * no partner sync writes it, so a new synced campaign rarely has one. Left
   * out when none, and outside the admin's markets.
   */
  category?: string;
  /**
   * #5486: a program in one of our brands already carries this exact link
   * (board 4D, "This exact link was added before"). Left out when the link
   * is free.
   */
  owner?: AdminV2FindCampaignOwner;
}

/**
 * #5486: who already holds the pasted link. A link is held when a program
 * that belongs to a brand (`brand_id` set) stores a tracking link the paste
 * matches by Find's own rule, an exact-link match: the partner's synced row
 * Find matched, or a manual program made from the pasted link. Managed Attach
 * refuses a synced row already in another brand; manual paste-attach never
 * refuses a duplicate, so for a manual holder this is information only.
 *
 * Not reported: a manual program that holds a different deeplink to the same
 * campaign, and a manual-only holder whose link matches no synced partner row
 * (Find then answers not_found). With several holders, the oldest the
 * admin's markets include is named; none of them included means
 * `{ in_your_markets: false }`.
 */
export type AdminV2FindCampaignOwner =
  | AdminV2FindCampaignOwnerInYourMarkets
  | AdminV2FindCampaignOwnerOutsideYourMarkets;

/** The holding program is in one of the admin's markets: it is named. */
export interface AdminV2FindCampaignOwnerInYourMarkets {
  in_your_markets: true;
  /** Our program's id (the offer `_id`), for View. */
  program_id: string;
  /** The program's name as the program page shows it. */
  program_name: string;
  /** The program's brand; null when that brand was deleted or no longer exists (the link is still taken). */
  brand: AdminV2FindCampaignOwnerBrand | null;
  /** The program's countries as ISO-2 codes, sorted; [] when worldwide or none stored. */
  countries: string[];
  /** True when the program is used in every country. */
  is_worldwide: boolean;
}

/**
 * The holding program is outside the admin's markets: the link is taken, and
 * neither the program nor its brand is named.
 */
export interface AdminV2FindCampaignOwnerOutsideYourMarkets {
  in_your_markets: false;
}

export interface AdminV2FindCampaignOwnerBrand {
  id: string;
  name: string;
}

export interface AdminV2FindCampaignNotFound {
  status: "not_found";
  message: typeof ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE;
}

export interface AdminV2FindCampaignNotSupported {
  status: "not_supported";
  message: typeof ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE;
}

export type AdminV2FindCampaignResponse =
  | AdminV2FindCampaignFound
  | AdminV2FindCampaignNotFound
  | AdminV2FindCampaignNotSupported;

/* ---------- #5486 slice B: brand match per country (boards 4B, 4E, 4F) ---------- */

/**
 * NEW route, `POST`: `support` + brands:manage, like Find. Read only: it
 * writes nothing and logs nothing.
 *
 * Board 4B ("Brand group"): after Find, the page sends the campaign Find
 * returned (`partner` + `campaign_id`) and gets, for each country of the
 * campaign, our brands that match it, each with its reason and at most one
 * Recommended. Boards 4E and 4F (Create new): the page sends the same
 * campaign plus the brand name being typed (and, when given, the shop
 * website names); the same rule then says, per country, which of our brands
 * already carry that name, so no brand is made twice.
 *
 * What is compared ("From the link"):
 * - Name: the partner's offer name (its display name first), or the typed
 *   name, with the partner's programme text removed as the customer list
 *   removes it (#2839: "Shopee TH - CPS" reads "Shopee"), then lower case,
 *   accents folded on Latin letters ("Café" reads "cafe", "Thế" reads
 *   "the"; a letter with no accent to remove, such as đ, stays itself), and
 *   every character that is not a letter, mark or digit a word break
 *   ("@Home" reads "home"). Our brand's name is read the same way, by the
 *   database read too, so a typed name with or without accents finds it.
 * - Website: the program's reviewed shop domains (`merchant_domains`), else
 *   the partner's website (`preview_url`); a partner's tracking host never
 *   counts. Two websites are the same when their site name is: the domain
 *   without its public ending (shopee.co.th, shopee.sg and shopee.com.my are
 *   all "shopee"). A brand's websites are those of its programs the
 *   admin's markets may read (a program the Brands list hides never counts).
 * - Countries: the campaign's countries as ISO-2 codes, in the admin's tab
 *   order; a worldwide campaign brings every market tab, as on the brand
 *   page.
 *
 * Reasons:
 * - `same_name_and_website`: the names are equal and the websites share a
 *   site name.
 * - `similar_name`: any other close name: equal names without a shared
 *   website, the same letters and digits with other spacing or punctuation
 *   ("ShopeeFood", "Shopee Food"), or one name's words starting the other's
 *   ("Shopee", "Shopee Mall"; the shorter at least 3 letters or digits).
 *   Nothing else is matched (no spelling distance).
 *
 * Recommended: per country, at most one candidate, and only a
 * `same_name_and_website` one that is not switched off and that the admin
 * may join (`joinable`, #5549: a country team cannot join a worldwide
 * brand): a brand already in that country first, then the most programs
 * there, then the older brand. A similar name is never Recommended, so the
 * page never ticks it for the admin.
 *
 * Reads: a brand whose whole name reads as the compared one, or as it
 * followed by the partner's market and programme words the name rule
 * removes ("The Body Shop TH", #5549), is always read (up to 50); close
 * names (the same first word, or the same letters) are read up to 100
 * more, in name order.
 *
 * Followed markets: a country outside the admin's markets answers
 * `{ in_your_markets: false }` and names no brand; a brand is listed only
 * when the admin's markets may read it (as on the Brands list). A deleted
 * brand (switched off with no switch-off record, #3981) is never listed; a
 * brand that is only switched off is listed with `switched_off: true`.
 *
 * A campaign already in one of our brands answers `already_added`: Find
 * says which program holds it (board 4D), and the link cannot join another
 * brand. Nothing of ours is read from it.
 */
export const ADMIN_V2_BRAND_MATCH_PATH = "/admin/brand-match";

/** Partners Find returns campaigns for (Impact has no campaign API). */
export const ADMIN_V2_BRAND_MATCH_PARTNERS = [
  "involve",
  "accesstrade",
  "optimise",
] as const;
export type AdminV2BrandMatchPartner =
  (typeof ADMIN_V2_BRAND_MATCH_PARTNERS)[number];

export const ADMIN_V2_BRAND_MATCH_REASONS = [
  "same_name_and_website",
  "similar_name",
] as const;
export type AdminV2BrandMatchReason =
  (typeof ADMIN_V2_BRAND_MATCH_REASONS)[number];

/** Most candidates one country lists, Recommended first. */
export const ADMIN_V2_BRAND_MATCH_MAX_CANDIDATES = 10;
/** The campaign id Find returned: the partner's numeric offer id. */
export const ADMIN_V2_BRAND_MATCH_CAMPAIGN_ID_MAX_LENGTH = 15;
/** Longest typed brand name, as Create brand (`brand_name`). */
export const ADMIN_V2_BRAND_MATCH_NAME_MAX_LENGTH = 120;
/** Most website names, as a program's reviewed shop domains. */
export const ADMIN_V2_BRAND_MATCH_WEBSITES_MAX = 20;
export const ADMIN_V2_BRAND_MATCH_WEBSITE_MAX_LENGTH = 253;

export const ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE =
  "campaign_id must be the campaign id Find returned, digits only.";
export const ADMIN_V2_BRAND_MATCH_BAD_WEBSITE_MESSAGE =
  "Each website must be a website name, like shopee.co.th.";
export const ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE =
  "This link was added before, so it cannot join another brand. Find shows where it is.";

/** `POST /admin/brand-match` body. Any other key is 400. */
export interface AdminV2BrandMatchRequest {
  partner: AdminV2BrandMatchPartner;
  /** `campaign_id` from Find's answer. */
  campaign_id: string;
  /**
   * Create new (4E, 4F): the brand name being typed, trimmed and not empty.
   * Absent: the campaign's own name (4B).
   */
  name?: string;
  /**
   * Create new: the shop website names typed (a full link gives its host).
   * Absent: the campaign's own website; [] compares no website; null is 400.
   */
  websites?: string[];
}

/** What the brands were compared with ("From the link"). */
export interface AdminV2BrandMatchFrom {
  /** The name compared, programme text removed; "" when there is none. */
  name: string;
  /** The website hosts compared, lower case without `www.`; [] when none. */
  websites: string[];
  /** The campaign's countries, ISO-2, in tab order; [] when none stored. */
  countries: string[];
}

/** One of our brands that matches, in one country. */
export interface AdminV2BrandMatchCandidate {
  brand_id: string;
  name: string;
  /** The brand's square logo; "" when none. */
  logo: string;
  /** The country this candidate is listed under (ISO-2). */
  country: string;
  reason: AdminV2BrandMatchReason;
  recommended: boolean;
  /**
   * The brand's programs that work in this country today (its worldwide
   * ones included). 0: the country is new for the brand ("Add to Shopee").
   */
  programs_in_country: number;
  /** Those programs' partner labels ("Involve Asia", "Manual link"), each once, in partner order. */
  partners_in_country: string[];
  /** Switched off (#3981); never Recommended. */
  switched_off: boolean;
  /**
   * #5549: the admin may join a link to this brand, by the join's rule
   * (grouping's): false for a worldwide brand when the admin is a country
   * team, which only head office and region leads change. Listed so the
   * admin sees it exists; never Recommended when false.
   */
  joinable: boolean;
}

/** A country in the admin's markets: its candidates, in order. */
export interface AdminV2BrandMatchCountryInYourMarkets {
  country: string;
  in_your_markets: true;
  /**
   * Recommended first, then same name and website, then brands already in
   * the country, then the most programs there, then A to Z; at most
   * `ADMIN_V2_BRAND_MATCH_MAX_CANDIDATES`. [] when none match.
   */
  candidates: AdminV2BrandMatchCandidate[];
}

/** A country outside the admin's markets: no brand is named. */
export interface AdminV2BrandMatchCountryOutsideYourMarkets {
  country: string;
  in_your_markets: false;
}

export type AdminV2BrandMatchCountry =
  | AdminV2BrandMatchCountryInYourMarkets
  | AdminV2BrandMatchCountryOutsideYourMarkets;

export interface AdminV2BrandMatched {
  status: "matched";
  from: AdminV2BrandMatchFrom;
  /** One entry per country of `from.countries`, in the same order. */
  countries: AdminV2BrandMatchCountry[];
}

/** No synced campaign of this partner has this id (Find's words). */
export interface AdminV2BrandMatchNotFound {
  status: "not_found";
  message: typeof ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE;
}

/** The campaign is already a program of one of our brands. */
export interface AdminV2BrandMatchAlreadyAdded {
  status: "already_added";
  message: typeof ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE;
}

export type AdminV2BrandMatchResponse =
  | AdminV2BrandMatched
  | AdminV2BrandMatchNotFound
  | AdminV2BrandMatchAlreadyAdded;

/* ---------- #5486 slice C: one join with Undo (boards 4C, 4F) ---------- */

/**
 * NEW routes, `POST`: `superadmin`, no catalog permission, as brand grouping
 * (`POST /admin/brand-grouping`) and Attach (`POST /brand/:id/integrations`),
 * because a join moves a partner link into a brand. The admin's markets are
 * followed.
 *
 * Board 4C ("Add to Shopee") and 4F (every country linked): one call joins
 * the campaign Find returned (`partner` + `campaign_id`, as the brand match
 * takes it) to the brand picked in each of its countries, and answers an
 * undo id. The toast's Undo sends that id to the undo route.
 *
 * One program row holds one brand (founder, 4 Nov 2026): every pick names
 * the same brand, and the picks name every country the link works in, each
 * once: the countries the brand match lists (`from.countries`; a worldwide
 * link brings every market tab). The link then joins that brand in all of
 * them. Picks that name different brands are refused, until the data model
 * holds one link in several brands.
 *
 * What a join writes: the program row's `brand_id`, from none to the picked
 * brand. Nothing else of the program changes: not its rates, Max cap,
 * countries, name, logo, status or switch, and no brand route is written. A
 * pending program stays pending and hidden; going live stays on the program
 * page, with its checks. The brand itself is not changed. The join, its
 * record and its Platform activity entry are written together (one
 * transaction once category integrity v2 is active).
 *
 * Create new (4E) is not a join: the page creates the brand first, then
 * joins the link to it. A pick names an existing brand.
 *
 * Request id: a retry with the same `request_id` and the same body answers
 * the first join again (`replayed: true`, the same `undo_id`, its status as
 * it is now) and joins nothing; the same id with another body is 409
 * `BRAND_JOIN_REQUEST_REUSED`. The id is looked up right after the body
 * checks (the first two refusals below). The replay answers only an admin
 * whose markets hold every country of the first join; any other admin gets
 * 403 `BRAND_JOIN_REPLAY_OUT_OF_SCOPE`
 * (`ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE`): the join under that
 * id went through (it may have been undone since), nothing is joined again,
 * and its result is withheld (#4336, the sibling of the member merge's
 * replay 403). The same id with
 * another body is not that join, so outside the markets it keeps the plain
 * out-of-scope 403. Every refusal before the lookup carries no such code.
 *
 * Refusals, in the order the API checks them (`code` lets the page branch;
 * `message` is shown as written):
 * - 400 validation (the pipe's messages; a pick's own message starts with
 *   its place, "picks.0.country must be ..."); picks naming one country
 *   twice.
 * - 400 `BRAND_JOIN_DIFFERENT_BRANDS`: the picks name different brands.
 * - The request id lookup, scope first: the same body outside the markets
 *   is 403 `BRAND_JOIN_REPLAY_OUT_OF_SCOPE`; another body outside the
 *   markets is 403 (no code, `ADMIN_V2_OUT_OF_SCOPE_MESSAGE`); inside them,
 *   a finished join answers again (above) and another body is 409
 *   `BRAND_JOIN_REQUEST_REUSED`.
 * - 404 `BRAND_JOIN_CAMPAIGN_NOT_FOUND`: no synced campaign of this partner
 *   has this id.
 * - 403 (no code, `ADMIN_V2_OUT_OF_SCOPE_MESSAGE`): the link works in a
 *   country outside the admin's markets, or is worldwide for a country
 *   team; nothing outside the markets is named.
 * - 409 `BRAND_JOIN_LINK_HELD`: one of our brands already holds the link
 *   (Find says which).
 * - 400 `BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN`: a pick names a country the
 *   link does not work in. 400 `BRAND_JOIN_COUNTRY_LEFT_OUT`: a country the
 *   link works in has no pick.
 * - 404 `BRAND_JOIN_BRAND_NOT_FOUND`: no such brand.
 * - 403 `BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM`, its own words: a
 *   country team picked a worldwide brand, which only head office and
 *   region leads change (as brand grouping).
 * - 403 (no code): the admin may not change the brand otherwise (as brand
 *   grouping).
 * - 404 `BRAND_JOIN_BRAND_NOT_FOUND`, its own words: the brand was deleted
 *   (switched off with no switch-off record, #3981).
 * - 409 `BRAND_JOIN_BRAND_SWITCHED_OFF`: the brand is switched off; switch
 *   it on first (as brand grouping and Attach).
 * - 409 `BRAND_JOIN_CHANGED`: the link was joined, grouped, approved or
 *   switched, or its countries or worldwide flag changed, or the brand was
 *   deleted or switched off, between the checks and the write. Nothing was joined; of two joins of one link at once,
 *   exactly one wins.
 */
export const ADMIN_V2_BRAND_JOIN_PATH = "/admin/brand-join";

/**
 * NEW route, `POST`, `superadmin`, the admin's markets: Undo of one join.
 * It puts the program back with no brand, exactly as before the join, and
 * writes a Platform activity entry. No time limit, as brand grouping's Undo.
 *
 * Refused, with nothing undone (409 `BRAND_JOIN_UNDO_CHANGED`, words for
 * each), when since the join the program moved to another brand or out of
 * this one, was approved, switched on or switched off, or became a brand
 * route of the brand. 404 `BRAND_JOIN_NOT_FOUND`: no such join. An id that
 * is not one is 400. Undo of a join already undone answers it again
 * (`replayed: true`); of two Undos at once, one undoes and the other
 * answers the result.
 */
export function adminV2BrandJoinUndoPath(undoId: string): string {
  return `${ADMIN_V2_BRAND_JOIN_PATH}/${encodeURIComponent(undoId)}/undo`;
}

/** Most picks one join takes (one per country of the link). */
export const ADMIN_V2_BRAND_JOIN_PICKS_MAX = 50;

/** A client-made id per join: 8 to 64 letters, digits, `_` or `-`. */
export const ADMIN_V2_BRAND_JOIN_REQUEST_ID_PATTERN = "^[A-Za-z0-9_-]{8,64}$";

export const ADMIN_V2_BRAND_JOIN_ERROR_CODES = [
  "BRAND_JOIN_DIFFERENT_BRANDS",
  "BRAND_JOIN_CAMPAIGN_NOT_FOUND",
  "BRAND_JOIN_LINK_HELD",
  "BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN",
  "BRAND_JOIN_COUNTRY_LEFT_OUT",
  "BRAND_JOIN_BRAND_NOT_FOUND",
  "BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM",
  "BRAND_JOIN_BRAND_SWITCHED_OFF",
  "BRAND_JOIN_CHANGED",
  "BRAND_JOIN_REQUEST_REUSED",
  "BRAND_JOIN_REPLAY_OUT_OF_SCOPE",
  "BRAND_JOIN_NOT_FOUND",
  "BRAND_JOIN_UNDO_CHANGED",
] as const;
export type AdminV2BrandJoinErrorCode =
  (typeof ADMIN_V2_BRAND_JOIN_ERROR_CODES)[number];

export const ADMIN_V2_BRAND_JOIN_BAD_REQUEST_ID_MESSAGE =
  "request_id must be 8 to 64 letters, digits, _ or -.";
export const ADMIN_V2_BRAND_JOIN_DUPLICATE_COUNTRY_MESSAGE =
  "Pick each country once.";
/**
 * A pick's country that is not an ISO-2 code. The pipe puts the pick's place
 * in front: "picks.0.country must be an ISO-2 code, e.g. TH.".
 */
export const ADMIN_V2_BRAND_JOIN_BAD_COUNTRY_MESSAGE =
  "country must be an ISO-2 code, e.g. TH.";
export const ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE =
  "A link can be in one brand only for now. Pick the same brand in every country.";
export const ADMIN_V2_BRAND_JOIN_CAMPAIGN_NOT_FOUND_MESSAGE =
  "This partner campaign was not found. Find the link again.";
export const ADMIN_V2_BRAND_JOIN_BRAND_NOT_FOUND_MESSAGE =
  "That brand was not found.";
/**
 * 403 `BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM`. The brand match lists
 * worldwide brands to a country team (and may mark one Recommended), but only
 * head office and region leads change a worldwide brand.
 */
export const ADMIN_V2_BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM_MESSAGE =
  "A country team can't add a link to a worldwide brand. Ask head office, or pick a brand in your country.";
export const ADMIN_V2_BRAND_JOIN_BRAND_DELETED_MESSAGE =
  "That brand was deleted, so the link cannot join it.";
export const ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE =
  "The link changed while you were joining, so nothing was joined. Find the link again.";
export const ADMIN_V2_BRAND_JOIN_REQUEST_REUSED_MESSAGE =
  "This request id was already used for a different join, so nothing was joined.";
/**
 * 403 `BRAND_JOIN_REPLAY_OUT_OF_SCOPE` (#4336): a retry of a join that went
 * through, by an admin whose markets no longer hold every country of it.
 * Unlike every other 403 here it is not "nothing was joined": the join ran,
 * and only its result (its brand, countries, undo id and status) is
 * withheld. The join may have been undone since, so the words hold for both
 * and the answer is the same for both: it never says the link is in the
 * brand now (review round 1 L4 on #5717). It names nothing outside the
 * admin's markets.
 */
export const ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE =
  "An earlier send of this request already joined the link, so nothing was joined again. What it did, and whether it was undone since, can't be shown: the join covers a country that is now outside your assigned markets.";
export const ADMIN_V2_BRAND_JOIN_BAD_ID_MESSAGE = "Invalid join id.";
export const ADMIN_V2_BRAND_JOIN_NOT_FOUND_MESSAGE = "That join was not found.";
export const ADMIN_V2_BRAND_JOIN_UNDO_MOVED_MESSAGE =
  "The link moved since the join, so nothing was undone.";
export const ADMIN_V2_BRAND_JOIN_UNDO_STATE_CHANGED_MESSAGE =
  "The link was approved, switched on or switched off since the join, so nothing was undone. Change it on its program page.";

/** 400 `BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN`. */
export function adminV2BrandJoinCountryNotInCampaignMessage(
  country: string,
): string {
  return `This link does not work in ${country}, so it cannot join a brand there.`;
}

/** 400 `BRAND_JOIN_COUNTRY_LEFT_OUT`: the link's countries with no pick. */
export function adminV2BrandJoinCountryLeftOutMessage(
  countries: readonly string[],
): string {
  return `Pick the brand in ${countries.join(", ")} too. A link is in one brand, so it joins that brand in every country it works in.`;
}

/** 409 `BRAND_JOIN_BRAND_SWITCHED_OFF`. */
export function adminV2BrandJoinBrandSwitchedOffMessage(
  brandName: string,
): string {
  return `${brandName || "That brand"} is switched off. Switch it on before adding links.`;
}

/** 409 `BRAND_JOIN_CHANGED`, when the brand went off during the join. */
export function adminV2BrandJoinBrandChangedMessage(brandName: string): string {
  return `${brandName || "That brand"} was deleted or switched off while you were joining, so nothing was joined.`;
}

/** 409 `BRAND_JOIN_UNDO_CHANGED`, when the link is now a brand route. */
export function adminV2BrandJoinUndoRoutedMessage(brandName: string): string {
  return `The link is now a brand route of ${brandName || "the brand"}. Remove that route first, then Undo.`;
}

/** One country's pick: the brand the link joins there (ISO-2, uppercase). */
export interface AdminV2BrandJoinPick {
  country: string;
  brand_id: string;
}

/** `POST /admin/brand-join` body. Any other key is 400. */
export interface AdminV2BrandJoinRequest {
  partner: AdminV2BrandMatchPartner;
  /** `campaign_id` from Find's answer. */
  campaign_id: string;
  /** One per country of the link, each naming the same brand. */
  picks: AdminV2BrandJoinPick[];
  /** Made by the page once per join; a retry sends it again. */
  request_id: string;
}

export const ADMIN_V2_BRAND_JOIN_STATUSES = ["joined", "undone"] as const;
export type AdminV2BrandJoinStatus =
  (typeof ADMIN_V2_BRAND_JOIN_STATUSES)[number];

/** One join, as it stands now. */
export interface AdminV2BrandJoin {
  /** What Undo takes: `adminV2BrandJoinUndoPath(undo_id)`. */
  undo_id: string;
  request_id: string;
  partner: AdminV2BrandMatchPartner;
  campaign_id: string;
  /** Our program row that joined (the partner's synced campaign row). */
  program_id: string;
  brand_id: string;
  /** The brand's name when the link joined it. */
  brand_name: string;
  /** The countries the link joined the brand in, ISO-2, in tab order. */
  countries: string[];
  status: AdminV2BrandJoinStatus;
  joined_at: string;
  /** null until undone. */
  undone_at: string | null;
}

/** What both routes answer, 200. */
export interface AdminV2BrandJoinResponse {
  join: AdminV2BrandJoin;
  /** true: this answers an earlier join or Undo again; nothing was written. */
  replayed: boolean;
}

/* ---------- BE-16 (#4216): search rule clash (page 35) ---------- */

/**
 * NEW route, `POST`: `support` + brands:manage, as
 * `POST /admin/search/rules`. Dry-run for the rule being typed or edited:
 * returns every other active rule that shares a keyword, and which rule
 * members see for that word. Create and update of `/admin/search/rules`
 * gain the same `clashes` key once #4216 lands (additive; today's body is
 * the rule alone). Path confirmed on #4216.
 *
 * Canvas words → API treatments (`SEARCH_RULE_TREATMENTS`):
 * Hidden → `blocked`; Shows first → `pinned`; Moves up → `boost`.
 *
 * Who members see for one shared word (proposal pinned here):
 * 1. an active `blocked` rule wins over every other treatment;
 * 2. else an active `pinned` rule: higher `weight` first, then the older
 *    rule (`created_at` ascending);
 * 3. else an active `boost` rule: higher `weight` first, then older.
 * A draft's own keywords are matched against every other active rule;
 * when `rule_id` is set (edit), that rule is left out of the others.
 */
export const ADMIN_V2_SEARCH_RULE_CLASH_CHECK_PATH =
  "/admin/search/rules/clash-check";

/** Same closed list as `apps/api/src/admin/search/search-rule.contract.ts`. */
export const ADMIN_V2_SEARCH_RULE_TREATMENTS = [
  "pinned",
  "boost",
  "blocked",
] as const;
export type AdminV2SearchRuleTreatment =
  (typeof ADMIN_V2_SEARCH_RULE_TREATMENTS)[number];

/** Longest keyword list the DTO accepts (today's create rule). */
export const ADMIN_V2_SEARCH_RULE_KEYWORDS_MAX = 50;
/** Longest one keyword after trim and lower-case. */
export const ADMIN_V2_SEARCH_RULE_KEYWORD_MAX_LENGTH = 64;

/**
 * `POST /admin/search/rules/clash-check` body. Any other key is 400.
 * `offer_id` and `treatment` are required so the winner for a new rule can
 * be named; `keywords` may be empty (then `clashes` is empty).
 */
export interface AdminV2SearchRuleClashCheckRequest {
  offer_id: string;
  treatment: AdminV2SearchRuleTreatment;
  /** Trimmed, lower-cased, de-duplicated as `normalizeSearchRuleKeywords`. */
  keywords: string[];
  /** Weight for `pinned` / `boost`; ignored for `blocked`. */
  weight?: number;
  /** When editing an existing rule, its id so it is not listed as a clash. */
  rule_id?: string;
}

/** One active rule that shares a keyword with the draft. */
export interface AdminV2SearchRuleClashPeer {
  id: string;
  offer_id: string;
  /** Display name when the offer is still linked; "" when missing. */
  offer_name: string;
  treatment: AdminV2SearchRuleTreatment;
  /** Present for `pinned` and `boost`; null for `blocked`. */
  weight: number | null;
  /** ISO 8601; used when two peers share a treatment and weight. */
  created_at: string;
}

/**
 * One keyword where the draft and at least one other active rule overlap.
 * `winner` is who members see for that word (the draft, or a peer).
 */
export interface AdminV2SearchRuleClash {
  keyword: string;
  /** True when the draft wins this keyword under the order above. */
  draft_wins: boolean;
  winner: AdminV2SearchRuleClashPeer | AdminV2SearchRuleClashDraftWinner;
  /** Every other active rule that also holds this keyword, winner first. */
  others: AdminV2SearchRuleClashPeer[];
}

/** The draft itself, when it wins a keyword (no stored id yet on create). */
export interface AdminV2SearchRuleClashDraftWinner {
  id: null;
  offer_id: string;
  offer_name: string;
  treatment: AdminV2SearchRuleTreatment;
  weight: number | null;
  created_at: null;
}

export interface AdminV2SearchRuleClashCheckResponse {
  clashes: AdminV2SearchRuleClash[];
}

/* ---------- BE-26 (#4365): brand countries, regions, slug, upsize currency ---------- */

/**
 * NEW route, `GET`, `viewer`: every country the Create brand / brand country
 * picker shows, grouped by region. Launch markets sit under Southeast Asia
 * today (`sea`); a registry country no region names is listed last under
 * ADMIN_V2_OTHER_COUNTRIES_REGION, so every code a brand can hold can be
 * shown. Path confirmed on #4365.
 */
export const ADMIN_V2_COUNTRIES_WITH_REGIONS_PATH =
  "/admin/countries-with-regions";

/** The last group: registry countries no admin region names, by name. */
export const ADMIN_V2_OTHER_COUNTRIES_REGION = {
  slug: "other",
  label: "Other countries",
} as const;

export interface AdminV2CountryWithRegionItem {
  /** ISO-3166-1 alpha-2. */
  iso2: string;
  name: string;
}

export interface AdminV2CountryRegionGroup {
  /** Stable slug (`sea`, …). */
  slug: string;
  label: string;
  countries: AdminV2CountryWithRegionItem[];
}

export interface AdminV2CountriesWithRegionsResponse {
  regions: AdminV2CountryRegionGroup[];
}

/**
 * NEW route, `PUT`: `support` + brands:manage and the admin's markets, as
 * other brand writes. Replaces the brand's country list. An empty list means
 * worldwide (today's `is_global`). Each code is ISO-2; unknown codes are 400.
 * A save whose list changed since it was read is 409
 * (ADMIN_V2_BRAND_COUNTRIES_CHANGED_MESSAGE), unless the list is already the
 * one sent (a double click, a retry), which is 200. Path confirmed on #4365.
 */
export function adminV2BrandCountriesPath(brandId: string): string {
  return `/brand/${encodeURIComponent(brandId)}/countries`;
}

export const ADMIN_V2_BRAND_COUNTRIES_BAD_CODE_MESSAGE =
  "Pick a country as an ISO-2 code, e.g. TH.";
export const ADMIN_V2_BRAND_COUNTRIES_NOT_FOUND_MESSAGE = "Brand not found.";
/** 409: another save changed the list between the read and the write. */
export const ADMIN_V2_BRAND_COUNTRIES_CHANGED_MESSAGE =
  "The brand countries changed since you opened them. Reload and try again.";

/** `PUT /brand/:id/countries` body. Any other key is 400. */
export interface AdminV2BrandCountriesRequest {
  /** ISO-2 codes; empty = worldwide. Duplicates are dropped, order kept. */
  countries: string[];
}

export interface AdminV2BrandCountriesResponse {
  id: string;
  countries: string[];
  /** True when `countries` is empty (worldwide). */
  worldwide: boolean;
}

/**
 * NEW route, `GET`, `viewer` like the catalog shop slug check: whether
 * Create brand / brand save would accept `shop_slug`. Format is lowercase
 * letters, numbers and hyphens only (no leading/trailing hyphen); other
 * characters are `invalid_format`, not folded. Path confirmed on #4365.
 */
export const ADMIN_V2_BRAND_SHOP_SLUG_CHECK_PATH = "/brand/shop-slug-check";
export const ADMIN_V2_BRAND_SHOP_SLUG_MAX_LENGTH = 120;

export const ADMIN_V2_BRAND_SHOP_SLUG_REFUSALS = [
  "taken",
  "empty",
  "invalid_format",
] as const;
export type AdminV2BrandShopSlugRefusal =
  (typeof ADMIN_V2_BRAND_SHOP_SLUG_REFUSALS)[number];

export interface AdminV2BrandShopSlugCheckQuery {
  /** What the admin typed; at most 120 characters. */
  slug: string;
  /** The brand being edited, so its own slug reads as free. */
  brand_id?: string;
}

export interface AdminV2BrandShopSlugCheck {
  /** Lower case as typed after trim; not re-folded when invalid. */
  slug: string;
  available: boolean;
  /** Why it is not available; null when it is. */
  reason: AdminV2BrandShopSlugRefusal | null;
}

/**
 * Create brand / brand save: categories must come from the category list
 * (`GET /offer/admin/category/list`). An unknown name or id is 400 with
 * this message. Path stays today's `POST /brand` / brand update (#4365).
 */
export const ADMIN_V2_UNKNOWN_CATEGORY_MESSAGE =
  "Pick a category from the list.";

/**
 * NEW field on today's program / offer write (path confirmed on #4365): the
 * ISO-4217 currency for `upsize_max_cap`. Cashback Max cap keeps
 * `max_cap_currency`.
 *
 * The payout compares the upsize cap, a plain number, with the purchase as it
 * is paid out. A THB purchase stays THB; a purchase in any other currency is
 * converted to USD when it comes in (the API's `normalizeConversionCurrency`).
 * So the cap is in THB on a THB program and in USD on every other one, the
 * same rule as the base Max cap (#2849): `adminV2MaxCapCurrency`.
 *
 * The currency is derived from the program's `currency` on read
 * (`adminV2UpsizeMaxCapCurrencyOf`) and never stored, so a partner resync
 * that changes the program currency cannot leave a stale one behind. A write
 * sends it only to have it checked (`checkAdminV2UpsizeMaxCapCurrency`), and
 * must send it with a positive cap.
 */
export const ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MESSAGE =
  "Pick a currency for the upsize Max cap, e.g. THB.";
export const ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MAX_LENGTH = 3;

/**
 * #4365, review round 5: the 400 for a positive upsize Max cap sent with no
 * `upsize_max_cap_currency`. Both admin upsize saves send the currency with a
 * positive cap, so only a page loaded before they did (a tab left open
 * across the deploy) sends a cap without it. That page's help pointed at the
 * partner cap in the program's own currency, so its number may be in the
 * wrong one: 140000 typed from a VND partner cap pays out as a 140,000 USD
 * cap. The admin reloads, checks the cap against the currency shown, and
 * saves again. On the API error filter's allowlist.
 */
export const ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_CODE =
  "UPSIZE_MAX_CAP_CURRENCY_REQUIRED";
export const ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_MESSAGE =
  "This page is out of date. Reload it, check the upsize Max cap against the currency it shows, then save again.";

/** The two currencies a purchase is paid out in (the API's ledger currencies). */
export type AdminV2MaxCapCurrency = "THB" | "USD";

/**
 * #2849, #4365: the currency a program's Max cap and upsize Max cap are
 * checked in. THB, or a blank currency (a purchase with none is counted as
 * THB), stays THB; every other currency is converted to USD when the
 * purchase comes in, so the cap is in USD.
 */
export function adminV2MaxCapCurrency(
  programCurrency: unknown,
): AdminV2MaxCapCurrency {
  const code = String(programCurrency ?? "")
    .trim()
    .toUpperCase();
  return !code || code === "THB" ? "THB" : "USD";
}

/**
 * #5438: the currency a program's Max cap and upsize Max cap were typed in.
 * The API records it on the program (`cap_currency`) once a partner sync
 * keeps or moves a capped program's currency between THB and another, so
 * the caps keep their own currency while the program's `currency` follows
 * the partner. With nothing recorded it is `adminV2MaxCapCurrency` of the
 * program's currency, as before.
 */
export function adminV2ProgramCapCurrency(program: {
  currency?: unknown;
  cap_currency?: unknown;
}): AdminV2MaxCapCurrency {
  return program.cap_currency === "THB" || program.cap_currency === "USD"
    ? program.cap_currency
    : adminV2MaxCapCurrency(program.currency);
}

/** A cap the payout applies: a number above 0. 0, below 0 or none is no cap. */
function isPositiveCap(cap: unknown): boolean {
  return typeof cap === "number" && Number.isFinite(cap) && cap > 0;
}

/**
 * #4365: the currency of a program's upsize Max cap, read from the program as
 * it is now: `adminV2MaxCapCurrency` of its `currency` with a positive cap,
 * null with none.
 */
export function adminV2UpsizeMaxCapCurrencyOf(program: {
  upsize_max_cap?: unknown;
  currency?: unknown;
}): AdminV2MaxCapCurrency | null {
  return isPositiveCap(program.upsize_max_cap)
    ? adminV2MaxCapCurrency(program.currency)
    : null;
}

/** A sent upsize Max cap currency the payout does not count the cap in (400). */
export function adminV2UpsizeMaxCapCurrencyMismatchMessage(
  capCurrency: AdminV2MaxCapCurrency,
): string {
  return `Use ${capCurrency} for this program's upsize Max cap: its purchases are paid out in ${capCurrency}.`;
}

/**
 * Fields the program write takes for the upsize Max cap. The currency is
 * checked and never stored; read it with `adminV2UpsizeMaxCapCurrencyOf`.
 */
export interface AdminV2UpsizeMaxCapCurrencyFields {
  upsize_max_cap?: number | null;
  /** ISO-4217, any case; checked against `adminV2MaxCapCurrency`. */
  upsize_max_cap_currency?: string | null;
}

/**
 * Whether a program write's upsize Max cap and its currency may go through.
 * A refusal is a 400 with `message`, and with `code` when it has one.
 */
export type AdminV2UpsizeMaxCapCurrencyCheck =
  | { ok: true }
  | {
      ok: false;
      message: string;
      code?: typeof ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_CODE;
    };

/**
 * #4365: the one check the API (`PATCH /admin/update-offer/:id`) and the
 * admin mock apply to the upsize Max cap's currency. Nothing is stored.
 *
 * - A positive cap sent with no `upsize_max_cap_currency` is refused with
 *   ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_CODE and its message (review
 *   round 5): both admin upsize saves send the currency with a positive
 *   cap, so only a page from before they did sends one without it.
 * - A write that sends no currency and no positive cap passes: a cap of 0,
 *   a cleared cap, or a save that leaves the cap alone.
 * - A sent currency must be three letters in any case, else refused with
 *   ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MESSAGE.
 * - A sent currency with no positive upsize Max cap after the write (null,
 *   0 or none): passes.
 * - A positive cap and a sent empty or null currency: refused.
 * - A positive cap and a sent currency: it must be the program's
 *   `adminV2MaxCapCurrency` (USD on a VND program, never VND); another is
 *   refused (`adminV2UpsizeMaxCapCurrencyMismatchMessage`).
 */
export function checkAdminV2UpsizeMaxCapCurrency(input: {
  /** The cap on the write: undefined when the key is not sent. */
  sentCap: number | null | undefined;
  /** The currency on the write: undefined when the key is not sent. */
  sentCurrency: string | null | undefined;
  storedCap: unknown;
  /** The program's `currency`. */
  programCurrency: unknown;
}): AdminV2UpsizeMaxCapCurrencyCheck {
  if (input.sentCurrency === undefined) {
    return isPositiveCap(input.sentCap)
      ? {
          ok: false,
          code: ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_CODE,
          message: ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_MESSAGE,
        }
      : { ok: true };
  }
  const raw =
    typeof input.sentCurrency === "string" ? input.sentCurrency.trim() : "";
  const sent = raw.toUpperCase();
  if (raw && !/^[A-Z]{3}$/.test(sent)) {
    return { ok: false, message: ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MESSAGE };
  }
  const capAfter =
    input.sentCap !== undefined ? input.sentCap : input.storedCap;
  const currency = adminV2UpsizeMaxCapCurrencyOf({
    upsize_max_cap: capAfter,
    currency: input.programCurrency,
  });
  if (currency === null) return { ok: true };
  if (!raw) {
    return { ok: false, message: ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MESSAGE };
  }
  return sent === currency
    ? { ok: true }
    : {
        ok: false,
        message: adminV2UpsizeMaxCapCurrencyMismatchMessage(currency),
      };
}

/* ---------- #5438 slice 3: accept a partner currency a sync kept out ---------- */

/**
 * #5438 slice 3 (founder decision C, 4 Nov 2026): the partner currency a
 * partner sync kept a capped program out of, as the API stores it on the
 * program (`partner_currency_held`): the partner's code, the program's own
 * code it kept (both `""` when blank), and when it was first kept.
 */
export interface AdminV2PartnerCurrencyHeld {
  currency: string;
  kept: string;
  since: string | Date;
}

function currencyCodeOf(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toUpperCase();
}

/**
 * A held code the page can accept: blank, or three letters (ISO 4217), the
 * DTO's limit too (review round 1, L4). Any other is no held currency.
 */
const HELD_CODE = /^(?:[A-Z]{3})?$/;

/**
 * The held partner currency the program page offers to accept, or null. A
 * record counts only while it still describes the program: it kept the
 * program's current currency, and the partner's currency counts the caps
 * in the other cap currency (`adminV2MaxCapCurrency`). A record a later
 * sync made stale (the switch was off, or the partner went back) is null,
 * so the page never offers an accept the API would refuse.
 */
export function adminV2PartnerCurrencyHeldOf(program: {
  currency?: unknown;
  partner_currency_held?: unknown;
}): AdminV2PartnerCurrencyHeld | null {
  const held = program.partner_currency_held;
  if (!held || typeof held !== "object" || Array.isArray(held)) return null;
  const { currency, kept, since } = held as Record<string, unknown>;
  if (typeof currency !== "string" || typeof kept !== "string") return null;
  if (!HELD_CODE.test(currencyCodeOf(currency))) return null;
  if (!HELD_CODE.test(currencyCodeOf(kept))) return null;
  if (currencyCodeOf(kept) !== currencyCodeOf(program.currency)) return null;
  if (adminV2MaxCapCurrency(currency) === adminV2MaxCapCurrency(kept)) {
    return null;
  }
  return {
    currency: currencyCodeOf(currency),
    kept: currencyCodeOf(kept),
    since: since instanceof Date || typeof since === "string" ? since : "",
  };
}

/** `PATCH` here accepts the held partner currency, with the caps again. */
export function adminV2PartnerCurrencyAcceptPath(offerId: string): string {
  return `/admin/offer/${encodeURIComponent(offerId)}/partner-currency`;
}

/**
 * The 409 when the program no longer holds the partner currency the page
 * sent: a sync cleared or changed it, or the currency moved, since the page
 * read the program. Nothing was saved. On the API error filter's allowlist.
 */
export const ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_CODE =
  "PARTNER_CURRENCY_NOT_HELD";
export const ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_MESSAGE =
  "This program no longer waits on that partner currency, so nothing was saved. Reload the program to see its currency now.";

/**
 * Review round 1, M1: the same 409 while PROGRAM_CAP_CURRENCY_GUARD_ENABLED
 * is not `1`. Off and in dry-run no sync keeps a currency, so a record left
 * from an earlier `1` describes nothing, and an accept would be undone by
 * the next sync, which writes the partner's currency over the caps.
 */
export const ADMIN_V2_PARTNER_CURRENCY_GUARD_OFF_MESSAGE =
  "The currency guard is not on, so no partner currency is waiting to be accepted. Nothing was saved.";

/** The body of `PATCH /admin/offer/:id/partner-currency`. */
export interface AdminV2PartnerCurrencyAcceptBody {
  /** The held partner currency, as the page shows it (any case). */
  currency: string;
  /** The Max cap typed again in the new cap currency; 0 turns it off. */
  max_cap?: number | null;
  /** The upsize Max cap typed again in the new cap currency; 0 is none. */
  upsize_max_cap?: number | null;
}

export type AdminV2PartnerCurrencyAcceptCheck =
  | {
      ok: true;
      /** What one write saves: the currency, its caps' currency and every cap sent. */
      write: {
        currency: string;
        cap_currency: AdminV2MaxCapCurrency;
        max_cap?: number | null;
        upsize_max_cap?: number | null;
      };
      held: AdminV2PartnerCurrencyHeld;
    }
  | {
      ok: false;
      status: 400 | 409;
      code?: typeof ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_CODE;
      message: string;
    };

const ACCEPT_CAPS = [
  ["max_cap", "Max cap"],
  ["upsize_max_cap", "Upsize Max cap"],
] as const;

/** A cap typed again: up to 7 digits and 2 decimals, as the program page takes it. */
const CAP_AGAIN = /^\d{1,7}(?:\.\d{1,2})?$/;

/** The 400 for a cap the program has that the accept did not type again. */
export function adminV2PartnerCurrencyCapRequiredMessage(
  label: "Max cap" | "Upsize Max cap",
  capCurrency: AdminV2MaxCapCurrency,
): string {
  return `Type the ${label} again in ${capCurrency}. Type 0 to turn it off.`;
}

/**
 * #5438 slice 3: the one check the API (`PATCH /admin/offer/:id/partner-
 * currency`) and the admin mock apply to an accept. Nothing is written here.
 *
 * - The guard must be at `1` (`guardOn`), else 409
 *   ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_CODE with
 *   ADMIN_V2_PARTNER_CURRENCY_GUARD_OFF_MESSAGE (review round 1, M1).
 * - The program must hold a partner currency (`adminV2PartnerCurrencyHeldOf`)
 *   and the body must name it (any case), else the same 409.
 * - A cap sent must be a number of 0 or more (0 turns it off) with up to 7
 *   digits and 2 decimals, as the page takes it (review round 1, L3), or null.
 * - Every cap the program has now (above 0) must be sent again as a number:
 *   the decision is that an admin accepts by re-entering the caps in the new
 *   currency, and the old number was typed in the old one.
 * - The write is the held currency, its caps' currency
 *   (`adminV2MaxCapCurrency` of it) and the caps sent, saved together.
 */
export function checkAdminV2PartnerCurrencyAccept(input: {
  program: {
    currency?: unknown;
    partner_currency_held?: unknown;
    max_cap?: unknown;
    upsize_max_cap?: unknown;
  };
  body: {
    currency?: unknown;
    max_cap?: unknown;
    upsize_max_cap?: unknown;
  };
  /** PROGRAM_CAP_CURRENCY_GUARD_ENABLED is `1`. */
  guardOn: boolean;
}): AdminV2PartnerCurrencyAcceptCheck {
  if (!input.guardOn) {
    return {
      ok: false,
      status: 409,
      code: ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_CODE,
      message: ADMIN_V2_PARTNER_CURRENCY_GUARD_OFF_MESSAGE,
    };
  }
  const held = adminV2PartnerCurrencyHeldOf(input.program);
  if (!held || currencyCodeOf(input.body.currency) !== held.currency) {
    return {
      ok: false,
      status: 409,
      code: ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_CODE,
      message: ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_MESSAGE,
    };
  }
  const capCurrency = adminV2MaxCapCurrency(held.currency);
  const write: {
    currency: string;
    cap_currency: AdminV2MaxCapCurrency;
    max_cap?: number | null;
    upsize_max_cap?: number | null;
  } = { currency: held.currency, cap_currency: capCurrency };
  for (const [field, label] of ACCEPT_CAPS) {
    let sent = input.body[field];
    if (sent !== undefined && sent !== null) {
      if (typeof sent !== "number" || !Number.isFinite(sent)) {
        return {
          ok: false,
          status: 400,
          message: `${label} must be a number.`,
        };
      }
      if (sent < 0) {
        return {
          ok: false,
          status: 400,
          message: `${label} cannot be negative`,
        };
      }
      // -0 is 0.
      if (sent === 0) sent = 0;
      if (!CAP_AGAIN.test(String(sent))) {
        return {
          ok: false,
          status: 400,
          message: `${label}: up to 7 digits and 2 decimals.`,
        };
      }
    }
    if (isPositiveCap(input.program[field]) && typeof sent !== "number") {
      return {
        ok: false,
        status: 400,
        message: adminV2PartnerCurrencyCapRequiredMessage(label, capCurrency),
      };
    }
    if (sent !== undefined) write[field] = sent as number | null;
  }
  return { ok: true, write, held };
}

/* ---------- BE-26 fee (#4969): a program's GoGoCash fee mode ---------- */

/**
 * NEW field on today's program write (`PATCH /admin/update-offer/:id`) and
 * on the program read (`GET /offer/admin/:id`): how the program's member
 * rate (Cashback, `commission_store`) relates to the partner's rate.
 *
 * - `auto`: the admin types the partner's rate, and members get it after
 *   Fee Structure's fee (partner x (1 - fee), cut to 2 decimals).
 * - `manual`: members get exactly the rate the admin types (founder
 *   decision, 1 Nov 2026, option A). With PROGRAM_MANUAL_FEE_ENABLED=1 on
 *   the API, no partner resync ever writes that rate, and the activity log
 *   flags the program when the partner's new rate puts it above the
 *   member-rate limit (`offer.member_rate.above_partner`).
 *
 * A program that never saved a mode reads as `auto`
 * (`adminV2ProgramFeeModeOf`). Any other value on the write is 400. The mode
 * never changes what a purchase pays: that stays the partner's payout x
 * (1 - fee), capped and cut (#3106).
 */
export const ADMIN_V2_PROGRAM_FEE_MODES = ["auto", "manual"] as const;
export type AdminV2ProgramFeeMode = (typeof ADMIN_V2_PROGRAM_FEE_MODES)[number];

/** The program read and write field. Absent on the read means `auto`. */
export interface AdminV2ProgramFeeModeFields {
  fee_mode?: AdminV2ProgramFeeMode;
}

/** A program's fee mode as stored: `manual` only when saved so, else `auto`. */
export function adminV2ProgramFeeModeOf(program: {
  fee_mode?: unknown;
}): AdminV2ProgramFeeMode {
  return program.fee_mode === "manual" ? "manual" : "auto";
}

/* ---------- BE-18 (#4232): Send back with a note (page 50) ---------- */

/**
 * NEW route, `POST`: `approver` + `notification:approve`, as
 * `POST /admin/notification-campaigns/:id/approve` (D5). Returns the campaign
 * to `draft` with the note, who and when; clears any approval. The writer
 * sees the note. One Platform activity entry. Path confirmed on #4232.
 */
export function adminV2CampaignSendBackPath(campaignId: string): string {
  return `/admin/notification-campaigns/${encodeURIComponent(campaignId)}/send-back`;
}

/** Longest send-back note (same ceiling as a retract reason). */
export const ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_MAX_LENGTH = 200;
export const ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_REQUIRED_MESSAGE =
  "Say why the campaign is sent back.";
export const ADMIN_V2_CAMPAIGN_SEND_BACK_NOT_FOUND_MESSAGE =
  "Campaign not found";
export const ADMIN_V2_CAMPAIGN_SEND_BACK_NOT_WAITING_MESSAGE =
  "Only a campaign waiting for approval can be sent back.";

/**
 * `POST .../send-back` body. Any other key is 400. `expected_updated_at` is
 * the `updated_at` on the approver's screen, as Approve uses it.
 */
export interface AdminV2CampaignSendBackRequest {
  /** Trimmed; required; at most 200 characters. */
  note: string;
  /** ISO-8601; when set, a change since load is 409. */
  expected_updated_at?: string;
}

/** Who sent the campaign back, kept on the draft for the writer. */
export interface AdminV2CampaignSendBackRecord {
  note: string;
  /** The admin's name as recorded: their email, else their username. */
  by: string;
  /** ISO 8601. */
  at: string;
}

/**
 * Answer after a send-back. `campaign` is the full admin campaign with
 * `status: "draft"`, approval cleared, and `send_back` set. A second
 * approval or a later edit clears `send_back`.
 */
export interface AdminV2CampaignSendBackResponse {
  campaign: NotificationCampaign & {
    status: "draft";
    send_back: AdminV2CampaignSendBackRecord;
  };
  changed: boolean;
}

/* ---------- #4537: each country's program order (Brands page 2A) ---------- */

/**
 * NEW route, `PUT`: `superadmin`, the same roles as today's
 * `PUT /admin/brand-pages/:brand/:country/main-link`, and the admin's
 * markets. Moves one program to a place in one country's order (0 = Primary,
 * 1 = 2nd and so on); the programs between shift by one. Answers the brand
 * page (`GET /admin/brand-pages/:brand/:country`), whose programs then carry
 * `place` and come in the order.
 *
 * Customers get the Primary. Once an order is saved, when the Primary stops
 * working (switched off, paused by the partner, cashback not allowed, taps
 * failing) they get the next live program in the order that "Partner allows
 * cashback" was answered Yes for, even on another partner.
 *
 * Refusals: 400 on the All tab (an order is per country); 400 a place past
 * the last program; 404 a program that is not part of this brand in this
 * country; 409 when the program that would be Primary is not live, the
 * partner does not allow cashback on it, or "Partner allows cashback" is not
 * answered (`code` CASHBACK_ALLOWED_UNANSWERED), the same checks as Make main
 * link; 409 a move other than to Primary while the country has no Primary.
 */
export function adminV2BrandProgramOrderPath(
  brandId: string,
  country: string,
): string {
  return `/admin/brand-pages/${encodeURIComponent(brandId)}/${encodeURIComponent(country)}/order`;
}

/** The highest place the route accepts (`@Max`); a brand has far fewer. */
export const ADMIN_V2_BRAND_PROGRAM_ORDER_MAX_PLACE = 99;

/** `PUT .../order` body. Any other key is 400. */
export interface AdminV2BrandProgramOrderRequest {
  /** The program (offer `_id`) to move. */
  offer_id: string;
  /** 0 = Primary, 1 = 2nd, and so on. */
  place: number;
}

/* ---------- BE-19 (#4971): one invite code's journeys (page 46, board 1B) ---------- */

/**
 * NEW route, `GET`, `viewer`, Thailand only, as `GET /admin/referral-funnel`
 * beside it: search one invite code and read, for each friend who OPENED IT
 * BEFORE JOINING and whose account was made in the last
 * `ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS` days, that friend's steps with
 * their times. Founder privacy call (1 Nov 2026, on #4971): joined friends
 * only. A visitor who opened the link and never joined has no member record
 * and is counted on the funnel, never listed.
 *
 * - Opened before joining is not the same as credited to this code. Signing
 *   up stamps every invite the phone opened before the account existed, so a
 *   friend who opened two members' invites is listed under both codes; only
 *   one of them (`User.referred_by`) holds the credit. The answer does not
 *   say which.
 * - A link opened after the account was made is an existing member tapping a
 *   friend's share, never a join, and is not listed (the reconciler's rule,
 *   #2819). Nor is a row with no first-opened time, or a friend whose account
 *   has no creation time: nothing proves either one.
 *
 * - The code is read as sign-up reads it: upper case, spaces and dashes
 *   dropped, O read as 0, I and L read as 1; it must then be 6 characters.
 *   A member's 24-character id (the value of a `referral_id` link) also
 *   reads. A friend who came in on the inviter's `referral_id` link is listed
 *   under the inviter's code, and the other way round. Anything else is 400
 *   `ADMIN_V2_INVITE_CODE_BAD_MESSAGE`; a code nobody joined through answers
 *   no journeys (it does not say whether the code exists).
 * - Only friends whose market is Thailand (or unset, read as Thailand) are
 *   listed. An admin whose markets leave out Thailand gets 403 "This record
 *   is outside your assigned markets."; an admin with no markets gets the
 *   answer with no journeys.
 * - Times before the join show only for a friend who accepted cookies
 *   (`consent_granted`, founder rule, 15 Sep): for any other friend every
 *   `reached_at`, `first_seen_at` and `last_seen_at` is null. `joined_at`
 *   (when the account was made) always shows.
 * - Each search writes one admin access-log entry,
 *   `ADMIN_V2_INVITE_CODE_JOURNEYS_READ_ACTION`: the journey count, the
 *   friends' member ids, the member id of the inviter whose invite was
 *   searched (when a member holds it, even when nobody is listed) and the
 *   kind and length of what was typed, never the code. The inviter is never
 *   in the answer. If that entry cannot be written, the search fails.
 * - One search reads at most `ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX` of the
 *   code's joined rows, the latest first. When more are on record,
 *   `total_capped` is true and `total` is a floor: show it as "N or more".
 * - Rate limited like `GET /admin/referrals` (60 a minute). Not readable
 *   through the admin MCP. No export.
 *
 * Field case: snake_case, as the referral module answers.
 */
export const ADMIN_V2_INVITE_CODE_JOURNEYS_PATH =
  "/admin/referral-funnel/journeys";
/** The access-log action each search writes (the API's `ADMIN_READ_ACTIONS`). */
export const ADMIN_V2_INVITE_CODE_JOURNEYS_READ_ACTION =
  "referral.invite_code_searched";
/** The record window: a visitor's trail deletes 90 days after the last click. */
export const ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS = 90;
/** The most journeys one answer lists, most recent join first. */
export const ADMIN_V2_INVITE_CODE_JOURNEYS_MAX = 50;
/** The most joined rows one search reads; past it `total_capped` is true. */
export const ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX = 500;
/** The longest `code` the DTO accepts (`@MaxLength`), before it is read. */
export const ADMIN_V2_INVITE_CODE_MAX_LENGTH = 64;
/** The 400 for a `code` that does not read as an invite code. */
export const ADMIN_V2_INVITE_CODE_BAD_MESSAGE =
  "Type a whole invite code, e.g. 4PLZ8N.";

/**
 * The API's step list (`REFERRAL_VISIT_STEPS`), in its order: position is
 * rank, so the furthest step reached is the highest one. The three after
 * `signup_completed` are written by the server against the member.
 */
export const ADMIN_V2_REFERRAL_JOURNEY_STEPS = [
  "link_opened",
  "inviter_shown",
  "consent_shown",
  "consent_declined",
  "consent_accepted",
  "signup_started",
  "signup_completed",
  "phone_verified",
  "first_activation",
  "first_conversion_approved",
] as const;
export type AdminV2ReferralJourneyStep =
  (typeof ADMIN_V2_REFERRAL_JOURNEY_STEPS)[number];

/** How the invite arrived (`REFERRAL_LINK_SHAPES`); null when not reported. */
export type AdminV2ReferralLinkShape = "referral_id" | "ref" | "liff_state";

/**
 * `GET /admin/referral-funnel/journeys` query. The DTO is `@IsString()
 * @MaxLength(64)`; any other key is 400 "property <key> should not exist".
 */
export interface AdminV2InviteCodeJourneysQuery {
  /** What the admin typed. */
  code: string;
}

/** One step of a journey. Every step is listed, in the API's order. */
export interface AdminV2InviteCodeJourneyStep {
  step: AdminV2ReferralJourneyStep;
  reached: boolean;
  /** ISO 8601, the first time recorded; null when not reached, not timed, or no consent. */
  reached_at: string | null;
}

/**
 * One friend's journey on the code: an invite they opened before joining. A
 * friend who opened it on two devices has two.
 */
export interface AdminV2InviteCodeJourney {
  /** The friend's member id (24 hex). No name, email or phone. */
  friend_id: string;
  /**
   * When their account was made (ISO 8601, `User.createdAt`): inside the
   * window. Not the later sign-in that tied this phone's visit to them.
   */
  joined_at: string;
  /** One word from the API's device list (`iphone`, `android`, ..., `unknown`). */
  device: string;
  link_shape: AdminV2ReferralLinkShape | null;
  /** True when they accepted cookies, the only case with times. */
  consent_granted: boolean;
  /** First opened the link (ISO 8601); null when not recorded or no consent. */
  first_seen_at: string | null;
  /** Last seen on the invite (ISO 8601); null when not recorded or no consent. */
  last_seen_at: string | null;
  steps: AdminV2InviteCodeJourneyStep[];
  /** The furthest step reached; null when none was recorded. */
  stopped_at: AdminV2ReferralJourneyStep | null;
}

/** `GET /admin/referral-funnel/journeys` answer. */
export interface AdminV2InviteCodeJourneysResponse {
  /** The code as the API read it (upper case; a member id in lower-case hex). */
  code: string;
  /** `ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS`. */
  window_days: number;
  /** The start of the window (ISO 8601): `window_days` before the request. */
  since: string;
  /**
   * Journeys in the window, before the cap of
   * `ADMIN_V2_INVITE_CODE_JOURNEYS_MAX`. A floor when `total_capped`.
   */
  total: number;
  /**
   * True when the code has more joined rows on record than one search reads
   * (`ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX`): `total` then reads "N or
   * more", and the journeys come from the latest rows.
   */
  total_capped: boolean;
  /** Most recent join first; at most `ADMIN_V2_INVITE_CODE_JOURNEYS_MAX`. */
  journeys: AdminV2InviteCodeJourney[];
}

/* ---------- #3960 item 3: the payouts hold reason (page 44, board 1D) ---------- */

/**
 * Today's route, `PATCH /point/admin-referral-programme` (Super Admin, head
 * office only). Pause and Resume payouts send `referral_bonus_paused` on its
 * own; since #3960 they may also send `hold_reason`, the one field allowed
 * beside the hold.
 *
 * - Optional. A hold sent without one saves exactly as before, so a page that
 *   does not send it yet keeps working. `null` is no reason.
 * - Trimmed. Empty, only spaces, or only zero-width and invisible
 *   characters (format characters such as U+200B, U+200D, U+2060 and U+FEFF,
 *   variation selectors, the combining grapheme joiner, the Hangul fillers
 *   and the braille blank) is no reason, everywhere: beside a hold, alone, or
 *   beside another setting (`adminV2ReferralHoldReasonText`).
 * - One line of text, at most `ADMIN_V2_REFERRAL_HOLD_REASON_MAX_LENGTH`
 *   characters. A character is one Unicode code point (`[...text].length`):
 *   an emoji such as U+1F600 is one, a variation selector (U+FE0F) is one
 *   more, and the count is taken before the trim. An HTML `maxLength` counts
 *   UTF-16 units, so it never lets through more than the server takes.
 * - Refused, and exactly these: control characters (U+0000 to U+001F and
 *   U+007F to U+009F: NUL, tab, line feed, carriage return and the rest of C0,
 *   DEL and C1); the line and paragraph separators (U+2028, U+2029); text
 *   direction characters (the marks U+200E LRM, U+200F RLM and U+061C ALM,
 *   the embeddings and overrides U+202A to U+202E, the isolates U+2066 to
 *   U+2069); and tag characters (U+E0000 to U+E007F). Thai and Vietnamese
 *   combining marks (precomposed or decomposed), emoji with ZWJ, skin tones
 *   and flags, and U+200C ZWNJ inside a word are all accepted.
 * - Each rule has one answer, a pipe 400 whose `message` is exactly one of
 *   `ADMIN_V2_REFERRAL_HOLD_REASON_NOT_TEXT_MESSAGE`,
 *   `ADMIN_V2_REFERRAL_HOLD_REASON_TOO_LONG_MESSAGE` or
 *   `ADMIN_V2_REFERRAL_HOLD_REASON_BAD_CHARACTER_MESSAGE`, checked in that
 *   order (`adminV2ReferralHoldReasonProblem`). Nothing is saved.
 * - Never stored on the programme and never in its answer. It rides on the
 *   hold's own Platform activity event (`referral_programme.updated`) as
 *   `{ field: "hold_reason", from: null, to: <reason> }` in
 *   `metadata.changes`: the key page 71's close and pause reasons use, so
 *   `GET /admin/activity` lists it in `changes[]`. The event's `summary`
 *   never carries the reason, only "hold_reason (see changes)".
 * - The event and the hold commit together, and the hold's before value is
 *   the one its own write replaced, so two operators racing each get a true
 *   row. A hold that does not move writes no event; with a reason it writes
 *   a reason-only event (`summary` "... referral_bonus_paused stays true;
 *   hold_reason (see changes)"), as page 71 does with
 *   `market_availability.hold_reason_changed`.
 * - A reason sent without Pause or Resume (`referral_bonus_paused` not a
 *   boolean) is refused with 400
 *   `ADMIN_V2_REFERRAL_HOLD_REASON_NEEDS_HOLD_MESSAGE`, and a hold sent with
 *   any other setting with 400 "Nothing was saved. Pausing or resuming
 *   payouts must be saved on its own, without other changes. Reload the page
 *   and try again.". Nothing is saved on either.
 * - Free text kept for good in an audit log every head-office viewer reads:
 *   the page asks the admin not to name members or paste contact details.
 */
export const ADMIN_V2_REFERRAL_HOLD_REASON_MAX_LENGTH = 500;
/** 400 for a reason sent without Pause or Resume. */
export const ADMIN_V2_REFERRAL_HOLD_REASON_NEEDS_HOLD_MESSAGE =
  "Nothing was saved. A reason is saved only with Pause payouts or Resume payouts.";
/** 400 for a reason that is not text (a number, a list, an object, true). */
export const ADMIN_V2_REFERRAL_HOLD_REASON_NOT_TEXT_MESSAGE =
  "hold_reason must be a string";
/** 400 for a reason over the limit, in code points before the trim. */
export const ADMIN_V2_REFERRAL_HOLD_REASON_TOO_LONG_MESSAGE = `hold_reason must be shorter than or equal to ${ADMIN_V2_REFERRAL_HOLD_REASON_MAX_LENGTH} characters`;
/** 400 for a reason with a character the rules above refuse. */
export const ADMIN_V2_REFERRAL_HOLD_REASON_BAD_CHARACTER_MESSAGE =
  "hold_reason cannot contain control characters, line or paragraph separators, text direction characters or tag characters";

/** Exactly the refused set the comment above lists. */
function isRefusedHoldReasonCodePoint(code: number): boolean {
  return (
    // Control characters: C0, DEL and C1.
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    // Line and paragraph separators.
    code === 0x2028 ||
    code === 0x2029 ||
    // Text direction marks, embeddings, overrides and isolates.
    code === 0x061c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069) ||
    // Tag characters.
    (code >= 0xe0000 && code <= 0xe007f)
  );
}

/**
 * A reason made only of these shows nothing, so it is blank: format
 * characters (Cf, such as U+200B, U+200D, U+2060, U+FEFF and U+00AD), white
 * space, the variation selectors, U+034F, the Hangul fillers and U+2800.
 */
const INVISIBLE_ONLY =
  // eslint-disable-next-line no-misleading-character-class -- the class lists invisible and combining marks on purpose
  /^[\p{Cf}\p{White_Space}\u034F\u115F\u1160\u2800\u3164\uFE00-\uFE0F\uFFA0\u{E0100}-\u{E01EF}]*$/u;

/**
 * The pipe's answer for a sent `hold_reason`, or null when it is acceptable.
 * `undefined` and `null` are no reason and pass.
 */
export function adminV2ReferralHoldReasonProblem(
  value: unknown,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    return ADMIN_V2_REFERRAL_HOLD_REASON_NOT_TEXT_MESSAGE;
  }
  const characters = [...value];
  if (characters.length > ADMIN_V2_REFERRAL_HOLD_REASON_MAX_LENGTH) {
    return ADMIN_V2_REFERRAL_HOLD_REASON_TOO_LONG_MESSAGE;
  }
  if (
    characters.some((character) =>
      isRefusedHoldReasonCodePoint(character.codePointAt(0) ?? 0),
    )
  ) {
    return ADMIN_V2_REFERRAL_HOLD_REASON_BAD_CHARACTER_MESSAGE;
  }
  return null;
}

/**
 * The reason as recorded: trimmed text, or null when none (not text, empty,
 * or only white space and invisible characters).
 */
export function adminV2ReferralHoldReasonText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || INVISIBLE_ONLY.test(trimmed)) return null;
  return trimmed;
}

/** What Pause payouts (`true`) and Resume payouts (`false`) send. */
export interface AdminV2ReferralHoldSave {
  referral_bonus_paused: boolean;
  /** Optional; see the rules above. */
  hold_reason?: string | null;
}
