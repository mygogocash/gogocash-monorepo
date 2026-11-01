import type { OfferDisplayTags } from "@gogocash/contracts";

/**
 * Brand-country pages (Brands › country › brand › programmes). Mirrors the API's
 * `/admin/brand-pages` responses.
 */
export type ProgrammeState =
  | "live"
  | "inactive"
  | "hidden_by_partner"
  | "pending_review"
  | "rejected"
  /** The partner does not allow cashback on it (#2874); never a main link. */
  | "cashback_not_allowed";

export type BrandListRow = {
  /** `programme` = a link not grouped into a brand yet; it opens its own page. */
  kind: "brand" | "programme";
  brand_id: string | null;
  offer_id: string | null;
  name: string;
  category: string;
  logo: string;
  programmes: Array<{
    offer_id: string;
    name: string;
    partner: string;
    state: ProgrammeState;
  }>;
  main_link: { offer_id: string; name: string } | null;
  customer_rate: number | null;
  status: "live" | "inactive";
  /** Every link in the row is used worldwide. */
  worldwide: boolean;
  /**
   * #3971: one of the brand's programmes (any country) is its Top Brands
   * link, or this loose link is. Optional until older APIs catch up.
   */
  top_brand?: boolean;
};

export type BrandPagesResponse = {
  data: BrandListRow[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

export type BrandPagesQuery = {
  country: string;
  search?: string;
  /** "true" = only brands with more than one programme. */
  multi?: "true";
  status?: "live" | "inactive";
  page?: number;
  limit?: number;
  /** #3971: Waiting for review / Paused / other programme-state frames. */
  state?: ProgrammeState;
  /** #3971: partner source key (involve, accesstrade, …). */
  partner?:
    | "involve"
    | "accesstrade"
    | "optimise"
    | "impact"
    | "manual";
  /** #3971: `name` (default) or live first then highest rate. */
  sort?: "name" | "live_rate";
};

export type BrandProgramme = {
  offer_id: string;
  name: string;
  partner: string;
  source: string;
  state: ProgrammeState;
  highest_rate: number | null;
  total_approval_days: number;
  approval_is_default: boolean;
  is_main: boolean;
  is_worldwide: boolean;
  /** Countries this link works in; empty when worldwide. */
  countries: string[];
  /** Countries where this link is the main link. */
  main_in: string[];
};

export type BrandPageTab = { code: string; count: number };

export type BrandPageView = {
  brand: { _id: string; name: string };
  /** `ALL` or the country tab being shown. */
  view: string;
  tabs: BrandPageTab[];
  /** Countries the brand's links work in. */
  countries: string[];
  /** Links of the brand in total, every country. */
  link_total: number;
  /** Logo and cover as the app shows them: the brand's own first, else a link's. */
  media: {
    logo: string;
    cover: string;
    logo_is_brand: boolean;
    cover_is_brand: boolean;
  };
  info: {
    name: string;
    category: string;
    offer_display_tags: OfferDisplayTags;
    top_brands: boolean;
    platform: boolean;
  };
  programmes: BrandProgramme[];
  main_link: {
    offer_id: string;
    set_by: string | null;
    set_at: string | null;
    /** Picked on this country's tab, on the All tab, or automatic (one link). */
    picked_on: "country" | "all" | "auto";
  } | null;
  customer_rate: number | null;
  /** Countries with two or more live links and no main link yet. */
  countries_without_main: string[];
  /**
   * Brand-wide media this admin may replace, as the API decides it (#2876):
   * a country admin gets the logo of a worldwide brand but not its cover.
   * Absent on an older API: fall back to the permission check alone.
   */
  media_edit?: { logo: boolean; cover: boolean };
  /**
   * Suggested main link per country with two or more links (#2879). Read-only:
   * nothing switches until an admin uses "Make main link". Optional so an older
   * API without it still renders.
   */
  link_suggestions?: LinkSuggestion[];
};

export type LinkSuggestionReason =
  | "highest_rate"
  | "close_call_shorter_approval"
  | "tie"
  | "only_eligible_link"
  | "no_eligible_link"
  | "rates_not_comparable";

export type LinkSuggestionCandidate = {
  offer_id: string;
  name: string;
  partner: string;
  source: string;
  /**
   * The member rate as a percent, for ranking (#3129). Null when the link has
   * no member rate, or it is a fixed amount.
   */
  rate: number | null;
  /**
   * The member rate exactly as the app shows it ("6.66%", "USD 6.37"). Optional
   * because an API from before this change lacks it.
   */
  member_rate?: string | null;
  total_approval_days: number;
  approval_is_default: boolean;
  eligible: boolean;
  excluded_reason:
    | "cashback_not_allowed"
    | "not_live"
    | "cashback_unanswered"
    | "no_member_rate"
    | "taps_failing"
    | "partner_not_listing"
    | null;
  warnings: Array<
    "rate_check_failed" | "rate_never_checked" | "recent_tap_failures"
  >;
  last_rate_check: {
    state: "never" | "succeeded" | "failed";
    error: string | null;
    /** The last successful rate check. */
    last_success_at: string | null;
  };
  recent_tap_failures: number;
  last_tap_failure_at: string | null;
};

export type LinkSuggestion = {
  country: string;
  suggested_offer_id: string | null;
  current_main_offer_id: string | null;
  matches_main: boolean;
  reason: LinkSuggestionReason;
  /**
   * False when the eligible links cannot be ranked: several partners, or a link
   * with no single percent (a fixed amount). Then nothing is suggested.
   */
  rates_comparable: boolean;
  /** Suggested first, then the other eligible links, then the left-out ones. */
  candidates: LinkSuggestionCandidate[];
};

export type BrandPageInfoInput = {
  name?: string;
  top_brands?: boolean;
  platform?: boolean;
  offer_display_tags?: OfferDisplayTags;
};
