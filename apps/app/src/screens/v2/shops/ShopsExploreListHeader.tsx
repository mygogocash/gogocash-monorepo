import type { ReactNode } from "react";
import { StyleSheet, View, type LayoutChangeEvent } from "react-native";
import Animated from "react-native-reanimated";

import type { CustomerAccountResourceResult } from "@mobile/account/customerAccountResource";
import type { CategoryDirectoryCard } from "@mobile/account/directoryCatalogResource";
import type { SpecificPageBannerTarget } from "@mobile/account/specificPageBannerResource";
import { trackCategorySelect } from "@mobile/analytics/events";
import { ShopShelfRail } from "@mobile/components/v2/shops/BrandCardV2";
import { CategoryCircleRail } from "@mobile/components/v2/shops/CategoryCircle";
import {
  ShopListLoadingState,
  ShopListResourceState,
  ShopRevealView,
} from "@mobile/components/v2/shops/ShopListStates";
import type { ShopListStore } from "@mobile/components/v2/shops/shopListV2Model";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useCopy } from "@mobile/i18n/useCopy";
import type { DirectoryPromo } from "@mobile/screens/discovery/discoveryTypes";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { ShopsExplorePromoBanner } from "./ShopsExplorePromoBanner";
import {
  CATEGORY_RAIL_MIN_ITEMS,
  exploreRouteTitle,
  type ShopsExploreRouteConfig,
} from "./shopsExploreV2Model";

/*
 * Everything above the sticky filter rail: the optional page title, the CMS
 * banner, "Shop by category", the real shelves, and the "All shops" heading
 * with its count. While the first catalog answer is outstanding the whole
 * block is the kit skeleton (5 circles, 2 shelves, 6 rows); content then
 * fades in through ShopRevealView.
 */

function ExploreSection({
  entranceKey,
  index,
  children,
  testID,
}: {
  readonly entranceKey: string;
  readonly index: number;
  readonly children: ReactNode;
  readonly testID?: string;
}) {
  const { style } = useSessionEntrance(entranceKey, index, "rise");
  return (
    <Animated.View style={[styles.section, style]} testID={testID}>
      {children}
    </Animated.View>
  );
}

export type ShopsExploreShelf = {
  readonly id: "top-brands" | "coupons" | "xtra";
  readonly title: string;
  readonly stores: readonly ShopListStore[];
  readonly sourceSection: "explore" | "xtra";
  readonly actionLabel?: string;
  readonly onAction?: () => void;
};

export function ShopsExploreListHeader({
  config,
  loading,
  showSkeleton,
  revealAnimated,
  browsing,
  promo,
  bannerTarget,
  categories,
  onOpenCategories,
  shelves,
  couponCounts,
  countLabel,
  failedResource,
  onLayout,
}: {
  readonly config: ShopsExploreRouteConfig;
  /** First catalog answer outstanding. */
  readonly loading: boolean;
  /** useSkeletonGate: nothing for the first 150ms, then the skeleton. */
  readonly showSkeleton: boolean;
  /** A skeleton was shown, so the content cross-fades in. */
  readonly revealAnimated: boolean;
  /** No search query: the discovery sections show. */
  readonly browsing: boolean;
  readonly promo: DirectoryPromo | null;
  readonly bannerTarget: SpecificPageBannerTarget;
  readonly categories: readonly CategoryDirectoryCard[];
  readonly onOpenCategories: () => void;
  readonly shelves: readonly ShopsExploreShelf[];
  readonly couponCounts: ReadonlyMap<string, number>;
  /** "{n} shops" / "Showing {loaded} of {total} shops" for a settled list; null otherwise. */
  readonly countLabel: string | null;
  readonly failedResource: CustomerAccountResourceResult<unknown> | null;
  readonly onLayout: (event: LayoutChangeEvent) => void;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const entrance = `shops:${config.routeId}`;
  const showCategories = browsing && categories.length >= CATEGORY_RAIL_MIN_ITEMS;
  const title = exploreRouteTitle(config.routeId, tc);

  return (
    <View onLayout={onLayout} style={styles.root} testID="shops-v2-list-header">
      {title ? (
        <View style={styles.titleBlock}>
          <Text accessibilityRole="header" style={[styles.title, { color: surfaces.inkStrong }]}>
            {title}
          </Text>
          {config.subtitle ? (
            <Text style={[styles.subtitle, { color: colors.muted }]}>{tc(config.subtitle)}</Text>
          ) : null}
        </View>
      ) : null}
      {loading ? (
        showSkeleton ? (
          <ShopListLoadingState />
        ) : null
      ) : (
        <ShopRevealView animate={revealAnimated} style={styles.stack}>
          {browsing && promo ? (
            <ShopsExplorePromoBanner pageTarget={bannerTarget} promo={promo} />
          ) : null}
          {showCategories ? (
            <ExploreSection entranceKey={`${entrance}:categories`} index={0} testID="shops-v2-categories">
              <View style={styles.gutter}>
                <SectionHeaderV2
                  actionLabel={tc("See all")}
                  onAction={onOpenCategories}
                  title={tc("Shop by category")}
                />
              </View>
              <CategoryCircleRail
                accessibilityLabel={tc("Shop by category")}
                entranceKey={`${entrance}:circles`}
                items={categories.map((card) => ({
                  id: card.title,
                  label: tc(card.title),
                  iconKey: card.iconKey,
                  imageUri: card.imageUri,
                  href: card.href,
                  onPress: () =>
                    trackCategorySelect(null, {
                      categoryName: card.title,
                      source: config.analyticsSource,
                    }),
                  testID: `shops-v2-category-${card.title}`,
                }))}
              />
            </ExploreSection>
          ) : null}
          {browsing
            ? shelves.map((shelf, index) => (
                <ExploreSection
                  entranceKey={`${entrance}:shelf:${shelf.id}`}
                  index={index + 1}
                  key={shelf.id}
                  testID={`shops-v2-shelf-${shelf.id}`}
                >
                  <View style={styles.gutter}>
                    <SectionHeaderV2
                      actionLabel={shelf.actionLabel}
                      onAction={shelf.onAction}
                      title={shelf.title}
                    />
                  </View>
                  <ShopShelfRail
                    accessibilityLabel={shelf.title}
                    couponCounts={couponCounts}
                    sourceSection={shelf.sourceSection}
                    stores={shelf.stores}
                  />
                </ExploreSection>
              ))
            : null}
          <View style={styles.gutter} testID="shops-v2-all-shops">
            <SectionHeaderV2 subtitle={countLabel ?? undefined} title={tc("All shops")} />
          </View>
          {failedResource ? <ShopListResourceState resource={failedResource} /> : null}
        </ShopRevealView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    paddingTop: v2Space.md,
    paddingBottom: v2Space.xxs,
    gap: v2Space.module,
  },
  stack: {
    gap: v2Space.module,
  },
  section: {
    gap: v2Space.sm,
  },
  gutter: {
    paddingHorizontal: v2Space.gutter,
  },
  titleBlock: {
    gap: v2Space.xxs,
    paddingHorizontal: v2Space.gutter,
  },
  title: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "800",
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
  },
});
