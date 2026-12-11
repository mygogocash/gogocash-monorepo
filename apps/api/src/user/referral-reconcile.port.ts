import type { Types } from 'mongoose';

import type { InviterRow } from './referral-chain';
import type { ReferralMemberStep } from './referral-member-step';

export interface ReconcileVisitCandidate {
  converted_user_id: Types.ObjectId;
}

export interface ReconcileUserCandidate {
  _id: Types.ObjectId;
  createdAt?: Date;
  referred_by?: string | null;
  /**
   * The merge pointer as stored: null when a null was stored, absent when the
   * account never held one. `findUsersWithoutInviter` leaves out every member
   * holding a pointer; the repair still skips one that arrives (#9000).
   */
  merged_into_user_id?: unknown;
}

export interface ReconcileFriendState {
  phoneVerified: boolean;
  activated: boolean;
  conversionApproved: boolean;
}

/**
 * Persistence boundary for `ReferralReconcileService` (#6409 / Wave 4D-4c).
 *
 * Keeps `ReferralReconcileService` free of Mongoose `@InjectModel`,
 * `@InjectConnection`, and store-specific queries so the nightly attribution
 * repair and forward funnel step advance run identically against MongoDB and
 * PostgreSQL.
 */
export abstract class ReferralReconcilePort {
  abstract isReady(): boolean;

  abstract findConvertedVisitsWithReferralCode(
    limit: number,
  ): Promise<ReconcileVisitCandidate[]>;

  /**
   * The members among `candidateIds` with no inviter, at most `limit`. A
   * member holding any merge pointer (an id, or a value that is not one) is
   * left out before the limit (#9000): the repair never writes to a closed
   * account, so enough of them would fill every night's pass.
   */
  abstract findUsersWithoutInviter(
    candidateIds: Types.ObjectId[],
    limit: number,
  ): Promise<ReconcileUserCandidate[]>;

  abstract findVisitsByConvertedUserId(
    friendId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>>;

  abstract resolveCode(code: string): Promise<string | null>;

  /**
   * One hop of the loop guard's walk: `_id`, `referred_by` and the merge
   * pointer, as stored, or null when there is no such member. A member with
   * no inviter still has a row, and the pointer must come back raw: without
   * it a loop through a merged account reads as clear (#4336 L3).
   */
  abstract readInviterLink(userId: string): Promise<InviterRow | null>;

  abstract setInviterIfUnset(
    friendId: Types.ObjectId,
    inviterId: string,
  ): Promise<boolean>;

  /**
   * The loop guard's take-back: clears `referred_by` only while it still
   * names `inviterId`, so it never removes an inviter somebody else
   * recorded (#2608). True when it cleared one.
   */
  abstract clearInviterIfStill(
    friendId: Types.ObjectId,
    inviterId: string,
  ): Promise<boolean>;

  abstract upsertQuestOutboxRepaired(
    doc: Record<string, unknown>,
  ): Promise<boolean>;

  abstract createApprovedClaim(doc: Record<string, unknown>): Promise<void>;

  abstract distinctConvertedUserIds(): Promise<Types.ObjectId[]>;

  abstract friendState(friendId: Types.ObjectId): Promise<ReconcileFriendState>;

  abstract recordReferralMemberStep(input: {
    now?: Date;
    step: ReferralMemberStep;
    userId: Types.ObjectId;
  }): Promise<void>;
}
