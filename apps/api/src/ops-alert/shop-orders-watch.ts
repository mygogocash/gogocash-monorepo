import { bangkokDayKey, nextBangkokDayStart } from 'src/utils/bangkok-day';

/**
 * #3133 F2: the daily watch of orders per recorded Shop Now tap, per partner
 * programme (owner decision, 2 Oct 2026: "a daily automatic watch of
 * clicks-to-orders per shop ... alert email for the rest").
 *
 * Each programme's orders per tap in the last 7 Bangkok days, which end 2 days
 * before today so orders that reach us late are counted, is compared with its
 * own rate in the 14 days before. A programme is flagged only when the fall is
 * both large (at least a fifth fewer orders than its own rate predicts) and
 * unlikely to be chance (at least 3 standard deviations, counting the noise of
 * both windows). Small programmes are not judged. Pure apart from the Bangkok
 * calendar.
 *
 * Counted as the weekly taps report counts (taps-vs-conversions-weekly.ts):
 * successful taps from `tracking_taps`, partner orders by purchase time.
 */

/** Only the literal `1` emails; `dry-run` logs the flagged shops and sends nothing. */
const SHOP_ORDERS_WATCH_ENV = 'SHOP_ORDERS_WATCH_ENABLED';

export type ShopOrdersWatchMode = 'off' | 'dry-run' | 'apply';

