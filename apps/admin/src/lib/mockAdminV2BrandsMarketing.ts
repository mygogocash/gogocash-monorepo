/**
 * Admin redesign v2, Phase 3 mock (#4377): answers the routes typed in
 * `packages/contracts/src/admin-v2-brands-marketing.ts`, so the Brands pages
 * build against the mock while the API lands. Fixture-only; `/api/backend`
 * (real API) never reaches this module.
 *
 * Owned here (success answers come from this file's fixtures):
 *   GET  /admin/brand-pages                   key brand-list
 *   GET  /admin/brand-pages/summary           key brand-list-summary
 *   GET  /offer/admin/category/list           key category-list
 *   PUT  /admin/category-order                key category-order
 *   PATCH /brand/:id/switch                   key brand-switch (#3981)
 *   POST /admin/find-campaign                 key find-campaign (#3890)
 *   POST /admin/search/rules/clash-check      key search-clash (#4216)
 *   GET  /admin/countries-with-regions        key countries-regions (#4365)
 *   PUT  /brand/:id/countries                 key brand-countries (#4365)
 *   GET  /brand/shop-slug-check               key shop-slug-check (#4365)
 *   POST /admin/notification-campaigns/:id/send-back  key send-back (#4232)
 *   GET  /admin/referral-funnel/journeys      key invite-code-journeys (#4971)
 *   POST /admin/brand-match                   key brand-match (#5486 slice B)
 *   POST /admin/brand-join                    key brand-join (#5486 slice C)
 *   POST /admin/brand-join/:id/undo           key brand-join-undo (#5486 slice C)
 *   GET  /brand                               key canonical-brands (#5705)
 *   GET  /brand/:id                           key canonical-brand (#5705)
 * The category routes read the categories mockApiCore.ts keeps
 * (`mockCategories` and `mockCreatedCategories` in `@/app/api/mock/data`), so
 * a category created in this session is listed and must be ordered. The
 * public `/offer/get-category/list` stays with mockApiCore, unordered; the
 * admin never reads it.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, read on every request. A comma
 * list of <key>:<state>, where state is
 *   empty    the success shape with nothing in it (no rows; zero counts and
 *            no countries; no categories; no clashes; slug free; send-back
 *            not waiting; no invite code journeys; no brand matching in any
 *            country);
 *   error    500, the API's envelope with "Internal server error"
 *            (the drawn "Could not load" or "Could not save");
 *   refused  403, the API's envelope with the API's words: the list and its
 *            summary answer the out-of-market words, the category list the
 *            permission words, the category order the country-team words,
 *            send-back the permission words, the invite code journeys the
 *            out-of-market words (an admin whose markets leave out Thailand);
 *   conflict brand-countries: 409 with the API's lost-race words
 *            (ADMIN_V2_BRAND_COUNTRIES_CHANGED_MESSAGE), as if another save
 *            landed between the API's read and its write. It comes after the
 *            code check, and a save that changes nothing still answers 200.
 *            brand-join: 409 BRAND_JOIN_CHANGED after the body checks and a
 *            replay; brand-join-undo: 409 BRAND_JOIN_UNDO_CHANGED (the link
 *            moved) after the id checks and an undone join's replay. Every
 *            other key ignores it.
 *
 * Invite code journeys (#4971, joined friends only): GG7N2K, and its
 * inviter's member id 665f0c0ffee00000000c0001 (a `referral_id` link), answer
 * three friends who joined in the last days (one said no to cookies, so has
 * no times). Two busy codes reach the counts past one answer: MANY64 lists
 * 50 of an exact 64 ("50 of N"); CAPPED lists 50 of a total of 500 with
 * `total_capped` true ("N or more"). Any other code that reads answers no
 * journeys. Times are drawn back from the request time, so they always sit
 * inside the 90-day window.
 * "*" applies to every key; an exact key wins over "*". Unknown keys and
 * states are ignored. Writes ignore "empty" except send-back (empty = not
 * waiting). Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="brand-list:empty,category-list:error" npm run dev
 * Unset: every route answers success. Tests set it with vi.stubEnv.
 *
 * Errors use the API's envelope (`SanitisedExceptionFilter`): `statusCode`,
 * one `message` string, `timestamp` and `path` (the request path with each
 * query value redacted), and no `error` key.
 *
 * Roles, as the API: the category order, brand countries, Find, the brand
 * match and the clash check are support + brands:manage (mockApiCore refuses
 * a role without the write permission first). Send back is approver +
 * notification:approve. The reads sit at the viewer floor and are not
 * checked. Markets are not modelled: every call reads as head office, and
 * `refused` draws a country team (or a missing permission for send-back).
 * The exceptions are fixture-declared: Find's link 6060 and the brand
 * match's campaign 7300 (Indonesia) stand for a program or a country outside
 * the admin's markets.
 *
 * The brand join (#5486 slice C) is Super Admin only, like the API. It joins
 * the brand match's fixture campaigns: one brand in every country of the
 * campaign, an existing fixture brand that is on; 5031 and 6060 are held,
 * and 7300 (Indonesia outside the admin's markets) answers the out-of-market
 * 403. Joins are kept in memory until reset: a joined campaign answers the
 * brand match `already_added` and a second join 409, and its Undo frees it.
 * A deleted brand and a link that went live since the join are not
 * modelled (draw them with `conflict`), nor the country team's refusal of a
 * worldwide brand (BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM): every call
 * reads as head office and no fixture brand is worldwide. The pipe's 400 for a picks value
 * that is not an array is its first message only.
 *
 * The brand switch keeps which fixture brands are switched off, in memory
 * until reset. Brand countries keep a per-brand list the same way. Send back
 * keeps one fixture campaign waiting for approval.
 *
 * The canonical brand reads (#5705, `BrandController.list` and `findOne`)
 * answer the Brands list's brands and links as Brand records, plus two
 * parents with no link yet (Aisle and GoMining, made in Create brand only),
 * which the Brands list never shows and No-offer brands lists. A brand
 * switched off here carries its switch-off record, and a saved country list
 * its `countries`. `empty` draws a list with no brands; the single read
 * ignores it. Every fixture link sits in one country or is worldwide
 * (`countries: "Global"`); the brand routes table is not modelled (always
 * `routes: []`).
 *
 * Not modelled: unknown query or body keys (the API's pipe refuses them with
 * "property <key> should not exist"; the typed client cannot send one), a
 * country written as a name such as "Thailand" (the API reads it as TH; the
 * mock answers 400), and a main-link pick made on one country's tab (each
 * fixture pick is brand-wide, like a pick on the All tab).
 */
import {
  ADMIN_V2_BRAND_COUNTRIES_BAD_CODE_MESSAGE,
  ADMIN_V2_BRAND_COUNTRIES_CHANGED_MESSAGE,
  ADMIN_V2_BRAND_COUNTRIES_NOT_FOUND_MESSAGE,
  ADMIN_V2_BRAND_LIST_BAD_COUNTRY_MESSAGE,
  ADMIN_V2_BRAND_LIST_DEFAULT_LIMIT,
  ADMIN_V2_BRAND_LIST_MAX_LIMIT,
  ADMIN_V2_BRAND_LIST_SORTS,
  ADMIN_V2_BRAND_LIST_WORLDWIDE,
  ADMIN_V2_BRAND_JOIN_BAD_COUNTRY_MESSAGE,
  ADMIN_V2_BRAND_JOIN_BAD_ID_MESSAGE,
  ADMIN_V2_BRAND_JOIN_BAD_REQUEST_ID_MESSAGE,
  ADMIN_V2_BRAND_JOIN_BRAND_NOT_FOUND_MESSAGE,
  ADMIN_V2_BRAND_JOIN_CAMPAIGN_NOT_FOUND_MESSAGE,
  ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE,
  ADMIN_V2_BRAND_JOIN_DUPLICATE_COUNTRY_MESSAGE,
  ADMIN_V2_BRAND_JOIN_NOT_FOUND_MESSAGE,
  ADMIN_V2_BRAND_JOIN_PICKS_MAX,
  ADMIN_V2_BRAND_JOIN_REQUEST_ID_PATTERN,
  ADMIN_V2_BRAND_JOIN_REQUEST_REUSED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_UNDO_MOVED_MESSAGE,
  ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
  ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE,
  ADMIN_V2_BRAND_MATCH_BAD_WEBSITE_MESSAGE,
  ADMIN_V2_BRAND_MATCH_CAMPAIGN_ID_MAX_LENGTH,
  ADMIN_V2_BRAND_MATCH_MAX_CANDIDATES,
  ADMIN_V2_BRAND_MATCH_NAME_MAX_LENGTH,
  ADMIN_V2_BRAND_MATCH_PARTNERS,
  ADMIN_V2_BRAND_MATCH_WEBSITE_MAX_LENGTH,
  ADMIN_V2_BRAND_MATCH_WEBSITES_MAX,
  ADMIN_V2_BRAND_PARTNERS,
  ADMIN_V2_BRAND_SHOP_SLUG_MAX_LENGTH,
  ADMIN_V2_BRAND_SWITCH_REASON_MAX_LENGTH,
  ADMIN_V2_BRAND_SWITCH_REASON_REQUIRED_MESSAGE,
  ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_MAX_LENGTH,
  ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_REQUIRED_MESSAGE,
  ADMIN_V2_CAMPAIGN_SEND_BACK_NOT_FOUND_MESSAGE,
  ADMIN_V2_CAMPAIGN_SEND_BACK_NOT_WAITING_MESSAGE,
  ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_CASHBACK_UNAVAILABLE_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_LINK_MAX_LENGTH,
  ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_PARTNERS,
  ADMIN_V2_INVITE_CODE_BAD_MESSAGE,
  ADMIN_V2_INVITE_CODE_JOURNEYS_MAX,
  ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX,
  ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS,
  ADMIN_V2_INVITE_CODE_MAX_LENGTH,
  ADMIN_V2_OTHER_COUNTRIES_REGION,
  ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  ADMIN_V2_PROGRAM_STATES,
  ADMIN_V2_REFERRAL_JOURNEY_STEPS,
  ADMIN_V2_SEARCH_RULE_KEYWORD_MAX_LENGTH,
  ADMIN_V2_SEARCH_RULE_KEYWORDS_MAX,
  ADMIN_V2_SEARCH_RULE_TREATMENTS,
  COMPILED_COUNTRY_CODES,
  PARTNER_TRACKING_HOSTS,
  SEEDED_COUNTRIES,
  adminV2BrandJoinBrandSwitchedOffMessage,
  adminV2BrandJoinCountryLeftOutMessage,
  adminV2BrandJoinCountryNotInCampaignMessage,
  type AdminV2BrandCountriesResponse,
  type AdminV2BrandJoin,
  type AdminV2BrandJoinErrorCode,
  type AdminV2BrandJoinPick,
  type AdminV2BrandJoinResponse,
  type AdminV2BrandListCounts,
  type AdminV2BrandListProgram,
  type AdminV2BrandListResponse,
  type AdminV2BrandListRow,
  type AdminV2BrandListSummary,
  type AdminV2BrandMatchCandidate,
  type AdminV2BrandMatchCountry,
  type AdminV2BrandMatchPartner,
  type AdminV2BrandMatchReason,
  type AdminV2BrandMatchResponse,
  type AdminV2BrandPartner,
  type AdminV2BrandShopSlugCheck,
  type AdminV2BrandShopSlugRefusal,
  type AdminV2BrandsMarketingErrorBody,
  type AdminV2BrandSwitchedOff,
  type AdminV2BrandSwitchResponse,
  type AdminV2CampaignSendBackRecord,
  type AdminV2CampaignSendBackResponse,
  type AdminV2CategoryOrderResponse,
  type AdminV2CountriesWithRegionsResponse,
  type AdminV2FindCampaignFound,
  type AdminV2FindCampaignOwner,
  type AdminV2FindCampaignPartner,
  type AdminV2FindCampaignResponse,
  type AdminV2InviteCodeJourney,
  type AdminV2InviteCodeJourneysResponse,
  type AdminV2ProgramState,
  type AdminV2ReferralJourneyStep,
  type AdminV2ReferralLinkShape,
  type AdminV2SearchRuleClash,
  type AdminV2SearchRuleClashCheckResponse,
  type AdminV2SearchRuleClashPeer,
  type AdminV2SearchRuleTreatment,
  type AdminV2SummaryResponse,
} from "@gogocash/contracts";
import { mockCategories, mockCreatedCategories } from "@/app/api/mock/data";
import { roleCan } from "@/lib/rbac/roleStore";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";
import {
  slugifyWithSeparator,
  trimTrailingChar,
} from "@/lib/securityPrimitives";

// Structural copies of mockApiCore's MockApiInput and MockApiResult. A type
// import from mockApiCore would close a cycle (mockApiCore imports this hook),
// which the no-circular-deps guard counts even though it is erased at runtime.
type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};
type MockApiResult = { status: number; body: unknown };

type RouteKey =
  | "brand-list"
  | "brand-list-summary"
  | "category-list"
  | "category-order"
  | "brand-switch"
  | "find-campaign"
  | "search-clash"
  | "countries-regions"
  | "brand-countries"
  | "shop-slug-check"
  | "send-back"
  | "invite-code-journeys"
  | "brand-match"
  | "brand-join"
  | "brand-join-undo"
  | "canonical-brands"
  | "canonical-brand";
type MockState = "empty" | "error" | "refused" | "conflict";
const MOCK_STATES: readonly MockState[] = [
  "empty",
  "error",
  "refused",
  "conflict",
];

const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
/**
 * A country outside the admin's markets: the contract's words, which the
 * parity tests pin to the API's `ADMIN_GEO_OUT_OF_SCOPE`.
 */
const OUT_OF_MARKETS_MESSAGE = ADMIN_V2_OUT_OF_SCOPE_MESSAGE;
/** The API's `assertCanMutateGlobal`: categories are the same in every country. */
const COUNTRY_TEAM_MESSAGE =
  "Country teams cannot change worldwide brand settings.";
const INTERNAL_MESSAGE = "Internal server error";
const REFUSED_MESSAGES: Record<RouteKey, string> = {
  "brand-list": OUT_OF_MARKETS_MESSAGE,
  "brand-list-summary": OUT_OF_MARKETS_MESSAGE,
  "category-list": FORBIDDEN_MESSAGE,
  "category-order": COUNTRY_TEAM_MESSAGE,
  "brand-switch": OUT_OF_MARKETS_MESSAGE,
  "find-campaign": FORBIDDEN_MESSAGE,
  "search-clash": FORBIDDEN_MESSAGE,
  "countries-regions": FORBIDDEN_MESSAGE,
  "brand-countries": OUT_OF_MARKETS_MESSAGE,
  "shop-slug-check": FORBIDDEN_MESSAGE,
  "send-back": FORBIDDEN_MESSAGE,
  "invite-code-journeys": OUT_OF_MARKETS_MESSAGE,
  "brand-match": FORBIDDEN_MESSAGE,
  "brand-join": OUT_OF_MARKETS_MESSAGE,
  "brand-join-undo": OUT_OF_MARKETS_MESSAGE,
  "canonical-brands": OUT_OF_MARKETS_MESSAGE,
  "canonical-brand": OUT_OF_MARKETS_MESSAGE,
};

