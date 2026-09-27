import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { shouldShowUnlinkedCashbackNotice } from "@mobile/account/walletUnclaimedCashbackNotice";
import {
  resolveWalletBaseCurrency,
  shouldShowWalletCurrencyConvertNotice,
  walletCurrencyConvertNoticeCopy,
} from "@mobile/account/walletCurrencyConvertNotice";
import { trackWalletViewed } from "@mobile/analytics/events";
import {
  formatWalletTxBrand,
  type WalletTxRow,
  type WalletTxStatus,
} from "@mobile/api/walletTransactions";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import {
  resolveSupportChatEntryEnabled,
  supportChatHref,
  supportContextForWalletRow,
} from "@mobile/chat/supportChatLinks";
import {
  bottomNavScrollProps,
  resolveBottomNavReselectAction,
} from "@mobile/components/bottomNavScrollCollapse";
import { ListFilterBar, type ListFilterOption } from "@mobile/components/ListFilterBar";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { PayoutDetailCorrectionPanel } from "@mobile/components/PayoutDetailCorrectionPanel";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ListRowV2 } from "@mobile/components/v2/ListRowV2";
import { PillTabs } from "@mobile/components/v2/PillTabs";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import {
  filterHiddenProfileMenuItems,
  isChatHubEnabled,
  isSupportChatEnabled,
} from "@mobile/config/featureFlags";
import {
  getToastBottomClearance,
  webContactSupport,
  webLineOfficialFab,
} from "@mobile/design/webDesignParity";
import {
  ORDER_ID_CLAIM_MENU_LABEL,
  ORDER_ID_CLAIM_ROUTE,
} from "@mobile/features/orderIdClaim";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { useSessionAppChrome } from "@mobile/navigation/appChrome";
import { useHostedActiveTabPress } from "@mobile/navigation/bottomNavHost";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Clock3, FileSearch, Info, MessageCircle, X } from "@mobile/theme/icons";
import { v2Shape, v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";
import { WALLET_TX_PAGE_SIZE } from "@mobile/wallet/transactionPagination";
import { selectAwaitingPayoutCorrections } from "@mobile/withdraw/payoutDetailCorrection";
import {
  ActivityBalanceCard,
  ActivityBalanceSkeleton,
} from "@mobile/screens/v2/activity/ActivityBalanceCard";
import { ActivityDetailSheet } from "@mobile/screens/v2/activity/ActivityDetailSheet";
import {
  ActivityDayHeader,
  ActivityEmptyState,
  ActivityListSkeleton,
  ActivityTxRow,
} from "@mobile/screens/v2/activity/ActivityList";
import {
  ACTIVITY_TAB_IDS,
  canOfferWithdraw,
  DEFAULT_ACTIVITY_FILTERS,
  filterActivityRows,
  groupActivityRows,
  isActivityFiltered,
  PENDING_CASHBACK_FILTERS,
  resolveActivityEmptyKind,
  selectActivityBalance,
  shouldShowPendingStrip,
  type ActivityFilters,
  type ActivityTabId,
  type ActivityWalletState,
} from "@mobile/screens/v2/activity/activityModel";
import { useActivityWallet } from "@mobile/screens/v2/activity/useActivityWallet";
import { ActivityMessagesSegmentV2 } from "@mobile/screens/v2/activity/messages/ActivityMessagesSegmentV2";
import {
  ACTIVITY_HUB_SEGMENTS,
  formatUnreadCount,
  messagesUnreadTotal,
  type ActivityHubSegment,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";
import {
  useActivityHub,
  type ActivityHub,
} from "@mobile/screens/v2/activity/messages/useActivityHub";

const TAB_LABELS: Record<ActivityTabId, string> = {
  all: "All",
  earning: "Cashback",
  withdraw: "Withdrawals",
};

const HUB_SEGMENT_LABELS: Record<ActivityHubSegment, string> = {
  activity: "Activity",
  messages: "Messages",
};

/*
 * Activity — the v2 (Gojek-pattern) /wallet tab root. No back chevron: it is a
 * dock destination. Data, money mapping, filters and the Withdraw gate are the
 * legacy wallet's own (see activityModel); only the presentation is new.
 *
 * With `EXPO_PUBLIC_ENABLE_CHAT_HUB` at "1" the tab is also the chat hub
 * (owner decision 2026-09-27): an Activity | Messages control above today's
 * screen. The flag is read once here, so a build without it renders exactly
 * today's screen and mounts none of the hub.
 */
export function CustomerActivityV2Screen() {
  return isChatHubEnabled() ? <ActivityHubScreenV2 /> : <ActivityScreenV2 />;
}

function ActivityHubScreenV2() {
  const hub = useActivityHub();
  return <ActivityScreenV2 hub={hub} />;
}

function ActivityScreenV2({ hub }: { readonly hub?: ActivityHub }) {
  const tc = useCopy();
  const locale = useActiveLocale();
  const router = useRouter();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const wallet = useActivityWallet();
  const { retry, state } = wallet;

  const scrollRef = useRef<ScrollView>(null);
  const scrollOffsetRef = useRef(0);
  const correctionYRef = useRef<number | null>(null);
  const refreshInFlightRef = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const segment = hub?.view.segment ?? "activity";
  const refreshHub = hub?.refresh;

  const onRefresh = useCallback(async () => {
    if (refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    setRefreshing(true);
    try {
      // Pull-to-refresh follows the segment on screen.
      if (segment !== "activity" && refreshHub) await refreshHub();
      else await retry();
    } catch {
      // The resource state renders its own retry; never leak a rejection.
    } finally {
      refreshInFlightRef.current = false;
      setRefreshing(false);
    }
  }, [refreshHub, retry, segment]);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offsetY = event.nativeEvent?.contentOffset?.y ?? Number.NaN;
    if (Number.isFinite(offsetY)) scrollOffsetRef.current = offsetY;
    bottomNavScrollProps.onScroll(event);
  }, []);

  // Re-pressing the Activity tab: back to top first, then a refresh.
  const onActiveTabPress = useCallback(
    (routeId: string) => {
      if (routeId !== "wallet") return;
      const action = resolveBottomNavReselectAction({
        canRefresh: true,
        offsetY: scrollOffsetRef.current,
        refreshing,
      });
      if (action === "scroll-to-top") {
        scrollRef.current?.scrollTo({ animated: !reducedMotion, y: 0 });
        scrollOffsetRef.current = 0;
      } else if (action === "refresh") {
        void onRefresh();
      }
    },
    [onRefresh, reducedMotion, refreshing],
  );
  useHostedActiveTabPress(onActiveTabPress, "wallet");

  // With the hub, the Activity body sits in a wrapper, so child layout y is
  // relative to it; add the wrapper's own offset back.
  const segmentOffsetRef = useRef(0);
  const scrollToCorrection = useCallback(() => {
    const y = correctionYRef.current;
    if (y == null) return;
    const offset = hub ? segmentOffsetRef.current : 0;
    scrollRef.current?.scrollTo({
      animated: !reducedMotion,
      y: Math.max(0, y + offset - v2Space.md),
    });
  }, [hub, reducedMotion]);

  const activityBody =
    state.kind === "loading" ? (
      <View
        accessibilityLabel={tc("Loading your activity")}
        accessibilityRole="progressbar"
        style={styles.stack}
        testID="activity-loading"
      >
        <ActivityBalanceSkeleton />
        <ActivityListSkeleton />
      </View>
    ) : state.kind === "unavailable" ? (
      <SurfaceCard style={styles.unavailable} testID="activity-unavailable">
        <Text style={[styles.unavailableTitle, { color: surfaces.inkStrong }]}>
          {tc("We couldn't load your activity")}
        </Text>
        <Text style={[styles.unavailableBody, { color: colors.muted }]}>
          {tc("Check your connection and try again.")}
        </Text>
        <SpringPressable
          accessibilityLabel={tc("Try again")}
          accessibilityRole="button"
          contentStyle={[styles.primaryPill, { backgroundColor: colors.primary }]}
          onPress={() => void retry()}
        >
          <Text style={[styles.primaryPillText, { color: colors.onPrimary }]}>
            {tc("Try again")}
          </Text>
        </SpringPressable>
      </SurfaceCard>
    ) : (
      <ActivityReady
        locale={locale}
        myCashbackLinked={wallet.myCashbackLinked}
        onCorrectionLayout={(y) => {
          correctionYRef.current = y;
        }}
        onScrollToCorrection={scrollToCorrection}
        router={router}
        state={state}
        transactionsPayload={wallet.transactionsPayload}
        visible={segment === "activity"}
      />
    );

  return (
    <View style={[styles.root, { backgroundColor: surfaces.page }]} testID="activity-v2-screen">
      <ScrollView
        alwaysBounceVertical
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          {
            paddingBottom: getToastBottomClearance(insets.bottom) + v2Space.md,
            paddingTop: insets.top + v2Space.sm,
          },
        ]}
        onScroll={onScroll}
        ref={scrollRef}
        refreshControl={
          <RefreshControl
            colors={[colors.primaryDark]}
            onRefresh={() => void onRefresh()}
            refreshing={refreshing}
            tintColor={colors.primaryDark}
          />
        }
        scrollEventThrottle={bottomNavScrollProps.scrollEventThrottle}
        showsVerticalScrollIndicator={false}
      >
        <Text accessibilityRole="header" style={[styles.title, { color: surfaces.inkStrong }]}>
          {tc("Activity")}
        </Text>
        {hub?.view.showControl ? <ActivityHubControl hub={hub} /> : null}
        {segment === "messages" && hub ? (
          <ActivityMessagesSegmentV2
            onRetry={() => void hub.refresh()}
            support={hub.support}
            updates={hub.updates}
          />
        ) : segment === "pending" ? (
          <View
            accessibilityLabel={tc("Loading messages")}
            accessibilityRole="progressbar"
            style={styles.stack}
            testID="activity-messages-pending"
          >
            <ShimmerBlock height={72} radius={v2Shape.card} />
            <ShimmerBlock height={72} radius={v2Shape.card} />
          </View>
        ) : null}
        {hub ? (
          // Kept mounted while Messages shows, so filters, scroll anchors and
          // the once-per-mount wallet_viewed survive a segment switch.
          <View
            onLayout={(event: LayoutChangeEvent) => {
              segmentOffsetRef.current = event.nativeEvent.layout.y;
            }}
            style={[styles.segmentBody, segment !== "activity" && styles.hiddenSegment]}
            testID="activity-segment"
          >
            {activityBody}
          </View>
        ) : (
          activityBody
        )}
      </ScrollView>
    </View>
  );
}

