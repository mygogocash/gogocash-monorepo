import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type ListRenderItem,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { usePathname, useRouter } from "expo-router";
import { NavigationContext } from "expo-router/react-navigation";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { BackToTopPill } from "@mobile/components/v2/shops/BackToTopPill";
import { ShopRowV2, shopRowV2HeightFor } from "@mobile/components/v2/shops/BrandCardV2";
import {
  FilterChip,
  FilterChipRail,
  RemovableFilterChip,
  SortChip,
} from "@mobile/components/v2/shops/FilterChip";
import {
  SearchPillV2,
  ShopsV2PinnedHeader,
  V2HeaderCircleButton,
} from "@mobile/components/v2/shops/SearchPillV2";
import {
  ShopListEmpty,
  ShopListErrorCard,
  ShopRowSkeletons,
  ShopSkeletonGroup,
  type ShopListAction,
} from "@mobile/components/v2/shops/ShopListStates";
import {
  availableShopFilters,
  couponCountFor,
  filterShops,
  pruneShopFilters,
  SHOP_FILTER_LABELS,
  SHOP_SORT_OPTIONS,
  shopCountSummaryLabel,
  shopSortLabel,
  shouldShowBackToTop,
  sortShops,
  type ShopFilterId,
  type ShopSortValue,
} from "@mobile/components/v2/shops/shopListV2Model";
import { SortSheet } from "@mobile/components/v2/shops/SortSheet";
import { useSkeletonGate } from "@mobile/components/v2/shops/useSkeletonGate";
import { isWebMcpEnabled } from "@mobile/config/featureFlags";
import { webProductDiscovery } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { useBottomNavHosted } from "@mobile/navigation/bottomNavHost";
import { resolveCustomerV2NavigationAction } from "@mobile/navigation/customerV2Navigation";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";
import { Text } from "@mobile/theme/AppText";
import { ChevronLeft, Heart } from "@mobile/theme/icons";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";
import { directoryStoreToCatalogShop } from "@mobile/webmcp/catalog";
import { getWebMcpSession, useWebMcpSnapshot } from "@mobile/webmcp/session";

import { ShopsExploreListHeader, type ShopsExploreShelf } from "./ShopsExploreListHeader";
import {
  availableMinRates,
  buildExploreItemLayouts,
  pruneMinRate,
  resolveShopCount,
  shelfItems,
  SHOPS_EXPLORE_ROUTES,
  SHOPS_FILTER_RAIL_HEIGHT,
  shopsExploreBottomSpacer,
  shopsWithCoupons,
  topBrandShelfStores,
  webMcpCategoryFilter,
  webMcpSortToShopSort,
  type ShopsExploreRouteId,
} from "./shopsExploreV2Model";
import { useShopsExploreData } from "./useShopsExploreData";

/*
 * v2 shop explore (GoFood Explore) for /shops, /discover and /brand.
 *
 * Top to bottom: a pinned header (back circle, the inline search pill, a
 * saved-brands heart for members), the CMS banner, "Shop by category"
 * circles, the real shelves (Top brands, Shops with coupons, Xtra cashback),
 * "All shops" with its count, a sticky chip rail (Sort sheet + real filters)
 * and the list of ShopRowV2 rows with "Show more".
 *
 * Product truth: rows show the catalog's own rate (never "0%"), tags only for
 * real coupons / expiry / Xtra, shelves only with 3+ real shops, and no
 * product, price, discount, rating or popularity anywhere — /discover
 * included (Decision D1-A).
 */

type ExploreItem =
  | { readonly kind: "rail"; readonly key: "rail" }
  | { readonly kind: "row"; readonly key: string; readonly store: BrandDirectoryStore };

const RAIL_ITEM: ExploreItem = { kind: "rail", key: "rail" };
const TERMS_ROUTE = "/terms-of-service";

/*
 * Focus without a router hook: outside a navigator (render tests, previews)
 * the screen counts as focused, the same rule ShimmerBlock uses.
 */
function useScreenFocused(): boolean {
  const navigation = useContext(NavigationContext);
  const [focused, setFocused] = useState(() => navigation?.isFocused() ?? true);
  useEffect(() => {
    if (!navigation) return;
    const offFocus = navigation.addListener("focus", () => setFocused(true));
    const offBlur = navigation.addListener("blur", () => setFocused(false));
    return () => {
      offFocus();
      offBlur();
    };
  }, [navigation]);
  return focused;
}

