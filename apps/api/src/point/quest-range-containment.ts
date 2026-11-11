import mongoose from 'mongoose';
import { questTypeMatch, type QuestType } from './quest-type';

/**
 * Which published quest covers a requested leaderboard date range.
 *
 * The customer-facing leaderboard routes are addressed by two date STRINGS the
 * client computes and passes in the URL (`/point/check-points/:startDate/:endDate`),
 * not by a quest id. The server re-derives the quest by containment. When that
 * lookup misses, `getQuestRankListOfPoint` falls through to the legacy
 * aggregation — silently — which serves a different number than the quest's own
 * scoring projection.
 *
 * Extracted from `PointService.findPublishedQuestCoveringRange` so the
 * containment rule is testable on its own, following the same pure-query-builder
 * shape as `quest-active-filter.ts`.
 */

/**
 * Asia/Bangkok is UTC+7 year-round — Thailand observes no DST.
 * Country OS Phase 4 evaluates popup windows in country.timezone; Quest day
 * buckets stay Bangkok until a dedicated Quest TZ design.
 */
const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The Bangkok calendar day a quest instant belongs to, as `YYYY-MM-DD`.
 *
 * Admin `start_date` / `end_date` are stored as Bangkok-local midnights
 * shifted to UTC (1 Aug 00:01 BKK === 2026-07-31T17:01Z). Slicing that
 * instant as UTC queried 31 Jul and returned an empty August winners list.
 */
export function formatBangkokQuestDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() + BANGKOK_UTC_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
}

// Returned as Record<string, any> to match `activeQuestFilter` and to stay
// assignable to Mongoose's FilterQuery overloads — a precise structural type
// here fails to resolve against findOne().
/**
 * @param options.questType Narrow to one kind of campaign. Both readers of
 * this filter are money-path — the public leaderboard and the frozen payout
 * manifest — and both take the NEWEST quest covering the range. A sponsor
 * quest may cover the same dates on purpose and will usually be newer, so
 * without narrowing the first sponsor quest created would silently take over
 * the GGQ leaderboard and the GGQ payout.
 */
export function questCoveringRangeFilter(
  startDate: string,
  endDate: string,
  options: { questType?: QuestType } = {},
): Record<string, any> {
  const startBounds = bangkokDayBounds(startDate);
  const endBounds = bangkokDayBounds(endDate);
  return {
    ...(options.questType ? questTypeMatch(options.questType) : {}),
    publication_status: mongoose.trusted({ $ne: 'draft' }),
    // Widen to the Bangkok day boundary at each end so a quest stored as
    // Bangkok-local midnight and one stored as UTC midnight both match the same
    // requested day. A quest on a genuinely different day still does not.
    start_date: mongoose.trusted({
      $lte: startBounds ? startBounds.end : new Date(startDate),
    }),
    end_date: mongoose.trusted({
      $gte: endBounds ? endBounds.start : new Date(endDate),
    }),
  };
}

/**
 * The Bangkok calendar day a `YYYY-MM-DD` route segment denotes, as the UTC
 * instants that open and close it.
 *
 * Callers pass a plain day string — the app builds it with
 * `formatBangkokQuestDate` and the admin path with `formatQuestDate`, both of
 * which emit `YYYY-MM-DD`. An unparseable value yields null so the caller can
 * keep the previous no-match behaviour rather than inventing a range.
 */
function bangkokDayBounds(value: string): { start: Date; end: Date } | null {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const utcMidnight = Date.UTC(
    parsed.getUTCFullYear(),
    parsed.getUTCMonth(),
    parsed.getUTCDate(),
  );
  return {
    start: new Date(utcMidnight - BANGKOK_UTC_OFFSET_MS),
    end: new Date(utcMidnight + DAY_MS - BANGKOK_UTC_OFFSET_MS - 1),
  };
}
