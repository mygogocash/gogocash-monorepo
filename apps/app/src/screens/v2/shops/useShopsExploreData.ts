import { useCallback, useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";

import {
  useCustomerAccountResource,
  type CustomerAccountResourceResult,
} from "@mobile/account/customerAccountResource";
import {
  getFixtureBrandDirectoryResults,
  resolveCategoryDirectoryCards,
  resolveLiveDirectoryStores,
  type CategoryDirectoryCard,
} from "@mobile/account/directoryCatalogResource";
import {
  type ExploreShopsPayload,
  mapExploreShopsToDirectoryStores,
} from "@mobile/account/exploreShopsResource";
import { useSpecificPageBanner } from "@mobile/account/specificPageBannerResource";
import {
  resolveTopBrands,
  type TopBrandCard,
  type TopBrandsPayload,
} from "@mobile/account/topBrandResource";
import { useDirectoryOfferBrowse } from "@mobile/account/useDirectoryOfferBrowse";
import { useDirectoryOfferSearch } from "@mobile/account/useDirectoryOfferSearch";
import { trackXtraShopView } from "@mobile/analytics/events";
import { isOfferListResponse, type OfferListResponse } from "@mobile/api/catalogTypes";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { usePublicCouponCounts } from "@mobile/components/v2/shops/usePublicCouponCounts";
import { getMobileEnv } from "@mobile/config/env";
import { isInvolveXtraShopsEnabled } from "@mobile/config/featureFlags";
import {
  webBrandDirectory,
  webProductDiscovery,
  webShopDirectory,
  webTopBrandCards,
} from "@mobile/design/webDesignParity";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { prefetchRemoteImages } from "@mobile/lib/prefetchRemoteImages";
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";

import { narrowExploreStores, type ShopsExploreRouteConfig } from "./shopsExploreV2Model";

/*
 * Data for ShopsExploreV2Screen, through the same hooks the legacy directory
 * screens use (brandCatalog / categoryList / exploreXtraShops resources, the
 * #462 brand browse, the live directory search, the page banner) plus the
 * Top Brands resource Home's v2 rail reads and the shared public-coupon counts.
 *
 * Product truth: a backend page never falls back to bundled stores, categories
 * or top brands — while loading it reports "loading" (skeleton) and on failure
 * "error" (retry). Bundled data appears only when the whole app runs in the
 * explicit "fixtures" data mode, exactly as every legacy screen does.
 */

const EMPTY_CATALOG: OfferListResponse = { data: [], limit: 80, page: 1, total: 0, totalPages: 0 };
const NO_XTRA: ExploreShopsPayload = { data: [] };
const NO_STORES: readonly BrandDirectoryStore[] = [];

const BANNER_FIXTURES = {
  brand: webBrandDirectory.promo,
  discover: webProductDiscovery.promo,
  shops: webShopDirectory.promo,
} as const;

export type ShopsExploreListPhase =
  /** First catalog / browse answer outstanding: page skeleton. */
  | "loading"
  /** A live search is outstanding: row skeletons under the rail. */
  | "searching"
  /** The catalog / browse failed: shared resource state with retry. */
  | "error"
  /** The live search failed: error card with retry. */
  | "searchError"
  | "ready";

export type ShopsExploreData = {
  readonly phase: ShopsExploreListPhase;
  /** For phase "error": the failing resource (CustomerAccountResourceState). */
  readonly failedResource: CustomerAccountResourceResult<unknown> | null;
  /** Rows before the chip filters (query + WebMCP category applied), API order. */
  readonly listStores: readonly BrandDirectoryStore[];
  /** The loaded catalogue without a query: shelves read this. */
  readonly catalogStores: readonly BrandDirectoryStore[];
  readonly xtraStores: readonly BrandDirectoryStore[];
  readonly xtraEnabled: boolean;
  readonly topBrands: readonly TopBrandCard[];
  readonly categories: readonly CategoryDirectoryCard[];
  readonly couponCounts: ReadonlyMap<string, number>;
  readonly promo: ReturnType<typeof useSpecificPageBanner>["promo"];
  readonly bannerTarget: ReturnType<typeof useSpecificPageBanner>["target"];
  /** Server catalogue total (F10), when the rows are the brandCatalog page. */
  readonly serverTotal: number | null;
  /** Rows that brandCatalog page carried (0 when the rows are not that page). */
  readonly serverPageRows: number;
  readonly liveBackend: boolean;
  readonly retrySearch: () => void;
  readonly refresh: () => Promise<void>;
};

function isFailed(status: string): boolean {
  return status === "error" || status === "offline" || status === "disabled";
}

export function useShopsExploreData(
  config: ShopsExploreRouteConfig,
  {
    query,
    category,
  }: {
    readonly query: string;
    /** WebMCP filter.category (removable chip), or null. */
    readonly category: string | null;
  },
): ShopsExploreData {
  const region = useCatalogCountry();
  const session = useMobileSessionSnapshot();
  const queryClient = useQueryClient();
  const apiBaseUrl = useMemo(() => getMobileEnv().apiUrl, []);
  const trimmedQuery = query.trim();

  const catalogResource = useCustomerAccountResource<OfferListResponse, OfferListResponse>({
    fixtureData: EMPTY_CATALOG,
    resourceId: "brandCatalog",
  });
  const categoryResource = useCustomerAccountResource({
    fixtureData: webShopDirectory.categories,
    resourceId: "categoryList",
  });
  // #586 — Involve Xtra shops, flag-gated: off means no fetch and no stores.
  const xtraEnabled = config.xtra && isInvolveXtraShopsEnabled();
  const xtraResource = useCustomerAccountResource<ExploreShopsPayload, ExploreShopsPayload>({
    enabled: xtraEnabled,
    fixtureData: NO_XTRA,
    resourceId: "exploreXtraShops",
  });
  // The admin-curated Top Brands, the same data path as Home's v2 rail.
  const topBrandResource = useCustomerAccountResource<readonly TopBrandCard[], TopBrandsPayload>({
    fixtureData: webTopBrandCards,
    resourceId: "topBrand",
  });
  const coupons = usePublicCouponCounts();
  const specificPageBanner = useSpecificPageBanner(config.bannerTarget, BANNER_FIXTURES[config.bannerTarget]);

  const liveBackend = catalogResource.source === "backend";
  const fixturesMode = catalogResource.source === "fixtures";
  const directoryBrowse = useDirectoryOfferBrowse(
    config.listSource === "browse" && liveBackend && !trimmedQuery,
  );
  const directorySearch = useDirectoryOfferSearch(query, liveBackend);

  // #711 REQ-ATTR-2 — the member id rides on orphan Xtra exits.
  const sessionUserId = typeof session?._id === "string" ? session._id : undefined;
  const xtraStores = useMemo(
    () => (xtraEnabled ? mapExploreShopsToDirectoryStores(xtraResource.data, sessionUserId) : []),
    [sessionUserId, xtraEnabled, xtraResource.data],
  );

  // #586 REQ-OBS-1 — one impression when the Xtra set renders (count + region).
  useEffect(() => {
    if (xtraStores.length > 0) {
      trackXtraShopView(null, {
        count: xtraStores.length,
        source: config.analyticsSource,
        country: region,
      });
    }
  }, [config.analyticsSource, region, xtraStores.length]);

  const catalogStores = useMemo((): readonly BrandDirectoryStore[] => {
    if (config.listSource === "browse") {
      if (liveBackend) return directoryBrowse.stores ?? NO_STORES;
      return fixturesMode
        ? getFixtureBrandDirectoryResults({ regionCode: region, sortBy: "all" })
        : NO_STORES;
    }
    const catalog =
      liveBackend || fixturesMode
        ? resolveLiveDirectoryStores(
            catalogResource.source,
            liveBackend && !isOfferListResponse(catalogResource.data) ? null : catalogResource.data,
            liveBackend ? NO_STORES : webShopDirectory.stores,
            region,
          )
        : NO_STORES;
    return [...xtraStores, ...catalog];
  }, [
    catalogResource.data,
    catalogResource.source,
    config.listSource,
    directoryBrowse.stores,
    fixturesMode,
    liveBackend,
    region,
    xtraStores,
  ]);

  const searching = liveBackend && trimmedQuery.length > 0;
  const listStores = useMemo(() => {
    if (searching) {
      const found = directorySearch.status === "ready" ? (directorySearch.stores ?? NO_STORES) : NO_STORES;
      // Xtra shops are matched locally; the offer search already matched its rows.
      const xtraMatches = narrowExploreStores(xtraStores, { query: trimmedQuery });
      return narrowExploreStores([...xtraMatches, ...found], { category });
    }
    return narrowExploreStores(catalogStores, { category, query: trimmedQuery });
  }, [
    catalogStores,
    category,
    directorySearch.status,
    directorySearch.stores,
    searching,
    trimmedQuery,
    xtraStores,
  ]);

  let phase: ShopsExploreListPhase = "ready";
  let failedResource: CustomerAccountResourceResult<unknown> | null = null;
  if (searching) {
    if (directorySearch.status === "loading") phase = "searching";
    else if (directorySearch.status === "error") phase = "searchError";
  } else if (
    isFailed(catalogResource.status) &&
    // /brand lists the browse: a failed brandCatalog (Top Brands' rate source)
    // is not its list failing while the live browse can still run.
    (config.listSource === "catalog" || !liveBackend)
  ) {
    phase = "error";
    failedResource = catalogResource;
  } else if (config.listSource === "browse" && liveBackend) {
    if (directoryBrowse.status === "loading") phase = "loading";
    else if (directoryBrowse.status === "error") {
      phase = "error";
      failedResource = {
        data: null,
        endpoint: "/offer",
        error: directoryBrowse.error,
        retry: directoryBrowse.retry,
        source: catalogResource.source,
        status: "error",
      };
    }
  } else if (catalogResource.status === "loading") {
    phase = "loading";
  }

  const categories = useMemo(
    () =>
      categoryResource.source === "backend" || categoryResource.source === "fixtures"
        ? resolveCategoryDirectoryCards(
            categoryResource.source,
            categoryResource.data,
            // A backend page never borrows the bundled category names.
            categoryResource.source === "backend"
              ? []
              : webShopDirectory.categories
                  .filter((name) => name !== "All")
                  .map((title) => ({ title, href: `/category/${encodeURIComponent(title)}` })),
          )
        : [],
    [categoryResource.data, categoryResource.source],
  );

  const topBrands = useMemo(
    () =>
      topBrandResource.source === "backend" || topBrandResource.source === "fixtures"
        ? resolveTopBrands(
            topBrandResource.source,
            topBrandResource.data,
            webTopBrandCards,
            catalogResource.data,
            region,
            apiBaseUrl,
            "mobile",
          )
        : [],
    [apiBaseUrl, catalogResource.data, region, topBrandResource.data, topBrandResource.source],
  );
  useEffect(() => {
    prefetchRemoteImages(topBrands.map((brand) => brand.logoUri));
  }, [topBrands]);

  const catalogPage =
    config.listSource === "catalog" && liveBackend && isOfferListResponse(catalogResource.data)
      ? catalogResource.data
      : null;
  const serverTotal = catalogPage ? catalogPage.total : null;
  const serverPageRows = catalogPage ? catalogPage.data.length : 0;

  const retrySearch = useCallback(() => {
    // Only the search on screen: every cached term would otherwise refetch too.
    void queryClient.refetchQueries({
      queryKey: ["directory-offer-search", trimmedQuery],
      type: "active",
    });
  }, [queryClient, trimmedQuery]);

  const refresh = useCallback(async () => {
    await Promise.allSettled([
      catalogResource.retry(),
      categoryResource.retry(),
      specificPageBanner.retry(),
      coupons.retry(),
      topBrandResource.retry(),
      xtraEnabled ? xtraResource.retry() : undefined,
      config.listSource === "browse" ? directoryBrowse.retry() : undefined,
    ]);
  }, [
    catalogResource,
    categoryResource,
    config.listSource,
    coupons,
    directoryBrowse,
    specificPageBanner,
    topBrandResource,
    xtraEnabled,
    xtraResource,
  ]);

  return {
    phase,
    failedResource,
    listStores,
    catalogStores,
    xtraStores,
    xtraEnabled,
    topBrands,
    categories,
    couponCounts: coupons.counts,
    promo: specificPageBanner.promo,
    bannerTarget: specificPageBanner.target,
    serverTotal,
    serverPageRows,
    liveBackend,
    retrySearch,
    refresh,
  };
}
