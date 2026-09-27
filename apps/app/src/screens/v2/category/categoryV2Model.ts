import type { AccountDataSource } from "@mobile/auth/routeGuard";
import type { CustomerAccountResourceStatus } from "@mobile/account/customerAccountResource";
import {
  resolveCategoryDirectoryCards,
  resolveCategoryExploreStores,
  type CategoryDirectoryCard,
  type CategoryDirectoryCardSource,
  type CategoryExploreStore,
} from "@mobile/account/directoryCatalogResource";
import { CATEGORY_OFFER_BROWSE_LIMIT } from "@mobile/account/searchResource";
import { isOfferListResponse } from "@mobile/api/catalogTypes";
import type {
  ShopCountSummary,
  ShopFilterId,
} from "@mobile/components/v2/shops/shopListV2Model";
import type { RegionCode } from "@mobile/i18n/regionTypes";

/*
 * Pure model for the v2 category pages (/category and /category/[name]).
 * Spec: .superpowers/sdd/2026-09-26-gogocash-2.0-frontend/gojek-research/
 * shops-gofood-research.json ("/category — All categories" and
 * "/category/[name] — Category listing").
 *
 * Product truth: a live (backend) page never falls back to fixture cards or
 * demo stores while it loads or after it fails. Fixtures render only when the
 * whole app runs on the fixture data source (dev / render tests), exactly
 * like every other account resource.
 */

type Translate = (english: string, values?: Readonly<Record<string, string | number>>) => string;

/* --------------------------------------------------------------- index grid */

/** Page edge (v2Space.gutter). */
export const CATEGORY_INDEX_GUTTER = 16;
/** Column gap (v2Space.gridGutter). */
export const CATEGORY_INDEX_COLUMN_GAP = 12;
/** Space between tile rows. */
export const CATEGORY_INDEX_ROW_GAP = 20;
/** From 600dp the grid goes to four columns, capped at 640 and centred. */
export const CATEGORY_INDEX_TABLET_BREAKPOINT = 600;
export const CATEGORY_INDEX_MAX_CONTENT = 640;

export type CategoryIndexGridMetrics = {
  readonly columns: number;
  /** Content box width (the window on phones, ≤640 on tablets). */
  readonly contentWidth: number;
  /** Horizontal padding that centres the content box and keeps the gutter. */
  readonly sideInset: number;
  /** Square tile edge. */
  readonly tileSize: number;
  readonly columnGap: number;
  readonly rowGap: number;
};

/** 3 columns on phones ((W−32−24)/3 = 112.3 at 393), 4 from 600dp (content ≤640, centred). */
export function getCategoryIndexGridMetrics(windowWidth: number): CategoryIndexGridMetrics {
  const width = Number.isFinite(windowWidth) && windowWidth > 0 ? windowWidth : 0;
  const tablet = width >= CATEGORY_INDEX_TABLET_BREAKPOINT;
  const columns = tablet ? 4 : 3;
  const contentWidth = tablet ? Math.min(width, CATEGORY_INDEX_MAX_CONTENT) : width;
  const inner = Math.max(
    0,
    contentWidth - CATEGORY_INDEX_GUTTER * 2 - CATEGORY_INDEX_COLUMN_GAP * (columns - 1),
  );
  return {
    columns,
    contentWidth,
    sideInset: (width - contentWidth) / 2 + CATEGORY_INDEX_GUTTER,
    // Floor to a tenth so rounding never pushes the last column onto a new row.
    tileSize: Math.floor((inner / columns) * 10) / 10,
    columnGap: CATEGORY_INDEX_COLUMN_GAP,
    rowGap: CATEGORY_INDEX_ROW_GAP,
  };
}

/* ------------------------------------------------------------ category list */

export type CategoryListView =
  | { readonly kind: "loading"; readonly cards: readonly CategoryDirectoryCard[] }
  | { readonly kind: "error"; readonly cards: readonly CategoryDirectoryCard[] }
  | { readonly kind: "ready"; readonly cards: readonly CategoryDirectoryCard[] };

const NO_CARDS: readonly CategoryDirectoryCard[] = [];

/**
 * The category cards a v2 page may draw. Backend: nothing while the first load
 * is in flight (the skeleton owns that), nothing on failure (the resource state
 * owns that), and only the live cards once ready — never the fixture cards the
 * legacy directory falls back to. Fixture data source: the fixture cards.
 */