/**
 * Fixture campaigns Find matches by partner + stored tracking link (#3890).
 * #5486: `held_by` says who already holds the link: `{ link }`, a fixture
 * link id of the Brands list (so the owner's name, brand and country come
 * from the same seed), or "outside_your_markets" (a program the signed-in
 * admin's markets leave out). Absent: the link is free. Fields the row does
 * not hold are left out of `found`; category and max cap are stored on our
 * program row, so a free synced row rarely carries them (#5486 review).
 * Links: 4242 (Involve, free), 5031 (Involve, Shopee TH - CPS holds it), 6060
 * (Involve, held outside the admin's markets: partner fields only),
 * AccessTrade 9001 and Optimise 1001 (free). #5486 slice B: 7208 (Involve,
 * free, board 4B's Shopee link for Thailand, Singapore and Malaysia) and
 * 7300 (Involve, free, Zalora in Thailand and Indonesia), for the brand
 * match.
 */
const FIND_CAMPAIGNS: ReadonlyArray<{
  partner: AdminV2FindCampaignPartner;
  tracking_link: string;
  found: Omit<AdminV2FindCampaignFound, "owner">;
  held_by?: { link: string } | "outside_your_markets";
}> = [
  {
    partner: "involve",
    tracking_link: "https://invl.me/aff_c?offer_id=4242",
    found: {
      status: "found",
      name: "Shopee TH - CPS",
      campaign_id: "4242",
      rate: "5%",
      countries: ["TH"],
      approved: true,
      tracking_days: 7,
      confirm_days: 45,
      cashback_rule: "allowed",
      cashback_rule_note: null,
      tracking_model: "CPS",
      currency: "THB",
    },
  },
  {
    // Board 4D: Shopee TH - CPS is already a program of Shopee in Thailand.
    partner: "involve",
    tracking_link: "https://invl.me/aff_c?offer_id=5031",
    found: {
      status: "found",
      name: "Shopee TH - CPS",
      campaign_id: "5031",
      rate: "Up to 21.43%",
      countries: ["TH"],
      approved: true,
      tracking_days: 7,
      confirm_days: 45,
      cashback_rule: "allowed",
      cashback_rule_note: null,
      tracking_model: "CPS",
      currency: "THB",
      category: "Marketplace",
    },
    // Fixture link 0001 below (`ID_PREFIX` is declared after this list).
    held_by: { link: "665f0c0ffee00000000b0001" },
  },
  {
    // Held by a program in Singapore, outside a Thailand team's markets, and
    // no free row matches: only the partner's own fields come back (the
    // partner's display name, no countries, category or cap of ours).
    partner: "involve",
    tracking_link: "https://invl.me/aff_c?offer_id=6060",
    found: {
      status: "found",
      name: "Shopee SG - CPS",
      campaign_id: "6060",
      rate: "Up to 9%",
      countries: [],
      approved: true,
      tracking_days: 7,
      confirm_days: 45,
      cashback_rule: "allowed",
      cashback_rule_note: null,
      tracking_model: "CPS",
      currency: "SGD",
    },
    held_by: "outside_your_markets",
  },
  {
    // Board 4B's sample: a Shopee link on Involve Asia for three countries.
    partner: "involve",
    tracking_link: "https://invl.me/cl007208",
    found: {
      status: "found",
      name: "Shopee - CPS",
      campaign_id: "7208",
      rate: "Up to 8.57%",
      countries: ["TH", "SG", "MY"],
      approved: true,
      tracking_days: 7,
      confirm_days: 45,
      cashback_rule: "allowed",
      cashback_rule_note: null,
      tracking_model: "CPS",
      currency: "THB",
    },
  },
  {
    // Zalora in Thailand and Indonesia; the brand match keeps Indonesia
    // outside the signed-in admin's markets.
    partner: "involve",
    tracking_link: "https://invl.me/cl007300",
    found: {
      status: "found",
      name: "Zalora - CPS",
      campaign_id: "7300",
      rate: "Up to 9%",
      countries: ["TH", "ID"],
      approved: true,
      tracking_days: 7,
      confirm_days: 45,
      cashback_rule: "allowed",
      cashback_rule_note: null,
      tracking_model: "CPS",
      currency: "THB",
    },
  },
  {
    partner: "accesstrade",
    tracking_link: "https://atth.me/x?mcn=9001",
    found: {
      status: "found",
      name: "Lazada AT",
      campaign_id: "9001",
      rate: "3%",
      countries: [],
      approved: true,
      tracking_days: null,
      confirm_days: null,
      cashback_rule: null,
      cashback_rule_note: null,
      tracking_model: "CPA_SALES",
      currency: "THB",
    },
  },
  {
    partner: "optimise",
    tracking_link: "https://omgt1.com/c/1001",
    found: {
      status: "found",
      name: "Acme Store",
      campaign_id: "1001",
      rate: "5",
      countries: ["Thailand"],
      approved: null,
      tracking_days: 30,
      confirm_days: null,
      cashback_rule: "allowed",
      cashback_rule_note: null,
      tracking_model: "percentage",
    },
  },
];
/** `ListBrandPagesQueryDto`'s bounds. */
const MAX_COUNTRY_LENGTH = 40;
const MAX_SEARCH_LENGTH = 100;
const MAX_PAGE = 100_000;
/** validator's isLength counts a surrogate pair, or a variation selector after a character, as one. */
const VARIATION_SELECTORS = String.fromCharCode(0xfe0e, 0xfe0f);
const HIGH_SURROGATE = `${String.fromCharCode(0xd800)}-${String.fromCharCode(0xdbff)}`;
const LOW_SURROGATE = `${String.fromCharCode(0xdc00)}-${String.fromCharCode(0xdfff)}`;
const SELECTOR_AFTER_CHARACTER = new RegExp(
  `[^${VARIATION_SELECTORS}][${VARIATION_SELECTORS}]`,
  "g",
);
const SURROGATE_PAIR = new RegExp(`[${HIGH_SURROGATE}][${LOW_SURROGATE}]`, "g");

/** The API's `PARTNER_LABELS`: the partner a row shows. */
const PARTNER_LABELS: Record<AdminV2BrandPartner, string> = {
  involve: "Involve Asia",
  accesstrade: "AccessTrade",
  optimise: "Optimise",
  impact: "Impact",
  manual: "Manual link",
};
/** The API's `STATE_RANK`: a row's programmes after the main link. */
const STATE_RANK: Record<AdminV2ProgramState, number> = {
  live: 1,
  inactive: 2,
  hidden_by_partner: 3,
  pending_review: 3,
  rejected: 3,
  cashback_not_allowed: 3,
};
/** Where the summary counts each programme state. */
const PROGRAM_COUNT_KEY: Record<
  AdminV2ProgramState,
  keyof AdminV2BrandListCounts
> = {
  live: "programs_live",
  inactive: "programs_inactive",
  hidden_by_partner: "programs_hidden_by_partner",
  pending_review: "programs_pending_review",
  rejected: "programs_rejected",
  cashback_not_allowed: "programs_cashback_not_allowed",
};

/** One programme (an offer) as the list reads it. */
type LinkSeed = {
  id: string;
  /** The Brand record it is grouped into; null for a loose link. */
  brand: string | null;
  /** `offer_name`. */
  name: string;
  /** `offer_name_display`; "" when not set. */
  display: string;
  source: AdminV2BrandPartner;
  state: AdminV2ProgramState;
  /** `commission_store` when above 0, else null. */
  rate: number | null;
  /** ISO-2 codes; empty for a worldwide link. */
  countries: string[];
  worldwide: boolean;
  /** `extra_store`: the brand's Top Brands link. */
  topBrand: boolean;
  category: string;
  logo: string;
};

type BrandSeed = {
  id: string;
  name: string;
  logo: string;
  /** The main link picked on the All tab; null for none. */
  pick: string | null;
};

/** A built row and the links behind it (the partner filter reads their sources). */
type BuiltRow = { row: AdminV2BrandListRow; links: LinkSeed[] };

type MockCategory = (typeof mockCategories)[number] & {
  lifecycle_status?: string | null;
};

const ID_PREFIX = "665f0c0ffee00000000b";

function seed(
  n: string,
  brand: string | null,
  name: string,
  source: AdminV2BrandPartner,
  state: AdminV2ProgramState,
  rate: number | null,
  where: string,
  category: string,
  more: { display?: string; topBrand?: boolean } = {},
): LinkSeed {
  const worldwide = where === ADMIN_V2_BRAND_LIST_WORLDWIDE;
  return {
    id: `${ID_PREFIX}${n}`,
    brand: brand === null ? null : `${ID_PREFIX}${brand}`,
    name,
    display: more.display ?? "",
    source,
    state,
    rate,
    countries: worldwide ? [] : [where],
    worldwide,
    topBrand: more.topBrand === true,
    category,
    logo: "",
  };
}

/**
 * Shopee has seven links (every programme state in Thailand, one link in
 * Singapore) and a pick; Agoda is worldwide with a pick; Adidas has one link
 * (a programme row with its brand); Banana IT has no brand; Central has no
 * live link; Zalora has two live links and no pick, so no main link.
 */
const BRANDS: BrandSeed[] = [
  {
    id: `${ID_PREFIX}1001`,
    name: "Shopee",
    logo: "",
    pick: `${ID_PREFIX}0001`,
  },
  { id: `${ID_PREFIX}1002`, name: "Lazada", logo: "", pick: null },
  { id: `${ID_PREFIX}1003`, name: "Agoda", logo: "", pick: `${ID_PREFIX}0010` },
  { id: `${ID_PREFIX}1004`, name: "Adidas", logo: "", pick: null },
  { id: `${ID_PREFIX}1005`, name: "Central", logo: "", pick: null },
  { id: `${ID_PREFIX}1006`, name: "Zalora", logo: "", pick: null },
];
const BRAND_BY_ID = new Map(BRANDS.map((brand) => [brand.id, brand]));
/**
 * #5705: brand parents with no link yet, made in Create brand only (the live
 * list's shape on 27 Oct). The Brands list lists links, so it never shows
 * them; No-offer brands lists them (`GET /brand?without_offer=true`). Aisle
 * is the parent the width harness opens on /brands/parent/[id]. `country` is
 * the brand's home country (ISO-2).
 */
const PARENT_ONLY_BRANDS: ReadonlyArray<{
  id: string;
  name: string;
  country: string;
  shopSlug: string;
}> = [
  { id: `${ID_PREFIX}1007`, name: "Aisle", country: "TH", shopSlug: "aisle" },
  {
    id: `${ID_PREFIX}1008`,
    name: "GoMining",
    country: "SG",
    shopSlug: "gomining",
  },
];
const LINKS: LinkSeed[] = [
  seed(
    "0001",
    "1001",
    "Shopee TH - CPS",
    "involve",
    "live",
    15,
    "TH",
    "Marketplace",
    { topBrand: true },
  ),
  seed(
    "0002",
    "1001",
    "Shopee TH - App",
    "involve",
    "live",
    3.5,
    "TH",
    "Marketplace",
  ),
  seed(
    "0003",
    "1001",
    "Shopee TH - Mall",
    "accesstrade",
    "pending_review",
    5.6,
    "TH",
    "Marketplace",
  ),
  seed(
    "0004",
    "1001",
    "Shopee TH - KOL",
    "involve",
    "inactive",
    12.69,
    "TH",
    "Marketplace",
  ),
  seed(
    "0005",
    "1001",
    "Shopee TH - New",
    "involve",
    "hidden_by_partner",
    5.49,
    "TH",
    "Marketplace",
  ),
  seed(
    "0006",
    "1001",
    "Shopee TH - Coupons",
    "optimise",
    "cashback_not_allowed",
    1.4,
    "TH",
    "Marketplace",
  ),
  seed(
    "0007",
    "1002",
    "Lazada TH - CPS",
    "involve",
    "live",
    8.5,
    "TH",
    "Marketplace",
  ),
  seed(
    "0008",
    "1002",
    "Lazada TH - App",
    "accesstrade",
    "rejected",
    6,
    "TH",
    "Marketplace",
  ),
  seed(
    "0009",
    "1003",
    "Agoda - CPS",
    "optimise",
    "live",
    4,
    ADMIN_V2_BRAND_LIST_WORLDWIDE,
    "Travel",
  ),
  seed(
    "0010",
    "1003",
    "Agoda - Hotels",
    "impact",
    "live",
    6,
    ADMIN_V2_BRAND_LIST_WORLDWIDE,
    "Travel",
  ),
  seed(
    "0011",
    null,
    "Banana IT TH - CPS",
    "involve",
    "inactive",
    5,
    "TH",
    "Electronics",
    { display: "Banana IT" },
  ),
  seed(
    "0012",
    "1004",
    "Adidas TH - CPS",
    "manual",
    "live",
    7,
    "TH",
    "Fashion",
    { topBrand: true },
  ),
  seed(
    "0013",
    "1005",
    "Central TH - CPS",
    "involve",
    "pending_review",
    3,
    "TH",
    "Department store",
  ),
  seed(
    "0014",
    "1005",
    "Central TH - App",
    "optimise",
    "hidden_by_partner",
    2,
    "TH",
    "Department store",
  ),
  seed(
    "0015",
    "1001",
    "Shopee SG - CPS",
    "involve",
    "live",
    3.2,
    "SG",
    "Marketplace",
  ),
  seed(
    "0016",
    "1006",
    "Zalora TH - CPS",
    "involve",
    "live",
    9,
    "TH",
    "Fashion",
  ),
  seed(
    "0017",
    "1006",
    "Zalora TH - App",
    "accesstrade",
    "live",
    4,
    "TH",
    "Fashion",
  ),
];

/** Category ids in the saved order; empty until the first save. */
let categoryOrder: string[] = [];

/** #3981: the fixture brands switched off in this session, by brand id. */
const switchedOff = new Map<string, AdminV2BrandSwitchedOff>();

/**
 * #4365: brand country lists saved in this session, by brand id; an empty
 * list is worldwide. No entry means none was saved here (the API then reads
 * the list from the brand's programs).
 */
const brandCountries = new Map<string, string[]>();

/** Fixture brand ids the Brands list seeds (Shopee TH). */
const FIXTURE_BRAND_SHOPEE = "665f0c0ffee00000000b1001";

