import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  AccessibilityInfo,
  StyleSheet,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
} from "react-native";

import { trackClientEvent } from "@mobile/analytics/bus";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { brandCardGridMetrics, pairGridRows } from "@mobile/components/v2/brandCardGrid";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { ShopListErrorCard } from "@mobile/components/v2/shops/ShopListStates";
import { useCopy } from "@mobile/i18n/useCopy";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space } from "@mobile/theme/v2Tokens";

import { HOME_FEED_CARD_BODY_HEIGHT, HomeFeedBrandSlot, HomeFeedCard } from "./HomeFeedCard";
import {
  HOME_FEED_NEAR_END_VIEWPORTS,
  isFeedInView,
  isNearScrollEnd,
  type HomeFeedEntry,
  type HomeFeedFooter,
  type HomeScrollMetrics,
} from "./homeFeedModel";
import { MORE_FEED_COPY } from "./moreFeedCopy";
import { useHomeFeed } from "./useHomeFeed";

/*
 * v2 Home "More from GoGoCash" (plan 2026-09-27-v2-engagement, slice A2): the
 * two-column promotion feed after the Home module loop. Grab-style rows (each
 * row as tall as its taller card), 20 cards a page, stopping at 60 with "See
 * all promotions". Brand items use Home's Top Brands card (the shared
 * BrandCard "L", owner 2026-09-27) and only pair with each other, so every
 * row is one height. It renders nothing while the flag is off, in fixtures mode,
 * or when the server has nothing to show, and a failure never blocks Home.
 *
 * I-home mounts it and drives paging from Home's own ScrollView:
 *
 *   const feedRef = useRef<HomeMoreFeedHandle>(null);
 *   // in handleMobileScroll:
 *   feedRef.current?.handleHomeScroll(event.nativeEvent);
 *   <HomeV2MoreFeed ref={feedRef} excludeIds={shownIds} railPosition={n} />
 *
 * Pull-to-refresh resets it to page 1 with `resetHomeFeed(queryClient)`.
 */

export type HomeMoreFeedHandle = {
  /** Fetch the next page. No-op while one is in flight, after the end, or after a failed page (Retry owns that). */
  readonly loadMore: () => void;
  /**
   * Feed Home's ScrollView `onScroll` event here: within 1.5 viewports of the
   * end it calls `loadMore`, and the first time the feed is on screen it
   * reports `home_rail_viewed` (once per session).
   */
  readonly handleHomeScroll: (nativeEvent: HomeScrollMetrics) => void;
};

export type HomeV2MoreFeedProps = {
  /** Ids already rendered higher on Home (Promotions coupon ids, Top Brands offer ids). */
  readonly excludeIds?: readonly string[];
  /** 1-based order of this section on Home, for `home_rail_viewed`. */
  readonly railPosition: number;
  readonly ref?: Ref<HomeMoreFeedHandle>;
  readonly testID?: string;
};

let railViewedThisSession = false;

/** Test hook: forget that the rail was viewed this session. */
export function resetHomeFeedRailSession(): void {
  railViewedThisSession = false;
}

