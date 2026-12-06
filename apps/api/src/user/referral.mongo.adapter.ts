import { Injectable, Optional, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';

import type { ReferralMemberStep } from './referral-member-step';
import {
  type ReferralCodeAllocation,
  ReferralPort,
  type ReferralProgrammeHoldRow,
  type ReferralTrailEntry,
  type ReferralVisitConversion,
  type ReferralVisitRow,
} from './referral.port';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { User } from './schemas/user.schema';

/** Only match a member who has no code yet: never overwrite one. */
const NO_REFERRAL_CODE = {
  $or: [
    { referral_code: { $exists: false } },
    { referral_code: null },
    { referral_code: '' },
  ],
};

/**
 * The duplicate test `ensureUserReferralCode` made before the move, kept
 * exactly: code 11000 on the error itself. The shared `isMongoDuplicateKey`
 * would also take 11001 and a `writeErrors` entry, which the helper treated
 * as a store failure (no retry), so those still reject here.
 */
function isReferralCodeDuplicate(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: number }).code === 11000
  );
}

/**
 * The referral funnel's MongoDB store (#6467 Parts 4, 7 and 8). Each method
 * sends the command its caller sent before the move: the same filter and
 * update, the same lean read and the same use of `.exec()` (none of the
 * Part 7 and 8 writes used it). Store errors are never caught here, except
 * the duplicate key that `setReferralCodeIfUnset` answers as `'duplicate'`.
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
     * #6467 Part 8: the member store, for the referral code allocation.
     * Optional for the same reason: `ensureUserReferralCode` builds this
     * adapter over the user model its caller hands it (`over`). The module
     * graph always supplies it.
     */
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<User>,
  ) {
    super();
  }

  /**
   * The adapter over the models a helper's caller handed it, for the helpers
   * that keep their model-taking signatures. A method whose model was not
   * handed over rejects with a TypeError.
   */
  static over(models: {
    visitModel?: unknown;
    userModel?: unknown;
  }): MongoReferralAdapter {
    return new MongoReferralAdapter(
      models.visitModel as never,
      undefined,
      models.userModel as never,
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

  /**
   * Was `referral-code.util.ts` `ensureUserReferralCode`: the same filter
   * and update, through the same model, with no session (#6564). The
   * duplicate-key read moved here with it, unchanged: code 11000 is the
   * answer `'duplicate'`, and every other store error rejects.
   */
  async setReferralCodeIfUnset(
    userId: Types.ObjectId,
    code: string,
  ): Promise<ReferralCodeAllocation> {
    if (!this.userModel) {
      throw new TypeError('MongoReferralAdapter has no User model');
    }
    try {
      const result = await this.userModel.updateOne(
        { _id: userId, ...NO_REFERRAL_CODE },
        { $set: { referral_code: code } },
      );
      return (result?.modifiedCount ?? 0) > 0 ? 'set' : 'unchanged';
    } catch (error) {
      if (isReferralCodeDuplicate(error)) return 'duplicate';
      throw error;
    }
  }
}

export const REFERRAL_PORT_PROVIDER: Provider = {
  provide: ReferralPort,
  useClass: MongoReferralAdapter,
};
