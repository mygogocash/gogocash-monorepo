import type { MerchantOfferResponse } from "@mobile/api/merchantTypes";
import { resolveOfferMediaUrl } from "@mobile/api/mediaUrl";
import {
  BRAND_LOGO_IMAGE_WIDTH,
  SHOP_BANNER_IMAGE_WIDTH,
} from "@mobile/api/optimizedImageUrl";
import { getMobileEnv } from "@mobile/config/env";
import { memberCashbackRate } from "@mobile/api/memberCashbackRate";
import {
  formatFixedAmount,
  formatPercentValue,
  highestCashbackRate,
  summarizeCashbackRange,
  type ProductTypeCashbackRow,
} from "@mobile/api/offerCashbackFormat";
import {
  resolvePublicOfferLogo,
  resolveShopPageBannerUri,
} from "@mobile/api/offerLogo";
import {
  resolveExpireInDays,
  resolveOfferDisplayCategory,
} from "@mobile/api/offerDisplayCategory";
import { isUpsizeActiveNow } from "@mobile/api/upsizeStatus";

type ShopDetailIdentity = {
  brand: string;
  cashback: string;
  category: string;
  customTerms?: string;
  id: string;
  policyCategoryId?: string;
};

export type ProductRate = {
  name: string;
  rate: string;
};

export type ShopCompetitorRateLabel = {
  platform: "shopback" | "magpie";
  net_rate_percent: number;
  as_of: string;
  caveat: "none" | "in_app_only" | "web_excluded";
};

const COMPETITOR_LABEL_PLATFORMS = new Set(["shopback", "magpie"]);
const COMPETITOR_LABEL_CAVEATS = new Set([
  "none",
  "in_app_only",
  "web_excluded",
]);

function mapCompetitorRateLabels(
  raw: MerchantOfferResponse["competitor_rate_labels"],
): ShopCompetitorRateLabel[] {
  if (!Array.isArray(raw)) return [];
  const out: ShopCompetitorRateLabel[] = [];
  const seen = new Set<string>();
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    if (
      typeof row.platform !== "string" ||
      !COMPETITOR_LABEL_PLATFORMS.has(row.platform)
    ) {
      continue;
    }
    if (seen.has(row.platform)) continue;
    if (
      typeof row.net_rate_percent !== "number" ||
      !Number.isFinite(row.net_rate_percent) ||
      row.net_rate_percent <= 0 ||
      row.net_rate_percent > 100
    ) {
      continue;
    }
    if (
      typeof row.as_of !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(row.as_of)
    ) {
      continue;
    }
    if (
      typeof row.caveat !== "string" ||
      !COMPETITOR_LABEL_CAVEATS.has(row.caveat)
    ) {
      continue;
    }
    seen.add(row.platform);
    out.push({
      platform: row.platform as ShopCompetitorRateLabel["platform"],
      net_rate_percent: row.net_rate_percent,
      as_of: row.as_of,
      caveat: row.caveat as ShopCompetitorRateLabel["caveat"],
    });
  }
  return out;
}

const KNOWN_OFFER_SOURCES = new Set([
  "involve",
  "optimise",
  "manual",
  "accesstrade",
  "impact",
]);

function resolveOfferSource(
  source: string | undefined,
): "involve" | "optimise" | "manual" | "accesstrade" | "impact" | undefined {
  return source && KNOWN_OFFER_SOURCES.has(source)
    ? (source as "involve" | "optimise" | "manual" | "accesstrade" | "impact")
    : undefined;
}

/**
 * Non-tagline product_type rows with a usable rate, in admin order. Fixed-amount
 * rows (`pay_in: "cash"`) read as plain amounts, e.g. "USD 6.37" (#3129); a row
 * with neither a percent nor a THB/USD amount is skipped.
 * Empty when nothing is usable — callers decide on a fallback.
 */
export function mapProductTypeRows(
  productType: readonly ProductTypeCashbackRow[] | null | undefined,
): ProductRate[] {
  if (!Array.isArray(productType)) return [];
  const rows: ProductRate[] = [];
  for (const row of productType) {
    if (!row || typeof row !== "object") continue;
    if (row.is_tagline === true) continue;
    const name =
      typeof (row as { name?: unknown }).name === "string"
        ? String((row as { name?: string }).name).trim()
        : "";
    const rate =
      row.pay_in === "cash"
        ? formatFixedAmount(row.amount, row.currency)
        : (formatPercentValue(row.commission_info) ??
          formatPercentValue(row.minimum));
    if (!name || !rate) continue;
    rows.push({ name, rate });
  }
  return rows;
}

