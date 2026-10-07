/**
 * #3097 — optional persistence seam for the shared FX helpers in
 * `utils/helper.ts`. Nest wires a Mongo-backed implementation at boot; unit
 * tests leave this unset and exercise the in-memory path alone.
 */
export type FxRateSnapshotMeta = {
  source: string;
  period?: string;
};

export type FxRatePersistence = {
  loadLastGood(base: string): Promise<Record<string, number> | null>;
  saveLastGood(
    base: string,
    rates: Record<string, number>,
    meta?: FxRateSnapshotMeta,
  ): Promise<void>;
  /**
   * Fired only when live fetch failed AND neither memory nor DB had a rate.
   * Dedup / delivery belongs to the Nest ops-alert path, not the helper.
   */
  onColdFetchFailure?(base: string): void;
};

let fxRatePersistence: FxRatePersistence | null = null;

export function configureFxRatePersistence(
  persistence: FxRatePersistence | null,
): void {
  fxRatePersistence = persistence;
}

export function getFxRatePersistence(): FxRatePersistence | null {
  return fxRatePersistence;
}
