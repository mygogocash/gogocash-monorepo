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
};

/** The `source` stored with a table exchangerate-api.com priced. */
export const EXCHANGERATE_API_FX_SOURCE = 'exchangerate-api.com/v4/latest';

export type FxRatePersistence = {
  loadLastGood(base: string): Promise<FxRateSnapshotValue | null>;
  /**
   * `source` names the provider that priced the table (#3097 D7): the Bank of
   * Thailand or exchangerate-api.com.
   */
  saveLastGood(
    base: string,
    rates: Record<string, number>,
    fetchedAt: Date,
    source: string,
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

let fxRatePersistence: FxRatePersistence | null = null;

export function configureFxRatePersistence(
  persistence: FxRatePersistence | null,
): void {
  fxRatePersistence = persistence;
}

export function getFxRatePersistence(): FxRatePersistence | null {
  return fxRatePersistence;
}