/** #465 — map non-tagline product_type rows into the shop detail rate list. */
export function mapProductTypeRates(
  productType: readonly ProductTypeCashbackRow[] | null | undefined,
  fallback: ProductRate,
): ProductRate[] {
  const rows = mapProductTypeRows(productType);
  return rows.length > 0 ? rows : [fallback];
}

/**
 * #471 — an active ALL-product upsize swaps the headline commission for the
 * special one. Per-line upsizes no longer touch this source: the upsized lines
 * are surfaced separately by `resolveUpsizeHighlight` and the base fields keep
 * feeding the hero and the normal list (owner decision, 2026-09-04).
 *
 * #3129 — member fields only: the partner's `commissions` are never a member
 * rate (founder decision, 2026-10-21).
 */
export function resolveActiveShopCashback(
  offer: MerchantOfferResponse,
  nowMs: number = Date.now(),
): {
  commission_store?: unknown;
  product_type?: readonly ProductTypeCashbackRow[] | null;
} {
  if (isActiveAllProductUpsize(offer, nowMs)) {
    return {
      commission_store: offer.upsize_special_commission,
      product_type: undefined,
    };
  }
  return {
    commission_store: offer.commission_store,
    product_type: offer.product_type as ProductTypeCashbackRow[] | undefined,
  };
}

/** Live upsize that sets one special commission for every product type. */
function isActiveAllProductUpsize(
  offer: MerchantOfferResponse,
  nowMs: number,
): boolean {
  return (
    isUpsizeActiveNow(offer, nowMs) &&
    offer.upsize_all_product_types !== false &&
    offer.upsize_special_commission != null
  );
}

/** An upsized line plus the rate it replaced, so the row can strike the old one. */
export type UpsizeRate = ProductRate & {
  /** The line's pre-upsize rate, or null when no normal line carries that name. */
  previousRate: string | null;
};

export type UpsizeHighlight = {
  /** Upsized lines in admin order, each with its pre-upsize rate. Empty when no per-line upsize is live. */
  rates: UpsizeRate[];
  /** Admin end date (YYYY-MM-DD) for "Now to {date}"; null when open-ended or no highlight. */
  endsOn: string | null;
};

const NO_UPSIZE_HIGHLIGHT: UpsizeHighlight = { rates: [], endsOn: null };

/**
 * Upsize highlight (owner, 2026-09-04): while a per-line upsize is live, the
 * upsized lines sit in their own box ABOVE the normal list instead of replacing
 * it. The normal rate of an upsized line is hidden for the window's duration.
 */
export function resolveUpsizeHighlight(
  offer: MerchantOfferResponse,
  nowMs: number = Date.now(),
): UpsizeHighlight {
  if (!isUpsizeActiveNow(offer, nowMs)) return NO_UPSIZE_HIGHLIGHT;
  if (isActiveAllProductUpsize(offer, nowMs)) return NO_UPSIZE_HIGHLIGHT;
  const upsized = mapProductTypeRows(
    offer.upsize_product_types as ProductTypeCashbackRow[] | undefined,
  );
  if (upsized.length === 0) return NO_UPSIZE_HIGHLIGHT;
  // Owner pick, 2026-09-04: the boosted row strikes out the rate it replaced,
  // so pair each upsized line with its normal twin by name. An
  // "All product types" brand keeps its per-line rates hidden, so it never
  // gets a struck-out old rate — that would republish the suppressed row.
  const before = new Map(
    offer.all_product_types === true
      ? []
      : mapProductTypeRows(
          offer.product_type as ProductTypeCashbackRow[] | undefined,
        ).map((row) => [normalizeRateName(row.name), row.rate] as const),
  );
  const rates = upsized.map((row) => ({
    ...row,
    previousRate: before.get(normalizeRateName(row.name)) ?? null,
  }));
  return { rates, endsOn: isoCalendarDate(offer.upsize_end_date) };
}

