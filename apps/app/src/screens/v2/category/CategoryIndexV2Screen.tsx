import { memo, useCallback, useMemo, useState } from "react";
import {
  FlatList,
  RefreshControl,
  StyleSheet,
  useWindowDimensions,
  View,
  type ListRenderItem,
} from "react-native";
import { Image } from "expo-image";
import { Link, useRouter } from "expo-router";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { trackCategorySelect } from "@mobile/analytics/events";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import type { CategoryDirectoryCard } from "@mobile/account/directoryCatalogResource";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { CategoryArt } from "@mobile/components/v2/categoryArt/CategoryArt";
import { getCategoryCardArtLayout } from "@mobile/components/v2/categoryArt/categoryArtLayout";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import {
  SearchPillV2,
  ShopsV2PinnedHeader,
  V2HeaderCircleButton,
} from "@mobile/components/v2/shops/SearchPillV2";
import {
  ShopListEmpty,
  ShopListResourceState,
  ShopSkeletonGroup,
} from "@mobile/components/v2/shops/ShopListStates";
import { categoryCountLabel } from "@mobile/components/v2/shops/shopListV2Model";
import { useSkeletonGate } from "@mobile/components/v2/shops/useSkeletonGate";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { getToastBottomClearance, webCategoryDirectory } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { useBottomNavHosted } from "@mobile/navigation/bottomNavHost";
import { Text } from "@mobile/theme/AppText";
import { getCategoryTone } from "@mobile/theme/categoryColors";
import { ChevronLeft } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  CATEGORY_INDEX_ROW_GAP,
  filterCategoryCards,
  getCategoryIndexGridMetrics,
  resolveCategoryListView,
  type CategoryIndexGridMetrics,
} from "./categoryV2Model";

/** One session entrance for the whole grid: tiles pop in the first time only. */
const TILE_ENTRANCE_KEY = "categories";
const HTTP_URL = /^https?:\/\//i;
/** The live list is short (~15): render it in one batch so the entrance is one wave. */
const FIRST_BATCH = 24;

/*
 * v2 /category (GoFood "Explore by cuisine", SEEN 346c5b1f / eef9bf65):
 * pinned header with a back circle and the inline "Find a category" filter,
 * "All categories" + the live count, then a 3-column grid of illustrated
 * category tiles (4 columns from 600dp, content capped at 640). The whole tile
 * is the link; the legacy eyebrow, CTA, pager and fixture photos are gone.
 *
 * Data: the same `categoryList` resource and resolveCategoryDirectoryCards the
 * legacy directory reads — but a live page never shows the fixture cards
 * while it loads or after it fails (resolveCategoryListView).
 */