export function resolveCategoryListView({
  source,
  status,
  data,
  fallback,
}: {
  readonly source: AccountDataSource;
  readonly status: CustomerAccountResourceStatus;
  readonly data: unknown;
  readonly fallback: readonly CategoryDirectoryCardSource[];
}): CategoryListView {
  if (source !== "backend") {
    return { kind: "ready", cards: resolveCategoryDirectoryCards(source, data, fallback) };
  }
  if (status === "error" || status === "offline" || status === "disabled") {
    return { kind: "error", cards: NO_CARDS };
  }
  if (data == null) {
    return status === "empty"
      ? { kind: "ready", cards: NO_CARDS }
      : { kind: "loading", cards: NO_CARDS };
  }
  return { kind: "ready", cards: resolveCategoryDirectoryCards("backend", data, NO_CARDS) };
}

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase();
}

/**
 * Inline "Find a category" filter: the English title or the translated label
 * contains the query (a Thai member types Thai), case-insensitive.
 */
export function filterCategoryCards<T extends Pick<CategoryDirectoryCard, "title">>(
  cards: readonly T[],
  query: string,
  translate?: Translate,
): T[] {
  const needle = normalize(query);
  if (!needle) return [...cards];
  return cards.filter((card) => {
    if (normalize(card.title).includes(needle)) return true;
    return translate ? normalize(translate(card.title)).includes(needle) : false;
  });
}

/** The card whose title matches the route category (case-insensitive), if any. */
export function findCategoryCard<T extends Pick<CategoryDirectoryCard, "title">>(
  cards: readonly T[],
  category: string,
): T | undefined {
  const needle = normalize(category);
  if (!needle) return undefined;
  return cards.find((card) => normalize(card.title) === needle);
}

/** Same encoding as the directory card hrefs. */
export function categoryDetailHref(category: string): string {
  return `/category/${encodeURIComponent(category)}`;
}

/** Route param → category name; a malformed escape keeps the raw value. */
export function decodeCategoryParam(categoryName: string | undefined): string {
  if (!categoryName) return "";
  try {
    return decodeURIComponent(categoryName).trim();
  } catch {
    return categoryName.trim();
  }
}

/* ----------------------------------------------------------- detail stores */

export type CategoryBrowseStatus = "idle" | "loading" | "error" | "ready";

export type CategoryStoresView =
  | { readonly kind: "loading"; readonly stores: readonly CategoryExploreStore[] }
  | { readonly kind: "error"; readonly stores: readonly CategoryExploreStore[] }
  | { readonly kind: "ready"; readonly stores: readonly CategoryExploreStore[] };

const NO_STORES: readonly CategoryExploreStore[] = [];

/**
 * The stores a v2 category page may list, in API order (#437).
 *
 * Live backend: skeleton while `/offer?category=` is in flight (the legacy
 * page flashes the demo Shopee/Nike rows here), an error state on failure,
 * then only the real rows. `idle` with a category means the session has not
 * hydrated yet, so it is still loading; `idle` without one has nothing to
 * load. Fixture data source: the fixture rows, as legacy.
 */
export function resolveCategoryStoresView({
  liveBackend,
  browseStatus,
  browseData,
  category,
  regionCode,
}: {
  readonly liveBackend: boolean;
  readonly browseStatus: CategoryBrowseStatus;
  readonly browseData: unknown;
  readonly category: string;
  readonly regionCode: RegionCode | string;
}): CategoryStoresView {
  if (!liveBackend) {
    return {
      kind: "ready",
      stores: category
        ? resolveCategoryExploreStores({
            category,
            data: browseData,
            regionCode,
            sortBy: "all",
            source: "fixtures",
          })
        : NO_STORES,
    };
  }
  if (!category) return { kind: "ready", stores: NO_STORES };
  if (browseStatus === "error") return { kind: "error", stores: NO_STORES };
  if (browseStatus !== "ready" || browseData == null) {
    return { kind: "loading", stores: NO_STORES };
  }
  return {
    kind: "ready",
    stores: resolveCategoryExploreStores({
      category,
      data: browseData,
      regionCode,
      sortBy: "all",
      source: "backend",
    }),
  };
}