/** "YYYY-MM-DD" prefix of an admin date string, or null. */
function isoCalendarDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed.slice(0, 10) : null;
}

/** Upsize lines pair with normal lines by name; admin picks names from the same list. */
function normalizeRateName(name: string): string {
  return name.trim().toLowerCase();
}

/** Positive finite number, or null (hides Max cap in the rail). */
function positiveCap(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return value;
}

/**
 * #955 — active upsize prefers `upsize_max_cap` when set; otherwise base `max_cap`.
 * Same window gate as #471 rate selection.
 */
export function resolveActiveShopMaxCap(
  offer: MerchantOfferResponse,
  nowMs: number = Date.now(),
): number | null {
  if (isUpsizeActiveNow(offer, nowMs)) {
    const upsizeCap = positiveCap(offer.upsize_max_cap);
    if (upsizeCap != null) {
      return upsizeCap;
    }
  }
  return positiveCap(offer.max_cap);
}

type LiveShopDetailFields = {
  /**
   * True when a single headline rate applies ("All product types" in admin, or an
   * active all-product upsize). The shop detail hides the per-type breakdown
   * (summary line + rate rows) in that case, since it just repeats the headline.
   */
  allProductTypes: boolean;
  bannerUri?: string;
  customTerms?: string;
  disclaimer: string;
  extraCashback: string;
  logoText: string;
  logoUri?: string;
  /** Affiliate-network ids for minting per-user tracked links on Shop Now. */
  merchantId?: number;
  offerId?: number;
  /** #503 — platform/marketplace brand; gates the brand-detail suggestion rails + "Platform brand" tag (#3885). */
  isPlatform: boolean;
  /** #3885 — Brand info "Top brand" (`extra_store`). */
  isTopBrand: boolean;
  /**
   * #955 — admin Max cap for the active cashback source; null when unset.
   * Cleared fixture `maxPerTransaction` so Grocery Galaxy prose cannot leak.
   */
  maxCap: number | null;
  /** Currency code shown with Max cap (defaults to THB when cap is set). */
  maxCapCurrency: string;
  /** Always "" on live map — fixture prose must not render as a fake cap. */
  maxPerTransaction: string;
  note: string;
  noteToUser?: string;
  policyCategoryId?: string;
  productRates: ProductRate[];
  rateSummary: { from: string; upTo: string };
  /** #472 — admin Extra Cashback tag toggle (`offer_display_tags.extra_cashback_tag`). */
  showExtraCashbackTag: boolean;
  /**
   * Upsize highlight — upsized lines (new rate only) shown in a box above the
   * normal list while a per-line upsize is live. Empty otherwise.
   */
  upsizeRates: ProductRate[];
  /** Admin end date (YYYY-MM-DD) behind "Now to {date}"; null when open-ended. */
  upsizeEndsOn: string | null;
  source?: "involve" | "optimise" | "manual" | "accesstrade" | "impact";
  /** Admin "Expire in {n} days" tag; null when off. */
  expireInDays: number | null;
  trackingPeriod: readonly TrackingPeriodStep[];
  competitorRateLabels: ShopCompetitorRateLabel[];
};

export type TrackingPeriodStep = {
  label: string;
  detail: string;
  /** Optional third line under the day count (e.g. "from the following month"). */
  subtitle?: string;
  icon: "shopping" | "check" | "bank";
};

function isValidTrackingDays(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 365
  );
}

