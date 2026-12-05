import { Injectable, Optional, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';

import {
  ReferralPort,
  type ReferralProgrammeHoldRow,
  type ReferralVisitRow,
} from './referral.port';
import { ReferralVisit } from './schemas/referral-visit.schema';

/**
 * The referral funnel's MongoDB store (#6467 Part 4). Each method sends the
 * command its caller sent before the move: the same filter, the same lean
 * read and the same use of `.exec()`. Store errors are never caught here.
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
}

export const REFERRAL_PORT_PROVIDER: Provider = {
  provide: ReferralPort,
  useClass: MongoReferralAdapter,
};
