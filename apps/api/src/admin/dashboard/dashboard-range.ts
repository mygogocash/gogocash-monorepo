/**
 * The dashboard's time-range vocabulary, in one place.
 *
 * Lifted out of `dashboard.service.ts` unchanged when the referral insights
 * panel needed the same range tokens (#2609). Two screens now let an operator
 * pick "30d" or "This month", and they have to mean the same window on both —
 * a second copy of this parser is a pair of screens that quietly disagree about
 * where a month starts.
 *
 * Kept as its own file rather than exported from the service so a caller can
 * read a range without importing a 2,000-line service and the fifteen schemas
 * behind it.
 */

import { nextBangkokDayStart } from 'src/utils/bangkok-day';

export const MS_DAY = 86_400_000;

/** Every window below is cut on Bangkok days, not the server's. */
export const BANGKOK_TIMEZONE = '+07:00';

export type DashboardRangeWindow = {
  range: string;
  current: { from: Date; to: Date };
  prior: { from: Date; to: Date } | null;
};

function parseBangkokDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const validation = new Date(Date.UTC(year, month - 1, day));
  if (
    validation.getUTCFullYear() !== year ||
    validation.getUTCMonth() !== month - 1 ||
    validation.getUTCDate() !== day
  ) {
    return null;
  }
  return new Date(`${value}T00:00:00.000${BANGKOK_TIMEZONE}`);
}

export function dashboardRange(
  rawRange: string | undefined,
  now: Date,
): DashboardRangeWindow {
  const requested = rawRange?.trim() || '30d';
  const custom = /^custom:(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/.exec(
    requested,
  );
  if (custom) {
    const from = parseBangkokDate(custom[1]);
    const toStart = parseBangkokDate(custom[2]);
    if (from && toStart && from <= toStart) {
      const to = new Date(toStart.getTime() + MS_DAY - 1);
      const span = to.getTime() - from.getTime() + 1;
      const priorTo = new Date(from.getTime() - 1);
      return {
        range: requested,
        current: { from, to },
        prior: {
          from: new Date(priorTo.getTime() - span + 1),
          to: priorTo,
        },
      };
    }
  }

  const range = ['7d', '30d', '90d', 'all'].includes(requested)
    ? requested
    : '30d';
  if (range === 'all') {
    return {
      range,
      current: { from: new Date(0), to: now },
      prior: null,
    };
  }
  const days = range === '7d' ? 7 : range === '90d' ? 90 : 30;
  const span = days * MS_DAY;
  // #5540 (founder, 4 Nov 2026, batch 4 item 1, answer B): a preset counts
  // whole Bangkok days. It is the `days` Bangkok days that end with today,
  // from 00:00 on the first up to now: "30d" on 15/10 at 12:00 runs from
  // 00:00 on 16/09. Bangkok has no DST, so every Bangkok day is MS_DAY long.
  const from = new Date(nextBangkokDayStart(now).getTime() - span);
  // Like for like: the period before covers the same dates one period
  // earlier, up to the same minute (17/08 00:00 to 15/09 12:00), so a
  // morning's change is not read against whole days. What happened between
  // its end and this window's start is in neither.
  return {
    range,
    current: { from, to: now },
    prior: {
      from: new Date(from.getTime() - span),
      to: new Date(now.getTime() - span),
    },
  };
}
