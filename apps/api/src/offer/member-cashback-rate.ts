import { cutMoney2 } from '@gogocash/contracts';

/**
 * #3129: the one API rule for a member rate shown to customers (founder
 * decision, 2026-10-21, "Option A").
 *
 * A member rate is shown only when one is set: `commission_store` above 0, or
 * `product_type` rows with a member percent or a THB/USD fixed amount. With no
 * member rate there is no figure at all (never "0%", never "—"), and the
 * caller shows its no-figure copy. The partner's own terms (`commissions`) are
 * never a member rate, so they are not an input: no displayed rate is ever
 * derived from the partner's rate, not even at the 70% member share.
 *
 * This is the app's rule, line for line: `memberCashbackRate`
 * (`apps/app/src/api/memberCashbackRate.ts`, PR #3856), which reads
 * `formatMerchantCashback` and `resolveListRate`. The app's own cases are in
 * `member-cashback-rate.spec.ts`, and the app's
 * `member-cashback-rate-api-parity.test.ts` runs both rules over one corpus, so
 * they cannot drift apart silently. Every shown figure is cut to 2 decimals
 * with the shared money rule, never rounded (#3106).
 *
 * It decides what is shown only. Payouts, stored rates and the member-rate
 * ceiling (`member-rate-rule.ts`, #3112) do not read it. That go-live check is
 * stricter on purpose: a programme cannot go live on percent rows alone, while
 * a live offer that has them still shows them here, as the app does.
 */

/** The member-rate fields of an offer. The partner's `commissions` are not one. */
export type MemberCashbackFields = {
  readonly commission_store?: unknown;
  readonly product_type?: unknown;
};

type ProductTypeRow = {
  is_tagline?: unknown;
  pay_in?: unknown;
  commission_info?: unknown;
  /** Affiliate-feed key mirrored onto product_type rows (#516). */
  minimum?: unknown;
  /** Fixed-amount rows (`pay_in: "cash"`): the member amount saved in admin. */
  amount?: unknown;
  /** Fixed-amount rows: the currency code saved with the amount. */
  currency?: unknown;
};

function productTypeRows(productType: unknown): ProductTypeRow[] {
  if (!Array.isArray(productType)) return [];
  return productType.filter(
    (row): row is ProductTypeRow => row != null && typeof row === 'object',
  );
}

function parsePercentNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/%/g, '');
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/** Feed percent range text, hyphen or en dash: "0.49% - 2.45". */
const PERCENT_RANGE = /^\d+(?:\.\d+)?\s*%?\s*[-–]\s*\d+(?:\.\d+)?\s*%?$/;

/** A shown rate is cut to 2 decimals, never rounded (#3106). */
function formatPercentValue(raw: unknown): string | null {
  const n = parsePercentNumber(raw);
  if (n != null) return `${cutMoney2(n)}%`;
  // Text keeps its own "%" or is not a percent at all: "%" is never appended
  // to text such as "USD 9.10". A feed range missing its trailing "%" gets one.
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.endsWith('%')) return trimmed;
    return trimmed.includes('%') && PERCENT_RANGE.test(trimmed)
      ? `${trimmed}%`
      : null;
  }
  return null;
}

/**
 * A fixed amount is shown only in THB or USD, the two currencies the ledger
 * pays in and the admin cash field offers (#2846). Any other code hides it.
 */
const FIXED_AMOUNT_CURRENCIES: ReadonlySet<string> = new Set(['THB', 'USD']);

