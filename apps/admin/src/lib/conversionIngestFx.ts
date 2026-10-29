/**
 * #1953 — whether a conversion row carries the ingest FX pin.
 *
 * Present only when Involve (or another network) reported a non-ledger
 * currency and ingest converted it to USD. A THB/USD row takes the ledger
 * path and has none of these fields — that is a valid credit, not a missing
 * pin, and the admin modal must not invent one.
 */

export type ConversionIngestFxFields = {
  original_currency?: string | null;
  ingest_fx_rate?: number | null;
  ingest_fx_at?: Date | string | null;
  original_sale_amount?: number | null;
  original_payout?: number | null;
  // #3097 — which rate priced the row (absent on rows priced before it was kept).
  ingest_fx_source?: string | null;
  ingest_fx_bot_day?: string | null;
  ingest_fx_last_good?: boolean | null;
};

export function hasIngestFxPin(row: ConversionIngestFxFields): boolean {
  const currency =
    typeof row.original_currency === "string"
      ? row.original_currency.trim()
      : "";
  const rate = Number(row.ingest_fx_rate);
  return currency.length > 0 || (Number.isFinite(rate) && rate > 0);
}

/** Keep the stored rate verbatim — `toFixed(2)` would wipe a VND pin. */
export function formatIngestFxRate(rate: unknown): string | null {
  const n = typeof rate === "number" ? rate : Number(rate);
  if (!Number.isFinite(n) || n <= 0) return null;
  return String(n);
}

/** #3097 — the provider strings the API stores, as the admin names them. */
const INGEST_FX_SOURCE_LABELS: ReadonlyMap<string, string> = new Map([
  ["bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE", "Bank of Thailand"],
  ["exchangerate-api.com/v4/latest", "exchangerate-api.com"],
]);

/**
 * #3097 — which rate priced the row, on one line: the provider, the Bank of
 * Thailand day when BOT priced it, and whether a stored last-good rate
 * answered. Null when the row records none of it (priced before the source
 * was kept), so the modal shows nothing rather than a guess.
 */
export function formatIngestFxSource(
  row: ConversionIngestFxFields,
): string | null {
  const source =
    typeof row.ingest_fx_source === "string" ? row.ingest_fx_source.trim() : "";
  const lastGood = row.ingest_fx_last_good === true;
  if (!source && !lastGood) return null;
  const parts = [
    source
      ? (INGEST_FX_SOURCE_LABELS.get(source) ?? source)
      : "Source not recorded",
  ];
  const day =
    typeof row.ingest_fx_bot_day === "string"
      ? row.ingest_fx_bot_day.trim()
      : "";
  if (day) parts.push(`BOT day ${day}`);
  if (lastGood) parts.push("stored last-good rate");
  return parts.join(" · ");
}
