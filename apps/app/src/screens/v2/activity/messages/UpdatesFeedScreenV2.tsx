import { isCampaignCtaPathAllowed, type CampaignUpdateItem } from "@gogocash/contracts";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  View,
  type ListRenderItemInfo,
  type ViewToken,
} from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  useCampaignUpdatesFeed,
  useMarkCampaignUpdatesRead,
  type CampaignUpdatesFeedState,
} from "@mobile/chat/campaignUpdatesResource";
import {
  trackUpdateCtaTapped,
  trackUpdateViewed,
  trackUpdatesFeedOpened,
} from "@mobile/chat/chatTelemetry";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { V2HeaderCircleButton } from "@mobile/components/v2/shops/SearchPillV2";
import { ServiceArt } from "@mobile/components/v2/serviceArt/ServiceArt";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { Text } from "@mobile/theme/AppText";
import { ChevronLeft } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";
import { UpdateCardV2 } from "@mobile/screens/v2/activity/messages/UpdateCardV2";
import {
  countUnreadUpdates,
  findUpdateIndex,
  parseUpdateFocus,
  readThroughForFeed,
  resolveChatEntryPoint,
  takeNewlyViewed,
  UPDATE_FOCUS_MAX_PAGES,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";

/** Where Back goes when the feed was opened without history (push, link). */
const FEED_BACK_HREF = "/wallet?tab=messages";

const VIEWABILITY = { itemVisiblePercentThreshold: 50, minimumViewTime: 300 } as const;

/** Memoized row: a card re-renders only when its own props change. */
const UpdateRowV2 = memo(UpdateCardV2);

const keyExtractor = (item: CampaignUpdateItem) => item.id;

/*
 * "GoGoCash updates" (`/wallet/updates`, in-app support chat plan §10.3):
 * read-only, newest first, no composer. Every open fetches from the server;
 * opening it, and any later refetch that brings a newer unread item, marks
 * read through the newest item. `?focus=<id>` scrolls to that card and flashes
 * it once, searching at most a few pages. Every state is explicit: shimmer,
 * empty, error and offline, each with a way forward.
 */
export function UpdatesFeedScreenV2() {
  const tc = useCopy();
  const locale = useActiveLocale();
  const router = useRouter();
  const openLink = useOpenCustomerV2Link();
  const params = useLocalSearchParams<{ focus?: string | string[]; src?: string | string[] }>();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const entrance = useSessionEntrance("updates-feed-v2");
  const feed = useCampaignUpdatesFeed({ enabled: true });
  const markRead = useMarkCampaignUpdatesRead();
  const { state } = feed;
  const items = state.kind === "ready" ? state.items : EMPTY_ITEMS;
  // One clock reading per feed payload (first load, refetch, refresh, next
  // page) rather than per render, so the row renderer below stays stable and
  // unrelated re-renders (pull state, focus flash) do not redraw every card.
  const nowMs = useMemo(() => Date.now(), [items]);

  const listRef = useRef<FlatList<CampaignUpdateItem>>(null);
  const focusId = parseUpdateFocus(params.focus);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const focusHandledRef = useRef(focusId === null);

  // updates_feed_opened: once per mount, when this open's first fetch settles
  // (the server's items, or its error), never on a cached page.
  const openedRef = useRef(false);
  const src = params.src;
  useEffect(() => {
    if (openedRef.current) return;
    if (state.kind === "loading" || state.kind === "off" || state.kind === "disabled") return;
    if (state.kind === "ready" && !feed.fresh) return;
    openedRef.current = true;
    trackUpdatesFeedOpened({
      entryPoint: resolveChatEntryPoint(src, "deep_link"),
      unreadCount: state.kind === "ready" ? countUnreadUpdates(state.items) : null,
    });
  }, [feed.fresh, src, state]);

  // Read marking (§10.3): whenever fresh items hold an unread newer than what
  // this screen already marked. Covers the first load, Try again after an
  // error, pull to refresh, and a refetch after a push received here. Keyed on
  // the through value, so a failed post waits for the next newer item or the
  // next open instead of retrying on every render.
  const readThrough =
    state.kind === "ready" && feed.fresh ? readThroughForFeed(state.items) : null;
  const markedThroughMsRef = useRef(Number.NEGATIVE_INFINITY);
  const markingThroughRef = useRef<string | null>(null);
  useEffect(() => {
    if (!readThrough || markingThroughRef.current === readThrough) return;
    const throughMs = Date.parse(readThrough);
    if (!(throughMs > markedThroughMsRef.current)) return;
    markingThroughRef.current = readThrough;
    void markRead(readThrough).then((ok) => {
      if (ok) markedThroughMsRef.current = Math.max(markedThroughMsRef.current, throughMs);
      if (markingThroughRef.current === readThrough) markingThroughRef.current = null;
    });
  }, [markRead, readThrough]);

  // ?focus=<id>: find it (paging a little if needed), scroll, flash once.
  // Only on fresh items: a cached page may not hold the pushed update yet.
  const loadMore = feed.loadMore;
  useEffect(() => {
    if (focusHandledRef.current || state.kind !== "ready" || !feed.fresh) return;
    const index = findUpdateIndex(state.items, focusId);
    if (index >= 0) {
      focusHandledRef.current = true;
      setFocusedId(focusId);
      requestAnimationFrame(() => {
        listRef.current?.scrollToIndex({
          animated: !reducedMotion,
          index,
          viewPosition: 0.1,
        });
      });
      return;
    }
    if (state.hasMore && state.pageCount < UPDATE_FOCUS_MAX_PAGES) {
      if (!feed.loadingMore && !feed.loadMoreFailed) void loadMore();
      return;
    }
    // Not delivered to this member, retracted, or too old: show the feed as is.
    focusHandledRef.current = true;
  }, [feed.fresh, feed.loadMoreFailed, feed.loadingMore, focusId, loadMore, reducedMotion, state]);

  const seenRef = useRef(new Set<string>());
  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: ViewToken<CampaignUpdateItem>[] }) => {
      const visible = viewableItems
        .map((token) => token.item)
        .filter((item): item is CampaignUpdateItem => Boolean(item));
      const fresh = new Set(takeNewlyViewed(seenRef.current, visible.map((item) => item.id)));
      for (const item of visible) {
        if (fresh.has(item.id)) {
          trackUpdateViewed({ campaignId: item.id, category: item.category });
        }
      }
    },
  ).current;

  const onCtaPress = useCallback(
    (item: CampaignUpdateItem) => {
      const cta = item.cta;
      // Re-checked here as well as when parsed: only allowlisted in-app paths.
      if (!cta || !isCampaignCtaPathAllowed(cta.path)) return;
      trackUpdateCtaTapped({ campaignId: item.id, category: item.category, state: item.state });
      openLink(cta.path);
    },
    [openLink],
  );

  // The spinner follows the member's own pull, not background refetches.
  const [pulling, setPulling] = useState(false);
  const refreshFeed = feed.refresh;
  const onPullRefresh = useCallback(async () => {
    setPulling(true);
    try {
      await refreshFeed();
    } finally {
      setPulling(false);
    }
  }, [refreshFeed]);

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<CampaignUpdateItem>) => (
      <UpdateRowV2
        focused={item.id === focusedId}
        item={item}
        locale={locale}
        nowMs={nowMs}
        onCtaPress={onCtaPress}
      />
    ),
    [focusedId, locale, nowMs, onCtaPress],
  );

  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace(FEED_BACK_HREF as never);
  }, [router]);

  if (state.kind === "disabled" || state.kind === "off") {
    // The server turned updates off (404) or no session can read them.
    return <Redirect href={"/wallet" as never} />;
  }

  return (
    <View style={[styles.root, { backgroundColor: surfaces.page }]} testID="updates-feed-v2">
      <View style={[styles.header, { paddingTop: insets.top + v2Space.xs }]}>
        <V2HeaderCircleButton
          accessibilityLabel={tc("Back")}
          icon={ChevronLeft}
          onPress={goBack}
          testID="updates-feed-back"
        />
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={[styles.headerTitle, { color: surfaces.inkStrong }]}
        >
          {tc("GoGoCash updates")}
        </Text>
      </View>
      <Animated.View style={[styles.root, entrance.style]}>
      {state.kind === "ready" ? (
        <FlatList
          ListEmptyComponent={<UpdatesEmptyState />}
          ListFooterComponent={
            <FeedFooter
              failed={feed.loadMoreFailed}
              loading={feed.loadingMore}
              onRetry={() => void loadMore()}
            />
          }
          contentContainerStyle={[
            styles.list,
            { paddingBottom: insets.bottom + v2Space.xl },
            items.length === 0 ? styles.listEmpty : null,
          ]}
          data={items}
          keyExtractor={keyExtractor}
          onEndReached={() => void loadMore()}
          onEndReachedThreshold={0.5}
          onScrollToIndexFailed={({ averageItemLength, index }) => {
            // Variable-height cards: jump near it, then settle on the card.
            listRef.current?.scrollToOffset({
              animated: false,
              offset: Math.max(0, averageItemLength * index),
            });
            setTimeout(() => {
              listRef.current?.scrollToIndex({ animated: false, index, viewPosition: 0.1 });
            }, motion.duration.base);
          }}
          onViewableItemsChanged={onViewableItemsChanged}
          ref={listRef}
          refreshControl={
            <RefreshControl
              colors={[colors.primaryDark]}
              onRefresh={() => void onPullRefresh()}
              refreshing={pulling}
              tintColor={colors.primaryDark}
            />
          }
          renderItem={renderItem}
          viewabilityConfig={VIEWABILITY}
        />
      ) : (
        <FeedStatus onRetry={() => void feed.refresh()} state={state} />
      )}
      </Animated.View>
    </View>
  );
}

