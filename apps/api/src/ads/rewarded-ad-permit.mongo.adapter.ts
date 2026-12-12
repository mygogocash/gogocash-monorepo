import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  RewardedAdPermitPort,
  type ConsumeDoubleResult,
  type DailyBonusReceipt,
  type DoubleReceipt,
  type NewRewardedAdPermit,
  type PermitSettledReason,
  type PermitSettleMark,
  type StoredRewardedAdPermit,
  type UnsettledCursor,
  PAID_SETTLED_REASON,
  UNSETTLED_READ_MAX_MS,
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
 * Unwraps a hydrated Mongoose permit to a plain row (`Object.prototype`),
 * keeping the schema's casts while dropping document methods. Unit specs
 * and the in-memory fake store already hand back plain objects.
 */
function toPlainPermit(
  doc: RewardedAdPermitDocument | null,
): StoredRewardedAdPermit | null {
  if (!doc) return null;
  return typeof (doc as { toObject?: unknown }).toObject === 'function'
    ? (doc.toObject() as StoredRewardedAdPermit)
    : doc;
}

/**
 * `RewardedAdPermitPort` on MongoDB, the `rewarded_ad_permits` collection
 * (#6395 Part 5). The queries are the ones `RewardedAdsService` and
 * `RewardedAdsDoubleService` ran themselves before the move, call for call:
 * the same filters, updates and options, hydrated reads where they were
 * hydrated (the schema casts `expires_at` and the timestamps, unwrapped via
 * `.toObject()` so callers see plain rows) and the one lean read where it
 * was lean.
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

  async findOutstanding(
    userId: Types.ObjectId,
    now: Date,
  ): Promise<StoredRewardedAdPermit | null> {
    const doc = await this.permitModel
      .findOne({
        user_id: userId,
        status: 'issued',
        expires_at: { $gt: now },
      })
      .exec();
    return toPlainPermit(doc);
  }

  async findByPermitId(
    permitId: string,
  ): Promise<StoredRewardedAdPermit | null> {
    const doc = await this.permitModel.findOne({ permit_id: permitId }).exec();
    return toPlainPermit(doc);
  }

  async findLastGranted(
    userId: Types.ObjectId,
  ): Promise<StoredRewardedAdPermit | null> {
    const doc = await this.permitModel
      .findOne({
        user_id: userId,
        status: 'consumed',
        points_settled_at: { $ne: null },
        // null also matches a permit with no reason stored: paid in full.
        points_settled_reason: { $in: [null, PAID_SETTLED_REASON] },
      })
      .sort({ updatedAt: -1 })
      .exec();
    return toPlainPermit(doc);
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

  async consumeDailyBonus(
    permitId: string,
    now: Date,
    receipt: DailyBonusReceipt,
  ): Promise<StoredRewardedAdPermit | null> {
    const doc = await this.permitModel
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
    return toPlainPermit(doc);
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
    const permit = toPlainPermit(claimed);
    return permit ? { outcome: 'consumed', permit } : { outcome: 'not_issued' };
  }

  async isGrantConsumed(grantKey: string): Promise<boolean> {
    const consumed = await this.permitModel
      .findOne({ grant_key: grantKey, status: 'consumed' })
      .exec();
    return consumed !== null;
  }

  async findSettledReason(
    permitId: string,
  ): Promise<PermitSettledReason | null> {
    // The same read as findByPermitId; the reason is a schema path.
    const doc = await this.permitModel.findOne({ permit_id: permitId }).exec();
    const reason = (
      toPlainPermit(doc) as { points_settled_reason?: unknown } | null
    )?.points_settled_reason;
    return typeof reason === 'string' ? (reason as PermitSettledReason) : null;
  }

  async findSettleMark(
    permitId: string,
    tx: TransactionToken | null,
  ): Promise<PermitSettleMark> {
    const read = this.permitModel.findOne({ permit_id: permitId });
    const doc = await (tx ? read.session(mongoSessionOf(tx)) : read).exec();
    const reason = (
      toPlainPermit(doc) as { points_settled_reason?: unknown } | null
    )?.points_settled_reason;
    return {
      reason:
        typeof reason === 'string' ? (reason as PermitSettledReason) : null,
      // Any stored permit can hold a mark here.
      markable: doc !== null,
    };
  }

  async markSettled(
    permitId: string,
    at: Date,
    reason: PermitSettledReason | null,
    tx: TransactionToken | null,
  ): Promise<void> {
    await this.permitModel
      .updateOne(
        { permit_id: permitId, status: 'consumed', points_settled_at: null },
        {
          $set: reason
            ? { points_settled_at: at, points_settled_reason: reason }
            : { points_settled_at: at },
        },
        // updatedAt stays the consume time, the member's last grant time.
        tx
          ? { timestamps: false, session: mongoSessionOf(tx) }
          : { timestamps: false },
      )
      .exec();
  }

  async findUnsettled(
    after: UnsettledCursor,
    before: Date,
    limit: number,
  ): Promise<StoredRewardedAdPermit[]> {
    // MongoDB reads a limit of 0 as no limit at all.
    if (!Number.isSafeInteger(limit) || limit < 1) return [];
    const docs = await this.permitModel
      .find({
        status: 'consumed',
        points_settled_at: null,
        point_idempotency_key: { $type: 'string', $gt: '' },
        updatedAt: { $lt: before },
        // Strictly after the cursor in the sort order below.
        $or: [
          { updatedAt: { $gt: after.updatedAt } },
          { updatedAt: after.updatedAt, permit_id: { $gt: after.permitId } },
        ],
      })
      .sort({ updatedAt: 1, permit_id: 1 })
      .limit(limit)
      .maxTimeMS(UNSETTLED_READ_MAX_MS)
      .exec();
    return docs.flatMap((doc) => toPlainPermit(doc) ?? []);
  }
}