/**
 * The top-level Activity | Messages control. The Messages label carries the
 * server's unread total ("Messages 3", spoken "Messages, 3 unread"); no count
 * when the server has not answered. Switching is instant: menu-root content
 * never slides.
 */
function ActivityHubControl({ hub }: { readonly hub: ActivityHub }) {
  const tc = useCopy();
  const total = messagesUnreadTotal(hub.updates, hub.support);
  const unread =
    total && (total.count > 0 || total.hasMore)
      ? formatUnreadCount(total.count, total.hasMore)
      : null;
  const messagesLabel = unread
    ? `${tc(HUB_SEGMENT_LABELS.messages)} ${unread}`
    : tc(HUB_SEGMENT_LABELS.messages);
  return (
    <PillTabs
      accessibilityLabel={tc("Activity sections")}
      onChange={hub.selectSegment}
      options={ACTIVITY_HUB_SEGMENTS.map((id) => ({
        id,
        label: id === "messages" ? messagesLabel : tc(HUB_SEGMENT_LABELS[id]),
        // Colour and a bare number are never the only cue (plan §10.8).
        accessibilityLabel:
          id === "messages" && unread
            ? tc("Messages, {count} unread", { count: unread })
            : undefined,
      }))}
      testID="activity-hub-tabs"
      value={hub.view.segment === "messages" ? "messages" : "activity"}
    />
  );
}