/*
 * Rows never animate in one by one (spec: no per-row entrances). A filter,
 * sort or search swaps the rows in place; the chip's own pop is the cue.
 */
export function ShopsExploreV2Screen({ routeId }: { readonly routeId: ShopsExploreRouteId }) {
  const config = SHOPS_EXPLORE_ROUTES[routeId];
  const tc = useCopy();
  const router = useRouter();
  const pathname = usePathname();
  const openLink = useOpenCustomerV2Link();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const bottomNavHosted = useBottomNavHosted();
  const auth = useAuthGuardSession();
  const signedIn = auth.ready && auth.isAuthed;
  const webmcp = useWebMcpSnapshot();
  const focused = useScreenFocused();
  // WebMCP drives the one shop directory (/shops), and only while it is on screen.
  const webMcpSurface = routeId === "shops" && focused;

  const [query, setQuery] = useState("");
  const [webMcpCategory, setWebMcpCategory] = useState<string | null>(null);
  const [sort, setSort] = useState<ShopSortValue>("all");
  const [activeFilters, setActiveFilters] = useState<ShopFilterId[]>([]);
  const [minRate, setMinRate] = useState(0);
  const [sortOpen, setSortOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [headerHeight, setHeaderHeight] = useState(0);
  const [railStuck, setRailStuck] = useState(false);
  const [showTop, setShowTop] = useState(false);
  const listRef = useRef<FlatList<ExploreItem>>(null);
  const headerHeightRef = useRef(0);
  const viewportRef = useRef(0);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const data = useShopsExploreData(config, { query, category: webMcpCategory });
  const { couponCounts } = data;
  const trimmedQuery = query.trim();
  const browsing = trimmedQuery.length === 0;

  /* ------------------------------------------------------------ filters */

  const availableFilters = useMemo(
    () => availableShopFilters(data.listStores, couponCounts, { xtraEnabled: data.xtraEnabled }),
    [couponCounts, data.listStores, data.xtraEnabled],
  );
  const filters = useMemo(
    () => pruneShopFilters(activeFilters, availableFilters),
    [activeFilters, availableFilters],
  );
  const minRates = useMemo(
    () => (config.minRateFilters ? availableMinRates(data.listStores) : []),
    [config.minRateFilters, data.listStores],
  );
  const effectiveMinRate = pruneMinRate(minRate, minRates);
  const results = useMemo(
    () =>
      sortShops(
        filterShops(data.listStores, {
          counts: couponCounts,
          filters,
          minRate: effectiveMinRate > 0 ? effectiveMinRate : undefined,
        }),
        sort,
      ),
    [couponCounts, data.listStores, effectiveMinRate, filters, sort],
  );
  const narrowed =
    trimmedQuery.length > 0 ||
    webMcpCategory !== null ||
    filters.length > 0 ||
    effectiveMinRate > 0;
  const shopCount = resolveShopCount({
    extraRows: data.xtraStores.length,
    narrowed,
    resultCount: results.length,
    serverPageRows: data.serverPageRows,
    serverTotal: data.serverTotal,
  });

  // One key per list definition: paging resets when it changes.
  const listKey = [trimmedQuery, webMcpCategory ?? "", filters.join(","), effectiveMinRate, sort].join(
    "·",
  );
  const [paging, setPaging] = useState({ key: listKey, pages: 1 });
  const pages = paging.key === listKey ? paging.pages : 1;
  const visible = results.slice(0, pages * config.pageSize);

  // WebMCP: agents read what the member sees and can drive query/category/sort.
  useEffect(() => {
    if (!isWebMcpEnabled() || !webMcpSurface) return;
    getWebMcpSession().setLocalShops(results.map(directoryStoreToCatalogShop));
  }, [results, webMcpSurface]);
  // Each agent command applies once: a refocus must not replay an old one over
  // what the member has typed since.
  const appliedFilterEpoch = useRef(0);
  useEffect(() => {
    if (!isWebMcpEnabled() || !webMcpSurface) return;
    if (webmcp.filterEpoch === 0 || webmcp.filterEpoch === appliedFilterEpoch.current) return;
    appliedFilterEpoch.current = webmcp.filterEpoch;
    setQuery(webmcp.filter.query ?? "");
    setWebMcpCategory(webMcpCategoryFilter(webmcp.filter.category));
    const mapped = webMcpSortToShopSort(webmcp.filter.sort);
    if (mapped) setSort(mapped);
  }, [webMcpSurface, webmcp.filter, webmcp.filterEpoch]);

  const toggleFilter = useCallback((filter: ShopFilterId) => {
    setActiveFilters((current) =>
      current.includes(filter) ? current.filter((id) => id !== filter) : [...current, filter],
    );
  }, []);
  const clearFilters = useCallback(() => {
    setActiveFilters([]);
    setMinRate(0);
    setWebMcpCategory(null);
  }, []);

  /* ------------------------------------------------------------ shelves */

  const scrollToList = useCallback(() => {
    listRef.current?.scrollToOffset({
      animated: !reducedMotion,
      offset: headerHeightRef.current,
    });
  }, [reducedMotion]);

  const shelves = useMemo((): ShopsExploreShelf[] => {
    const next: ShopsExploreShelf[] = [];
    const topBrands = shelfItems(topBrandShelfStores(data.topBrands));
    if (topBrands.length > 0) {
      next.push({
        id: "top-brands",
        sourceSection: "explore",
        stores: topBrands,
        title: tc("Top brands"),
      });
    }
    const withCoupons = shelfItems(
      shopsWithCoupons(
        data.catalogStores.filter((store) => store.isXtra !== true),
        couponCounts,
      ),
    );
    if (withCoupons.length > 0) {
      next.push({
        actionLabel: tc("See all"),
        id: "coupons",
        onAction: () =>
          router[resolveCustomerV2NavigationAction(pathname, "/coupons")]("/coupons" as never),
        sourceSection: "explore",
        stores: withCoupons,
        title: tc("Shops with coupons"),
      });
    }
    const xtra = data.xtraEnabled ? shelfItems(data.xtraStores) : [];
    if (xtra.length > 0) {
      next.push({
        actionLabel: tc("See all"),
        id: "xtra",
        onAction: () => {
          setActiveFilters(["xtra"]);
          scrollToList();
        },
        sourceSection: "xtra",
        stores: xtra,
        title: tc("Xtra cashback"),
      });
    }
    return next;
  }, [
    couponCounts,
    data.catalogStores,
    data.topBrands,
    data.xtraEnabled,
    data.xtraStores,
    pathname,
    router,
    scrollToList,
    tc,
  ]);

  /* -------------------------------------------------------------- states */

  const showSkeleton = useSkeletonGate(data.phase === "loading");
  const skeletonShown = useRef(false);
  if (showSkeleton) skeletonShown.current = true;
  // A skeleton that appeared holds its minimum even when the data lands sooner.
  const loading = data.phase === "loading" || showSkeleton;
  const showSearchSkeleton = useSkeletonGate(data.phase === "searching");
  const listReady = !loading && data.phase !== "error";
  // A count only for a settled list: never "0 shops" while loading, searching or failed.
  const countLabel = !loading && data.phase === "ready" ? shopCountSummaryLabel(shopCount, tc) : null;

  const items = useMemo((): ExploreItem[] => {
    if (!listReady) return [];
    return [
      RAIL_ITEM,
      ...visible.map((store) => ({ kind: "row" as const, key: store.id || store.brand, store })),
    ];
  }, [listReady, visible]);
  const layouts = useMemo(
    () =>
      buildExploreItemLayouts(
        items.map((item) =>
          item.kind === "rail"
            ? SHOPS_FILTER_RAIL_HEIGHT
            : shopRowV2HeightFor(item.store, couponCountFor(item.store, couponCounts)),
        ),
        headerHeight,
      ),
    [couponCounts, headerHeight, items],
  );
  const getItemLayout = useCallback(
    (_: ArrayLike<ExploreItem> | null | undefined, index: number) => ({
      index,
      length: layouts[index]?.length ?? 0,
      offset: layouts[index]?.offset ?? headerHeight,
    }),
    [headerHeight, layouts],
  );

  /* -------------------------------------------------------------- scroll */

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    bottomNavScrollProps.onScroll(event);
    const y = event.nativeEvent.contentOffset.y;
    const header = headerHeightRef.current;
    setRailStuck(header > 0 && y >= header - 1);
    setShowTop(shouldShowBackToTop(y, viewportRef.current));
  }, []);
  const onHeaderLayout = useCallback((event: LayoutChangeEvent) => {
    const height = Math.round(event.nativeEvent.layout.height);
    headerHeightRef.current = height;
    setHeaderHeight(height);
  }, []);
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await data.refresh();
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  }, [data]);

  /* ----------------------------------------------------------- rendering */

  const renderItem: ListRenderItem<ExploreItem> = ({ item }) => {
    if (item.kind === "rail") {
      return (
        <FilterChipRail stuck={railStuck}>
          <SortChip label={shopSortLabel(sort, tc)} onPress={() => setSortOpen(true)} />
          {webMcpCategory ? (
            <RemovableFilterChip
              label={tc("Category: {name}", { name: tc(webMcpCategory) })}
              onRemove={() => setWebMcpCategory(null)}
              testID="shops-v2-filter-category"
            />
          ) : null}
          {availableFilters.map((filter) => (
            <FilterChip
              key={filter}
              label={tc(SHOP_FILTER_LABELS[filter])}
              onPress={() => toggleFilter(filter)}
              selected={filters.includes(filter)}
              testID={`shops-v2-filter-${filter}`}
            />
          ))}
          {minRates.map((option) => {
            const label = tc(option.label);
            return (
              <FilterChip
                accessibilityLabel={`${tc("Cashback Rate")}: ${label}`}
                key={option.value}
                label={label}
                onPress={() => setMinRate(option.value)}
                selected={effectiveMinRate === option.value}
                testID={`shops-v2-min-rate-${option.value}`}
              />
            );
          })}
        </FilterChipRail>
      );
    }
    const store = item.store;
    return (
      <ShopRowV2
        couponCount={couponCountFor(store, couponCounts)}
        // Xtra rows ("xtra-…" ids) are not catalog offers, so they cannot be saved.
        showFavoriteHeart={signedIn && store.isXtra !== true}
        sourceSection={store.isXtra ? "xtra" : "explore"}
        store={store}
      />
    );
  };

  const emptyActions: ShopListAction[] = [];
  let emptyTitle = tc("No shops match");
  let emptyBody: string | undefined;
  if (data.listStores.length === 0 && trimmedQuery) {
    emptyTitle = tc("No matches found");
    emptyBody = tc("Try another search or category.");
    emptyActions.push({
      label: tc("Clear search"),
      onPress: () => setQuery(""),
      testID: "shops-v2-clear-search",
      variant: "primary",
    });
  } else if (narrowed) {
    emptyActions.push({
      label: tc("Clear filters"),
      onPress: clearFilters,
      testID: "shops-v2-clear-filters",
      variant: "primary",
    });
  }

  const footer = (
    <View style={styles.footer}>
      {data.phase === "searching" && showSearchSkeleton ? (
        <ShopSkeletonGroup>
          <ShopRowSkeletons count={4} />
        </ShopSkeletonGroup>
      ) : null}
      {data.phase === "searchError" ? (
        <ShopListErrorCard
          message={tc("Search is temporarily unavailable. Try again in a moment.")}
          onRetry={data.retrySearch}
        />
      ) : null}
      {data.phase === "ready" && results.length === 0 ? (
        <ShopListEmpty actions={emptyActions} body={emptyBody} title={emptyTitle} />
      ) : null}
      {data.phase === "ready" && visible.length < results.length ? (
        <SpringPressable
          accessibilityLabel={tc("Show more")}
          accessibilityRole="button"
          contentStyle={styles.showMore}
          onPress={() => setPaging({ key: listKey, pages: pages + 1 })}
          testID="shops-v2-show-more"
        >
          {/* accentSoft, not primaryDark: primaryDark on the page is under 3:1. */}
          <Text style={[styles.showMoreText, { color: colors.accentSoft }]}>{tc("Show more")}</Text>
        </SpringPressable>
      ) : null}
      {config.termsFootnote && !loading ? (
        <View style={styles.terms} testID="shops-v2-terms">
          <Text style={[styles.termsText, { color: colors.muted }]}>
            {tc(webProductDiscovery.termsBody)}
          </Text>
          <Pressable
            accessibilityRole="link"
            hitSlop={8}
            onPress={() => openLink(TERMS_ROUTE)}
            style={styles.termsLink}
          >
            <Text style={[styles.termsLinkText, { color: colors.accentSoft }]}>
              {tc(webProductDiscovery.termsLabel)}
            </Text>
          </Pressable>
        </View>
      ) : null}
      <View style={{ height: shopsExploreBottomSpacer(insets.bottom, true) }} />
    </View>
  );

  const favoriteHue = getServiceTone(colors, "favorite").fg;

  // The list header (banner, shelves, categories) is memoized so scroll-driven
  // state (sticky rail, back-to-top pill) and typing do not re-render it.
  const onOpenCategories = useCallback(() => openLink("/category"), [openLink]);
  const failedResource = data.phase === "error" ? data.failedResource : null;
  const revealAnimated = skeletonShown.current;
  const listHeader = useMemo(
    () => (
      <ShopsExploreListHeader
        bannerTarget={data.bannerTarget}
        browsing={browsing}
        categories={data.categories}
        config={config}
        countLabel={countLabel}
        couponCounts={couponCounts}
        failedResource={failedResource}
        loading={loading}
        onLayout={onHeaderLayout}
        onOpenCategories={onOpenCategories}
        promo={data.promo}
        revealAnimated={revealAnimated}
        showSkeleton={showSkeleton}
        shelves={shelves}
      />
    ),
    [
      browsing,
      config,
      countLabel,
      couponCounts,
      data.bannerTarget,
      data.categories,
      data.promo,
      failedResource,
      loading,
      onHeaderLayout,
      onOpenCategories,
      revealAnimated,
      shelves,
      showSkeleton,
    ],
  );

  return (
    <View
      style={[styles.root, { backgroundColor: surfaces.page }]}
      testID={`shops-explore-v2-${routeId}`}
    >
      <ShopsV2PinnedHeader
        leading={
          <V2HeaderCircleButton
            accessibilityLabel={tc("Back")}
            icon={ChevronLeft}
            onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
            testID="shops-v2-back"
          />
        }
        trailing={
          signedIn ? (
            <V2HeaderCircleButton
              accessibilityLabel={tc("Favorite Brands")}
              accessibilityRole="link"
              icon={Heart}
              iconColor={favoriteHue}
              onPress={() => router.push("/favorite")}
              testID="shops-v2-favorites"
            />
          ) : null
        }
      >
        <SearchPillV2
          accessibilityLabel={tc(config.searchLabel)}
          onChangeText={setQuery}
          onClear={() => setQuery("")}
          placeholder={tc(config.searchPlaceholder)}
          testID="shops-v2-search"
          value={query}
        />
      </ShopsV2PinnedHeader>
      <FlatList
        ListFooterComponent={footer}
        ListHeaderComponent={listHeader}
        data={items}
        extraData={`${railStuck}|${signedIn}|${filters.join(",")}|${effectiveMinRate}|${sort}|${webMcpCategory ?? ""}`}
        getItemLayout={getItemLayout}
        initialNumToRender={12}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        keyExtractor={(item) => item.key}
        onLayout={(event) => {
          viewportRef.current = event.nativeEvent.layout.height;
        }}
        onScroll={onScroll}
        ref={listRef}
        refreshControl={
          <RefreshControl
            onRefresh={() => void onRefresh()}
            refreshing={refreshing}
            tintColor={colors.primaryDark}
          />
        }
        renderItem={renderItem}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        stickyHeaderIndices={listReady ? [1] : undefined}
        style={styles.list}
        testID="shops-v2-list"
      />
      <SortSheet
        onClose={() => setSortOpen(false)}
        onSelect={setSort}
        options={SHOP_SORT_OPTIONS.map((option) => ({ label: tc(option.label), value: option.value }))}
        value={sort}
        visible={sortOpen}
      />
      <BackToTopPill
        bottomOffset={shopsExploreBottomSpacer(insets.bottom, true) - v2Space.md}
        onScrollToTop={({ animated }) => listRef.current?.scrollToOffset({ animated, offset: 0 })}
        visible={showTop}
      />
      {bottomNavHosted ? null : <CustomerMobileBottomNav bottomInset={insets.bottom} />}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  list: {
    flex: 1,
  },
  footer: {
    paddingTop: v2Space.xs,
  },
  showMore: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    marginHorizontal: v2Space.gutter,
  },
  showMoreText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
  terms: {
    gap: v2Space.xxs,
    paddingHorizontal: v2Space.gutter,
    paddingTop: v2Space.md,
  },
  termsText: {
    fontSize: 13,
    lineHeight: 18,
  },
  termsLink: {
    alignSelf: "flex-start",
    minHeight: 44,
    justifyContent: "center",
  },
  termsLinkText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
});
