import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';
import { approvedConversionStatusMongoMatchUserScoped } from 'src/common/conversion-status';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import {
  notASyntheticPayoutFilter,
  REFERRAL_BONUS_OFFER_NAME,
} from 'src/withdraw/synthetic-payout-conversion';
import { conversionIdForms } from './conversion-id-forms';
import type { NetLedgerRow } from './net-ledger-points';
import {
  PointLedgerReadPort,
  type PointLedgerInvitedFriend,
  type PointLedgerMember,
  type PointLedgerQuestWindow,
  type PointLedgerReferralBonus,
  type PointLedgerReferralPayout,
  type PointLedgerWindowSum,
} from './point-ledger-read.port';
import { PURCHASE_CREDIT_ACTIONS } from './purchase-balance-only';
import { Point } from './schemas/point.schema';
import { Quest } from './schemas/quest.schema';
import { ReferralPayout } from './schemas/referral-payout.schema';

/**
 * A hydrated document as a plain row; a row that is plain already (a unit
 * spec's stand-in) is copied as it is.
 */
function plainRow(row: unknown): Record<string, unknown> {
  const candidate = row as { toObject?: () => Record<string, unknown> };
  return typeof candidate?.toObject === 'function'
    ? candidate.toObject()
    : { ...(row as Record<string, unknown>) };
}

/**
 * The Point ledger reads of PointService (#6403 Part 11c-1), each the query
 * the service sent on main, unchanged: same filter, projection, options,
 * populate, hydration and pipeline. The methods the service runs side by
 * side (`approvedPurchaserIds`, `referralPayouts`,
 * `latestReferralBonusCurrency`) are not `async` and hand back the model's
 * own query, as the service passed it to `Promise.all`: nothing is sent while
 * the list is being built, and a query that cannot be built throws at once.
 */
