import { useMemo, useState } from "react";
import { useRouter } from "expo-router";
import {
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Search as SearchIcon } from "@mobile/theme/icons";
import { Text, TextInput } from "@mobile/theme/AppText";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import {
  getFixtureBrandDirectoryResults,
  resolveCategoryDirectoryCards,
} from "@mobile/account/directoryCatalogResource";
import { useDirectoryOfferBrowse } from "@mobile/account/useDirectoryOfferBrowse";
import type { OfferListResponse } from "@mobile/api/catalogTypes";
import { isDesignMixOn } from "@mobile/design/designMix";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";
import { CategoriesGuide } from "@mobile/screens/guide/categories/CategoriesGuide";
import { categoryGuideRows, matchCategories } from "@mobile/screens/guide/categories/categoriesGuideModel";
import { CustomerDesktopFooter } from "@mobile/components/CustomerDesktopFooter";
import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { useBottomNavHosted, useSuppressHostedBottomNav } from "@mobile/navigation/bottomNavHost";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { usePullToRefresh } from "@mobile/hooks/usePullToRefresh";
import { useCopy } from "@mobile/i18n/useCopy";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { typography } from "@mobile/theme/tokens";

import { createDiscoveryScreenStyles } from "./customerDiscoveryStyles";
import { webSearchInputFocusReset } from "./directoryAssets";

import {
  getCategoryDirectoryCountLabel,
  getCategoryDirectoryGridMetrics,
  getDesktopShellOffset,
  getResponsiveHomeLayoutMetrics,
  mobileShellLayout,
  webCategoryDirectory,
} from "@mobile/design/webDesignParity";
import { goBackOr } from "@mobile/navigation/goBackOr";

import { CategoryDirectoryCard } from "./CategoryDirectoryCard";
import { CategoryDirectoryPagination } from "./CategoryDirectoryPagination";

