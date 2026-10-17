import { deriveCatalogTint } from "@mobile/api/catalogMapper";
import { isFixedAmountRate } from "@mobile/api/offerCashbackFormat";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { mixHex } from "@mobile/theme/serviceColors";

/*
 * Pure model for the v2 shop-list pages (/shops, /category/[name], /search,
 * /favorite). Everything here is derived from data the app already loads —
 * the catalog row, the public coupon feed and the Xtra flag. Nothing is
 * invented: no popularity, no "newest", no guessed rate.
 *
 * Spec: .superpowers/sdd/2026-09-26-gogocash-2.0-frontend/gojek-research/
 * shops-gofood-research.json ("Shared v2 shop-page kit").
 */

export type ShopListTranslate = (
  english: string,
  values?: Readonly<Record<string, string | number>>,
) => string;

/**
 * The fields a v2 shop row reads. `BrandDirectoryStore` (catalog + Xtra) is
 * assignable as-is; search / category rows map into it.
 */
export type ShopListStore = {
  /** Offer id; also the `brandId` public coupons are grouped by. */
  readonly id?: string;
  readonly brand: string;
  /** The catalog's own rate string, e.g. "5%". Shown only via resolveListRate. */
  readonly cashback: string;
  /** Category name (English key; render through tc()). */
  readonly category?: string;
  readonly href?: string;
  readonly logoUri?: string;
  /** deriveCatalogTint monogram ground — not a brand-colour claim. */
  readonly tint: string;
  readonly showGrabCoupon?: boolean;
  readonly expireInDays?: number | null;
  /** Involve Commission Xtra shop (#586). */
  readonly isXtra?: boolean;
};

export type CouponCounts = ReadonlyMap<string, number>;

/* ------------------------------------------------------------------ rates */

const THOUSANDS = /(\d),(?=\d{3}\b)/g;

/**
 * The highest figure in a rate string, for sorting and min-rate filters.
 * Percent figures win over bare numbers ("Up to 8% + 2 items" → 8).
 */
