import { Injectable, Optional, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';

import { REFERRAL_CLAIM_METHODS } from './referral-claim';
import type { ReferralMemberStep } from './referral-member-step';
import {
  type ReferralClaimRow,
  ReferralPort,
  type ReferralProgrammeHoldRow,
  type ReferralTrailEntry,
  type ReferralVisitConversion,
  type ReferralVisitRow,
} from './referral.port';
import { ReferralClaim } from './schemas/referral-claim.schema';
import { ReferralVisit } from './schemas/referral-visit.schema';

/**
 * The referral funnel's MongoDB store (#6467 Parts 4, 5 and 7). Each method
 * sends the command its caller sent before the move: the same filter and
 * update, the same lean read and the same use of `.exec()` (none of the
 * Part 7 writes used it). Store errors are never caught here.
 */
@Injectable()
export class MongoReferralAdapter extends ReferralPort {
  constructor(
    @InjectModel(ReferralVisit.name)
    private readonly visitModel: Model<ReferralVisit>,
    /*
     * Optional because the funnel helpers build this adapter over the visit
     * model their callers hand them, which carries no programme. The module
     * graph always supplies it (UserModule registers the schema).
     */
    @Optional()
    @InjectModel(ReferralProgramme.name)
    private readonly programmeModel?: Model<ReferralProgramme>,
    /*
     * #6467 Part 5: the claim reads. Optional for the same reason: the
     * settle helper builds this adapter over only the claim model its
     * caller hands it (`over`). UserModule registers the schema.
     */
    @Optional()
    @InjectModel(ReferralClaim.name)
    private readonly claimModel?: Model<ReferralClaim>,
  ) {
    super();
  }

  /**
   * The adapter over the models a helper's caller handed it, for the
   * helpers that keep their model-taking signatures. A method whose model
   * was not handed over rejects.
   */
  static over(models: {
    visitModel?: unknown;
    claimModel?: unknown;
  }): MongoReferralAdapter {
    return new MongoReferralAdapter(
      models.visitModel as never,
      undefined,
      models.claimModel as never,
    );
  }

  /** Was `referral-member-step.ts` `recordReferralMemberStep`. */
  async findVisitsConvertedBy(
    userId: Types.ObjectId,
  ): Promise<ReferralVisitRow[]> {
    return (await this.visitModel
      .find({ converted_user_id: userId })
      .lean()
      .exec()) as unknown as ReferralVisitRow[];
  }

  /** Was `referral-view-forget.ts` `summariseReferralView` (no `.exec()`). */
  async findAnonymousVisitsOfView(viewId: string): Promise<ReferralVisitRow[]> {
    return (await this.visitModel
      .find({ converted_user_id: { $exists: false }, view_id: viewId })
      .lean()) as unknown as ReferralVisitRow[];
  }

  /** Was `referral-step-advance.ts` `advanceReferralMemberSteps`. */
  async listConvertedMemberIds(): Promise<unknown[]> {
    return (await this.visitModel.distinct('converted_user_id', {
      converted_user_id: { $exists: true },
    })) as unknown[];
  }

  /** Was `user.service.ts` `ownReferralBonusEligible`. */
  async readProgrammePayoutHold(): Promise<ReferralProgrammeHoldRow | null> {
    if (!this.programmeModel) {
      throw new TypeError(
        'MongoReferralAdapter has no ReferralProgramme model',
      );
    }
    return (await this.programmeModel
      .findOne()
      .select('referral_bonus_paused')
      .lean()
      .exec()) as unknown as ReferralProgrammeHoldRow | null;
  }

  /** Was `referral-member-step.ts` `recordReferralMemberStep`, first write. */
  async addConvertedVisitStep(
    userId: Types.ObjectId,
    step: ReferralMemberStep,
    at: Date,
  ): Promise<void> {
    await this.visitModel.updateMany(
      { converted_user_id: userId },
      { $addToSet: { steps_reached: step }, $set: { last_seen_at: at } },
    );
  }

  /** Was `referral-member-step.ts` `recordReferralMemberStep`, second write. */
  async appendConsentedConvertedTrail(
    userId: Types.ObjectId,
    entry: ReferralTrailEntry,
    keep: number,
  ): Promise<void> {
    await this.visitModel.updateMany(
      { consent_granted: true, converted_user_id: userId },
      {
        $push: {
          trail: {
            $each: [{ at: entry.at, step: entry.step }],
            $slice: -keep,
          },
        },
      },
    );
  }

  /** Was `referral-visit-conversion.ts` `convertReferralVisitToMember`. */
  async convertAnonymousVisitsOfView(
    conversion: ReferralVisitConversion,
  ): Promise<number> {
    const converted = (await this.visitModel.updateMany(
      {
        converted_user_id: { $exists: false },
        first_seen_at: { $lte: conversion.joinedAt },
        view_id: conversion.viewId,
      },
      {
        $addToSet: { steps_reached: 'signup_completed' },
        $set: {
          converted_at: conversion.at,
          converted_user_id: conversion.memberId,
        },
        $unset: { expires_at: '' },
      },
    )) as { modifiedCount?: number } | null;
    return Number(converted?.modifiedCount ?? 0);
  }

  /** Was `referral-view-forget.ts` `forgetReferralView`. */
  async deleteAnonymousVisitsOfView(viewId: string): Promise<number> {
    const result = (await this.visitModel.deleteMany({
      converted_user_id: { $exists: false },
      view_id: viewId,
    })) as { deletedCount?: number } | null;
    return Number(result?.deletedCount ?? 0);
  }

  /** Was `user.service.ts` `purgeDueAccountDeletions`. */
  async deleteVisitsConvertedBy(userId: Types.ObjectId): Promise<number> {
    const result = (await this.visitModel.deleteMany({
      converted_user_id: userId,
    })) as { deletedCount?: number } | null;
    return Number(result?.deletedCount ?? 0);
  }

  /** Was `referral-reconcile.ts` `reconcileReferralAttribution`, the scan. */
  async findConvertedInvitationVisits(
    limit: number,
  ): Promise<ReferralVisitRow[]> {
    return (await this.visitModel
      .find({
        converted_user_id: { $ne: null },
        referral_code: { $type: 'string', $gt: '' },
      })
      .limit(limit)
      .lean()
      .exec()) as unknown as ReferralVisitRow[];
  }

  /** Was `referral-claim-settle.ts` `settleReferralClaim`. */
  async findClaimById(
    claimId: Types.ObjectId,
  ): Promise<ReferralClaimRow | null> {
    if (!this.claimModel) throw noClaimModel();
    return (await this.claimModel
      .findOne({ _id: claimId })
      .lean()
      .exec()) as unknown as ReferralClaimRow | null;
  }

  /** Was `user.service.ts` `fileReferralClaim` (no `.exec()`). */
  async hasPendingClaimOn(claimantId: Types.ObjectId): Promise<boolean> {
    if (!this.claimModel) throw noClaimModel();
    return Boolean(
      await this.claimModel.exists({
        claimant_id: claimantId,
        status: 'pending',
      }),
    );
  }

  /** Was `user.service.ts` `listReferralReports`. */
  async listReportsFiledBy(
    inviterId: Types.ObjectId,
    limit: number,
  ): Promise<ReferralClaimRow[]> {
    if (!this.claimModel) throw noClaimModel();
    return (await this.claimModel
      .find({
        inviter_id: inviterId,
        named_by: { $in: [...REFERRAL_CLAIM_METHODS] },
      })
      .sort({ createdAt: -1 })
      .limit(limit)
      .select('createdAt masked status')
      .lean()
      .exec()) as unknown as ReferralClaimRow[];
  }

  /** Was `user.service.ts` `referralRestsOnInviterWord`. */
  async listApprovedClaimsOn(
    claimantId: Types.ObjectId,
  ): Promise<ReferralClaimRow[]> {
    if (!this.claimModel) throw noClaimModel();
    return (await this.claimModel
      .find({ claimant_id: claimantId, status: 'approved' })
      .select('decided_by evidence inviter_id status')
      .lean()
      .exec()) as unknown as ReferralClaimRow[];
  }
}

function noClaimModel(): TypeError {
  return new TypeError('MongoReferralAdapter has no ReferralClaim model');
}

export const REFERRAL_PORT_PROVIDER: Provider = {
  provide: ReferralPort,
  useClass: MongoReferralAdapter,
};