/** #4365: shop slugs already held by fixture brands. */
const TAKEN_SHOP_SLUGS: ReadonlyArray<{ id: string; slug: string }> = [
  { id: FIXTURE_BRAND_SHOPEE, slug: "shopee" },
  { id: "665f0c0ffee00000000b1002", slug: "lazada" },
  ...PARENT_ONLY_BRANDS.map((brand) => ({
    id: brand.id,
    slug: brand.shopSlug,
  })),
];

/**
 * #4216: active search rules the clash check reads. Keywords overlap on
 * "travel" (blocked wins) and "hotel" (two pinned; higher weight wins).
 */
type ClashFixtureRule = {
  id: string;
  offer_id: string;
  offer_name: string;
  treatment: AdminV2SearchRuleTreatment;
  keywords: string[];
  weight: number | null;
  created_at: string;
  is_active: boolean;
};

const CLASH_FIXTURE_RULES: readonly ClashFixtureRule[] = [
  {
    id: "sr-blocked-travel",
    offer_id: "o-blocked",
    offer_name: "Hidden Travel Co",
    treatment: "blocked",
    keywords: ["travel"],
    weight: null,
    created_at: "2026-01-01T00:00:00.000Z",
    is_active: true,
  },
  {
    id: "sr-pin-hotel-hi",
    offer_id: "o-pin-hi",
    offer_name: "Hotel First",
    treatment: "pinned",
    keywords: ["hotel"],
    weight: 10,
    created_at: "2026-02-01T00:00:00.000Z",
    is_active: true,
  },
  {
    id: "sr-pin-hotel-lo",
    offer_id: "o-pin-lo",
    offer_name: "Hotel Second",
    treatment: "pinned",
    keywords: ["hotel"],
    weight: 5,
    created_at: "2026-01-15T00:00:00.000Z",
    is_active: true,
  },
  {
    id: "sr-boost-cashback",
    offer_id: "o-boost",
    offer_name: "Cashback Boost",
    treatment: "boost",
    keywords: ["cashback"],
    weight: 3,
    created_at: "2026-03-01T00:00:00.000Z",
    is_active: true,
  },
];

/** #4232: one fixture campaign waiting for a second admin. */
const SEND_BACK_CAMPAIGN_ID = "nc-send-back-1";
type SendBackCampaign = {
  id: string;
  name: string;
  status: "review_required" | "draft";
  market: string;
  copy: { en: { title: string; body: string } };
  audience: { countries: string[] };
  channels: Array<"push" | "email">;
  created_by: string;
  updated_by: string;
  approved_by: string | null;
  approved_at: string | null;
  send_back: AdminV2CampaignSendBackRecord | null;
  created_at: string;
  updated_at: string;
};

let sendBackFixture: SendBackCampaign = {
  id: SEND_BACK_CAMPAIGN_ID,
  name: "October push",
  status: "review_required",
  market: "TH",
  copy: { en: { title: "Earn more", body: "Shop with GoGoCash this week." } },
  audience: { countries: ["TH"] },
  channels: ["push"],
  created_by: "writer@gogocash.co",
  updated_by: "writer@gogocash.co",
  approved_by: null,
  approved_at: null,
  send_back: null,
  created_at: "2026-10-28T08:00:00.000Z",
  updated_at: "2026-10-28T09:00:00.000Z",
};

export function __resetMockAdminV2BrandsMarketingForTest(): void {
  brandJoins.clear();
  joinRequests.clear();
  joinedCampaigns.clear();
  nextJoin = 1;
  categoryOrder = [];
  switchedOff.clear();
  brandCountries.clear();
  sendBackFixture = {
    id: SEND_BACK_CAMPAIGN_ID,
    name: "October push",
    status: "review_required",
    market: "TH",
    copy: {
      en: { title: "Earn more", body: "Shop with GoGoCash this week." },
    },
    audience: { countries: ["TH"] },
    channels: ["push"],
    created_by: "writer@gogocash.co",
    updated_by: "writer@gogocash.co",
    approved_by: null,
    approved_at: null,
    send_back: null,
    created_at: "2026-10-28T08:00:00.000Z",
    updated_at: "2026-10-28T09:00:00.000Z",
  };
}

function ok(body: unknown): MockApiResult {
  return { status: 200, body };
}

/** The one builder for every error: the API's envelope; a list of messages is joined with ", ". */
function apiError(
  status: number,
  message: string | string[],
  path: string,
  code?: AdminV2BrandJoinErrorCode,
): MockApiResult {
  const body: AdminV2BrandsMarketingErrorBody = {
    statusCode: status,
    ...(code ? { code } : {}),
    message: Array.isArray(message) ? message.join(", ") : message,
    timestamp: new Date().toISOString(),
    path,
  };
  return { status, body };
}

/** The request path as the filter logs it: each query value redacted, the names kept. */
function apiPath(input: MockApiInput): string {
  const base = `/${input.path.join("/")}`;
  const names = [...input.searchParams.keys()];
  if (names.length === 0) return base;
  return `${base}?${names.map((name) => `${name}=[redacted]`).join("&")}`;
}

function isMockState(value: string | undefined): value is MockState {
  return MOCK_STATES.some((state) => state === value);
}

/** `NEXT_PUBLIC_ADMIN_V2_MOCK`, read on every request: an exact key wins over "*". */
function stateFor(key: RouteKey): MockState | null {
  const states = new Map<string, MockState>();
  for (const part of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name, state] = part.split(":").map((text) => text.trim());
    if (name && isMockState(state)) states.set(name, state);
  }
  return states.get(key) ?? states.get("*") ?? null;
}

function bodyObject(body: unknown): Record<string, unknown> {
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

/** validator's isLength count, which `@MaxLength` reads. */
function validatorLength(value: string): number {
  return (
    value.length -
    (value.match(SELECTOR_AFTER_CHARACTER) ?? []).length -
    (value.match(SURROGATE_PAIR) ?? []).length
  );
}

/* ---------- Rows, as the API builds them ---------- */

/** The API's `inCountry`: a worldwide link counts in every country; GLOBAL lists only those. */
function inCountry(link: LinkSeed, country: string): boolean {
  if (link.worldwide) return true;
  if (country === ADMIN_V2_BRAND_LIST_WORLDWIDE) return false;
  return link.countries.includes(country);
}

/** The API's `effectiveMainLinkId`: the pick while it is live here, else the only live link. */
function mainOf(links: LinkSeed[], pick: string | null): LinkSeed | null {
  const picked = links.find((link) => link.id === pick);
  if (picked && picked.state === "live") return picked;
  const live = links.filter((link) => link.state === "live");
  return live.length === 1 ? live[0] : null;
}

/** The API's `orderProgrammes`: the main link, live worldwide links, by state, then A to Z. */
function inRowOrder(links: LinkSeed[], main: LinkSeed | null): LinkSeed[] {
  const rank = (link: LinkSeed) => {
    if (link === main) return 0;
    if (link.worldwide && link.state === "live") return 0.5;
    return STATE_RANK[link.state];
  };
  return [...links].sort(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name),
  );
}

function programmeOf(link: LinkSeed): AdminV2BrandListProgram {
  return {
    offer_id: link.id,
    name: link.name,
    partner: PARTNER_LABELS[link.source],
    state: link.state,
  };
}

/** NEW `top_brand`: one of the brand's links, in any country, is its Top Brands link. */
function isTopBrand(brandId: string): boolean {
  return LINKS.some((link) => link.brand === brandId && link.topBrand);
}

/** The API's `brandRow`: a brand with more than one link in total. */
function brandRow(brand: BrandSeed, members: LinkSeed[]): AdminV2BrandListRow {
  const main = mainOf(members, brand.pick);
  const programmes = inRowOrder(members, main);
  const lead = main ?? members[0];
  return {
    kind: "brand",
    brand_id: brand.id,
    offer_id: null,
    name: brand.name || programmes[0].name,
    category: lead.category,
    logo: brand.logo || lead.logo,
    programmes: programmes.map(programmeOf),
    main_link: main ? { offer_id: main.id, name: main.name } : null,
    customer_rate: main ? main.rate : null,
    status: programmes.some((link) => link.state === "live")
      ? "live"
      : "inactive",
    worldwide: programmes.every((link) => link.worldwide),
    top_brand: isTopBrand(brand.id),
  };
}

/** The API's `looseRow`: a link with no brand, or the only link of its brand. */
function looseRow(
  link: LinkSeed,
  brand: BrandSeed | null,
): AdminV2BrandListRow {
  const live = link.state === "live";
  return {
    kind: "programme",
    brand_id: brand ? brand.id : null,
    offer_id: link.id,
    name: brand?.name || link.display || link.name,
    category: link.category,
    logo: brand?.logo || link.logo,
    programmes: [programmeOf(link)],
    main_link: live ? { offer_id: link.id, name: link.name } : null,
    customer_rate: live ? link.rate : null,
    status: live ? "live" : "inactive",
    worldwide: link.worldwide,
    top_brand: link.topBrand,
  };
}

/** The API's `list()` before its filters: grouped brands, then loose links. */
function rowsFor(country: string): BuiltRow[] {
  const grouped = new Map<string, LinkSeed[]>();
  const loose: LinkSeed[] = [];
  for (const link of LINKS.filter((item) => inCountry(item, country))) {
    if (link.brand && BRAND_BY_ID.has(link.brand)) {
      grouped.set(link.brand, [...(grouped.get(link.brand) ?? []), link]);
    } else {
      loose.push(link);
    }
  }
  const rows: BuiltRow[] = [];
  for (const [brandId, members] of grouped) {
    const brand = BRAND_BY_ID.get(brandId);
    if (!brand) continue;
    const total = LINKS.filter((link) => link.brand === brandId).length;
    rows.push(
      total > 1
        ? { row: brandRow(brand, members), links: members }
        : { row: looseRow(members[0], brand), links: members },
    );
  }
  for (const link of loose) {
    rows.push({ row: looseRow(link, null), links: [link] });
  }
  return rows;
}

/* ---------- Filters and sort ---------- */

function hasState(built: BuiltRow, state: string): boolean {
  return built.row.programmes.some((programme) => programme.state === state);
}

function hasPartner(built: BuiltRow, partner: string): boolean {
  return built.links.some((link) => link.source === partner);
}

/** Today's search: the row name, a programme name or a partner label. */
function matchesSearch(built: BuiltRow, search: string): boolean {
  const { row } = built;
  if (row.name.toLowerCase().includes(search)) return true;
  return row.programmes.some(
    (programme) =>
      programme.name.toLowerCase().includes(search) ||
      programme.partner.toLowerCase().includes(search),
  );
}

function byName(a: BuiltRow, b: BuiltRow): number {
  return a.row.name.localeCompare(b.row.name);
}

function liveRank(built: BuiltRow): number {
  return built.row.status === "live" ? 0 : 1;
}

function rateOf(built: BuiltRow): number {
  return built.row.customer_rate ?? -1;
}

/** NEW `sort=live_rate`: live rows first, then the higher rate (none after), then A to Z. */
function byLiveThenRate(a: BuiltRow, b: BuiltRow): number {
  const live = liveRank(a) - liveRank(b);
  const rate = rateOf(b) - rateOf(a);
  return live || rate || byName(a, b);
}

/** Today's multi, status and search, and the NEW state and partner; each narrows on its own. */
function filtered(rows: BuiltRow[], query: URLSearchParams): BuiltRow[] {
  const multi = query.get("multi") === "true";
  const status = query.get("status");
  const state = query.get("state");
  const partner = query.get("partner");
  const search = (query.get("search") ?? "").trim().toLowerCase();
  const order = query.get("sort") === "live_rate" ? byLiveThenRate : byName;
  return rows
    .filter((built) => !multi || built.row.programmes.length > 1)
    .filter((built) => !status || built.row.status === status)
    .filter((built) => !state || hasState(built, state))
    .filter((built) => !partner || hasPartner(built, partner))
    .filter((built) => !search || matchesSearch(built, search))
    .sort(order);
}

/* ---------- Validation, as the API's pipe and service answer ---------- */

/** The pipe's words for `country` (MaxLength, IsNotEmpty, IsString). */
function countryMessages(raw: string | null): string[] {
  const messages: string[] = [];
  if (raw === null || validatorLength(raw) > MAX_COUNTRY_LENGTH) {
    messages.push(
      `country must be shorter than or equal to ${MAX_COUNTRY_LENGTH} characters`,
    );
  }
  if (raw === null || raw === "") messages.push("country should not be empty");
  if (raw === null) messages.push("country must be a string");
  return messages;
}

/** The pipe's words for `search` (MaxLength; a sent value is always text). */
function searchMessages(raw: string | null): string[] {
  if (raw === null || validatorLength(raw) <= MAX_SEARCH_LENGTH) return [];
  return [
    `search must be shorter than or equal to ${MAX_SEARCH_LENGTH} characters`,
  ];
}

/** The pipe's words for an `@IsIn` key. */
function oneOf(
  query: URLSearchParams,
  name: string,
  values: readonly string[],
): string[] {
  const raw = query.get(name);
  if (raw === null || values.includes(raw)) return [];
  return [`${name} must be one of the following values: ${values.join(", ")}`];
}

/** The pipe's words for `page` and `limit`: `@Type(() => Number)`, then Max, Min, IsInt. */
function numberMessages(
  query: URLSearchParams,
  name: string,
  max: number,
): string[] {
  const raw = query.get(name);
  if (raw === null) return [];
  const value = Number(raw);
  const messages: string[] = [];
  if (!(value <= max)) messages.push(`${name} must not be greater than ${max}`);
  if (!(value >= 1)) messages.push(`${name} must not be less than 1`);
  if (!Number.isInteger(value)) {
    messages.push(`${name} must be an integer number`);
  }
  return messages;
}

/**
 * The pipe's words for `ListBrandPagesQueryDto`: its keys in declaration
 * order, each key's failures as the pipe reports them (the bottom decorator
 * first), then the NEW keys the server appends.
 */
function listQueryMessages(query: URLSearchParams): string[] {
  return [
    ...countryMessages(query.get("country")),
    ...searchMessages(query.get("search")),
    ...oneOf(query, "multi", ["true", "false"]),
    ...oneOf(query, "status", ["live", "inactive"]),
    ...numberMessages(query, "page", MAX_PAGE),
    ...numberMessages(query, "limit", ADMIN_V2_BRAND_LIST_MAX_LIMIT),
    ...oneOf(query, "state", ADMIN_V2_PROGRAM_STATES),
    ...oneOf(query, "partner", ADMIN_V2_BRAND_PARTNERS),
    ...oneOf(query, "sort", ADMIN_V2_BRAND_LIST_SORTS),
  ];
}