type ReadyState = Extract<ActivityWalletState, { kind: "ready" }>;

function ActivityReady({
  locale,
  myCashbackLinked,
  onCorrectionLayout,
  onScrollToCorrection,
  router,
  state,
  transactionsPayload,
  visible,
}: {
  readonly locale: string;
  readonly myCashbackLinked: boolean | null;
  readonly onCorrectionLayout: (y: number) => void;
  readonly onScrollToCorrection: () => void;
  readonly router: ReturnType<typeof useRouter>;
  readonly state: ReadyState;
  readonly transactionsPayload: unknown;
  /** False while the hub shows Messages over this (still mounted) body. */
  readonly visible: boolean;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const session = useMobileSessionSnapshot();
  const chrome = useSessionAppChrome();
  const missingOrdersEnabled =
    filterHiddenProfileMenuItems([{ href: ORDER_ID_CLAIM_ROUTE }], chrome.features).length > 0;
  // This screen is the v2 shell's own; the flag and the market slot decide.
  const supportChatEntry = resolveSupportChatEntryEnabled({
    shellVariant: "v2",
    flagEnabled: isSupportChatEnabled(),
    feature: chrome.features.support_chat,
  });

  const [filters, setFilters] = useState<ActivityFilters>(DEFAULT_ACTIVITY_FILTERS);
  const [visibleCount, setVisibleCount] = useState(WALLET_TX_PAGE_SIZE);
  const [selected, setSelected] = useState<WalletTxRow | null>(null);
  const applyFilters = useCallback((next: ActivityFilters) => {
    setFilters(next);
    setVisibleCount(WALLET_TX_PAGE_SIZE);
  }, []);

  const balance = selectActivityBalance(state.metrics, myCashbackLinked);
  const pendingMetric = balance.secondaries.find((metric) => metric.metricId === "pending");
  const withdrawAllowed = canOfferWithdraw(balance.available);
  const goWithdraw = useCallback(() => router.push("/withdraw"), [router]);
  // "Need a hand? Chat with us" on a withdrawal's detail (in-app support chat
  // plan §10.1): the thread opens with that withdrawal attached.
  const withdrawalChatOpener = (row: WalletTxRow): (() => void) | undefined => {
    const context = supportChatEntry ? supportContextForWalletRow(row) : null;
    if (!context) return undefined;
    return () => {
      setSelected(null);
      router.push(supportChatHref({ src: "withdraw_detail", context }) as never);
    };
  };

  // wallet_viewed (PH-2.4), once per mount after live metrics resolve and the
  // member can see them — banded amounts only, the same payload the legacy
  // wallet sends. A hub opened on Messages reports nothing until Activity shows.
  const viewedRef = useRef(false);
  const approvedTHB = state.extras.approvedAmountTHB ?? 0;
  const pendingTHB = state.extras.pendingAmountTHB ?? 0;
  useEffect(() => {
    if (viewedRef.current || !visible) return;
    viewedRef.current = true;
    trackWalletViewed(null, { balanceTHB: approvedTHB, pendingTHB });
  }, [approvedTHB, pendingTHB, visible]);

  const visibleBrand = useCallback((row: WalletTxRow) => formatWalletTxBrand(row, tc), [tc]);
  const filtered = useMemo(
    () => filterActivityRows(state.rows, filters, Date.now(), visibleBrand),
    [filters, state.rows, visibleBrand],
  );
  const shown = filtered.slice(0, visibleCount);
  const sections = groupActivityRows(shown, Date.now());

  const corrections = useMemo(
    () => selectAwaitingPayoutCorrections(transactionsPayload),
    [transactionsPayload],
  );
  const correctionRowIds = useMemo(
    () => new Set(corrections.map((correction) => `wd-${correction.id}`)),
    [corrections],
  );

  const baseCurrency = resolveWalletBaseCurrency(session?.region);
  const currencyNotice = shouldShowWalletCurrencyConvertNotice({
    baseCurrency,
    rows: state.rows,
    summaryBlocking: false,
  })
    ? walletCurrencyConvertNoticeCopy(baseCurrency)
    : null;
  const unlinkedNotice = shouldShowUnlinkedCashbackNotice({
    metrics: state.metrics,
    myCashbackLinked: myCashbackLinked === true,
    summaryBlocking: myCashbackLinked === null,
  });

  const statusOptions: ListFilterOption[] = [
    { label: tc("All statuses"), value: "all" },
    // Same word as the row chips (a success row reads "Confirmed").
    { label: tc("Confirmed"), value: "success" },
    { label: tc("Pending"), value: "pending" },
    { label: tc("Failed"), value: "failed" },
  ];
  const dateOptions: ListFilterOption[] = [
    { label: tc("All time"), value: "0" },
    { label: tc("Last 7 days"), value: "7" },
    { label: tc("Last 30 days"), value: "30" },
  ];
  const statusPillLabel =
    filters.status === "all"
      ? tc("Status")
      : (statusOptions.find((option) => option.value === filters.status)?.label ?? tc("Status"));
  const datePillLabel =
    filters.dateDays === 0
      ? tc("Date Range")
      : (dateOptions.find((option) => option.value === String(filters.dateDays))?.label ??
        tc("Date Range"));

  const emptyKind = resolveActivityEmptyKind(filters);
  // The reset chip covers the narrowing controls, not the tab the member chose.
  const narrowed = isActivityFiltered({ ...filters, tab: "all" });
  const pendingTone = v2StatusTone(colors, "pending");

  return (
    <>
      <ActivityBalanceCard
        balance={balance}
        onRedeemCoupon={() => router.push("/wallet/coupons")}
        onWithdraw={withdrawAllowed ? goWithdraw : undefined}
      />

      {unlinkedNotice ? (
        <ActivityNotice testID="wallet-unlinked-cashback-notice">
          {`${tc("Not seeing cashback you expected?")} ${tc(
            "Cashback from a MyCashback account only appears here once that account is linked to your GoGoCash account. Contact support and we'll check it for you.",
          )}`}
        </ActivityNotice>
      ) : null}
      {currencyNotice ? (
        <ActivityNotice testID="wallet-currency-convert-notice">{tc(currencyNotice)}</ActivityNotice>
      ) : null}

      {shouldShowPendingStrip(pendingMetric) ? (
        <SpringPressable
          accessibilityLabel={`${tc("Show pending cashback")}, ${pendingMetric.amount} ${pendingMetric.currency}`}
          accessibilityRole="button"
          contentStyle={[
            styles.pendingStrip,
            { backgroundColor: pendingTone.tint },
          ]}
          onPress={() => applyFilters(PENDING_CASHBACK_FILTERS)}
          testID="activity-pending-strip"
        >
          <View style={[styles.pendingIcon, { backgroundColor: colors.card }]}>
            <Clock3 color={pendingTone.fg} size={18} weight="duotone" />
          </View>
          <Text numberOfLines={2} style={[styles.pendingLabel, { color: colors.ink }]}>
            {tc("Pending cashback")}
          </Text>
          <Text style={[styles.pendingAmount, { color: surfaces.inkStrong }]}>
            {`${pendingMetric.amount} ${pendingMetric.currency}`}
          </Text>
        </SpringPressable>
      ) : null}

      {corrections.length > 0 ? (
        <View
          onLayout={(event: LayoutChangeEvent) => onCorrectionLayout(event.nativeEvent.layout.y)}
          testID="activity-payout-correction"
        >
          <PayoutDetailCorrectionPanel rows={corrections} />
        </View>
      ) : null}

      <View style={styles.stack}>
        <PillTabs
          accessibilityLabel={tc("Transaction type")}
          onChange={(tab) => applyFilters({ ...filters, tab })}
          options={ACTIVITY_TAB_IDS.map((id) => ({ id, label: tc(TAB_LABELS[id]) }))}
          testID="activity-tabs"
          value={filters.tab}
        />
        <ListFilterBar
          filters={[
            {
              icon: "calendar",
              id: "date",
              onSelect: (value) => applyFilters({ ...filters, dateDays: Number(value) }),
              options: dateOptions,
              pillLabel: datePillLabel,
              selectedValue: String(filters.dateDays),
              title: tc("Date Range"),
            },
            {
              icon: "status",
              id: "status",
              onSelect: (value) =>
                applyFilters({ ...filters, status: value as "all" | WalletTxStatus }),
              options: statusOptions,
              pillLabel: statusPillLabel,
              selectedValue: filters.status,
              title: tc("Status"),
            },
          ]}
          onSearchChange={(search) => applyFilters({ ...filters, search })}
          searchValue={filters.search}
        />
      </View>

      <View testID="activity-list">
        {narrowed && filtered.length > 0 ? (
          <SpringPressable
            accessibilityLabel={tc("Clear filters")}
            accessibilityRole="button"
            contentStyle={[styles.clearChip, { borderColor: colors.danger }]}
            onPress={() => applyFilters({ ...DEFAULT_ACTIVITY_FILTERS, tab: filters.tab })}
            style={styles.clearChipBox}
            testID="activity-clear-filters"
          >
            <X color={colors.danger} size={14} weight="bold" />
            <Text style={[styles.clearChipText, { color: colors.danger }]}>
              {tc("Clear filters")}
            </Text>
          </SpringPressable>
        ) : null}
        {filtered.length === 0 ? (
          emptyKind === "filtered" ? (
            <ActivityEmptyState
              action={{
                label: tc("Clear filters"),
                onPress: () => applyFilters(DEFAULT_ACTIVITY_FILTERS),
              }}
              body={tc("Try a different word, status or date range.")}
              kind="filtered"
              title={tc("No transactions match")}
            />
          ) : emptyKind === "withdraw" ? (
            <ActivityEmptyState
              action={withdrawAllowed ? { label: tc("Withdraw"), onPress: goWithdraw } : undefined}
              body={tc("When you withdraw your cashback, it will show up here.")}
              kind="withdraw"
              title={tc("No withdrawals yet")}
            />
          ) : (
            <ActivityCashbackEmptyState />
          )
        ) : (
          sections.map((section, sectionIndex) => (
            <View key={`${String(section.key)}-${sectionIndex}`}>
              <ActivityDayHeader dayKey={section.key} locale={locale} />
              {section.rows.map((row) => (
                <ActivityTxRow
                  index={shown.indexOf(row)}
                  key={row.id}
                  locale={locale}
                  onPress={setSelected}
                  row={row}
                />
              ))}
            </View>
          ))
        )}
        {filtered.length > shown.length ? (
          <SpringPressable
            accessibilityLabel={tc("Show more")}
            accessibilityRole="button"
            contentStyle={[styles.showMore, { borderColor: colors.border }]}
            onPress={() => setVisibleCount((count) => count + WALLET_TX_PAGE_SIZE)}
            style={styles.showMoreBox}
            testID="activity-show-more"
          >
            <Text style={[styles.showMoreText, { color: colors.ink }]}>{tc("Show more")}</Text>
          </SpringPressable>
        ) : null}
      </View>

      <View style={styles.stack}>
        <SectionHeaderV2 title={tc("Help")} />
        <SurfaceCard style={styles.helpCard}>
          {missingOrdersEnabled ? (
            <ListRowV2
              icon={FileSearch}
              onPress={() => router.push(ORDER_ID_CLAIM_ROUTE)}
              subtitle={tc("Report a purchase that never showed up")}
              testID="activity-missing-orders"
              title={tc(ORDER_ID_CLAIM_MENU_LABEL)}
              tone="shop"
            />
          ) : null}
          <ListRowV2
            icon={MessageCircle}
            onPress={() => openExternalUrl(webLineOfficialFab.href)}
            subtitle={tc(webContactSupport.subtitle)}
            testID="activity-contact-support"
            title={tc(webContactSupport.title)}
            tone="travel"
          />
        </SurfaceCard>
      </View>

      {selected ? (
        <ActivityDetailSheet
          locale={locale}
          onChatWithUs={withdrawalChatOpener(selected)}
          onClose={() => setSelected(null)}
          onContactSupport={() => openExternalUrl(webLineOfficialFab.href)}
          onMissingOrders={
            missingOrdersEnabled
              ? () => {
                  setSelected(null);
                  router.push(ORDER_ID_CLAIM_ROUTE);
                }
              : undefined
          }
          onUpdateBankDetails={
            correctionRowIds.has(selected.id)
              ? () => {
                  setSelected(null);
                  onScrollToCorrection();
                }
              : undefined
          }
          row={selected}
        />
      ) : null}
    </>
  );
}

/**
 * "Browse shops" returns to the existing (tabs) navigator rather than pushing
 * a second one over Activity. Its own component so only the empty state
 * follows the pathname, never the transaction list.
 */
function ActivityCashbackEmptyState() {
  const tc = useCopy();
  const openLink = useOpenCustomerV2Link();
  return (
    <ActivityEmptyState
      // Shop is unconditional in resolveCustomerServices.
      action={{ label: tc("Browse shops"), onPress: () => openLink("/shops") }}
      body={tc("Shop through GoGoCash and your cashback will show up here.")}
      kind="cashback"
      title={tc("No cashback yet")}
    />
  );
}

function ActivityNotice({
  children,
  testID,
}: {
  readonly children: string;
  readonly testID: string;
}) {
  const { colors } = useTheme();
  const info = v2StatusTone(colors, "info");
  return (
    <View style={[styles.notice, { backgroundColor: info.tint }]} testID={testID}>
      <Info color={info.fg} size={18} weight="duotone" />
      <Text style={[styles.noticeText, { color: colors.ink }]}>{children}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    gap: v2Space.md,
    paddingHorizontal: v2Space.gutter,
  },
  title: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "800",
  },
  stack: {
    gap: v2Space.sm,
  },
  unavailable: {
    alignItems: "flex-start",
    gap: v2Space.xs,
    padding: v2Space.md,
  },
  unavailableTitle: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
  },
  unavailableBody: {
    fontSize: 15,
    lineHeight: 22,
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
    lineHeight: 20,
    fontWeight: "700",
  },
  notice: {
    alignItems: "flex-start",
    borderRadius: v2Shape.strip,
    flexDirection: "row",
    gap: v2Space.xs,
    padding: v2Space.sm,
  },
  noticeText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  pendingStrip: {
    alignItems: "center",
    borderRadius: v2Shape.logo,
    flexDirection: "row",
    gap: v2Space.sm,
    minHeight: 52,
    paddingHorizontal: v2Space.sm,
    paddingVertical: v2Space.xs,
  },
  pendingIcon: {
    alignItems: "center",
    borderRadius: 16,
    height: 32,
    justifyContent: "center",
    width: 32,
  },
  pendingLabel: {
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
  pendingAmount: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  showMoreBox: {
    alignSelf: "center",
    marginTop: v2Space.sm,
  },
  showMore: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: v2Space.lg,
  },
  showMoreText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
  clearChipBox: {
    alignSelf: "flex-start",
  },
  clearChip: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    minHeight: 44,
    paddingHorizontal: v2Space.md,
  },
  clearChipText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  helpCard: {
    paddingHorizontal: v2Space.md,
  },
  segmentBody: {
    gap: v2Space.md,
  },
  hiddenSegment: {
    display: "none",
  },
});