/** "USD 6.37", "THB 50", "THB 1,500": cut to 2 decimals, never rounded up. */
function formatFixedAmount(amount: unknown, currency: unknown): string | null {
  const code =
    typeof currency === 'string' ? currency.trim().toUpperCase() : '';
  if (!FIXED_AMOUNT_CURRENCIES.has(code)) return null;
  const raw =
    typeof amount === 'number'
      ? amount
      : typeof amount === 'string' && amount.trim()
        ? Number(amount.trim())
        : Number.NaN;
  if (!Number.isFinite(raw)) return null;
  const value = cutMoney2(raw);
  if (!(value > 0)) return null;
  const [whole, cents] = value
    .toFixed(Number.isInteger(value) ? 0 : 2)
    .split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${code} ${cents ? `${grouped}.${cents}` : grouped}`;
}

const FIXED_AMOUNT_RATE = /^([A-Z]{3}) (\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)$/;

function parseFixedAmount(
  rate: string,
): { currency: string; value: number } | null {
  const match = FIXED_AMOUNT_RATE.exec(rate.trim());
  if (!match) return null;
  return { currency: match[1], value: Number(match[2].replace(/,/g, '')) };
}

/**
 * The highest percent among the rates if any, otherwise the highest fixed
 * amount, compared only within the first amount's currency. A percent with no
 * single number ("0.49% - 2.45%") still counts as a percent, so an amount
 * never wins over it.
 */
function highestCashbackRate(rates: readonly string[]): string | null {
  let maxPercent: number | null = null;
  let sawPercent = false;
  let topAmount: { currency: string; value: number; rate: string } | null =
    null;
  for (const rate of rates) {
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

/** Highest member % among product-type rows (skips taglines and cash rows). */
function highestProductTypePercent(
  rows: readonly ProductTypeRow[],
): string | null {
  let max: number | null = null;
  for (const row of rows) {
    if (row.is_tagline === true || row.pay_in === 'cash') continue;
    const n =
      parsePercentNumber(row.commission_info) ??
      parsePercentNumber(row.minimum);
    if (n == null) continue;
    if (max == null || n > max) max = n;
  }
  return max == null ? null : formatPercentValue(max);
}

/** Formatted fixed-amount rows (skips taglines and unusable amounts). */
function fixedAmountRates(rows: readonly ProductTypeRow[]): string[] {
  const rates: string[] = [];
  for (const row of rows) {
    if (row.is_tagline === true || row.pay_in !== 'cash') continue;
    const rate = formatFixedAmount(row.amount, row.currency);
    if (rate) rates.push(rate);
  }
  return rates;
}

/** True when a non-tagline, non-cash row shows a percent, ranges included. */
function hasPercentRow(rows: readonly ProductTypeRow[]): boolean {
  return rows.some(
    (row) =>
      row.is_tagline !== true &&
      row.pay_in !== 'cash' &&
      (formatPercentValue(row.commission_info) ??
        formatPercentValue(row.minimum)) != null,
  );
}

/**
 * Product-type headline: the highest % row if there is one (null when the
 * only % rows are ranges, so `commission_store` decides), otherwise the
 * highest fixed amount.
 */
function productTypeHeadline(rows: readonly ProductTypeRow[]): string | null {
  if (hasPercentRow(rows)) return highestProductTypePercent(rows);
  return highestCashbackRate(fixedAmountRates(rows));
}

/**
 * `commission_store` is the headline unless it is 0 while product-type rows
 * carry a rate: admin saves default a missing commission to 0, so a 0 beside
 * rows is "unset", not a 0% member rate.
 */
function hasUsableCommissionStore(
  commissionStore: unknown,
  productTypeFallback: string | null,
): boolean {
  if (!formatPercentValue(commissionStore)) return false;
  if (!productTypeFallback) return true;
  const numeric =
    typeof commissionStore === 'number'
      ? commissionStore
      : Number(String(commissionStore).replace(/%/g, '').trim());
  return !(Number.isFinite(numeric) && numeric === 0);
}

/** The highest figure in a rate string; percent figures win over bare numbers. */
function parseRatePercent(rate: string): number | null {
  const text = rate.replace(/(\d),(?=\d{3}\b)/g, '$1');
  const percents = [...text.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((match) =>
    Number(match[1]),
  );
  const numbers =
    percents.length > 0
      ? percents
      : [...text.matchAll(/\d+(?:\.\d+)?/g)].map((match) => Number(match[0]));
  const finite = numbers.filter((value) => Number.isFinite(value));
  return finite.length > 0 ? Math.max(...finite) : null;
}

/** A real figure or nothing: never "0%", "0.00" or "—". */
function realFigure(rate: string | null): string | null {
  if (rate == null) return null;
  const trimmed = rate.trim();
  if (!/\d/.test(trimmed)) return null;
  const value = parseRatePercent(trimmed);
  return value !== null && value > 0 ? trimmed : null;
}

/**
 * The member rate to show ("5%", "6.66%", "USD 17.64", "THB 1,500"), or null
 * when the offer has no member rate. Only `commission_store` and
 * `product_type` are read, whatever else the caller passes.
 */
export function memberCashbackRate(offer: MemberCashbackFields): string | null {
  const rows = productTypeRows(offer.product_type);
  const fromRows = productTypeHeadline(rows);
  const headline = hasUsableCommissionStore(offer.commission_store, fromRows)
    ? formatPercentValue(offer.commission_store)
    : (fromRows ?? formatPercentValue(offer.commission_store));
  return realFigure(headline);
}

const SINGLE_PERCENT = /^(\d+(?:\.\d+)?)%$/;

/**
 * The shown member rate as a number, for ranking by rate: 6.66 for "6.66%".
 * Null when there is no member rate, or it is a fixed amount or a range,
 * which have no single percent.
 */
export function memberCashbackPercent(
  offer: MemberCashbackFields,
): number | null {
  const match = SINGLE_PERCENT.exec(memberCashbackRate(offer) ?? '');
  return match ? Number(match[1]) : null;
}