export function parseRatePercent(cashback: unknown): number | null {
  if (typeof cashback === "number") {
    return Number.isFinite(cashback) ? cashback : null;
  }
  if (typeof cashback !== "string") return null;
  const text = cashback.replace(THOUSANDS, "$1");
  const percents = [...text.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((match) =>
    Number(match[1]),
  );
  const numbers =
    percents.length > 0
      ? percents
      : [...text.matchAll(/\d+(?:\.\d+)?/g)].map((match) => Number(match[0]));
  const finite = numbers.filter((value) => Number.isFinite(value));
  return finite.length > 0 ? Math.max(...finite) : null;
}

/**
 * The rate a v2 row may show, or null. Null unless the string carries a digit
 * AND parses above zero — never "0%", "0.00" or a guessed figure (spec F6:
 * formatCatalogCashback falls back to "0%" when no rate is known).
 */
export function resolveListRate(cashback: unknown): string | null {
  if (typeof cashback !== "string") return null;
  const rate = cashback.trim();
  if (!/\d/.test(rate)) return null;
  const value = parseRatePercent(rate);
  return value !== null && value > 0 ? rate : null;
}

/** A shown percent for sorting and min-rate filters; a fixed amount is not one (#3129). */
function comparableRate(store: Pick<ShopListStore, "cashback">): number | null {
  const rate = resolveListRate(store.cashback);
  return rate === null || isFixedAmountRate(rate) ? null : parseRatePercent(rate);
}

/* ------------------------------------------------------------------- sort */

/** v2 sorts (Decision D3). "all" = Recommended = the API order (#437). */
export type ShopSortValue = "all" | "cashback_desc" | "cashback_asc";

export const SHOP_SORT_OPTIONS: ReadonlyArray<{
  readonly value: ShopSortValue;
  /** English copy; render through tc(). */
  readonly label: string;
}> = [
  { value: "all", label: "Recommended" },
  { value: "cashback_desc", label: "Highest cashback" },
  { value: "cashback_asc", label: "Lowest cashback" },
];

export function shopSortLabel(value: ShopSortValue, tc: ShopListTranslate): string {
  const option = SHOP_SORT_OPTIONS.find((entry) => entry.value === value);
  return tc(option?.label ?? "Recommended");
}

/**
 * Stable sort. "all" keeps the input (API) order. Cashback sorts put rows
 * without a real rate last in BOTH directions — an unknown rate is not "0%".
 */
export function sortShops<T extends Pick<ShopListStore, "cashback">>(
  stores: readonly T[],
  sort: ShopSortValue,
): T[] {
  if (sort !== "cashback_desc" && sort !== "cashback_asc") return [...stores];
  return stores
    .map((store, index) => ({ store, index, rate: comparableRate(store) }))
    .sort((a, b) => {
      if (a.rate === null || b.rate === null) {
        if (a.rate === b.rate) return a.index - b.index;
        return a.rate === null ? 1 : -1;
      }
      const difference = sort === "cashback_desc" ? b.rate - a.rate : a.rate - b.rate;
      return difference || a.index - b.index;
    })
    .map((entry) => entry.store);
}

/* ---------------------------------------------------------------- filters */

export type ShopFilterId = "coupons" | "expiring" | "xtra";

export const SHOP_FILTER_IDS: readonly ShopFilterId[] = ["coupons", "expiring", "xtra"];

/** English copy for each chip; render through tc(). */
export const SHOP_FILTER_LABELS: Readonly<Record<ShopFilterId, string>> = {
  coupons: "Coupons available",
  expiring: "Expiring soon",
  xtra: "Xtra cashback",
};

/** Public-coupon count for one store (0 when unknown). */
export function couponCountFor(
  store: Pick<ShopListStore, "id">,
  counts: CouponCounts | null | undefined,
): number {
  if (!store.id || !counts) return 0;
  return counts.get(store.id) ?? 0;
}

export function matchesCouponFilter(
  store: Pick<ShopListStore, "showGrabCoupon">,
  couponCount: number,
): boolean {
  return couponCount > 0 || store.showGrabCoupon === true;
}

export function matchesExpiringFilter(store: Pick<ShopListStore, "expireInDays">): boolean {
  return (
    typeof store.expireInDays === "number" &&
    Number.isFinite(store.expireInDays) &&
    store.expireInDays > 0
  );
}

export function matchesXtraFilter(store: Pick<ShopListStore, "isXtra">): boolean {
  return store.isXtra === true;
}

/** A real rate at or above `minRate` (a row with no rate never matches). */
export function matchesMinRate(store: Pick<ShopListStore, "cashback">, minRate: number): boolean {
  const rate = comparableRate(store);
  return rate !== null && rate >= minRate;
}

export function matchesShopFilter(
  store: ShopListStore,
  filter: ShopFilterId,
  counts: CouponCounts | null | undefined,
): boolean {
  switch (filter) {
    case "coupons":
      return matchesCouponFilter(store, couponCountFor(store, counts));
    case "expiring":
      return matchesExpiringFilter(store);
    case "xtra":
      return matchesXtraFilter(store);
    default:
      return true;
  }
}

/** Every active filter must match (AND); order is preserved. */
export function filterShops<T extends ShopListStore>(
  stores: readonly T[],
  {
    filters = [],
    counts,
    minRate,
  }: {
    readonly filters?: readonly ShopFilterId[];
    readonly counts?: CouponCounts | null;
    readonly minRate?: number;
  } = {},
): T[] {
  return stores.filter(
    (store) =>
      filters.every((filter) => matchesShopFilter(store, filter, counts)) &&
      (minRate === undefined || matchesMinRate(store, minRate)),
  );
}

/**
 * Chips worth showing, in rail order: a chip whose filter matches no loaded
 * shop is hidden, and Xtra also needs isInvolveXtraShopsEnabled().
 */
export function availableShopFilters(
  stores: readonly ShopListStore[],
  counts: CouponCounts | null | undefined,
  { xtraEnabled = false }: { readonly xtraEnabled?: boolean } = {},
): ShopFilterId[] {
  return SHOP_FILTER_IDS.filter(
    (filter) =>
      (filter !== "xtra" || xtraEnabled) &&
      stores.some((store) => matchesShopFilter(store, filter, counts)),
  );
}

/** Drop active filters whose chip disappeared (a refresh removed the last match). */
export function pruneShopFilters(
  active: readonly ShopFilterId[],
  available: readonly ShopFilterId[],
): ShopFilterId[] {
  return active.filter((filter) => available.includes(filter));
}

/* ---------------------------------------------------------------- coupons */

/**
 * Public coupons per brand (Decision D6). `ShopCoupon.brandId` is the offer
 * `_id`, i.e. `store.id`. A coupon listed twice is counted once.
 */
export function countCouponsByBrand(
  coupons: ReadonlyArray<Pick<ShopCoupon, "brandId"> & { readonly id?: string }>,
): Map<string, number> {
  const seen = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  coupons.forEach((coupon, index) => {
    const brandId = coupon.brandId?.trim();
    if (!brandId) return;
    const ids = seen.get(brandId) ?? new Set<string>();
    const couponId = coupon.id ?? `#${index}`;
    if (ids.has(couponId)) return;
    ids.add(couponId);
    seen.set(brandId, ids);
    counts.set(brandId, ids.size);
  });
  return counts;
}

/* ------------------------------------------------------------------- tags */

export type ShopPromoTag =
  | { readonly kind: "coupons"; readonly count: number }
  | { readonly kind: "grabCoupon" }
  | { readonly kind: "expiry"; readonly days: number }
  | { readonly kind: "xtra" };

export const SHOP_ROW_TAG_LIMIT = 2;

function couponTag(
  store: Pick<ShopListStore, "showGrabCoupon">,
  couponCount: number,
): ShopPromoTag | null {
  if (couponCount > 0) return { kind: "coupons", count: couponCount };
  if (store.showGrabCoupon === true) return { kind: "grabCoupon" };
  return null;
}

/**
 * Real promo facts for one row, at most SHOP_ROW_TAG_LIMIT, in priority
 * coupons > expiry > xtra. ShopRowV2 draws `xtra` as the tile band rather
 * than a chip.
 */
export function buildShopRowTags(store: ShopListStore, couponCount = 0): ShopPromoTag[] {
  const tags: ShopPromoTag[] = [];
  const coupons = couponTag(store, couponCount);
  if (coupons) tags.push(coupons);
  if (matchesExpiringFilter(store)) {
    tags.push({ kind: "expiry", days: Math.ceil(store.expireInDays as number) });
  }
  if (matchesXtraFilter(store)) tags.push({ kind: "xtra" });
  return tags.slice(0, SHOP_ROW_TAG_LIMIT);
}

/** Shelf cards carry one corner tag: coupons, else Xtra (never expiry). */
export function buildShelfCornerTag(
  store: ShopListStore,
  couponCount = 0,
): ShopPromoTag | null {
  return couponTag(store, couponCount) ?? (matchesXtraFilter(store) ? { kind: "xtra" } : null);
}

export function couponCountLabel(count: number, tc: ShopListTranslate): string {
  return count === 1 ? tc("1 coupon") : tc("{count} coupons", { count });
}

export function promoTagLabel(tag: ShopPromoTag, tc: ShopListTranslate): string {
  switch (tag.kind) {
    case "coupons":
      return couponCountLabel(tag.count, tc);
    case "grabCoupon":
      return tc("Grab Coupon");
    case "expiry":
      return tag.days === 1 ? tc("Expire in 1 day") : tc("Expire in {n} days", { n: tag.days });
    case "xtra":
      // Product name, kept as the legacy badge spells it.
      return tc("Xtra");
    default:
      return "";
  }
}

/* ----------------------------------------------------------------- labels */

/**
 * ShopRowV2 link label: `{brand} – {tags…}, Up to {rate} cashback`. The
 * Playwright journey (e2e/home-first-shop) needs /^Journey Shop .* cashback$/,
 * so the rate part is always last; with no rate it is omitted entirely.
 */
export function shopRowAccessibilityLabel(
  {
    brand,
    rate,
    tagLabels = [],
  }: {
    readonly brand: string;
    readonly rate: string | null;
    readonly tagLabels?: readonly string[];
  },
  tc: ShopListTranslate,
): string {
  const parts = [...tagLabels, ...(rate ? [tc("Up to {rate} cashback", { rate })] : [])];
  return parts.length > 0 ? `${brand} – ${parts.join(", ")}` : brand;
}

/**
 * ShopShelfCard label: `{brand}, {tag}, Up to {rate}`. It must never end with
 * "cashback", so a shelf card can never double the row's journey match.
 */
export function shopShelfAccessibilityLabel(
  {
    brand,
    rate,
    tagLabel,
  }: {
    readonly brand: string;
    readonly rate: string | null;
    readonly tagLabel?: string | null;
  },
  tc: ShopListTranslate,
): string {
  const parts = [
    ...(tagLabel ? [tagLabel] : []),
    ...(rate ? [tc("Up to {rate}", { rate })] : []),
  ];
  return parts.length > 0 ? `${brand}, ${parts.join(", ")}` : brand;
}

export function shopCountLabel(count: number, tc: ShopListTranslate): string {
  return count === 1 ? tc("1 shop") : tc("{n} shops", { n: count });
}

/**
 * A list's size: every row it holds ("all"), or the rows loaded out of a
 * larger real server total ("partial") — a list that loads one page never
 * shows the server total as if it were the list.
 */
export type ShopCountSummary =
  | { readonly kind: "all"; readonly count: number }
  | { readonly kind: "partial"; readonly loaded: number; readonly total: number };

export function shopCountSummaryLabel(summary: ShopCountSummary, tc: ShopListTranslate): string {
  return summary.kind === "partial"
    ? tc("Showing {loaded} of {total} shops", { loaded: summary.loaded, total: summary.total })
    : shopCountLabel(summary.count, tc);
}

export function categoryCountLabel(count: number, tc: ShopListTranslate): string {
  return count === 1 ? tc("1 category") : tc("{n} categories", { n: count });
}

export function savedCountLabel(count: number, tc: ShopListTranslate): string {
  return tc("{n} saved", { n: count });
}

/* ---------------------------------------------------------- feature hero */

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;
const HERO_LIFT_TO = "#FFFFFF";
/** Share of white in the hero's light stop. */
const HERO_LIFT = 0.35;

/**
 * ShopFeatureCard hero gradient: the store's own catalog tint (store.tint, the
 * same ground its monogram uses) lifted toward white → the tint itself. It
 * never borrows a service hue (each service owns one) and never depends on
 * the card's position. A tint that is not #RRGGBB falls back to the brand's
 * stable deriveCatalogTint.
 */
export function shopFeatureHeroStops(
  store: Pick<ShopListStore, "brand" | "tint">,
): readonly [light: string, tint: string] {
  const own = typeof store.tint === "string" ? store.tint.trim() : "";
  const tint = HEX_COLOR.test(own) ? own.toUpperCase() : deriveCatalogTint(store.brand);
  return [mixHex(tint, HERO_LIFT_TO, HERO_LIFT), tint];
}

/* ------------------------------------------------------------ back to top */

/** BackToTopPill appears once the list is scrolled past three viewports. */
export function shouldShowBackToTop(scrollY: number, viewportHeight: number): boolean {
  return viewportHeight > 0 && scrollY > viewportHeight * 3;
}
