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
 * - #3106: a converted amount is cut toward zero to whole micro-USD (six
 *   places), never rounded. A re-pull at the pinned rate keeps the USD
 *   amount an earlier ingest stored from the same partner amount, so nothing
 *   stored is re-priced.
 * - #3097: the write that pins a FRESH rate also stores which table priced it
 *   (`ingest_fx_source`, `ingest_fx_bot_day`, `ingest_fx_last_good`). A re-pull
 *   at the pinned rate leaves them out, and an incoming payload can never set
 *   them, so they always describe the stored `ingest_fx_rate`.
 * - Non-numeric money is UNPRICEABLE: retrying cannot help.
 */

import type { FxRateSource } from 'src/fx/fx-rate-persistence';

export const LEDGER_CURRENCIES = ['THB', 'USD'] as const;

export type LedgerCurrency = (typeof LEDGER_CURRENCIES)[number];

/** Machine flag_reason while a row awaits its first USD rate (#3097). */
export const INGEST_FX_PENDING_REASON = 'ingest_fx_pending';

/**
 * Shape of `convertToUSDWithSource` in `utils/helper.ts`. `fxSource` (#3097)
 * is optional, so a plain `convertToUSD` still fits and stores null sources.
 */
export type FxToUsd = (
  currency: string,
  amount: number,
) => Promise<{
  usdAmount: number | null;
  exchangeRate: number | null;
  fxSource?: FxRateSource | null;
}>;

/** Monetary fields on a conversion that are denominated in `currency`. */
const CONVERTIBLE_AMOUNT_FIELDS = [
  'payout',
  'sale_amount',
  'base_payout',
  'bonus_payout',
] as const;

/** Micro-USD per USD: a converted amount keeps six places (#3106). */
const MICRO_USD_PER_USD = 1_000_000;

/**
 * #3097 — which table priced a row's rate, stored with the rate it describes.
 * Only a fresh quote here writes them; an incoming payload never does.
 */
const INGEST_FX_SOURCE_FIELDS = [
  'ingest_fx_source',
  'ingest_fx_bot_day',
  'ingest_fx_last_good',
] as const;

