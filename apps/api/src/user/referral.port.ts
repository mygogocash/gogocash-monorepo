import type { Types } from 'mongoose';

import type { ReferralMemberStep } from './referral-member-step';

/**
 * A referral funnel row as the store holds it: lean, so a field the row was
 * stored without stays absent (no schema default is filled in) and ids stay
 * `ObjectId`.
 */
export type ReferralVisitRow = Record<string, unknown> & {
  _id: Types.ObjectId;
  expires_at?: Date | null;
};

/** The programme's payout hold as stored: `_id` and the one selected field. */
export type ReferralProgrammeHoldRow = Record<string, unknown> & {
  _id: Types.ObjectId;
  referral_bonus_paused?: unknown;
};

/** One timed step on a funnel row's trail, stored in this key order. */
export type ReferralTrailEntry = { at: Date; step: ReferralMemberStep };

/** A visitor's anonymous rows becoming one member's rows at sign-in. */
export type ReferralVisitConversion = {
  viewId: string;
  memberId: Types.ObjectId;
  /** The member's account creation time: later rows are not converted. */
  joinedAt: Date;
  /** The conversion time stamped on each converted row. */
  at: Date;
};

/**
 * What `setReferralCodeIfUnset` did. `'set'`: the member had no code and now
 * holds this one. `'unchanged'`: no member with that id is without a code
 * (they hold one already, or there is no such member), so nothing was
 * written. `'duplicate'`: another member holds this code, so nothing was
 * written.
 */
export type ReferralCodeAllocation = 'set' | 'unchanged' | 'duplicate';

/**
 * The referral funnel's store (#6467). Part 4 moves the funnel and repair
 * reads and the programme hold read; Part 7 moves the conversion and privacy
 * writes; Part 8 moves the referral code allocation. The other funnel
 * writes, the claims and the inviter credit join it in their own Parts.
 *
 * Every read answers plain rows, and every method rejects with the store's
 * own error when the read or write fails: none answers empty, or zero rows,
 * because the store failed. The helpers that call these keep their own
 * "never throws" contracts by catching.
 */
export abstract class ReferralPort {
  /**
   * Every funnel row stamped with this member as its convert, in store
   * order. A row holding the id as text is not this member's row.
   */
  abstract findVisitsConvertedBy(
    userId: Types.ObjectId,
  ): Promise<ReferralVisitRow[]>;

  /**
   * The rows of one view id that have no `converted_user_id` field at all.
   * A row whose field is present (a member, or a stored null) is not
   * anonymous and is never answered here.
   */
  abstract findAnonymousVisitsOfView(
    viewId: string,
  ): Promise<ReferralVisitRow[]>;

  /**
   * Each distinct `converted_user_id` value among the rows that carry the
   * field, in no promised order. A stored null is answered as null and a
   * text id as text; the caller skips what it cannot use.
   */
  abstract listConvertedMemberIds(): Promise<unknown[]>;

  /**
   * The first stored programme, projected to its payout hold, or null when
   * there is none. The hold is answered as stored, never cast.
   */
  abstract readProgrammePayoutHold(): Promise<ReferralProgrammeHoldRow | null>;

  /**
   * Adds `step` once to `steps_reached` on every row converted by this
   * member, and sets their `last_seen_at` to `at`. A row without
   * `steps_reached` gains it; a row holding the id as text is not touched.
   */
  abstract addConvertedVisitStep(
    userId: Types.ObjectId,
    step: ReferralMemberStep,
    at: Date,
  ): Promise<void>;

  /**
   * Appends `entry` to the `trail` of each row converted by this member
   * whose `consent_granted` is exactly true, then keeps only the last `keep`
   * entries. A row without consent (false or absent) is never touched; a
   * consented row without a trail gains one.
   */
  abstract appendConsentedConvertedTrail(
    userId: Types.ObjectId,
    entry: ReferralTrailEntry,
    keep: number,
  ): Promise<void>;

  /**
   * Converts the view's rows that have no `converted_user_id` field and were
   * first seen at or before `joinedAt`: each gains the member, the
   * conversion time and `signup_completed`, and loses its expiry. A row
   * without a first-seen time, or with the field present (a member, or a
   * stored null), is not touched. Answers how many rows changed.
   */
  abstract convertAnonymousVisitsOfView(
    conversion: ReferralVisitConversion,
  ): Promise<number>;

  /**
   * Deletes the view's rows that have no `converted_user_id` field, and
   * answers how many went. A row with the field present stays.
   */
  abstract deleteAnonymousVisitsOfView(viewId: string): Promise<number>;

  /**
   * Deletes every row converted by this member, and answers how many went.
   * A row holding the id as text is not this member's row and stays.
   */
  abstract deleteVisitsConvertedBy(userId: Types.ObjectId): Promise<number>;

  /**
   * Gives the member `code` when they have none yet: the field absent, null
   * or empty. A member who holds a code keeps it, and a missing member is
   * never created; both answer `'unchanged'`, even when another member holds
   * `code`. Otherwise another member holding `code` answers `'duplicate'`:
   * the store's unique index decides, so two members racing for one code get
   * one `'set'` and one `'duplicate'`. Takes no session (#6564): it runs
   * after the registration's transaction. Any other failure rejects.
   */
  abstract setReferralCodeIfUnset(
    userId: Types.ObjectId,
    code: string,
  ): Promise<ReferralCodeAllocation>;
}
