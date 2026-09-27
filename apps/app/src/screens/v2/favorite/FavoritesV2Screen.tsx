import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  useAnimatedScrollHandler,
  useSharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import type { CustomerAccountResourceResult } from "@mobile/account/customerAccountResource";
import { mapOffersToCatalogBrands } from "@mobile/api/catalogMapper";
import { isOfferListResponse, type OfferListResponse } from "@mobile/api/catalogTypes";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { ShortcutCardGroup } from "@mobile/components/ShortcutCardGroup";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { ShopRowV2, ShopShelfRail } from "@mobile/components/v2/shops/BrandCardV2";
import { SearchPillV2 } from "@mobile/components/v2/shops/SearchPillV2";
import {
  ShopListEmpty,
  ShopRevealView,
  ShopRowSkeletons,
  ShopShelfSkeletons,
  ShopSkeletonGroup,
} from "@mobile/components/v2/shops/ShopListStates";
import {
  couponCountFor,
  savedCountLabel,
  type CouponCounts,
} from "@mobile/components/v2/shops/shopListV2Model";
import { usePublicCouponCounts } from "@mobile/components/v2/shops/usePublicCouponCounts";
import { useSkeletonGate } from "@mobile/components/v2/shops/useSkeletonGate";
import { getMobileEnv } from "@mobile/config/env";
import { mobileShellLayout, webFavoriteBrandsPage } from "@mobile/design/webDesignParity";
import { useRegion } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { useAppChrome } from "@mobile/navigation/appChrome";
import { useBottomNavHosted } from "@mobile/navigation/bottomNavHost";
import {
  isFavoritesBottomNav,
  resolveBottomNavMarket,
} from "@mobile/navigation/bottomNavMarketItems";
import { useNavDensityPreference } from "@mobile/navigation/NavDensityProvider";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { FavoritesV2Band } from "./FavoritesV2Band";
import { FavoritesV2EmptyState, FAVORITES_V2_BROWSE_HREF } from "./FavoritesV2States";
import {
  FAVORITES_V2_BACK_FALLBACK,
  FAVORITES_V2_CARD_OVERLAP,
  FAVORITES_V2_CONTENT_MAX_WIDTH,
  favoriteOfferIdFor,
  favoritesV2BandHeight,
  filterSavedBrands,
  isSavedListLoading,
  resolveSavedBrands,
  resolveSavedListState,
  toFavoriteShopStore,
  type FavoriteBrandRow,
} from "./favoritesV2Model";
import { savedRowExiting, savedRowLayout, useFavoritesCardRise } from "./favoritesV2Motion";

/*
 * /favorite on the v2 shell (GoFood "My favorites", SEEN fe2da9f5): a
 * favorite-hue doodle band, an overlapping title card with the member's real
 * saved count, a live search over the saved list, ShopRowV2 rows with a filled
 * heart (tap → the row leaves), "Brands to explore" (the legacy grid's data:
 * GET /offer?limit=4 — not visit history, so it never claims a visit), and
 * the invite shortcut card.
 *
 * Product truth: rows come from the server favorites list (#1414) or, in
 * fixtures mode, the catalog intersection; rates only via the kit
 * (resolveListRate); coupon chips only from the public coupons feed. No
 * collections, dishes, ratings or ETAs — GoGoCash has none.
 */
