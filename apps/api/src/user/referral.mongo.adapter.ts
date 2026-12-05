import { Injectable, Optional, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';

import type { ReferralMemberStep } from './referral-member-step';
import {
  ReferralPort,
  type ReferralProgrammeHoldRow,
  type ReferralTrailEntry,
  type ReferralVisitConversion,
  type ReferralVisitRow,
} from './referral.port';
import { ReferralVisit } from './schemas/referral-visit.schema';

/**
 * The referral funnel's MongoDB store (#6467 Parts 4 and 7). Each method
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
  ) {
    super();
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
}

export const REFERRAL_PORT_PROVIDER: Provider = {
  provide: ReferralPort,
  useClass: MongoReferralAdapter,
};
