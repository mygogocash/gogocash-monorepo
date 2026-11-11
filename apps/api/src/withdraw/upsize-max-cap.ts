import mongoose from 'mongoose';
/**
 * #2845: the upsize event's Max cap (`offer.upsize_max_cap`) is what the app
 * shows as "Max cap" while the event is live (`resolveActiveShopMaxCap` in
 * apps/app/src/api/merchantMapper.ts, `resolveOfferMaxCapMajor` in
 * compare-rank.ts). This module makes the payout side honour the same number.
 *
 * The rule, per purchase (the same unit as the base `max_cap`):
 *
 *  - The purchase time (`datetime_conversion`) falls inside the offer's upsize
 *    window. Both ends are inclusive and read as Bangkok wall time, an unset
 *    or unreadable end is open (the rule compare-rank.ts has always used).
 *  - `upsize_max_cap` is a positive number. 0, a negative number or no value
 *    means there is no upsize cap, and the base Max cap rule applies
 *    (#2837 / D1: a base cap of 0 or below is Off, so the global limit applies,
 *    or 0 when that limit is not readable).
 *  - The purchase was made on or after `UPSIZE_MAX_CAP_ENFORCE_FROM`, which
 *    the owner sets to the production release time. Unset or unreadable means
 *    the upsize cap is not enforced at all: every Max cap is worked out
 *    exactly as before #2845. That makes the variable the kill switch.
 *
 * When all three hold, the upsize cap REPLACES the base cap for that purchase;
 * the fee and the pre-disclosure cutoff (#998) are untouched. The cap is
 * chosen, never accumulated, so working it out again gives the same amount.
 *
 * Snapshot. The window lives on the offer and admin edits or reuses it for the
 * next event, so the decision is saved on the purchase when it is first
 * ingested (`upsizeSnapshotFor`, written once by the ingest service):
 * `upsize_window_matched` and, when it matched, `upsize_max_cap_snapshot`.
 * A purchase with a snapshot is paid on it whatever the offer says later; only
 * a purchase with no snapshot (ingested before the snapshot existed) reads the
 * live offer (`resolveConversionUpsizeMaxCap`).
 *
 * `buildUpsizeMaxCapExpression` is the aggregation twin, used by the wallet,
 * both conversion lists and the withdrawal check through
 * `buildConversionMaxCapExpression`; test/conversion-payout-parity.e2e-spec.ts
 * checks the two against a real MongoDB.
 */

/** Bangkok, the clock admin enters upsize windows in. */
const UPSIZE_WINDOW_TIMEZONE = '+07:00';
const UPSIZE_DATE_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';
const UPSIZE_CLOCK_PATTERN = '^(\\d{1,2}):(\\d{2})(?::(\\d{2}))?$';
const START_FALLBACK_CLOCK = '00:00:00';
const END_FALLBACK_CLOCK = '23:59:59';

const ISO_INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * `UPSIZE_MAX_CAP_ENFORCE_FROM` as a Date, or null when the upsize cap is not
 * enforced. Only an ISO instant with an explicit offset counts: a bare date
 * would be read in the host timezone and shift the start by hours.
 */
export function resolveUpsizeMaxCapEnforceFrom(
  envValue?: string | null,
): Date | null {
  const raw = typeof envValue === 'string' ? envValue.trim() : '';
  if (!raw) return null;
  const parsed = ISO_INSTANT_PATTERN.test(raw) ? new Date(raw) : null;
  if (!parsed || !Number.isFinite(parsed.getTime())) {
    // Fail safe: an unreadable value must not start paying on a guessed date.
    console.warn(
      `[upsize-max-cap] UPSIZE_MAX_CAP_ENFORCE_FROM=${JSON.stringify(raw)} is not an ISO instant with an offset; the upsize Max cap is NOT enforced`,
    );
    return null;
  }
  return parsed;
}

/** The enforce-from time the running process reads. */
export function upsizeMaxCapEnforceFromEnv(): Date | null {
  return resolveUpsizeMaxCapEnforceFrom(
    process.env.UPSIZE_MAX_CAP_ENFORCE_FROM,
  );
}

/** The offer fields that decide whether its upsize cap applies. */
export type UpsizeMaxCapFields = {
  upsize_max_cap?: unknown;
  upsize_start_date?: unknown;
  upsize_end_date?: unknown;
  upsize_start_time?: unknown;
  upsize_end_time?: unknown;
};

export const UPSIZE_MAX_CAP_FIELDS = [
  'upsize_max_cap',
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
] as const;

