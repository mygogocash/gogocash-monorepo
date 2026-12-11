import { Link, useRouter } from "expo-router";
import { isDesignMixOn } from "@mobile/design/designMix";
import {
  guideWalletSampleRows,
  WALLET_GUIDE_LEDGER_METRICS,
  walletGuideLedgerMoney,
  type WalletGuideTab,
} from "@mobile/screens/guide/wallet/walletGuideModel";
import {
  useWalletListView,
  WalletGuidePage,
  type WalletGuideMoney,
  type WalletListViewState,
} from "@mobile/screens/guide/wallet/WalletGuide";
import {
  BadgeCheck as BadgeCheckIcon,
  Banknote as BanknoteIcon,
  Copy as CopyIcon,
  HelpCircle as HelpCircleIcon,
  Hourglass as HourglassIcon,
  WalletCards as WalletCardsIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  findNodeHandle,
  Image,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";

import walletNoDataImage from "../../assets/wallet-no-data.png";
import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { trackWalletViewed } from "@mobile/analytics/events";
import { WalletSkeleton } from "@mobile/components/Skeleton";
import {
  paginateWalletTransactions,
  shouldShowWalletPagination,
} from "@mobile/wallet/transactionPagination";
import { isTxInDateWindow } from "@mobile/wallet/transactionDateFilter";
import { ListPagination } from "@mobile/components/ListPagination";
import {
  scrollWalletListIntoView,
  WALLET_TX_LIST_ANCHOR_TEST_ID,
} from "@mobile/wallet/walletListFocus";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { resolveWalletSummaryAccessibilityLabel } from "@mobile/account/myCashbackSurfaces";
import {
  useLinkedMyCashbackAvailableTHB,
  useMyCashbackAccountLinked,
} from "@mobile/account/useProfileWalletAmount";
import {
  WALLET_METRIC_MIN_CARD_WIDTH,
  walletMetricRowIsCramped,
} from "@mobile/account/walletMetricRow";
import { isWalletSummaryShellBlocking } from "@mobile/account/walletSummaryGate";
import {
  resolveWalletBaseCurrency,
  shouldShowWalletCurrencyConvertNotice,
  walletCurrencyConvertNoticeCopy,
} from "@mobile/account/walletCurrencyConvertNotice";
import { shouldShowUnlinkedCashbackNotice } from "@mobile/account/walletUnclaimedCashbackNotice";
import { paidOnlyNoticeFrom } from "@mobile/account/paidOnlyWithdrawNotice";
import { amountStillOwedFrom } from "@mobile/account/amountStillOwed";
import {
  isWithdrawableGoGoCashMetric,
  resolveWalletPhoneSummaryLayout,
  resolveWalletMetricTestID,
  walletMetricUsesHourglassIcon,
  walletMetricUsesWalletIcon,
} from "@mobile/account/walletMetricIdentity";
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
  formatWalletTxBrand,
  formatWalletTxFailureReason,
  formatWalletTxInfo,
  mapListCheckToWalletTxRows,
  type WalletTxIdentifier,
  type WalletTxKind,
  type WalletTxRow,
  type WalletTxStatus,
} from "@mobile/api/walletTransactions";
import { isCheckWithdrawResponse, isWalletResourceBlocking } from "@mobile/api/walletTypes";
import { selectAwaitingPayoutCorrections } from "@mobile/withdraw/payoutDetailCorrection";
import { PayoutDetailCorrectionPanel } from "@mobile/components/PayoutDetailCorrectionPanel";
import { AmountStillOwedNotice } from "@mobile/components/AmountStillOwedNotice";
import { useAmountsHidden } from "@mobile/wallet/hideAmounts";
import { HideAmountsEye, MaskedAmountPair, MaskedAmountText } from "@mobile/wallet/MaskedAmount";
import { PaidOnlyWithdrawNotice } from "@mobile/components/PaidOnlyWithdrawNotice";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import {
  AccountPageShell,
  AccountWalletHeroCard,
} from "@mobile/components/AccountPageShell";
import { ContactSupportSection } from "@mobile/components/ContactSupportSection";
import { ShortcutCardGroup } from "@mobile/components/ShortcutCardGroup";
import { CustomerSectionTabs } from "@mobile/components/CustomerSectionTabs";
import {
  ListFilterBar,
  type ListFilterOption,
} from "@mobile/components/ListFilterBar";
import { StatusPill, type StatusPillTone } from "@mobile/components/StatusPill";
import { MotionPressable } from "@mobile/components/MotionPressable";
import {
  minimumTapTargetStyle,
  TAP_TARGET_HIT_SLOP,
} from "@mobile/theme/tapTarget";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useSyncProfileSessionFields } from "@mobile/hooks/useSyncProfileSessionFields";
import {
  mobileShellLayout,
  webProfileWalletSummary,
  webWalletAccessibleSummary,
  webWalletCashbackSummary,
  webWalletEmptyState,
  webWalletTransactionTabs,
} from "@mobile/design/webDesignParity";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";

// Widened to the live view shape so fixture rows and backend-mapped rows
// share one metric card type (fixture literals are assignable to it).
type WalletMetric = WalletMetricView;
// The guide's names, so the phone guide and this list keep one tab between them.
type WalletTransactionTabId = WalletGuideTab;

const walletTransactionTabIds = [
  "all",
  "earn",
  "withdraw",
] as const satisfies readonly WalletTransactionTabId[];

