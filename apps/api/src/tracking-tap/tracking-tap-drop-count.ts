/**
 * #3109 — taps NOT recorded because the tap writer was saturated (more than
 * `TRACKING_TAP_MAX_IN_FLIGHT` writes waiting on Mongo), counted per Bangkok
 * calendar day for the 06:00 daily ops report.
 *
 * One document per day, keyed by the day itself (`_id: 'YYYY-MM-DD'`), so the
 * key is unique without a secondary index and no index migration is needed.
 * Counts only: no member, offer or link. A few hundred bytes a year; no TTL.
 *
 * Written by TrackingTapService (batched, at most one write per day per
 * flush). Read by name by the daily report's tap reader
 * (ops-alert/failed-taps.reader.ts), which keeps OpsAlertModule free of the
 * tracking-tap models.
 */
export const TRACKING_TAP_DROP_COUNTS_COLLECTION = 'tracking_tap_drop_counts';

export type TrackingTapDropCountDocument = {
  /** Bangkok calendar day, `YYYY-MM-DD`. */
  _id: string;
  count: number;
  updated_at: Date;
};

/** Bangkok is UTC+7 all year (no daylight saving). */
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/** The Bangkok calendar day of an instant, `YYYY-MM-DD`. */
export function bangkokDayKey(at: Date = new Date()): string {
  return new Date(at.getTime() + BANGKOK_OFFSET_MS).toISOString().slice(0, 10);
}
