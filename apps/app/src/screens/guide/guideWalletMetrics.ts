import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { useLinkedMyCashbackAvailableTHB } from "@mobile/account/useProfileWalletAmount";
import {
  mapCheckWithdrawToWalletMetrics,
  resolveWalletListCheckMetricExtras,
  type WalletMetricView,
} from "@mobile/api/walletMapper";
import { isCheckWithdrawResponse } from "@mobile/api/walletTypes";
import { getMobileEnv } from "@mobile/config/env";
import { webWalletCashbackSummary } from "@mobile/design/webDesignParity";

/**
 * The wallet figures for a guide page that is not the Wallet (Profile's money
 * card shows "total cashback earned"). Same sources and rule as the Wallet:
 * live amounts come from the backend or are zero; a fixture build shows the
 * fixture.
 */
export function useGuideWalletMetrics(): readonly WalletMetricView[] | null {
  const walletResource = useCustomerAccountResource({ fixtureData: webWalletCashbackSummary, resourceId: "wallet" });
  const txResource = useCustomerAccountResource({ fixtureData: [] as unknown[], resourceId: "walletTransactions" });
  const linkedMyCashbackTHB = useLinkedMyCashbackAvailableTHB();
  const extras = {
    ...resolveWalletListCheckMetricExtras(txResource.data),
    ...(linkedMyCashbackTHB != null && linkedMyCashbackTHB > 0 ? { myCashbackWithdrawableTHB: linkedMyCashbackTHB } : {}),
  };
  if (isCheckWithdrawResponse(walletResource.data)) {
    return mapCheckWithdrawToWalletMetrics(walletResource.data, webWalletCashbackSummary.metrics, extras);
  }
  if (walletResource.status === "empty") {
    return mapCheckWithdrawToWalletMetrics(
      { netAmount: 0, netAmountTHB: 0, totalPayoutTHB: 0, totalPayoutUSD: 0 },
      webWalletCashbackSummary.metrics,
      extras,
    );
  }
  // Money rule: a demo balance never shows as real money — fixtures only; a live build waits.
  return getMobileEnv().accountDataSource === "fixtures" ? (webWalletCashbackSummary.metrics as unknown as WalletMetricView[]) : null;
}

/** "฿3,504.60" for baht, "12.00 USD" otherwise; "—" while a live figure is still on its way. */
export function guideMoneyText(metric: { amount: string; currency: string } | undefined): string {
  if (!metric) return "—";
  return metric.currency === "THB" ? `฿${metric.amount}` : `${metric.amount} ${metric.currency}`;
}
