import { Link } from "expo-router";
import {
  BadgeCheck as BadgeCheckIcon,
  Banknote as BanknoteIcon,
  CalendarDays as CalendarIcon,
  Check as CheckIcon,
  ChevronDown as ChevronDownIcon,
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
  Copy as CopyIcon,
  ExternalLink as ExternalLinkIcon,
  Headphones as HeadphonesIcon,
  HelpCircle as HelpCircleIcon,
  Hourglass as HourglassIcon,
  Search as SearchIcon,
  WalletCards as WalletCardsIcon,
} from "@mobile/theme/icons";
import { useEffect, useRef, useState } from "react";
import {
  Image,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";

import walletNoDataImage from "../../assets/wallet-no-data.png";
import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import { trackWalletViewed } from "@mobile/analytics/events";
import { WalletSkeleton } from "@mobile/components/Skeleton";
import {
  paginateWalletTransactions,
  WALLET_TX_PAGE_SIZE,
} from "@mobile/wallet/transactionPagination";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { resolveWalletSummaryAccessibilityLabel } from "@mobile/account/myCashbackSurfaces";
import { useLinkedMyCashbackAvailableTHB } from "@mobile/account/useProfileWalletAmount";
import {
  WALLET_METRIC_MIN_CARD_WIDTH,
  walletMetricRowIsCramped,
} from "@mobile/account/walletMetricRow";
import { isWalletSummaryShellBlocking } from "@mobile/account/walletSummaryGate";
import {
  resolveWalletHeroMoney,
  resolveWalletIdentity,
} from "@mobile/account/walletIdentity";
import { getMobileEnv } from "@mobile/config/env";
import {
  mapCheckWithdrawToWalletMetrics,
  resolveWalletListCheckMetricExtras,
  type WalletMetricView,
} from "@mobile/api/walletMapper";
import {
  formatWalletTxInfo,
  mapListCheckToWalletTxRows,
  type WalletTxIdentifier,
  type WalletTxRow,
  type WalletTxStatus,
} from "@mobile/api/walletTransactions";
import { isCheckWithdrawResponse, isWalletResourceBlocking } from "@mobile/api/walletTypes";
import {
  AccountPageShell,
  AccountWalletHeroCard,
} from "@mobile/components/AccountPageShell";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { haptics } from "@mobile/lib/haptics";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useSyncProfileSessionFields } from "@mobile/hooks/useSyncProfileSessionFields";
import {
  mobileShellLayout,
  webProfileWalletSummary,
  webWalletAccessibleSummary,
  webWalletCashbackSummary,
  webWalletEmptyState,
  webWalletSupportBanner,
  webWalletTransactionTabs,
} from "@mobile/design/webDesignParity";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";

// Widened to the live view shape so fixture rows and backend-mapped rows
// share one metric card type (fixture literals are assignable to it).
type WalletMetric = WalletMetricView;

export function CustomerWalletScreen() {
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const accountDataSource = getMobileEnv().accountDataSource;
  const session = useMobileSessionSnapshot();
  const profileResource = useCustomerAccountResource({
    enabled: !isDesktop,
    fixtureData: webProfileWalletSummary,
    resourceId: "profile",
  });
  useSyncProfileSessionFields(
    profileResource.data,
    profileResource.requestIdentity,
  );
  const walletResource = useCustomerAccountResource({
    fixtureData: webWalletCashbackSummary,
    resourceId: "wallet",
  });
  // Transaction feed: real earnings + withdrawals from POST /withdraw/list-check
  // in backend mode; the WALLET_TX_ROWS fixture only in fixtures mode (the
  // resource returns fixtureData verbatim when it doesn't fetch).
  const txResource = useCustomerAccountResource({
    fixtureData: WALLET_TX_ROWS,
    resourceId: "walletTransactions",
  });
  const txRows: readonly WalletTxRow[] = Array.isArray(txResource.data)
    ? (txResource.data as readonly WalletTxRow[])
    : mapListCheckToWalletTxRows(txResource.data);
  const linkedMyCashbackTHB = useLinkedMyCashbackAvailableTHB();
  // Money rule: live amounts are backend-derived or zero — the fixture's demo
  // balances must never render as real money. Fixtures mode rejects the guard
  // and stays byte-identical. #1158 — withdrawable GGC/MCB + withdrawn.
  const metricExtras = {
    ...resolveWalletListCheckMetricExtras(txResource.data),
    ...(linkedMyCashbackTHB != null && linkedMyCashbackTHB > 0
      ? { myCashbackWithdrawableTHB: linkedMyCashbackTHB }
      : {}),
  };
  const liveMetrics = isCheckWithdrawResponse(walletResource.data)
    ? mapCheckWithdrawToWalletMetrics(
        walletResource.data,
        webWalletCashbackSummary.metrics,
        metricExtras,
      )
    : walletResource.status === "empty"
      ? mapCheckWithdrawToWalletMetrics(
          { netAmount: 0, netAmountTHB: 0, totalPayoutTHB: 0, totalPayoutUSD: 0 },
          webWalletCashbackSummary.metrics,
          metricExtras,
        )
      : null;
  const walletIdentity = resolveWalletIdentity({
    profile: profileResource.data,
    session,
  });
  const walletHeroMoney = resolveWalletHeroMoney(
    accountDataSource,
    liveMetrics,
  );

  // #1196 — hold the summary until list-check is ready so Total Accumulated
  // never paints withdrawable net, then flips when aggregates arrive.
  const walletSummaryBlocking = isWalletSummaryShellBlocking({
    accountDataSource,
    walletStatus: walletResource.status,
    txStatus: txResource.status,
  });
  const walletShellWhileLoading =
    walletResource.status === "loading" ||
    (accountDataSource === "backend" && txResource.status === "loading");

  // wallet_viewed (PH-2.4): fire once per mount, only after metrics resolve —
  // banded amounts only, never the raw THB figures over the wire as event props.
  const walletViewedFiredRef = useRef(false);
  useEffect(() => {
    if (walletViewedFiredRef.current) return;
    if (walletSummaryBlocking || !liveMetrics) return;
    walletViewedFiredRef.current = true;
    trackWalletViewed(null, {
      balanceTHB: metricExtras.approvedAmountTHB ?? 0,
      pendingTHB: metricExtras.pendingAmountTHB ?? 0,
    });
  }, [
    walletSummaryBlocking,
    liveMetrics,
    metricExtras.approvedAmountTHB,
    metricExtras.pendingAmountTHB,
  ]);

  if (walletSummaryBlocking) {
    const blockingWallet = isWalletResourceBlocking(walletResource.status);
    return (
      <AccountPageShell activeRouteId="wallet" showProfileRail showTitle={false} title={tc("My Wallet")}>
        {isDesktop ? null : <WalletHeader />}
        {walletShellWhileLoading ? <WalletSupportBanner compact={!isDesktop} /> : null}
        <CustomerAccountResourceState
          embedded
          loadingSkeleton={<WalletSkeleton />}
          resource={blockingWallet ? walletResource : txResource}
          resourceLabel={blockingWallet ? "wallet" : "wallet transactions"}
        />
      </AccountPageShell>
    );
  }

  return (
    <AccountPageShell activeRouteId="wallet" showProfileRail showTitle={false} title={tc("My Wallet")}>
      {/* Mobile-only back link + title — on desktop the persistent sidebar replaces it (web parity). */}
      {isDesktop ? null : <WalletHeader />}
      {isDesktop ? null : (
        <AccountWalletHeroCard
          amount={walletHeroMoney.amount}
          avatarUrl={walletIdentity.avatarUrl}
          currency={walletHeroMoney.currency}
          lastUpdated={walletIdentity.lastUpdated}
          maskedId={walletIdentity.maskedId}
          tier={walletIdentity.tier}
          title={walletIdentity.username}
          userId={walletIdentity.userId}
        />
      )}
      <WalletSupportBanner compact={!isDesktop} />
      <WalletCashbackSummary compact={!isDesktop} liveMetrics={liveMetrics} />
      <WalletTransactions
        rows={txRows}
        onRefresh={() => {
          walletResource.retry();
          txResource.retry();
        }}
      />
    </AccountPageShell>
  );
}