/**
 * The count under the category title. The live browse asks for at most
 * CATEGORY_OFFER_BROWSE_LIMIT (80) rows: a shorter page is the whole category,
 * so the loaded rows are the count. A page at the cap may be cut short, so it
 * shows a count only with a real server total ("Showing {loaded} of {total}
 * shops"), and none at all otherwise. Fixture data: the rows themselves.
 */
export function resolveCategoryShopCount({
  liveBackend,
  browseData,
  loadedCount,
}: {
  readonly liveBackend: boolean;
  readonly browseData: unknown;
  /** Rows the page lists (after the region filter). */
  readonly loadedCount: number;
}): ShopCountSummary | null {
  const loaded = Math.max(0, Math.floor(loadedCount));
  if (!liveBackend || !isOfferListResponse(browseData)) return { kind: "all", count: loaded };
  const pageRows = browseData.data.length;
  if (pageRows < CATEGORY_OFFER_BROWSE_LIMIT) return { kind: "all", count: loaded };
  const total: unknown = browseData.total;
  if (typeof total !== "number" || !Number.isFinite(total)) return null;
  if (total === pageRows) return { kind: "all", count: loaded };
  return total > pageRows ? { kind: "partial", loaded, total: Math.floor(total) } : null;
}

/** "Search within {category}": brand name contains the query, case-insensitive. */
export function filterStoresByQuery<T extends { readonly brand: string }>(
  stores: readonly T[],
  query: string,
): T[] {
  const needle = normalize(query);
  if (!needle) return [...stores];
  return stores.filter((store) => normalize(store.brand).includes(needle));
}

export type CategoryDetailEmptyKind = "category" | "search" | "filters";

/**
 * Which empty state an empty list shows: nothing in the category at all
 * (→ Browse all categories), nothing for the typed query (→ Clear search), or
 * nothing for the chips (→ Clear filters). Null while there is something to list.
 */
export function resolveCategoryDetailEmptyKind({
  baseCount,
  visibleCount,
  query,
  filters,
}: {
  readonly baseCount: number;
  readonly visibleCount: number;
  readonly query: string;
  readonly filters: readonly ShopFilterId[];
}): CategoryDetailEmptyKind | null {
  if (visibleCount > 0) return null;
  if (baseCount === 0) return "category";
  if (query.trim()) return "search";
  if (filters.length > 0) return "filters";
  return "category";
}

/* ---------------------------------------------------- collapsing band header */

/** Band below the status bar (0 → safeTop+132, 191 at safeTop 59). */
export const CATEGORY_BAND_BODY = 132;
/** Collapsed bar below the status bar (safeTop+56, 115 at safeTop 59). */
export const CATEGORY_BAR_BODY = 56;
/** The bar fills over the last 48dp before the band has scrolled under it. */
export const CATEGORY_COLLAPSE_RANGE = 48;
/** CategoryArt on the band, right-aligned, overlapping the band bottom. */
export const CATEGORY_BAND_ART = 120;
export const CATEGORY_BAND_ART_OVERLAP = 12;

export type CategoryHeaderMetrics = {
  readonly bandHeight: number;
  readonly barHeight: number;
  /** Scroll offset where the bar starts to fill. */
  readonly collapseStart: number;
  /** Scroll offset where the bar is fully filled (and the title has risen). */
  readonly collapseEnd: number;
};

export function getCategoryHeaderMetrics(insetTop: number): CategoryHeaderMetrics {
  const safeTop = Number.isFinite(insetTop) && insetTop > 0 ? insetTop : 0;
  const bandHeight = safeTop + CATEGORY_BAND_BODY;
  const barHeight = safeTop + CATEGORY_BAR_BODY;
  const collapseEnd = bandHeight - barHeight;
  return {
    bandHeight,
    barHeight,
    collapseStart: Math.max(0, collapseEnd - CATEGORY_COLLAPSE_RANGE),
    collapseEnd,
  };
}

/**
 * Where the pinned chip rail sits in the viewport: in flow until it reaches
 * the collapsed bar, then held directly beneath it. Worklet-safe arithmetic.
 */
export function categoryRailTop(railOffset: number, scrollY: number, barHeight: number): number {
  "worklet";
  return Math.max(barHeight, railOffset - scrollY);
}
