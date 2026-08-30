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

import {
  COMPILED_COUNTRY_CODES,
  countryByIso2,
  parseIso2,
  SEEDED_COUNTRIES,
  type CountryPayoutRail,
  type CountryRecord,
} from "./country-registry.ts";

/**
 * Compiled seed codes (TH/VN/PH/LA). Not a closed union — Create country
 * appends runtime rows. Prefer `COMPILED_COUNTRY_CODES` at new call sites.
 */
export const WITHDRAW_MARKETS = COMPILED_COUNTRY_CODES;
export type WithdrawMarket = string;

/**
 * The launch market. Absent or malformed market values resolve here so
 * pre-market accounts stay on Thai lanes. A valid unknown ISO-2 is NOT
 * folded here — read paths fail closed instead.
 */
export const DEFAULT_WITHDRAW_MARKET: WithdrawMarket = "TH";

/**
 * Shared USDT/USDC intake numbers for every USD-lane market (VN/PH/LA/ID/SG/MY/MM).
 * HQ still Resume-withdrawals from Availability. Seed skips a country that
 * already has a USD region row so an operator edit is not undone on boot.
 */
export const STABLECOIN_WITHDRAW_FEE_USD = 1;
export const STABLECOIN_MINIMUM_WITHDRAW_USD = 5;

export function usdLaneCountryCodes(
  countries: readonly CountryRecord[] = SEEDED_COUNTRIES,
): readonly string[] {
  return countries
    .filter((country) => country.fee_lane === "USD")
    .map((country) => country.iso2);
}

export type PayoutRail = CountryPayoutRail;

/**
 * Canonicalise a market code for WRITE placement of pre-market rows.
 *
 * A valid ISO-2 is kept (never folded to TH). Absent or malformed input
 * becomes the home market so legacy accounts without `market` stay on
 * Thai lanes. Read paths must use `parseIso2` / `isMarketLaunched` instead.
 */
export function toWithdrawMarket(value: unknown): WithdrawMarket {
  const iso2 = parseIso2(value);
  return iso2 ?? DEFAULT_WITHDRAW_MARKET;
}

/**
 * Payout rails a market may use.
 *
 * Absent/malformed market → compiled Thailand rails (legacy accounts).
 * A recognised ISO-2 not in the seeded country list → no rails (fail-closed).
 * Never inherit Thailand's bank/PromptPay because the code was unknown.
 */
export function allowedPayoutRailsForMarket(
  market: unknown,
  countries: readonly CountryRecord[] = SEEDED_COUNTRIES,
): readonly PayoutRail[] {
  const iso2 = parseIso2(market);
  if (!iso2) {
    return (
      countryByIso2(DEFAULT_WITHDRAW_MARKET, countries)?.payout_rails ?? []
    );
  }
  return countryByIso2(iso2, countries)?.payout_rails ?? [];
}

/** True when a market may settle over the given rail. */
export function isPayoutRailAllowedForMarket(
  market: unknown,
  rail: PayoutRail,
  countries: readonly CountryRecord[] = SEEDED_COUNTRIES,
): boolean {
  return allowedPayoutRailsForMarket(market, countries).includes(rail);
}

/** True when a market has no fiat rail at all, so stablecoin is its only payout. */
export function isStablecoinOnlyMarket(
  market: unknown,
  countries: readonly CountryRecord[] = SEEDED_COUNTRIES,
): boolean {
  const rails = allowedPayoutRailsForMarket(market, countries);
  return !rails.includes("bank") && !rails.includes("promptpay");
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
  currency: "THB" | "USD";
  /** Which lane produced the numbers — surfaced for tests and admin debugging. */
  source: "region" | "usd-lane-default" | "global" | "scalar";
};

function asNonNegativeNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

/**
 * Resolve the base fee and minimum for a withdrawal.
 *
 * Precedence, founder-decided 2026-08-16 (#1905) and extended 2026-08-30
 * (#2185 Phase 1b):
 *
 *   1. A `withdraw_regions` rule for a NON-DEFAULT market, matched on
 *      (countryCode, fee-lane currency), with both numbers present.
 *   2. Shared USDT/USDC constants when the market is on the USD fee lane and
 *      no authored region row exists (`usd-lane-default`). Avoids seeding ~190
 *      region rows that FeeForm would whole-array-replace.
 *   3. The `global_withdraw_fee` / `global_minimum_withdraw` override, when its
 *      currency matches the fee lane.
 *   4. The per-currency scalars.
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
  countries: readonly CountryRecord[] = SEEDED_COUNTRIES,
): ResolvedWithdrawFee {
  const usesThbLane = currency.toUpperCase() === "THB";
  const feeCurrency: "THB" | "USD" = usesThbLane ? "THB" : "USD";

  const marketCode = market?.trim().toUpperCase();
  if (marketCode && marketCode !== DEFAULT_WITHDRAW_MARKET) {
    const rule = (feeRate.withdraw_regions ?? []).find(
      (candidate) =>
        String(candidate.countryCode ?? "").toUpperCase() === marketCode &&
        String(candidate.currency ?? "").toUpperCase() === feeCurrency,
    );
    if (
      rule &&
      typeof rule.feeWithdraw === "number" &&
      typeof rule.minimumWithdraw === "number"
    ) {
      return {
        baseFee: asNonNegativeNumber(rule.feeWithdraw),
        minWithdraw: asNonNegativeNumber(rule.minimumWithdraw),
        currency: feeCurrency,
        source: "region",
      };
    }

    const country = countryByIso2(marketCode, countries);
    if (country?.fee_lane === "USD" && feeCurrency === "USD") {
      return {
        baseFee: STABLECOIN_WITHDRAW_FEE_USD,
        minWithdraw: STABLECOIN_MINIMUM_WITHDRAW_USD,
        currency: "USD",
        source: "usd-lane-default",
      };
    }
  }

  const globalCurrency = (
    feeRate.global_withdraw_currency || "THB"
  ).toUpperCase();
  const useGlobal =
    typeof feeRate.global_withdraw_fee === "number" &&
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
      source: "global",
    };
  }

  return {
    baseFee: asNonNegativeNumber(scalarFee),
    minWithdraw: asNonNegativeNumber(scalarMin),
    currency: feeCurrency,
    source: "scalar",
  };
}