// Transactions list with pull-to-refresh. The wallet dashboard re-reads the same
// fixture today (mock build), so onRefresh wires straight to the resource's existing
// refetch (walletResource.retry) — the affordance + wiring is the deliverable. The
// RefreshControl label reuses the existing catalog string `walletTransactionsLoading`
// ("Loading transactions…" -> Thai via reverse-lookup), so no new copy is introduced.
// Fixtures-mode transaction rows (fixtures/mock builds only — in backend mode
// the list comes from POST /withdraw/list-check via mapListCheckToWalletTxRows).
// WalletTxKind/WalletTxStatus/WalletTxRow now live in @mobile/api/walletTransactions.
// Covers every case: earning + withdraw × success / pending / failed, spread across dates so the
// Date Range filter is demonstrable. Tabs 0/1/2 = All / Earning / Withdraw (webWalletTransactionTabs order).

const WALLET_TX_DAY_MS = 86400000;

const WALLET_TX_BASE_TS = 1774656000000; // ~Mar 28, 2026 — anchor for the Date Range presets.

const WALLET_TX_ROWS: readonly WalletTxRow[] = [
  { id: "tx-1", ts: WALLET_TX_BASE_TS, dateLabel: "Mar 28, 2026", brand: "Glow Theory", info: "Vitamin C Serum 30ml", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [], kind: "earn", amount: "+120.00", currency: "THB", status: "success", statusLabel: "Success" },
  { id: "tx-2", ts: WALLET_TX_BASE_TS - 2 * WALLET_TX_DAY_MS, dateLabel: "Mar 26, 2026", brand: "Withdraw to SCB ***1234", info: "Bank transfer", infoIsOrderId: false, infoIsStatusFallback: true, identifiers: [], kind: "withdraw", amount: "-500.00", currency: "THB", status: "pending", statusLabel: "Pending" },
  { id: "tx-3", ts: WALLET_TX_BASE_TS - 4 * WALLET_TX_DAY_MS, dateLabel: "Mar 24, 2026", brand: "Grocery Galaxy", info: "Organic Rice 5kg", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [], kind: "earn", amount: "+45.50", currency: "THB", status: "success", statusLabel: "Success" },
  { id: "tx-4", ts: WALLET_TX_BASE_TS - 8 * WALLET_TX_DAY_MS, dateLabel: "Mar 20, 2026", brand: "Orbit Airways", info: "Bangkok → Chiang Mai", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [], kind: "earn", amount: "+88.00", currency: "THB", status: "pending", statusLabel: "Pending" },
  { id: "tx-5", ts: WALLET_TX_BASE_TS - 14 * WALLET_TX_DAY_MS, dateLabel: "Mar 14, 2026", brand: "Withdraw to PromptPay", info: "Bank transfer", infoIsOrderId: false, infoIsStatusFallback: true, identifiers: [], kind: "withdraw", amount: "-1,000.00", currency: "THB", status: "success", statusLabel: "Success" },
  { id: "tx-6", ts: WALLET_TX_BASE_TS - 20 * WALLET_TX_DAY_MS, dateLabel: "Mar 8, 2026", brand: "Pocket Pantry", info: "Snack Box Assorted", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [], kind: "earn", amount: "+30.00", currency: "THB", status: "failed", statusLabel: "Failed" },
  { id: "tx-7", ts: WALLET_TX_BASE_TS - 30 * WALLET_TX_DAY_MS, dateLabel: "Feb 26, 2026", brand: "Withdraw to SCB ***1234", info: "Rejected by bank", infoIsOrderId: false, infoIsStatusFallback: true, identifiers: [], kind: "withdraw", amount: "-250.00", currency: "THB", status: "failed", statusLabel: "Failed" },
  { id: "tx-8", ts: WALLET_TX_BASE_TS - 44 * WALLET_TX_DAY_MS, dateLabel: "Feb 12, 2026", brand: "Bloom & Beam", info: "Ceramic Vase Set", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [], kind: "earn", amount: "+210.00", currency: "THB", status: "success", statusLabel: "Success" },
  { id: "tx-9", ts: WALLET_TX_BASE_TS - 59 * WALLET_TX_DAY_MS, dateLabel: "Jan 28, 2026", brand: "Quick Cart", info: "Wireless Earbuds Pro", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [], kind: "earn", amount: "+15.00", currency: "THB", status: "pending", statusLabel: "Pending" },
];

