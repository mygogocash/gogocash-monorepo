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
 * - BE-16 (#4216): the category order members see (page 33).
 *
 * Field case follows the API module a route lives in: the brand pages answer
 * in snake_case; the summary keeps `asOf`, as every BE-02 summary does.
 * Erasable TypeScript only: the API loads this file at Node runtime.
 */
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
 * - 403 refused and 409 changed: the same envelope.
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
  /** A rate-limit 429 only: the allowlisted fields. */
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
 * here." (`code` BRAND_DELETED_AFTER_SWITCH_OFF): `DELETE /brand/:id` keeps
 * the switch-off record, so a delete since the switch-off is read from the
 * delete's activity events, inside the switch-on's write. With integrity v2
 * active, a forced delete and a switch-on cannot overlap (both take the
 * integrity fence). Not covered until DELETE clears the record itself: a
 * plain (not forced) delete, whose event is written just after its write, so
 * a switch-on in between or a failed append misses it (it needs a brand with
 * no programs and no grouping); and, before integrity v2, a forced delete
 * landing during a switch-on.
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
