/**
 * #3480: the 3M / 6M / 1Y / All query for
 * `GET /admin/credit-scores/:userId/history`. Bangkok months, same offset
 * the API uses (UTC+7, no DST). "All" leaves `from` out.
 */

export type ScoreRange = "3M" | "6M" | "1Y" | "All";

export const SCORE_HISTORY_RANGES: readonly ScoreRange[] = [
  "3M",
  "6M",
  "1Y",
  "All",
];

const MONTHS: Record<Exclude<ScoreRange, "All">, number> = {
  "3M": 3,
  "6M": 6,
  "1Y": 12,
};

const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

/** The Asia/Bangkok calendar month of `now`, written YYYY-MM. */
export function bangkokYearMonth(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + BANGKOK_UTC_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

function shiftYearMonth(yyyyMm: string, delta: number): string {
  const [yearPart = "0", monthPart = "1"] = yyyyMm.split("-");
  const index = Number(yearPart) * 12 + (Number(monthPart) - 1) + delta;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

/**
 * Only `from` and `to` are returned — the API refuses unknown or repeated
 * keys. "All" returns `{}` so the server starts at account open.
 */
export function scoreHistoryQuery(
  range: ScoreRange,
  now: Date = new Date(),
): { from?: string; to?: string } {
  if (range === "All") return {};
  const months = MONTHS[range];
  const to = bangkokYearMonth(now);
  return { from: shiftYearMonth(to, -(months - 1)), to };
}

/** Maps history API points into the chart's `{ date, score }` rows. */
export function historyFromScorePoints(
  points: readonly { month: string; score: number }[],
): { date: string; score: number }[] {
  return points.map((point) => ({
    date: `${point.month}-01`,
    score: point.score,
  }));
}
