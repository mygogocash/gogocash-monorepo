import type { CustomerAccountResourceStatus } from "@mobile/account/customerAccountResource";
import {
  isCheckWithdrawResponse,
  isWalletResourceBlocking,
} from "@mobile/api/walletTypes";
import type { AccountDataSource } from "@mobile/auth/routeGuard";

/**
 * Available THB balance for the withdraw form.
 * Backend returns `null` when the check payload is missing/invalid so the UI
 * never presents a fake ฿0 during load or error.
 */
export function resolveWithdrawAvailableBalance(
  accountDataSource: AccountDataSource,
  walletData: unknown,
  fixturesDeduction = 0,
  fixtureNetAmountTHB: number,
): number | null {
  if (accountDataSource === "backend") {
    return isCheckWithdrawResponse(walletData) ? walletData.netAmountTHB : null;
  }
  return Math.max(0, fixtureNetAmountTHB - fixturesDeduction);
}

/** USD available balance for MiniPay manual withdraw (USDT/USDC/cUSD). */
export function resolveWithdrawAvailableBalanceUsd(
  accountDataSource: AccountDataSource,
  walletData: unknown,
): number | null {
  if (accountDataSource !== "backend") {
    // Fixtures have no MiniPay USD wallet surface.
    return 0;
  }
  return isCheckWithdrawResponse(walletData)
    ? Number(walletData.netAmount ?? 0)
    : null;
}

/** Gate the withdraw form until the backend wallet resource is usable. */
export function shouldBlockWithdrawForm(
  accountDataSource: AccountDataSource,
  walletStatus: CustomerAccountResourceStatus,
): boolean {
  return (
    accountDataSource === "backend" && isWalletResourceBlocking(walletStatus)
  );
}
