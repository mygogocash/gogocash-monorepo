import type { Types } from 'mongoose';

import type { MergeLinkRow } from './merged-account';
import type { ReferredByRead } from './referral-chain';
import type {
  CreditReferralClaimInput,
  creditReferralClaimNow,
} from './referral-claim-settle';
import type { ReferralMemberStep } from './referral-member-step';
import type { ReferrerCard } from './referrer-card';
import type { UserDocument } from './schemas/user.schema';

export type CreditReferralClaimResult = Awaited<
  ReturnType<typeof creditReferralClaimNow>
>;

export interface UserQueryOptions {
  select?: string | Record<string, unknown>;
  projection?: string | Record<string, unknown>;
  lean?: boolean;
  skip?: number;
  limit?: number;
}

export interface UserUpdateOptions {
  returnDocument?: 'before' | 'after';
  runValidators?: boolean;
  upsert?: boolean;
  new?: boolean;
  lean?: boolean;
}

/**
 * Persistence boundary for `UserService` (Wave 4D-4c).
 *
 * Covers all `userModel` reads/writes (including `resolveReferrerCard`,
 * `referredByReader`, `rawMergeLinkLoader`, `clearUndeliverableMark`, and
 * `referralClaimDeps`) plus all 16 auxiliary models previously injected
 * directly into `UserService`.
 */
export abstract class UserServiceAuxPort {
  // --- User model ---
  abstract findUserById(
    id: unknown,
    options?: UserQueryOptions,
  ): Promise<UserDocument | null>;

  abstract findOneUser(
    filter: Record<string, unknown>,
    options?: UserQueryOptions,
  ): Promise<UserDocument | null>;

  abstract userExists(
    filter: Record<string, unknown>,
    hint?: string,
  ): Promise<boolean>;

  abstract findUsers(
    filter: Record<string, unknown>,
    options?: UserQueryOptions,
  ): Promise<UserDocument[]>;

  abstract countUsers(
    filter: Record<string, unknown>,
    options?: { limit?: number },
  ): Promise<number>;

  abstract findByIdAndUpdateUser(
    id: unknown,
    update: Record<string, unknown>,
    options?: UserUpdateOptions,
  ): Promise<UserDocument | null>;

  abstract findOneAndUpdateUser(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: UserUpdateOptions,
  ): Promise<UserDocument | null>;

  abstract updateOneUser(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<{ modifiedCount?: number }>;

  abstract updateManyUsers(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<unknown>;

  abstract resolveReferrerCard(
    value?: string | null,
  ): Promise<ReferrerCard | null>;

  abstract readReferredBy(userId: string): Promise<unknown>;

  abstract referredByReader(): ReferredByRead;

  abstract rawMergeLinkLoader(
    userId: Types.ObjectId | string,
  ): Promise<MergeLinkRow | null>;

  abstract clearUndeliverableMark(address: string, now?: Date): Promise<number>;

  abstract resolveReferralCodeToUserId(
    rawCode?: string | null,
  ): Promise<Types.ObjectId | null>;

  // --- MyCashback ---
  abstract findMyCashbacksByIds(
    ids: unknown[],
  ): Promise<Array<Record<string, unknown>>>;

  // --- QuestOutbox ---
  abstract hasQuestOutbox(): boolean;

  abstract upsertQuestOutbox(
    filter: Record<string, unknown>,
    doc: object,
  ): Promise<void>;

  // --- Referral Share & Link Open ---
  abstract hasReferralShare(): boolean;

  abstract recordReferralShare(input: {
    channel: string;
    referralCode: string;
    referrerUserId: string;
  }): Promise<void>;

  abstract hasReferralLinkOpen(): boolean;

  abstract recordReferralLinkOpen(input: {
    linkShape?: string | null;
    resolved: boolean;
    value?: string | null;
  }): Promise<void>;

  // --- Referral Visit & Funnel ---
  abstract hasReferralVisits(): boolean;

  abstract hasReferralVisitFunnel(): boolean;

  abstract recordReferralVisitStep(input: {
    consentGranted: boolean;
    device: string | null;
    linkShape?: string | null;
    referralCode: string;
    step: string;
    viewId: string | null;
  }): Promise<void>;

  abstract convertReferralVisitToMember(input: {
    consentGranted: boolean;
    consentId?: string | null;
    device: string | null;
    userId?: string | null;
  }): Promise<void>;

  abstract recordReferralMemberStep(input: {
    now?: Date;
    step: ReferralMemberStep;
    userId: Types.ObjectId;
  }): Promise<void>;

  abstract findVisitsByConvertedUserId(
    friendId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>>;

  abstract previewReferralVisitRetention(input: {
    consentId?: string | null;
  }): Promise<{ deletesOn: Date | null; held: number }>;

  abstract purgeExpiredReferralVisits(input: {
    consentId?: string | null;
  }): Promise<{ deleted: number }>;

  // --- Referral Code Entry ---
  abstract hasReferralCodeEntry(): boolean;

  abstract recordReferralCodeEntry(input: {
    resolvedInviterId: string | null;
    source: string;
    typed: string;
    userId: Types.ObjectId;
  }): Promise<void>;

  // --- Referral Claim & Programme ---
  abstract hasReferralClaim(): boolean;

  abstract findReferralClaimsForFriend(
    friendId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>>;

  abstract createReferralClaim(doc: Record<string, unknown>): Promise<void>;

  abstract findReferralClaimsByInviter(
    inviterId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>>;

  abstract findPendingReferralClaimsForClaimant(
    claimantId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>>;

  abstract findApprovedReferralClaimsForUser(
    claimantId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>>;

  abstract creditReferralClaimNow(
    input: CreditReferralClaimInput,
    warn?: (message: string) => void,
  ): Promise<CreditReferralClaimResult>;

  abstract hasReferralProgramme(): boolean;

  abstract readReferralBonusPaused(): Promise<boolean>;

  // --- Account Erasure Auxiliary Deletes ---
  abstract deleteQuestTaskActivitiesForUser(actorKey: string): Promise<number>;

  abstract deleteWithdrawMethodsForUser(
    userId: Types.ObjectId,
  ): Promise<number>;

  abstract deleteDataExportClaimsForUser(
    userId: Types.ObjectId,
  ): Promise<number>;

  abstract deleteReferralVisitsForUser(userId: Types.ObjectId): Promise<number>;

  abstract deleteNotificationDeliveriesForUser(
    userId: Types.ObjectId,
  ): Promise<number>;

  abstract deletePushDevicesForUser(userId: Types.ObjectId): Promise<number>;

  abstract deleteNotificationPreferencesForUser(
    userId: Types.ObjectId,
  ): Promise<number>;

  abstract deletePushOutboxForUser(userId: Types.ObjectId): Promise<number>;
}