export function CustomerCategoryDirectoryScreen() {
  const styles = useThemedStyles(createDiscoveryScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const homeLayout = getResponsiveHomeLayoutMetrics(width);
  // The (tabs) layout renders one dock outside the scene; only the stack
  // routes that reach this screen still render their own.
  const bottomNavHosted = useBottomNavHosted();
  const router = useRouter();
  const region = useCatalogCountry();
  // Local design mix: Categories, design B (owner, 2026-10-10). It has a back
  // arrow, so the hosted bar stands down while it is in front.
  const categoriesGuide = !homeLayout.isDesktop && isDesignMixOn("guideCategories");
  const screenFocused = useScreenFocused();
  useSuppressHostedBottomNav(categoriesGuide && screenFocused);
  // The rows' shop counts and logos come from the same shop list as All shops;
  // only the new page asks for it.
  const catalogResource = useCustomerAccountResource<OfferListResponse, OfferListResponse>({
    enabled: categoriesGuide,
    fixtureData: { data: [], limit: 80, page: 1, total: 0, totalPages: 0 },
    resourceId: "brandCatalog",
  });
  const liveShops = categoriesGuide && catalogResource.source === "backend";
  const directoryBrowse = useDirectoryOfferBrowse(liveShops);
  const desktopFooterHorizontalOffset = getDesktopShellOffset(width);
  const showBottomNav = !homeLayout.isDesktop && !bottomNavHosted;
  const [searchQuery, setSearchQuery] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const categoryResource = useCustomerAccountResource({
    fixtureData: webCategoryDirectory.cards,
    resourceId: "categoryList",
  });
  const allCategoryCards = useMemo(
    () =>
      resolveCategoryDirectoryCards(
        categoryResource.source,
        categoryResource.data,
        webCategoryDirectory.cards
      ),
    [categoryResource.source, categoryResource.data]
  );
  const matchingCategories = useMemo(() => {
    // The new page also matches the name the member sees (Thai); today's page is unchanged.
    if (categoriesGuide) return matchCategories(allCategoryCards, searchQuery, tc);
    const normalizedQuery = searchQuery.trim().toLowerCase();
    if (!normalizedQuery) {
      return [...allCategoryCards];
    }
    return allCategoryCards.filter((category) =>
      category.title.toLowerCase().includes(normalizedQuery)
    );
  }, [allCategoryCards, categoriesGuide, searchQuery, tc]);
  const pageSize = webCategoryDirectory.pagination.pageSize;
  const totalPages = Math.max(1, Math.ceil(matchingCategories.length / pageSize));
  const activePage = Math.min(currentPage, totalPages);
  const categories = matchingCategories.slice((activePage - 1) * pageSize, activePage * pageSize);
  const categoryPage = { cards: categories, page: activePage, totalPages };
  const gridMetrics = getCategoryDirectoryGridMetrics({
    contentWidth: homeLayout.contentWidth,
    viewportWidth: width,
  });
  const availableLabel = searchQuery.trim().length > 0
    ? getCategoryDirectoryCountLabel(matchingCategories.length)
    : categoryResource.source === "backend"
      ? getCategoryDirectoryCountLabel(allCategoryCards.length)
      : webCategoryDirectory.countLabel;
  const updateSearchQuery = (value: string) => {
    setSearchQuery(value);
    setCurrentPage(1);
  };
  // Pull to refresh: back to the first page, the categories and (on the picked page)
  // the shop list behind each row's count and logos read again; the spinner holds until they are in.
  const { onRefresh, refreshing } = usePullToRefresh(() => {
    setCurrentPage(1);
    return Promise.all([categoryResource.retry(), catalogResource.retry(), directoryBrowse.refresh()]);
  });

  if (categoriesGuide) {
    const stores = liveShops ? (directoryBrowse.stores ?? []) : getFixtureBrandDirectoryResults({ regionCode: region });
    return (
      <CategoriesGuide
        onBack={() => goBackOr(router, "/")}
        onPage={setCurrentPage}
        onQuery={updateSearchQuery}
        onRefresh={onRefresh}
        page={activePage}
        query={searchQuery}
        refreshing={refreshing}
        rows={categoryGuideRows(categories, stores)}
        totalPages={totalPages}
      />
    );
  }

  const categoryDirectoryContent = (
    <>
      <View
        style={[
          styles.categoryDirectoryHeader,
          homeLayout.isDesktop ? styles.categoryDirectoryHeaderDesktop : null,
        ]}
      >
        <View style={styles.categoryDirectoryTitleBlock}>
          <View style={styles.categoryDirectoryTitleRow}>
            <Text
              numberOfLines={1}
              style={[
                styles.categoryDirectoryTitle,
                homeLayout.isDesktop ? styles.categoryDirectoryTitleDesktop : null,
              ]}
            >
              {tc(webCategoryDirectory.title)}
            </Text>
            <Text
              accessibilityElementsHidden
              importantForAccessibility="no"
              style={styles.categoryDirectoryTitleIcon}
            >
              {webCategoryDirectory.titleIcon}
            </Text>
          </View>
          <Text numberOfLines={1} style={styles.categoryDirectoryCount}>{availableLabel}</Text>
        </View>

        <View
          style={[
            styles.categorySearchPanel,
            homeLayout.isDesktop ? styles.categorySearchPanelDesktop : null,
          ]}
        >
          <View style={styles.categorySearchBox}>
            <TextInput
              accessibilityLabel={tc(webCategoryDirectory.searchPlaceholder)}
              autoCapitalize="none"
              autoCorrect={false}
              inputMode="search"
              onChangeText={updateSearchQuery}
              placeholder={tc(webCategoryDirectory.searchPlaceholder)}
              placeholderTextColor={colors.placeholder}
              returnKeyType="search"
              style={[styles.categorySearchInput, webSearchInputFocusReset]}
              value={searchQuery}
            />
            <SearchIcon color={colors.muted} size={24} strokeWidth={typography.iconStrokeWidth} />
          </View>
        </View>
      </View>

      {categories.length > 0 ? (
        <View style={[styles.categoryDirectoryGrid, { gap: gridMetrics.gap }]}>
          {categories.map((category, index) => (
            <CategoryDirectoryCard
              cardWidth={gridMetrics.cardWidth}
              category={category}
              index={index}
              isDesktop={homeLayout.isDesktop}
              key={category.title}
            />
          ))}
        </View>
      ) : (
        <View style={styles.categoryDirectoryEmptyState}>
          <Text style={styles.categoryDirectoryEmptyTitle}>{tc(webCategoryDirectory.emptyTitle)}</Text>
          <Text style={styles.categoryDirectoryEmptyBody}>{tc(webCategoryDirectory.emptyBody)}</Text>
        </View>
      )}

      <CategoryDirectoryPagination
        activePage={categoryPage.page}
        onChangePage={setCurrentPage}
        totalPages={categoryPage.totalPages}
      />
    </>
  );

  if (homeLayout.isDesktop) {
    return (
      <View style={styles.viewport}>
        <View style={styles.desktopShellFrame}>
          <ScrollView
            contentContainerStyle={[
              styles.categoryDirectoryPage,
              styles.pageDesktopFullBleed,
            ]}
            showsVerticalScrollIndicator={false}
          >
            <View
              style={[
                styles.desktopContentCap,
                {
                  maxWidth: homeLayout.contentMaxWidth,
                  paddingHorizontal: homeLayout.contentHorizontalPadding,
                  paddingTop: Math.max(12, insets.top + 12),
                },
              ]}
            >
              {categoryDirectoryContent}
            </View>
            <View
              style={[
                styles.desktopFooterCap,
                styles.desktopFooter,
                { maxWidth: homeLayout.contentMaxWidth },
              ]}
            >
              <CustomerDesktopFooter
                horizontalPadding={desktopFooterHorizontalOffset}
                viewportWidth={width}
              />
            </View>
          </ScrollView>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.viewport}>
      <View style={[styles.phoneFrame, { maxWidth: homeLayout.contentMaxWidth }]}>
        <ScrollView
          {...bottomNavScrollProps}
          contentContainerStyle={[
            styles.categoryDirectoryPage,
            {
              paddingBottom: showBottomNav
                ? mobileShellLayout.bottomNavClearance + 24
                : mobileShellLayout.desktopBottomClearance,
              paddingHorizontal: homeLayout.contentHorizontalPadding,
              paddingTop: Math.max(12, insets.top + 12),
            },
          ]}
          refreshControl={
            <RefreshControl onRefresh={onRefresh} refreshing={refreshing} tintColor={colors.primaryDark} />
          }
          showsVerticalScrollIndicator={false}
        >
          {categoryDirectoryContent}
          <CustomerDesktopFooterSlot
            horizontalPadding={homeLayout.contentHorizontalPadding}
            style={styles.desktopFooter}
          />
        </ScrollView>

        {showBottomNav ? <CustomerMobileBottomNav bottomInset={insets.bottom} /> : null}
      </View>
    </View>
  );
}
