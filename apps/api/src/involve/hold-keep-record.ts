import mongoose from 'mongoose';
/**
 * Keep record for a held conversion (#2889, #5218).
 *
 * Keep on the Held screen records that an admin reviewed a hold and keeps it
 * held. It moves no money and no status. The first Keep stands: who kept it
 * and when never change (#5218).
 *
 * A SECOND KEEP CHANGES ONLY THE NOTE (founder option B, 6 Nov 2026). On a
 * kept row a Keep whose note differs from the current one records a note
 * change: the new note, who and when (`note_change`, the latest one) and a
 * `version` that counts the changes, which the write compares and sets so two
 * changes at once never both land. The first Keep's `at`, `by` and `note`
 * stay as they were; every change also writes its own Platform activity entry
 * (`conversion.quarantine_keep_note`, with the note before and after), which
 * holds the full history. The same note again is refused. A note change moves
 * no money and no status, and never releases.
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
 * and since #5862 (W-1) the shared ingest write drops them from every
 * partner payload (`withoutLegacyKeepStamp`), so no partner can plant one.
 */
export const HOLD_KEEP_FIELD = 'hold_keep';

/** The stamp a Keep writes in `raw`: the only record before #5218. */
export const LEGACY_KEEP_STAMP_FIELDS = [
  'hold_kept_at',
  'hold_kept_by',
  'hold_kept_note',
] as const;

/**
 * #5862 W-1: the payload with a `raw` that carries none of the stamp's keys.
 * The AccessTrade and Optimise mappers copy every field a notice sends into
 * `raw`, so without this a notice could plant a Keep on a held order. A new
 * `raw` object is returned; the caller's payload is not changed. A payload
 * whose `raw` has none of the keys is returned as it is.
 */
export function withoutLegacyKeepStamp<T extends Record<string, unknown>>(
  payload: T,
): T {
  const raw = objectOf(payload.raw);
  if (!raw || !LEGACY_KEEP_STAMP_FIELDS.some((field) => field in raw)) {
    return payload;
  }
  const kept = { ...raw };
  for (const field of LEGACY_KEEP_STAMP_FIELDS) delete kept[field];
  return { ...payload, raw: kept };
}

/** The latest note change on a kept row (#5218 round 3). */
export type HoldKeepNoteChange = { note: string; by: string; at: Date };

export type HoldKeepRecord = {
  at: Date;
  by: string;
  note: string;
  note_change?: HoldKeepNoteChange;
  /** How many note changes landed; absent before the first. */
  version?: number;
};

/**
 * Who kept a row and when, as the held list shows it, with the note it is
 * kept on now and, after a note change, who changed it and when.
 */
export type HoldKeepView = {
  at: unknown;
  by: unknown;
  note: unknown;
  note_updated: { by: unknown; at: unknown } | null;
};

/** The first Keep as a row with only the stamp carries it (before #5218). */
export type LegacyHoldKeep = { at: unknown; by: unknown; note: unknown };

/**
 * The clauses a Keep's write adds to its filter: the row carries neither the
 * record nor the stamp. A stored value of any kind counts, `null` and `''`
 * included, the same test `isHoldKept` makes.
 */
export const NOT_KEPT_FILTER = {
  [HOLD_KEEP_FIELD]: mongoose.trusted({ $exists: false }),
  'raw.hold_kept_at': mongoose.trusted({ $exists: false }),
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
 * record wins over the stamp; a part it does not carry is null. `note` is the
 * note the row is kept on now: the latest note change, else the first Keep's.
 */
export function holdKeepOf(row: unknown): HoldKeepView | null {
  if (!isHoldKept(row)) return null;
  const stored = objectOf(row) ?? {};
  if (stored[HOLD_KEEP_FIELD] !== undefined) {
    const record = objectOf(stored[HOLD_KEEP_FIELD]) ?? {};
    const change = objectOf(record.note_change);
    return {
      at: record.at ?? null,
      by: record.by ?? null,
      note: change ? (change.note ?? null) : (record.note ?? null),
      note_updated: change
        ? { by: change.by ?? null, at: change.at ?? null }
        : null,
    };
  }
  const raw = objectOf(stored.raw) ?? {};
  return {
    at: raw.hold_kept_at ?? null,
    by: raw.hold_kept_by ?? null,
    note: raw.hold_kept_note ?? null,
    note_updated: null,
  };
}

/**
 * The note a kept row is kept on now, as text, or null when it has none
 * (#5218 round 3): what a second Keep's note is compared with, after trimming.
 */
export function currentKeepNote(row: unknown): string | null {
  const note = holdKeepOf(row)?.note;
  return typeof note === 'string' ? note : null;
}

/**
 * The record's note-change count, which a note change compares and sets: 0
 * before the first change, and for a row with only the stamp.
 */
export function keepNoteVersion(row: unknown): number {
  const record = objectOf(objectOf(row)?.[HOLD_KEEP_FIELD]);
  const version = record?.version;
  return typeof version === 'number' && Number.isSafeInteger(version)
    ? version
    : 0;
}

/**
 * The first Keep from the stamp, for a kept row with no record yet (kept
 * before #5218); null when the row has a record. A note change on such a row
 * copies it into the record unchanged.
 */
export function legacyHoldKeepOf(row: unknown): LegacyHoldKeep | null {
  const stored = objectOf(row);
  if (!stored || stored[HOLD_KEEP_FIELD] !== undefined) return null;
  const raw = objectOf(stored.raw);
  if (!raw || raw.hold_kept_at === undefined) return null;
  return {
    at: raw.hold_kept_at,
    by: raw.hold_kept_by ?? null,
    note: raw.hold_kept_note ?? null,
  };
}