@Injectable()
export class MongoPointLedgerReadAdapter extends PointLedgerReadPort {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Point.name) private readonly pointModel: Model<Point>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(ReferralPayout.name)
    private readonly referralPayoutModel: Model<ReferralPayout>,
    @InjectModel(Quest.name) private readonly questModel: Model<Quest>,
  ) {
    super();
  }

  async findMember(id: Types.ObjectId): Promise<PointLedgerMember | null> {
    const user = await this.userModel.findOne({ _id: id });
    return user ? { _id: user._id } : null;
  }

  async pointTotal(
    userId: Types.ObjectId,
    type: 'add' | 'remove',
  ): Promise<number> {
    const result = await this.pointModel.aggregate([
      {
        $match: {
          user_id: userId,
          type,
        },
      },
      {
        $group: {
          _id: null,
          totalPoints: { $sum: '$point' },
        },
      },
    ]);
    return result.length > 0 ? result[0].totalPoints : 0;
  }

  async netLedgerRowsForAction(
    userId: Types.ObjectId,
    action: string,
  ): Promise<NetLedgerRow[]> {
    const rows = await this.pointModel
      .find(
        {
          user_id: userId,
          action,
          type: { $in: ['add', 'remove'] },
        },
        { _id: 0, point: 1, type: 1 },
        // A display read: bounded, so a slow ledger cannot hold up its caller.
        { maxTimeMS: 2_000 },
      )
      .lean();
    return rows as NetLedgerRow[];
  }

  async hasOtherPurchaseCredit(
    userId: Types.ObjectId,
    conversionId: unknown,
    payoutKey: string,
  ): Promise<boolean> {
    // Native collection on purpose: Mongoose casts $in to the schema's Number
    // type and would drop the text form, which the audit also matches.
    const found = await this.pointModel.collection.findOne(
      {
        user_id: userId,
        type: 'add',
        action: { $in: [...PURCHASE_CREDIT_ACTIONS] },
        conversion_id: { $in: conversionIdForms(conversionId) },
        // `$ne` also matches a row with no idempotency_key: the retired job's row.
        idempotency_key: { $ne: payoutKey },
      },
      { projection: { _id: 1 } },
    );
    return found !== null;
  }

  async referralCreditRows(
    userId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    // `select` is the privacy boundary: a friend's contact details never
    // leave the server (see PointService.getListReferral).
    const credited = await this.pointModel
      .find({ user_id: userId, action: 'referral' })
      .populate({
        path: 'user_id',
        model: 'User',
        select: '_id username',
      })
      .populate({
        path: 'referral_id',
        model: 'User',
        select: '_id username',
      })
      .exec();
    return credited.map((row) => plainRow(row));
  }

  async invitedFriends(
    inviterHex: string,
  ): Promise<PointLedgerInvitedFriend[]> {
    return (await this.userModel
      .find({ referred_by: inviterHex }, '_id username createdAt')
      .lean()) as unknown as PointLedgerInvitedFriend[];
  }

  approvedPurchaserIds(
    friendIds: readonly Types.ObjectId[],
  ): Promise<unknown[]> {
    return this.conversionModel.distinct('user_id', {
      user_id: { $in: friendIds },
      conversion_status: approvedConversionStatusMongoMatchUserScoped(),
      ...notASyntheticPayoutFilter,
    }) as unknown as Promise<unknown[]>;
  }

  referralPayouts(
    referrerId: Types.ObjectId,
    friendIds: readonly Types.ObjectId[],
  ): Promise<PointLedgerReferralPayout[]> {
    return this.referralPayoutModel
      .find(
        { referrer_id: referrerId, referee_id: { $in: friendIds } },
        'referee_id bonus_amount idempotency_key voided_at createdAt',
      )
      .lean() as unknown as Promise<PointLedgerReferralPayout[]>;
  }

  latestReferralBonusCurrency(
    referrerId: Types.ObjectId,
  ): Promise<{ currency?: unknown } | null> {
    return this.conversionModel
      .findOne(
        { user_id: referrerId, offer_name: REFERRAL_BONUS_OFFER_NAME },
        'currency',
      )
      .sort({ datetime_conversion: -1 })
      .lean() as unknown as Promise<{ currency?: unknown } | null>;
  }

  async referralBonusRows(
    payoutKeys: readonly string[],
  ): Promise<PointLedgerReferralBonus[]> {
    return (await this.conversionModel
      .find(
        {
          referral_bonus_payout_key: { $in: payoutKeys, $type: 'string' },
        },
        'referral_bonus_payout_key conversion_status referral_bonus_settled_at referral_bonus_reversal_open_at referral_bonus_reversal_final_at',
      )
      .lean()) as unknown as PointLedgerReferralBonus[];
  }

  async publishedQuests(): Promise<PointLedgerQuestWindow[]> {
    return (await this.questModel
      .find({ publication_status: { $ne: 'draft' } })
      .lean()) as unknown as PointLedgerQuestWindow[];
  }

  async pointsInWindow(
    userId: Types.ObjectId,
    start: Date,
    end: Date,
  ): Promise<PointLedgerWindowSum | null> {
    const point = await this.pointModel.aggregate([
      {
        $match: {
          user_id: userId,
          type: 'add',
        },
      },
      {
        $lookup: {
          from: 'conversion',
          localField: 'conversion_id',
          foreignField: 'conversion_id',
          as: 'conversion',
        },
      },
      {
        $unwind: {
          path: '$conversion',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $match: {
          $or: [
            {
              'conversion.datetime_conversion': {
                $gte: start,
                $lte: end,
              },
            },
            {
              conversion: { $eq: null },
              createdAt: {
                $gte: start,
                $lte: end,
              },
            },
          ],
        },
      },
      {
        $group: {
          _id: null,
          totalPoints: { $sum: '$point' },
          list_of_point: {
            $push: {
              point: '$point',
              conversion_id: '$conversion_id',
              action: '$action',
              createdAt: '$createdAt',
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          totalPoints: 1,
          list_of_point: 1,
        },
      },
    ]);
    return point.length > 0 ? (point[0] as PointLedgerWindowSum) : null;
  }
}

import { PointLedgerReadPostgresAdapter } from './point-ledger-read.postgres.adapter';

export const POINT_LEDGER_READ_PORT_PROVIDER: Provider = {
  provide: PointLedgerReadPort,
  useFactory: (
    pool: Pool | null | undefined,
    userModel: Model<User> | undefined,
    pointModel: Model<Point> | undefined,
    conversionModel: Model<Conversion> | undefined,
    referralPayoutModel: Model<ReferralPayout> | undefined,
    questModel: Model<Quest> | undefined,
  ): PointLedgerReadPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PointLedgerReadPostgresAdapter(pool);
    }
    if (
      !userModel ||
      !pointModel ||
      !conversionModel ||
      !referralPayoutModel ||
      !questModel
    ) {
      throw new Error(
        'MongoPointLedgerReadAdapter requires User, Point, Conversion, ReferralPayout, and Quest models when DATA_STORE is mongo.',
      );
    }
    return new MongoPointLedgerReadAdapter(
      userModel,
      pointModel,
      conversionModel,
      referralPayoutModel,
      questModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(Point.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(ReferralPayout.name), optional: true },
    { token: getModelToken(Quest.name), optional: true },
  ],
};