/** The API's country read: GLOBAL or INTERNATIONAL, else a two-letter code. */
function normalizeCountry(raw: string): string | null {
  const text = raw.trim().toUpperCase();
  if (text === "GLOBAL" || text === "INTERNATIONAL") {
    return ADMIN_V2_BRAND_LIST_WORLDWIDE;
  }
  return /^[A-Z]{2}$/.test(text) ? text : null;
}

/** The API's `positiveInt`: a whole number of at least 1, capped; else the fallback. */
function positiveInt(
  raw: string | null,
  fallback: number,
  max: number,
): number {
  const value = Math.floor(Number(raw));
  return raw !== null && Number.isFinite(value) && value >= 1
    ? Math.min(value, max)
    : fallback;
}

/* ---------- Routes ---------- */

function listBrands(
  query: URLSearchParams,
  state: MockState | null,
  path: string,
): MockApiResult {
  const messages = listQueryMessages(query);
  if (messages.length > 0) return apiError(400, messages, path);
  const country = normalizeCountry(query.get("country") ?? "");
  if (country === null) {
    return apiError(400, ADMIN_V2_BRAND_LIST_BAD_COUNTRY_MESSAGE, path);
  }
  const limit = positiveInt(
    query.get("limit"),
    ADMIN_V2_BRAND_LIST_DEFAULT_LIMIT,
    ADMIN_V2_BRAND_LIST_MAX_LIMIT,
  );
  const page = positiveInt(query.get("page"), 1, Number.MAX_SAFE_INTEGER);
  const rows = state === "empty" ? [] : filtered(rowsFor(country), query);
  const answer: AdminV2BrandListResponse = {
    data: rows.slice((page - 1) * limit, page * limit).map(({ row }) => row),
    page,
    limit,
    total: rows.length,
    totalPages: Math.ceil(rows.length / limit),
  };
  return ok(answer);
}

function emptyCounts(): AdminV2BrandListCounts {
  return {
    brands_live: 0,
    brands_inactive: 0,
    programs_live: 0,
    programs_inactive: 0,
    programs_hidden_by_partner: 0,
    programs_pending_review: 0,
    programs_rejected: 0,
    programs_cashback_not_allowed: 0,
  };
}

/** NEW: one country's frames, over every row the list shows there with no filter. */
function countsFor(country: string): AdminV2BrandListCounts {
  const counts = emptyCounts();
  for (const { row } of rowsFor(country)) {
    if (row.status === "live") counts.brands_live += 1;
    else counts.brands_inactive += 1;
    for (const programme of row.programmes) {
      counts[PROGRAM_COUNT_KEY[programme.state]] += 1;
    }
  }
  return counts;
}

/** NEW: each country a link names, plus GLOBAL when a worldwide link exists (head office). */
function countryItems(): AdminV2BrandListSummary["items"] {
  const codes = new Set(LINKS.flatMap((link) => link.countries));
  if (LINKS.some((link) => link.worldwide)) {
    codes.add(ADMIN_V2_BRAND_LIST_WORLDWIDE);
  }
  const items: AdminV2BrandListSummary["items"] = {};
  for (const code of [...codes].sort()) {
    items[code] = { counts: { brands: rowsFor(code).length } };
  }
  return items;
}

function brandSummary(
  query: URLSearchParams,
  state: MockState | null,
  path: string,
): MockApiResult {
  const messages = countryMessages(query.get("country"));
  if (messages.length > 0) return apiError(400, messages, path);
  const country = normalizeCountry(query.get("country") ?? "");
  if (country === null) {
    return apiError(400, ADMIN_V2_BRAND_LIST_BAD_COUNTRY_MESSAGE, path);
  }
  const empty = state === "empty";
  const answer: AdminV2SummaryResponse<AdminV2BrandListSummary> = {
    summary: {
      counts: empty ? emptyCounts() : countsFor(country),
      totals: {},
      items: empty ? {} : countryItems(),
      asOf: new Date().toISOString(),
    },
  };
  return ok(answer);
}

/** The categories the admin list shows, as mockApiCore reads them: active, or with no lifecycle yet. */
function activeCategories(): MockCategory[] {
  const all: MockCategory[] = [...mockCategories, ...mockCreatedCategories];
  return all.filter(
    (category) =>
      category.lifecycle_status == null ||
      category.lifecycle_status === "active",
  );
}

/** NEW: the saved order first, then the categories with no place yet, oldest first. */
function categoriesInOrder(): MockCategory[] {
  const active = activeCategories();
  const placed = categoryOrder.flatMap((id) =>
    active.filter((category) => category._id === id),
  );
  const placedIds = new Set(placed.map((category) => category._id));
  const unplaced = active.filter((category) => !placedIds.has(category._id));
  return [...placed, ...unplaced];
}

function listCategories(
  query: URLSearchParams,
  state: MockState | null,
): MockApiResult {
  if (state === "empty") return ok([]);
  // As mockApiCore and the API: a case-insensitive part of the name.
  const search = (query.get("search") ?? "").toLowerCase();
  return ok(
    categoriesInOrder().filter(
      (category) => !search || category.name.toLowerCase().includes(search),
    ),
  );
}

/** The pipe's words for the order body: IsString (each), ArrayNotEmpty, IsArray. */
function orderBodyMessages(order: unknown): string[] {
  const messages: string[] = [];
  const values: unknown[] = Array.isArray(order) ? order : [order];
  if (values.some((value) => typeof value !== "string")) {
    messages.push("each value in order must be a string");
  }
  if (!Array.isArray(order) || order.length === 0) {
    messages.push("order should not be empty");
  }
  if (!Array.isArray(order)) messages.push("order must be an array");
  return messages;
}

/** NEW `PUT /admin/category-order`: exactly the categories shown, each once, else 409. */
function saveCategoryOrder(body: unknown, path: string): MockApiResult {
  const order = bodyObject(body).order;
  const messages = orderBodyMessages(order);
  if (messages.length > 0 || !Array.isArray(order)) {
    return apiError(400, messages, path);
  }
  const ids = order.map(String);
  const shown = activeCategories().map((category) => category._id);
  const once = new Set(ids).size === ids.length;
  const sameSize = ids.length === shown.length;
  const known = ids.every((id) => shown.includes(id));
  if (!once || !sameSize || !known) {
    return apiError(409, ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE, path);
  }
  categoryOrder = ids;
  const answer: AdminV2CategoryOrderResponse = { order: [...ids] };
  return ok(answer);
}

/**
 * `SwitchBrandDto` through the API's pipe (#3981), in the order it reports:
 * `on`, then the reason's length, emptiness and type. The reason is trimmed
 * first, and on a switch-on a blank one is no reason.
 */
function switchBodyMessages(on: unknown, reason: unknown): string[] {
  const messages: string[] = [];
  if (typeof on !== "boolean") messages.push("on must be a boolean value");
  if (on === true && (reason === undefined || reason === "")) return messages;
  if (
    typeof reason !== "string" ||
    validatorLength(reason) > ADMIN_V2_BRAND_SWITCH_REASON_MAX_LENGTH
  ) {
    messages.push(
      `reason must be shorter than or equal to ${ADMIN_V2_BRAND_SWITCH_REASON_MAX_LENGTH} characters`,
    );
  }
  if (reason === undefined || reason === null || reason === "") {
    messages.push(ADMIN_V2_BRAND_SWITCH_REASON_REQUIRED_MESSAGE);
  }
  if (typeof reason !== "string") messages.push("reason must be a string");
  return messages;
}

/** `PATCH /brand/:id/switch` (#3981), as `BrandService.switchBrand` answers. */
function switchBrand(
  brandId: string,
  body: unknown,
  path: string,
): MockApiResult {
  const fields = bodyObject(body);
  const reason =
    typeof fields.reason === "string" ? fields.reason.trim() : fields.reason;
  const messages = switchBodyMessages(fields.on, reason);
  if (messages.length > 0) return apiError(400, messages, path);
  const brand = BRANDS.find((seed) => seed.id === brandId);
  if (!brand) return apiError(404, "Brand not found.", path);
  const record = switchedOff.get(brandId);
  if (fields.on === false) {
    if (record) {
      return apiError(409, `${brand.name} is already switched off.`, path);
    }
    const hidden = LINKS.filter(
      (link) => link.brand === brandId && link.state !== "inactive",
    ).length;
    const next: AdminV2BrandSwitchedOff = {
      reason: reason as string,
      by: "admin@gogocash.co",
      at: new Date().toISOString(),
      program_count: hidden,
    };
    switchedOff.set(brandId, next);
    const answer: AdminV2BrandSwitchResponse = {
      id: brandId,
      on: false,
      programs: hidden,
      switched_off: next,
    };
    return ok(answer);
  }
  if (!record) return apiError(409, `${brand.name} is already on.`, path);
  switchedOff.delete(brandId);
  const answer: AdminV2BrandSwitchResponse = {
    id: brandId,
    on: true,
    programs: record.program_count,
    switched_off: null,
  };
  return ok(answer);
}

/** As the API's `@Roles('support')` with `@RequirePermission('brands:manage')`. */
function mayManageBrands(role: string): boolean {
  return meetsApiRoleFloor(role, "support", () =>
    roleCan(role, "brands:manage"),
  );
}

/** As Approve: `@Roles('approver')` with `@RequirePermission('notification:approve')`. */
function mayApproveNotifications(role: string): boolean {
  return meetsApiRoleFloor(role, "approver", () =>
    roleCan(role, "notification:approve"),
  );
}

function normalizeClashKeywords(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  if (raw.length > ADMIN_V2_SEARCH_RULE_KEYWORDS_MAX) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (typeof value !== "string") return null;
    const keyword = value.trim().toLowerCase();
    if (!keyword) continue;
    if ([...keyword].length > ADMIN_V2_SEARCH_RULE_KEYWORD_MAX_LENGTH) {
      return null;
    }
    if (seen.has(keyword)) continue;
    seen.add(keyword);
    out.push(keyword);
  }
  return out;
}

function treatmentRank(treatment: AdminV2SearchRuleTreatment): number {
  if (treatment === "blocked") return 3;
  if (treatment === "pinned") return 2;
  return 1;
}

function peerWins(
  a: ClashFixtureRule | AdminV2SearchRuleClashPeer,
  b: ClashFixtureRule | AdminV2SearchRuleClashPeer,
): number {
  const rank = treatmentRank(a.treatment) - treatmentRank(b.treatment);
  if (rank !== 0) return rank;
  const weightA = a.weight ?? 0;
  const weightB = b.weight ?? 0;
  if (weightA !== weightB) return weightA - weightB;
  const createdA = "created_at" in a ? a.created_at : "";
  const createdB = "created_at" in b ? b.created_at : "";
  // Older first when tied.
  return createdB.localeCompare(createdA);
}

function checkSearchClash(body: unknown, path: string): MockApiResult {
  const raw = (body ?? {}) as Record<string, unknown>;
  const messages: string[] = [];
  const offerId = typeof raw.offer_id === "string" ? raw.offer_id.trim() : "";
  if (!offerId) messages.push("offer_id must be a string");
  const treatment = raw.treatment;
  if (
    typeof treatment !== "string" ||
    !(ADMIN_V2_SEARCH_RULE_TREATMENTS as readonly string[]).includes(treatment)
  ) {
    messages.push(
      `treatment must be one of the following values: ${ADMIN_V2_SEARCH_RULE_TREATMENTS.join(", ")}`,
    );
  }
  const keywords = normalizeClashKeywords(raw.keywords);
  if (keywords === null) {
    messages.push("keywords must be an array of strings");
  }
  if (raw.weight !== undefined) {
    if (
      typeof raw.weight !== "number" ||
      !Number.isFinite(raw.weight) ||
      raw.weight < 0
    ) {
      messages.push("weight must not be less than 0");
    }
  }
  if (raw.rule_id !== undefined && typeof raw.rule_id !== "string") {
    messages.push("rule_id must be a string");
  }
  if (messages.length > 0) return apiError(400, messages, path);

  const draftTreatment = treatment as AdminV2SearchRuleTreatment;
  const draftWeight =
    draftTreatment === "blocked"
      ? null
      : typeof raw.weight === "number"
        ? raw.weight
        : 1;
  const excludeId = typeof raw.rule_id === "string" ? raw.rule_id.trim() : "";
  const peers = CLASH_FIXTURE_RULES.filter(
    (rule) => rule.is_active && rule.id !== excludeId,
  );
  const draftPeer: AdminV2SearchRuleClashPeer = {
    id: excludeId || "draft",
    offer_id: offerId,
    offer_name: "",
    treatment: draftTreatment,
    weight: draftWeight,
    created_at: "9999-12-31T00:00:00.000Z",
  };

  const clashes: AdminV2SearchRuleClash[] = [];
  for (const keyword of keywords ?? []) {
    const others = peers
      .filter((rule) => rule.keywords.includes(keyword))
      .map((rule): AdminV2SearchRuleClashPeer => ({
        id: rule.id,
        offer_id: rule.offer_id,
        offer_name: rule.offer_name,
        treatment: rule.treatment,
        weight: rule.weight,
        created_at: rule.created_at,
      }));
    if (others.length === 0) continue;
    const ranked = [...others].sort((a, b) => peerWins(b, a));
    const bestOther = ranked[0]!;
    const draftWins = peerWins(draftPeer, bestOther) > 0;
    const winner = draftWins
      ? {
          id: null,
          offer_id: offerId,
          offer_name: "",
          treatment: draftTreatment,
          weight: draftWeight,
          created_at: null,
        }
      : bestOther;
    clashes.push({
      keyword,
      draft_wins: draftWins,
      winner,
      others: ranked,
    });
  }

  const answer: AdminV2SearchRuleClashCheckResponse = { clashes };
  return ok(answer);
}

/**
 * #4365: the country registry this mock reads, the seeded countries the
 * mock's Markets list starts with (`mockApiCore` cannot be imported here: it
 * imports this module). The API reads its own registry, every ISO-3166
 * country once it has booted, and these seeded ones while none is stored.
 */
const MOCK_REGISTRY_COUNTRIES = SEEDED_COUNTRIES;
const MOCK_REGISTRY_CODES: ReadonlySet<string> = new Set(
  MOCK_REGISTRY_COUNTRIES.map((country) => country.iso2),
);

/**
 * The API's rule (`CountriesService.listWithRegions`) over the mock registry:
 * Southeast Asia lists the launch markets it names, in its order; every other
 * registry country follows last, under Other countries, by name.
 */
