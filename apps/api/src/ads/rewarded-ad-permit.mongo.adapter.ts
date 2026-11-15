import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  RewardedAdPermitPort,
  type ConsumeDoubleResult,
  type DailyBonusReceipt,
  type DoubleReceipt,
  type NewRewardedAdPermit,
  type StoredRewardedAdPermit,
} from './rewarded-ad-permit.port';
import {
  RewardedAdPermit,
  type RewardedAdPermitDocument,
} from './schemas/rewarded-ad-permit.schema';

/** MongoDB's duplicate key error: one of the permit's unique fences refused the write. */
const DUPLICATE_KEY = 11000;

function isDuplicateKey(error: unknown): boolean {
  return (error as { code?: number })?.code === DUPLICATE_KEY;
}

/**
 * `RewardedAdPermitPort` on MongoDB, the `rewarded_ad_permits` collection
 * (#6395 Part 5). The queries are the ones `RewardedAdsService` and
 * `RewardedAdsDoubleService` ran themselves before the move, call for call:
 * the same filters, updates and options, hydrated reads where they were
 * hydrated (the schema casts `expires_at` and the timestamps) and the one
 * lean read where it was lean.
 */
@Injectable()
export class MongoRewardedAdPermitAdapter extends RewardedAdPermitPort {
  constructor(
    @InjectModel(RewardedAdPermit.name)
    private readonly permitModel: Model<RewardedAdPermitDocument>,
  ) {
    super();
  }

  async issue(permit: NewRewardedAdPermit): Promise<'issued' | 'duplicate'> {
    try {
      await this.permitModel.create([permit], { ordered: true });
      return 'issued';
    } catch (error) {
      if (isDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }

  findOutstanding(
    userId: Types.ObjectId,
    now: Date,
  ): Promise<StoredRewardedAdPermit | null> {
    return this.permitModel
      .findOne({
        user_id: userId,
        status: 'issued',
        expires_at: { $gt: now },
      })
      .exec();
  }

  findByPermitId(permitId: string): Promise<StoredRewardedAdPermit | null> {
    return this.permitModel.findOne({ permit_id: permitId }).exec();
  }

  findLastConsumed(
    userId: Types.ObjectId,
  ): Promise<StoredRewardedAdPermit | null> {
    return this.permitModel
      .findOne({ user_id: userId, status: 'consumed' })
      .sort({ updatedAt: -1 })
      .exec();
  }

  async countConsumedOnDay(
    userId: Types.ObjectId,
    dayKey: string,
  ): Promise<number> {
    return this.permitModel.countDocuments({
      user_id: userId,
      status: 'consumed',
      day_key: dayKey,
    });
  }

  async expire(permitId: string): Promise<void> {
    await this.permitModel.updateMany(
      { permit_id: permitId, status: 'issued' },
      { $set: { status: 'expired' } },
    );
  }

  async expireStale(userId: Types.ObjectId, now: Date): Promise<void> {
    await this.permitModel.updateMany(
      { user_id: userId, status: 'issued', expires_at: { $lte: now } },
      { $set: { status: 'expired' } },
    );
  }

  consumeDailyBonus(
    permitId: string,
    now: Date,
    receipt: DailyBonusReceipt,
  ): Promise<StoredRewardedAdPermit | null> {
    return this.permitModel
      .findOneAndUpdate(
        {
          permit_id: permitId,
          status: 'issued',
          expires_at: { $gt: now },
        },
        {
          $set: {
            status: 'consumed',
            ssv_transaction_id: receipt.ssvTransactionId,
            point_idempotency_key: receipt.pointIdempotencyKey,
          },
        },
        { returnDocument: 'after' },
      )
      .exec();
  }

  async consumeDouble(
    permitId: string,
    now: Date,
    receipt: DoubleReceipt,
  ): Promise<ConsumeDoubleResult> {
    let claimed: RewardedAdPermitDocument | null;
    try {
      claimed = await this.permitModel
        .findOneAndUpdate(
          {
            permit_id: permitId,
            status: 'issued',
            expires_at: { $gt: now },
          },
          {
            $set: {
              status: 'consumed',
              ssv_transaction_id: receipt.ssvTransactionId,
              point_idempotency_key: receipt.pointIdempotencyKey,
              reward_points: receipt.rewardPoints,
            },
          },
          { returnDocument: 'after' },
        )
        .exec();
    } catch (error) {
      if (isDuplicateKey(error)) return { outcome: 'duplicate' };
      throw error;
    }
    return claimed
      ? { outcome: 'consumed', permit: claimed }
      : { outcome: 'not_issued' };
  }

  async isGrantConsumed(grantKey: string): Promise<boolean> {
    const consumed = await this.permitModel
      .findOne({ grant_key: grantKey, status: 'consumed' })
      .exec();
    return consumed !== null;
  }

  async consumedGrantKeys(grantKeys: string[]): Promise<string[]> {
    const consumed = (await this.permitModel
      .find({
        grant_key: { $in: grantKeys },
        status: 'consumed',
      })
      .lean()
      .exec()) as { grant_key?: unknown }[];
    return consumed.map((permit) => String(permit.grant_key));
  }
}

/** The permit's port, on MongoDB, for a module's providers. */
export const REWARDED_AD_PERMIT_PORT_PROVIDER: Provider = {
  provide: RewardedAdPermitPort,
  useClass: MongoRewardedAdPermitAdapter,
};
