/**
 * Market-scoped withdrawal rules shared by the API and the customer app.
 *
 * Two rules live here, both of which previously existed twice — once on each
 * side of the wire — and drifted:
 *
 * 1. Fee/minimum precedence (#1905). The API resolver gained a per-market
 *    `FeeRate.withdraw_regions` lane while the app mirror still implemented
 *    only the pre-region precedence, so the app could quote a fee the server
 *    would not charge.
 * 2. Which payout rails a market may use (#1906). The app computed the allowed
 *    tab list and then consumed only a single boolean from it, and the server
 *    had no rail check at all, so a Vietnamese user could file a Thai bank
 *    withdrawal nobody could settle.
 *
 * Asking this contract rather than re-deriving keeps one definition of each
 * rule on both sides, the same way `violatesIosEquivalentLoginRule` does for
 * the login matrix.
 */

/** Markets the product is built to launch in. Mirrors `apps/api/src/utils/market.ts`. */
export const WITHDRAW_MARKETS = ['TH', 'VN', 'PH', 'LA'] as const;
export type WithdrawMarket = (typeof WITHDRAW_MARKETS)[number];

/**
 * The launch market. An absent or unrecognised market resolves here, which
 * keeps every pre-market account on the historical Thai lanes.
 */
export const DEFAULT_WITHDRAW_MARKET: WithdrawMarket = 'TH';

export type PayoutRail = 'bank' | 'promptpay' | 'crypto';

/**
 * Founder-locked launch payout per market.
 *
 * Thailand keeps both fiat rails plus crypto (crypto is additionally gated to
 * the MiniPay runtime on the client — this contract states what the MARKET
 * permits, not what the current platform surfaces). Every new market is
 * stablecoin-only: the Thai bank and PromptPay rails settle from a Thai
 * operator account and cannot pay a VN/PH/LA member.
 */
const MARKET_PAYOUT_RAILS: Readonly<
  Record<WithdrawMarket, readonly PayoutRail[]>
> = {
  TH: ['bank', 'promptpay', 'crypto'],
  VN: ['crypto'],
  PH: ['crypto'],
  LA: ['crypto'],
};

/** Canonicalise any market-ish input; unknown input falls back to the default market. */
export function toWithdrawMarket(value: unknown): WithdrawMarket {
  if (typeof value !== 'string') return DEFAULT_WITHDRAW_MARKET;
  const upper = value.trim().toUpperCase();
  return (WITHDRAW_MARKETS as readonly string[]).includes(upper)
    ? (upper as WithdrawMarket)
    : DEFAULT_WITHDRAW_MARKET;
}

/** Payout rails a market may use, in the order they should be offered. */
export function allowedPayoutRailsForMarket(
  market: unknown,
): readonly PayoutRail[] {
  return MARKET_PAYOUT_RAILS[toWithdrawMarket(market)];
}

/** True when a market may settle over the given rail. */
export function isPayoutRailAllowedForMarket(
  market: unknown,
  rail: PayoutRail,
): boolean {
  return allowedPayoutRailsForMarket(market).includes(rail);
}

/** True when a market has no fiat rail at all, so stablecoin is its only payout. */
export function isStablecoinOnlyMarket(market: unknown): boolean {
  const rails = allowedPayoutRailsForMarket(market);
  return !rails.includes('bank') && !rails.includes('promptpay');
}

export type WithdrawFeeRegionRuleLike = {
  countryCode?: string;
  currency?: string;
  feeWithdraw?: number;
  minimumWithdraw?: number;
};

export type WithdrawFeeRateLike = {
  fee_withdraw_thb?: number;
  fee_withdraw_usd?: number;
  minimum_withdraw_thb?: number;
  minimum_withdraw_usd?: number;
  global_withdraw_fee?: number;
  global_minimum_withdraw?: number;
  global_withdraw_currency?: string;
  withdraw_regions?: WithdrawFeeRegionRuleLike[];
};

export type ResolvedWithdrawFee = {
  baseFee: number;
  minWithdraw: number;
  currency: 'THB' | 'USD';
  /** Which lane produced the numbers — surfaced for tests and admin debugging. */
  source: 'region' | 'global' | 'scalar';
};

function asNonNegativeNumber(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

/**
 * Resolve the base fee and minimum for a withdrawal.
 *
 * Precedence, founder-decided 2026-08-16 (#1905):
 *
 *   1. A `withdraw_regions` rule for a NON-DEFAULT market, matched on
 *      (countryCode, fee-lane currency), with both numbers present.
 *   2. The `global_withdraw_fee` / `global_minimum_withdraw` override, when its
 *      currency matches the fee lane.
 *   3. The per-currency scalars.
 *
 * Thailand deliberately never reads a region rule. `withdraw_regions` has been
 * admin-editable since the schema shipped but was never read, so production may
 * already hold a TH row authored with no effect; letting it outrank the global
 * override would silently change live Thai fees the moment this deploys. Region
 * rules are therefore scoped to the markets they were introduced for.
 */
export function resolveWithdrawFeeRule(
  feeRate: WithdrawFeeRateLike,
  currency: string,
  market?: string,
): ResolvedWithdrawFee {
  const usesThbLane = currency.toUpperCase() === 'THB';
  const feeCurrency: 'THB' | 'USD' = usesThbLane ? 'THB' : 'USD';

  const marketCode = market?.trim().toUpperCase();
  if (marketCode && marketCode !== DEFAULT_WITHDRAW_MARKET) {
    const rule = (feeRate.withdraw_regions ?? []).find(
      (candidate) =>
        String(candidate.countryCode ?? '').toUpperCase() === marketCode &&
        String(candidate.currency ?? '').toUpperCase() === feeCurrency,
    );
    if (
      rule &&
      typeof rule.feeWithdraw === 'number' &&
      typeof rule.minimumWithdraw === 'number'
    ) {
      return {
        baseFee: asNonNegativeNumber(rule.feeWithdraw),
        minWithdraw: asNonNegativeNumber(rule.minimumWithdraw),
        currency: feeCurrency,
        source: 'region',
      };
    }
  }

  const globalCurrency = (
    feeRate.global_withdraw_currency || 'THB'
  ).toUpperCase();
  const useGlobal =
    typeof feeRate.global_withdraw_fee === 'number' &&
    globalCurrency === feeCurrency;

  const scalarFee = usesThbLane
    ? feeRate.fee_withdraw_thb
    : feeRate.fee_withdraw_usd;
  const scalarMin = usesThbLane
    ? feeRate.minimum_withdraw_thb
    : feeRate.minimum_withdraw_usd;

  if (useGlobal) {
    return {
      baseFee: asNonNegativeNumber(feeRate.global_withdraw_fee),
      minWithdraw: asNonNegativeNumber(
        feeRate.global_minimum_withdraw,
        asNonNegativeNumber(scalarMin),
      ),
      currency: feeCurrency,
      source: 'global',
    };
  }

  return {
    baseFee: asNonNegativeNumber(scalarFee),
    minWithdraw: asNonNegativeNumber(scalarMin),
    currency: feeCurrency,
    source: 'scalar',
  };
}