function countriesWithRegions(state: MockState | null): MockApiResult {
  if (state === "empty") {
    const answer: AdminV2CountriesWithRegionsResponse = { regions: [] };
    return ok(answer);
  }
  const names = new Map(
    MOCK_REGISTRY_COUNTRIES.map((country) => [country.iso2, country.name]),
  );
  const sea = COMPILED_COUNTRY_CODES.flatMap((iso2) => {
    const name = names.get(iso2);
    return name === undefined ? [] : [{ iso2, name }];
  });
  const named = new Set(sea.map((country) => country.iso2));
  const other = [...names]
    .filter(([iso2]) => !named.has(iso2))
    .map(([iso2, name]) => ({ iso2, name }))
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
  const answer: AdminV2CountriesWithRegionsResponse = {
    regions: [
      ...(sea.length > 0
        ? [{ slug: "sea", label: "Southeast Asia", countries: sea }]
        : []),
      ...(other.length > 0
        ? [{ ...ADMIN_V2_OTHER_COUNTRIES_REGION, countries: other }]
        : []),
    ],
  };
  return ok(answer);
}

function saveBrandCountries(
  brandId: string,
  body: unknown,
  path: string,
  state: MockState | null,
): MockApiResult {
  const id = brandId.trim();
  if (!id) {
    return apiError(404, ADMIN_V2_BRAND_COUNTRIES_NOT_FOUND_MESSAGE, path);
  }
  const known =
    BRAND_BY_ID.has(id) ||
    switchedOff.has(id) ||
    brandCountries.has(id) ||
    /^[a-f0-9]{24}$/i.test(id);
  if (!known) {
    return apiError(404, ADMIN_V2_BRAND_COUNTRIES_NOT_FOUND_MESSAGE, path);
  }
  const raw = (body ?? {}) as { countries?: unknown };
  if (!Array.isArray(raw.countries)) {
    return apiError(400, "countries must be an array", path);
  }
  const countries: string[] = [];
  const seen = new Set<string>();
  for (const value of raw.countries) {
    if (typeof value !== "string") {
      return apiError(400, ADMIN_V2_BRAND_COUNTRIES_BAD_CODE_MESSAGE, path);
    }
    const code = value.trim().toUpperCase();
    // As the API: a code the registry does not hold is refused too.
    if (!/^[A-Z]{2}$/.test(code) || !MOCK_REGISTRY_CODES.has(code)) {
      return apiError(400, ADMIN_V2_BRAND_COUNTRIES_BAD_CODE_MESSAGE, path);
    }
    if (seen.has(code)) continue;
    seen.add(code);
    countries.push(code);
  }
  const before = brandCountries.get(id);
  const unchanged =
    before !== undefined &&
    before.length === countries.length &&
    before.every((code, index) => code === countries[index]);
  // As the API: a save that changes nothing writes nothing, so it cannot
  // lose a race; any other save under "conflict" draws the lost race.
  if (state === "conflict" && !unchanged) {
    return apiError(409, ADMIN_V2_BRAND_COUNTRIES_CHANGED_MESSAGE, path);
  }
  brandCountries.set(id, countries);
  const answer: AdminV2BrandCountriesResponse = {
    id,
    countries,
    worldwide: countries.length === 0,
  };
  return ok(answer);
}

function shopSlugCheck(
  query: URLSearchParams,
  state: MockState | null,
  path: string,
): MockApiResult {
  const raw = query.get("slug");
  if (raw === null) {
    return apiError(400, "slug must be a string", path);
  }
  if ([...raw].length > ADMIN_V2_BRAND_SHOP_SLUG_MAX_LENGTH) {
    return apiError(
      400,
      `slug must be shorter than or equal to ${ADMIN_V2_BRAND_SHOP_SLUG_MAX_LENGTH} characters`,
      path,
    );
  }
  const slug = raw.trim().toLowerCase();
  const brandId = (query.get("brand_id") ?? "").trim();
  if (state === "empty") {
    const answer: AdminV2BrandShopSlugCheck = {
      slug,
      available: true,
      reason: null,
    };
    return ok(answer);
  }
  let reason: AdminV2BrandShopSlugRefusal | null = null;
  if (!slug) reason = "empty";
  else if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) reason = "invalid_format";
  else if (
    TAKEN_SHOP_SLUGS.some((row) => row.slug === slug && row.id !== brandId)
  ) {
    reason = "taken";
  }
  const answer: AdminV2BrandShopSlugCheck = {
    slug,
    available: reason === null,
    reason,
  };
  return ok(answer);
}

function applySendBack(
  campaignId: string,
  body: unknown,
  path: string,
  state: MockState | null,
): MockApiResult {
  if (campaignId !== sendBackFixture.id) {
    return apiError(404, ADMIN_V2_CAMPAIGN_SEND_BACK_NOT_FOUND_MESSAGE, path);
  }
  // The API sends back any campaign that has not started sending (#4232).
  if (
    state === "empty" ||
    !["draft", "scheduled", "review_required"].includes(sendBackFixture.status)
  ) {
    return apiError(409, ADMIN_V2_CAMPAIGN_SEND_BACK_NOT_WAITING_MESSAGE, path);
  }
  const raw = (body ?? {}) as {
    note?: unknown;
    expected_updated_at?: unknown;
  };
  const note = typeof raw.note === "string" ? raw.note.trim() : "";
  if (!note) {
    return apiError(
      400,
      ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_REQUIRED_MESSAGE,
      path,
    );
  }
  if ([...note].length > ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_MAX_LENGTH) {
    return apiError(
      400,
      `note must be shorter than or equal to ${ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_MAX_LENGTH} characters`,
      path,
    );
  }
  if (raw.expected_updated_at !== undefined) {
    if (typeof raw.expected_updated_at !== "string") {
      return apiError(
        400,
        "expected_updated_at must be an ISO-8601 timestamp.",
        path,
      );
    }
    if (raw.expected_updated_at !== sendBackFixture.updated_at) {
      return apiError(
        409,
        "This campaign changed while you were reviewing it. Reload it and try again.",
        path,
      );
    }
  }
  const by = "mock-admin@gogocash.co";
  const kept = sendBackFixture.send_back;
  if (
    sendBackFixture.status === "draft" &&
    !sendBackFixture.approved_by &&
    kept?.note === note &&
    kept.by === by
  ) {
    // The same reviewer's same note again: done already, as the API answers.
    return ok({
      campaign: sendBackAnswer(kept),
      changed: false,
    } satisfies AdminV2CampaignSendBackResponse);
  }
  const at = new Date().toISOString();
  const record: AdminV2CampaignSendBackRecord = { note, by, at };
  sendBackFixture = {
    ...sendBackFixture,
    status: "draft",
    approved_by: null,
    approved_at: null,
    send_back: record,
    updated_at: at,
  };
  const answer: AdminV2CampaignSendBackResponse = {
    campaign: sendBackAnswer(record),
    changed: true,
  };
  return ok(answer);
}

function sendBackAnswer(
  record: AdminV2CampaignSendBackRecord,
): AdminV2CampaignSendBackResponse["campaign"] {
  return {
    id: sendBackFixture.id,
    name: sendBackFixture.name,
    status: "draft",
    copy: sendBackFixture.copy,
    audience: sendBackFixture.audience,
    channels: sendBackFixture.channels,
    created_by: sendBackFixture.created_by,
    updated_by: sendBackFixture.updated_by,
    created_at: sendBackFixture.created_at,
    updated_at: sendBackFixture.updated_at,
    send_back: record,
  };
}

/* ---------- #4971 (BE-19): one invite code's journeys ---------- */

/** The fixture code, and its inviter's member id (a `referral_id` link). */
const INVITE_FIXTURE_CODE = "GG7N2K";
const INVITE_FIXTURE_INVITER = "665f0c0ffee00000000c0001";
/** The API's `REFERRAL_ID_PATTERN`: a member id reads as an invite too. */
const REFERRAL_ID = /^[0-9a-f]{24}$/i;
const MS_MINUTE = 60_000;
const MS_DAY = 86_400_000;
/** Minutes from the join (Created an account) to each step, for a drawn trail. */
const STEP_OFFSET_MINUTES: Record<AdminV2ReferralJourneyStep, number> = {
  link_opened: -12,
  inviter_shown: -12,
  consent_shown: -11,
  consent_declined: -10,
  consent_accepted: -10,
  signup_started: -8,
  signup_completed: 0,
  phone_verified: 5,
  first_activation: 20 * 60,
  first_conversion_approved: 30 * 60,
};

type InviteJourneySeed = {
  friend: string;
  joinedDaysAgo: number;
  device: string;
  linkShape: AdminV2ReferralLinkShape | null;
  consent: boolean;
  reached: AdminV2ReferralJourneyStep[];
};

/** Most recent join first, as the API answers. */
const INVITE_JOURNEY_SEEDS: readonly InviteJourneySeed[] = [
  {
    friend: "665f0c0ffee00000000c0101",
    joinedDaysAgo: 2,
    device: "iphone",
    linkShape: "ref",
    consent: true,
    reached: [
      "link_opened",
      "inviter_shown",
      "consent_shown",
      "consent_accepted",
      "signup_started",
      "signup_completed",
      "phone_verified",
      "first_activation",
      "first_conversion_approved",
    ],
  },
  {
    friend: "665f0c0ffee00000000c0102",
    joinedDaysAgo: 9,
    device: "android",
    linkShape: "ref",
    consent: false,
    reached: [
      "link_opened",
      "inviter_shown",
      "consent_shown",
      "consent_declined",
      "signup_started",
      "signup_completed",
    ],
  },
  {
    friend: "665f0c0ffee00000000c0103",
    joinedDaysAgo: 30,
    device: "mac",
    linkShape: "referral_id",
    consent: true,
    reached: [
      "link_opened",
      "inviter_shown",
      "consent_shown",
      "consent_accepted",
      "signup_started",
      "signup_completed",
      "phone_verified",
    ],
  },
];

/**
 * Two busy codes, for the counts the panel draws past one answer: MANY64 has
 * 64 joined friends, so an answer lists 50 "of 64"; CAPPED has as many as one
 * search reads and more on record past them, so its total is the read cap, a
 * floor ("500 or more"), and `total_capped` is true.
 */
const INVITE_BUSY_CODES: ReadonlyMap<
  string,
  { friends: number; capped: boolean }
> = new Map([
  ["MANY64", { friends: 64, capped: false }],
  ["CAPPED", { friends: ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX, capped: true }],
]);

/** `count` friends on a busy code, three hours apart, the latest first. */
function busyInviteSeeds(count: number): InviteJourneySeed[] {
  return Array.from({ length: count }, (_, index) => {
    const consent = index % 3 !== 0;
    return {
      friend: `665f0c0ffee00000000d${index.toString(16).padStart(4, "0")}`,
      joinedDaysAgo: (1 + index) / 8,
      device: index % 2 === 0 ? "iphone" : "android",
      linkShape: "ref",
      consent,
      reached: [
        "link_opened",
        "inviter_shown",
        "consent_shown",
        consent ? "consent_accepted" : "consent_declined",
        "signup_started",
        "signup_completed",
      ],
    };
  });
}

/**
 * The API's `normalizeReferralLinkValue`: a member id, or a 6-character code;
 * "" otherwise. Written by hand, so the parity test checks it against the
 * rules in the API's source.
 */
function readInviteCode(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (REFERRAL_ID.test(trimmed)) return trimmed.toLowerCase();
  if (trimmed.length > ADMIN_V2_INVITE_CODE_MAX_LENGTH) return "";
  const code = trimmed
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  return code.length === 6 ? code : "";
}

function inviteJourney(seed: InviteJourneySeed, now: number) {
  const joined = now - seed.joinedDaysAgo * MS_DAY;
  const at = (step: AdminV2ReferralJourneyStep) =>
    new Date(joined + STEP_OFFSET_MINUTES[step] * MS_MINUTE).toISOString();
  const reached = new Set<AdminV2ReferralJourneyStep>(seed.reached);
  const furthest = ADMIN_V2_REFERRAL_JOURNEY_STEPS.filter((step) =>
    reached.has(step),
  ).at(-1);
  // Times before the join only with the friend's agreement (founder rule,
  // 15 Sep); the join always shows.
  const journey: AdminV2InviteCodeJourney = {
    friend_id: seed.friend,
    joined_at: new Date(joined).toISOString(),
    device: seed.device,
    link_shape: seed.linkShape,
    consent_granted: seed.consent,
    first_seen_at: seed.consent ? at("link_opened") : null,
    last_seen_at: seed.consent && furthest ? at(furthest) : null,
    steps: ADMIN_V2_REFERRAL_JOURNEY_STEPS.map((step) => ({
      step,
      reached: reached.has(step),
      reached_at: seed.consent && reached.has(step) ? at(step) : null,
    })),
    stopped_at: furthest ?? null,
  };
  return journey;
}

function inviteCodeJourneys(
  query: URLSearchParams,
  state: MockState | null,
  path: string,
): MockApiResult {
  const raw = query.get("code");
  const tooLong = `code must be shorter than or equal to ${ADMIN_V2_INVITE_CODE_MAX_LENGTH} characters`;
  if (raw === null) {
    return apiError(400, [tooLong, "code must be a string"], path);
  }
  if (validatorLength(raw) > ADMIN_V2_INVITE_CODE_MAX_LENGTH) {
    return apiError(400, tooLong, path);
  }
  const code = readInviteCode(raw);
  if (!code) return apiError(400, ADMIN_V2_INVITE_CODE_BAD_MESSAGE, path);
  const now = Date.now();
  const fixture =
    state !== "empty" &&
    (code === INVITE_FIXTURE_CODE || code === INVITE_FIXTURE_INVITER);
  const busy = state === "empty" ? undefined : INVITE_BUSY_CODES.get(code);
  const seeds = busy
    ? busyInviteSeeds(busy.friends)
    : fixture
      ? INVITE_JOURNEY_SEEDS
      : [];
  const journeys = seeds.map((seed) => inviteJourney(seed, now));
  const answer: AdminV2InviteCodeJourneysResponse = {
    code,
    window_days: ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS,
    since: new Date(
      now - ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS * MS_DAY,
    ).toISOString(),
    total: journeys.length,
    // Only CAPPED has joined rows on record past the ones one search reads.
    total_capped: busy?.capped === true,
    journeys: journeys.slice(0, ADMIN_V2_INVITE_CODE_JOURNEYS_MAX),
  };
  return ok(answer);
}

/**
 * Same match rule as the API Find service: same host and path, and every
 * stored query param appears on the pasted link (extra pasted params are OK).
 */
