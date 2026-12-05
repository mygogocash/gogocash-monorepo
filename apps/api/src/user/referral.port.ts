import type { Types } from 'mongoose';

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
 * The referral funnel's store (#6467). Part 4 moves the funnel and repair
 * reads and the programme hold read; the funnel writes, the claims and the
 * inviter credit join it in their own Parts.
 *
 * Every method answers plain rows and rejects with the store's own error when
 * the read fails: none answers empty because the store failed. The helpers
 * that call these keep their own "never throws" contracts by catching.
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
}