export function CustomerWalletScreen() {
  const tc = useCopy();
  const amountsHidden = useAmountsHidden();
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
  // #3107: the paid-only cut-over the server announces on POST /withdraw/check.
  const paidOnlyFrom = paidOnlyNoticeFrom(walletResource.data);
  // #3107 D3-B: how much of a partner take-back the balance could not cover.
  const stillOwedTHB = amountStillOwedFrom(walletResource.data);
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
  const myCashbackLinkedForGuide = useMyCashbackAccountLinked();
  // Money rule: live amounts are backend-derived or zero — the fixture's demo
  // balances must never render as real money. Fixtures mode rejects the guard
  // and stays byte-identical. #1158 — withdrawable GGC/MCB + withdrawn.
  const metricExtras = {
    ...resolveWalletListCheckMetricExtras(txResource.data),
    ...(linkedMyCashbackTHB != null && linkedMyCashbackTHB > 0
      ? { myCashbackWithdrawableTHB: linkedMyCashbackTHB }
      : {}),
  };
  // The guide page also maps the rows that make it add up (fees, in progress,
  // adjustments); the older summary keeps its six rows.
  const summaryMetricFixtures =
    !isDesktop && isDesignMixOn("guideWallet")
      ? [...webWalletCashbackSummary.metrics, ...WALLET_GUIDE_LEDGER_METRICS]
      : webWalletCashbackSummary.metrics;
  const liveMetrics = isCheckWithdrawResponse(walletResource.data)
    ? mapCheckWithdrawToWalletMetrics(
        walletResource.data,
        summaryMetricFixtures,
        metricExtras,
      )
    : walletResource.status === "empty"
      ? mapCheckWithdrawToWalletMetrics(
          { netAmount: 0, netAmountTHB: 0, totalPayoutTHB: 0, totalPayoutUSD: 0 },
          summaryMetricFixtures,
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
  const refreshWallet = useCallback(async () => {
    await Promise.all([
      profileResource.retry(),
      walletResource.retry(),
      txResource.retry(),
    ]);
  }, [profileResource, txResource, walletResource]);

  // wallet_viewed (PH-2.4): fire once per mount, only after metrics resolve —
  // banded amounts only, never the raw THB figures over the wire as event props.
  const walletViewedFiredRef = useRef(false);
  // The shell owns the page ScrollView; the transactions list needs it to send
  // a paging shopper back to the top of the listing area on native (#1420).
  const pageScrollRef = useRef<ScrollView>(null);
  // Where the member is on the list: its search, tab and filters, its page, the month
  // sheet and the cashback help. The phone guide gives way to the desktop list at the
  // desktop line, so the place is kept here, where a rotation, a resize or a fold
  // across the line and back does not reset it.
  const listView = useWalletListView();
  const router = useRouter();
  /**
   * Return the member to wherever they came from.
   *
   * The frame's default destination is `/profile`, which is wrong here: My Wallet owns
   * a bottom-nav tab, so a member can arrive from anywhere and being sent to Profile is
   * a place they were never at. `router.back()` is a no-op with no history to pop — a
   * deep link or a refresh straight onto this URL — so it falls back to Profile, which
   * is what the old fixed link always did.
   */
  const goBackToOrigin = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/profile");
  }, [router]);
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
    const blockingBody = (
      <>
        {walletShellWhileLoading ? <ContactSupportSection /> : null}
        <CustomerAccountResourceState
          embedded
          loadingSkeleton={<WalletSkeleton />}
          resource={blockingWallet ? walletResource : txResource}
          resourceLabel={blockingWallet ? "wallet" : "wallet transactions"}
        />
      </>
    );

    // Desktop keeps the shell directly: the frame does not pass `showProfileRail`, and
    // this slice is phone-only, so routing desktop through it would drop the rail.
    if (isDesktop) {
      return (
        <AccountPageShell
          activeRouteId="wallet"
          onRefresh={refreshWallet}
          showProfileRail
          showTitle={false}
          title={tc("My Wallet")}
        >
          {blockingBody}
        </AccountPageShell>
      );
    }

    return (
      <ProfileSubPageFrame
        activeRouteId="wallet"
        onBackPress={goBackToOrigin}
        onRefresh={refreshWallet}
        title={tc("My Wallet")}
      >
        {blockingBody}
      </ProfileSubPageFrame>
    );
  }

  // Design guide (owner approved, 2026-10-08): the phone Wallet is the drawn page.
  if (!isDesktop && isDesignMixOn("guideWallet")) {
    const metricsAll = liveMetrics ?? webWalletCashbackSummary.metrics;
    const pick = (id: string) => metricsAll.find((metric) => metric.metricId === id);
    const money = (metric: { amount: string; currency: string } | undefined) =>
      metric ? (metric.currency === "THB" ? `\u0E3F${metric.amount}` : `${metric.amount} ${metric.currency}`) : "\u0E3F0.00";
    const guideMoney: WalletGuideMoney = {
      ...walletGuideLedgerMoney(metricsAll),
      amount: walletHeroMoney.amount,
      currency: walletHeroMoney.currency,
      myCashback: myCashbackLinkedForGuide === true ? money(pick("myCashback")) : null,
      pending: money(pick("pending")),
      rejected: money(pick("rejected")),
      total: money(pick("totalEarned")),
      withdrawn: money(pick("totalWithdrawn")),
    };
    return (
      <AccountPageShell activeRouteId="wallet" contentEdgeToEdge onRefresh={refreshWallet} scrollRef={pageScrollRef} showTitle={false} title={tc("Wallet")}>
        <WalletGuidePage
          corrections={
            <PayoutDetailCorrectionPanel
              rows={selectAwaitingPayoutCorrections(txResource.data)}
            />
          }
          money={guideMoney}
          paidOnlyFrom={paidOnlyFrom}
          stillOwedTHB={stillOwedTHB}
          rows={accountDataSource === "fixtures" ? guideWalletSampleRows(new Date()) : txRows}
          viewState={listView}
        />
      </AccountPageShell>
    );
  }

  const walletBody = (
    <>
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
      <WalletCashbackSummary
        compact={!isDesktop}
        currencyConvertNotice={
          shouldShowWalletCurrencyConvertNotice({
            baseCurrency: resolveWalletBaseCurrency(session?.region),
            rows: txRows,
            // Fixtures and the loading hold both leave liveMetrics null — the
            // notice is a live-data statement, same gate as #1732.
            summaryBlocking: liveMetrics == null,
          })
            ? walletCurrencyConvertNoticeCopy(
                resolveWalletBaseCurrency(session?.region),
              )
            : null
        }
        helpOpen={listView.view.helpOpen}
        liveMetrics={liveMetrics}
        onToggleHelp={() => listView.setView((current) => ({ ...current, helpOpen: !current.helpOpen }))}
        showWithdrawAction={isDesktop}
      />
      <PayoutDetailCorrectionPanel
        rows={selectAwaitingPayoutCorrections(txResource.data)}
      />
      <AmountStillOwedNotice
        amountHidden={amountsHidden}
        owedTHB={stillOwedTHB}
        testID="wallet-amount-still-owed"
      />
      <PaidOnlyWithdrawNotice
        from={paidOnlyFrom}
        testID="wallet-paid-only-notice"
      />
      <WalletTransactions pageScrollRef={pageScrollRef} rows={txRows} viewState={listView} />
      {/* Owner placement 2026-08-15. Directly under the transaction list on purpose:
          a member who came looking for cashback that is not there has just finished
          scanning that list, and this is the page where they notice it is missing. */}
      <ShortcutCardGroup cards={["missingOrders", "inviteFriends"]} />
      {/* #1343 — support follows the self-service content instead of heading the
          page. It used to be the first thing above the cashback overview. */}
      <ContactSupportSection />
    </>
  );

  // Desktop keeps the shell directly — see the loading branch above for why.
  if (isDesktop) {
    return (
      <AccountPageShell
        activeRouteId="wallet"
        onRefresh={refreshWallet}
        scrollRef={pageScrollRef}
        showProfileRail
        showTitle={false}
        title={tc("My Wallet")}
      >
        {walletBody}
      </AccountPageShell>
    );
  }

  // Phone: the locked sub-page layout. The back row, sheet and bottom clearance now
  // come from the frame, replacing a hand-rolled header that carried a divider rule and
  // sat inside the shell's bordered mobile surface — neither of which the locked layout
  // has.
  return (
    <ProfileSubPageFrame
      activeRouteId="wallet"
      onBackPress={goBackToOrigin}
      onRefresh={refreshWallet}
      scrollRef={pageScrollRef}
      title={tc("My Wallet")}
    >
      {walletBody}
    </ProfileSubPageFrame>
  );
}