function trackingLinkMatches(stored: string, pasted: string): boolean {
  let storedUrl: URL;
  let pastedUrl: URL;
  try {
    storedUrl = new URL(stored.trim());
    pastedUrl = new URL(pasted.trim());
  } catch {
    return false;
  }
  if (
    (storedUrl.protocol !== "http:" && storedUrl.protocol !== "https:") ||
    (pastedUrl.protocol !== "http:" && pastedUrl.protocol !== "https:")
  ) {
    return false;
  }
  const host = (value: string) => value.toLowerCase().replace(/^www\./, "");
  if (host(storedUrl.hostname) !== host(pastedUrl.hostname)) return false;
  const pathOf = (pathname: string) => trimTrailingChar(pathname, "/") || "/";
  if (pathOf(storedUrl.pathname) !== pathOf(pastedUrl.pathname)) {
    return false;
  }
  for (const [key, value] of storedUrl.searchParams.entries()) {
    if (pastedUrl.searchParams.get(key) !== value) return false;
  }
  return true;
}

/** `POST /admin/find-campaign` body messages, pipe order: partner then link. */
function findCampaignBodyMessages(partner: unknown, link: unknown): string[] {
  const messages: string[] = [];
  if (
    typeof partner !== "string" ||
    !(ADMIN_V2_FIND_CAMPAIGN_PARTNERS as readonly string[]).includes(partner)
  ) {
    messages.push(
      `partner must be one of the following values: ${ADMIN_V2_FIND_CAMPAIGN_PARTNERS.join(", ")}`,
    );
  }
  if (typeof link !== "string") {
    messages.push("link must be a string");
  } else if (!link.trim()) {
    messages.push("link should not be empty");
  } else if (
    validatorLength(link.trim()) > ADMIN_V2_FIND_CAMPAIGN_LINK_MAX_LENGTH
  ) {
    messages.push(
      `link must be shorter than or equal to ${ADMIN_V2_FIND_CAMPAIGN_LINK_MAX_LENGTH} characters`,
    );
  }
  return messages;
}

/** `POST /admin/find-campaign` (#3890). */
function findCampaign(body: unknown, path: string): MockApiResult {
  const fields = bodyObject(body);
  const partner = fields.partner;
  const link =
    typeof fields.link === "string" ? fields.link.trim() : fields.link;
  const messages = findCampaignBodyMessages(partner, link);
  if (messages.length > 0) return apiError(400, messages, path);
  const partnerKey = partner as AdminV2FindCampaignPartner;
  if (partnerKey === "impact") {
    const answer: AdminV2FindCampaignResponse = {
      status: "not_supported",
      message: ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
    };
    return ok(answer);
  }
  const match = FIND_CAMPAIGNS.find(
    (row) =>
      row.partner === partnerKey &&
      trackingLinkMatches(row.tracking_link, String(link)),
  );
  if (!match) {
    const answer: AdminV2FindCampaignResponse = {
      status: "not_found",
      message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
    };
    return ok(answer);
  }
  const owner = findCampaignOwner(match.held_by);
  const found: AdminV2FindCampaignFound = owner
    ? { ...match.found, owner }
    : { ...match.found };
  // Fixture switch `find-campaign:empty` already returned not_found above via
  // state; the Optimise cashback-unavailable fixture is a query key on link.
  if (
    partnerKey === "optimise" &&
    String(link).includes("cashback_unavailable=1")
  ) {
    const answer: AdminV2FindCampaignFound = {
      ...found,
      cashback_rule: null,
      cashback_rule_note: ADMIN_V2_FIND_CAMPAIGN_CASHBACK_UNAVAILABLE_MESSAGE,
    };
    return ok(answer);
  }
  return ok(found);
}

/**
 * #5486: the API's owner answer for a fixture's `held_by`. A link id names
 * that Brands list program as the API does (`programmeView`: name, then
 * display name, then id), with its brand and countries; outside the admin's
 * markets nothing is named.
 */
function findCampaignOwner(
  heldBy: (typeof FIND_CAMPAIGNS)[number]["held_by"],
): AdminV2FindCampaignOwner | undefined {
  if (!heldBy) return undefined;
  if (heldBy === "outside_your_markets") return { in_your_markets: false };
  const program = LINKS.find((link) => link.id === heldBy.link);
  if (!program || !program.brand) return undefined;
  const brand = BRAND_BY_ID.get(program.brand);
  return {
    in_your_markets: true,
    program_id: program.id,
    program_name: program.name || program.display || program.id,
    brand: brand ? { id: brand.id, name: brand.name } : null,
    countries: program.worldwide ? [] : [...program.countries].sort(),
    is_worldwide: program.worldwide,
  };
}

/* ---------- #5486 slice B: brand match per country ---------- */

/**
 * The campaigns Find's fixtures return, as the brand match reads them: the
 * partner's offer name, its website hosts and its countries (ISO-2, in tab
 * order). `held` campaigns are already a program of one of our brands;
 * `outside` names countries outside the signed-in admin's markets.
 */
const BRAND_MATCH_CAMPAIGNS: ReadonlyArray<{
  partner: AdminV2BrandMatchPartner;
  campaign_id: string;
  name: string;
  websites: string[];
  countries: string[];
  outside?: string[];
  held?: true;
}> = [
  {
    partner: "involve",
    campaign_id: "4242",
    name: "Shopee TH - CPS",
    websites: ["shopee.co.th"],
    countries: ["TH"],
  },
  {
    partner: "involve",
    campaign_id: "5031",
    name: "Shopee TH - CPS",
    websites: ["shopee.co.th"],
    countries: ["TH"],
    held: true,
  },
  {
    partner: "involve",
    campaign_id: "6060",
    name: "Shopee SG - CPS",
    websites: ["shopee.sg"],
    countries: ["SG"],
    held: true,
  },
  {
    partner: "involve",
    campaign_id: "7208",
    name: "Shopee - CPS",
    websites: ["shopee.co.th"],
    countries: ["TH", "SG", "MY"],
  },
  {
    partner: "involve",
    campaign_id: "7300",
    name: "Zalora - CPS",
    websites: ["zalora.co.th"],
    countries: ["TH", "ID"],
    outside: ["ID"],
  },
  {
    partner: "accesstrade",
    campaign_id: "9001",
    name: "Lazada AT",
    websites: ["lazada.co.th"],
    countries: [],
  },
  {
    partner: "optimise",
    campaign_id: "1001",
    name: "Acme Store",
    websites: ["acme-store.example.com"],
    countries: ["TH"],
  },
];

/** The fixture brands' websites: their programs' reviewed shop domains. */
const BRAND_WEBSITES: Readonly<Record<string, readonly string[]>> = {
  [`${ID_PREFIX}1001`]: ["shopee.co.th", "shopee.sg"],
  [`${ID_PREFIX}1002`]: ["lazada.co.th"],
  [`${ID_PREFIX}1003`]: ["agoda.com"],
  [`${ID_PREFIX}1004`]: ["adidas.co.th"],
  [`${ID_PREFIX}1005`]: ["central.co.th"],
  [`${ID_PREFIX}1006`]: ["zalora.co.th"],
};

const MATCH_BODY_KEYS = ["partner", "campaign_id", "name", "websites"];
const MATCH_CAMPAIGN_ID = new RegExp(
  `^[0-9]{1,${ADMIN_V2_BRAND_MATCH_CAMPAIGN_ID_MAX_LENGTH}}$`,
);
const PAYOUT_SUFFIX = /(?: ?- ?CP[SALICOM](?: ?\+ ?CP[SALICOM])*)$/;
const MARKET_TAG_SUFFIX =
  / ?\((?:TH|MY|SG|ID|PH|VN|TW|HK|IN|Global|International|NEW|General|KOL)\)$/i;
const MARKET_CODE_SUFFIX = / (?:Bonus )?(?:TH|MY|SG|ID|PH|VN|TW|HK|IN)$/;
const MARKETLESS_SUFFIX = / (?:Global|International)$/i;
/** Public endings of two parts the fixtures use; any other host drops one. */
const TWO_PART_ENDINGS = [
  "co.th",
  "com.my",
  "com.sg",
  "co.id",
  "com.ph",
  "com.vn",
];
const PARTNER_HOSTS: readonly string[] = Object.values(
  PARTNER_TRACKING_HOSTS,
).flat();

/**
 * A short copy of the API's name rule (`brand-match.rule.ts`): the
 * partner's programme text removed (#2839), enough for the fixtures.
 */
function matchShopName(raw: string): string {
  let name = raw.replace(/\s+/g, " ").trim();
  for (let changed = true; changed;) {
    changed = false;
    const next = name
      .replace(PAYOUT_SUFFIX, "")
      .replace(MARKET_TAG_SUFFIX, "")
      .replace(MARKET_CODE_SUFFIX, "")
      .replace(MARKETLESS_SUFFIX, "")
      .trim();
    if (next && next !== name) {
      name = next;
      changed = true;
    }
  }
  return name;
}

function matchKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/([A-Za-z])\p{M}+/gu, "$1")
    .normalize("NFC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean)
    .join(" ");
}

/** The API's `nameRelation`: same, similar or none. */
function matchRelation(a: string, b: string): "same" | "similar" | null {
  if (!a || !b) return null;
  if (a === b) return "same";
  const compact = (key: string) => key.replace(/ /g, "");
  if (compact(a) === compact(b)) return "similar";
  const aw = a.split(" ");
  const bw = b.split(" ");
  const [shorter, longer] = aw.length <= bw.length ? [aw, bw] : [bw, aw];
  const prefix = shorter.every((word, index) => longer[index] === word);
  return shorter.length < longer.length &&
    compact(shorter.join(" ")).length >= 3 &&
    prefix
    ? "similar"
    : null;
}

function matchSiteName(host: string): string | null {
  const parts = host.split(".");
  if (parts.length < 2) return null;
  const rest = TWO_PART_ENDINGS.includes(parts.slice(-2).join("."))
    ? parts.slice(0, -2)
    : parts.slice(0, -1);
  return rest.length > 0 ? rest[rest.length - 1] : null;
}

