/**
 * #3096 slice C — weekly recorded taps vs tracked conversions (our own data).
 *
 * Involve's click report is founder/partner-gated. Until that source exists,
 * this report joins `tracking_taps` (Shop Now we recorded) with conversions
 * we ingested, per programme/shop, for the last completed Bangkok ISO week.
 *
 * OPT-IN kill switch, same idiom as the daily ops report: only the literal
 * `true` turns it on. It sits on top of `CRON_ENABLED`.
 */

export const TAPS_VS_CONVERSIONS_WEEKLY_ENABLED_ENV =
  'TAPS_VS_CONVERSIONS_WEEKLY_ENABLED';

/** Rows listed in the email table. Counts above the table are never trimmed. */
export const TAPS_VS_CONVERSIONS_MAX_TABLE_ROWS = 60;

export function isTapsVsConversionsWeeklyEnabled(
  raw: string | undefined = process.env[TAPS_VS_CONVERSIONS_WEEKLY_ENABLED_ENV],
): boolean {
  return raw?.trim().toLowerCase() === 'true';
}

/**
 * Orders-per-tap as a whole percent, or an em dash when we recorded no tap
 * (conversions without taps is the under-recording signal #3096 watches).
 */
export function ordersPerTapPercent(taps: number, conversions: number): string {
  if (!Number.isFinite(taps) || taps <= 0) return '—';
  if (!Number.isFinite(conversions) || conversions < 0) return '—';
  return `${Math.round((conversions / taps) * 100)}%`;
}

export interface TapConversionShopRow {
  readonly source: string;
  readonly network: string;
  readonly offer_id: number;
  readonly shop: string;
  readonly taps: number;
  readonly conversions: number;
  readonly orders_per_tap: string;
}

/**
 * Merge per-shop tap and conversion counts into one table, largest tap volume
 * first. Shops with either side > 0 appear; a conversion-only shop is kept so
 * under-recording stays visible.
 */
export function mergeTapConversionRows(input: {
  readonly taps: ReadonlyArray<{
    source: string;
    offer_id: number;
    shop: string;
    count: number;
  }>;
  readonly conversions: ReadonlyArray<{
    source: string;
    offer_id: number;
    shop: string;
    count: number;
  }>;
  readonly networkName: (source: string) => string;
  readonly maxRows?: number;
}): {
  readonly rows: readonly TapConversionShopRow[];
  readonly totalTaps: number;
  readonly totalConversions: number;
  readonly trimmed: number;
} {
  const byShop = new Map<
    string,
    {
      source: string;
      offer_id: number;
      shop: string;
      taps: number;
      conversions: number;
    }
  >();

  const touch = (
    source: string,
    offerId: number,
    shop: string,
    side: 'taps' | 'conversions',
    count: number,
  ) => {
    const key = `${source}:${offerId}`;
    const entry = byShop.get(key) ?? {
      source,
      offer_id: offerId,
      shop: shop.trim() || `Offer ${offerId}`,
      taps: 0,
      conversions: 0,
    };
    if (shop.trim() && entry.shop.startsWith('Offer ')) {
      entry.shop = shop.trim();
    }
    entry[side] += count;
    byShop.set(key, entry);
  };

  for (const row of input.taps) {
    touch(row.source, row.offer_id, row.shop, 'taps', row.count);
  }
  for (const row of input.conversions) {
    touch(row.source, row.offer_id, row.shop, 'conversions', row.count);
  }

  const sorted = [...byShop.values()]
    .filter((r) => r.taps > 0 || r.conversions > 0)
    .sort(
      (a, b) =>
        b.taps - a.taps ||
        b.conversions - a.conversions ||
        a.shop.localeCompare(b.shop) ||
        a.source.localeCompare(b.source),
    );

  const max = input.maxRows ?? TAPS_VS_CONVERSIONS_MAX_TABLE_ROWS;
  const kept = sorted.slice(0, max);
  const totalTaps = sorted.reduce((sum, r) => sum + r.taps, 0);
  const totalConversions = sorted.reduce((sum, r) => sum + r.conversions, 0);

  return {
    rows: kept.map((r) => ({
      source: r.source,
      network: input.networkName(r.source),
      offer_id: r.offer_id,
      shop: r.shop,
      taps: r.taps,
      conversions: r.conversions,
      orders_per_tap: ordersPerTapPercent(r.taps, r.conversions),
    })),
    totalTaps,
    totalConversions,
    trimmed: Math.max(0, sorted.length - kept.length),
  };
}
