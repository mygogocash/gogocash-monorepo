import type { WalletMetricView } from "@mobile/api/walletMapper";
import type { WalletTxRow } from "@mobile/api/walletTransactions";
import { deepLinkRoutes } from "@mobile/config/mobileAppConfig";
import { formatCopyValues } from "@mobile/i18n/messages";
import { guideMoneyText } from "@mobile/screens/guide/guideWalletMetrics";

import { resolveWalletWidgetPalettes } from "./walletWidgetPalette";
import type {
  WalletWidgetProps,
  WidgetSettings,
} from "./walletWidgetTypes";

/**
 * Turns what the app already knows into finished props for the wallet widget.
 *
 * Pure on purpose: the widget renders whatever it is handed, in another
 * process, with no way to check anything. Every money, privacy and identity
 * rule therefore has to hold here, where it can be tested.
 *
 * MONEY
 *   Amounts are never computed or formatted here. They are the
 *   `WalletMetricView` rows the wallet screen itself renders
 *   (`mapCheckWithdrawToWalletMetrics`, cut to two decimals per #3106), shown
 *   through the wallet's own `guideMoneyText`. "Cashback ready" is the
 *   withdrawable GoGoCash figure (`/withdraw/check` `netAmountTHB`), the same
 *   figure as the wallet hero; "Pending" is list-check's pending total. See
 *   knowledge/ledger/wallet-state.md and conversion-net.md.
 *   A row without a numeric `amountTHB` is a fixture literal, not a live
 *   figure, and is refused: a demo balance must never read as real money.
 *
 * PRIVACY
 *   With "Hide amounts" on, no amount string is produced at all. The mask is a
 *   constant passed through the same formatter, so its length says nothing
 *   about the balance, and the latest line is dropped because it names a shop
 *   and an amount. A signed-out card carries no wallet field. The input has no
 *   session, token, id, email or phone, so none can leak into the props.
 */

/** The brand name, never translated. */
export const WALLET_WIDGET_BRAND_NAME = "GoGoCash";

/** The letter inside the brand mark. */
export const WALLET_WIDGET_BRAND_MARK = "G";

/** Stands in for the digits of a hidden amount. Fixed length by design. */
export const WALLET_WIDGET_MASKED_DIGITS = "••••";

/** Already-translated strings; templates keep their `{placeholder}` tokens. */
export type WalletWidgetLabels = {
  /** `tc("Amount hidden")` */
  readonly amountHidden: string;
  /** `tc("Cashback ready")` */
  readonly cashbackReady: string;
  /** `tc("Latest · {merchant}")` */
  readonly latest: string;
  /** `tc("Pending")` */
  readonly pending: string;
  /** `tc("Pending {amount}")` */
  readonly pendingAmount: string;
  /** `tc("Sign in to see your cashback")` */
  readonly signIn: string;
  /** `tc("Updated {time}")` */
  readonly updated: string;
};

/** The newest cashback row, already shaped for display by the caller. */
export type WalletWidgetLatestCashback = {
  /** `formatWalletTxBrand(row, tc)`: a shop name stays literal, our own labels are translated. */
  readonly merchantName: string;
  /** `WalletTxRow.amount`, e.g. "+42.00", as the transaction mapper wrote it. */
  readonly amount: string;
  /** `WalletTxRow.currency`. */
  readonly currency: string;
  /** `tc(row.statusLabel)`. */
  readonly statusLabel: string;
};

export type WalletWidgetSnapshotInput = {
  readonly signedIn: boolean;
  /** `useGuideWalletMetrics()`: the wallet's own rows, or null while loading. */
  readonly walletMetrics: readonly WalletMetricView[] | null;
  readonly latestCashback: WalletWidgetLatestCashback | null;
  /** When the app read these figures (epoch ms), for "Updated HH:MM". */
  readonly figuresReadAt: number | null;
  readonly labels: WalletWidgetLabels;
  readonly settings: WidgetSettings;
};

/** Asia/Bangkok is UTC+07:00 all year (Thailand keeps no daylight saving). */
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * 24-hour "HH:MM" in Asia/Bangkok, the wallet's reporting timezone
 * (`WALLET_REPORTING_TIMEZONE`). Fixed-offset arithmetic rather than `Intl`,
 * so the result does not depend on the engine's time-zone data.
 */