export function CategoryIndexV2Screen() {
  const tc = useCopy();
  const router = useRouter();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const bottomNavHosted = useBottomNavHosted();
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const categoryResource = useCustomerAccountResource({
    fixtureData: webCategoryDirectory.cards,
    resourceId: "categoryList",
  });
  const view = useMemo(
    () =>
      resolveCategoryListView({
        source: categoryResource.source,
        status: categoryResource.status,
        data: categoryResource.data,
        fallback: webCategoryDirectory.cards,
      }),
    [categoryResource.data, categoryResource.source, categoryResource.status],
  );
  const matching = useMemo(
    () => filterCategoryCards(view.cards, query, tc),
    [query, tc, view.cards],
  );
  const showSkeleton = useSkeletonGate(view.kind === "loading");
  const metrics = getCategoryIndexGridMetrics(width);
  const searching = query.trim().length > 0;

  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [router]);
  const clearQuery = useCallback(() => setQuery(""), []);
  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void Promise.resolve(categoryResource.retry()).finally(() => setRefreshing(false));
  }, [categoryResource]);

  const renderTile = useCallback<ListRenderItem<CategoryDirectoryCard>>(
    ({ item, index }) => <CategoryIndexTile card={item} index={index} size={metrics.tileSize} />,
    [metrics.tileSize],
  );

  let emptyContent = null;
  if (view.kind === "loading") {
    emptyContent = showSkeleton ? <CategoryIndexSkeleton metrics={metrics} /> : null;
  } else if (view.kind === "error") {
    emptyContent = <ShopListResourceState resource={categoryResource} resourceLabel="catalog" />;
  } else if (searching) {
    emptyContent = (
      <ShopListEmpty
        actions={[
          {
            label: tc("Clear search"),
            onPress: clearQuery,
            testID: "category-index-v2-clear-search",
            variant: "primary",
          },
        ]}
        body={tc("Try another category name.")}
        testID="category-index-v2-empty"
        title={tc("No categories match that search.")}
      />
    );
  } else {
    // A live list with no category at all: say so, and offer the shop list.
    emptyContent = (
      <ShopListEmpty
        actions={[
          {
            label: tc("Browse shops"),
            onPress: () => router.dismissTo("/shops"),
            variant: "primary",
          },
        ]}
        testID="category-index-v2-empty"
        title={categoryCountLabel(0, tc)}
      />
    );
  }

  const countLabel =
    view.kind === "ready"
      ? categoryCountLabel(searching ? matching.length : view.cards.length, tc)
      : undefined;

  return (
    <View style={[styles.root, { backgroundColor: surfaces.page }]} testID="category-index-v2">
      <ShopsV2PinnedHeader
        leading={
          <V2HeaderCircleButton
            accessibilityLabel={tc("Back")}
            icon={ChevronLeft}
            onPress={goBack}
            testID="category-index-v2-back"
          />
        }
        testID="category-index-v2-header"
      >
        <SearchPillV2
          accessibilityLabel={tc("Find a category")}
          onChangeText={setQuery}
          onClear={clearQuery}
          placeholder={tc("Find a category")}
          testID="category-index-v2-search"
          value={query}
        />
      </ShopsV2PinnedHeader>
      <FlatList
        ItemSeparatorComponent={RowGap}
        ListEmptyComponent={emptyContent}
        ListHeaderComponent={
          <View style={styles.titleBlock}>
            <SectionHeaderV2
              subtitle={countLabel}
              testID="category-index-v2-title"
              title={tc("All categories")}
            />
          </View>
        }
        columnWrapperStyle={{ gap: metrics.columnGap }}
        contentContainerStyle={{
          paddingBottom: bottomNavHosted
            ? insets.bottom + v2Space.module
            : getToastBottomClearance(insets.bottom) + v2Space.module,
          paddingHorizontal: metrics.sideInset,
        }}
        data={view.kind === "ready" ? matching : []}
        initialNumToRender={FIRST_BATCH}
        key={`category-grid-${metrics.columns}`}
        keyExtractor={(card) => card.title}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        numColumns={metrics.columns}
        refreshControl={<RefreshControl onRefresh={onRefresh} refreshing={refreshing} />}
        renderItem={renderTile}
        showsVerticalScrollIndicator={false}
        style={styles.list}
        testID="category-index-v2-grid"
      />
      {bottomNavHosted ? null : <CustomerMobileBottomNav bottomInset={insets.bottom} />}
    </View>
  );
}

/*
 * Square tile (radius 16) on the category's pastel plate with its illustrated
 * art (getCategoryCardArtLayout, the directory geometry); label 15/22 700
 * left-aligned, two lines, 8dp below. An admin upload draws only when the card
 * data carries one (uploads are off in category chrome), with a hairline; a
 * failed upload falls back to the art. Pops in once per session; press 0.94.
 */