export type PinnedIngestFx = {
  original_currency?: unknown;
  ingest_fx_rate?: unknown;
  ingest_fx_pending?: unknown;
  /**
   * #3106: the USD amounts stored at the pinned rate, read back so a re-pull
   * keeps what an earlier ingest stored (see `convertedUsdAmount`).
   */
  payout?: unknown;
  sale_amount?: unknown;
  base_payout?: unknown;
  bonus_payout?: unknown;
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
 * The FX rate pinned on the existing document at first ingest, or null when
 * a fresh quote is needed. A pinned rate is reused only when the original
 * currency still matches — a provider changing a conversion's currency across
 * pulls is not a repricing we invent an answer for; it re-prices at a fresh
 * rate and the caller's audit fields record the change.
 *
 * A row stored while waiting for a rate (`ingest_fx_pending`) was never pinned
 * at its current currency — any `ingest_fx_rate` left on it belongs to an
 * earlier currency — so it always takes a fresh quote (#3097).
 */
function pinnedUsdRate(
  currency: string,
  existing: PinnedIngestFx | null | undefined,
): number | null {
  if (existing?.ingest_fx_pending === true) return null;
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
  return null;
}

/** A fresh quote and which table priced it (#3097). */
type FreshUsdQuote = {
  readonly rate: number;
  readonly fxSource: FxRateSource | null;
};

async function freshUsdRate(
  currency: string,
  fxToUsd: FxToUsd,
): Promise<FreshUsdQuote | null> {
  const quoted = await fxToUsd(currency, 1);
  const rate = Number(quoted.exchangeRate);
  return Number.isFinite(rate) && rate > 0
    ? { rate, fxSource: quoted.fxSource ?? null }
    : null;
}

/** The incoming row without the three source fields: a feed never sets them (#3097). */
function withoutIngestFxSource(
  conversion: Record<string, unknown>,
): Record<string, unknown> {
  const rest = { ...conversion };
  for (const field of INGEST_FX_SOURCE_FIELDS) delete rest[field];
  return rest;
}

/**
 * #3097 — the three source fields a fresh quote writes beside its rate. Null
 * for what the quote did not say, never a guess, so a row re-priced at a fresh
 * rate never keeps the source of its old one.
 */
function ingestFxSourceFields(
  fxSource: FxRateSource | null,
): Record<string, unknown> {
  return {
    ingest_fx_source: fxSource?.provider ?? null,
    ingest_fx_bot_day: fxSource?.botDay ?? null,
    ingest_fx_last_good: fxSource?.lastGood ?? null,
  };
}

/**
 * #3106 — a converted amount cut toward zero to whole micro-USD, never
 * rounded. Float noise is settled first at a thousandth of a micro-USD, so
 * 147 PHP x 0.028 (4.115999... in binary) stays 4.116. Three digits rather
 * than the six `cutMoneyToMinor` uses: at this scale a 10,000 USD amount is
 * 1e10 micro-USD, where one binary step is already about 2e-6.
 */
function cutToMicroUsd(value: number): number {
  const micro = Math.trunc(Number((value * MICRO_USD_PER_USD).toFixed(3)));
  return micro === 0 ? 0 : micro / MICRO_USD_PER_USD;
}

/**
 * The rounding ingest applied before #3106, bit for bit. Used only to
 * recognise a value an earlier ingest stored, never to produce a new one.
 */
function legacyRoundedMicroUsd(value: number): number {
  return Math.round(value * MICRO_USD_PER_USD) / MICRO_USD_PER_USD;
}

/**
 * The USD amount stored for one partner amount. At the pinned rate, a stored
 * value equal to the old rounding of the same partner amount is kept as it
 * is, so a re-pull that changes nothing never re-prices a stored amount
 * (#3106). A first ingest, a fresh rate or a changed partner amount is cut.
 */
function convertedUsdAmount(
  amount: number,
  rate: number,
  storedAtPinnedRate: unknown,
): number {
  const usd = amount * rate;
  if (
    typeof storedAtPinnedRate === 'number' &&
    storedAtPinnedRate === legacyRoundedMicroUsd(usd)
  ) {
    return storedAtPinnedRate;
  }
  return cutToMicroUsd(usd);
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
  // #3097: only a fresh quote below may set the source fields.
  const incoming = withoutIngestFxSource(conversion);
  const currency = canonicalCurrency(conversion.currency);
  if (isLedgerCurrency(currency)) {
    return {
      outcome: 'ledger',
      conversion: { ...incoming, currency },
    };
  }

  const pinnedRate = pinnedUsdRate(currency, existing);
  const fresh =
    pinnedRate === null ? await freshUsdRate(currency, fxToUsd) : null;
  const rate = pinnedRate ?? fresh?.rate ?? null;
  if (rate === null) {
    const deferred = deferUnpricedConversion(incoming, currency);
    return deferred
      ? { outcome: 'deferred', conversion: deferred, currency }
      : { outcome: 'unpriceable', currency };
  }

  const converted: Record<string, unknown> = {
    ...incoming,
    currency: 'USD',
    original_currency: currency,
    ingest_fx_rate: rate,
    ingest_fx_at: now,
    // Explicit false so the write clears a pending flag a deferred ingest left.
    ingest_fx_pending: false,
    // #3097: which table priced a fresh rate, written with that rate. A
    // re-pull at the pinned rate leaves the three fields out, so what is
    // stored (or its absence on a row priced before them) is never rewritten.
    ...(fresh ? ingestFxSourceFields(fresh.fxSource) : {}),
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
    // lane uses for stablecoins — cut, never rounded (#3106). Only a rate
    // pinned on the stored row may keep that row's stored amount.
    converted[field] = convertedUsdAmount(
      amount,
      rate,
      pinnedRate === null ? undefined : existing?.[field],
    );
  }
  return { outcome: 'converted', conversion: converted, rate };
}