export function formatWidgetUpdatedTime(epochMs: number): string {
  const bangkok = new Date(epochMs + BANGKOK_OFFSET_MS);
  const hours = String(bangkok.getUTCHours()).padStart(2, "0");
  const minutes = String(bangkok.getUTCMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/**
 * The cashback worth naming on the medium card: the newest earning that has
 * not failed. Withdrawals are not cashback, and a rejected order is not news
 * to put on a home screen. Rows arrive newest first from
 * `mapListCheckToWalletTxRows`, but this does not rely on that.
 */
export function selectLatestCashbackRow(
  rows: readonly WalletTxRow[],
): WalletTxRow | null {
  let latest: WalletTxRow | null = null;
  for (const row of rows) {
    if (row.kind !== "earn" || row.status === "failed") continue;
    if (!latest || row.ts > latest.ts) latest = row;
  }
  return latest;
}

/** A live wallet row: it carries the unformatted figure the mapper computed. */
function liveMetric(
  metrics: readonly WalletMetricView[],
  metricId: "gogocashWithdrawable" | "pending",
): WalletMetricView | null {
  const metric = metrics.find((row) => row.metricId === metricId);
  return metric &&
    typeof metric.amountTHB === "number" &&
    Number.isFinite(metric.amountTHB)
    ? metric
    : null;
}

/** The fixed mask in the same shape the currency would take ("฿••••"). */
function maskedAmount(currency: string): string {
  return guideMoneyText({ amount: WALLET_WIDGET_MASKED_DIGITS, currency });
}

/** The fields every card shares, with all wallet fields empty. */
function baseCard(settings: WidgetSettings) {
  return {
    brandName: WALLET_WIDGET_BRAND_NAME,
    brandMark: WALLET_WIDGET_BRAND_MARK,
    readyLabel: "",
    readyAmount: "",
    pendingLabel: "",
    pendingAmount: "",
    pendingLine: "",
    amountHiddenLabel: "",
    latestLabel: "",
    latestAmount: "",
    latestStatus: "",
    updatedLabel: "",
    signedOutMessage: "",
    ...resolveWalletWidgetPalettes(settings.style),
  };
}

/** The card shown while nobody is signed in. Carries no wallet data. */
export function buildSignedOutWalletWidgetProps({
  labels,
  settings,
}: {
  labels: WalletWidgetLabels;
  settings: WidgetSettings;
}): WalletWidgetProps {
  return {
    ...baseCard(settings),
    state: "signedOut",
    signedOutMessage: labels.signIn,
    openUrl: deepLinkRoutes.login,
  };
}

/**
 * Props for the widget, or `null` when there is nothing true to show yet
 * (signed in, but the wallet has not loaded or returned only fixture rows).
 * On `null` the writer leaves the current card in place.
 */
export function buildWalletWidgetSnapshot(
  input: WalletWidgetSnapshotInput,
): WalletWidgetProps | null {
  const { labels, settings } = input;
  if (!input.signedIn) {
    return buildSignedOutWalletWidgetProps({ labels, settings });
  }

  const metrics = input.walletMetrics;
  if (!metrics) return null;
  const ready = liveMetric(metrics, "gogocashWithdrawable");
  const pending = liveMetric(metrics, "pending");
  // Fail closed: never put a different figure under "Cashback ready".
  if (!ready || !pending) return null;

  const hide = settings.hideAmounts;
  const readyAmount = hide ? maskedAmount(ready.currency) : guideMoneyText(ready);
  const pendingAmount = hide
    ? maskedAmount(pending.currency)
    : guideMoneyText(pending);
  const latest = hide ? null : input.latestCashback;

  return {
    ...baseCard(settings),
    state: "wallet",
    readyLabel: labels.cashbackReady,
    readyAmount,
    pendingLabel: labels.pending,
    pendingAmount,
    pendingLine: formatCopyValues(labels.pendingAmount, {
      amount: pendingAmount,
    }),
    amountHiddenLabel: hide ? labels.amountHidden : "",
    latestLabel: latest
      ? formatCopyValues(labels.latest, { merchant: latest.merchantName })
      : "",
    // The transaction list's own "<amount> <currency>" form.
    latestAmount: latest ? `${latest.amount} ${latest.currency}` : "",
    latestStatus: latest ? latest.statusLabel : "",
    updatedLabel:
      input.figuresReadAt !== null && Number.isFinite(input.figuresReadAt)
        ? formatCopyValues(labels.updated, {
            time: formatWidgetUpdatedTime(input.figuresReadAt),
          })
        : "",
    openUrl: deepLinkRoutes.wallet,
  };
}
