import { StyleSheet, useWindowDimensions, View } from "react-native";

import { GuideSegmented } from "@mobile/design/guide/GuideBlocks";
import { GuideEmptyState } from "@mobile/design/guide/GuideControls";
import { GUIDE_EDGE } from "@mobile/design/guide/guideTokens";
import { webShopDirectory } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { DiscoverGuideCard } from "@mobile/screens/guide/discover/DiscoverGuide";
import type { DiscoverProduct } from "@mobile/screens/guide/discover/discoverGuideModel";
import {
  GuideDirectoryFrame,
  GuideDirectoryNotice,
  ShopsGuideTile,
  type GuideDirectoryStatus,
  type ShopsGuideStore,
} from "@mobile/screens/guide/shops/ShopsGuide";
import { Heart, Search } from "@mobile/theme/icons";

import { SAVED_TABS, type SavedTab } from "./savedGuideModel";

export type SavedGuideProps = {
  tab: SavedTab;
  onTab(tab: SavedTab): void;
  query: string;
  onQuery(value: string): void;
  onBack(): void;
  /** Already searched by the screen. */
  brands: readonly ShopsGuideStore[];
  shops: readonly ShopsGuideStore[];
  products: readonly DiscoverProduct[];
  /** The tab in view's list. */
  status: GuideDirectoryStatus;
  onRetry(): void;
  /** Pull to refresh: the saved lists and their live rates, read again. */
  refreshing?: boolean;
  onRefresh?(): void;
};

/** Today's directory search words ("Search partners", "Search by store or product…"). */
const WORDS = {
  searchLabel: webShopDirectory.searchLabel,
  searchPlaceholder: webShopDirectory.searchPlaceholder,
  title: "My favorites",
};

/** Each tab's empty words: today's brand line, said for shops and products. */
const EMPTY: Record<SavedTab, { line: string; title: string }> = {
  brands: { line: "Tap the heart on a brand to save it here for quick access.", title: "No saved brands yet" },
  products: { line: "Tap the heart on a product to save it here for quick access.", title: "No saved products yet" },
  shops: { line: "Tap the heart on a shop to save it here for quick access.", title: "No saved shops yet" },
};

const GAP = 12;

/**
 * รายการโปรด, layout A (owner picked 2026-10-11: "A, รายการโปรด ok, drop the rest"): the
 * directory frame without chips or sort, the three-tab switch under the search, the
 * count, then the tab's own approved cards. Presentation only: the lists, search and
 * tab stay in the screen.
 */
export function SavedGuide({ brands, onRetry, onTab, products, shops, status, tab, ...frame }: SavedGuideProps) {
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const inView = SAVED_TABS.find((entry) => entry.value === tab) ?? SAVED_TABS[0];
  const count = tab === "brands" ? brands.length : tab === "shops" ? shops.length : products.length;
  const columns = tab === "products" ? 2 : 3;
  const side = Math.floor((width - GUIDE_EDGE * 2 - GAP * (columns - 1)) / columns);
  const stores = tab === "brands" ? brands : shops;
  return (
    <GuideDirectoryFrame
      {...frame}
      count={status === "ready" ? `${count.toLocaleString("en-US")} ${tc(inView.unit)}` : ""}
      testID="saved-guide-screen"
      toolbar={<GuideSegmented onChange={onTab} options={SAVED_TABS.map((entry) => ({ label: tc(entry.label), value: entry.value }))} value={tab} />}
      words={WORDS}
    >
      {status !== "ready" ? (
        <GuideDirectoryNotice emptyTitle="" isEmpty={false} onRetry={onRetry} status={status} />
      ) : count === 0 && frame.query.trim() ? (
        // A search that found nothing is not "nothing saved" (#1864).
        <GuideEmptyState icon={Search} line={tc("Try a different search.")} title={tc("No matches found")} />
      ) : count === 0 ? (
        <GuideEmptyState icon={Heart} line={tc(EMPTY[tab].line)} title={tc(EMPTY[tab].title)} />
      ) : tab === "products" ? (
        <View style={[styles.grid, styles.cards]}>
          {products.map((product) => (
            <DiscoverGuideCard key={product.id} product={product} side={side} />
          ))}
        </View>
      ) : (
        <View style={styles.grid}>
          {stores.map((store) => (
            <ShopsGuideTile key={store.id} side={side} store={store} />
          ))}
        </View>
      )}
    </GuideDirectoryFrame>
  );
}

const styles = StyleSheet.create({
  // Product cards sit further apart, as on Discover.
  cards: { justifyContent: "space-between", rowGap: 24 },
  grid: { columnGap: GAP, flexDirection: "row", flexWrap: "wrap", rowGap: 16 },
});
