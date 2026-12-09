import type { Types } from 'mongoose';

import type { ReferralMemberStep } from './referral-member-step';

export interface ReconcileVisitCandidate {
  converted_user_id: Types.ObjectId;
}

export interface ReconcileUserCandidate {
  _id: Types.ObjectId;
  createdAt?: Date;
  referred_by?: string | null;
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

  abstract findUsersWithoutInviter(
    candidateIds: Types.ObjectId[],
    limit: number,
  ): Promise<ReconcileUserCandidate[]>;

  abstract findVisitsByConvertedUserId(
    friendId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>>;

  abstract resolveCode(code: string): Promise<string | null>;

  abstract readReferredBy(userId: string): Promise<string | null>;

  abstract setInviterIfUnset(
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
