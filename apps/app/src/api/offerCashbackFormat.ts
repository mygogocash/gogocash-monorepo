/**
 * Shared headline cashback formatting for catalog cards + shop detail.
 * Keeps product-type fallback rules in one place (#428 review).
 */

import { cutMoney2 } from "@gogocash/contracts";

export type ProductTypeCashbackRow = {
  is_tagline?: unknown;
  pay_in?: unknown;
  commission_info?: unknown;
  name?: unknown;
  /** Affiliate-feed key mirrored onto product_type rows (#516). */
  minimum?: unknown;
  /** Fixed-amount rows (`pay_in: "cash"`): the member amount saved in admin (#3129). */
  amount?: unknown;
  /** Fixed-amount rows: the currency code saved with the amount (#3129). */
  currency?: unknown;
};

export function parsePercentNumber(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/%/g, "");
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/** Feed percent range text, hyphen or en dash: "0.49% - 2.45" (digits only, no letters). */
const PERCENT_RANGE = /^\d+(?:\.\d+)?\s*%?\s*[-\u2013]\s*\d+(?:\.\d+)?\s*%?$/;

/** A shown rate is cut to 2 decimals, never rounded (#3106). */
export function formatPercentValue(raw: unknown): string | null {
  const n = parsePercentNumber(raw);
  if (n != null) {
    return `${cutMoney2(n)}%`;
  }
  // #3129 — text keeps its own "%" or is not a percent at all: "%" is never
  // appended to partner text such as "USD 9.10". A feed percent range missing
  // its trailing "%" ("0.49% - 2.45") still gets one.
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.endsWith("%")) return trimmed;
    return trimmed.includes("%") && PERCENT_RANGE.test(trimmed)
      ? `${trimmed}%`
      : null;
  }
  return null;
}

/**
 * #3129 / #2846 — a fixed amount is shown only in THB or USD: the two
 * currencies the ledger pays in and the only two the admin cash field offers.
 * Never a partner currency; the app does not convert, so any other code hides
 * the row.
 */
const FIXED_AMOUNT_CURRENCIES: ReadonlySet<string> = new Set(["THB", "USD"]);

/**
 * #3129 — a fixed-amount row as a plain amount: "USD 6.37", "THB 50",
 * "THB 1,500". Cut to 2 decimals with the shared money helper (#3106), never
 * rounded up, so the figure never exceeds what the row pays. Null without a
 * positive amount or without a THB/USD currency code.
 */
