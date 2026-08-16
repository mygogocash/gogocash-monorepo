/**
 * Which markets are open, and whether each one's payouts are running.
 *
 * ## Why this is a contract and not two environment variables
 *
 * These rules shipped as env: `LAUNCHED_MARKETS` (an opt-in allowlist read by
 * registration placement, #1922) and `WITHDRAWAL_REQUESTS_ENABLED_<MARKET>` (a
 * per-market intake brake read by the withdraw gate, #1923). Env made them
 * operator-only — changing one meant a Railway variable edit and a redeploy, so
 * there was no way to pull a market's brake from the admin panel.
 *
 * The source of truth is now Mongo, and this module is the single definition of
 * how recorded rows resolve into state. The API gate and the admin panel both
 * ask it, so the panel can never show a state the gate would not enforce.
 *
 * ## The semantics that had to survive the move
 *
 * Every default here mirrors the env behaviour it replaces, because a market
 * that silently changed state on deploy would be a payout incident:
 *
 * - No rows at all resolves to "only the home market is open", exactly as unset
 *   `LAUNCHED_MARKETS` did.
 * - An absent withdrawal opinion leaves payouts RUNNING, exactly as an unset
 *   `WITHDRAWAL_REQUESTS_ENABLED_<MARKET>` never paused them. A dropped row must
 *   not be able to stop a live market.
 * - The launch gate outranks the brake: an unlaunched market refuses payouts
 *   whatever its brake says, the same layering `withdraw-gate.ts` had.
 * - The home market cannot be unlaunched. That is not a safety veto on the
 *   admin panel; it is the invariant registration already depended on, since
 *   every account that cannot be placed in its declared market falls back here.
 */

import {
  DEFAULT_WITHDRAW_MARKET,
  WITHDRAW_MARKETS,
  type WithdrawMarket,
} from "./market-withdraw.ts";

/** The market every unplaceable account falls back to. Always launched. */
export const HOME_MARKET: WithdrawMarket = DEFAULT_WITHDRAW_MARKET;

export const HOME_MARKET_ALWAYS_LAUNCHED_MESSAGE =
  `${HOME_MARKET} is the home market and cannot be closed: every account that cannot be placed in ` +
  `its declared market falls back to it, so closing it would strand registration itself. ` +
  `To stop its payouts, pause withdrawals for ${HOME_MARKET} instead.`;

/** A recorded row, typed loosely because it arrives from Mongo. */
export type MarketAvailabilityRowLike = {
  market?: unknown;
  launched?: unknown;
  withdrawals_enabled?: unknown;
};

export type MarketAvailabilityState = {
  /** May accounts be placed in this market? */
  launched: boolean;
  /**
   * The market's own brake. Note this is the RECORDED opinion, not the
   * effective answer — an unlaunched market refuses payouts even with this
   * true. Ask `isMarketWithdrawalEnabled` for the decision.
   */
  withdrawalsEnabled: boolean;
};

export type MarketAvailability = Record<
  WithdrawMarket,
  MarketAvailabilityState
>;

/**
 * A market code this build knows, or undefined.
 *
 * Deliberately not `toWithdrawMarket`, which folds unknown input to the home
 * market. Folding is right when placing an account (it must land somewhere) and
 * wrong here: an unknown market must not inherit Thailand's open brake.
 */
function knownMarket(value: unknown): WithdrawMarket | undefined {
  if (typeof value !== "string") return undefined;
  const code = value.trim().toUpperCase();
  return (WITHDRAW_MARKETS as readonly string[]).includes(code)
    ? (code as WithdrawMarket)
    : undefined;
}

/**
 * Resolve recorded rows into the state of every known market.
 *
 * Rows naming an unknown market are dropped rather than surfaced: they can only
 * come from a newer writer or a hand-edited document, and returning a key the
 * caller cannot resolve is worse than ignoring it. Non-boolean values are
 * likewise ignored rather than coerced — `"false"` is a string, and treating it
 * as an opinion would let a bad write pause a market by accident.
 */
export function resolveMarketAvailability(
  rows: readonly MarketAvailabilityRowLike[],
): MarketAvailability {
  const availability = {} as MarketAvailability;
  for (const market of WITHDRAW_MARKETS) {
    availability[market] = {
      launched: market === HOME_MARKET,
      withdrawalsEnabled: true,
    };
  }

  for (const row of rows) {
    const market = knownMarket(row.market);
    if (!market) continue;
    const current = availability[market];
    availability[market] = {
      launched:
        typeof row.launched === "boolean" ? row.launched : current.launched,
      withdrawalsEnabled:
        typeof row.withdrawals_enabled === "boolean"
          ? row.withdrawals_enabled
          : current.withdrawalsEnabled,
    };
  }

  // Last, so no row can win against it.
  availability[HOME_MARKET] = {
    ...availability[HOME_MARKET],
    launched: true,
  };

  return availability;
}

/** May accounts be placed in this market? Unknown markets are never launched. */
export function isMarketLaunched(
  availability: MarketAvailability,
  market: unknown,
): boolean {
  const code = knownMarket(market);
  return code ? availability[code].launched === true : false;
}

/**
 * May this market accept a withdrawal request right now?
 *
 * Both gates in one place: the market must be launched AND its brake must be
 * off. Callers that check only the brake would let an unlaunched market pay out.
 */
export function isMarketWithdrawalEnabled(
  availability: MarketAvailability,
  market: unknown,
): boolean {
  const code = knownMarket(market);
  if (!code) return false;
  const state = availability[code];
  return state.launched === true && state.withdrawalsEnabled === true;
}

/** The markets currently open, in declaration order. */
export function launchedMarketsFrom(
  availability: MarketAvailability,
): readonly WithdrawMarket[] {
  return WITHDRAW_MARKETS.filter((market) => availability[market].launched);
}