/** The API's `websiteHost` plus its tracking-host refusal; null when not a shop website. */
function matchShopHost(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  let host: string;
  try {
    host = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`)
      .hostname;
  } catch {
    return null;
  }
  host = host
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^www\./, "");
  if (/^\d+(?:\.\d+){3}$/.test(host) || !matchSiteName(host)) return null;
  const tracking = PARTNER_HOSTS.some(
    (root) => host === root || host.endsWith(`.${root}`),
  );
  return tracking ? null : host;
}

function shareSite(left: readonly string[], right: readonly string[]): boolean {
  const sites = new Set(left.map(matchSiteName));
  return right.some((host) => {
    const site = matchSiteName(host);
    return site !== null && sites.has(site);
  });
}

/** `BrandMatchDto`'s messages, in the order the API's pipe gives them. */
function brandMatchBodyMessages(fields: Record<string, unknown>): string[] {
  const messages = Object.keys(fields)
    .filter((key) => !MATCH_BODY_KEYS.includes(key))
    .map((key) => `property ${key} should not exist`);
  if (
    typeof fields.partner !== "string" ||
    !(ADMIN_V2_BRAND_MATCH_PARTNERS as readonly string[]).includes(
      fields.partner,
    )
  ) {
    messages.push(
      `partner must be one of the following values: ${ADMIN_V2_BRAND_MATCH_PARTNERS.join(", ")}`,
    );
  }
  if (
    typeof fields.campaign_id !== "string" ||
    !MATCH_CAMPAIGN_ID.test(fields.campaign_id)
  ) {
    messages.push(ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE);
  }
  const name =
    typeof fields.name === "string" ? fields.name.trim() : fields.name;
  if (name !== undefined && name !== null) {
    if (
      typeof name !== "string" ||
      validatorLength(name) > ADMIN_V2_BRAND_MATCH_NAME_MAX_LENGTH
    ) {
      messages.push(
        `name must be shorter than or equal to ${ADMIN_V2_BRAND_MATCH_NAME_MAX_LENGTH} characters`,
      );
    }
    if (name === "") messages.push("name should not be empty");
    if (typeof name !== "string") messages.push("name must be a string");
  }
  // Only absence skips the checks, as the DTO's @ValidateIf: null is 400.
  const websites = fields.websites;
  if (websites !== undefined) {
    const values = Array.isArray(websites) ? websites : [websites];
    if (
      values.some(
        (value) =>
          typeof value !== "string" ||
          validatorLength(value) > ADMIN_V2_BRAND_MATCH_WEBSITE_MAX_LENGTH,
      )
    ) {
      messages.push(
        `each value in websites must be shorter than or equal to ${ADMIN_V2_BRAND_MATCH_WEBSITE_MAX_LENGTH} characters`,
      );
    }
    if (values.some((value) => typeof value !== "string")) {
      messages.push("each value in websites must be a string");
    }
    if (
      !Array.isArray(websites) ||
      websites.length > ADMIN_V2_BRAND_MATCH_WEBSITES_MAX
    ) {
      messages.push(
        `websites must contain no more than ${ADMIN_V2_BRAND_MATCH_WEBSITES_MAX} elements`,
      );
    }
    if (!Array.isArray(websites)) messages.push("websites must be an array");
  }
  return messages;
}

/** The API's `rankCountryCandidates`: one Recommended at most, then its order, capped. */
function rankMatchCandidates(
  candidates: AdminV2BrandMatchCandidate[],
): AdminV2BrandMatchCandidate[] {
  const presence = (
    a: AdminV2BrandMatchCandidate,
    b: AdminV2BrandMatchCandidate,
  ) =>
    Number(b.programs_in_country > 0) - Number(a.programs_in_country > 0) ||
    b.programs_in_country - a.programs_in_country;
  const byId = (
    a: AdminV2BrandMatchCandidate,
    b: AdminV2BrandMatchCandidate,
  ) => (a.brand_id < b.brand_id ? -1 : a.brand_id > b.brand_id ? 1 : 0);
  const best = candidates
    .filter(
      (c) =>
        c.reason === "same_name_and_website" && !c.switched_off && c.joinable,
    )
    .sort((a, b) => presence(a, b) || byId(a, b))[0];
  const reasonRank = (reason: AdminV2BrandMatchReason) =>
    reason === "same_name_and_website" ? 0 : 1;
  return candidates
    .map((c) => ({ ...c, recommended: c.brand_id === best?.brand_id }))
    .sort(
      (a, b) =>
        Number(b.recommended) - Number(a.recommended) ||
        reasonRank(a.reason) - reasonRank(b.reason) ||
        presence(a, b) ||
        a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
        byId(a, b),
    )
    .slice(0, ADMIN_V2_BRAND_MATCH_MAX_CANDIDATES);
}

/** Partner labels, each once, in the partner list's order. */
function matchPartnerLabels(links: LinkSeed[]): string[] {
  return ADMIN_V2_BRAND_PARTNERS.filter((partner) =>
    links.some((link) => link.source === partner),
  ).map((partner) => PARTNER_LABELS[partner]);
}

/**
 * `POST /admin/brand-match` (#5486 slice B), as `BrandMatchService.match`
 * answers, over the Brands list seed. The signed-in admin reads every brand;
 * a fixture's `outside` countries name none. `empty` keeps the countries and
 * lists no brand.
 */
function brandMatch(
  body: unknown,
  path: string,
  state: MockState | null,
): MockApiResult {
  const fields = bodyObject(body);
  const messages = brandMatchBodyMessages(fields);
  if (messages.length > 0) return apiError(400, messages, path);
  let typedWebsites: string[] | null = null;
  if (Array.isArray(fields.websites)) {
    typedWebsites = [];
    for (const value of fields.websites as string[]) {
      const host = matchShopHost(value);
      if (!host) {
        return apiError(400, ADMIN_V2_BRAND_MATCH_BAD_WEBSITE_MESSAGE, path);
      }
      if (!typedWebsites.includes(host)) typedWebsites.push(host);
    }
  }
  const campaign = BRAND_MATCH_CAMPAIGNS.find(
    (row) =>
      row.partner === fields.partner &&
      Number(row.campaign_id) === Number(fields.campaign_id),
  );
  if (!campaign) {
    const answer: AdminV2BrandMatchResponse = {
      status: "not_found",
      message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
    };
    return ok(answer);
  }
  if (
    campaign.held ||
    joinedCampaigns.has(joinCampaignKey(campaign.partner, campaign.campaign_id))
  ) {
    const answer: AdminV2BrandMatchResponse = {
      status: "already_added",
      message: ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
    };
    return ok(answer);
  }
  const name = matchShopName(
    typeof fields.name === "string" ? fields.name.trim() : campaign.name,
  );
  const websites = typedWebsites ?? [...campaign.websites];
  const key = matchKey(name);
  const matched =
    state === "empty"
      ? []
      : BRANDS.flatMap((brand) => {
          const relation = matchRelation(
            key,
            matchKey(matchShopName(brand.name)),
          );
          if (!relation) return [];
          const reason: AdminV2BrandMatchReason =
            relation === "same" &&
            shareSite(websites, BRAND_WEBSITES[brand.id] ?? [])
              ? "same_name_and_website"
              : "similar_name";
          return [{ brand, reason }];
        });
  const countries = campaign.countries.map(
    (country): AdminV2BrandMatchCountry => {
      if (campaign.outside?.includes(country)) {
        return { country, in_your_markets: false };
      }
      const candidates = matched.map(({ brand, reason }) => {
        const here = LINKS.filter(
          (link) => link.brand === brand.id && inCountry(link, country),
        );
        return {
          brand_id: brand.id,
          name: brand.name,
          logo: brand.logo,
          country,
          reason,
          recommended: false,
          programs_in_country: here.length,
          partners_in_country: matchPartnerLabels(here),
          switched_off: switchedOff.has(brand.id),
          // #5549: every call reads as head office and no fixture brand is
          // worldwide, so every fixture candidate may be joined.
          joinable: true,
        };
      });
      return {
        country,
        in_your_markets: true,
        candidates: rankMatchCandidates(candidates),
      };
    },
  );
  const answer: AdminV2BrandMatchResponse = {
    status: "matched",
    from: { name, websites, countries: [...campaign.countries] },
    countries,
  };
  return ok(answer);
}

/* #5486 slice C: one join with Undo (boards 4C, 4F) */

const JOIN_BODY_KEYS = ["partner", "campaign_id", "picks", "request_id"];
const JOIN_PICK_KEYS = ["country", "brand_id"];
const JOIN_COUNTRY = /^[A-Z]{2}$/;
const JOIN_MONGO_ID = /^[0-9a-f]{24}$/i;
const JOIN_REQUEST_ID = new RegExp(ADMIN_V2_BRAND_JOIN_REQUEST_ID_PATTERN);
/** A fixture campaign's program id: this prefix and its id in six digits. */
const JOIN_PROGRAM_ID_PREFIX = "665f0c0ffee00000d0";
const JOIN_UNDO_ID_PREFIX = "665f0c0ffee00000000e";

type MockJoin = { join: AdminV2BrandJoin; hash: string; campaign: string };
/** Joins made this session, by undo id. */
const brandJoins = new Map<string, MockJoin>();
/** request id → undo id. */
const joinRequests = new Map<string, string>();
/** Campaigns a join of this session holds → undo id. */
const joinedCampaigns = new Map<string, string>();
let nextJoin = 1;

function joinCampaignKey(partner: string, campaignId: string): string {
  return `${partner}:${Number(campaignId)}`;
}

/** The pipe's 400 messages for a join body, unknown keys first. */
function brandJoinBodyMessages(fields: Record<string, unknown>): string[] {
  const messages = Object.keys(fields)
    .filter((key) => !JOIN_BODY_KEYS.includes(key))
    .map((key) => `property ${key} should not exist`);
  if (
    typeof fields.partner !== "string" ||
    !(ADMIN_V2_BRAND_MATCH_PARTNERS as readonly string[]).includes(
      fields.partner,
    )
  ) {
    messages.push(
      `partner must be one of the following values: ${ADMIN_V2_BRAND_MATCH_PARTNERS.join(", ")}`,
    );
  }
  if (
    typeof fields.campaign_id !== "string" ||
    !MATCH_CAMPAIGN_ID.test(fields.campaign_id)
  ) {
    messages.push(ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE);
  }
  const picks = fields.picks;
  if (!Array.isArray(picks)) {
    messages.push("picks must be an array");
  } else {
    if (picks.length === 0) {
      messages.push("picks must contain at least 1 elements");
    }
    if (picks.length > ADMIN_V2_BRAND_JOIN_PICKS_MAX) {
      messages.push(
        `picks must contain no more than ${ADMIN_V2_BRAND_JOIN_PICKS_MAX} elements`,
      );
    }
    const countries = picks.map((pick) =>
      typeof pick === "object" && pick !== null
        ? (pick as Record<string, unknown>).country
        : pick,
    );
    if (new Set(countries).size !== countries.length) {
      messages.push(ADMIN_V2_BRAND_JOIN_DUPLICATE_COUNTRY_MESSAGE);
    }
    picks.forEach((raw, index) => {
      const pick = bodyObject(raw);
      for (const key of Object.keys(pick)) {
        if (!JOIN_PICK_KEYS.includes(key)) {
          messages.push(`picks.${index}.property ${key} should not exist`);
        }
      }
      if (
        typeof pick.country !== "string" ||
        !JOIN_COUNTRY.test(pick.country)
      ) {
        messages.push(
          `picks.${index}.${ADMIN_V2_BRAND_JOIN_BAD_COUNTRY_MESSAGE}`,
        );
      }
      if (
        typeof pick.brand_id !== "string" ||
        !JOIN_MONGO_ID.test(pick.brand_id)
      ) {
        messages.push(`picks.${index}.brand_id must be a mongodb id`);
      }
    });
  }
  if (
    typeof fields.request_id !== "string" ||
    !JOIN_REQUEST_ID.test(fields.request_id)
  ) {
    messages.push(ADMIN_V2_BRAND_JOIN_BAD_REQUEST_ID_MESSAGE);
  }
  return messages;
}

/**
 * `POST /admin/brand-join` (#5486 slice C), in `BrandJoinService.join`'s
 * order: the body, one brand, the request id, the campaign, the markets,
 * a holder, the countries, the brand.
 */
function brandJoin(
  body: unknown,
  path: string,
  state: MockState | null,
): MockApiResult {
  const fields = bodyObject(body);
  const messages = brandJoinBodyMessages(fields);
  if (messages.length > 0) return apiError(400, messages, path);
  const picks = fields.picks as AdminV2BrandJoinPick[];
  const partner = fields.partner as AdminV2BrandMatchPartner;
  const campaignId = fields.campaign_id as string;
  const requestId = fields.request_id as string;
  const brandIds = new Set(picks.map((pick) => pick.brand_id.toLowerCase()));
  if (brandIds.size !== 1) {
    return apiError(
      400,
      ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE,
      path,
      "BRAND_JOIN_DIFFERENT_BRANDS",
    );
  }
  const hash = JSON.stringify({
    partner,
    campaign_id: String(Number(campaignId)),
    picks: picks
      .map((pick) => `${pick.country}:${pick.brand_id.toLowerCase()}`)
      .sort(),
  });
  const prior = joinRequests.get(requestId);
  if (prior) {
    const entry = brandJoins.get(prior)!;
    if (entry.hash !== hash) {
      return apiError(
        409,
        ADMIN_V2_BRAND_JOIN_REQUEST_REUSED_MESSAGE,
        path,
        "BRAND_JOIN_REQUEST_REUSED",
      );
    }
    const answer: AdminV2BrandJoinResponse = {
      join: { ...entry.join, countries: [...entry.join.countries] },
      replayed: true,
    };
    return ok(answer);
  }
  if (state === "conflict") {
    return apiError(
      409,
      ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
      path,
      "BRAND_JOIN_CHANGED",
    );
  }
  const campaign = BRAND_MATCH_CAMPAIGNS.find(
    (row) =>
      row.partner === partner && Number(row.campaign_id) === Number(campaignId),
  );
  if (!campaign) {
    return apiError(
      404,
      ADMIN_V2_BRAND_JOIN_CAMPAIGN_NOT_FOUND_MESSAGE,
      path,
      "BRAND_JOIN_CAMPAIGN_NOT_FOUND",
    );
  }
  if (campaign.outside && campaign.outside.length > 0) {
    return apiError(403, OUT_OF_MARKETS_MESSAGE, path);
  }
  const key = joinCampaignKey(partner, campaign.campaign_id);
  if (campaign.held || joinedCampaigns.has(key)) {
    return apiError(
      409,
      ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
      path,
      "BRAND_JOIN_LINK_HELD",
    );
  }
  const countries = [...campaign.countries];
  for (const pick of picks) {
    if (!countries.includes(pick.country)) {
      return apiError(
        400,
        adminV2BrandJoinCountryNotInCampaignMessage(pick.country),
        path,
        "BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN",
      );
    }
  }
  const picked = new Set(picks.map((pick) => pick.country));
  const leftOut = countries.filter((country) => !picked.has(country));
  if (leftOut.length > 0) {
    return apiError(
      400,
      adminV2BrandJoinCountryLeftOutMessage(leftOut),
      path,
      "BRAND_JOIN_COUNTRY_LEFT_OUT",
    );
  }
  const [brandId] = [...brandIds];
  const brand = BRANDS.find((row) => row.id.toLowerCase() === brandId);
  if (!brand) {
    return apiError(
      404,
      ADMIN_V2_BRAND_JOIN_BRAND_NOT_FOUND_MESSAGE,
      path,
      "BRAND_JOIN_BRAND_NOT_FOUND",
    );
  }
  if (switchedOff.has(brand.id)) {
    return apiError(
      409,
      adminV2BrandJoinBrandSwitchedOffMessage(brand.name),
      path,
      "BRAND_JOIN_BRAND_SWITCHED_OFF",
    );
  }
  const undoId = `${JOIN_UNDO_ID_PREFIX}${String(nextJoin++).padStart(4, "0")}`;
  const join: AdminV2BrandJoin = {
    undo_id: undoId,
    request_id: requestId,
    partner,
    campaign_id: campaignId,
    program_id: `${JOIN_PROGRAM_ID_PREFIX}${campaign.campaign_id.padStart(6, "0")}`,
    brand_id: brand.id,
    brand_name: brand.name,
    countries,
    status: "joined",
    joined_at: new Date().toISOString(),
    undone_at: null,
  };
  brandJoins.set(undoId, { join, hash, campaign: key });
  joinRequests.set(requestId, undoId);
  joinedCampaigns.set(key, undoId);
  const answer: AdminV2BrandJoinResponse = {
    join: { ...join, countries: [...countries] },
    replayed: false,
  };
  return ok(answer);
}

/** `POST /admin/brand-join/:id/undo` (#5486 slice C), as `BrandJoinService.undo`. */
function undoBrandJoin(
  undoId: string,
  path: string,
  state: MockState | null,
): MockApiResult {
  if (!JOIN_MONGO_ID.test(undoId)) {
    return apiError(400, ADMIN_V2_BRAND_JOIN_BAD_ID_MESSAGE, path);
  }
  const entry = brandJoins.get(undoId.toLowerCase());
  if (!entry) {
    return apiError(
      404,
      ADMIN_V2_BRAND_JOIN_NOT_FOUND_MESSAGE,
      path,
      "BRAND_JOIN_NOT_FOUND",
    );
  }
  if (entry.join.status === "undone") {
    const answer: AdminV2BrandJoinResponse = {
      join: { ...entry.join, countries: [...entry.join.countries] },
      replayed: true,
    };
    return ok(answer);
  }
  if (state === "conflict") {
    return apiError(
      409,
      ADMIN_V2_BRAND_JOIN_UNDO_MOVED_MESSAGE,
      path,
      "BRAND_JOIN_UNDO_CHANGED",
    );
  }
  entry.join = {
    ...entry.join,
    status: "undone",
    undone_at: new Date().toISOString(),
  };
  joinedCampaigns.delete(entry.campaign);
  const answer: AdminV2BrandJoinResponse = {
    join: { ...entry.join, countries: [...entry.join.countries] },
    replayed: false,
  };
  return ok(answer);
}

/* ---------- #5705: the canonical brand reads (`GET /brand`, `GET /brand/:id`) ---------- */

/** `default_country` as the live brands store it: the country's name. */
const CANONICAL_COUNTRY_NAMES: Readonly<Record<string, string>> = {
  TH: "Thailand",
  SG: "Singapore",
  MY: "Malaysia",
  ID: "Indonesia",
  VN: "Vietnam",
  PH: "Philippines",
  LA: "Laos",
};
const CANONICAL_CURRENCIES: Readonly<Record<string, string>> = {
  TH: "THB",
  SG: "SGD",
  MY: "MYR",
  ID: "IDR",
  VN: "VND",
  PH: "PHP",
  LA: "LAK",
};
/** A worldwide link's `countries`, the legacy wildcard the API matches everywhere. */
const CANONICAL_WORLDWIDE_COUNTRIES = "Global";
const CANONICAL_CREATED_AT = "2026-08-04T03:00:00.000Z";
const CANONICAL_UPDATED_AT = "2026-10-28T09:00:00.000Z";
/** `BrandService.list`'s defaults: 20 a page, never more than 200. */
const CANONICAL_LIST_DEFAULT_LIMIT = 20;
const CANONICAL_LIST_MAX_LIMIT = 200;
/**
 * One-segment paths under `/brand` that are GET routes of their own, declared
 * before `GET :id` in `BrandController`, so Nest never reads them as a brand
 * id. `resolve/:slug` and the bulk attach POSTs take two segments: one
 * segment of either reaches `findOne`, which answers 400 "Invalid brand id.".
 */
const CANONICAL_NAMED_PATHS = new Set([
  "shop-slug-check",
  "integration-candidates",
]);

type CanonicalSeed = {
  id: string;
  name: string;
  logo: string;
  /** ISO-2; null for a worldwide brand. */
  home: string | null;
  isGlobal: boolean;
  shopSlug: string | null;
  links: LinkSeed[];
};

/** The Brands list's brands, then the parents with no link, as Brand records. */
function canonicalSeeds(): CanonicalSeed[] {
  const linked = BRANDS.map((brand): CanonicalSeed => {
    const links = LINKS.filter((link) => link.brand === brand.id);
    const isGlobal = links.length > 0 && links.every((link) => link.worldwide);
    return {
      id: brand.id,
      name: brand.name,
      logo: brand.logo,
      home: isGlobal
        ? null
        : (links.find((link) => !link.worldwide)?.countries[0] ?? null),
      isGlobal,
      shopSlug:
        TAKEN_SHOP_SLUGS.find((row) => row.id === brand.id)?.slug ?? null,
      links,
    };
  });
  const parents = PARENT_ONLY_BRANDS.map((brand): CanonicalSeed => ({
    id: brand.id,
    name: brand.name,
    logo: "",
    home: brand.country,
    isGlobal: false,
    shopSlug: brand.shopSlug,
    links: [],
  }));
  return [...linked, ...parents];
}

function canonicalSlug(name: string): string {
  return slugifyWithSeparator(name, "-");
}

/**
 * One link as `BrandService.list` selects it (`_id brand_id offer_name
 * offer_name_display countries currency commission_store disabled
 * tracking_link logo logo_circle banner extra_store`), after
 * `projectIntegrationWithBrandPresentation` puts the brand's logo and cover on
 * it, or the link's own logo when the brand has none (both empty here: no
 * fixture brand or link has one yet).
 *
 * #5705 review round 1: `currency` is its market's; a worldwide link has no
 * currency behind it here, so the key is left out, as `.lean()` leaves out a
 * field the row does not hold. `disabled` is also true while the brand is
 * switched off: the switch-off hides the brand's live programs with it.
 */
function canonicalListVariant(link: LinkSeed, brandLogo: string) {
  const currency = link.worldwide
    ? undefined
    : CANONICAL_CURRENCIES[link.countries[0] ?? ""];
  const logo = brandLogo || link.logo;
  return {
    _id: link.id,
    brand_id: link.brand,
    offer_name: link.name,
    offer_name_display: link.display,
    countries: link.worldwide
      ? CANONICAL_WORLDWIDE_COUNTRIES
      : link.countries.join(","),
    ...(currency ? { currency } : {}),
    commission_store: link.rate ?? 0,
    disabled:
      link.state === "inactive" ||
      (link.brand !== null && switchedOff.has(link.brand)),
    tracking_link: `https://track.example.com/${link.source}/${link.id}`,
    logo,
    logo_desktop: logo,
    logo_mobile: logo,
    logo_circle: logo,
    banner: "",
    banner_mobile: "",
    extra_store: link.topBrand,
  };
}