const EMPTY_ITEMS: readonly CampaignUpdateItem[] = [];

function FeedStatus({
  onRetry,
  state,
}: {
  readonly onRetry: () => void;
  readonly state: Exclude<CampaignUpdatesFeedState, { kind: "ready" | "disabled" | "off" }>;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  if (state.kind === "loading") {
    return (
      <View
        accessibilityLabel={tc("Loading updates")}
        accessibilityRole="progressbar"
        style={styles.list}
        testID="updates-feed-loading"
      >
        {[0, 1, 2].map((key) => (
          <ShimmerBlock height={168} key={key} radius={v2Shape.card} />
        ))}
      </View>
    );
  }
  const offline = state.kind === "offline";
  return (
    <View
      accessibilityRole="alert"
      style={styles.status}
      testID={offline ? "updates-feed-offline" : "updates-feed-error"}
    >
      <Text style={[styles.statusTitle, { color: surfaces.inkStrong }]}>
        {offline ? tc("You're offline") : tc("Can't load updates")}
      </Text>
      <Text style={[styles.statusBody, { color: v2StatusTone(colors, "neutral").fg }]}>
        {tc("Check your connection and try again.")}
      </Text>
      <SpringPressable
        accessibilityLabel={tc("Try again")}
        accessibilityRole="button"
        contentStyle={[styles.primaryPill, { backgroundColor: colors.primary }]}
        haptic="primaryPress"
        onPress={onRetry}
        pressScale={motion.scale.press}
        testID="updates-feed-retry"
      >
        <Text style={[styles.primaryPillText, { color: colors.onPrimaryDark }]}>
          {tc("Try again")}
        </Text>
      </SpringPressable>
    </View>
  );
}

function UpdatesEmptyState() {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  return (
    <View style={styles.status} testID="updates-feed-empty">
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
      >
        <ServiceArt id="deals" size={96} />
      </View>
      <Text accessibilityRole="header" style={[styles.statusTitle, { color: surfaces.inkStrong }]}>
        {tc("Updates from GoGoCash will appear here")}
      </Text>
      <Text style={[styles.statusBody, { color: v2StatusTone(colors, "neutral").fg }]}>
        {tc("New shops, cashback boosts and important account news.")}
      </Text>
    </View>
  );
}

function FeedFooter({
  failed,
  loading,
  onRetry,
}: {
  readonly failed: boolean;
  readonly loading: boolean;
  readonly onRetry: () => void;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  if (loading) {
    return (
      <View
        accessibilityLabel={tc("Loading more updates")}
        accessibilityRole="progressbar"
        style={styles.footer}
        testID="updates-feed-loading-more"
      >
        <ActivityIndicator color={colors.primaryDark} />
      </View>
    );
  }
  if (!failed) return null;
  return (
    <View accessibilityRole="alert" style={styles.footer} testID="updates-feed-more-failed">
      <Text style={[styles.statusBody, { color: colors.ink }]}>
        {tc("Couldn't load more updates")}
      </Text>
      <SpringPressable
        accessibilityLabel={tc("Try again")}
        accessibilityRole="button"
        contentStyle={styles.footerRetry}
        onPress={onRetry}
        pressScale={motion.scale.subtlePress}
      >
        <Text style={[styles.footerRetryText, { color: v2StatusTone(colors, "success").fg }]}>
          {tc("Try again")}
        </Text>
      </SpringPressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.sm,
    paddingBottom: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
  },
  headerTitle: {
    flex: 1,
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 24,
  },
  list: {
    gap: v2Space.sm,
    paddingHorizontal: v2Space.gutter,
    paddingTop: v2Space.xs,
  },
  listEmpty: {
    flexGrow: 1,
    justifyContent: "center",
  },
  status: {
    alignItems: "center",
    flex: 1,
    gap: v2Space.sm,
    justifyContent: "center",
    paddingHorizontal: v2Space.gutter,
    paddingVertical: v2Space.xl,
  },
  statusTitle: {
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 24,
    textAlign: "center",
  },
  statusBody: {
    fontSize: 15,
    lineHeight: 22,
    maxWidth: 320,
    textAlign: "center",
  },
  primaryPill: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    justifyContent: "center",
    marginTop: v2Space.xs,
    minHeight: 44,
    paddingHorizontal: v2Space.lg,
  },
  primaryPillText: {
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 20,
  },
  footer: {
    alignItems: "center",
    gap: v2Space.xxs,
    paddingVertical: v2Space.md,
  },
  footerRetry: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: v2Space.md,
  },
  footerRetryText: {
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 22,
  },
});