function WalletTxIdentifierSlots({
  identifiers,
}: {
  identifiers: readonly WalletTxIdentifier[];
}) {
  const styles = useThemedStyles(createWalletScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const toast = useToast();

  if (identifiers.length === 0) return null;

  return (
    <View style={styles.txIdRow}>
      {identifiers.map((slot, index) => (
        <View key={`${slot.title}:${slot.value}`} style={styles.txIdSlot}>
          {index > 0 ? <Text style={styles.txIdSep}>|</Text> : null}
          <Text numberOfLines={1} style={styles.txInfo}>
            {`${tc(slot.title)} : ${slot.value}`}
          </Text>
          <MotionPressable
            accessibilityLabel={`${tc("Copied to clipboard")} ${tc(slot.title)}`}
            accessibilityRole="button"
            hitSlop={12}
            onPress={() => {
              void copyToClipboard(slot.value).then((copied) => {
                if (!copied) return;
                toast.show(tc("Copied to clipboard"));
                void haptics.success();
              });
            }}
            pressScale={0.96}
          >
            <CopyIcon
              color={colors.muted}
              size={14}
              strokeWidth={typography.iconStrokeWidth}
            />
          </MotionPressable>
        </View>
      ))}
    </View>
  );
}

function WalletTransactions({
  rows: allRows,
  onRefresh,
}: {
  rows: readonly WalletTxRow[];
  onRefresh: () => void;
}) {
  const styles = useThemedStyles(createWalletScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const [activeTab, setActiveTab] = useState(0);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | WalletTxStatus>("all");
  const [dateDays, setDateDays] = useState<number>(0);
  const [openFilter, setOpenFilter] = useState<"date" | "status" | null>(null);
  const [page, setPage] = useState(1);

  // Date-window anchor: newest row (live data) rather than the mock's fixed base.
  const maxTs = allRows.length ? Math.max(...allRows.map((row) => row.ts)) : Date.now();

  // Tab → kind, plus the Search / Status / Date Range filters (web parity: substring + status + day window).
  const rows = allRows.filter((row) => {
    if (activeTab === 1 && row.kind !== "earn") return false;
    if (activeTab === 2 && row.kind !== "withdraw") return false;
    if (statusFilter !== "all" && row.status !== statusFilter) return false;
    if (dateDays > 0 && row.ts < maxTs - dateDays * WALLET_TX_DAY_MS) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const idBlob = row.identifiers.map((id) => id.value).join(" ");
      const blob =
        `${row.brand} ${row.info} ${idBlob} ${row.statusLabel} ${row.amount} ${row.currency}`.toLowerCase();
      if (!blob.includes(q)) return false;
    }
    return true;
  });

  // Paging is DERIVED, never just stored (#1340). `rows` is recomputed from the
  // tab + search + status + date filters on every render, so a filter that
  // shrinks the result set below the current page would otherwise render an
  // empty page until an effect corrected it. Clamping here makes that state
  // unrepresentable; the filter handlers additionally send the shopper back to
  // page 1, which is what they expect after changing a filter.
  const { pageCount, pageRows, safePage } = paginateWalletTransactions(rows, page);
  const showPagination = rows.length > WALLET_TX_PAGE_SIZE;

  // Every filter mutation funnels through here so no caller can forget to
  // reset the page — the class of bug that leaves a shopper on page 3 of a
  // one-page result.
  const applyFilter = (mutate: () => void) => {
    mutate();
    setPage(1);
  };
  const goToPage = (next: number) => {
    setPage(Math.min(Math.max(next, 1), pageCount));
  };

  // Status + Date Range are tap-to-open dropdowns (web parity: a real <Select>). The pill
  // shows the current choice; tapping opens a menu of options to pick from.
  const statusOptions: { label: string; value: "all" | WalletTxStatus }[] = [
    { label: tc("All statuses"), value: "all" },
    { label: tc("Success"), value: "success" },
    { label: tc("Pending"), value: "pending" },
    { label: tc("Failed"), value: "failed" },
  ];
  const dateOptions: { label: string; value: number }[] = [
    { label: tc("All time"), value: 0 },
    { label: tc("Last 7 days"), value: 7 },
    { label: tc("Last 30 days"), value: 30 },
  ];
  const statusPillLabel =
    statusFilter === "all"
      ? tc("Status")
      : statusFilter === "success"
        ? tc("Success")
        : statusFilter === "pending"
          ? tc("Pending")
          : tc("Failed");
  const datePillLabel =
    dateDays === 0 ? tc("Date Range") : dateDays === 7 ? tc("Last 7 days") : tc("Last 30 days");

  return (
    <View style={styles.transactionArea}>
      <View accessibilityRole="tablist" style={styles.tabStrip}>
        {webWalletTransactionTabs.map((tab, index) => {
          const selected = index === activeTab;
          return (
            <MotionPressable
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              hoverLift={false}
              key={tab}
              onPress={() => applyFilter(() => setActiveTab(index))}
              pressScale={0.98}
              style={[styles.tabButton, selected ? styles.tabButtonActive : null]}
            >
              <Text
                numberOfLines={1}
                style={[styles.tabButtonText, selected ? styles.tabButtonTextActive : null]}
              >
                {tc(tab)}
              </Text>
            </MotionPressable>
          );
        })}
      </View>
      <View style={styles.filterRow}>
        <View style={styles.searchPill}>
          <SearchIcon color={colors.muted} size={18} strokeWidth={typography.iconStrokeWidth} />
          <TextInput
            onChangeText={(next) => applyFilter(() => setSearch(next))}
            placeholder={tc("Search")}
            placeholderTextColor={colors.muted}
            style={styles.searchInput}
            value={search}
          />
        </View>
        <FilterPill icon="calendar" label={datePillLabel} onPress={() => setOpenFilter("date")} />
        <FilterPill icon="status" label={statusPillLabel} onPress={() => setOpenFilter("status")} />
      </View>
      <ScrollView
        contentContainerStyle={styles.tableScrollContent}
        refreshControl={
          <RefreshControl
            onRefresh={onRefresh}
            refreshing={false}
            title={tc("Loading transactions…")}
          />
        }
        style={styles.tableShell}
      >
        {rows.length === 0 ? (
          <View style={styles.emptyWallet}>
            <Image
              alt={tc("Wallet empty state illustration")}
              resizeMode="contain"
              source={walletNoDataImage}
              style={styles.emptyImage}
            />
            <Text style={styles.emptyTitle}>{tc(webWalletEmptyState.title)}</Text>
            <Text style={styles.emptySubtitle}>{tc(webWalletEmptyState.subtitle)}</Text>
          </View>
        ) : (
          <View style={styles.txList}>
            {pageRows.map((row) => (
              <View key={row.id} style={styles.txRow}>
                <View style={styles.txLeft}>
                  <Text numberOfLines={1} style={styles.txBrand}>
                    {row.brand}
                  </Text>
                  <Text numberOfLines={1} style={styles.txMeta}>
                    {`${row.dateLabel} · ${row.kind === "earn" ? tc("Earn") : tc("Withdraw")}`}
                  </Text>
                  {row.info ? (
                    <Text numberOfLines={1} style={styles.txInfo}>
                      {formatWalletTxInfo(row, tc)}
                    </Text>
                  ) : null}
                  <WalletTxIdentifierSlots identifiers={row.identifiers} />
                </View>
                <View style={styles.txRight}>
                  <Text
                    style={[
                      styles.txAmount,
                      row.kind === "earn" ? styles.txAmountEarn : styles.txAmountWithdraw,
                    ]}
                  >
                    {`${row.amount} ${row.currency}`}
                  </Text>
                  <View style={[styles.txStatusPill, walletStatusPillStyle(row.status, styles)]}>
                    <Text style={[styles.txStatusText, walletStatusTextStyle(row.status, styles)]}>
                      {tc(row.statusLabel)}
                    </Text>
                  </View>
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
      {/* Outside the list ScrollView on purpose: the controls must not scroll
          away, and AccountPageShell already pads bottomNavClearance so they
          clear the iOS bottom nav and home indicator (#1340). */}
      {showPagination ? (
        <View accessibilityRole="toolbar" style={styles.txPagination}>
          <MotionPressable
            accessibilityLabel={tc("Previous page")}
            accessibilityRole="button"
            accessibilityState={{ disabled: safePage <= 1 }}
            disabled={safePage <= 1}
            hoverLift={false}
            onPress={() => goToPage(safePage - 1)}
            pressScale={0.98}
            style={[
              styles.txPageButton,
              safePage <= 1 ? styles.txPageButtonDisabled : null,
            ]}
          >
            <ChevronLeftIcon
              color={safePage <= 1 ? colors.muted : colors.ink}
              size={18}
              strokeWidth={typography.iconStrokeWidth}
            />
          </MotionPressable>
          <Text style={styles.txPageLabel}>
            {`${tc("Page")} ${safePage} / ${pageCount}`}
          </Text>
          <MotionPressable
            accessibilityLabel={tc("Next page")}
            accessibilityRole="button"
            accessibilityState={{ disabled: safePage >= pageCount }}
            disabled={safePage >= pageCount}
            hoverLift={false}
            onPress={() => goToPage(safePage + 1)}
            pressScale={0.98}
            style={[
              styles.txPageButton,
              safePage >= pageCount ? styles.txPageButtonDisabled : null,
            ]}
          >
            <ChevronRightIcon
              color={safePage >= pageCount ? colors.muted : colors.ink}
              size={18}
              strokeWidth={typography.iconStrokeWidth}
            />
          </MotionPressable>
        </View>
      ) : null}
      <Modal
        animationType="fade"
        onRequestClose={() => setOpenFilter(null)}
        transparent
        visible={openFilter !== null}
      >
        <View style={styles.dropdownRoot}>
          <MotionPressable
            accessibilityLabel={tc("Close")}
            hoverLift={false}
            onPress={() => setOpenFilter(null)}
            pressScale={1}
            style={styles.dropdownBackdrop}
          />
          <View style={styles.dropdownMenu}>
            <Text style={styles.dropdownTitle}>
              {openFilter === "status" ? tc("Status") : tc("Date Range")}
            </Text>
            {openFilter === "status"
              ? statusOptions.map((opt) => (
                  <WalletFilterOption
                    key={opt.value}
                    label={opt.label}
                    onSelect={() => {
                      applyFilter(() => setStatusFilter(opt.value));
                      setOpenFilter(null);
                    }}
                    selected={statusFilter === opt.value}
                  />
                ))
              : dateOptions.map((opt) => (
                  <WalletFilterOption
                    key={opt.value}
                    label={opt.label}
                    onSelect={() => {
                      applyFilter(() => setDateDays(opt.value));
                      setOpenFilter(null);
                    }}
                    selected={dateDays === opt.value}
                  />
                ))}
          </View>
        </View>
      </Modal>
    </View>
  );
}

function WalletFilterOption({
  label,
  onSelect,
  selected,
}: {
  label: string;
  onSelect: () => void;
  selected: boolean;
}) {
  const styles = useThemedStyles(createWalletScreenStyles);
  const { colors } = useTheme();
  return (
    <MotionPressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      hoverLift={false}
      onPress={onSelect}
      pressScale={0.98}
      style={styles.dropdownOption}
    >
      <Text style={[styles.dropdownOptionText, selected ? styles.dropdownOptionTextSelected : null]}>
        {label}
      </Text>
      {selected ? (
        <CheckIcon color={colors.primaryDark} size={18} strokeWidth={typography.iconStrokeWidth} />
      ) : null}
    </MotionPressable>
  );
}

function walletStatusPillStyle(status: WalletTxStatus, styles: ReturnType<typeof createWalletScreenStyles>) {
  return status === "success"
    ? styles.txStatusPillSuccess
    : status === "pending"
      ? styles.txStatusPillPending
      : styles.txStatusPillFailed;
}

function walletStatusTextStyle(status: WalletTxStatus, styles: ReturnType<typeof createWalletScreenStyles>) {
  return status === "success"
    ? styles.txStatusTextSuccess
    : status === "pending"
      ? styles.txStatusTextPending
      : styles.txStatusTextFailed;
}

function WalletHeader() {
  const styles = useThemedStyles(createWalletScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const [backHovered, setBackHovered] = useState(false);

  return (
    <View style={styles.walletHeader}>
      <Link asChild href="/profile">
        <MotionPressable
          accessibilityLabel={tc("Back to Profile")}
          hitSlop={{ bottom: 8, left: 8, right: 8, top: 8 }}
          hoverLift={false}
          onHoverIn={() => setBackHovered(true)}
          onHoverOut={() => setBackHovered(false)}
          pressScale={0.98}
          style={StyleSheet.flatten([
            styles.backButton,
            backHovered ? styles.backButtonHovered : null,
          ])}
        >
          <ChevronLeftIcon
            color={colors.accent}
            size={28}
            strokeWidth={typography.iconStrokeWidth}
          />
        </MotionPressable>
      </Link>
      <Text style={styles.walletHeaderTitle}>{tc("My Wallet")}</Text>
    </View>
  );
}

function WalletSupportBanner({ compact }: { compact: boolean }) {
  const styles = useThemedStyles(createWalletScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <View style={styles.supportBanner}>
      <HeadphonesIcon color={colors.ink} size={32} strokeWidth={typography.iconStrokeWidth} />
      <View style={styles.supportCopy}>
        <Text style={styles.supportLine}>{tc(webWalletSupportBanner.line1)}</Text>
        <Text style={styles.supportLine}>{tc(webWalletSupportBanner.line2)}</Text>
      </View>
      <Link asChild href="https://lin.ee/7om5sAr">
        <MotionPressable
          pressScale={0.98}
          style={StyleSheet.flatten([
            styles.supportContactCard,
            compact ? styles.supportContactCardCompact : null,
          ])}
        >
          <View style={[styles.lineBadge, compact ? styles.lineBadgeCompact : null]}>
            <Text style={styles.lineBadgeText}>LINE</Text>
          </View>
          <View style={styles.supportContactCopy}>
            <Text
              numberOfLines={compact ? 1 : undefined}
              style={[
                styles.supportContactTitle,
                compact ? styles.supportContactTitleCompact : null,
              ]}
            >
              {tc(webWalletSupportBanner.title)}
            </Text>
            <Text
              style={[
                styles.supportContactSubtitle,
                compact ? styles.supportContactSubtitleCompact : null,
              ]}
            >
              {tc(webWalletSupportBanner.subtitle)}
            </Text>
          </View>
          <ExternalLinkIcon
            color="#7EA3CA"
            size={compact ? 18 : 20}
            strokeWidth={typography.iconStrokeWidth}
          />
        </MotionPressable>
      </Link>
    </View>
  );
}

// #1158 — help lines match the four wallet metric rows.
const cashbackHelpLines = [
  "Total accumulated cashback from all confirmed transactions.",
  "GoGoCash balance you can withdraw now.",
  "Linked MyCashback balance you can withdraw with the toggle.",
  "Cashback you've already withdrawn to your wallet or bank.",
] as const;

function WalletCashbackSummary({
  compact,
  liveMetrics,
}: {
  compact: boolean;
  liveMetrics: WalletMetricView[] | null;
}) {
  const styles = useThemedStyles(createWalletScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const [helpOpen, setHelpOpen] = useState(false);
  const [metricRowWidth, setMetricRowWidth] = useState<number | null>(null);
  const metrics = liveMetrics ?? webWalletCashbackSummary.metrics;
  const featuredMetric = metrics.find((metric) => metric.primary) ?? metrics[0];
  const secondaryMetrics = metrics.filter((metric) => metric !== featuredMetric);
  // The featured lifetime total gets the full row. Mobile keeps the remaining
  // balances compact; desktop only stacks them when three cards cannot fit.
  const useCompact =
    compact || walletMetricRowIsCramped(metricRowWidth, secondaryMetrics.length);
  return (
    <View
      // #810 — the design-parity label embeds the fixture total ("Total Cashback
      // Available: 3,180.24"). Sighted users see the live metrics below; a
      // screen-reader user was read the fixture instead. Live builds get a label
      // that names the card and leaves the amounts to the card's real contents.
      accessibilityLabel={resolveWalletSummaryAccessibilityLabel(
        getMobileEnv().accountDataSource,
        webWalletAccessibleSummary
      )}
      style={styles.cashbackSummaryCard}
      testID="wallet-dashboard"
    >
      <View style={styles.cashbackHeader}>
        <View style={styles.cashbackHeaderCopy}>
          <Text style={styles.cashbackTitle}>{tc(webWalletCashbackSummary.title)}</Text>
          <Text style={styles.cashbackSubtitle}>{tc(webWalletCashbackSummary.subtitle)}</Text>
        </View>
        <MotionPressable
          accessibilityLabel={tc("Explain total, withdrawable, and withdrawn cashback")}
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => setHelpOpen((isOpen) => !isOpen)}
          pressScale={0.96}
          style={styles.cashbackHelpButton}
        >
          <HelpCircleIcon color={colors.primaryDark} size={20} strokeWidth={2} />
        </MotionPressable>
      </View>
      {helpOpen ? (
        <View style={styles.cashbackHelpPanel}>
          {cashbackHelpLines.map((line) => (
            <Text key={line} style={styles.cashbackHelpLine}>
              • {tc(line)}
            </Text>
          ))}
        </View>
      ) : null}
      <View style={styles.walletMetricLayout}>
        {featuredMetric ? (
          <WalletMetricCard
            compact={false}
            featured
            featuredCompact={compact}
            metric={featuredMetric}
          />
        ) : null}
        <View
          onLayout={(event) => {
            const { width } = event.nativeEvent.layout;
            setMetricRowWidth((current) => (current === width ? current : width));
          }}
          style={useCompact ? styles.walletMetricColumn : styles.walletMetricRow}
        >
          {secondaryMetrics.map((metric) => (
            <WalletMetricCard compact={useCompact} key={metric.label} metric={metric} />
          ))}
        </View>
      </View>
    </View>
  );
}

function WalletMetricCard({
  compact,
  featured = false,
  featuredCompact = false,
  metric,
}: {
  compact: boolean;
  featured?: boolean;
  featuredCompact?: boolean;
  metric: WalletMetric;
}) {
  const styles = useThemedStyles(createWalletScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  // Icon selection keys off the raw English label (a stable discriminant), not the translated copy.
  const Icon =
    metric.label === "Total Accumulated" || metric.label === "Total Cashback"
      ? WalletCardsIcon
      : metric.label === "Withdrawable — GoGoCash" ||
          metric.label === "Withdrawable — MyCashback" ||
          metric.label === "Pending Cashback"
        ? HourglassIcon
        : BanknoteIcon;

  // #1226 — the card that says "you can withdraw now" had no way to act on it;
  // the only Withdraw affordances were the hero panel and the account dropdown.
  // Gate on the unformatted figure, never on `metric.amount` (locale-formatted).
  // A zero balance gets no CTA rather than a dead-end tap. The minimum-withdraw
  // rule stays where it is enforced with server data — /withdraw resolves it
  // from the fee doc (`resolveWithdrawFeeAndMin`), so duplicating a threshold
  // here would be a second, drifting copy of a money rule.
  const showWithdrawCta =
    metric.label === "Withdrawable — GoGoCash" &&
    (metric.amountTHB === undefined || metric.amountTHB > 0);
  const metricTestID =
    metric.label === "Withdrawable — GoGoCash"
      ? "wallet-metric-gogocash"
      : metric.label === "Withdrawable — MyCashback"
        ? "wallet-metric-mycashback"
        : undefined;

  const metricContent = (
    <>
      <View style={[styles.metricTopRow, compact ? styles.metricTopRowCompact : null]}>
        <View
          style={[
            styles.metricIcon,
            metric.primary ? styles.metricIconPrimary : null,
            compact ? styles.metricIconCompact : null,
            featured ? styles.metricIconFeatured : null,
          ]}
        >
          <Icon
            color={metric.primary ? colors.white : colors.primaryDark}
            size={featured ? 22 : compact ? 16 : 20}
            strokeWidth={typography.iconStrokeWidth}
          />
        </View>
        <View style={styles.metricCopy}>
          <Text
            numberOfLines={2}
            style={[
              styles.metricLabel,
              compact ? styles.metricLabelCompact : null,
              featured ? styles.metricLabelFeatured : null,
            ]}
          >
            {featured ? tc("Lifetime cashback") : tc(metric.label)}
          </Text>
          {featured || !compact ? (
            <Text style={[styles.metricHint, featured ? styles.metricHintFeatured : null]}>
              {tc(metric.hint)}
            </Text>
          ) : null}
        </View>
      </View>
      <View
        style={
          featured
            ? styles.metricAmountRowFeatured
            : compact
              ? styles.metricAmountRowCompact
              : styles.metricAmountRow
        }
      >
        <Text
          adjustsFontSizeToFit
          numberOfLines={1}
          style={[
            styles.metricAmount,
            compact ? styles.metricAmountCompact : null,
            featured ? styles.metricAmountFeatured : null,
            featuredCompact ? styles.metricAmountFeaturedCompact : null,
          ]}
        >
          {metric.amount}
        </Text>
        <Text
          style={[
            styles.metricCurrency,
            compact ? styles.metricCurrencyCompact : null,
            featured ? styles.metricCurrencyFeatured : null,
          ]}
        >
          {metric.currency}
        </Text>
      </View>
    </>
  );

  return (
    <View
      style={[
        styles.metricCard,
        !featured && !compact ? styles.metricCardRowItem : null,
        metric.primary ? styles.metricCardPrimary : null,
        compact ? styles.metricCardCompact : null,
        featured ? styles.metricCardFeatured : null,
      ]}
      testID={metricTestID}
    >
      {compact ? <View style={styles.metricCompactContent}>{metricContent}</View> : metricContent}
      {featured ? (
        <View style={styles.metricTrustPill}>
          <BadgeCheckIcon
            color={colors.primaryDark}
            size={16}
            strokeWidth={typography.iconStrokeWidth}
          />
          <Text style={styles.metricTrustText}>{tc("Confirmed earnings")}</Text>
        </View>
      ) : null}
      {showWithdrawCta ? (
        <Link asChild href="/withdraw">
          <MotionPressable
            accessibilityLabel={tc("Withdraw")}
            accessibilityRole="link"
            pressScale={0.98}
            style={StyleSheet.flatten([
              styles.metricWithdrawButton,
              compact ? styles.metricWithdrawButtonCompact : null,
            ])}
          >
            <Text style={styles.metricWithdrawText}>{tc("Withdraw")}</Text>
          </MotionPressable>
        </Link>
      ) : null}
    </View>
  );
}

function FilterPill({
  icon,
  label,
  onPress,
}: {
  icon: "calendar" | "search" | "status";
  label: string;
  onPress?: () => void;
}) {
  const styles = useThemedStyles(createWalletScreenStyles);
  const { colors } = useTheme();
  const Icon =
    icon === "search" ? SearchIcon : icon === "calendar" ? CalendarIcon : ChevronDownIcon;

  return (
    <MotionPressable
      accessibilityRole="button"
      hitSlop={8}
      onPress={onPress}
      pressScale={0.98}
      style={styles.filterPill}
    >
      <Icon color={colors.muted} size={18} strokeWidth={typography.iconStrokeWidth} />
      <Text numberOfLines={1} style={styles.filterText}>
        {label}
      </Text>
    </MotionPressable>
  );
}

function createWalletScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
  walletHeader: {
    alignItems: "center",
    borderBottomColor: "#C9D9E8",
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: spacing.sm,
    marginHorizontal: -spacing.md,
    marginTop: -spacing.md,
    minHeight: 64,
    paddingHorizontal: spacing.md,
  },
  backButton: {
    alignItems: "center",
    backgroundColor: "transparent",
    height: 40,
    justifyContent: "center",
    width: 34,
  },
  backButtonHovered: {
    backgroundColor: pickThemed(colors, "rgba(0, 100, 214, 0.08)", "rgba(0, 204, 153, 0.12)"),
    borderRadius: 12,
  },
  walletHeaderTitle: {
    color: colors.accent,
    fontFamily: typography.family,
    fontSize: 22,
    fontWeight: "700",
  },
  supportBanner: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.lg,
    borderWidth: 1,
    boxShadow: shadows.cardCss,
    gap: spacing.md,
    padding: spacing.lg,
  },
  supportCopy: {
    gap: spacing.xs,
  },
  supportLine: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 18,
    lineHeight: 28,
  },
  supportContactCard: {
    alignItems: "center",
    backgroundColor: colors.background,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    boxShadow: "0 4px 14px rgba(16, 53, 34, 0.06)",
    flexDirection: "row",
    gap: spacing.md,
    minHeight: 72,
    paddingHorizontal: spacing.md,
  },
  // Mobile: tighter badge/type/gaps so the Thai title fits on one line.
  supportContactCardCompact: {
    gap: spacing.sm,
    minHeight: 60,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
  },
  lineBadge: {
    alignItems: "center",
    backgroundColor: pickThemed(colors, "#D5F4EF", colors.primarySoft),
    borderRadius: radii.sm,
    height: 48,
    justifyContent: "center",
    width: 48,
  },
  lineBadgeCompact: {
    flexShrink: 0,
    height: 40,
    width: 40,
  },
  lineBadgeText: {
    color: "#06C755",
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "800",
  },
  supportContactCopy: {
    flex: 1,
    gap: 2,
  },
  supportContactTitle: {
    color: pickThemed(colors, "#1B3854", colors.ink),
    fontFamily: typography.family,
    fontSize: 18,
    fontWeight: "700",
  },
  supportContactTitleCompact: {
    fontSize: 15,
    lineHeight: 20,
  },
  supportContactSubtitle: {
    color: pickThemed(colors, "#6E88A5", colors.muted),
    fontFamily: typography.family,
    fontSize: typography.body,
  },
  supportContactSubtitleCompact: {
    fontSize: 12,
    lineHeight: 16,
  },
  cashbackSummaryCard: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.lg,
    borderWidth: 1,
    boxShadow: shadows.cardCss,
    gap: spacing.lg,
    padding: spacing.lg,
  },
  cashbackHeader: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: spacing.md,
  },
  cashbackHeaderCopy: {
    flex: 1,
    gap: spacing.sm,
  },
  cashbackTitle: {
    color: pickThemed(colors, "#314761", colors.ink),
    fontFamily: typography.family,
    fontSize: 24,
    fontWeight: "800",
  },
  cashbackSubtitle: {
    color: pickThemed(colors, "#7289A0", colors.muted),
    fontFamily: typography.family,
    fontSize: typography.body,
    lineHeight: 24,
  },
  cashbackHelpButton: {
    alignItems: "center",
    backgroundColor: colors.primarySoft,
    borderColor: pickThemed(colors, "rgba(0, 170, 128, 0.18)", colors.borderStrong),
    borderRadius: radii.chip,
    borderWidth: 1,
    flexShrink: 0,
    height: 40,
    justifyContent: "center",
    width: 40,
  },
  // Help panel mirrors the withdraw screen's helpPanel/helpLine treatment.
  cashbackHelpPanel: {
    backgroundColor: colors.background,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    gap: 6,
    padding: spacing.md,
  },
  cashbackHelpLine: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 13,
    lineHeight: 19,
  },
  walletMetricLayout: {
    gap: spacing.sm,
  },
  // Desktop: three secondary cards share one row below the featured lifetime total.
  walletMetricRow: {
    alignItems: "stretch",
    flexDirection: "row",
    gap: spacing.sm,
  },
  // Compact: the four cards stack one per row — columns at phone width wrapped
  // the Thai labels and clipped the amounts. #1226 — desktop uses this too when
  // its pane is too narrow to seat them side by side.
  walletMetricColumn: {
    flexDirection: "column",
    gap: spacing.sm,
  },
  metricCard: {
    backgroundColor: colors.fieldMuted,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    gap: spacing.md,
    // #1226 — flex:1 with no floor let four cards squeeze to ~115px, which broke
    // the labels mid-word. The row switches to the stacked layout before any card
    // is pushed under this.
    minWidth: WALLET_METRIC_MIN_CARD_WIDTH,
    padding: spacing.md,
  },
  // Equal-width flex belongs only to the horizontal desktop row. Applying it
  // in the compact column makes flex control card height and lets the CTA
  // overflow into the next balance card.
  metricCardRowItem: {
    flex: 1,
  },
  metricCardFeatured: {
    backgroundColor: pickThemed(colors, "#F0FBF8", colors.primarySoft),
    borderColor: pickThemed(colors, "rgba(0, 170, 128, 0.28)", colors.borderStrong),
    boxShadow: "0 12px 28px rgba(0, 93, 70, 0.08)",
    flexShrink: 0,
    gap: spacing.md,
    minWidth: 0,
    padding: spacing.lg,
  },
  // Compact card is itself a row: [icon | label] … [amount currency]. Tight
  // paddings + the original compact type scale — the amount block is fixed
  // content, so every point saved here goes to the label column.
  // #1226 — secondary to the hero's Withdraw CTA: same pill geometry, smaller,
  // so the card gains an action without competing with the primary panel above.
  metricWithdrawButton: {
    alignItems: "center",
    backgroundColor: colors.primary,
    borderRadius: radii.chip,
    justifyContent: "center",
    minHeight: 40,
    // Web: suppress the orange UA focus outline; the pill conveys the action.
    outlineColor: "transparent",
    outlineWidth: 0,
    paddingHorizontal: spacing.md,
    width: "100%",
  },
  // Compact cards are a single row, so the CTA needs its own line and no stretch.
  metricWithdrawButtonCompact: {
    alignSelf: "stretch",
    minHeight: 36,
  },
  metricWithdrawText: {
    color: colors.white,
    fontFamily: typography.family,
    fontSize: 14,
    fontWeight: "600",
  },
  metricCardCompact: {
    gap: spacing.sm,
    minWidth: 0,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
  },
  metricCompactContent: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.sm,
    width: "100%",
  },
  metricTopRowCompact: {
    alignItems: "center",
    flex: 1,
    gap: spacing.sm,
  },
  metricIconCompact: {
    borderRadius: radii.sm,
    height: 30,
    width: 30,
  },
  metricIconFeatured: {
    borderRadius: 14,
    height: 48,
    width: 48,
  },
  // Normal-weight label — in the compact row only the amount + currency carry
  // the bold emphasis (design feedback 2026-07-10).
  metricLabelCompact: {
    fontSize: 13,
    fontWeight: "400",
    lineHeight: 17,
  },
  metricLabelFeatured: {
    fontSize: 16,
    fontWeight: "700",
    lineHeight: 22,
  },
  metricAmountRowCompact: {
    alignItems: "baseline",
    flexDirection: "row",
    flexShrink: 0,
    gap: spacing.xs,
    marginLeft: "auto",
  },
  metricAmountCompact: {
    fontSize: 18,
  },
  metricCurrencyCompact: {
    fontSize: 11,
  },
  metricCardPrimary: {
    backgroundColor: pickThemed(colors, "#F0FBF8", colors.primarySoft),
    borderColor: "rgba(0, 204, 153, 0.25)",
  },
  metricTopRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: spacing.md,
  },
  metricIcon: {
    flexShrink: 0,
    alignItems: "center",
    backgroundColor: pickThemed(colors, "#EEF9FA", colors.card),
    borderRadius: radii.sm,
    height: 42,
    justifyContent: "center",
    width: 42,
  },
  metricIconPrimary: {
    backgroundColor: colors.primaryDark,
  },
  metricCopy: {
    flex: 1,
    gap: 4,
    minWidth: 0,
  },
  metricLabel: {
    color: pickThemed(colors, "#1B3854", colors.ink),
    fontFamily: typography.family,
    fontSize: 18,
    fontWeight: "700",
  },
  metricHint: {
    color: pickThemed(colors, "#7289A0", colors.muted),
    fontFamily: typography.family,
    fontSize: typography.body,
    lineHeight: 22,
  },
  metricHintFeatured: {
    fontSize: 14,
    lineHeight: 20,
  },
  metricAmountRow: {
    alignItems: "baseline",
    flexDirection: "row",
    gap: spacing.xs,
    justifyContent: "flex-end",
    marginTop: "auto",
    width: "100%",
  },
  metricAmountRowFeatured: {
    alignItems: "baseline",
    flexDirection: "row",
    gap: spacing.xs,
  },
  metricAmount: {
    color: colors.primaryDark,
    fontFamily: typography.family,
    fontSize: 28,
    fontWeight: "800",
    textAlign: "right",
  },
  metricAmountFeatured: {
    fontSize: 40,
    lineHeight: 48,
    textAlign: "left",
  },
  metricAmountFeaturedCompact: {
    fontSize: 34,
    lineHeight: 42,
  },
  metricCurrency: {
    color: colors.primaryDark,
    fontFamily: typography.family,
    fontSize: typography.body,
    fontWeight: "600",
    textAlign: "right",
  },
  metricCurrencyFeatured: {
    fontSize: 14,
    paddingBottom: 5,
    textAlign: "left",
  },
  metricTrustPill: {
    alignItems: "center",
    alignSelf: "flex-start",
    backgroundColor: pickThemed(colors, "#DDF7EF", colors.field),
    borderRadius: radii.chip,
    flexDirection: "row",
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  metricTrustText: {
    color: colors.primaryDark,
    fontFamily: typography.family,
    fontSize: 12,
    fontWeight: "600",
  },
  transactionArea: {
    gap: spacing.md,
    width: "100%",
  },
  tabStrip: {
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: spacing.sm,
  },
  tabButton: {
    alignItems: "center",
    backgroundColor: colors.fieldMuted,
    borderBottomColor: "transparent",
    borderBottomWidth: 2,
    borderTopLeftRadius: radii.md,
    borderTopRightRadius: radii.md,
    flex: 1,
    justifyContent: "center",
    minHeight: 44,
    outlineColor: "transparent",
    outlineWidth: 0,
    overflow: "hidden",
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.md,
  },
  tabButtonActive: {
    backgroundColor: colors.card,
    borderBottomColor: colors.primary,
  },
  // Normal weight — the mint underline + color already mark the active tab
  // (design feedback 2026-07-10, same treatment as the quest tab strip).
  tabButtonText: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.caption,
    fontWeight: "400",
    textAlign: "center",
  },
  tabButtonTextActive: {
    color: colors.primaryDark,
  },
  filterRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  filterPill: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.chip,
    borderWidth: 1,
    flexDirection: "row",
    gap: spacing.xs,
    minHeight: 48,
    minWidth: 120,
    outlineColor: "transparent",
    outlineWidth: 0,
    paddingHorizontal: spacing.md,
  },
  searchPill: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.chip,
    borderWidth: 1,
    flexBasis: 170,
    flexDirection: "row",
    flexGrow: 1,
    gap: spacing.xs,
    minHeight: 48,
    paddingHorizontal: spacing.md,
  },
  searchInput: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    fontSize: typography.caption,
    outlineColor: "transparent",
    outlineWidth: 0,
    paddingVertical: 0,
  },
  filterText: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.caption,
  },
  dropdownRoot: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
    padding: 24,
  },
  dropdownBackdrop: {
    backgroundColor: "rgba(0, 0, 0, 0.35)",
    bottom: 0,
    left: 0,
    outlineColor: "transparent",
    outlineWidth: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  dropdownMenu: {
    backgroundColor: colors.card,
    borderRadius: 16,
    boxShadow: shadows.cardCss,
    maxWidth: 340,
    padding: 8,
    width: "100%",
  },
  dropdownTitle: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.caption,
    fontWeight: "600",
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  dropdownOption: {
    alignItems: "center",
    borderRadius: 10,
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 44,
    outlineColor: "transparent",
    outlineWidth: 0,
    paddingHorizontal: 12,
  },
  dropdownOptionText: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.body,
  },
  dropdownOptionTextSelected: {
    color: colors.primaryDark,
    fontWeight: "700",
  },
  txList: {
    backgroundColor: colors.card,
    width: "100%",
  },
  txRow: {
    alignItems: "center",
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 14,
  },
  txLeft: {
    flex: 1,
    gap: 3,
  },
  txBrand: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.body,
    fontWeight: "600",
  },
  txMeta: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.caption,
  },
  txInfo: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.caption,
    flexShrink: 1,
  },
  txIdRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
    maxWidth: "100%",
  },
  txIdSlot: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 1,
    gap: 4,
    minWidth: 0,
  },
  txIdSep: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.caption,
    marginHorizontal: 2,
  },
  txRight: {
    alignItems: "flex-end",
    gap: 6,
  },
  txAmount: {
    fontFamily: typography.family,
    fontSize: typography.body,
    fontWeight: "700",
  },
  txAmountEarn: {
    color: "#00B14F",
  },
  txAmountWithdraw: {
    color: pickThemed(colors, "#C0392B", colors.danger),
  },
  txStatusPill: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  // Normal weight — the pill's tinted background already carries the emphasis
  // (design feedback 2026-07-10).
  txStatusText: {
    fontFamily: typography.family,
    fontSize: 12,
    fontWeight: "400",
  },
  txStatusPillSuccess: {
    backgroundColor: pickThemed(colors, "#E6F7ED", colors.primarySoft),
  },
  txStatusTextSuccess: {
    color: "#00B14F",
  },
  txStatusPillPending: {
    backgroundColor: pickThemed(colors, "#FFF4E5", colors.warningSoft),
  },
  txStatusTextPending: {
    color: pickThemed(colors, "#B26A00", "#E8B057"),
  },
  txStatusPillFailed: {
    backgroundColor: pickThemed(colors, "#FDECEC", "rgba(248, 113, 113, 0.16)"),
  },
  txStatusTextFailed: {
    color: pickThemed(colors, "#C0392B", colors.danger),
  },
  tableShell: {
    backgroundColor: colors.fieldMuted,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    boxShadow: shadows.cardCss,
    overflow: "hidden",
  },
  tableScrollContent: {
    flexGrow: 1,
  },
  // #1340 pagination controls. 44pt minimum touch targets — these are the only
  // way to reach older transactions, so they follow the same hit-target floor
  // as every other primary control.
  txPagination: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.md,
    justifyContent: "center",
    paddingTop: spacing.md,
  },
  txPageButton: {
    alignItems: "center",
    backgroundColor: colors.fieldMuted,
    borderColor: colors.border,
    borderRadius: radii.chip,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 44,
    minWidth: 44,
  },
  txPageButtonDisabled: {
    opacity: 0.45,
  },
  txPageLabel: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.caption,
    fontWeight: "600",
    lineHeight: typography.captionLineHeight,
    minWidth: 88,
    textAlign: "center",
  },
  emptyWallet: {
    alignItems: "center",
    backgroundColor: colors.card,
    gap: spacing.sm,
    justifyContent: "center",
    minHeight: 280,
    paddingHorizontal: spacing.lg,
    paddingVertical: 48,
  },
  emptyImage: {
    height: 123,
    opacity: 0.62,
    width: 190,
  },
  emptyTitle: {
    color: colors.primaryDark,
    fontFamily: typography.family,
    fontSize: typography.title,
    fontWeight: "500",
    lineHeight: 26,
    marginTop: spacing.sm,
    textAlign: "center",
  },
  emptySubtitle: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.body,
    lineHeight: 22,
    maxWidth: 420,
    textAlign: "center",
  },
});
}