export function FavoritesV2Screen() {
  const tc = useCopy();
  const router = useRouter();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const bottomNavHosted = useBottomNavHosted();
  const { favoriteBrands, favoriteIds } = useFavoriteBrands();
  const env = getMobileEnv();

  // Same tab-lighting rule as the legacy screen (favoritesOwnsBottomNavTab).
  // The v2 bar maps both "favorite" and "profile" to no selected tab.
  const session = useMobileSessionSnapshot();
  const { region } = useRegion();
  const chrome = useAppChrome(
    resolveBottomNavMarket(
      typeof session?.market === "string" ? session.market : undefined,
      region,
    ),
  );
  const { override: densityOverride } = useNavDensityPreference();
  const favoritesOwnsBottomNavTab = isFavoritesBottomNav(chrome, densityOverride);

  // The legacy "catalog" resource, unchanged: GET /offer?limit=4 in backend
  // mode, the parity rows in fixtures mode. Same query key → shared cache.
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
  const { counts: couponCounts } = usePublicCouponCounts();

  const serverList = favoriteBrands !== null;
  const catalogReady = catalog.status === "ready";
  const savedLoading =
    isSavedListLoading({
      favoriteBrands,
      accountDataSource: env.accountDataSource,
      apiUrl: env.apiUrl,
    }) ||
    (!serverList && catalog.status === "loading");
  // Fixtures path only: the saved list IS the catalog intersection, so a
  // catalog that failed leaves nothing truthful to show but its state.
  const savedBlocked = !serverList && !savedLoading && !catalogReady;

  const savedBrands = useMemo(
    () => resolveSavedBrands({ favoriteBrands, catalogBrands, favoriteIds }),
    [catalogBrands, favoriteBrands, favoriteIds],
  );
  const [query, setQuery] = useState("");
  const visibleBrands = useMemo(
    () => filterSavedBrands(savedBrands, query, tc),
    [query, savedBrands, tc],
  );
  const listState = resolveSavedListState({
    loading: savedLoading,
    savedCount: savedBrands.length,
    visibleCount: visibleBrands.length,
  });
  const showSkeleton = useSkeletonGate(listState === "loading");
  // The list cross-fades in only when it replaces a skeleton the member saw.
  const [skeletonShown, setSkeletonShown] = useState(false);
  useEffect(() => {
    if (showSkeleton) setSkeletonShown(true);
  }, [showSkeleton]);
  const contentReady = !savedBlocked && !showSkeleton && listState !== "loading";

  const scrollY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
  });

  const onBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace(FAVORITES_V2_BACK_FALLBACK as never);
    }
  }, [router]);

  const title = tc(webFavoriteBrandsPage.title);
  const showBottomNav = !bottomNavHosted && width < mobileShellLayout.desktopBreakpoint;
  const bandHeight = favoritesV2BandHeight(insets.top);

  return (
    <View style={[styles.screen, { backgroundColor: surfaces.page }]} testID="favorites-v2-screen">
      <Animated.ScrollView
        contentContainerStyle={{
          paddingBottom: showBottomNav
            ? mobileShellLayout.bottomNavClearance + 18
            : insets.bottom + v2Space.module,
        }}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        testID="favorites-v2-scroll"
      >
        <FavoritesV2Band
          backLabel={`${tc("Back")}: ${title}`}
          height={bandHeight}
          insetTop={insets.top}
          onBack={onBack}
          scrollY={scrollY}
          width={width}
        />
        <View style={[styles.column, { marginTop: -FAVORITES_V2_CARD_OVERLAP }]}>
          <FavoritesTitleCard
            countLabel={
              contentReady && savedBrands.length > 0
                ? savedCountLabel(savedBrands.length, tc)
                : null
            }
            title={title}
          />

          {contentReady && (savedBrands.length > 0 || query.length > 0) ? (
            <View style={styles.search}>
              <SearchPillV2
                accessibilityLabel={tc(webFavoriteBrandsPage.searchPlaceholder)}
                onChangeText={setQuery}
                onClear={() => setQuery("")}
                placeholder={tc(webFavoriteBrandsPage.searchPlaceholder)}
                testID="favorites-v2-search"
                value={query}
              />
            </View>
          ) : null}

          <View style={styles.savedSlot}>
            {savedBlocked ? (
              <View style={styles.gutter}>
                <CatalogState resource={catalog} />
              </View>
            ) : showSkeleton ? (
              <ShopSkeletonGroup testID="favorites-v2-loading">
                <ShopRowSkeletons count={3} />
              </ShopSkeletonGroup>
            ) : listState === "loading" ? null : (
              <ShopRevealView animate={skeletonShown}>
                {listState === "empty" ? (
                  <FavoritesV2EmptyState />
                ) : listState === "noMatch" ? (
                  <ShopListEmpty
                    actions={[
                      {
                        label: tc("Clear search"),
                        onPress: () => setQuery(""),
                        variant: "secondary",
                        testID: "favorites-v2-clear-search",
                      },
                    ]}
                    body={tc("Try a different brand name.")}
                    testID="favorites-v2-no-match"
                    title={tc("No brands match")}
                  />
                ) : (
                  <SavedList brands={visibleBrands} couponCounts={couponCounts} />
                )}
              </ShopRevealView>
            )}
          </View>

          {savedBlocked ? null : (
            <FavoritesExploreSection
              brands={catalogBrands}
              catalog={catalog}
              couponCounts={couponCounts}
            />
          )}

          <View style={[styles.gutter, styles.shortcuts]}>
            <ShortcutCardGroup cards={["inviteFriends"]} />
          </View>
        </View>
      </Animated.ScrollView>
      {showBottomNav ? (
        <CustomerMobileBottomNav
          activeRouteId={favoritesOwnsBottomNavTab ? "favorite" : "profile"}
          bottomInset={insets.bottom}
        />
      ) : null}
    </View>
  );
}

/* ------------------------------------------------------------ title card */

/*
 * White card over the band's bottom 24dp (radius 16; card shadow in light, a
 * hairline in dark via SurfaceCard). The count is the saved list's own length
 * — it drops the moment a heart is un-tapped, and it is absent while the list
 * is loading rather than guessed.
 */
