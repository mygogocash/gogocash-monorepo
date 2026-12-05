import type { Types } from 'mongoose';

/**
 * One member's inputs to the nightly person profile (#6466 Part 12), as the
 * store answers them.
 */
export type AggregatedProfileRow = {
  _id: Types.ObjectId;
  /** Count of `conversion_status: 'approved'` conversions in the trailing 90 days. */
  approved_conversion_count_90d: number;
  /** Sum of payout for `conversion_status: 'approved'` conversions in the trailing 90 days. */
  approved_cashback_90d: number;
  last_approved_conversion_at: Date | string | null;
  lifetime_points: number;
  region?: string;
  locale?: string;
};

/**
 * The reads of the nightly person-profile sync (#6466 Part 12, handed over
 * from #6400). One read: the members the sync may profile, with what it
 * profiles them by. It joins records other modules own (conversions, points,
 * members, PDPA consents); under the founder's rule of 18 Nov 2026 (#6402
 * question 2, option A) the join stays with the module that runs it.
 */
export abstract class PersonProfileSyncPort {
  /**
   * One row per member (`_id`, the member's store id) that has at least one
   * approved conversion (`approved`, or the legacy spelling `paid`, exactly as
   * stored) whose member is a store id and whose time is a date at or after
   * `since`. Each row carries, over those conversions only: their count, the
   * sum of their payouts (a missing or null payout adds nothing) and the
   * latest time; the sum of the member's `add` points (0 with none); and the
   * member's stored `country` as `region` and `locale`, each left out when the
   * member has no row or no such field. No other field.
   *
   * A member is left out when their member row is disabled or anonymized, or
   * when their latest PDPA consent (by time, then by id, both newest first;
   * account-link consents are not read) does not grant product analytics,
   * under its canonical code or a legacy alias, in one purpose entry. A member
   * with no member row is kept when that consent grants.
   *
   * Order: none promised. Failure: a store failure rejects; it never answers
   * an empty list.
   */
  abstract activeProfiles(since: Date): Promise<AggregatedProfileRow[]>;
}
