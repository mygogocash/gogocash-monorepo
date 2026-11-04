import { useEffect, useMemo, useRef, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import {
  formatWalletTxBrand,
  mapListCheckToWalletTxRows,
} from "@mobile/api/walletTransactions";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { isHomeWidgetsEnabled } from "@mobile/config/featureFlags";
import { useCopy } from "@mobile/i18n/useCopy";
import { useGuideWalletMetrics } from "@mobile/screens/guide/guideWalletMetrics";

import {
  WALLET_WIDGET_AMOUNT_HIDDEN,
  WALLET_WIDGET_LATEST,
  WALLET_WIDGET_PENDING,
  WALLET_WIDGET_PENDING_AMOUNT,
  WALLET_WIDGET_READY,
  WALLET_WIDGET_SIGN_IN,
  WALLET_WIDGET_UPDATED,
} from "./walletWidgetCopy";
import { useWidgetSettings } from "./widgetSettings";
import {
  buildSignedOutWalletWidgetProps,
  buildWalletWidgetSnapshot,
  selectLatestCashbackRow,
  type WalletWidgetLabels,
  type WalletWidgetLatestCashback,
} from "./widgetSnapshot";
import {
  bindDefaultWalletWidgetLoader,
  resolveWalletWidgetOwner,
  setWalletWidgetSignedOutCard,
  startWalletWidgetSessionSync,
  writeWalletWidgetSnapshot,
} from "./widgetWriter";

/**
 * Keeps the GoGoCash Wallet home-screen widget in step with the app.
 *
 * Renders nothing. Mounted once, inside the providers (it needs React Query,
 * the session snapshot and the locale), from `app/_layout.tsx`.
 *
 * When it writes:
 *   - at start, once the stored widget settings and the session are known;
 *   - whenever the wallet figures, the latest cashback, the language or the
 *     widget settings change;
 *   - on return to the foreground (the writer skips the push when nothing
 *     changed, so this costs no widget reload);
 *   - on sign-out and account switch, through the writer's session sync,
 *     which resets every widget to the signed-out card straight away.
 *
 * Data comes from the same React Query resources the wallet and the guide
 * Home already read (`useGuideWalletMetrics`), so it adds no new endpoint.
 * It does keep those queries mounted for the whole session, which matters on
 * lanes where nothing else on screen reads them at start (see the handoff).
 */
export function HomeWidgetBridge() {
  // Off unless EXPO_PUBLIC_ENABLE_HOME_WIDGETS is "1" on iOS or Android: with
  // it off nothing below mounts, so no wallet query runs on its behalf.
  if (!isHomeWidgetsEnabled()) return null;
  return <HomeWidgetWriter />;
}

/** Identity of the figures on the card, used to stamp "Updated HH:MM". */
function figuresKey(
  owner: string,
  metrics: ReturnType<typeof useGuideWalletMetrics>,
): string | null {
  if (!metrics) return null;
  return JSON.stringify([
    owner,
    ...metrics
      .filter(
        (metric) =>
          metric.metricId === "gogocashWithdrawable" ||
          metric.metricId === "pending",
      )
      .map((metric) => [metric.metricId, metric.amountTHB, metric.currency]),
  ]);
}

function HomeWidgetWriter(): null {
  const tc = useCopy();
  const session = useMobileSessionSnapshot();
  const owner = resolveWalletWidgetOwner(session);
  const metrics = useGuideWalletMetrics();
  const txResource = useCustomerAccountResource({
    fixtureData: [] as unknown[],
    resourceId: "walletTransactions",
  });
  const { ready: settingsReady, settings } = useWidgetSettings();
  const [, setForegroundCount] = useState(0);
  /** When the current figures were first seen in this process. */
  const readAt = useRef<{ key: string; at: number } | null>(null);

  useEffect(() => {
    bindDefaultWalletWidgetLoader();
    return startWalletWidgetSessionSync();
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener(
      "change",
      (next: AppStateStatus) => {
        if (next === "active") setForegroundCount((count) => count + 1);
      },
    );
    return () => subscription.remove();
  }, []);

  const labels = useMemo<WalletWidgetLabels>(
    () => ({
      amountHidden: tc(WALLET_WIDGET_AMOUNT_HIDDEN),
      cashbackReady: tc(WALLET_WIDGET_READY),
      latest: tc(WALLET_WIDGET_LATEST),
      pending: tc(WALLET_WIDGET_PENDING),
      pendingAmount: tc(WALLET_WIDGET_PENDING_AMOUNT),
      signIn: tc(WALLET_WIDGET_SIGN_IN),
      updated: tc(WALLET_WIDGET_UPDATED),
    }),
    [tc],
  );

  const latestCashback = useMemo<WalletWidgetLatestCashback | null>(() => {
    const row = selectLatestCashbackRow(
      mapListCheckToWalletTxRows(txResource.data),
    );
    return row
      ? {
          amount: row.amount,
          currency: row.currency,
          merchantName: formatWalletTxBrand(row, tc),
          statusLabel: tc(row.statusLabel),
        }
      : null;
  }, [tc, txResource.data]);

  useEffect(() => {
    // Wait for the stored style, so the card is not drawn in the default and
    // redrawn a moment later (each push reloads the widget).
    if (!settingsReady) return;
    setWalletWidgetSignedOutCard(
      buildSignedOutWalletWidgetProps({ labels, settings }),
    );
  }, [labels, settings, settingsReady]);

  // Deliberately runs after every render (no dependency list): the inputs are
  // rebuilt each render, and the writer drops a push identical to the last.
  useEffect(() => {
    // Until the stored settings are read, "Hide amounts" is unknown: write
    // nothing rather than risk showing a balance the member chose to hide.
    if (!settingsReady || !owner) return;
    const key = figuresKey(owner, metrics);
    if (key && readAt.current?.key !== key) {
      readAt.current = { key, at: Date.now() };
    }
    const props = buildWalletWidgetSnapshot({
      figuresReadAt: key ? (readAt.current?.at ?? null) : null,
      labels,
      latestCashback,
      settings,
      signedIn: true,
      walletMetrics: metrics,
    });
    if (props) writeWalletWidgetSnapshot(owner, props);
  });

  return null;
}
