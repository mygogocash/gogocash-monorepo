/**
 * Ingest-time conversion currency normalization (M0.2, SEA expansion).
 *
 * The ledger understands exactly two currencies: THB (Thailand) and USD
 * (every other market). Affiliate networks in VN/PH/LA report conversions in
 * local currency (VND, PHP, ...), and before this module those rows fell
 * through every THB/USD fork downstream and were silently valued at ZERO
 * (see the quest-rank grouping in `quest-leaderboard.service.ts`).
 *
 * Rules:
 * - THB/USD rows pass through untouched (canonical uppercase only).
 * - Any other currency is converted to USD at ingest. The original currency
 *   and amounts plus the applied rate are persisted on the conversion for
 *   audit and reconciliation.
 * - Re-ingests of the same conversion (authoritative re-pulls, postback
 *   retries) MUST reuse the rate pinned at first ingest — re-pricing history
 *   at today's rate would make a user's credited cashback drift day to day.
 * - #3097: If no rate is available (FX outage on a cold cache with empty DB
 *   last-good), the row is DEFERRED: saved as Pending in the original
 *   currency/amount with `ingest_fx_pending`, never dropped and never valued
 *   at zero. The next pull/postback that finds a rate fills USD.
 * - Non-numeric money remains UNPRICEABLE: retrying cannot help.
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
 * A prior deferred row (`ingest_fx_pending`) has no pin — it must quote fresh.
 */
async function resolveUsdRate(
  currency: string,
  existing: PinnedIngestFx | null | undefined,
  fxToUsd: FxToUsd,
): Promise<number | null> {
  if (existing?.ingest_fx_pending === true) {
    const quoted = await fxToUsd(currency, 1);
    const rate = Number(quoted.exchangeRate);
    return Number.isFinite(rate) && rate > 0 ? rate : null;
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
  const quoted = await fxToUsd(currency, 1);
  const rate = Number(quoted.exchangeRate);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

function copyOriginalAmounts(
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
    if (!Number.isFinite(amount)) {
      return null;
    }
    deferred[`original_${field}`] = amount;
    // Keep the ledger money fields in the original currency until USD fills
    // in — never invent a USD zero that could look like a priced row.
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
    const deferred = copyOriginalAmounts(conversion, currency);
    if (!deferred) {
      return { outcome: 'unpriceable', currency };
    }
    return { outcome: 'deferred', conversion: deferred, currency };
  }

  const converted: Record<string, unknown> = {
    ...conversion,
    currency: 'USD',
    original_currency: currency,
    ingest_fx_rate: rate,
    ingest_fx_at: now,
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
