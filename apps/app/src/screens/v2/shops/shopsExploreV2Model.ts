import type { SpecificPageBannerRouteId } from "@mobile/account/specificPageBannerTargets";
import type { TopBrandCard } from "@mobile/account/topBrandResource";
import {
  couponCountFor,
  matchesMinRate,
  type CouponCounts,
  type ShopCountSummary,
  type ShopListStore,
  type ShopListTranslate,
  type ShopSortValue,
} from "@mobile/components/v2/shops/shopListV2Model";
import {
  getToastBottomClearance,
  webBrandDirectory,
  webProductDiscovery,
  webShopDirectory,
} from "@mobile/design/webDesignParity";

/*
 * Pure screen model for ShopsExploreV2Screen (/shops, /discover, /brand).
 * Everything is derived from data the page already loads: the catalog (or the
 * brand browse), Involve Xtra shops, the public coupon feed, the category list
 * and the admin Top Brands. No popularity, no products, no prices.
 *
 * Spec: .superpowers/sdd/2026-09-26-gogocash-2.0-frontend/gojek-research/
 * shops-gofood-research.json ("/shops — Explore page", "/discover — Discover page").
 */

export type ShopsExploreRouteId = "shops" | "discover" | "brand";

export type ShopsExploreRouteConfig = {
  readonly routeId: ShopsExploreRouteId;
  /** CMS page banner (useSpecificPageBanner). */
  readonly bannerTarget: SpecificPageBannerRouteId;
  /** English copy key under the page title (exploreRouteTitle). */
  readonly subtitle: string | null;
  readonly searchPlaceholder: string;
  readonly searchLabel: string;
  /** Rows come from the brandCatalog page (+ Xtra) or the #462 brand browse. */
  readonly listSource: "catalog" | "browse";
  /** Involve Xtra shops merge into the list (#586), when the flag is on. */
  readonly xtra: boolean;
  /** Cashback-minimum chips parsed from the real rate (Decision D1-A). */
  readonly minRateFilters: boolean;
  /** Partner-link terms as a muted footnote (the legacy terms dialog copy). */
  readonly termsFootnote: boolean;
  /** Existing page slice size ("Show more" appends one page). */
  readonly pageSize: number;
  /** source_section for category_select and xtra_shop_view. */
  readonly analyticsSource: string;
};

export const SHOPS_EXPLORE_ROUTES: Readonly<Record<ShopsExploreRouteId, ShopsExploreRouteConfig>> = {
  shops: {
    routeId: "shops",
    bannerTarget: "shops",
    subtitle: null,
    searchPlaceholder: webShopDirectory.searchPlaceholder,
    searchLabel: webShopDirectory.searchLabel,
    listSource: "catalog",
    xtra: true,
    minRateFilters: false,
    termsFootnote: false,
    pageSize: webShopDirectory.pagination.pageSize,
    analyticsSource: "shop_directory",
  },
  discover: {
    routeId: "discover",
    bannerTarget: "discover",
    // D1-A: the Explore composition with a Discover title — no product grid,
    // no price, no discount (the legacy grid is built from invented prices).
    subtitle: webBrandDirectory.subtitle,
    searchPlaceholder: webProductDiscovery.searchPlaceholder,
    searchLabel: webProductDiscovery.searchLabel,
    listSource: "catalog",
    xtra: true,
    minRateFilters: true,
    termsFootnote: true,
    pageSize: webShopDirectory.pagination.pageSize,
    analyticsSource: "discover",
  },
  brand: {
    routeId: "brand",
    bannerTarget: "brand",
    subtitle: webBrandDirectory.subtitle,
    searchPlaceholder: webBrandDirectory.searchPlaceholder,
    searchLabel: webBrandDirectory.searchLabel,
    listSource: "browse",
    xtra: false,
    minRateFilters: false,
    termsFootnote: false,
    pageSize: webBrandDirectory.pagination.pageSize,
    analyticsSource: "brand_directory",
  },
};

/**
 * Large page title: none on /shops (GoFood Explore leads with the search
 * pill); "Discover" on /discover (D1-A); the legacy "Explore Brands" on
 * /brand — its list is the whole brand browse (limit 80), not the curated
 * Top Brands, which show as a shelf above it instead.
 */
export function exploreRouteTitle(
  routeId: ShopsExploreRouteId,
  tc: ShopListTranslate,
): string | null {
  switch (routeId) {
    case "discover":
      return tc("Discover");
    case "brand":
      return tc("Explore Brands");
    default:
      return null;
  }
}

