import { Types, type Model } from 'mongoose';

import type { QuestOutboxDocument } from 'src/quest-task-engine/schemas/quest-outbox.schema';

import { REFERRAL_CLAIM_METHODS } from './referral-claim';
import type { ReferralClaim } from './schemas/referral-claim.schema';
import type { ReferralVisit } from './schemas/referral-visit.schema';
import type { UserMyCashback } from './schemas/user-my-cashback.schema';

export interface UserServiceReadAuxModels {
  referralClaimModel?: Model<ReferralClaim>;
  referralVisitModel?: Model<ReferralVisit>;
  userMyCashbacksModel?: Model<UserMyCashback>;
}

export interface UserServiceWriteAuxModels {
  questOutboxModel?: Model<QuestOutboxDocument> | null;
  referralClaimModel?: Model<ReferralClaim>;
}

export interface UserServiceReadAuxStore {
  hasPendingReferralClaim(claimantId: Types.ObjectId): Promise<boolean>;
  findConvertedReferralVisits(friendId: Types.ObjectId): Promise<
    {
      converted_at?: unknown;
      first_seen_at?: unknown;
      referral_code?: unknown;
    }[]
  >;
  findReferralReportsByInviter(
    inviterId: Types.ObjectId,
  ): Promise<Record<string, unknown>[]>;
  findApprovedReferralClaims(
    claimantId: Types.ObjectId,
  ): Promise<Record<string, unknown>[]>;
  findMyCashbacksByIds(
    linkedIds: readonly unknown[],
  ): Promise<UserMyCashback[]>;
}

export interface UserServiceWriteAuxStore {
  createUnmatchedReferralClaim(input: {
    inviterId: Types.ObjectId;
    masked: string;
    namedBy: string;
  }): Promise<void>;
  createPendingReferralClaim(input: {
    claimantId: Types.ObjectId;
    evidence: 'route' | 'inviter_reported';
    inviterId: Types.ObjectId;
    masked: string;
    namedBy: string;
  }): Promise<void>;
  upsertQuestOutboxIfAbsent(doc: {
    source_type: unknown;
    source_event_id: unknown;
  }): Promise<void>;
}

export function createMongoUserServiceReadAuxStore(
  models: UserServiceReadAuxModels,
): UserServiceReadAuxStore {
  return {
    async hasPendingReferralClaim(claimantId) {
      if (!models.referralClaimModel) return false;
      const hit = await models.referralClaimModel
        .exists({ claimant_id: claimantId, status: 'pending' })
        .catch(() => null);
      return Boolean(hit);
    },
    async findConvertedReferralVisits(friendId) {
      if (!models.referralVisitModel) return [];
      return (await models.referralVisitModel
        .find({ converted_user_id: friendId })
        .select('referral_code converted_at first_seen_at')
        .lean()
        .exec()) as unknown as {
        converted_at?: unknown;
        first_seen_at?: unknown;
        referral_code?: unknown;
      }[];
    },
    async findReferralReportsByInviter(inviterId) {
      if (!models.referralClaimModel) return [];
      const rows = await models.referralClaimModel
        .find({
          inviter_id: inviterId,
          named_by: { $in: [...REFERRAL_CLAIM_METHODS] },
        })
        .sort({ createdAt: -1 })
        .limit(50)
        .select('createdAt masked status')
        .lean()
        .exec()
        .catch(() => []);
      return rows as unknown as Record<string, unknown>[];
    },
    async findApprovedReferralClaims(claimantId) {
      if (!models.referralClaimModel) return [];
      const claims = await models.referralClaimModel
        .find({ claimant_id: claimantId, status: 'approved' })
        .select('decided_by evidence inviter_id status')
        .lean()
        .exec();
      return claims as unknown as Record<string, unknown>[];
    },
    async findMyCashbacksByIds(linkedIds) {
      if (!models.userMyCashbacksModel) return [];
      const rows = await models.userMyCashbacksModel
        .find({ _id: { $in: linkedIds } })
        .lean();
      return rows as unknown as UserMyCashback[];
    },
  };
}

export function createMongoUserServiceWriteAuxStore(
  models: UserServiceWriteAuxModels,
): UserServiceWriteAuxStore {
  return {
    async createUnmatchedReferralClaim(input) {
      if (!models.referralClaimModel) return;
      await models.referralClaimModel.create({
        inviter_id: input.inviterId,
        masked: input.masked,
        named_by: input.namedBy,
        status: 'unmatched',
      });
    },
    async createPendingReferralClaim(input) {
      if (!models.referralClaimModel) return;
      await models.referralClaimModel.create({
        claimant_id: input.claimantId,
        evidence: input.evidence,
        inviter_id: input.inviterId,
        masked: input.masked,
        named_by: input.namedBy,
        status: 'pending',
      });
    },
    async upsertQuestOutboxIfAbsent(doc) {
      if (!models.questOutboxModel) return;
      await models.questOutboxModel.updateOne(
        {
          source_type: doc.source_type,
          source_event_id: doc.source_event_id,
        },
        { $setOnInsert: doc },
        { upsert: true },
      );
    },
  };
}