export function HomeV2MoreFeed({
  excludeIds,
  railPosition,
  ref,
  testID = "home-v2-more-feed",
}: HomeV2MoreFeedProps) {
  const tc = useCopy();
  const feed = useHomeFeed({ excludeIds });
  const { fontScale, width: windowWidth } = useWindowDimensions();
  // Measured grid width (tablets, split view); the phone width until layout.
  const [gridWidth, setGridWidth] = useState(() =>
    Math.max(0, windowWidth - v2Space.gutter * 2),
  );
  const feedHeightRef = useRef(0);
  const latest = useRef(feed);
  latest.current = feed;

  const reportRailViewed = useCallback(() => {
    const current = latest.current;
    if (
      railViewedThisSession ||
      current.status !== "ready" ||
      current.entries.length === 0 ||
      !Number.isSafeInteger(railPosition) ||
      railPosition < 1
    ) {
      return;
    }
    railViewedThisSession = true;
    trackClientEvent("home_rail_viewed", {
      rail_id: "more_from_gogocash",
      rail_type: "feed",
      rail_position: railPosition,
      item_count: current.entries.length,
    });
  }, [railPosition]);

  const handleHomeScroll = useCallback(
    (nativeEvent: HomeScrollMetrics) => {
      if (isFeedInView(nativeEvent, feedHeightRef.current)) reportRailViewed();
      if (isNearScrollEnd(nativeEvent, HOME_FEED_NEAR_END_VIEWPORTS)) latest.current.loadMore();
    },
    [reportRailViewed],
  );

  useImperativeHandle(ref, () => ({ loadMore: feed.loadMore, handleHomeScroll }), [
    feed.loadMore,
    handleHomeScroll,
  ]);

  // "More promotions loaded", politely, after each append that added cards.
  const shownCountRef = useRef(feed.entries.length);
  useEffect(() => {
    const previous = shownCountRef.current;
    shownCountRef.current = feed.entries.length;
    if (previous > 0 && feed.entries.length > previous) {
      AccessibilityInfo.announceForAccessibility(tc(MORE_FEED_COPY.appended));
    }
  }, [feed.entries.length, tc]);

  // `home_feed_end_reached` once per feed session (a reset or region change starts a new one).
  const endReportedRef = useRef(false);
  useEffect(() => {
    if (feed.pagesLoaded === 0) {
      endReportedRef.current = false;
      return;
    }
    if (feed.footer !== "end" || !feed.endReason || endReportedRef.current) return;
    endReportedRef.current = true;
    trackClientEvent("home_feed_end_reached", {
      items_seen: feed.entries.length,
      pages: feed.pagesLoaded,
      reason: feed.endReason,
    });
  }, [feed.endReason, feed.entries.length, feed.footer, feed.pagesLoaded]);

  const onOpen = useCallback((entry: HomeFeedEntry) => {
    trackClientEvent("home_feed_item_clicked", {
      item_kind: entry.item.kind,
      position: entry.position,
      page_index: entry.pageIndex,
    });
  }, []);

  if (feed.status === "hidden") return null;

  const cellWidth = Math.max(0, (gridWidth - v2Space.sm) / 2);
  const shimmerHeight = Math.round(cellWidth + HOME_FEED_CARD_BODY_HEIGHT);
  // Large OS text grows every brand card alike, as on Home's Top Brands, so
  // the name and rate are never clipped and a brand row stays one height.
  const brandCard = brandCardGridMetrics(gridWidth, { fontScale });
  // A fixed-height brand card never shares a row with a promo card.
  const rows = pairGridRows(feed.entries, isBrandEntry);

  return (
    <View
      onLayout={(event: LayoutChangeEvent) => {
        feedHeightRef.current = event.nativeEvent.layout.height;
      }}
      style={styles.section}
      testID={testID}
    >
      <View style={styles.header}>
        <SectionHeaderV2 title={tc(MORE_FEED_COPY.title)} />
      </View>
      {feed.status === "loading" ? (
        <FeedShimmer height={shimmerHeight} rows={2} testID={`${testID}-loading`} />
      ) : null}
      {feed.status === "error" || feed.status === "offline" ? (
        <ShopListErrorCard
          message={tc(
            feed.status === "offline" ? MORE_FEED_COPY.offline : MORE_FEED_COPY.firstPageError,
          )}
          onRetry={feed.retry}
          retryLabel={tc(MORE_FEED_COPY.retry)}
          testID={`${testID}-error`}
        />
      ) : null}
      {feed.status === "ready" ? (
        <>
          <View
            onLayout={(event: LayoutChangeEvent) => {
              const width = event.nativeEvent.layout.width - v2Space.gutter * 2;
              if (width > 0 && Math.abs(width - gridWidth) > 0.5) setGridWidth(width);
            }}
            style={styles.grid}
          >
            {rows.map((row, rowIndex) => (
              <View
                key={row.map((entry) => entry.key).join("|")}
                style={styles.row}
                testID={`${testID}-row-${rowIndex}`}
              >
                {row.map((entry) =>
                  isBrandEntry(entry) ? (
                    <HomeFeedBrandSlot
                      cardHeight={brandCard.cardHeight}
                      cardWidth={brandCard.cardWidth}
                      entry={entry}
                      key={entry.key}
                      now={feed.now}
                      onOpen={onOpen}
                    />
                  ) : (
                    <HomeFeedCard entry={entry} key={entry.key} now={feed.now} onOpen={onOpen} />
                  ),
                )}
                {row.length === 1 ? <View style={styles.cell} /> : null}
              </View>
            ))}
          </View>
          <FeedFooter
            footer={feed.footer}
            onRetry={feed.retry}
            shimmerHeight={shimmerHeight}
            testID={testID}
          />
        </>
      ) : null}
    </View>
  );
}

