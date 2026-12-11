import { Heart as HeartIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { useCallback, useMemo, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { isDesignMixOn } from "@mobile/design/designMix";
import { SavedGuideScreen } from "@mobile/screens/guide/saved/SavedGuideScreen";
import { useSavedListView, type SavedListViewState } from "@mobile/screens/guide/saved/savedListView";
import { ShortcutCardGroup } from "@mobile/components/ShortcutCardGroup";
import { ListFilterBar } from "@mobile/components/ListFilterBar";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import { BrandCard } from "@mobile/components/BrandCard";
import { FavoriteBrandsHero } from "@mobile/components/FavoriteBrandsHero";
import { mapOffersToCatalogBrands } from "@mobile/api/catalogMapper";
import { isOfferListResponse } from "@mobile/api/catalogTypes";
import type { OfferListResponse } from "@mobile/api/catalogTypes";
import { useCopy } from "@mobile/i18n/useCopy";
import { useRegion } from "@mobile/i18n/LocaleProvider";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useAppChrome } from "@mobile/navigation/appChrome";
import {
  isFavoritesBottomNav,
  resolveBottomNavMarket,
} from "@mobile/navigation/bottomNavMarketItems";
import { useNavDensityPreference } from "@mobile/navigation/NavDensityProvider";
import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import {
  getScaledCompactBrandCardMetrics,
  mobileShellLayout,
  webFavoriteBrandsPage,
} from "@mobile/design/webDesignParity";
import {
  DirectoryVirtualizedGrid,
} from "@mobile/screens/discovery/directoryVirtualizedGrid";
import { getFavoriteBrandGridMetrics } from "@mobile/screens/favoriteBrandGrid";
import { type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";

// One row shape for both sources: the static fixture rows and the live catalog
// rows mapped from GET /offer (which add an optional logo URL + derived tint).
type FavoriteBrand = {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly cashback: string;
  readonly href: string;
  readonly showGrabCoupon?: boolean;
  readonly logo?: string;
  readonly tint?: string;
};

// The favorite fixture ships no per-brand color/logo (and webDesignParity.ts is parallel-owned), so the
// new-card visual uses a locally-derived brand tint + a brand monogram. The heart toggle manages a local
// saved set (two brands pre-saved) so the Favorites section + empty state are demonstrable.
const FAVORITE_BRAND_TINTS: Record<string, string> = {
  "brand-grocery-galaxy-1001": "#2E7D5B",
  "brand-pocket-pantry-1002": "#C2410C",
  "brand-orbit-airways-1003": "#1D4ED8",
  "brand-glow-theory-1005": "#7C3AED",
};
const FAVORITE_BRAND_FALLBACK_TINT = "#2E7D5B";

export function CustomerFavoriteBrandsScreen() {
  const { width } = useWindowDimensions();
  // Local design mix: รายการโปรด, layout A (owner, 2026-10-11), phone width only.
  const savedGuide = width < mobileShellLayout.desktopBreakpoint && isDesignMixOn("guideSaved");
  // The search and the guide's tab live here, above the switch: crossing the desktop line
  // unmounts the layout it leaves, and a fold, an unfold or a rotation must not lose them.
  const listView = useSavedListView();
  return savedGuide ? <SavedGuideScreen viewState={listView} /> : <CustomerFavoriteBrandsPage viewState={listView} />;
}

function CustomerFavoriteBrandsPage({ viewState }: { readonly viewState?: SavedListViewState }) {
  const styles = useThemedStyles(createFavoriteBrandsScreenStyles);
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const { favoriteBrands, favoriteIds } = useFavoriteBrands();
  const session = useMobileSessionSnapshot();
  const { region } = useRegion();
  const chrome = useAppChrome(
    resolveBottomNavMarket(
      typeof session?.market === "string" ? session.market : undefined,
      region,
    ),
  );
  const { override: densityOverride } = useNavDensityPreference();
  const favoritesOwnsBottomNavTab = isFavoritesBottomNav(
    chrome,
    densityOverride,
  );

  // Fixtures mode (default) renders the parity rows synchronously; backend mode
  // pulls the live public catalog (GET /offer) and maps it into the same row shape —
  // mirroring the web favorite page, which reads the same list.
  const catalogResource = useCustomerAccountResource<readonly FavoriteBrand[], OfferListResponse>({
    fixtureData: webFavoriteBrandsPage.recentBrands,
    resourceId: "catalog",
  });
  const brands: readonly FavoriteBrand[] = isOfferListResponse(catalogResource.data)
    ? mapOffersToCatalogBrands(catalogResource.data)
    : Array.isArray(catalogResource.data)
      ? catalogResource.data
      : webFavoriteBrandsPage.recentBrands;

  return (
    /*
     * The shared Profile sub-page layout — see ProfileSubPageFrame. It supplies the back
     * bar, the sheet and the edge-to-edge shell this page used to hand-roll, and with them
     * the locked 24/16 rhythm.
     *
     * This page was the last one still drawing its own: a back bar INSIDE a floating card,
     * its own gap 40 / paddingBottom 118, and a `minHeight: 980` standing in for the fill
     * the frame does properly. That is the drift the extraction exists to stop.
     */
    <ProfileSubPageFrame
      activeRouteId={favoritesOwnsBottomNavTab ? "favorite" : "profile"}
      title={tc(webFavoriteBrandsPage.title)}
    >
      {/* Desktop hides the back bar (the sidebar navigates there), so on a wide screen
          this heading is the only thing naming the page. */}
      {isDesktop ? (
        <Text style={styles.pageTitle}>{tc(webFavoriteBrandsPage.title)}</Text>
      ) : null}
      <FavoriteBrandsHero />
      {catalogResource.status !== "ready" ? (
        <CustomerAccountResourceState
          emptyBody={tc("No partner brands are available right now.")}
          emptyTitle={tc("Nothing to explore yet")}
          resource={catalogResource}
          resourceLabel="catalog"
        />
      ) : (
        <>
          {/* #1415 — the member's own saved list leads. This page is reached
              by tapping "Favorite Brands"; opening it on a suggestions grid
              buried the thing that was asked for below the fold, and the
              saved section is also where the empty state lives, so a member
              with nothing saved previously had to scroll to find out why. */}
          <FavoriteBrandsListPreview
            brands={brands}
            favoriteBrands={favoriteBrands}
            favoriteIds={favoriteIds}
            viewState={viewState}
          />
          <RecentlyVisitedBrandsGrid brands={brands} />
        </>
      )}
      <ShortcutCardGroup cards={["inviteFriends"]} />
    </ProfileSubPageFrame>
  );
}

function RecentlyVisitedBrandsGrid({ brands }: { brands: readonly FavoriteBrand[] }) {
  const styles = useThemedStyles(createFavoriteBrandsScreenStyles);
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{tc(webFavoriteBrandsPage.recentTitle)}</Text>
      <FavoriteBrandsVirtualizedGrid brands={brands} isDesktop={isDesktop} />
    </View>
  );
}

function FavoriteBrandsListPreview({
  brands,
  favoriteBrands,
  favoriteIds,
  viewState,
}: {
  brands: readonly FavoriteBrand[];
  favoriteBrands: readonly FavoriteBrand[] | null;
  favoriteIds: readonly string[];
  /** The screen's search, shared with the guide; left out, the list keeps its own. */
  viewState?: SavedListViewState;
}) {
  const styles = useThemedStyles(createFavoriteBrandsScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  /*
   * #1414 — prefer the server's own favorites list.
   *
   * This used to be only the `brands.filter(...)` below, where `brands` is the
   * `catalog` resource — `GET /offer?limit=4&page=1`. A saved brand rendered
   * only if it happened to sit in those four rows, so an admin-curated Top
   * Brand like Shopee never appeared and the member saw "No saved brands yet"
   * over a brand they had just hearted.
   *
   * The intersection survives as the FIXTURES path only: with no backend there
   * is nothing to ask, and the parity fixtures share ids with the demo rows.
   */
  const savedBrands =
    favoriteBrands ?? brands.filter((brand) => favoriteIds.includes(brand.id));

  /*
   * Founder call 2026-08-14: the box under this heading is a real control now.
   *
   * It used to be a `<Text>` inside a rounded `<View>` — it looked exactly like a search
   * field and accepted nothing. It is the shared `ListFilterBar` today, the same one the
   * claim list uses, so the shape cannot drift and the control cannot be a decoration on
   * one page and a control on the other.
   *
   * Filtering happens HERE, unlike the claim list, and correctly so: every saved brand is
   * already in memory and there is no pagination to disagree with. Nothing is hidden past
   * a page boundary, so there is no server round-trip to justify.
   *
   * The words are the screen's (viewState): one search at both widths, kept across the
   * desktop line.
   */
  const ownViewState = useSavedListView();
  const { view, setView } = viewState ?? ownViewState;
  const search = view.query;
  const setSearch = (next: string) => setView((current) => ({ ...current, query: next }));
  const query = search.trim().toLowerCase();
  const visibleBrands = query
    ? savedBrands.filter(
        (brand) =>
          brand.name.toLowerCase().includes(query) ||
          brand.category.toLowerCase().includes(query),
      )
    : savedBrands;
  /** The search emptied a list that had something in it — as opposed to nothing saved. */
  const filteredOut = savedBrands.length > 0 && visibleBrands.length === 0;

  return (
    <View style={styles.section}>
      <View style={styles.favoriteListHeader}>
        <Text style={styles.sectionTitle}>{tc(webFavoriteBrandsPage.favoritesTitle)}</Text>
        <ListFilterBar
          filters={[]}
          onSearchChange={setSearch}
          searchPlaceholder={tc(webFavoriteBrandsPage.searchPlaceholder)}
          searchValue={search}
        />
      </View>
      {visibleBrands.length === 0 ? (
        /* #1864 — the shared empty state, still split by WHY it is empty. A member
           who searched needs a different answer from one who has saved nothing:
           "No saved brands yet" would be a lie to someone with twelve saved brands
           and a typo, and it invites them to save what they already have.

           Keyed on `filteredOut`, NOT on the query alone. Found in the browser
           against an account with nothing saved: typing anything flipped this to
           "No brands match", which is true but useless — it hid the empty list and
           dropped the one line saying how to fill it. "No brands match" only
           answers a search that narrowed something — so only that answer carries
           the clear-search reset (the bar owns no filter state; the closure lives
           here with the state it clears).

           The heart badge is founder-approved artwork riding the `icon` prop —
           the variant's default inbox glyph must not replace it. */
        <CustomerRouteState
          action={
            filteredOut
              ? { label: tc("Clear search"), onPress: () => setSearch("") }
              : undefined
          }
          body={
            filteredOut
              ? tc("Try a different brand name.")
              : tc("Tap the heart on a brand to save it here for quick access.")
          }
          embedded
          icon={
            <View style={styles.favoritesEmptyHeart} testID="favorites-empty-heart">
              <HeartIcon color={colors.primaryDark} size={26} strokeWidth={2} />
            </View>
          }
          reason={filteredOut ? "no-results" : "zero"}
          title={filteredOut ? tc("No brands match") : tc("No saved brands yet")}
          variant="empty"
        />
      ) : (
        <FavoriteBrandsVirtualizedGrid brands={visibleBrands} isDesktop={isDesktop} />
      )}
    </View>
  );
}

function FavoriteBrandsVirtualizedGrid({
  brands,
  isDesktop,
}: {
  brands: readonly FavoriteBrand[];
  isDesktop: boolean;
}) {
  const { width } = useWindowDimensions();
  const [gridWidth, setGridWidth] = useState(0);
  const layoutWidth = gridWidth > 0 ? gridWidth : Math.max(320, width > 0 ? width - 48 : 360);
  const metrics = useMemo(
    () => getFavoriteBrandGridMetrics(layoutWidth, isDesktop),
    [isDesktop, layoutWidth]
  );
  // Favorites cards ARE the shared BrandCard (design alignment 2026-07-11,
  // final form): same scaled tile/typography as home + Quest grids, plus the
  // favorite-heart option. (Category chip dropped same day on founder review.)
  const scaledCard = getScaledCompactBrandCardMetrics(metrics.cardWidth);
  const cardHeight = scaledCard.cardHeight;
  const estimatedRowHeight = cardHeight;
  const renderBrandCard = useCallback(
    (brand: FavoriteBrand) => (
      <BrandCard
        brand={brand.name}
        brandDetailSourceSection="favorites"
        cardHeight={cardHeight}
        cardWidth={metrics.cardWidth}
        cashback={brand.cashback}
        href={brand.href}
        id={brand.id}
        logoUri={brand.logo}
        showFavoriteHeart
        size="S"
        tint={brand.tint ?? FAVORITE_BRAND_TINTS[brand.id] ?? FAVORITE_BRAND_FALLBACK_TINT}
      />
    ),
    [cardHeight, metrics.cardWidth]
  );

  if (brands.length === 0) {
    return (
      <View
        onLayout={(event) => setGridWidth(event.nativeEvent.layout.width)}
        style={{ width: "100%" }}
      />
    );
  }

  return (
    <View
      onLayout={(event) => setGridWidth(event.nativeEvent.layout.width)}
      style={{ width: "100%" }}
    >
      <DirectoryVirtualizedGrid
        cardWidth={metrics.cardWidth}
        columns={metrics.columns}
        estimatedRowHeight={estimatedRowHeight}
        gap={metrics.gap}
        items={brands}
        renderItemContent={renderBrandCard}
      />
    </View>
  );
}

function createFavoriteBrandsScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
  pageTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 34,
    fontWeight: "700",
    lineHeight: 40,
  },
  section: {
    gap: 16,
  },
  sectionTitle: sectionHeaderStyle(colors),
  brandGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 14,
  },
  brandGridDesktop: {
    gap: 18,
  },
  favoriteListHeader: {
    gap: 12,
  },
  // #1864 — the empty card/typography moved to the shared CustomerRouteState;
  // only the founder-approved heart badge stays local (it rides the `icon` prop).
  favoritesEmptyHeart: {
    alignItems: "center",
    backgroundColor: colors.primarySoft,
    borderRadius: 28,
    height: 56,
    justifyContent: "center",
    width: 56,
  },
});
}