/** Non-empty trimmed subtitle or undefined (no third line). */
function stepSubtitle(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * API-derived tracking windows → the shop page's step strip, in the exact
 * fixture format (`within N day` is the web-parity copy). Returns null when
 * either window is missing/invalid so the fixture steps pass through — older
 * API payloads without tracking_period keep today's behavior.
 *
 * flow_type 'two_step' collapses Tracking+Confirm into a combined
 * "Tracking and confirm" step; anything else (incl. missing on older APIs)
 * renders the classic 3 steps. Subtitles ride through as-typed — the default
 * captions have Thai catalog entries, admin-custom text renders verbatim.
 */
export function buildTrackingPeriodSteps(
  period: MerchantOfferResponse["tracking_period"],
): TrackingPeriodStep[] | null {
  if (
    !period ||
    !isValidTrackingDays(period.tracking_days) ||
    !isValidTrackingDays(period.confirm_days)
  ) {
    return null;
  }
  const purchase: TrackingPeriodStep = {
    label: "Purchase",
    detail: "with GoGoCash",
    icon: "shopping",
  };
  if (period.flow_type === "two_step") {
    return [
      purchase,
      {
        label: "Tracking and confirm",
        detail: `within ${period.confirm_days} day`,
        subtitle: stepSubtitle(period.confirm_subtitle) ?? "after validation",
        icon: "bank",
      },
    ];
  }
  return [
    purchase,
    {
      label: "Tracking",
      detail: `within ${period.tracking_days} day`,
      subtitle: stepSubtitle(period.tracking_subtitle),
      icon: "check",
    },
    {
      label: "Confirm",
      detail: `within ${period.confirm_days} day`,
      subtitle: stepSubtitle(period.confirm_subtitle),
      icon: "bank",
    },
  ];
}

function initialsFromBrand(brand: string): string {
  const parts = brand
    .replace(/&/g, " ")
    .split(/[^A-Za-z0-9]+/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    return "GO";
  }

  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function firstImageUri(
  apiBaseUrl: string,
  width: number,
  ...values: unknown[]
): string | undefined {
  for (const value of values) {
    const uri = resolveOfferMediaUrl(value, apiBaseUrl, { width });
    if (uri) {
      return uri;
    }
  }
  return undefined;
}

/**
 * #2840 — the neutral name a live offer gets when it has no name. English
 * catalog value (mobile-overlay `shopDetailUnnamedShop`); callers that render
 * it pass the translated text as `unnamedShopName`.
 */
export const UNNAMED_SHOP_NAME = "Unnamed shop";

export function mapMerchantOfferToShopDetail<
  TShop extends ShopDetailIdentity & {
    trackingPeriod: readonly TrackingPeriodStep[];
  },
>(
  offer: MerchantOfferResponse,
  fixtureShop: TShop,
  options: { unnamedShopName?: string } = {},
): Omit<TShop, keyof ShopDetailIdentity | "trackingPeriod" | "bannerAsset"> &
  ShopDetailIdentity &
  LiveShopDetailFields & {
    /** Never the fixture's demo cover art on a live offer (#2840). */
    bannerAsset?: undefined;
  } {
  // #2840 — never the fixture's name ("Grocery Galaxy"): a nameless live offer
  // gets a neutral placeholder, and the logo tile falls back to "GO".
  const liveName =
    offer.offer_name_display?.trim() || offer.offer_name?.trim() || "";
  const brand = liveName || options.unnamedShopName || UNNAMED_SHOP_NAME;
  // Never fall back to fixture cashback on a live offer — that leaks Grocery Galaxy
  // rates (e.g. 26.5%) onto merchants whose commission fields are empty.
  // #471 — an active all-product upsize overrides the headline commission.
  // #3129 — the shared member-rate rule: a real member rate or null, never
  // the partner's rate and never "0%"; null shows no figure ("—" here).
  const cashbackSource = resolveActiveShopCashback(offer);
  const baseCashback = memberCashbackRate(cashbackSource);
  const apiBaseUrl = getMobileEnv().apiUrl;
  // Upsize highlight — live per-line upsize: upsized lines move to their own
  // box, the normal list keeps every line that was not upsized.
  const upsizeHighlight = resolveUpsizeHighlight(offer);
  const perLineUpsize = upsizeHighlight.rates.length > 0;
  // #465 — when admin marks "All product types", show one headline row only.
  // Per-line lists still render for `all_product_types === false` and for
  // legacy payloads that omit the flag. A live per-line upsize must NOT force
  // the list on: that would publish the very rows the admin chose to suppress.
  const preferProductTypeList = isActiveAllProductUpsize(offer, Date.now())
    ? false
    : offer.all_product_types !== true;
  const upsizedNames = new Set(
    upsizeHighlight.rates.map((row) => normalizeRateName(row.name)),
  );
  // The hero never contradicts a line under it: the base headline, or the
  // highest upsized/normal line on the page, whichever is higher; a percent
  // first, otherwise the highest fixed amount (#3129).
  const cashback = perLineUpsize
    ? (highestCashbackRate([
        baseCashback,
        ...upsizeHighlight.rates.map((row) => row.rate),
        ...mapProductTypeRows(
          offer.product_type as ProductTypeCashbackRow[] | undefined,
        ).map((row) => row.rate),
      ]) ?? "—")
    : (baseCashback ?? "—");
  const productRates = !preferProductTypeList
    ? [{ name: brand, rate: cashback }]
    : perLineUpsize
      ? mapProductTypeRows(
          offer.product_type as ProductTypeCashbackRow[] | undefined,
        ).filter((row) => !upsizedNames.has(normalizeRateName(row.name)))
      : mapProductTypeRates(cashbackSource.product_type, {
          name: brand,
          rate: cashback,
        });
  // "Cashback starting from … up to …" spans the box and the list together.
  const displayedRates = [...upsizeHighlight.rates, ...productRates].map(
    (row) => row.rate,
  );

  // #955 — structured Max cap; never inherit fixture “50 THB” prose.
  // #2846 — the cap applies in the ledger currency: THB stays THB, every other
  // partner currency is converted to USD at ingest.
  const maxCap = resolveActiveShopMaxCap(offer);
  const partnerCurrency =
    typeof offer.currency === "string"
      ? offer.currency.trim().toUpperCase()
      : "";
  const maxCapCurrency =
    maxCap == null
      ? ""
      : !partnerCurrency || partnerCurrency === "THB"
        ? "THB"
        : "USD";

  return {
    ...fixtureShop,
    // #2840 — a live offer with no cover shows a neutral placeholder, never
    // the fixture's demo cover art.
    bannerAsset: undefined,
    // The per-type breakdown is redundant when the mapper collapses to a single
    // headline row (i.e. "All product types"); flag it so the screen hides it.
    allProductTypes: !preferProductTypeList,
    bannerUri: firstImageUri(
      apiBaseUrl,
      SHOP_BANNER_IMAGE_WIDTH,
      resolveShopPageBannerUri(offer),
    ),
    brand,
    cashback,
    category: resolveOfferDisplayCategory(offer, fixtureShop.category),
    customTerms: offer.custom_terms?.trim() || undefined,
    // Brand-less constants (not `${brand} …` templates) so tc() can reverse-look-up
    // the exact English catalog value and render Thai in Thai mode.
    disclaimer:
      "Cashback rates, tracking windows, exclusions, and availability can change. " +
      "Final approval remains subject to the merchant and partner network.",
    extraCashback: cashback,
    id: offer._id,
    isPlatform: offer.is_platform === true,
    isTopBrand: offer.extra_store === true,
    logoText: initialsFromBrand(liveName),
    logoUri: firstImageUri(
      apiBaseUrl,
      BRAND_LOGO_IMAGE_WIDTH,
      resolvePublicOfferLogo(offer),
    ),
    maxCap,
    maxCapCurrency,
    maxPerTransaction: "",
    merchantId:
      typeof offer.merchant_id === "number" ? offer.merchant_id : undefined,
    offerId: typeof offer.offer_id === "number" ? offer.offer_id : undefined,
    note:
      offer.note_to_user?.trim() ||
      "Cashback is tracked through GoGoCash after you open the merchant link and complete an eligible order.",
    noteToUser: offer.note_to_user?.trim() || undefined,
    policyCategoryId:
      offer.policy_category_id?.trim() === "custom"
        ? undefined
        : offer.policy_category_id?.trim() || undefined,
    productRates,
    rateSummary: summarizeCashbackRange(displayedRates) ??
      summarizeCashbackRange(cashback === "—" ? [] : [cashback]) ?? {
        from: "0%",
        upTo: "0%",
      },
    showExtraCashbackTag: offer.offer_display_tags?.extra_cashback_tag === true,
    upsizeRates: upsizeHighlight.rates,
    upsizeEndsOn: upsizeHighlight.endsOn,
    source: resolveOfferSource(offer.source),
    expireInDays: resolveExpireInDays(offer),
    // Admin/partner-configured windows when the API sends them; otherwise the
    // fixture's default 30/30 steps.
    trackingPeriod:
      buildTrackingPeriodSteps(offer.tracking_period) ??
      fixtureShop.trackingPeriod,
    competitorRateLabels: mapCompetitorRateLabels(offer.competitor_rate_labels),
  };
}