// Fixtures-mode transaction rows (fixtures/mock builds only — in backend mode
// the list comes from POST /withdraw/list-check via mapListCheckToWalletTxRows).
// WalletTxKind/WalletTxStatus/WalletTxRow now live in @mobile/api/walletTransactions.
// Covers every case: earning + withdraw × success / pending / failed, spread across dates so the
// Date Range filter is demonstrable. Tabs 0/1/2 = All / Earning / Withdraw (webWalletTransactionTabs order).

const WALLET_TX_DAY_MS = 86400000;

const WALLET_TX_BASE_TS = 1774656000000; // ~Mar 28, 2026 — anchor for the Date Range presets.

const WALLET_TX_ROWS: readonly WalletTxRow[] = [
  { id: "tx-1", ts: WALLET_TX_BASE_TS, dateLabel: "Mar 28, 2026", brand: "Glow Theory", brandIsLabel: false, info: "Vitamin C Serum 30ml", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [{ title: "Conversion ID", value: "799865501" }], kind: "earn", amount: "+120.00", currency: "THB", status: "success", statusLabel: "Success" },
  /* The two payouts we mint ourselves. Without them the fixture wallet cannot
     show the labels at all, and the change is unreviewable outside a backend
     build. `brandIsLabel: true` is what mapConversion sets for these, and is
     what makes them translate — a shop's own name never does. */
  { id: "tx-10", ts: WALLET_TX_BASE_TS - 1 * WALLET_TX_DAY_MS, dateLabel: "Mar 27, 2026", brand: "Referral bonus", brandIsLabel: true, info: "From a friend's purchase", infoIsOrderId: false, infoIsStatusFallback: true, identifiers: [{ title: "Friend's Conversion ID", value: "802451196" }], kind: "earn", amount: "+10.00", currency: "THB", status: "success", statusLabel: "Success" },
  { id: "tx-2", ts: WALLET_TX_BASE_TS - 2 * WALLET_TX_DAY_MS, dateLabel: "Mar 26, 2026", brand: "Withdraw", brandIsLabel: true, accountName: "Somchai Jaidee", info: "SCB · ***7890", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [], kind: "withdraw", amount: "-500.00", currency: "THB", status: "pending", statusLabel: "Pending" },
  { id: "tx-3", ts: WALLET_TX_BASE_TS - 4 * WALLET_TX_DAY_MS, dateLabel: "Mar 24, 2026", brand: "Grocery Galaxy", brandIsLabel: false, info: "Organic Rice 5kg", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [{ title: "Conversion ID", value: "796470530" }, { title: "Order ID", value: "MSR358685" }], kind: "earn", amount: "+45.50", currency: "THB", status: "success", statusLabel: "Success" },
  { id: "tx-11", ts: WALLET_TX_BASE_TS - 6 * WALLET_TX_DAY_MS, dateLabel: "Mar 22, 2026", brand: "GoGoQuest prize", brandIsLabel: true, info: "{month} · {rank}{suffix} place", infoValues: { month: "March 2026", rank: 1, suffix: "st" }, infoIsOrderId: false, infoIsStatusFallback: true, identifiers: [], kind: "earn", amount: "+1,200.00", currency: "THB", status: "success", statusLabel: "Success" },
  { id: "tx-4", ts: WALLET_TX_BASE_TS - 8 * WALLET_TX_DAY_MS, dateLabel: "Mar 20, 2026", brand: "Orbit Airways", brandIsLabel: false, info: "Bangkok → Chiang Mai", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [{ title: "Conversion ID", value: "771733281" }, { title: "Order ID", value: "SBV180774" }], kind: "earn", amount: "+88.00", currency: "THB", status: "pending", statusLabel: "Pending" },
  { id: "tx-5", ts: WALLET_TX_BASE_TS - 14 * WALLET_TX_DAY_MS, dateLabel: "Mar 14, 2026", brand: "Withdraw", brandIsLabel: true, accountName: "Somchai Jaidee", info: "PromptPay · ***5678", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [], kind: "withdraw", amount: "-1,000.00", currency: "THB", status: "success", statusLabel: "Success" },
  { id: "tx-6", ts: WALLET_TX_BASE_TS - 20 * WALLET_TX_DAY_MS, dateLabel: "Mar 8, 2026", brand: "Pocket Pantry", brandIsLabel: false, info: "Snack Box Assorted", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [{ title: "Conversion ID", value: "769382029" }], kind: "earn", amount: "+30.00", currency: "THB", status: "failed", statusLabel: "Failed" },
  { id: "tx-7", ts: WALLET_TX_BASE_TS - 30 * WALLET_TX_DAY_MS, dateLabel: "Feb 26, 2026", brand: "Withdraw", brandIsLabel: true, accountName: "Somchai Jaidee", info: "SCB · ***7890", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [], kind: "withdraw", amount: "-250.00", currency: "THB", status: "failed", statusLabel: "Failed" },
  { id: "tx-8", ts: WALLET_TX_BASE_TS - 44 * WALLET_TX_DAY_MS, dateLabel: "Feb 12, 2026", brand: "Bloom & Beam", brandIsLabel: false, info: "Ceramic Vase Set", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [{ title: "Conversion ID", value: "769382025" }], kind: "earn", amount: "+210.00", currency: "THB", status: "success", statusLabel: "Success" },
  { id: "tx-9", ts: WALLET_TX_BASE_TS - 59 * WALLET_TX_DAY_MS, dateLabel: "Jan 28, 2026", brand: "Quick Cart", brandIsLabel: false, info: "Wireless Earbuds Pro", infoIsOrderId: false, infoIsStatusFallback: false, identifiers: [{ title: "Conversion ID", value: "769382022" }], kind: "earn", amount: "+15.00", currency: "THB", status: "pending", statusLabel: "Pending" },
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

  const copySlot = (value: string) => {
    void copyToClipboard(value).then((copied) => {
      if (!copied) return;
      toast.show(tc("Copied to clipboard"));
      playHaptic("valueCopied");
    });
  };

  const handleLongPress = (value: string) => {
    playHaptic("longPressMenu");
    copySlot(value);
  };

  const handleAccessibilityAction = (
    value: string,
    event: { nativeEvent: { actionName: string } },
  ) => {
    if (event.nativeEvent.actionName === "copy") {
      copySlot(value);
    }
  };

  return (
    <View style={styles.txIdRow}>
      {identifiers.map((slot, index) => {
        const copyAction = [
          {
            name: "copy",
            label: `${tc("Copy")} ${tc(slot.title)}`,
          },
        ] as const;

        return (
          <View key={`${slot.title}:${slot.value}`} style={styles.txIdSlot}>
            {index > 0 ? <Text style={styles.txIdSep}>|</Text> : null}
            <MotionPressable
              accessibilityActions={copyAction}
              accessibilityLabel={`${tc(slot.title)} : ${slot.value}`}
              onAccessibilityAction={(e) => handleAccessibilityAction(slot.value, e)}
              onLongPress={() => handleLongPress(slot.value)}
              style={styles.txInfoPressable}
            >
              <Text numberOfLines={1} style={styles.txInfo}>
                {`${tc(slot.title)} : ${slot.value}`}
              </Text>
            </MotionPressable>
            <MotionPressable
              accessibilityActions={copyAction}
              accessibilityLabel={`${tc("Copied to clipboard")} ${tc(slot.title)}`}
              accessibilityRole="button"
              hitSlop={TAP_TARGET_HIT_SLOP}
              onAccessibilityAction={(e) => handleAccessibilityAction(slot.value, e)}
              onLongPress={() => handleLongPress(slot.value)}
              onPress={() => copySlot(slot.value)}
              pressScale={0.96}
              // #1749 — the glyph stays 14pt, the CONTROL does not: it painted a
              // 14x14 box, well under half the 24pt SC 2.5.8 area.
              style={[minimumTapTargetStyle, styles.txIdCopyButton]}
            >
              <CopyIcon
                color={colors.muted}
                size={14}
                strokeWidth={typography.iconStrokeWidth}
              />
            </MotionPressable>
          </View>
        );
      })}
    </View>
  );
}

