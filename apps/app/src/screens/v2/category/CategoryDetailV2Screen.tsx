import { useCallback, useMemo, useRef, useState } from "react";
import {
  FlatList,
  Platform,
  RefreshControl,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type ListRenderItem,
} from "react-native";
import { useRouter } from "expo-router";
import Animated, {
  runOnJS,
  useAnimatedReaction,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";

import { trackCategorySelect } from "@mobile/analytics/events";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import type { CategoryExploreStore } from "@mobile/account/directoryCatalogResource";
import { useCategoryOfferBrowse } from "@mobile/account/useCategoryOfferBrowse";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { resolveCategoryArtKey } from "@mobile/components/v2/categoryArt/categoryArtKey";
import { ShopRowV2 } from "@mobile/components/v2/shops/BrandCardV2";
import { FilterChip, FilterChipRail, SortChip } from "@mobile/components/v2/shops/FilterChip";
import { SearchPillV2 } from "@mobile/components/v2/shops/SearchPillV2";
import {
  ShopListEmpty,
  ShopListErrorCard,
  ShopRowSkeletons,
  ShopSkeletonGroup,
  type ShopListAction,
} from "@mobile/components/v2/shops/ShopListStates";
import {
  SHOP_FILTER_LABELS,
  SHOP_SORT_OPTIONS,
  availableShopFilters,
  couponCountFor,
  filterShops,
  pruneShopFilters,
  shopCountSummaryLabel,
  shopSortLabel,
  sortShops,
  type ShopFilterId,
  type ShopSortValue,
} from "@mobile/components/v2/shops/shopListV2Model";
import { SortSheet } from "@mobile/components/v2/shops/SortSheet";
import { usePublicCouponCounts } from "@mobile/components/v2/shops/usePublicCouponCounts";
import { useSkeletonGate } from "@mobile/components/v2/shops/useSkeletonGate";
import { getMobileEnv } from "@mobile/config/env";
import { getToastBottomClearance, webCategoryDirectory } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { useCopy } from "@mobile/i18n/useCopy";
import { useBottomNavHosted } from "@mobile/navigation/bottomNavHost";
import { Text } from "@mobile/theme/AppText";
import { ChevronDown, ChevronLeft, Search } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { CategoryBand, CategoryBandArt, CategoryCollapsingBar } from "./CategoryDetailHeader";
import { CategorySwitchSheet } from "./CategorySwitchSheet";
import {
  categoryDetailHref,
  categoryRailTop,
  decodeCategoryParam,
  filterStoresByQuery,
  findCategoryCard,
  getCategoryHeaderMetrics,
  resolveCategoryDetailEmptyKind,
  resolveCategoryListView,
  resolveCategoryShopCount,
  resolveCategoryStoresView,
} from "./categoryV2Model";

const AnimatedStoreList = Animated.createAnimatedComponent(FlatList<CategoryExploreStore>);

/*
 * v2 /category/[name] (GoFood cuisine page, SEEN c2705c57 / 63e2fecb): a
 * collapsing band header drawn from the category's tone and art, the title
 * with the live shop count, a chip rail that pins under the collapsed bar
 * (sort, real filters, category switcher) and ShopRowV2 rows with hearts.
 *
 * Data exactly as legacy: useCategoryOfferBrowse → resolveCategoryExploreStores
 * (API order, up to 80). While that loads the page shows skeleton rows — never
 * the demo rows the legacy page flashes. Coupon tags come from the shared
 * publicCoupons resource (usePublicCouponCounts). Nothing is invented: no
 * rating, ETA, price or "popular" claim exists for a shop.
 */
export function CategoryDetailV2Screen({ categoryName }: { readonly categoryName?: string }) {
  const category = decodeCategoryParam(categoryName);
  // A category switch replaces the route; keying resets sort, filters and search too.
  return <CategoryDetailV2Body category={category} key={category} />;
}

function CategoryDetailV2Body({ category }: { readonly category: string }) {
  const tc = useCopy();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const region = useCatalogCountry();
  const bottomNavHosted = useBottomNavHosted();
  const { isAuthed, ready: authReady } = useAuthGuardSession();
  const metrics = getCategoryHeaderMetrics(insets.top);

  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [sort, setSort] = useState<ShopSortValue>("all");
  const [filters, setFilters] = useState<readonly ShopFilterId[]>([]);
  const [sortOpen, setSortOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [stuck, setStuck] = useState(false);
  // The chip rail renders in flow until its slot has been measured, then moves
  // to a UI-thread overlay that pins under the collapsed bar (same position at
  // rest, so the hand-over is invisible). No layout pass → it simply stays in flow.
  const [railOffset, setRailOffset] = useState<number | null>(null);
  const [railHeight, setRailHeight] = useState<number | null>(null);

  /* ------------------------------------------------------------------ data */

  const liveBackend = getMobileEnv().accountDataSource === "backend";
  // #438 — category-scoped `/offer?category=` browse (not home brandCatalog page 1).
  const categoryBrowse = useCategoryOfferBrowse(category, liveBackend);
  const storesView = useMemo(
    () =>
      resolveCategoryStoresView({
        liveBackend,
        browseStatus: categoryBrowse.status,
        browseData: categoryBrowse.data,
        category,
        regionCode: region,
      }),
    [category, categoryBrowse.data, categoryBrowse.status, liveBackend, region],
  );
  const coupons = usePublicCouponCounts();
  const categoryResource = useCustomerAccountResource({
    fixtureData: webCategoryDirectory.cards,
    resourceId: "categoryList",
  });
  const listView = useMemo(
    () =>
      resolveCategoryListView({
        source: categoryResource.source,
        status: categoryResource.status,
        data: categoryResource.data,
        fallback: webCategoryDirectory.cards,
      }),
    [categoryResource.data, categoryResource.source, categoryResource.status],
  );
  const card = findCategoryCard(listView.cards, category);
  const iconKey = card?.iconKey ?? resolveCategoryArtKey({ name: category });

  const baseStores = storesView.stores;
  const available = useMemo(
    () => availableShopFilters(baseStores, coupons.counts),
    [baseStores, coupons.counts],
  );
  const activeFilters = useMemo(() => pruneShopFilters(filters, available), [available, filters]);
  const visibleStores = useMemo(
    () =>
      sortShops(
        filterShops(filterStoresByQuery(baseStores, query), {
          counts: coupons.counts,
          filters: activeFilters,
        }),
        sort,
      ),
    [activeFilters, baseStores, coupons.counts, query, sort],
  );
  const showSkeleton = useSkeletonGate(storesView.kind === "loading");
  // A skeleton that appeared holds its minimum even when the rows land sooner.
  const settling = storesView.kind === "loading" || showSkeleton;
  const ready = storesView.kind === "ready" && !settling;
  const emptyKind = ready
    ? resolveCategoryDetailEmptyKind({
        baseCount: baseStores.length,
        visibleCount: visibleStores.length,
        query,
        filters: activeFilters,
      })
    : null;
  const showRail = ready && baseStores.length > 0;
  const switchable = listView.kind === "ready" && listView.cards.length > 1;

  const title = category ? tc(category) : tc("Category");
  const countSummary =
    ready && baseStores.length > 0
      ? resolveCategoryShopCount({
          browseData: categoryBrowse.data,
          liveBackend,
          loadedCount: baseStores.length,
        })
      : null;
  const countLabel = countSummary ? shopCountSummaryLabel(countSummary, tc) : undefined;
  const searchLabel = tc("Search within {category}", { category: title });

  /* ---------------------------------------------------------------- scroll */

  const listRef = useRef<FlatList<CategoryExploreStore>>(null);
  const scrollY = useSharedValue(0);
  const railY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
  });
  // The rail hairline flips on the JS side only when the pin state changes.
  useAnimatedReaction(
    () => railY.value > 0 && scrollY.value >= railY.value - metrics.barHeight,
    (next, previous) => {
      if (next !== previous) runOnJS(setStuck)(next);
    },
    [metrics.barHeight],
  );
  const railStyle = useAnimatedStyle(
    () => ({
      transform: [
        { translateY: categoryRailTop(railY.value, scrollY.value, metrics.barHeight) },
      ],
    }),
    Platform.OS === "web" ? [metrics.barHeight, railOffset] : undefined,
  );
  const onRailSlotLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const { height, y } = event.nativeEvent.layout;
      const measuredHeight = Math.round(height);
      if (measuredHeight <= 0) return;
      const nextY = Math.round(y);
      railY.value = nextY;
      setRailHeight((current) => current ?? measuredHeight);
      setRailOffset((current) => (current === nextY ? current : nextY));
    },
    [railY],
  );
  const railPinned = railOffset !== null && railHeight !== null;

  /* --------------------------------------------------------------- actions */

  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/category");
  }, [router]);
  const browseAllCategories = useCallback(() => router.dismissTo("/category"), [router]);
  const clearQuery = useCallback(() => setQuery(""), []);
  const clearFilters = useCallback(() => setFilters([]), []);
  const toggleSearch = useCallback(() => {
    // Closing the field also drops its query, so no hidden filter lingers.
    if (searchOpen) setQuery("");
    setSearchOpen(!searchOpen);
    // The field opens under the title: bring it into view when scrolled away.
    listRef.current?.scrollToOffset({ animated: !reducedMotion, offset: 0 });
  }, [reducedMotion, searchOpen]);
  const toggleFilter = useCallback((filter: ShopFilterId) => {
    setFilters((current) =>
      current.includes(filter) ? current.filter((entry) => entry !== filter) : [...current, filter],
    );
  }, []);
  const switchCategory = useCallback(
    (next: string) => {
      setSwitchOpen(false);
      trackCategorySelect(null, { categoryName: next, source: "category_switcher" });
      router.replace(categoryDetailHref(next) as never);
    },
    [router],
  );
  const refetchBrowse = useCallback(
    () => queryClient.refetchQueries({ queryKey: ["category-offer-browse", category.trim()] }),
    [category, queryClient],
  );
  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void Promise.allSettled([
      refetchBrowse(),
      Promise.resolve(coupons.retry()),
      Promise.resolve(categoryResource.retry()),
    ]).finally(() => setRefreshing(false));
  }, [categoryResource, coupons, refetchBrowse]);

  /* ------------------------------------------------------------------ rows */

  const showHearts = authReady && isAuthed;
  const renderRow = useCallback<ListRenderItem<CategoryExploreStore>>(
    ({ item }) => (
      <ShopRowV2
        couponCount={couponCountFor(item, coupons.counts)}
        showFavoriteHeart={showHearts}
        sourceSection="explore"
        store={item}
      />
    ),
    [coupons.counts, showHearts],
  );

  let emptyContent = null;
  if (settling) {
    emptyContent = showSkeleton ? (
      <ShopSkeletonGroup testID="category-detail-v2-loading">
        <ShopRowSkeletons count={6} />
      </ShopSkeletonGroup>
    ) : null;
  } else if (storesView.kind === "error") {
    emptyContent = (
      <ShopListErrorCard
        message={tc("Could not load catalog. Please try again.")}
        onRetry={() => void refetchBrowse()}
        testID="category-detail-v2-error"
      />
    );
  } else if (emptyKind === "search") {
    const actions: ShopListAction[] = [
      { label: tc("Clear search"), onPress: clearQuery, variant: "primary" },
    ];
    if (activeFilters.length > 0) {
      actions.push({ label: tc("Clear filters"), onPress: clearFilters, variant: "secondary" });
    }
    emptyContent = (
      <ShopListEmpty
        actions={actions}
        body={tc("Try another brand or clear the search field.")}
        testID="category-detail-v2-empty"
        title={tc("No stores match that search.")}
      />
    );
  } else if (emptyKind === "filters") {
    emptyContent = (
      <ShopListEmpty
        actions={[{ label: tc("Clear filters"), onPress: clearFilters, variant: "primary" }]}
        testID="category-detail-v2-empty"
        title={tc("No shops match those filters.")}
      />
    );
  } else if (emptyKind === "category") {
    // Unknown category, or a live category with no shop in this market.
    emptyContent = (
      <ShopListEmpty
        actions={[
          {
            label: tc("Browse all categories"),
            onPress: browseAllCategories,
            testID: "category-detail-v2-browse-all",
            variant: "primary",
          },
        ]}
        testID="category-detail-v2-empty"
        title={tc("No shops match")}
      />
    );
  }

  const railContent = (
    <FilterChipRail stuck={stuck} testID="category-detail-v2-filters">
      <SortChip
        label={shopSortLabel(sort, tc)}
        onPress={() => setSortOpen(true)}
        testID="category-detail-v2-sort-chip"
      />
      {available.map((filter) => (
        <FilterChip
          key={filter}
          label={tc(SHOP_FILTER_LABELS[filter])}
          onPress={() => toggleFilter(filter)}
          selected={activeFilters.includes(filter)}
          testID={`category-detail-v2-filter-${filter}`}
        />
      ))}
      {switchable ? (
        <FilterChip
          accessibilityLabel={`${tc("Category")}: ${title}`}
          haptic={false}
          label={tc("Category")}
          onPress={() => setSwitchOpen(true)}
          testID="category-detail-v2-category-chip"
          trailing={<ChevronDown color={colors.ink} size={14} weight="bold" />}
        />
      ) : null}
    </FilterChipRail>
  );

  const header = (
    <View>
      <CategoryBand
        iconKey={iconKey}
        metrics={metrics}
        reducedMotion={reducedMotion}
        scrollY={scrollY}
      />
      <View style={styles.titleBlock}>
        <Text
          accessibilityRole="header"
          numberOfLines={2}
          style={[styles.title, { color: surfaces.inkStrong }]}
          testID="category-detail-v2-title"
        >
          {title}
        </Text>
        {countLabel ? (
          <Text
            numberOfLines={1}
            style={[styles.subtitle, { color: colors.muted }]}
            testID="category-detail-v2-count"
          >
            {countLabel}
          </Text>
        ) : null}
        {searchOpen ? (
          <View style={styles.searchBox}>
            <SearchPillV2
              accessibilityLabel={searchLabel}
              autoFocus
              onChangeText={setQuery}
              onClear={clearQuery}
              placeholder={searchLabel}
              testID="category-detail-v2-search"
              value={query}
            />
          </View>
        ) : null}
      </View>
      {showRail ? (
        <View
          onLayout={onRailSlotLayout}
          style={railPinned ? { height: railHeight } : null}
          testID="category-detail-v2-rail-slot"
        >
          {railPinned ? null : railContent}
        </View>
      ) : null}
      <CategoryBandArt
        category={category}
        iconKey={iconKey}
        metrics={metrics}
        reducedMotion={reducedMotion}
      />
    </View>
  );

  return (
    <View style={[styles.root, { backgroundColor: surfaces.page }]} testID="category-detail-v2">
      {/* The bar and the pinned rail come BEFORE the list in the tree so a
          screen reader meets header → filters → rows; position absolute and
          zIndex (bar 3 > rail 2) keep them drawn over the list. */}
      <CategoryCollapsingBar
        backIcon={ChevronLeft}
        backLabel={tc("Back")}
        insetTop={insets.top}
        metrics={metrics}
        onBack={goBack}
        onToggleSearch={toggleSearch}
        reducedMotion={reducedMotion}
        scrollY={scrollY}
        searchIcon={Search}
        searchLabel={searchLabel}
        searchOpen={searchOpen}
        subtitle={countLabel}
        title={title}
      />
      {showRail && railPinned ? (
        <Animated.View style={[styles.railOverlay, railStyle]}>{railContent}</Animated.View>
      ) : null}
      <AnimatedStoreList
        ListEmptyComponent={emptyContent}
        ListHeaderComponent={header}
        contentContainerStyle={{
          paddingBottom: bottomNavHosted
            ? insets.bottom + v2Space.module
            : getToastBottomClearance(insets.bottom) + v2Space.module,
        }}
        data={ready ? visibleStores : []}
        keyExtractor={(store, index) => store.id ?? store.href ?? `${store.brand}-${index}`}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        ref={listRef}
        refreshControl={<RefreshControl onRefresh={onRefresh} refreshing={refreshing} />}
        renderItem={renderRow}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        style={styles.list}
        testID="category-detail-v2-list"
      />
      <SortSheet
        onClose={() => setSortOpen(false)}
        onSelect={setSort}
        options={SHOP_SORT_OPTIONS.map((option) => ({
          value: option.value,
          label: tc(option.label),
        }))}
        testID="category-detail-v2-sort-sheet"
        value={sort}
        visible={sortOpen}
      />
      {switchable ? (
        <CategorySwitchSheet
          cards={listView.cards}
          current={category}
          onClose={() => setSwitchOpen(false)}
          onSelect={switchCategory}
          testID="category-detail-v2-switch-sheet"
          visible={switchOpen}
        />
      ) : null}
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
  titleBlock: {
    gap: v2Space.xxs,
    paddingTop: v2Space.md,
    paddingBottom: v2Space.sm,
    paddingHorizontal: v2Space.gutter,
  },
  title: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
  },
  searchBox: {
    marginTop: v2Space.sm,
  },
  railOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 2,
  },
});
