import type { MerchantOfferResponse } from "@mobile/api/merchantTypes";
import { resolveOfferMediaUrl } from "@mobile/api/mediaUrl";
import {
  BRAND_LOGO_IMAGE_WIDTH,
  SHOP_BANNER_IMAGE_WIDTH,
} from "@mobile/api/optimizedImageUrl";
import { getMobileEnv } from "@mobile/config/env";
import {
  formatMerchantCashback,
  formatPercentValue,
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
import { safeHttpUrl } from "./safeHttpUrl";

type ShopDetailIdentity = {
  brand: string;
  cashback: string;
  category: string;
  customTerms?: string;
  id: string;
  policyCategoryId?: string;
  trackingUrl?: string;
};

type ProductRate = {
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
]);

function resolveOfferSource(
  source: string | undefined,
): "involve" | "optimise" | "manual" | "accesstrade" | undefined {
  return source && KNOWN_OFFER_SOURCES.has(source)
    ? (source as "involve" | "optimise" | "manual" | "accesstrade")
    : undefined;
}

/** #465 — map non-tagline product_type rows into the shop detail rate list. */
export function mapProductTypeRates(
  productType: readonly ProductTypeCashbackRow[] | null | undefined,
  fallback: ProductRate,
): ProductRate[] {
  if (!Array.isArray(productType) || productType.length === 0) {
    return [fallback];
  }
  const rows: ProductRate[] = [];
  for (const row of productType) {
    if (!row || typeof row !== "object") continue;
    if (row.is_tagline === true) continue;
    if (row.pay_in === "cash") continue;
    const name =
      typeof (row as { name?: unknown }).name === "string"
        ? String((row as { name?: string }).name).trim()
        : "";
    const rate =
      formatPercentValue(row.commission_info) ??
      formatPercentValue(row.minimum);
    if (!name || !rate) continue;
    rows.push({ name, rate });
  }
  return rows.length > 0 ? rows : [fallback];
}

/**
 * #471 — when an upsize window is live, prefer upsize rates for shop detail
 * headline + product list; otherwise use the base offer cashback fields.
 */
export function resolveActiveShopCashback(
  offer: MerchantOfferResponse,
  nowMs: number = Date.now(),
): {
  commission_store?: unknown;
  product_type?: readonly ProductTypeCashbackRow[] | null;
  commissions?: MerchantOfferResponse["commissions"];
} {
  if (!isUpsizeActiveNow(offer, nowMs)) {
    return {
      commission_store: offer.commission_store,
      product_type: offer.product_type as ProductTypeCashbackRow[] | undefined,
      commissions: offer.commissions,
    };
  }

  const upsizeAll = offer.upsize_all_product_types !== false;
  if (upsizeAll && offer.upsize_special_commission != null) {
    return {
      commission_store: offer.upsize_special_commission,
      product_type: undefined,
      commissions: undefined,
    };
  }

  const upsizeRows = offer.upsize_product_types as
    ProductTypeCashbackRow[] | undefined;
  if (Array.isArray(upsizeRows) && upsizeRows.length > 0) {
    return {
      commission_store: undefined,
      product_type: upsizeRows,
      commissions: undefined,
    };
  }

  // Configured but empty lines / missing commission — fall back to base rates.
  return {
    commission_store: offer.commission_store,
    product_type: offer.product_type as ProductTypeCashbackRow[] | undefined,
    commissions: offer.commissions,
  };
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
  /** #503 — platform/marketplace brand; gates the brand-detail suggestion rails. */
  isPlatform: boolean;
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
  source?: "involve" | "optimise" | "manual" | "accesstrade";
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

export function mapMerchantOfferToShopDetail<
  TShop extends ShopDetailIdentity & {
    trackingPeriod: readonly TrackingPeriodStep[];
  },
>(
  offer: MerchantOfferResponse,
  fixtureShop: TShop,
): Omit<TShop, keyof ShopDetailIdentity | "trackingPeriod"> &
  ShopDetailIdentity &
  LiveShopDetailFields {
  const brand =
    offer.offer_name_display?.trim() ||
    offer.offer_name?.trim() ||
    fixtureShop.brand;
  // Never fall back to fixture cashback on a live offer — that leaks Grocery Galaxy
  // rates (e.g. 26.5%) onto merchants whose commission fields are empty.
  // #471 — active upsize overrides base commission / product_type for display.
  const cashbackSource = resolveActiveShopCashback(offer);
  const cashback = formatMerchantCashback(cashbackSource) ?? "—";
  const apiBaseUrl = getMobileEnv().apiUrl;
  // #465 — when admin marks "All product types", show one headline row only.
  // Per-line lists still render for `all_product_types === false` (and legacy
  // payloads that omit the flag) or for active per-line upsize (#471).
  const upsizeActive = isUpsizeActiveNow(offer);
  const preferProductTypeList = upsizeActive
    ? offer.upsize_all_product_types === false
    : offer.all_product_types !== true;
  const productRates = preferProductTypeList
    ? mapProductTypeRates(cashbackSource.product_type, {
        name: brand,
        rate: cashback,
      })
    : [{ name: brand, rate: cashback }];

  // #955 — structured Max cap; never inherit fixture “50 THB” prose.
  const maxCap = resolveActiveShopMaxCap(offer);
  const currencyTrim =
    typeof offer.currency === "string" ? offer.currency.trim() : "";
  const maxCapCurrency = maxCap != null ? currencyTrim || "THB" : "";

  return {
    ...fixtureShop,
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
    logoText: initialsFromBrand(brand),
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
    rateSummary: summarizeCashbackRange(productRates.map((row) => row.rate)) ??
      summarizeCashbackRange(cashback === "—" ? [] : [cashback]) ?? {
        from: "0%",
        upTo: "0%",
      },
    showExtraCashbackTag: offer.offer_display_tags?.extra_cashback_tag === true,
    source: resolveOfferSource(offer.source),
    expireInDays: resolveExpireInDays(offer),
    // Admin/partner-configured windows when the API sends them; otherwise the
    // fixture's default 30/30 steps.
    trackingPeriod:
      buildTrackingPeriodSteps(offer.tracking_period) ??
      fixtureShop.trackingPeriod,
    trackingUrl: safeHttpUrl(offer.tracking_link) ?? undefined,
    competitorRateLabels: mapCompetitorRateLabels(offer.competitor_rate_labels),
  };
}
