/**
 * UX-02 — Wallet date-window filtering on calendar time.
 *
 * "Last N days" means today plus the previous N-1 calendar days in the
 * reporting timezone, from local 00:00 through now. It is anchored on the
 * clock, never on the newest transaction row: anchoring on the newest row
 * recenters the window around stale activity and shows an inactive account a
 * full "Last 7 days" of old rows.
 *
 * The contracted reporting timezone is Asia/Bangkok (UTC+07:00, no DST —
 * Thailand has never observed daylight saving — so the fixed offset is exact,
 * not an approximation). A future market needs its own explicit
 * reporting-timezone contract; never infer one from browser locale.
 */

export const WALLET_REPORTING_TIMEZONE = "Asia/Bangkok";

const BANGKOK_OFFSET_MS = 7 * 3_600_000;
const CALENDAR_DAY_MS = 86_400_000;

/**
 * Start of the window for `dateDays`, i.e. local 00:00 of today-(N-1) days,
 * as epoch ms. `dateDays <= 0` means "All time" (0, like the screen state).
 */
export function getDateWindowStartMs(nowMs: number, dateDays: number): number {
  const bangkokNow = new Date(nowMs + BANGKOK_OFFSET_MS);
  const todayMidnightUtc = Date.UTC(
    bangkokNow.getUTCFullYear(),
    bangkokNow.getUTCMonth(),
    bangkokNow.getUTCDate(),
  );
  const todayMidnightBangkok = todayMidnightUtc - BANGKOK_OFFSET_MS;
  return todayMidnightBangkok - (dateDays - 1) * CALENDAR_DAY_MS;
}

/**
 * Whether a transaction timestamp falls inside the active date window.
 * Invalid (non-finite) timestamps are excluded under an active filter —
 * never interpreted as current activity. Amounts and statuses are untouched;
 * this decides inclusion only.
 */
export function isTxInDateWindow(
  ts: number,
  dateDays: number,
  nowMs: number,
): boolean {
  if (dateDays <= 0) return true;
  if (!Number.isFinite(ts)) return false;
  return ts >= getDateWindowStartMs(nowMs, dateDays) && ts <= nowMs;
}