function normalizeUpsizeClock(raw: string, fallback: string): string | null {
  const source = raw.trim() || fallback;
  const match = source.match(new RegExp(UPSIZE_CLOCK_PATTERN));
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = match[3] != null ? Number(match[3]) : 0;
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** Admin upsize clocks are Bangkok wall time, not the API host timezone. */
export function parseUpsizeBound(
  date: unknown,
  time: unknown,
  fallbackTime: string,
): number | null {
  if (typeof date !== 'string' || !date.trim()) return null;
  const day = date.trim();
  if (!new RegExp(UPSIZE_DATE_PATTERN).test(day)) return null;
  const rawTime = typeof time === 'string' ? time : '';
  const clock = normalizeUpsizeClock(rawTime, fallbackTime);
  if (!clock) return null;
  const ms = Date.parse(`${day}T${clock}${UPSIZE_WINDOW_TIMEZONE}`);
  if (!Number.isFinite(ms)) return null;
  // V8 rolls an impossible day (2026-02-30) into the next month; MongoDB's
  // $dateFromString refuses it. Refuse it here too so both read an open end.
  const bangkokDay = new Date(ms + 7 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  return bangkokDay === day ? ms : null;
}

/** Whether `atMs` is inside the upsize window, both ends inclusive. */
export function upsizeWindowContains(
  offer: UpsizeMaxCapFields,
  atMs: number,
): boolean {
  if (!Number.isFinite(atMs)) return false;
  const start = parseUpsizeBound(
    offer.upsize_start_date,
    offer.upsize_start_time,
    START_FALLBACK_CLOCK,
  );
  const end = parseUpsizeBound(
    offer.upsize_end_date,
    offer.upsize_end_time,
    END_FALLBACK_CLOCK,
  );
  if (start != null && atMs < start) return false;
  if (end != null && atMs > end) return false;
  return true;
}

/*
 * Only a stored date counts as a purchase time, exactly as the aggregation
 * twin requires `{ $type: '$datetime_conversion' } === 'date'`. A legacy
 * string or number time reads as "no time" on both sides, so the wallet and
 * the referral bonus can never disagree about it.
 */
function toEpochMs(value: Date | string | number | null | undefined): number {
  return value instanceof Date ? value.getTime() : Number.NaN;
}

/**
 * The upsize cap that replaces the base Max cap for one purchase, or null when
 * the base rule applies (no positive upsize cap, purchase outside the window,
 * purchase before the enforcement cutoff, or no readable purchase time).
 */
export function upsizeMaxCapForConversion(args: {
  offer: UpsizeMaxCapFields | null | undefined;
  datetimeConversion: Date | string | number | null | undefined;
  enforceFrom: Date;
}): number | null {
  const offer = args.offer;
  if (!offer) return null;
  const cap = offer.upsize_max_cap;
  if (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0) {
    return null;
  }
  const atMs = toEpochMs(args.datetimeConversion);
  if (!Number.isFinite(atMs) || atMs < args.enforceFrom.getTime()) {
    return null;
  }
  return upsizeWindowContains(offer, atMs) ? cap : null;
}

/** The purchase fields that carry the saved upsize decision. */
export type ConversionUpsizeSnapshot = {
  upsize_window_matched?: unknown;
  upsize_max_cap_snapshot?: unknown;
};

export const UPSIZE_SNAPSHOT_FIELDS = [
  'upsize_window_matched',
  'upsize_max_cap_snapshot',
  'upsize_snapshot_at',
] as const;

/**
 * The decision to save on a purchase at first ingest. Always a decision:
 * `upsize_window_matched: false` is saved too, so extending a window later
 * cannot reach back to a purchase already decided outside it.
 */
export function upsizeSnapshotFor(args: {
  offer: UpsizeMaxCapFields | null | undefined;
  datetimeConversion: Date | string | number | null | undefined;
  enforceFrom: Date;
  now: Date;
}): {
  upsize_window_matched: boolean;
  upsize_max_cap_snapshot?: number;
  upsize_snapshot_at: Date;
} {
  const cap = upsizeMaxCapForConversion(args);
  return cap === null
    ? { upsize_window_matched: false, upsize_snapshot_at: args.now }
    : {
        upsize_window_matched: true,
        upsize_max_cap_snapshot: cap,
        upsize_snapshot_at: args.now,
      };
}

function positiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : null;
}

/**
 * The upsize cap that replaces the base cap for one purchase, or null. Not
 * enforced (`enforceFrom` null): always null. A saved decision wins; only a
 * purchase with no decision reads the live offer.
 */
export function resolveConversionUpsizeMaxCap(args: {
  conversion: ConversionUpsizeSnapshot & { datetime_conversion?: unknown };
  offer: UpsizeMaxCapFields | null | undefined;
  enforceFrom: Date | null;
}): number | null {
  if (!args.enforceFrom) return null;
  const matched = args.conversion.upsize_window_matched;
  if (matched === true) {
    return positiveNumber(args.conversion.upsize_max_cap_snapshot);
  }
  if (matched === false) return null;
  return upsizeMaxCapForConversion({
    offer: args.offer,
    datetimeConversion: args.conversion.datetime_conversion as
      Date | string | number | null | undefined,
    enforceFrom: args.enforceFrom,
  });
}

/*
 * Aggregation twin. Reads `$offer.*` (the source-pinned offers `$lookup`) and
 * `$datetime_conversion`; evaluates to the upsize cap or null.
 */

function mongoTrimmedString(field: string) {
  return mongoose.trusted({
    $cond: [
      { $eq: [{ $type: field }, 'string'] },
      { $trim: { input: field } },
      '',
    ],
  });
}

/** `parseUpsizeBound` in aggregation form: a Date, or null for an open end. */
function mongoUpsizeBound(
  dateField: string,
  timeField: string,
  fallbackClock: string,
) {
  return mongoose.trusted({
    $let: {
      vars: {
        day: mongoTrimmedString(dateField),
        clock: mongoTrimmedString(timeField),
      },
      in: {
        $cond: [
          { $regexMatch: { input: '$$day', regex: UPSIZE_DATE_PATTERN } },
          {
            $let: {
              vars: {
                parts: {
                  $regexFind: {
                    input: {
                      $cond: [
                        { $eq: ['$$clock', ''] },
                        fallbackClock,
                        '$$clock',
                      ],
                    },
                    regex: UPSIZE_CLOCK_PATTERN,
                  },
                },
              },
              in: {
                $cond: [
                  { $eq: [{ $ifNull: ['$$parts', null] }, null] },
                  null,
                  {
                    $let: {
                      vars: {
                        h: { $arrayElemAt: ['$$parts.captures', 0] },
                        m: { $arrayElemAt: ['$$parts.captures', 1] },
                        s: {
                          $ifNull: [
                            { $arrayElemAt: ['$$parts.captures', 2] },
                            '00',
                          ],
                        },
                      },
                      in: {
                        // Out-of-range hours/minutes/seconds or an impossible
                        // day fail to parse and read as an open end, exactly
                        // as `parseUpsizeBound` returns null for them.
                        $dateFromString: {
                          dateString: {
                            $concat: [
                              '$$day',
                              'T',
                              {
                                $cond: [
                                  { $eq: [{ $strLenCP: '$$h' }, 1] },
                                  { $concat: ['0', '$$h'] },
                                  '$$h',
                                ],
                              },
                              ':',
                              '$$m',
                              ':',
                              '$$s',
                            ],
                          },
                          format: '%Y-%m-%dT%H:%M:%S',
                          timezone: UPSIZE_WINDOW_TIMEZONE,
                          onError: null,
                          onNull: null,
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
          null,
        ],
      },
    },
  });
}

/**
 * `resolveConversionUpsizeMaxCap` in aggregation form (enforced case only:
 * callers leave it out entirely when `enforceFrom` is null).
 */
export function buildUpsizeMaxCapExpression(enforceFrom: Date) {
  const snapshot = '$upsize_max_cap_snapshot';
  return mongoose.trusted({
    $switch: {
      branches: [
        {
          case: { $eq: ['$upsize_window_matched', true] },
          then: {
            $cond: [
              {
                $and: [{ $isNumber: snapshot }, { $gt: [snapshot, 0] }],
              },
              snapshot,
              null,
            ],
          },
        },
        { case: { $eq: ['$upsize_window_matched', false] }, then: null },
      ],
      default: buildLiveUpsizeMaxCapExpression(enforceFrom),
    },
  });
}

function buildLiveUpsizeMaxCapExpression(enforceFrom: Date) {
  const cap = '$offer.upsize_max_cap';
  const at = '$datetime_conversion';
  return mongoose.trusted({
    // Cheap checks first; `$cond` only parses the window for rows that have
    // a positive upsize cap and a purchase time past the cutoff.
    $cond: [
      {
        $and: [
          { $isNumber: cap },
          { $gt: [cap, 0] },
          { $eq: [{ $type: at }, 'date'] },
          { $gte: [at, enforceFrom] },
        ],
      },
      {
        $let: {
          vars: {
            upsizeStart: mongoUpsizeBound(
              '$offer.upsize_start_date',
              '$offer.upsize_start_time',
              START_FALLBACK_CLOCK,
            ),
            upsizeEnd: mongoUpsizeBound(
              '$offer.upsize_end_date',
              '$offer.upsize_end_time',
              END_FALLBACK_CLOCK,
            ),
          },
          in: {
            $cond: [
              {
                $and: [
                  {
                    $or: [
                      { $eq: ['$$upsizeStart', null] },
                      { $gte: [at, '$$upsizeStart'] },
                    ],
                  },
                  {
                    $or: [
                      { $eq: ['$$upsizeEnd', null] },
                      { $lte: [at, '$$upsizeEnd'] },
                    ],
                  },
                ],
              },
              cap,
              null,
            ],
          },
        },
      },
      null,
    ],
  });
}
