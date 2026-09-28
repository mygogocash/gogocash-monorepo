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
 *    unchanged (#2837: only a positive cap is a cap).
 *  - The purchase was made on or after `UPSIZE_MAX_CAP_ENFORCE_FROM`, so
 *    amounts worked out before this rule shipped do not move.
 *
 * When all three hold, the upsize cap REPLACES the base cap for that purchase;
 * the fee and the pre-disclosure cutoff (#998) are untouched. The cap is
 * chosen, never accumulated, so working it out again gives the same amount.
 *
 * `buildUpsizeMaxCapExpression` is the aggregation twin, used by the wallet,
 * both conversion lists and the withdrawal check through
 * `buildConversionMaxCapExpression`; test/conversion-payout-parity.e2e-spec.ts
 * checks the two against a real MongoDB.
 */

/** Default first purchase time the upsize cap applies to: 29 Sep 2026 00:00 Bangkok. */
export const DEFAULT_UPSIZE_MAX_CAP_ENFORCE_FROM = new Date(
  '2026-09-28T17:00:00.000Z',
);

/** Bangkok, the clock admin enters upsize windows in. */
const UPSIZE_WINDOW_TIMEZONE = '+07:00';
const UPSIZE_DATE_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';
const UPSIZE_CLOCK_PATTERN = '^(\\d{1,2}):(\\d{2})(?::(\\d{2}))?$';
const START_FALLBACK_CLOCK = '00:00:00';
const END_FALLBACK_CLOCK = '23:59:59';

export function resolveUpsizeMaxCapEnforceFrom(envValue?: string | null): Date {
  const raw = typeof envValue === 'string' ? envValue.trim() : '';
  if (!raw) {
    return new Date(DEFAULT_UPSIZE_MAX_CAP_ENFORCE_FROM.getTime());
  }
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) {
    console.warn(
      `[upsize-max-cap] UPSIZE_MAX_CAP_ENFORCE_FROM=${JSON.stringify(raw)} is not a valid ISO date; using default ${DEFAULT_UPSIZE_MAX_CAP_ENFORCE_FROM.toISOString()}`,
    );
    return new Date(DEFAULT_UPSIZE_MAX_CAP_ENFORCE_FROM.getTime());
  }
  return parsed;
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

export function normalizeUpsizeClock(
  raw: string,
  fallback: string,
): string | null {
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

function toEpochMs(value: Date | string | number | null | undefined): number {
  if (value instanceof Date) return value.getTime();
  if (value == null || value === '') return Number.NaN;
  return new Date(value).getTime();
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

/*
 * Aggregation twin. Reads `$offer.*` (the source-pinned offers `$lookup`) and
 * `$datetime_conversion`; evaluates to the upsize cap or null.
 */

function mongoTrimmedString(field: string) {
  return {
    $cond: [
      { $eq: [{ $type: field }, 'string'] },
      { $trim: { input: field } },
      '',
    ],
  };
}

/** `parseUpsizeBound` in aggregation form: a Date, or null for an open end. */
function mongoUpsizeBound(
  dateField: string,
  timeField: string,
  fallbackClock: string,
) {
  return {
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
  };
}

export function buildUpsizeMaxCapExpression(enforceFrom: Date) {
  const cap = '$offer.upsize_max_cap';
  const at = '$datetime_conversion';
  return {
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
  };
}