const CategoryIndexTile = memo(function CategoryIndexTile({
  card,
  index,
  size,
}: {
  readonly card: CategoryDirectoryCard;
  readonly index: number;
  readonly size: number;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const { style: entrance } = useSessionEntrance(TILE_ENTRANCE_KEY, index, "pop");
  const [failedImageUri, setFailedImageUri] = useState<string | null>(null);
  const imageUri =
    card.imageUri && HTTP_URL.test(card.imageUri) && card.imageUri !== failedImageUri
      ? card.imageUri
      : null;
  const art = getCategoryCardArtLayout(size, 1);
  const label = tc(card.title);
  // merchant_category_select on the Link, before navigation (CategoryDirectoryCard parity).
  const onSelect = useCallback(() => {
    trackCategorySelect(null, { categoryName: card.title, source: "category_directory" });
  }, [card.title]);
  const cellStyle = StyleSheet.flatten([styles.tileCell, { width: size }]);

  return (
    <Link asChild href={card.href as never} onPress={onSelect}>
      <SpringPressable
        accessibilityLabel={label}
        accessibilityRole="link"
        contentStyle={styles.tileContent}
        pressScale={motion.scale.tilePress}
        style={cellStyle}
        testID={`category-directory-card-${index}`}
      >
        <Animated.View
          style={[
            styles.tileFrame,
            { width: size, height: size },
            imageUri
              ? { backgroundColor: colors.card, borderColor: surfaces.borderSubtle, borderWidth: 1 }
              : { backgroundColor: getCategoryTone(colors, card.iconKey).plate },
            entrance,
          ]}
        >
          <View
            accessibilityElementsHidden
            aria-hidden
            importantForAccessibility="no-hide-descendants"
            style={styles.tileArtBox}
          >
            {imageUri ? (
              <Image
                accessible={false}
                cachePolicy="memory-disk"
                contentFit="cover"
                onError={() => setFailedImageUri(imageUri)}
                recyclingKey={imageUri}
                source={{ uri: imageUri }}
                style={styles.tileImage}
                testID={`category-index-v2-image-${index}`}
              />
            ) : (
              <View style={[styles.tileArt, { left: art.left, top: art.top }]}>
                <CategoryArt iconKey={card.iconKey} size={art.size} />
              </View>
            )}
          </View>
        </Animated.View>
        <Text numberOfLines={2} style={[styles.tileLabel, { color: colors.ink }]}>
          {label}
        </Text>
      </SpringPressable>
    </Link>
  );
});

/** Space between tile rows (VirtualizedList spacers make a container gap unsafe). */
function RowGap() {
  return <View style={styles.rowGap} />;
}

/** 3×3 (4×3 on tablets) shimmer squares with label bars — one progressbar. */
function CategoryIndexSkeleton({ metrics }: { readonly metrics: CategoryIndexGridMetrics }) {
  const tc = useCopy();
  return (
    <ShopSkeletonGroup
      accessibilityLabel={`${tc("Loading…")} ${tc("All categories")}`}
      testID="category-index-v2-loading"
    >
      <View style={[styles.skeletonGrid, { columnGap: metrics.columnGap, rowGap: metrics.rowGap }]}>
        {Array.from({ length: metrics.columns * 3 }, (_, index) => (
          <View key={index} style={[styles.skeletonCell, { width: metrics.tileSize }]}>
            <ShimmerBlock height={metrics.tileSize} radius={v2Shape.card} width={metrics.tileSize} />
            <ShimmerBlock height={15} width="70%" />
          </View>
        ))}
      </View>
    </ShopSkeletonGroup>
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
    paddingTop: v2Space.md,
    paddingBottom: v2Space.md,
  },
  tileCell: {
    alignItems: "stretch",
  },
  tileContent: {
    gap: v2Space.xs,
  },
  tileFrame: {
    borderRadius: v2Shape.card,
    overflow: "hidden",
  },
  tileArtBox: {
    ...StyleSheet.absoluteFill,
  },
  tileArt: {
    position: "absolute",
  },
  tileImage: {
    width: "100%",
    height: "100%",
    borderRadius: v2Shape.card,
  },
  tileLabel: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
    textAlign: "left",
  },
  rowGap: {
    height: CATEGORY_INDEX_ROW_GAP,
  },
  skeletonGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
  },
  skeletonCell: {
    gap: v2Space.xs,
  },
});
