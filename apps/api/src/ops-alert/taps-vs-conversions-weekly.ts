/**
 * #3096: the weekly report of recorded taps vs tracked conversions, from our
 * own data. Dependency-free, so it is unit-testable without Nest.
 *
 * Involve's own click counts need a click report from Involve (a partner
 * question). Until one exists, this compares the Shop Now taps we recorded
 * (successful rows in `tracking_taps`) with the conversions we received, per
 * partner programme, for the last completed Bangkok ISO week.
 */

/**
 * Kill switch for the weekly email.
 *
 * OPT-IN and fail-closed, the `OPS_DAILY_REPORT_ENABLED` idiom: only the
 * literal `1` turns it on; unset, `0`, `true` and `' 1 '` keep it off, so a
 * missing or mistyped variable never starts a new email. It sits on top of
 * `CRON_ENABLED`, which picks the stack that owns the crons (the worker).
 */
export const TAPS_VS_CONVERSIONS_WEEKLY_ENABLED_ENV =
  'TAPS_VS_CONVERSIONS_WEEKLY_ENABLED';

/**
 * Shops listed in the email table, busiest first. The totals count every
 * shop. The catalog copy ("Showing the 60 busiest shops") says the same.
 */
export const TAPS_VS_CONVERSIONS_MAX_TABLE_ROWS = 60;

/** Printed for a shop with conversions but no recorded tap. */
const NO_TAPS = 'No taps';

export function isTapsVsConversionsWeeklyEnabled(
  raw: string | undefined = process.env[TAPS_VS_CONVERSIONS_WEEKLY_ENABLED_ENV],
): boolean {
  return raw === '1';
}

/**
 * Conversions per recorded tap, as a whole percent. A shop with no recorded
 * tap reads `No taps` instead of a division by zero: conversions without taps
 * is the under-recording signal #3096 watches. More conversions than taps is
 * possible and is shown as it is.
 */
export function conversionsPerTapPercent(
  taps: number,
  conversions: number,
): string {
  if (!Number.isFinite(taps) || taps <= 0) return NO_TAPS;
  const counted =
    Number.isFinite(conversions) && conversions > 0 ? conversions : 0;
  return `${Math.round((counted / taps) * 100)}%`;
}

/** A partner programme, keyed the way its taps are recorded. */
export interface TapProgramme {
  readonly source: string;
  readonly offer_id: number;
}

/** One side's count for one programme, before the two sides are joined. */
export interface ProgrammeCount extends TapProgramme {
  readonly shop: string;
  readonly count: number;
}

export interface TapConversionShopRow extends TapProgramme {
  /** The partner's name for the email, e.g. `Involve Asia`, `Manual link`. */
  readonly network: string;
  readonly shop: string;
  readonly taps: number;
  readonly conversions: number;
  readonly conversions_per_tap: string;
}

/** A positive whole offer id, or null. Payout rows carry `offer_id: 0`. */
function programmeId(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

/**
 * The programme a conversion belongs to, keyed like its taps.
 *
 * A manual programme's conversion keeps the partner's own identity in
 * `source` / `offer_id` for reconciliation, and names the programme in
 * `catalog_offer_source: 'manual'` / `catalog_offer_id`. Its taps are recorded
 * as partner `manual` with the programme's id (`POST /involve/manual-click`),
 * so the conversion is keyed that way too; `offerHistoryFilters`
 * (offer-delete-guard.ts) joins the two the same way. A manual row without a
 * usable programme id keeps its partner identity. Every other row is keyed by
 * `source` (missing means Involve, the schema default) and `offer_id`.
 * Returns null when the row has no positive whole offer id.
 */
export function conversionProgramme(bucket: {
  readonly source?: unknown;
  readonly offer_id?: unknown;
  readonly catalog_offer_source?: unknown;
  readonly catalog_offer_id?: unknown;
}): TapProgramme | null {
  const manualId =
    bucket.catalog_offer_source === 'manual'
      ? programmeId(bucket.catalog_offer_id)
      : null;
  if (manualId !== null) return { source: 'manual', offer_id: manualId };
  const offerId = programmeId(bucket.offer_id);
  if (offerId === null) return null;
  const source =
    typeof bucket.source === 'string' && bucket.source.trim()
      ? bucket.source.trim()
      : 'involve';
  return { source, offer_id: offerId };
}

/**
 * One row per programme with both counts, busiest first: by the larger of the
 * two counts, so a shop with many conversions and few taps is listed as high
 * as a shop with many taps. A shop with only conversions is kept, since that
 * is the under-recording signal. The table is trimmed to `maxRows`; `shops`
 * and the totals count every shop.
 */
export function mergeTapConversionRows(input: {
  readonly taps: readonly ProgrammeCount[];
  readonly conversions: readonly ProgrammeCount[];
  readonly networkName: (source: string) => string;
  readonly maxRows?: number;
}): {
  readonly rows: readonly TapConversionShopRow[];
  readonly shops: number;
  readonly totalTaps: number;
  readonly totalConversions: number;
  readonly trimmed: number;
} {
  const byProgramme = new Map<
    string,
    {
      source: string;
      offer_id: number;
      shop: string;
      taps: number;
      conversions: number;
    }
  >();
  const add = (row: ProgrammeCount, side: 'taps' | 'conversions'): void => {
    const offerId = programmeId(row.offer_id);
    const count = Number.isFinite(row.count) && row.count > 0 ? row.count : 0;
    if (offerId === null || count === 0) return;
    const placeholder = `Offer ${offerId}`;
    const shop = row.shop.trim();
    const key = `${row.source}:${offerId}`;
    const entry = byProgramme.get(key) ?? {
      source: row.source,
      offer_id: offerId,
      shop: shop || placeholder,
      taps: 0,
      conversions: 0,
    };
    if (shop && entry.shop === placeholder) entry.shop = shop;
    entry[side] += count;
    byProgramme.set(key, entry);
  };
  for (const row of input.taps) {
    add(row, 'taps');
  }
  for (const row of input.conversions) {
    add(row, 'conversions');
  }

  const sorted = [...byProgramme.values()].sort(
    (a, b) =>
      Math.max(b.taps, b.conversions) - Math.max(a.taps, a.conversions) ||
      b.taps - a.taps ||
      a.shop.localeCompare(b.shop) ||
      a.source.localeCompare(b.source) ||
      a.offer_id - b.offer_id,
  );
  const kept = sorted.slice(
    0,
    input.maxRows ?? TAPS_VS_CONVERSIONS_MAX_TABLE_ROWS,
  );
  return {
    rows: kept.map((row) => ({
      source: row.source,
      network: input.networkName(row.source),
      offer_id: row.offer_id,
      shop: row.shop,
      taps: row.taps,
      conversions: row.conversions,
      conversions_per_tap: conversionsPerTapPercent(row.taps, row.conversions),
    })),
    shops: sorted.length,
    totalTaps: sorted.reduce((sum, row) => sum + row.taps, 0),
    totalConversions: sorted.reduce((sum, row) => sum + row.conversions, 0),
    trimmed: sorted.length - kept.length,
  };
}
