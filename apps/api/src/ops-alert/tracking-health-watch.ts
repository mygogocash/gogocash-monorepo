/**
 * #3133 F2 — daily per-shop clicks-to-orders watch (code-only hook).
 *
 * The admin tracking-health page and backup-partner self-repair need #3111
 * (C5 end-to-end pass) before a live switch is safe. This module is the pure
 * measurement contract those jobs will call: taps vs orders per shop for one
 * Bangkok day, plus a drop flag against the previous day.
 *
 * No cron, no email, no admin route in this slice — only the math and the
 * shape, so a later PR cannot invent a second definition of "drop".
 */

export interface ShopTrackingDay {
  readonly partner: string;
  readonly offer_id: number;
  readonly shop: string;
  readonly taps: number;
  readonly orders: number;
  /** orders / taps, 0 when taps is 0. */
  readonly rate: number;
}

export interface ShopTrackingDrop {
  readonly partner: string;
  readonly offer_id: number;
  readonly shop: string;
  readonly today_rate: number;
  readonly yesterday_rate: number;
  /** Absolute rate drop (yesterday − today), never negative. */
  readonly drop: number;
}

/**
 * Default drop that counts as a tracking-health page alert. Owner example on
 * #3096 (Shopee 83% → 63%) is a 0.20 absolute drop; keep that as the bar
 * until the email plan names a different one.
 */
export const TRACKING_HEALTH_DROP_THRESHOLD = 0.2;

/** Minimum taps yesterday before a drop is considered (noise floor). */
export const TRACKING_HEALTH_MIN_TAPS = 20;

export function trackingRate(taps: number, orders: number): number {
  if (!Number.isFinite(taps) || taps <= 0) return 0;
  if (!Number.isFinite(orders) || orders < 0) return 0;
  return orders / taps;
}

/**
 * Shops whose conversion rate fell by at least `threshold` absolute points
 * versus yesterday, with enough taps yesterday to trust the baseline.
 */
export function shopsWithTrackingDrop(
  today: readonly ShopTrackingDay[],
  yesterday: readonly ShopTrackingDay[],
  threshold: number = TRACKING_HEALTH_DROP_THRESHOLD,
  minTaps: number = TRACKING_HEALTH_MIN_TAPS,
): ShopTrackingDrop[] {
  const yesterdayByKey = new Map<string, ShopTrackingDay>();
  for (const row of yesterday) {
    yesterdayByKey.set(shopKey(row), row);
  }
  const drops: ShopTrackingDrop[] = [];
  for (const row of today) {
    const prior = yesterdayByKey.get(shopKey(row));
    if (!prior || prior.taps < minTaps) continue;
    const todayRate = trackingRate(row.taps, row.orders);
    const yesterdayRate = trackingRate(prior.taps, prior.orders);
    const drop = yesterdayRate - todayRate;
    if (drop + Number.EPSILON < threshold) continue;
    drops.push({
      partner: row.partner,
      offer_id: row.offer_id,
      shop: row.shop,
      today_rate: todayRate,
      yesterday_rate: yesterdayRate,
      drop,
    });
  }
  return drops.sort((a, b) => b.drop - a.drop);
}

function shopKey(row: Pick<ShopTrackingDay, 'partner' | 'offer_id'>): string {
  return `${row.partner}:${row.offer_id}`;
}