/** A shelf renders only with at least this many real shops. */
export const SHELF_MIN_ITEMS = 3;
/** The category rail renders only with at least this many categories. */
export const CATEGORY_RAIL_MIN_ITEMS = 2;
/** Shelves are previews; "See all" leads on. */
export const SHELF_MAX_ITEMS = 12;
/** FilterChipRail: content paddingV 10 + a 44dp chip target (40dp pill) + 10, exact at default text size. */
export const SHOPS_FILTER_RAIL_HEIGHT = 64;

/* ----------------------------------------------------------------- stores */

type NarrowableStore = ShopListStore & {
  readonly category?: string;
  readonly label?: string;
};

/**
 * WebMCP category + local text query, in the given (API) order. Same fields
 * and matching as the legacy filterDirectoryStores, without its re-sort (the
 * legacy "all" sort interleaves Xtra and catalog rows by position).
 */
export function narrowExploreStores<T extends NarrowableStore>(
  stores: readonly T[],
  { category, query = "" }: { readonly category?: string | null; readonly query?: string },
): T[] {
  const wantedCategory = category?.trim().toLowerCase() ?? "";
  const activeCategory = wantedCategory !== "" && wantedCategory !== "all";
  const needle = query.trim().toLowerCase();
  return stores.filter((store) => {
    if (activeCategory && (store.category ?? "").trim().toLowerCase() !== wantedCategory) {
      return false;
    }
    if (!needle) return true;
    return [store.brand, store.cashback, store.category ?? "", store.label ?? ""].some((value) =>
      value.toLowerCase().includes(needle),
    );
  });
}

/**
 * "Shops with coupons" shelf: shops with at least one live public coupon,
 * most coupons first, then Grab Coupon shops; API order breaks ties.
 */
