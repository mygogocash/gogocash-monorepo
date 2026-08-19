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