/** Read on every tick. Anything other than the two exact values is off. */
export function shopOrdersWatchMode(
  raw: string | undefined = process.env[SHOP_ORDERS_WATCH_ENV],
): ShopOrdersWatchMode {
  if (raw === '1') return 'apply';
  if (raw === 'dry-run') return 'dry-run';
  return 'off';
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Orders reach us up to a day or two after the purchase (notice, then re-read). */
const LAG_DAYS = 2;
const RECENT_DAYS = 7;
const BASELINE_DAYS = 14;
const MIN_BASELINE_TAPS = 100;
const MIN_RECENT_TAPS = 30;
const MIN_EXPECTED_ORDERS = 10;
/** Flagged at a fifth fewer orders than expected, and only... */
const MIN_DROP_SHARE = 0.2;
/** ...when that is also at least 3 standard deviations below. */
const MIN_Z = 3;
/** Logged for the tuning call, never flagged: at least 2 standard deviations below, or a tenth of the expected orders missing. */
const NEAR_MISS_Z = 2;
const NEAR_MISS_DROP_SHARE = 0.1;

/** Shops listed in the email, largest fall first. */
export const SHOP_ORDERS_WATCH_MAX_TABLE_ROWS = 30;

export interface ShopOrdersWatchWindows {
  /** Start of the 14 days (inclusive). */
  readonly baselineStart: Date;
  /** End of the 14 days and start of the last 7. */
  readonly recentStart: Date;
  /** End of the last 7 days (exclusive): today's Bangkok midnight, 2 days back. */
  readonly recentEnd: Date;
}

export function shopOrdersWatchWindows(now: Date): ShopOrdersWatchWindows {
  const todayStart = nextBangkokDayStart(now).getTime() - DAY_MS;
  const recentEnd = todayStart - LAG_DAYS * DAY_MS;
  const recentStart = recentEnd - RECENT_DAYS * DAY_MS;
  const baselineStart = recentStart - BASELINE_DAYS * DAY_MS;
  return {
    baselineStart: new Date(baselineStart),
    recentStart: new Date(recentStart),
    recentEnd: new Date(recentEnd),
  };
}

/** `dd-mm-yyyy to dd-mm-yyyy` for the last 7 days, the date shape ops alerts use. */
export function shopOrdersWatchPeriod(windows: ShopOrdersWatchWindows): string {
  const day = (at: Date): string => {
    const [year, month, date] = bangkokDayKey(at).split('-');
    return `${date}-${month}-${year}`;
  };
  return `${day(windows.recentStart)} to ${day(
    new Date(windows.recentEnd.getTime() - 1),
  )}`;
}

/** One side's counts for one programme, keyed the way its taps are recorded. */
export interface ProgrammeWindowSide {
  readonly source: string;
  readonly offer_id: number;
  readonly shop: string;
  readonly baseline: number;
  readonly recent: number;
}

export interface ProgrammeWatchCounts {
  readonly source: string;
  readonly offer_id: number;
  readonly shop: string;
  readonly baselineTaps: number;
  readonly recentTaps: number;
  readonly baselineOrders: number;
  readonly recentOrders: number;
}

function counted(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Taps and orders joined per `source:offer_id`. A programme on one side only
 * gets 0 on the other; a row without a positive whole offer id is dropped.
 */
export function mergeProgrammeWindows(
  taps: readonly ProgrammeWindowSide[],
  orders: readonly ProgrammeWindowSide[],
): ProgrammeWatchCounts[] {
  const byKey = new Map<
    string,
    {
      source: string;
      offer_id: number;
      shop: string;
      baselineTaps: number;
      recentTaps: number;
      baselineOrders: number;
      recentOrders: number;
    }
  >();
  const add = (row: ProgrammeWindowSide, side: 'taps' | 'orders'): void => {
    if (!Number.isSafeInteger(row.offer_id) || row.offer_id <= 0) return;
    const key = `${row.source}:${row.offer_id}`;
    const entry = byKey.get(key) ?? {
      source: row.source,
      offer_id: row.offer_id,
      shop: '',
      baselineTaps: 0,
      recentTaps: 0,
      baselineOrders: 0,
      recentOrders: 0,
    };
    if (!entry.shop && row.shop.trim()) entry.shop = row.shop.trim();
    if (side === 'taps') {
      entry.baselineTaps += counted(row.baseline);
      entry.recentTaps += counted(row.recent);
    } else {
      entry.baselineOrders += counted(row.baseline);
      entry.recentOrders += counted(row.recent);
    }
    byKey.set(key, entry);
  };
  for (const row of taps) add(row, 'taps');
  for (const row of orders) add(row, 'orders');
  return [...byKey.values()].map((entry) => ({
    ...entry,
    shop: entry.shop || `Offer ${entry.offer_id}`,
  }));
}

export type ShopOrdersVerdict =
  | { readonly kind: 'too_few' }
  | {
      readonly kind: 'ok' | 'drop';
      readonly expected: number;
      readonly z: number;
      /** The share of the expected orders that did not arrive: 1 when none did. */
      readonly dropShare: number;
    };

/** Pure: whether one programme's orders per tap fell, by the rule above. */
export function shopOrdersVerdict(
  counts: ProgrammeWatchCounts,
): ShopOrdersVerdict {
  if (
    counts.baselineTaps < MIN_BASELINE_TAPS ||
    counts.recentTaps < MIN_RECENT_TAPS
  ) {
    return { kind: 'too_few' };
  }
  const expected =
    counts.recentTaps * (counts.baselineOrders / counts.baselineTaps);
  if (expected < MIN_EXPECTED_ORDERS) return { kind: 'too_few' };
  // The last 7 days' orders vary like a Poisson count (variance = expected),
  // and the rate the 14 days give varies too (variance expected^2 / their
  // orders). expected >= 10 means baselineOrders > 0 here.
  const spread = Math.sqrt(
    expected + (expected * expected) / counts.baselineOrders,
  );
  const z = (expected - counts.recentOrders) / spread;
  // A judged shop expects at least MIN_EXPECTED_ORDERS here. A small shop whose
  // orders stop can still score under MIN_Z, so zero orders is flagged outright,
  // but only when the baseline has MIN_EXPECTED_ORDERS orders too: a tap surge
  // on a thin baseline can lift the expectation with no order behind it.
  const zeroOrders =
    counts.recentOrders === 0 && counts.baselineOrders >= MIN_EXPECTED_ORDERS;
  const drop =
    zeroOrders ||
    (counts.recentOrders <= expected * (1 - MIN_DROP_SHARE) && z >= MIN_Z);
  return {
    kind: drop ? 'drop' : 'ok',
    expected,
    z,
    dropShare: 1 - counts.recentOrders / expected,
  };
}

/**
 * Judged, not flagged, and close enough to log for the tuning call: a score of
 * at least NEAR_MISS_Z, or at least a tenth of the expected orders missing.
 */
export function shopOrdersNearMiss(verdict: ShopOrdersVerdict): boolean {
  return (
    verdict.kind === 'ok' &&
    (verdict.z >= NEAR_MISS_Z || verdict.dropShare >= NEAR_MISS_DROP_SHARE)
  );
}
