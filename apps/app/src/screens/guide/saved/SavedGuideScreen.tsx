import { useRouter } from "expo-router";
import { useMemo } from "react";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { useDirectoryOfferBrowse } from "@mobile/account/useDirectoryOfferBrowse";
import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import { useSavedItems } from "@mobile/account/useSavedItems";
import { mapOffersToCatalogBrands } from "@mobile/api/catalogMapper";
import { isOfferListResponse, type OfferListResponse } from "@mobile/api/catalogTypes";
import { getMobileEnv } from "@mobile/config/env";

import { webFavoriteBrandsPage } from "@mobile/design/webDesignParity";
import { usePullToRefresh } from "@mobile/hooks/usePullToRefresh";
import { useSuppressHostedBottomNav } from "@mobile/navigation/bottomNavHost";
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";
import type { ShopsGuideStore } from "@mobile/screens/guide/shops/ShopsGuide";
import { isSavedListLoading, resolveSavedBrands, type FavoriteBrandRow } from "@mobile/screens/v2/favorite/favoritesV2Model";
import { type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useGuide } from "@mobile/design/guide/useGuide";
import { goBackOr } from "@mobile/navigation/goBackOr";

import { SavedGuide } from "./SavedGuide";
import { filterSavedProducts, filterSavedStores, savedProducts, type SavedTab } from "./savedGuideModel";
import { useSavedListView, type SavedListViewState } from "./savedListView";

/**
 * A saved brand as the Explore Brands tile; its heart stays on today's brand favourites.
 * The caller passes its palette: this runs inside a useMemo, where a hook must not be called.
 */
function brandTile(g: GuidePalette, brand: FavoriteBrandRow): ShopsGuideStore {
  return {
    brand: brand.name,
    cashback: brand.cashback,
    expireInDays: brand.expireInDays ?? undefined,
    href: brand.href,
    id: brand.id,
    logoUri: brand.logo ?? "",
    showGrabCoupon: brand.showGrabCoupon ?? false,
    tint: brand.tint ?? g.surface,
  };
}

/**
 * /favorite in the design mix (owner, 2026-10-11): รายการโปรด, layout A. Brands are
 * today's saved brands (FavoriteBrandsProvider, as the v2 page reads them); shops and
 * products are the new saved lists; a saved product is its Discover card on its shop's
 * live rate. It has a back arrow, so the hosted bar stands down while it is in front.
 * The tab and the search are the screen's (viewState), kept across the desktop line;
 * left out, the page keeps its own.
 */
export function SavedGuideScreen({ viewState }: { readonly viewState?: SavedListViewState }) {
  const router = useRouter();
  const env = getMobileEnv();
  useSuppressHostedBottomNav(useScreenFocused());
  const ownViewState = useSavedListView();
  const { view, setView } = viewState ?? ownViewState;
  const { query, tab } = view;
  const setTab = (next: SavedTab) => setView((current) => ({ ...current, tab: next }));
  const setQuery = (next: string) => setView((current) => ({ ...current, query: next }));

  const { favoriteBrands, favoriteIds } = useFavoriteBrands();
  // Test data only: the saved brands are the catalog rows with saved ids (as the v2 page).
  const catalog = useCustomerAccountResource<readonly FavoriteBrandRow[], OfferListResponse>({
    fixtureData: webFavoriteBrandsPage.recentBrands,
    resourceId: "catalog",
  });
  const catalogBrands = useMemo<readonly FavoriteBrandRow[]>(
    () =>
      isOfferListResponse(catalog.data)
        ? mapOffersToCatalogBrands(catalog.data)
        : Array.isArray(catalog.data)
          ? catalog.data
          : webFavoriteBrandsPage.recentBrands,
    [catalog.data],
  );
  const brandsLoading = isSavedListLoading({ accountDataSource: env.accountDataSource, apiUrl: env.apiUrl, favoriteBrands });

  const shops = useSavedItems("shop");
  const products = useSavedItems("product");
  // Today's full shop list: a saved product's shop and rate, and a saved brand's rate (the
  // saved brands list carries no rate, so it read "0%").
  const liveShops = useDirectoryOfferBrowse(tab !== "shops");
  // The tile's fallback tint follows the theme, so the palette is a dependency.
  const g = useGuide();
  const brands = useMemo(() => {
    const liveRate = new Map((liveShops.stores ?? []).map((store) => [store.id, store.cashback]));
    return resolveSavedBrands({ catalogBrands, favoriteBrands, favoriteIds }).map((brand) => ({
      ...brandTile(g, brand),
      cashback: liveRate.get(brand.id) ?? brand.cashback,
    }));
  }, [catalogBrands, favoriteBrands, favoriteIds, g, liveShops.stores]);
  const productCards = useMemo(() => savedProducts(products.refs, liveShops.stores ?? []), [liveShops.stores, products.refs]);

  // The live list's state, once the tab's own list is in.
  const withLive = (own: "error" | "loading" | "ready") =>
    own !== "ready" ? own : liveShops.status === "idle" ? ("loading" as const) : liveShops.status;
  const status = tab === "brands" ? withLive(brandsLoading ? "loading" : "ready") : tab === "shops" ? shops.status : withLive(products.status);

  // Pull to refresh: every list this page draws, read again (the brand hearts are the
  // session's own FavoriteBrandsProvider state, kept in step by each tap, so they stay).
  const pull = usePullToRefresh(() =>
    Promise.all([catalog.retry(), shops.refresh(), products.refresh(), liveShops.refresh()]),
  );

  return (
    <SavedGuide
      brands={filterSavedStores(brands, query)}
      onBack={() => goBackOr(router, "/")}
      onQuery={setQuery}
      onRefresh={pull.onRefresh}
      onRetry={() => {
        if (tab === "shops") return shops.retry();
        if (tab === "products") products.retry();
        liveShops.retry();
      }}
      onTab={setTab}
      products={filterSavedProducts(productCards, query)}
      query={query}
      refreshing={pull.refreshing}
      shops={filterSavedStores(shops.stores, query)}
      status={status}
      tab={tab}
    />
  );
}