export function shopsWithCoupons<T extends ShopListStore>(
  stores: readonly T[],
  counts: CouponCounts | null | undefined,
  limit = SHELF_MAX_ITEMS,
): T[] {
  const seen = new Set<string>();
  return stores
    .map((store, index) => ({ store, index, count: couponCountFor(store, counts) }))
    .filter(({ store, count }) => {
      if (count <= 0) return false;
      const key = store.id ?? store.brand;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(
      (a, b) =>
        b.count - a.count ||
        Number(b.store.showGrabCoupon === true) - Number(a.store.showGrabCoupon === true) ||
        a.index - b.index,
    )
    .slice(0, Math.max(0, limit))
    .map(({ store }) => store);
}

/** Top brands (the admin list Home's v2 rail reads) as shelf stores. */
export function topBrandShelfStores(brands: readonly TopBrandCard[]): ShopListStore[] {
  return brands.map((brand) => ({
    id: brand.id,
    brand: brand.brand,
    cashback: brand.cashback,
    href: brand.href,
    logoUri: brand.logoUri,
    tint: brand.tint,
    showGrabCoupon: brand.showGrabCoupon,
  }));
}

/** A shelf's cards, or [] when there are too few to be worth a shelf. */
export function shelfItems<T>(items: readonly T[], limit = SHELF_MAX_ITEMS): T[] {
  return items.length >= SHELF_MIN_ITEMS ? items.slice(0, Math.max(0, limit)) : [];
}

/* ------------------------------------------------------------------ count */

/**
 * The "All shops" count (F10). The list holds ONE brandCatalog page (limit 20)
 * plus the Involve Xtra shops, so the server's catalogue total is never shown
 * as the list's size (312 over 23 loaded rows misled). When the server says
 * the catalogue is longer than the page it sent, the count reads "Showing
 * {loaded} of {total} shops" — Xtra shops are not in the catalogue total, so
 * they are added to it. A complete list, or one narrowed by search, chips or
 * the WebMCP category, counts the rows that match. Never a guess.
 */
export function resolveShopCount({
  resultCount,
  narrowed,
  serverTotal,
  serverPageRows,
  extraRows = 0,
}: {
  /** Rows after every filter: what the list can show. */
  readonly resultCount: number;
  readonly narrowed: boolean;
  /** brandCatalog `total`, or null when the rows are not the catalogue page. */
  readonly serverTotal: number | null | undefined;
  /** Rows the catalogue page carried (before the region filter). */
  readonly serverPageRows: number;
  /** Loaded rows outside the catalogue total (Xtra shops). */
  readonly extraRows?: number;
}): ShopCountSummary {
  const loaded = Math.max(0, Math.floor(resultCount));
  if (
    narrowed ||
    typeof serverTotal !== "number" ||
    !Number.isFinite(serverTotal) ||
    serverTotal <= serverPageRows
  ) {
    return { kind: "all", count: loaded };
  }
  const total = Math.floor(serverTotal) + Math.max(0, Math.floor(extraRows));
  return total > loaded ? { kind: "partial", loaded, total } : { kind: "all", count: loaded };
}

/* -------------------------------------------------------------- min rate */

export type MinRateOption = {
  readonly value: number;
  /** English copy (render through tc()). */
  readonly label: string;
};

/** Any % / 5%+ / 10%+ / 15%+ — the legacy cashback pills, now real filters. */
export const MIN_RATE_OPTIONS: readonly MinRateOption[] = webProductDiscovery.cashbackFilters.map(
  (option) => ({ value: option.value, label: option.label }),
);

/**
 * Min-rate chips worth showing: "Any" plus every threshold at least one loaded
 * shop reaches with a real rate. Only "Any" left means no chips at all.
 */
export function availableMinRates(stores: readonly ShopListStore[]): MinRateOption[] {
  const options = MIN_RATE_OPTIONS.filter(
    (option) => option.value <= 0 || stores.some((store) => matchesMinRate(store, option.value)),
  );
  return options.some((option) => option.value > 0) ? options : [];
}

/** Keep the chosen minimum only while its chip is still offered. */
export function pruneMinRate(minRate: number, available: readonly MinRateOption[]): number {
  return available.some((option) => option.value === minRate) ? minRate : 0;
}

/* ----------------------------------------------------------------- webmcp */

/**
 * WebMCP filter.category → the removable category chip. "all", blank or a
 * non-string means no category (the agent cleared it), never an "all" chip.
 */
export function webMcpCategoryFilter(category: unknown): string | null {
  if (typeof category !== "string") return null;
  const trimmed = category.trim();
  return trimmed !== "" && trimmed.toLowerCase() !== "all" ? trimmed : null;
}

/** WebMCP catalog sorts → v2 sorts (Popular/Newest have no data, D3). */
export function webMcpSortToShopSort(sort: unknown): ShopSortValue | null {
  if (sort === "highest_cashback") return "cashback_desc";
  if (sort === "lowest_cashback") return "cashback_asc";
  return null;
}

/* ----------------------------------------------------------------- layout */

export type ExploreItemLayout = { readonly length: number; readonly offset: number };

/**
 * FlatList getItemLayout table. VirtualizedList measures cells from the top
 * of the scroll content, so offsets start below the list header.
 */
export function buildExploreItemLayouts(
  lengths: readonly number[],
  headerHeight: number,
): ExploreItemLayout[] {
  let offset = Math.max(0, headerHeight);
  return lengths.map((length) => {
    const layout = { length, offset };
    offset += length;
    return layout;
  });
}

/** Scroll content under the last row: clear the floating dock, then 24dp. */
export function shopsExploreBottomSpacer(bottomInset: number, hasBottomNav: boolean): number {
  return (hasBottomNav ? getToastBottomClearance(bottomInset) : 0) + 24;
}

/* ------------------------------------------------------------ banner links */

/** GoGoCash's own web hosts: a CMS banner pointing here is an app page. */
const OWN_WEB_HOSTS = new Set(["app.gogocash.co", "gogocash.co", "www.gogocash.co"]);
/**
 * Exact browse pages a banner may open in place (anything else stays external).
 * Deliberately exact, not "first segment": a prefix check let a banner reach
 * action routes such as /gototrack/activate, which activates without an
 * Accept step. Only read-only pages are listed; no action or account route.
 */
const IN_APP_BANNER_PATHS: readonly RegExp[] = [
  /^\/shop\/[A-Za-z0-9_-]+$/,
  /^\/shops$/,
  /^\/discover$/,
  /^\/brand$/,
  /^\/coupons$/,
  /^\/category$/,
  /^\/category\/[^/]+$/,
  /^\/quest$/,
  /^\/referral$/,
  /^\/membership$/,
  /^\/services$/,
  /^\/search$/,
];
const LOCALE_PREFIX = /^\/(en|th|vi)(?=\/|$)/i;

/**
 * A CMS banner linked to GoGoCash's own site (for example
 * `https://app.gogocash.co/en/shop/<id>`) must open that page inside the app,
 * not hand the member to the phone browser (#1412, same intent as Home's
 * `link_kind: app`). Returns the in-app path (locale prefix and trailing slash
 * dropped; the query is dropped too, except `q` on /search) or null when the
 * link is not an own-host URL for one of the exact browse pages above.
 */
export function resolveOwnSiteBannerPath(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  if (!OWN_WEB_HOSTS.has(url.hostname.toLowerCase())) return null;
  const stripped = url.pathname.replace(LOCALE_PREFIX, "");
  const path = stripped.length > 1 ? stripped.replace(/\/+$/, "") : stripped;
  if (!IN_APP_BANNER_PATHS.some((pattern) => pattern.test(path))) return null;
  if (path === "/search") {
    const query = url.searchParams.get("q")?.trim();
    return query ? `/search?q=${encodeURIComponent(query)}` : path;
  }
  return path;
}
