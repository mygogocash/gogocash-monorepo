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

/**
 * A referral claim as the store holds it: lean, so a field the claim was
 * stored without stays absent (the schema's `pending` status default is not
 * filled in) and ids stay `ObjectId`. A projected read answers `_id` and the
 * fields it names, each only when the claim holds it.
 */
export type ReferralClaimRow = Record<string, unknown> & {
  _id: Types.ObjectId;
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
 * The referral funnel's store (#6467). Part 4 moves the funnel and repair
 * reads and the programme hold read; Part 5 the claim reads and the nightly
 * job's invitation reads; Part 7 the conversion and privacy writes. The
 * other funnel writes, the claim writes and the inviter credit join it in
 * their own Parts.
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
   * Up to `limit` (above zero) funnel rows that name an invite code and a
   * convert, in store order: `converted_user_id` present and not null (an
   * id stored as text counts), and `referral_code` a non-empty string.
   */
  abstract findConvertedInvitationVisits(
    limit: number,
  ): Promise<ReferralVisitRow[]>;

  /** The whole claim with this id, or null when there is none. */
  abstract findClaimById(
    claimId: Types.ObjectId,
  ): Promise<ReferralClaimRow | null>;

  /**
   * Whether a claim on this friend is waiting as `pending`. A claim holding
   * the friend's id as text is not a claim on them.
   */
  abstract hasPendingClaimOn(claimantId: Types.ObjectId): Promise<boolean>;

  /**
   * The newest `limit` (above zero) claims this inviter filed through the
   * report form (`named_by` one of the form's methods), newest `createdAt`
   * first, projected to `createdAt`, `masked` and `status`. A claim stored
   * without `createdAt` comes after every dated one.
   */
  abstract listReportsFiledBy(
    inviterId: Types.ObjectId,
    limit: number,
  ): Promise<ReferralClaimRow[]>;

  /**
   * This friend's `approved` claims in store order, projected to
   * `decided_by`, `evidence`, `inviter_id` and `status`.
   */
  abstract listApprovedClaimsOn(
    claimantId: Types.ObjectId,
  ): Promise<ReferralClaimRow[]>;
}
