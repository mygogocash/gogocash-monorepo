import {
  isStablecoinOnlyMarket,
  resolveWithdrawFeeRule,
  type CountryRecord,
} from "@gogocash/contracts";

import type { AccountDataSource } from "@mobile/auth/routeGuard";
import { isCheckWithdrawResponse } from "@mobile/api/walletTypes";

const FIXTURE_WITHDRAW_FEE = 20;
/**
 * The GoGoCash minimum, in THB. Matches what the back office configures and
 * what a live wallet reports.
 *
 * This is not only the fixtures value — it is also the floor used whenever a
 * wallet response omits every minimum field, so it is the number a real
 * customer can be held to. It read 300 for a long time: six times the actual
 * floor, which would tell someone holding 85 THB they cannot withdraw at all
 * while the API would have accepted the request.
 *
 * The minimum applies to the GoGoCash leg alone. A MyCashback amount riding
 * along does not help an under-floor GoGoCash amount clear it.
 */
const FIXTURE_MIN_WITHDRAW = 50;

/**
 * Fee and minimum for the withdraw screen.
 *
 * Precedence is NOT reimplemented here. It comes from the shared
 * `resolveWithdrawFeeRule` contract that the API's `resolveBaseWithdrawFee`
 * also delegates to, so the "you will receive" row and the amount gate can no
 * longer quote a number the server will not charge (#1905). What stays local is
 * only what is genuinely client-side: the fixture defaults and the
 * `feeAmountTHB` fallback for wallets that omit the fee document.
 *
 * `market` is the member's launch market from the session snapshot. Omitting it
 * resolves the default market, which is correct for accounts predating the
 * field.
 *
 * `countries` MUST be the live registry for a market outside the eight compiled
 * `SEEDED_COUNTRIES` (#2185 Phase 1b). Omitting it hides every registry-only
 * market from the `usd-lane-default` step, so the screen quotes the USD scalar
 * minimum while the API accepts the lane minimum — the member is blocked from a
 * withdrawal the server would have taken, which is the #1905 divergence this
 * mirror exists to prevent.
 */
export function resolveWithdrawFeeAndMin(
  accountDataSource: AccountDataSource,
  walletData: unknown,
  market?: string,
  countries?: readonly CountryRecord[],
): { fee: number; min: number } {
  // An empty array is "registry not loaded yet", not "no countries". Passing it
  // through would override the contract's SEEDED_COUNTRIES default and leave
  // every market rail-less — flipping even Thailand onto the USD lane for the
  // first frames after mount.
  const registry = countries && countries.length > 0 ? countries : undefined;

  if (accountDataSource === "backend" && isCheckWithdrawResponse(walletData)) {
    const feeDoc = walletData.fee;
    const resolved = resolveWithdrawFeeRule(
      feeDoc ?? {},
      // The screen quotes the THB bank lane; a stablecoin-only market's ledger
      // is USD, so it resolves the USD lane through the same contract call.
      isStablecoinOnlyMarket(market, registry) ? "USD" : "THB",
      market,
      registry,
    );

    // A wallet that omits the fee document still reports a flat THB fee. Use it
    // only when nothing was authored, never over a resolved rule.
    const authoredFee = resolved.baseFee > 0 || resolved.source !== "scalar";
    const authoredMin = resolved.minWithdraw > 0 || resolved.source !== "scalar";

    const fee = authoredFee
      ? resolved.baseFee
      : (walletData.feeAmountTHB ?? FIXTURE_WITHDRAW_FEE);
    const min = authoredMin ? resolved.minWithdraw : FIXTURE_MIN_WITHDRAW;

    return {
      fee: Number.isFinite(Number(fee)) ? Number(fee) : FIXTURE_WITHDRAW_FEE,
      min: Number.isFinite(Number(min)) ? Number(min) : FIXTURE_MIN_WITHDRAW,
    };
  }
  return { fee: FIXTURE_WITHDRAW_FEE, min: FIXTURE_MIN_WITHDRAW };
}