export function formatFixedAmount(
  amount: unknown,
  currency: unknown,
): string | null {
  const code =
    typeof currency === "string" ? currency.trim().toUpperCase() : "";
  if (!FIXED_AMOUNT_CURRENCIES.has(code)) return null;
  const raw =
    typeof amount === "number"
      ? amount
      : typeof amount === "string" && amount.trim()
        ? Number(amount.trim())
        : Number.NaN;
  if (!Number.isFinite(raw)) return null;
  const value = cutMoney2(raw);
  if (!(value > 0)) return null;
  const [whole, cents] = value
    .toFixed(Number.isInteger(value) ? 0 : 2)
    .split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${code} ${cents ? `${grouped}.${cents}` : grouped}`;
}

const FIXED_AMOUNT_RATE = /^([A-Z]{3}) (\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)$/;

function parseFixedAmount(
  rate: unknown,
): { currency: string; value: number } | null {
  if (typeof rate !== "string") return null;
  const match = FIXED_AMOUNT_RATE.exec(rate.trim());
  if (!match) return null;
  return { currency: match[1], value: Number(match[2].replace(/,/g, "")) };
}

/** True for a fixed-amount rate string ("USD 17.64", #3129); a percent never is. */
export function isFixedAmountRate(rate: unknown): boolean {
  return parseFixedAmount(rate) != null;
}

/**
 * #3129 headline rule (founder decision, 2026-10-03): the highest percent
 * among the rates if any, otherwise the highest fixed amount. Amounts are
 * compared only within the first amount's currency, never across currencies.
 * A percent rate with no single number ("0.49% - 2.45%") still counts as a
 * percent: an amount never wins over it (null when no percent parses).
 */
export function highestCashbackRate(
  rates: readonly (string | null | undefined)[],
): string | null {
  let maxPercent: number | null = null;
  let sawPercent = false;
  let topAmount: { currency: string; value: number; rate: string } | null =
    null;
  for (const rate of rates) {
    if (rate == null) continue;
    const percent = parsePercentNumber(rate);
    if (percent != null) {
      if (maxPercent == null || percent > maxPercent) maxPercent = percent;
      continue;
    }
    const amount = parseFixedAmount(rate);
    if (!amount) {
      if (formatPercentValue(rate) != null) sawPercent = true;
      continue;
    }
    if (
      topAmount == null ||
      (amount.currency === topAmount.currency && amount.value > topAmount.value)
    ) {
      topAmount = { ...amount, rate: rate.trim() };
    }
  }
  if (maxPercent != null) return formatPercentValue(maxPercent);
  if (sawPercent) return null;
  return topAmount?.rate ?? null;
}

/** Min/max user-facing cashback among already-formatted rate strings. */
export function summarizeCashbackRange(
  rates: readonly string[],
): { from: string; upTo: string } | null {
  const nums = rates
    .map((rate) => parsePercentNumber(rate))
    .filter((n): n is number => n != null);
  if (nums.length === 0) return null;
  return {
    from: formatPercentValue(Math.min(...nums)) ?? "0%",
    upTo: formatPercentValue(Math.max(...nums)) ?? "0%",
  };
}

/** Highest user-facing cashback % among product-type rows (skips taglines / cash). */
export function highestProductTypeCashback(
  productType: readonly ProductTypeCashbackRow[] | null | undefined,
): string | null {
  if (!Array.isArray(productType)) return null;
  let max: number | null = null;
  for (const row of productType) {
    if (!row || typeof row !== "object") continue;
    if (row.is_tagline === true) continue;
    if (row.pay_in === "cash") continue;
    const n =
      parsePercentNumber(row.commission_info) ?? parsePercentNumber(row.minimum);
    if (n == null) continue;
    if (max == null || n > max) max = n;
  }
  return max == null ? null : formatPercentValue(max);
}

/** #3129 — formatted fixed-amount rows (skips taglines and unusable amounts). */
function fixedAmountRates(
  productType: readonly ProductTypeCashbackRow[] | null | undefined,
): string[] {
  if (!Array.isArray(productType)) return [];
  const rates: string[] = [];
  for (const row of productType) {
    if (!row || typeof row !== "object") continue;
    if (row.is_tagline === true || row.pay_in !== "cash") continue;
    const rate = formatFixedAmount(row.amount, row.currency);
    if (rate) rates.push(rate);
  }
  return rates;
}

/**
 * #3129 — true when a non-tagline, non-cash row shows a percent, including
 * feed range text ("0.49% - 2.45") that has no single number to rank.
 */
function hasPercentRow(
  productType: readonly ProductTypeCashbackRow[] | null | undefined,
): boolean {
  if (!Array.isArray(productType)) return false;
  return productType.some(
    (row) =>
      row != null &&
      typeof row === "object" &&
      row.is_tagline !== true &&
      row.pay_in !== "cash" &&
      (formatPercentValue(row.commission_info) ??
        formatPercentValue(row.minimum)) != null,
  );
}

/**
 * #3129 — product-type headline: the highest % row if there is one (null when
 * the only % rows are ranges, so commission_store decides as before),
 * otherwise the highest fixed amount.
 */
function productTypeHeadline(
  productType: readonly ProductTypeCashbackRow[] | null | undefined,
): string | null {
  if (hasPercentRow(productType)) {
    return highestProductTypeCashback(productType);
  }
  return highestCashbackRate(fixedAmountRates(productType));
}

/** Partner `Commission` text as a percent: its own "%" or a bare number, else null (#3129). */
function partnerPercent(commission: string | undefined): string | null {
  const trimmed = commission?.trim();
  if (!trimmed) return null;
  if (trimmed.includes("%")) return trimmed;
  return Number.isFinite(Number(trimmed)) ? `${trimmed}%` : null;
}

/**
 * True when `commission_store` is usable as the headline.
 * `0` / `"0"` / `"0%"` alone are treated as "no headline" when product-type
 * rates exist — admin update paths default missing commission to 0, so a
 * failed cashback save often looks like `0` + rows rather than missing.
 */
export function hasUsableCommissionStore(
  commissionStore: unknown,
  productTypeFallback: string | null,
): boolean {
  const formatted = formatPercentValue(commissionStore);
  if (!formatted) return false;
  if (!productTypeFallback) return true;
  const numeric =
    typeof commissionStore === "number"
      ? commissionStore
      : Number(String(commissionStore).replace(/%/g, "").trim());
  if (Number.isFinite(numeric) && numeric === 0) {
    return false;
  }
  return true;
}

/**
 * Catalog cards: the headline as a %-string, or the highest fixed amount
 * ("USD 17.64") when the rows hold amounts but no % (#3129). Never null:
 * `0%` when nothing is known.
 */
export function formatCatalogCashback(offer: {
  commission_store?: unknown;
  product_type?: readonly ProductTypeCashbackRow[] | null;
}): string {
  const fromRows = productTypeHeadline(offer.product_type);
  if (hasUsableCommissionStore(offer.commission_store, fromRows)) {
    return formatPercentValue(offer.commission_store) ?? "0%";
  }
  return fromRows ?? formatPercentValue(offer.commission_store) ?? "0%";
}

/**
 * Shop detail: prefer commission_store, then a percent partner commissions[0],
 * then product-type rows (% first, then fixed amounts). Partner text that is
 * not a percent ("USD 9.10") is skipped, never suffixed with "%" (#3129).
 * Returns null when nothing is available (caller shows "—").
 */
export function formatMerchantCashback(offer: {
  commission_store?: unknown;
  product_type?: readonly ProductTypeCashbackRow[] | null;
  commissions?: Array<{ Commission?: string } | null> | null;
}): string | null {
  const fromRows = productTypeHeadline(offer.product_type);
  if (hasUsableCommissionStore(offer.commission_store, fromRows)) {
    return formatPercentValue(offer.commission_store);
  }
  const commission = partnerPercent(offer.commissions?.[0]?.Commission);
  if (commission) return commission;
  return fromRows ?? formatPercentValue(offer.commission_store);
}
