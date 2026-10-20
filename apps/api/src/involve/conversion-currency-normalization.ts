/**
 * Ingest-time conversion currency normalization (M0.2, SEA expansion).
 *
 * The ledger understands exactly two currencies: THB (Thailand) and USD
 * (every other market). Affiliate networks in VN/PH/LA report conversions in
 * local currency (VND, PHP, ...), and before this module those rows fell
 * through every THB/USD fork downstream and were silently valued at ZERO
 * (see the quest-rank grouping in `point.service.ts`).
 *
 * Rules:
 * - THB/USD rows pass through untouched (canonical uppercase only).
 * - Any other currency is converted to USD at ingest. The original currency
 *   and amounts plus the applied rate are persisted on the conversion for
 *   audit and reconciliation.
 * - Re-ingests of the same conversion (authoritative re-pulls, postback
 *   retries) MUST reuse the rate pinned at first ingest — re-pricing history
 *   at today's rate would make a user's credited cashback drift day to day.
 * - #3097: if no rate is available (FX outage with no young-enough stored
 *   rate, or a currency the provider does not serve), the row is DEFERRED:
 *   returned in its original currency and amounts with `ingest_fx_pending`,
 *   never valued at zero and never at a guessed rate. The caller decides
 *   whether to store it as pending or refuse it; the next pull/postback that
 *   finds a rate fills in USD. Delay is acceptable; wrong or zero money is not.
 * - Non-numeric money is UNPRICEABLE: retrying cannot help.
 */

export const LEDGER_CURRENCIES = ['THB', 'USD'] as const;

export type LedgerCurrency = (typeof LEDGER_CURRENCIES)[number];

/** Machine flag_reason while a row awaits its first USD rate (#3097). */
export const INGEST_FX_PENDING_REASON = 'ingest_fx_pending';

/** Shape of `convertToUSD` in `utils/helper.ts`. */
export type FxToUsd = (
  currency: string,
  amount: number,
) => Promise<{ usdAmount: number | null; exchangeRate: number | null }>;

/** Monetary fields on a conversion that are denominated in `currency`. */
const CONVERTIBLE_AMOUNT_FIELDS = [
  'payout',
  'sale_amount',
  'base_payout',
  'bonus_payout',
] as const;

export type PinnedIngestFx = {
  original_currency?: unknown;
  ingest_fx_rate?: unknown;
  ingest_fx_pending?: unknown;
};

export type ConversionCurrencyNormalization =
  | { outcome: 'ledger'; conversion: Record<string, unknown> }
  | { outcome: 'converted'; conversion: Record<string, unknown>; rate: number }
  | {
      outcome: 'deferred';
      conversion: Record<string, unknown>;
      currency: string;
    }
  | { outcome: 'unpriceable'; currency: string };

export function isLedgerCurrency(value: unknown): value is LedgerCurrency {
  return (
    typeof value === 'string' &&
    (LEDGER_CURRENCIES as readonly string[]).includes(value)
  );
}

function canonicalCurrency(value: unknown): string {
  // Absent currency has always meant THB in the provider mappers — keep that
  // fallback here so pre-expansion payload shapes are byte-identical.
  const raw = String(value ?? 'THB').trim();
  return (raw || 'THB').toUpperCase();
}

/**
 * Resolve the FX rate to apply: the rate pinned on the existing document at
 * first ingest wins; a fresh quote is only fetched for a never-before-seen
 * conversion. A pinned rate is reused only when the original currency still
 * matches — a provider changing a conversion's currency across pulls is not
 * a repricing we invent an answer for; it re-prices at a fresh rate and the
 * caller's audit fields record the change.
 *
 * A row stored while waiting for a rate (`ingest_fx_pending`) was never pinned
 * at its current currency — any `ingest_fx_rate` left on it belongs to an
 * earlier currency — so it always takes a fresh quote (#3097).
 */
async function resolveUsdRate(
  currency: string,
  existing: PinnedIngestFx | null | undefined,
  fxToUsd: FxToUsd,
): Promise<number | null> {
  if (existing?.ingest_fx_pending === true) {
    return freshUsdRate(currency, fxToUsd);
  }
  const pinnedRate = Number(existing?.ingest_fx_rate);
  const pinnedCurrency =
    typeof existing?.original_currency === 'string'
      ? existing.original_currency.toUpperCase()
      : undefined;
  if (
    Number.isFinite(pinnedRate) &&
    pinnedRate > 0 &&
    pinnedCurrency === currency
  ) {
    return pinnedRate;
  }
  return freshUsdRate(currency, fxToUsd);
}

async function freshUsdRate(
  currency: string,
  fxToUsd: FxToUsd,
): Promise<number | null> {
  const quoted = await fxToUsd(currency, 1);
  const rate = Number(quoted.exchangeRate);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

/**
 * #3097 — the row as it would be stored while it waits for a rate: money
 * fields stay in the provider's currency and amounts, copied to `original_*`
 * as well so the later USD conversion reads the same fields it always does.
 * Null when a money field is not a number — that is unpriceable, not pending.
 */
function deferUnpricedConversion(
  conversion: Record<string, unknown>,
  currency: string,
): Record<string, unknown> | null {
  const deferred: Record<string, unknown> = {
    ...conversion,
    currency,
    original_currency: currency,
    ingest_fx_pending: true,
  };
  for (const field of CONVERTIBLE_AMOUNT_FIELDS) {
    const raw = conversion[field];
    if (raw === undefined || raw === null) continue;
    const amount = Number(raw);
    if (!Number.isFinite(amount)) return null;
    deferred[`original_${field}`] = amount;
    // Never a USD zero that could pass for a priced row.
    deferred[field] = amount;
  }
  return deferred;
}

export async function normalizeConversionCurrency(
  conversion: Record<string, unknown>,
  fxToUsd: FxToUsd,
  existing?: PinnedIngestFx | null,
  now: Date = new Date(),
): Promise<ConversionCurrencyNormalization> {
  const currency = canonicalCurrency(conversion.currency);
  if (isLedgerCurrency(currency)) {
    return {
      outcome: 'ledger',
      conversion: { ...conversion, currency },
    };
  }

  const rate = await resolveUsdRate(currency, existing, fxToUsd);
  if (rate === null) {
    const deferred = deferUnpricedConversion(conversion, currency);
    return deferred
      ? { outcome: 'deferred', conversion: deferred, currency }
      : { outcome: 'unpriceable', currency };
  }

  const converted: Record<string, unknown> = {
    ...conversion,
    currency: 'USD',
    original_currency: currency,
    ingest_fx_rate: rate,
    ingest_fx_at: now,
    // Explicit false so the write clears a pending flag a deferred ingest left.
    ingest_fx_pending: false,
  };
  for (const field of CONVERTIBLE_AMOUNT_FIELDS) {
    const raw = conversion[field];
    if (raw === undefined || raw === null) continue;
    const amount = Number(raw);
    if (!Number.isFinite(amount)) {
      // A non-numeric monetary field is not priceable — never guess.
      return { outcome: 'unpriceable', currency };
    }
    converted[`original_${field}`] = amount;
    // Micro-USD precision (1e-6) — the same minor-unit scale the withdraw
    // lane uses for stablecoins — so float multiplication artifacts never
    // reach stored money values.
    converted[field] = Math.round(amount * rate * 1e6) / 1e6;
  }
  return { outcome: 'converted', conversion: converted, rate };
}