function FavoritesTitleCard({
  title,
  countLabel,
}: {
  readonly title: string;
  readonly countLabel: string | null;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const rise = useFavoritesCardRise();
  return (
    <Animated.View style={[styles.gutter, rise]}>
      <SurfaceCard style={styles.titleCard} testID="favorites-v2-title-card">
        <Text
          accessibilityRole="header"
          numberOfLines={2}
          style={[styles.title, { color: surfaces.inkStrong }]}
        >
          {title}
        </Text>
        {countLabel ? (
          <Text style={[styles.count, { color: colors.muted }]} testID="favorites-v2-count">
            {countLabel}
          </Text>
        ) : null}
      </SurfaceCard>
    </Animated.View>
  );
}

/* ------------------------------------------------------------ saved list */

function SavedList({
  brands,
  couponCounts,
}: {
  readonly brands: readonly FavoriteBrandRow[];
  readonly couponCounts: CouponCounts;
}) {
  const exiting = useMemo(savedRowExiting, []);
  const layout = useMemo(savedRowLayout, []);
  return (
    <View testID="favorites-v2-list">
      {/* No divider between rows: each ShopRowV2 already draws its own dashed
          hairline, and a second rule made every row read as two. */}
      {brands.map((brand) => {
        const store = toFavoriteShopStore(brand);
        return (
          <Animated.View exiting={exiting} key={favoriteOfferIdFor(brand)} layout={layout}>
            <ShopRowV2
              couponCount={couponCountFor(store, couponCounts)}
              favoriteSourceSection="favorites"
              showFavoriteHeart
              sourceSection="favorites"
              store={store}
            />
          </Animated.View>
        );
      })}
    </View>
  );
}

/* -------------------------------------------------------- brands to explore */

/*
 * "Brands to explore" (D4): the legacy grid's rows as a shelf. The data is the
 * first page of the public catalog, so the heading makes no visit or
 * popularity claim. See all opens the full shop list.
 */
function FavoritesExploreSection({
  brands,
  catalog,
  couponCounts,
}: {
  readonly brands: readonly FavoriteBrandRow[];
  readonly catalog: CustomerAccountResourceResult<unknown>;
  readonly couponCounts: CouponCounts;
}) {
  const tc = useCopy();
  const openLink = useOpenCustomerV2Link();
  const loading = catalog.status === "loading";
  const showSkeleton = useSkeletonGate(loading);
  const stores = useMemo(() => brands.map(toFavoriteShopStore), [brands]);

  if (showSkeleton) {
    return (
      <ShopSkeletonGroup style={styles.section} testID="favorites-v2-explore-loading">
        <ShopShelfSkeletons count={3} />
      </ShopSkeletonGroup>
    );
  }
  if (loading) return null;
  if (catalog.status !== "ready") {
    return (
      <View style={[styles.section, styles.gutter]}>
        <CatalogState resource={catalog} />
      </View>
    );
  }
  if (stores.length === 0) return null;
  const heading = tc("Brands to explore");
  return (
    <View style={styles.section} testID="favorites-v2-explore">
      <View style={styles.gutter}>
        <SectionHeaderV2
          actionLabel={tc("See all")}
          onAction={() => openLink(FAVORITES_V2_BROWSE_HREF)}
          title={heading}
        />
      </View>
      <ShopShelfRail
        accessibilityLabel={heading}
        couponCounts={couponCounts}
        sourceSection="favorites"
        stores={stores}
        testID="favorites-v2-explore-rail"
      />
    </View>
  );
}

/** Catalog not ready: the shared account-resource state with the legacy copy. */
function CatalogState({ resource }: { readonly resource: CustomerAccountResourceResult<unknown> }) {
  const tc = useCopy();
  return (
    <CustomerAccountResourceState
      embedded
      emptyBody={tc("No partner brands are available right now.")}
      emptyTitle={tc("Nothing to explore yet")}
      resource={resource}
      resourceLabel="catalog"
    />
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  column: {
    width: "100%",
    maxWidth: FAVORITES_V2_CONTENT_MAX_WIDTH,
    alignSelf: "center",
  },
  gutter: {
    paddingHorizontal: v2Space.gutter,
  },
  titleCard: {
    padding: v2Space.md,
    gap: v2Space.xxs,
  },
  title: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
  },
  count: {
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ["tabular-nums"],
  },
  search: {
    paddingHorizontal: v2Space.gutter,
    marginTop: v2Space.sm,
  },
  savedSlot: {
    marginTop: v2Space.xs,
  },
  section: {
    marginTop: v2Space.module,
    gap: v2Space.sm,
  },
  shortcuts: {
    marginTop: v2Space.module,
  },
});