function isBrandEntry(entry: HomeFeedEntry): boolean {
  return entry.item.kind === "brand";
}

function FeedShimmer({
  height,
  rows,
  testID,
}: {
  readonly height: number;
  readonly rows: number;
  readonly testID: string;
}) {
  const tc = useCopy();
  return (
    <View
      accessibilityLabel={tc(MORE_FEED_COPY.loading)}
      accessibilityRole="progressbar"
      style={styles.grid}
      testID={testID}
    >
      {Array.from({ length: rows }, (_, row) => (
        <View key={row} style={styles.row}>
          {[0, 1].map((column) => (
            <View key={column} style={styles.cell}>
              <ShimmerBlock height={height} radius={v2Shape.card} width="100%" />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

function FeedFooter({
  footer,
  onRetry,
  shimmerHeight,
  testID,
}: {
  readonly footer: HomeFeedFooter;
  readonly onRetry: () => void;
  readonly shimmerHeight: number;
  readonly testID: string;
}) {
  const tc = useCopy();
  switch (footer) {
    case "loadingMore":
      return <FeedShimmer height={shimmerHeight} rows={1} testID={`${testID}-loading-more`} />;
    case "error":
    case "offline":
      return (
        <FooterMessage
          actionLabel={tc(MORE_FEED_COPY.retry)}
          message={tc(footer === "offline" ? MORE_FEED_COPY.offline : MORE_FEED_COPY.nextPageError)}
          onAction={onRetry}
          testID={`${testID}-footer-${footer}`}
        />
      );
    case "end":
      return <FeedEndFooter testID={`${testID}-footer-end`} />;
    default:
      return null;
  }
}

/** Its own component: useOpenCustomerV2Link re-renders its caller on every navigation. */
function FeedEndFooter({ testID }: { readonly testID: string }) {
  const tc = useCopy();
  const openLink = useOpenCustomerV2Link();
  return (
    <FooterMessage
      actionLabel={tc(MORE_FEED_COPY.seeAll)}
      message={tc(MORE_FEED_COPY.end)}
      onAction={() => openLink("/coupons")}
      testID={testID}
    />
  );
}

function FooterMessage({
  actionLabel,
  message,
  onAction,
  testID,
}: {
  readonly actionLabel: string;
  readonly message: string;
  readonly onAction: () => void;
  readonly testID: string;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.footer} testID={testID}>
      <Text style={[styles.footerText, { color: colors.muted }]}>{message}</Text>
      <SpringPressable
        accessibilityLabel={actionLabel}
        accessibilityRole="button"
        contentStyle={[styles.footerAction, { backgroundColor: colors.primarySoft }]}
        onPress={onAction}
        pressScale={motion.scale.press}
      >
        <Text numberOfLines={1} style={[styles.footerActionText, { color: colors.accentSoft }]}>
          {actionLabel}
        </Text>
      </SpringPressable>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: v2Space.sm,
  },
  header: {
    paddingHorizontal: v2Space.gutter,
  },
  grid: {
    gap: v2Space.sm,
    paddingHorizontal: v2Space.gutter,
  },
  row: {
    flexDirection: "row",
    gap: v2Space.sm,
  },
  cell: {
    flex: 1,
  },
  footer: {
    alignItems: "center",
    gap: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
    paddingVertical: v2Space.md,
  },
  footerText: {
    fontSize: 15,
    lineHeight: 22,
    textAlign: "center",
  },
  footerAction: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: v2Space.lg,
    borderRadius: v2Shape.pill,
  },
  footerActionText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
});
