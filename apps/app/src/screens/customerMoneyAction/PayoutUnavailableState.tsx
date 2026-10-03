import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { useCopy } from "@mobile/i18n/useCopy";

import { withdrawCopy } from "./moneyActionCopy";

/**
 * Withdraw and Add Payout Method for a market with no payout rail on this
 * build: a crypto-only market (VN, PH, LA) on a Solana dApp Store build,
 * which offers no crypto rail (#2998). Shown instead of a form, so a member is
 * never handed a bank form for a rail their market does not have. It states
 * the build, not a fault, and names no rail.
 */
export function PayoutUnavailableState({
  marketName,
}: {
  /** English registry name (`payoutUnavailableMarketName`), or null. */
  marketName: string | null;
}) {
  const tc = useCopy();
  const body = marketName
    ? tc(withdrawCopy.unavailableBodyMarket).replace("{market}", tc(marketName))
    : tc(withdrawCopy.unavailableBody);
  return (
    <CustomerRouteState
      body={body}
      embedded
      testID="payout-unavailable-state"
      title={tc(withdrawCopy.unavailableTitle)}
      variant="empty"
    />
  );
}
