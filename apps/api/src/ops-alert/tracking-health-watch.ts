/**
 * #3133 F2 hooks — pure helpers for a daily per-shop clicks-to-orders watch.
 *
 * No admin page and no self-repair in this PR (#3111 owns backup-partner
 * switching). These helpers let a later cron and admin page share one drop
 * definition without inventing storage here.
 */

/** Orders-per-click as a fraction in [0, 1], or null when clicks are zero. */
export function ordersPerClickRatio(
  clicks: number,
  orders: number,
): number | null {
  if (!Number.isFinite(clicks) || clicks <= 0) return null;
  if (!Number.isFinite(orders) || orders < 0) return null;
  return orders / clicks;
}

/**
 * True when today's ratio falls by at least `dropFraction` relative to the
 * baseline (e.g. 0.2 = a 20-point relative drop). A missing ratio on either
 * side is not a drop — under-recording is a different signal.
 */
export function isTrackingRatioDrop(input: {
  readonly baseline: number | null;
  readonly current: number | null;
  readonly dropFraction: number;
}): boolean {
  const { baseline, current, dropFraction } = input;
  if (baseline === null || current === null) return false;
  if (!(baseline > 0) || !Number.isFinite(dropFraction) || dropFraction <= 0) {
    return false;
  }
  return current < baseline * (1 - dropFraction);
}

export interface ShopTrackingWindow {
  readonly source: string;
  readonly offer_id: number;
  readonly shop: string;
  readonly clicks: number;
  readonly orders: number;
}

/**
 * Shops whose current window is a drop vs the baseline window, largest
 * absolute drop first. Counts and shop names only.
 */
export function shopsWithTrackingDrop(input: {
  readonly baseline: readonly ShopTrackingWindow[];
  readonly current: readonly ShopTrackingWindow[];
  readonly dropFraction: number;
}): readonly (ShopTrackingWindow & {
  readonly baseline_ratio: number;
  readonly current_ratio: number;
})[] {
  const byKey = new Map<string, ShopTrackingWindow>();
  for (const row of input.baseline) {
    byKey.set(`${row.source}:${row.offer_id}`, row);
  }
  const out: Array<
    ShopTrackingWindow & {
      baseline_ratio: number;
      current_ratio: number;
    }
  > = [];
  for (const row of input.current) {
    const prior = byKey.get(`${row.source}:${row.offer_id}`);
    if (!prior) continue;
    const baseline = ordersPerClickRatio(prior.clicks, prior.orders);
    const current = ordersPerClickRatio(row.clicks, row.orders);
    if (
      !isTrackingRatioDrop({
        baseline,
        current,
        dropFraction: input.dropFraction,
      })
    ) {
      continue;
    }
    out.push({
      ...row,
      baseline_ratio: baseline!,
      current_ratio: current!,
    });
  }
  return out.sort(
    (a, b) =>
      b.baseline_ratio - b.current_ratio - (a.baseline_ratio - a.current_ratio),
  );
}
