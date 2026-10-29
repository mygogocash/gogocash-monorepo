/**
 * #3097 — optional persistence seam for the shared FX helpers in
 * `utils/helper.ts`.
 *
 * Nest wires a Mongo-backed implementation at boot (`FxRateStoreService`), so
 * the last good rates survive a restart or a deploy. Unit tests leave it unset
 * and exercise the in-memory path alone. Kept dependency-free so the plain
 * helper module can import it without pulling in Nest or Mongoose.
 */

/** One stored rate table and the moment our server fetched it. */
export type FxRateSnapshotValue = {
  readonly rates: Record<string, number>;
  readonly fetchedAt: Date;
  /** #3097 — the provider the table was stored with; absent on old rows. */
  readonly source?: string;
  /** #3097 — the Bank of Thailand day it was published for, when BOT priced it. */
  readonly botDay?: string;
};

/**
 * #3097 — which table priced a rate, as partner-order ingest stores it on a
 * non-THB order (`ingest_fx_source`, `ingest_fx_bot_day`,
 * `ingest_fx_last_good`).
 */
export type FxRateSource = {
  /** BOT_FX_SOURCE or EXCHANGERATE_API_FX_SOURCE; null when a stored table names none. */
  readonly provider: string | null;
  /** The Bank of Thailand publication day (YYYY-MM-DD) when BOT priced the table, else null. */
  readonly botDay: string | null;
  /**
   * True when a last-good table answered because the live fetch failed or was
   * backing off: process memory past its ten-minute window, or the stored
   * snapshot (also while a stored table is held in memory). False for a live
   * fetch of the last ten minutes.
   */
  readonly lastGood: boolean;
};

/** The `source` stored with a table exchangerate-api.com priced. */
export const EXCHANGERATE_API_FX_SOURCE = 'exchangerate-api.com/v4/latest';

export type FxRatePersistence = {
  loadLastGood(base: string): Promise<FxRateSnapshotValue | null>;
  /**
   * `source` names the provider that priced the table (#3097 D7): the Bank of
   * Thailand or exchangerate-api.com. `botDay` is the Bank of Thailand day the
   * table was published for, or null when BOT did not price it (#3097).
   */
  saveLastGood(
    base: string,
    rates: Record<string, number>,
    fetchedAt: Date,
    source: string,
    botDay: string | null,
  ): Promise<void>;
  /**
   * Fired when the live fetch failed AND neither process memory nor the stored
   * snapshot held a rate young enough to use. Dedup and delivery belong to the
   * Nest ops-alert path, not the helper.
   */
  onColdFetchFailure?(base: string): void;
};

const ISO_CURRENCY_CODE = /^[A-Z]{3}$/;

/**
 * Keep only `XXX -> positive finite number` entries.
 *
 * The rate table comes from a free public site we do not control, and its keys
 * become Mongo field names. Dropping anything that is not a three-letter code
 * keeps `$`- or `.`-bearing keys out of the database, and dropping non-positive
 * values means a stored table can never price an amount at zero.
 */
export function cleanFxRates(rates: unknown): Record<string, number> | null {
  if (!rates || typeof rates !== 'object' || Array.isArray(rates)) return null;
  const cleaned: Record<string, number> = {};
  for (const [code, value] of Object.entries(
    rates as Record<string, unknown>,
  )) {
    if (!ISO_CURRENCY_CODE.test(code)) continue;
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      cleaned[code] = value;
    }
  }
  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * #3097 — a Bank of Thailand day as stored and read: `YYYY-MM-DD`, else null.
 * A timestamp, a blank or a non-string is never stored or shown as a day.
 */
export function cleanFxBotDay(value: unknown): string | null {
  return typeof value === 'string' && ISO_DAY.test(value) ? value : null;
}

let fxRatePersistence: FxRatePersistence | null = null;

export function configureFxRatePersistence(
  persistence: FxRatePersistence | null,
): void {
  fxRatePersistence = persistence;
}

export function getFxRatePersistence(): FxRatePersistence | null {
  return fxRatePersistence;
}
