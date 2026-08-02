import type { AccountDataSource } from "@mobile/auth/routeGuard";
import type { CustomerAccountResourceStatus } from "@mobile/account/customerAccountResource";
import { isWalletResourceBlocking } from "@mobile/api/walletTypes";

/**
 * Wallet summary cards (Total Accumulated / Withdrawn) are driven by
 * POST /withdraw/list-check. Painting them from `/withdraw/check` alone lets
 * Total Accumulated briefly (or lastingly, on list-check error) fall back to
 * withdrawable `netAmountTHB` — a different money concept — which is the
 * navigate-away/reload flip reported for inconsistent wallet totals.
 *
 * In backend mode, hold the summary shell until list-check is ready too.
 * Fixtures mode keeps the design fixture authoritative and does not wait.
 */
export function isWalletSummaryShellBlocking(args: {
  accountDataSource: AccountDataSource;
  walletStatus: CustomerAccountResourceStatus;
  txStatus: CustomerAccountResourceStatus;
}): boolean {
  if (isWalletResourceBlocking(args.walletStatus)) {
    return true;
  }

  if (args.accountDataSource !== "backend") {
    return false;
  }

  return isWalletResourceBlocking(args.txStatus);
}