/** `GET /brand/:id` reads the whole link: the list's fields and the ones it leaves out. */
function canonicalFullVariant(link: LinkSeed, brandLogo: string) {
  return {
    ...canonicalListVariant(link, brandLogo),
    source: link.source,
    categories: link.category,
    status:
      link.state === "pending_review" || link.state === "rejected"
        ? link.state
        : "approved",
    cashback_allowed: link.state !== "cashback_not_allowed",
    partner_availability:
      link.state === "hidden_by_partner" ? "unavailable" : "available",
  };
}

/**
 * A Brand record as `adminBrandView(projectBrandPresentation(brand))` sends
 * it: while switched off, `disabled: true` with the switch-off record (who,
 * when, why, how many programs), as `switchBrand` writes both in one `$set`
 * (#5705 review round 1, M1); the saved country list once one is saved.
 */
function canonicalBrandRecord(seed: CanonicalSeed) {
  const record = switchedOff.get(seed.id);
  const countries = brandCountries.get(seed.id);
  return {
    _id: seed.id,
    brand_name: seed.name,
    brand_slug: canonicalSlug(seed.name),
    ...(seed.home
      ? { default_country: CANONICAL_COUNTRY_NAMES[seed.home] ?? seed.home }
      : {}),
    is_global: seed.isGlobal,
    ...(countries ? { countries: [...countries] } : {}),
    logo: seed.logo,
    logo_circle: seed.logo,
    banner: "",
    description: "",
    categories: [] as string[],
    ...(seed.shopSlug
      ? { shop_slug: seed.shopSlug, shop_status: "draft" as const }
      : {}),
    shop_visible: false,
    fulfillment_owner: "gogocash" as const,
    disabled: Boolean(record),
    route_mode: "legacy" as const,
    ...(record ? { switched_off: { ...record } } : {}),
    createdAt: CANONICAL_CREATED_AT,
    updatedAt: CANONICAL_UPDATED_AT,
    __v: 0,
  };
}

/** A country as the API's `toIso2Server` reads it: a code or a known name; null when neither. */
function canonicalCountry(raw: string): string | null {
  const text = raw.trim().toUpperCase();
  const byName = Object.entries(CANONICAL_COUNTRY_NAMES).find(
    ([, name]) => name.toUpperCase() === text,
  );
  if (byName) return byName[0];
  return /^[A-Z]{2}$/.test(text) ? text : null;
}

/** The pipe's words for `ListBrandsDto`, its keys in declaration order (the bottom decorator first). */
function canonicalListMessages(query: URLSearchParams): string[] {
  const messages: string[] = [];
  for (const name of ["page", "limit"]) {
    const raw = query.get(name);
    if (raw === null) continue;
    const value = Number(raw);
    if (!(value >= 1)) messages.push(`${name} must not be less than 1`);
    if (!Number.isInteger(value)) {
      messages.push(`${name} must be an integer number`);
    }
  }
  for (const name of ["is_global", "without_offer"]) {
    const raw = query.get(name);
    if (raw !== null && !["true", "false", "1", "0"].includes(raw)) {
      messages.push(`${name} must be a boolean string`);
    }
  }
  return messages;
}

/**
 * `GET /brand` (`BrandService.list`): brands that are neither deleted nor
 * switched off, by name, each with its links. `search` matches the name in any case; `is_global`
 * and `without_offer` take 'true' or 'false'; `country` keeps brands with a
 * link there (a worldwide link counts everywhere) and only those links, or,
 * with `without_offer=true`, brands whose home country it is.
 */
function listCanonicalBrands(
  query: URLSearchParams,
  state: MockState | null,
  path: string,
): MockApiResult {
  const messages = canonicalListMessages(query);
  if (messages.length > 0) return apiError(400, messages, path);
  const page = query.get("page") === null ? 1 : Number(query.get("page"));
  const limit = Math.min(
    query.get("limit") === null
      ? CANONICAL_LIST_DEFAULT_LIMIT
      : Number(query.get("limit")),
    CANONICAL_LIST_MAX_LIMIT,
  );
  const search = (query.get("search") ?? "").toLowerCase();
  const isGlobal = query.get("is_global");
  const withoutOffer = query.get("without_offer");
  const rawCountry = (query.get("country") ?? "").trim();
  const country = rawCountry ? canonicalCountry(rawCountry) : null;
  if (rawCountry && !country) {
    return ok({ data: [], page, limit, total: 0, totalPages: 1 });
  }
  const seeds = (state === "empty" ? [] : canonicalSeeds())
    // The API starts from `{ disabled: false }`, and a switch-off sets
    // `disabled: true`, so a switched-off brand is never listed (#5705
    // review round 1, M1).
    .filter((seed) => !switchedOff.has(seed.id))
    .filter((seed) => !search || seed.name.toLowerCase().includes(search))
    .filter((seed) =>
      isGlobal === "true"
        ? seed.isGlobal
        : isGlobal === "false"
          ? !seed.isGlobal
          : true,
    )
    .filter((seed) =>
      withoutOffer === "true"
        ? seed.links.length === 0
        : withoutOffer === "false"
          ? seed.links.length > 0
          : true,
    )
    .filter((seed) => {
      if (!country) return true;
      if (withoutOffer === "true") return seed.home === country;
      return seed.links.some((link) => inCountry(link, country));
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const data = seeds.slice((page - 1) * limit, page * limit).map((seed) => ({
    ...canonicalBrandRecord(seed),
    variants: seed.links
      .filter(
        (link) =>
          !country || withoutOffer === "true" || inCountry(link, country),
      )
      .map((link) => canonicalListVariant(link, seed.logo)),
  }));
  return ok({
    data,
    page,
    limit,
    total: seeds.length,
    totalPages: Math.max(1, Math.ceil(seeds.length / limit)),
  });
}

/** `GET /brand/:id` (`BrandService.findOne`): the brand, every link, its routes. */
function readCanonicalBrand(brandId: string, path: string): MockApiResult {
  if (!/^[a-f0-9]{24}$/i.test(brandId)) {
    return apiError(400, "Invalid brand id.", path);
  }
  const seed = canonicalSeeds().find((item) => item.id === brandId);
  if (!seed) return apiError(404, "Brand not found.", path);
  return ok({
    ...canonicalBrandRecord(seed),
    variants: seed.links.map((link) => canonicalFullVariant(link, seed.logo)),
    routes: [],
  });
}

/** The mock key of a route this module owns, or null for every other route. */
function routeKey(method: string, path: string[]): RouteKey | null {
  const joined = path.join("/");
  if (method === "GET" && joined === "admin/brand-pages") return "brand-list";
  if (method === "GET" && joined === "admin/brand-pages/summary") {
    return "brand-list-summary";
  }
  if (method === "GET" && joined === "offer/admin/category/list") {
    return "category-list";
  }
  if (method === "PUT" && joined === "admin/category-order") {
    return "category-order";
  }
  if (
    method === "PATCH" &&
    path.length === 3 &&
    path[0] === "brand" &&
    path[2] === "switch"
  ) {
    return "brand-switch";
  }
  if (method === "POST" && joined === "admin/find-campaign") {
    return "find-campaign";
  }
  if (method === "POST" && joined === "admin/search/rules/clash-check") {
    return "search-clash";
  }
  if (method === "GET" && joined === "admin/countries-with-regions") {
    return "countries-regions";
  }
  if (
    method === "PUT" &&
    path.length === 3 &&
    path[0] === "brand" &&
    path[2] === "countries"
  ) {
    return "brand-countries";
  }
  if (method === "GET" && joined === "brand/shop-slug-check") {
    return "shop-slug-check";
  }
  if (method === "GET" && joined === "brand") return "canonical-brands";
  if (
    method === "GET" &&
    path.length === 2 &&
    path[0] === "brand" &&
    !CANONICAL_NAMED_PATHS.has(path[1])
  ) {
    return "canonical-brand";
  }
  if (
    method === "POST" &&
    path.length === 4 &&
    path[0] === "admin" &&
    path[1] === "notification-campaigns" &&
    path[3] === "send-back"
  ) {
    return "send-back";
  }
  if (method === "GET" && joined === "admin/referral-funnel/journeys") {
    return "invite-code-journeys";
  }
  if (method === "POST" && joined === "admin/brand-match") {
    return "brand-match";
  }
  if (method === "POST" && joined === "admin/brand-join") return "brand-join";
  if (
    method === "POST" &&
    path.length === 4 &&
    path[0] === "admin" &&
    path[1] === "brand-join" &&
    path[3] === "undo"
  ) {
    return "brand-join-undo";
  }
  return null;
}

/**
 * Answers the routes this module owns, or returns null so the next module
 * (and then today's handlers in mockApiCore) answers. Synchronous, like the
 * other hooks; `handleMockApiRequest` calls it after its own write check.
 */
export function tryMockAdminV2BrandsMarketingRequest(
  input: MockApiInput,
): MockApiResult | null {
  const key = routeKey(input.method.toUpperCase(), input.path);
  if (!key) return null;
  const path = apiPath(input);
  const role = input.role ?? "viewer";
  // Brand writes and Find: support + brands:manage. Send back: approver +
  // notification:approve. mockApiCore asks the matching permission first.
  if (
    (key === "category-order" ||
      key === "brand-switch" ||
      key === "find-campaign" ||
      key === "brand-match" ||
      key === "search-clash" ||
      key === "brand-countries") &&
    !mayManageBrands(role)
  ) {
    return apiError(403, FORBIDDEN_MESSAGE, path);
  }
  if (key === "send-back" && !mayApproveNotifications(role)) {
    return apiError(403, FORBIDDEN_MESSAGE, path);
  }
  // The join and its Undo: Super Admin, no permission (as brand grouping).
  if (
    (key === "brand-join" || key === "brand-join-undo") &&
    !meetsApiRoleFloor(role, "superadmin")
  ) {
    return apiError(403, FORBIDDEN_MESSAGE, path);
  }
  const state = stateFor(key);
  if (state === "error") return apiError(500, INTERNAL_MESSAGE, path);
  if (state === "refused") return apiError(403, REFUSED_MESSAGES[key], path);
  if (key === "find-campaign") {
    if (state === "empty") {
      const answer: AdminV2FindCampaignResponse = {
        status: "not_found",
        message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
      };
      return ok(answer);
    }
    return findCampaign(input.body, path);
  }
  if (key === "brand-match") return brandMatch(input.body, path, state);
  if (key === "brand-join") return brandJoin(input.body, path, state);
  if (key === "brand-join-undo") {
    return undoBrandJoin(input.path[2] ?? "", path, state);
  }
  if (key === "search-clash") {
    if (state === "empty") {
      const answer: AdminV2SearchRuleClashCheckResponse = { clashes: [] };
      return ok(answer);
    }
    return checkSearchClash(input.body, path);
  }
  if (key === "countries-regions") return countriesWithRegions(state);
  if (key === "brand-countries") {
    return saveBrandCountries(input.path[1] ?? "", input.body, path, state);
  }
  if (key === "shop-slug-check") {
    return shopSlugCheck(input.searchParams, state, path);
  }
  if (key === "send-back") {
    return applySendBack(input.path[2] ?? "", input.body, path, state);
  }
  if (key === "invite-code-journeys") {
    return inviteCodeJourneys(input.searchParams, state, path);
  }
  const query = input.searchParams;
  if (key === "canonical-brands") {
    return listCanonicalBrands(query, state, path);
  }
  if (key === "canonical-brand") {
    return readCanonicalBrand(input.path[1] ?? "", path);
  }
  if (key === "brand-list") return listBrands(query, state, path);
  if (key === "brand-list-summary") return brandSummary(query, state, path);
  if (key === "category-list") return listCategories(query, state);
  if (key === "brand-switch") {
    return switchBrand(input.path[1] ?? "", input.body, path);
  }
  return saveCategoryOrder(input.body, path);
}