export function WalletTransactions({
  pageScrollRef,
  rows: allRows,
  viewState,
}: {
  /** The shell's page ScrollView — the native scroll-to-top target (#1420). */
  pageScrollRef?: RefObject<ScrollView | null>;
  rows: readonly WalletTxRow[];
  /**
   * The list's place, kept by the screen (useWalletListView). The screen changes this
   * list's frame at the desktop line, so a list that kept it itself would start over
   * after a rotation or a resize across it. Left out, the list keeps its own.
   */
  viewState?: WalletListViewState;
}) {
  const styles = useThemedStyles(createWalletScreenStyles);
  const tc = useCopy();
  const listAnchorRef = useRef<View>(null);
  const ownViewState = useWalletListView();
  const { view, setView } = viewState ?? ownViewState;
  const { dateDays, page, query: search, status: statusFilter, tab: activeTab } = view;
  const setActiveTab = (tab: WalletTransactionTabId) => setView((current) => ({ ...current, tab }));
  const setSearch = (query: string) => setView((current) => ({ ...current, query }));
  const setStatusFilter = (status: "all" | WalletTxStatus) => setView((current) => ({ ...current, status }));
  const setDateDays = (days: number) => setView((current) => ({ ...current, dateDays: days }));
  const setPage = (next: number) => setView((current) => ({ ...current, page: next }));

  // UX-02 — date window is calendar time in the reporting timezone, anchored
  // on the clock (never on the newest row, which would recenter stale
  // activity into "Last 7 days").
  const nowMs = Date.now();

  // Tab → kind, plus the Search / Status / Date Range filters (web parity: substring + status + day window).
  const rows = allRows.filter((row) => {
    if (activeTab === "earn" && row.kind !== "earn") return false;
    if (activeTab === "withdraw" && row.kind !== "withdraw") return false;
    if (statusFilter !== "all" && row.status !== statusFilter) return false;
    if (!isTxInDateWindow(row.ts, dateDays, nowMs)) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const idBlob = row.identifiers.map((id) => id.value).join(" ");
      // Search the brand the customer can actually see: a payout row we named
      // renders translated, so matching its raw sentinel would mean searching
      // for text that appears nowhere on screen.
      const blob =
        `${formatWalletTxBrand(row, tc)} ${row.info} ${idBlob} ${row.statusLabel} ${row.amount} ${row.currency}`.toLowerCase();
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
  // Empty and single-page results hide the controls rather than render a dead
  // "Page 1 of 1" toolbar at both ends of a short list (#1420).
  const showPagination = shouldShowWalletPagination(rows.length);

  // Every filter mutation funnels through here so no caller can forget to
  // reset the page — the class of bug that leaves a shopper on page 3 of a
  // one-page result.
  const applyFilter = (mutate: () => void) => {
    mutate();
    setPage(1);
  };

  // #1864 — any narrowing control counts, tabs included: an empty Withdraw tab
  // with a search typed is a no-results answer, not a zero-state one.
  const isFiltered =
    activeTab !== "all" ||
    statusFilter !== "all" ||
    dateDays > 0 ||
    search.trim() !== "";

  // The bar owns no filter state (by design), so the reset closure lives here
  // with the four states it clears. All four, not just search: a clear-filters
  // button that leaves the member on an empty Withdraw tab did nothing visible.
  const clearFilters = () =>
    applyFilter(() => {
      setActiveTab("all");
      setSearch("");
      setStatusFilter("all");
      setDateDays(0);
    });

  // Paging from the BOTTOM toolbar would otherwise drop the shopper at row 15
  // of the new page, which reads as "nothing happened" (#1420). Web scrolls the
  // anchor into view; native measures it against the shell's page ScrollView.
  const scrollListToTop = useCallback(() => {
    scrollWalletListIntoView(() => {
      const scroll = pageScrollRef?.current;
      const anchor = listAnchorRef.current;
      if (!scroll || !anchor) return;
      const scrollHandle = findNodeHandle(scroll);
      if (!scrollHandle) return;
      anchor.measureLayout(
        scrollHandle,
        (_x, y) => {
          scroll.scrollTo({ animated: true, y: Math.max(0, y - 16) });
        },
        () => undefined,
      );
    });
  }, [pageScrollRef]);

  const goToPage = (next: number) => {
    setPage(Math.min(Math.max(next, 1), pageCount));
    scrollListToTop();
  };

  // Status + Date Range are tap-to-open dropdowns (web parity: a real <Select>). The pill
  // shows the current choice; tapping opens a menu of options to pick from.
  //
  // `ListFilterBar` takes string values so one array can hold filters of different types,
  // so the day window is carried as a string here and converted back in `onSelect` —
  // where `dateDays: number` is still the state being written.
  const statusOptions: ListFilterOption[] = [
    { label: tc("All statuses"), value: "all" },
    { label: tc("Success"), value: "success" },
    { label: tc("Pending"), value: "pending" },
    { label: tc("Failed"), value: "failed" },
  ];
  const dateOptions: ListFilterOption[] = [
    { label: tc("All time"), value: "0" },
    { label: tc("Last 7 days"), value: "7" },
    { label: tc("Last 30 days"), value: "30" },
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
      <CustomerSectionTabs
        items={webWalletTransactionTabs.map((label, index) => ({
          id: walletTransactionTabIds[index],
          label: tc(label),
        }))}
        onValueChange={(tabId) => applyFilter(() => setActiveTab(tabId))}
        value={activeTab}
      />
      <ListFilterBar
        filters={[
          {
            icon: "calendar",
            id: "date",
            onSelect: (value) => applyFilter(() => setDateDays(Number(value))),
            options: dateOptions,
            pillLabel: datePillLabel,
            selectedValue: String(dateDays),
            title: tc("Date Range"),
          },
          {
            icon: "status",
            id: "status",
            onSelect: (value) =>
              applyFilter(() => setStatusFilter(value as "all" | WalletTxStatus)),
            options: statusOptions,
            pillLabel: statusPillLabel,
            selectedValue: statusFilter,
            title: tc("Status"),
          },
        ]}
        onSearchChange={(next) => applyFilter(() => setSearch(next))}
        searchValue={search}
      />
      {/* Order is tabs → filters → rows → pagination.

          #1420 also put a toolbar ABOVE the list, so changing a filter and changing a
          page read as one column of decisions. Founder call 2026-08-13 removed it: two
          identical toolbars a screen apart read as two controls, and the top one
          repeated a summary the member had not asked for yet.

          The anchor it used to carry lives on its own View now. Without it
          `scrollListToTop` measures nothing, and paging from the bottom silently leaves
          the member at row 15 of the new page — the exact defect #1420 fixed. */}
      <View
        // collapsable={false} keeps the native view alive so `measureLayout` has
        // something to measure. Android collapses a View that draws nothing, and this
        // one is deliberately zero-height with no background — exactly the shape that
        // gets collapsed away. The toolbar this replaced carried the same flag for the
        // same reason; without it the scroll-back works on web and silently does
        // nothing on Android.
        collapsable={false}
        ref={listAnchorRef}
        style={styles.listAnchor}
        testID={WALLET_TX_LIST_ANCHOR_TEST_ID}
      />
      <ScrollView
        contentContainerStyle={styles.tableScrollContent}
        style={styles.tableShell}
      >
        {rows.length === 0 ? (
          /* #1864 — the shared empty state, split by WHY it is empty. `rows` is the
             FILTERED list, so "go shopping!" would be a lie to a member with fifty-two
             transactions and a typo. No-results names the real problem and hands them
             the fix; the true zero-state keeps the founder illustration via `icon`. */
          isFiltered ? (
            <CustomerRouteState
              action={{ label: tc("Clear filters"), onPress: clearFilters }}
              body={tc("Try a different word, status or date range.")}
              embedded
              reason="no-results"
              title={tc("No transactions match")}
              variant="empty"
            />
          ) : (
            <CustomerRouteState
              body={tc(webWalletEmptyState.subtitle)}
              embedded
              icon={
                <Image
                  alt={tc("Wallet empty state illustration")}
                  resizeMode="contain"
                  source={walletNoDataImage}
                  style={styles.emptyImage}
                  testID="wallet-empty-illustration"
                />
              }
              reason="zero"
              title={tc(webWalletEmptyState.title)}
              variant="empty"
              wide
            />
          )
        ) : (
          <View style={styles.txList}>
            {pageRows.map((row) => (
              <View key={row.id} style={styles.txRow}>
                <View style={styles.txLeft}>
                  <Text numberOfLines={1} style={styles.txBrand}>
                    {formatWalletTxBrand(row, tc)}
                  </Text>
                  <Text numberOfLines={1} style={styles.txMeta}>
                    {`${row.dateLabel} · ${tc(WALLET_TX_KIND_WORD[row.kind])}`}
                  </Text>
                  {row.info ? (
                    <Text numberOfLines={row.partnerNotice ? 3 : 1} style={styles.txInfo}>
                      {formatWalletTxInfo(row, tc)}
                    </Text>
                  ) : null}
                  {/* Failed orders only: why the store did not pay (#3052).
                      This list has no detail sheet, so the full reason gets
                      room here rather than being cut after a few words. */}
                  {row.failureReason ? (
                    <Text numberOfLines={3} style={styles.txInfo}>
                      {formatWalletTxFailureReason(row, tc)}
                    </Text>
                  ) : null}
                  {/* Withdrawals only: whose account the money went to. A
                      person's name, so never translated. */}
                  {row.accountName ? (
                    <Text numberOfLines={1} style={styles.txInfo}>
                      {row.accountName}
                    </Text>
                  ) : null}
                  <WalletTxIdentifierSlots identifiers={row.identifiers} />
                </View>
                <View style={styles.txRight}>
                  <MaskedAmountText
                    style={[
                      styles.txAmount,
                      row.kind === "withdraw" || row.amount.trim().startsWith("-") ? styles.txAmountWithdraw : styles.txAmountEarn,
                    ]}
                    text={`${row.amount} ${row.currency}`}
                  />
                  <StatusPill
                    label={tc(row.statusLabel)}
                    tone={WALLET_STATUS_TONE[row.status]}
                  />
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
        <ListPagination
          onChangePage={goToPage}
          page={safePage}
          pageCount={pageCount}
          placement="bottom"
          total={rows.length}
        />
      ) : null}
    </View>
  );
}

/**
 * The kind word after a row's date. A total Record, so a new kind fails the
 * typecheck here rather than reading as "Withdraw".
 */
const WALLET_TX_KIND_WORD: Record<WalletTxKind, string> = {
  adjustment: "Balance adjustment",
  earn: "Earn",
  withdraw: "Withdraw",
};

/**
 * The wallet's statuses onto the shared tag's tones. A total Record, so a new transaction
 * status fails the typecheck here rather than rendering an unstyled tag.
 */
const WALLET_STATUS_TONE: Record<WalletTxStatus, StatusPillTone> = {
  success: "success",
  pending: "pending",
  failed: "failed",
};

// #1158 — help lines match the four wallet metric rows.
const cashbackHelpLines = [
  "Total accumulated cashback from all confirmed transactions.",
  "GoGoCash balance you can withdraw now.",
  "Linked MyCashback balance you can withdraw with the toggle.",
  "Cashback you've already withdrawn to your wallet or bank.",
] as const;

function WalletCashbackSummary({
  compact,
  currencyConvertNotice,
  helpOpen,
  liveMetrics,
  onToggleHelp,
  showWithdrawAction,
}: {
  compact: boolean;
  /** #2625 — pending foreign-currency earn explanation; null hides the banner. */
  currencyConvertNotice: string | null;
  /** The help lines, open or shut; the screen keeps this across the desktop line. */
  helpOpen: boolean;
  liveMetrics: WalletMetricView[] | null;
  onToggleHelp: () => void;
  showWithdrawAction: boolean;
}) {
  const styles = useThemedStyles(createWalletScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const amountsHidden = useAmountsHidden();
  const [metricRowWidth, setMetricRowWidth] = useState<number | null>(null);
  const myCashbackLinked = useMyCashbackAccountLinked();
  const allMetrics = liveMetrics ?? webWalletCashbackSummary.metrics;
  /*
   * #1419 — one visual pattern for every amount.
   *
   * `primary` used to pull lifetime cashback out as a filled featured card, so
   * the loudest number on the page was a historical total the member cannot act
   * on, while the withdrawable balance sat in a plain grey row below it.
   *
   * #1455 removed the featured CARD but left three `metric.primary` reads that
   * still painted the row: a #F0FBF8 surface (metricCardPrimary) and a filled
   * dark-green icon chip (metricIconPrimary). So lifetime cashback remained the
   * only tinted row on the page and this comment, as originally written, was
   * ahead of the code. Those reads are gone now.
   *
   * #1419 also moved the hero to the semantic `gogocashWithdrawable` metric;
   * the legacy flag no longer decides either money identity or row styling.
   * Emphasis belongs to the wallet card and its Withdraw button.
   *
   * The MyCashback row is shown only after the backend proves registration. A
   * 0.00 row for a product the member never signed up for is noise, and an
   * in-flight read is not proof of a relationship. The amount cannot distinguish
   * "not linked" from "linked and empty", so it never controls visibility.
   */
  const secondaryMetrics = allMetrics.filter(
    (metric) => metric.metricId !== "myCashback" || myCashbackLinked === true,
  );
  /*
   * #1732 — a member whose MyCashback account carries no link sees every figure
   * render 0.00: the MyCashback row is filtered out above, and their
   * MyCashback-attributed conversions are unreachable from `user._id`, so the
   * remaining rows are genuinely zero. Nothing on screen separated that from
   * "you have earned nothing", and members read the difference as lost money.
   *
   * `liveMetrics == null` covers both the loading hold and fixtures mode: the
   * notice is a statement about live data, so it must never fire on the design
   * fixture (whose rows carry no `amountTHB` and would otherwise read as zero).
   */
  const showUnlinkedCashbackNotice = shouldShowUnlinkedCashbackNotice({
    metrics: liveMetrics ?? [],
    myCashbackLinked: myCashbackLinked === true,
    summaryBlocking: liveMetrics == null || myCashbackLinked === null,
  });
  const useCompact =
    compact || walletMetricRowIsCramped(metricRowWidth, secondaryMetrics.length);
  const phoneSummary = resolveWalletPhoneSummaryLayout(secondaryMetrics);
  return (
    <View
      // #810 — the design-parity label embeds the fixture total ("Total Cashback
      // Available: 3,180.24"). Sighted users see the live metrics below; a
      // screen-reader user was read the fixture instead. Live builds get a label
      // that names the card and leaves the amounts to the card's real contents.
      // Hidden amounts drop the label so the masked figures can say "Amount hidden".
      {...(amountsHidden
        ? {}
        : {
            accessibilityLabel: resolveWalletSummaryAccessibilityLabel(
              getMobileEnv().accountDataSource,
              webWalletAccessibleSummary,
            ),
          })}
      style={styles.cashbackSummaryCard}
      testID="wallet-dashboard"
    >
      <View style={styles.cashbackHeader}>
        <View style={styles.cashbackHeaderCopy}>
          <Text style={styles.cashbackTitle}>{tc(webWalletCashbackSummary.title)}</Text>
          <Text style={styles.cashbackSubtitle}>{tc(webWalletCashbackSummary.subtitle)}</Text>
        </View>
        {compact ? null : <HideAmountsEye />}
        <MotionPressable
          accessibilityLabel={tc("Explain total, withdrawable, and withdrawn cashback")}
          accessibilityRole="button"
          hitSlop={8}
          onPress={onToggleHelp}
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
      {/* Phone gets the two-by-two (founder call 2026-08-13); desktop keeps the list,
          because it renders no hero card and the Withdraw CTA hangs off the GoGoCash
          row this layout drops. Keyed on the `compact` PROP, not `useCompact` — the
          latter also flips on a cramped desktop row, which must keep the list. */}
      {compact ? (
        <View style={styles.walletMetricLayout}>
          <View style={styles.phoneMetricGrid}>
            {phoneSummary.grid.map((metric) => (
              <WalletPhoneMetricCell key={metric.label} metric={metric} />
            ))}
          </View>
          {phoneSummary.linked ? (
            <WalletPhoneMetricCell full metric={phoneSummary.linked} />
          ) : null}
        </View>
      ) : (
        <View style={styles.walletMetricLayout}>
          <View
            onLayout={(event) => {
              const { width } = event.nativeEvent.layout;
              setMetricRowWidth((current) => (current === width ? current : width));
            }}
            style={useCompact ? styles.walletMetricColumn : styles.walletMetricRow}
          >
            {secondaryMetrics.map((metric) => (
              <WalletMetricCard
                compact={useCompact}
                key={metric.label}
                metric={metric}
                showWithdrawAction={showWithdrawAction}
              />
            ))}
          </View>
        </View>
      )}
      <Link asChild href="/wallet/coupons">
        <MotionPressable
          accessibilityLabel={tc("Redeem coupon")}
          accessibilityRole="link"
          pressScale={0.98}
          style={styles.couponLink}
          testID="wallet-redeem-coupon"
        >
          <Text style={styles.couponLinkText}>{tc("Redeem coupon")}</Text>
        </MotionPressable>
      </Link>
      {showUnlinkedCashbackNotice ? (
        <View style={styles.cashbackHelpPanel} testID="wallet-unlinked-cashback-notice">
          <Text style={styles.cashbackHelpLine}>
            {tc("Not seeing cashback you expected?")}
          </Text>
          <Text style={styles.cashbackHelpLine}>
            {tc(
              "Cashback from a MyCashback account only appears here once that account is linked to your GoGoCash account. Contact support and we'll check it for you."
            )}
          </Text>
        </View>
      ) : null}
      {/* #2625 — pending rows can still show the network currency (USD on a
          Thailand wallet). Summaries FX into the country base; this banner is
          the explanation until approval converts the row. */}
      {currencyConvertNotice ? (
        <View
          style={styles.cashbackHelpPanel}
          testID="wallet-currency-convert-notice"
        >
          <Text style={styles.cashbackHelpLine}>
            {tc(currencyConvertNotice)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/**
 * One cell of the phone summary's two-by-two — founder call 2026-08-13.
 *
 * `full` renders the MyCashback balance beneath the grid. It keeps the same plain
 * surface, border, and type as the other wallet figures; placement communicates that
 * it is a separate balance without promoting the MyCashback relationship.
 *
 * The lifetime pair is drawn on a dashed, unfilled cell so "still moving" and "all time"
 * separate without a heading above either — the whole point of choosing this layout over
 * the grouped one.
 */
function WalletPhoneMetricCell({
  full = false,
  metric,
}: {
  full?: boolean;
  metric: WalletMetric;
}) {
  const styles = useThemedStyles(createWalletScreenStyles);
  const tc = useCopy();
  const isLifetime =
    metric.metricId === "totalEarned" || metric.metricId === "totalWithdrawn";
  // Grey a figure only when the backend actually said zero. `amountTHB` is absent in
  // fixtures, where greying every row would misreport the design data as empty.
  const isZero = metric.amountTHB === 0;

  return (
    <View
      style={[
        styles.phoneMetricCell,
        isLifetime ? styles.phoneMetricCellLifetime : null,
        full ? styles.phoneMetricCellFull : null,
      ]}
      testID={resolveWalletMetricTestID(metric.metricId)}
    >
      <View style={styles.phoneMetricLabelRow}>
        {metric.metricId === "pending" ? (
          <View style={[styles.phoneMetricDot, styles.phoneMetricDotPending]} />
        ) : null}
        {metric.metricId === "rejected" ? (
          <View style={[styles.phoneMetricDot, styles.phoneMetricDotRejected]} />
        ) : null}
        <Text
          numberOfLines={2}
          style={styles.phoneMetricLabel}
        >
          {tc(metric.label)}
        </Text>
      </View>
      <MaskedAmountPair
        amount={metric.amount}
        amountStyle={[
          styles.phoneMetricValue,
          isZero ? styles.phoneMetricValueZero : null,
        ]}
        currency={metric.currency}
        currencyStyle={styles.phoneMetricCurrency}
        nestedCurrency
      />
      {/* Only the lifetime total carries its hint here. It stopped being
          purchase cashback alone the day quest prizes and referral bonuses
          started paying into the wallet, and the label alone no longer accounts
          for the figure. The hint was drawn only by the desktop card, so on a
          phone the correction never appeared. Four hints in a 2x2 grid would be
          noise; this is the tile whose meaning actually moved. */}
      {metric.metricId === "totalEarned" && metric.hint ? (
        <Text numberOfLines={3} style={styles.phoneMetricHint}>
          {tc(metric.hint)}
        </Text>
      ) : null}
    </View>
  );
}

function WalletMetricCard({
  compact,
  featured = false,
  featuredCompact = false,
  metric,
  showWithdrawAction,
}: {
  compact: boolean;
  featured?: boolean;
  featuredCompact?: boolean;
  metric: WalletMetric;
  showWithdrawAction: boolean;
}) {
  const styles = useThemedStyles(createWalletScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  // Keyed on metricId, never on the label: #1347 renamed every label and these
  // branches silently stopped matching (see walletMetricIdentity).
  const Icon = walletMetricUsesWalletIcon(metric.metricId)
    ? WalletCardsIcon
    : walletMetricUsesHourglassIcon(metric.metricId)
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
    showWithdrawAction &&
    isWithdrawableGoGoCashMetric(metric.metricId) &&
    (metric.amountTHB === undefined || metric.amountTHB > 0);
  const metricTestID = resolveWalletMetricTestID(metric.metricId);

  const metricContent = (
    <>
      <View style={[styles.metricTopRow, compact ? styles.metricTopRowCompact : null]}>
        <View
          style={[
            styles.metricIcon,
            compact ? styles.metricIconCompact : null,
            featured ? styles.metricIconFeatured : null,
          ]}
        >
          <Icon
            color={colors.primaryDark}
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
        <MaskedAmountPair
          adjustsFontSizeToFit
          amount={metric.amount}
          amountStyle={[
            styles.metricAmount,
            compact ? styles.metricAmountCompact : null,
            featured ? styles.metricAmountFeatured : null,
            featuredCompact ? styles.metricAmountFeaturedCompact : null,
          ]}
          currency={metric.currency}
          currencyStyle={[
            styles.metricCurrency,
            compact ? styles.metricCurrencyCompact : null,
            featured ? styles.metricCurrencyFeatured : null,
          ]}
          numberOfLines={1}
        />
      </View>
    </>
  );

  return (
    <View
      style={[
        styles.metricCard,
        !featured && !compact ? styles.metricCardRowItem : null,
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

function createWalletScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
  /**
   * Section rhythm for the phone page, matching Account Settings (founder call
   * 2026-08-13). Supplies the padding too: the frame's `contentStyle` REPLACES its
   * default rather than merging, so passing a gap alone would drop the 16pt gutter.
   */
  /**
   * Zero-height marker for `scrollListToTop`, where the top pagination toolbar used to
   * be. It measures against the shell's ScrollView, so it has to be a real View in the
   * layout — but it must add no space of its own, or removing the toolbar would leave a
   * gap behind it.
   */
  listAnchor: {
    height: 0,
  },
  /* ---- phone summary: the two-by-two (founder call 2026-08-13) ---- */
  phoneMetricGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  phoneMetricCell: {
    backgroundColor: pickThemed(colors, "#F7F9F8", colors.card),
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    flexBasis: 0,
    flexGrow: 1,
    // Two per row: anything under half the container forces the wrap, and the gap
    // takes the remainder. A hard 48% would not survive a long Thai label.
    minWidth: "44%",
    padding: spacing.md,
  },
  /** Lifetime totals: unfilled and dashed, so history reads apart from live movement. */
  phoneMetricCellLifetime: {
    backgroundColor: "transparent",
    borderStyle: "dashed",
  },
  phoneMetricCellFull: {
    // LINE's in-app browser collapses the inherited grid cell (`flexBasis: 0`
    // + `flexGrow: 1`) to a label-sized box, so the amount painted outside the
    // mint bar. This row is a column sibling of the two-by-two, not a grid cell.
    alignSelf: "stretch",
    flexBasis: "auto",
    flexDirection: "column",
    flexGrow: 0,
    flexShrink: 0,
    marginTop: spacing.sm,
    minWidth: "100%",
    width: "100%",
  },
  phoneMetricLabelRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
    marginBottom: 4,
  },
  phoneMetricDot: {
    borderRadius: 999,
    height: 7,
    width: 7,
  },
  // Same two hues the transaction list already uses for these states, so one page
  // does not describe "pending" in two colours.
  phoneMetricDotPending: {
    backgroundColor: pickThemed(colors, "#B26A00", "#E8B057"),
  },
  phoneMetricDotRejected: {
    backgroundColor: pickThemed(colors, "#C0392B", colors.danger),
  },
  phoneMetricLabel: {
    color: colors.muted,
    flex: 1,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "600",
  },
  phoneMetricValue: {
    color: colors.ink,
    flexShrink: 0,
    fontFamily: typography.family,
    // 20, not 22: at 375pt a grid cell is ~134pt of usable width, and "3,187.25 THB"
    // at 22 wraps the currency onto its own line. Never truncate a money figure to fit
    // — a six-figure balance has to stay readable, so the type gives way instead.
    fontSize: 22,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
  phoneMetricValueZero: {
    color: colors.muted,
    fontWeight: "700",
  },
  phoneMetricHint: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.caption,
    fontWeight: typography.captionWeight,
    lineHeight: typography.captionLineHeight,
    marginTop: spacing.xs,
  },
  phoneMetricCurrency: {
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "600",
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
    fontSize: 28,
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
    height: 44,
    justifyContent: "center",
    width: 44,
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
    fontSize: 15,
    lineHeight: 19,
  },
  couponLink: {
    alignSelf: "flex-start",
    justifyContent: "center",
    minHeight: 44,
    paddingVertical: spacing.sm,
  },
  couponLinkText: {
    color: colors.primaryDark,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "600",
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
    boxShadow: pickThemed(
      colors,
      "0 12px 28px rgba(0, 93, 70, 0.08)",
      "0 12px 28px rgba(0, 0, 0, 0.28)",
    ),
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
    minHeight: 44,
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
    color: colors.onPrimary,
    fontFamily: typography.family,
    fontSize: 15,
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
    fontSize: 15,
    fontWeight: "400",
    lineHeight: 17,
  },
  metricLabelFeatured: {
    fontSize: 17,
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
    fontSize: 20,
  },
  metricCurrencyCompact: {
    fontSize: 13,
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
  metricCopy: {
    flex: 1,
    gap: 4,
    minWidth: 0,
  },
  metricLabel: {
    color: pickThemed(colors, "#1B3854", colors.ink),
    fontFamily: typography.family,
    fontSize: 20,
    fontWeight: "700",
  },
  metricHint: {
    color: pickThemed(colors, "#7289A0", colors.muted),
    fontFamily: typography.family,
    fontSize: typography.body,
    lineHeight: 22,
  },
  metricHintFeatured: {
    fontSize: 15,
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
    fontSize: 15,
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
    fontSize: 13,
    fontWeight: "600",
  },
  transactionArea: {
    gap: spacing.md,
    width: "100%",
  },
  /**
   * Two sections, not one wrapping row (founder call 2026-08-13): search across the
   * full width, then Date Range and Status as equal halves beneath it.
   *
   * Wrapping made the arrangement a function of screen width — at 375pt search took
   * the first line and the pills shared the second, but a slightly wider phone put
   * search and one pill together and dropped the other, so the pair stopped reading
   * as a pair. Explicit rows have nothing left to wrap.
   */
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
  txInfoPressable: {
    flexShrink: 1,
    minWidth: 0,
  },
  txIdCopyButton: {
    alignItems: "center",
    minWidth: 24,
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
    color: pickThemed(colors, "#00B14F", "#4ADE80"),
  },
  txAmountWithdraw: {
    color: pickThemed(colors, "#C0392B", colors.danger),
  },
  // Normal weight — the pill's tinted background already carries the emphasis
  // (design feedback 2026-07-10).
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
  // #1340/#1420 pagination controls live in @mobile/wallet/WalletTransactionPagination —
  // the toolbar renders at BOTH ends of the list, so its styles belong with it.
  // #1864 — the empty-state card/typography moved to the shared CustomerRouteState;
  // only the founder illustration's sizing stays local (it rides the `icon` prop).
  emptyImage: {
    height: 123,
    opacity: 0.62,
    width: 190,
  },
});
}
