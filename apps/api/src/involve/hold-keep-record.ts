/**
 * Keep record for a held conversion (#2889, #5218).
 *
 * Keep on the Held screen records that an admin reviewed a hold and keeps it
 * held. It moves no money and no status. A second Keep is refused, so the
 * first one stands: who kept it, when and why (#5218).
 *
 * WHERE THE DECISION LIVES. `hold_keep` is a top-level field, written only by
 * `ConversionIngestService.recordQuarantineKeep`. `INTERNAL_ATTRIBUTION_FIELDS`
 * (conversion-ingest.service.ts) strips it from every partner payload, and
 * every conversion writer `$set`s the fields it carries, so no partner re-read
 * or postback can set, change or remove it. It follows the release receipt
 * (`hold_release`, hold-release-receipt.ts).
 *
 * WHY NOT `raw`. Before #5218 the Keep stamped `raw.hold_kept_*` only. `raw`
 * holds the partner's own fields: an Involve postback copies its query string
 * there, and every postback replaces `raw` whole, so the stamp vanished on the
 * next replay and a second Keep became possible again. The Keep still writes
 * that stamp, as a forensic copy a revert of this code still sees, and a row
 * kept before #5218 has only the stamp, so both count as kept. The Involve
 * postback mapper drops the stamp's keys from the query it copies into `raw`,
 * so a partner cannot plant one.
 */
export const HOLD_KEEP_FIELD = 'hold_keep';

/** The stamp a Keep writes in `raw`: the only record before #5218. */
export const LEGACY_KEEP_STAMP_FIELDS = [
  'hold_kept_at',
  'hold_kept_by',
  'hold_kept_note',
] as const;

export type HoldKeepRecord = { at: Date; by: string; note: string };

/** Who kept a row, when and why, as the held list shows it. */
export type HoldKeepView = { at: unknown; by: unknown; note: unknown };

/**
 * The clauses a Keep's write adds to its filter: the row carries neither the
 * record nor the stamp. A stored value of any kind counts, `null` and `''`
 * included, the same test `isHoldKept` makes.
 */
export const NOT_KEPT_FILTER = {
  [HOLD_KEEP_FIELD]: { $exists: false },
  'raw.hold_kept_at': { $exists: false },
} as const;

function objectOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * True when the row was kept: it carries the Keep record, or the stamp a Keep
 * wrote in `raw` (a row kept before #5218). A value of any kind counts, as in
 * `NOT_KEPT_FILTER`, so the preview, the decide and the write agree.
 */
export function isHoldKept(row: unknown): boolean {
  const stored = objectOf(row);
  if (!stored) return false;
  if (stored[HOLD_KEEP_FIELD] !== undefined) return true;
  return objectOf(stored.raw)?.hold_kept_at !== undefined;
}

/**
 * The Keep as the held list shows it, or null when `isHoldKept` is false. The
 * record wins over the stamp; a part it does not carry is null.
 */
export function holdKeepOf(row: unknown): HoldKeepView | null {
  if (!isHoldKept(row)) return null;
  const stored = objectOf(row) ?? {};
  if (stored[HOLD_KEEP_FIELD] !== undefined) {
    const record = objectOf(stored[HOLD_KEEP_FIELD]) ?? {};
    return {
      at: record.at ?? null,
      by: record.by ?? null,
      note: record.note ?? null,
    };
  }
  const raw = objectOf(stored.raw) ?? {};
  return {
    at: raw.hold_kept_at ?? null,
    by: raw.hold_kept_by ?? null,
    note: raw.hold_kept_note ?? null,
  };
}
