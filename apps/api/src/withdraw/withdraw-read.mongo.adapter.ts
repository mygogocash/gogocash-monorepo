import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { buildMyCashbackLinkOwnerFilter } from 'src/user/mycashback-link';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';

import {
  buildConversionMaxCapExpression,
  buildConversionOfferLookupVariables,
  buildConversionPolicyResolvedExpression,
} from './conversion-offer-identity.util';
import { buildWithdrawableUserConversionsFilter } from './conversion-user-id.util';
import { Conversion } from './schemas/conversion.schema';
import { FeeRate } from './schemas/feeRate.schema';
import { Withdraw } from './schemas/withdraw.schema';
import { reservedWithdrawStatusMongoMatch } from './withdraw-status';
import {
  WithdrawReadPort,
  type MyCashbackAccountLeanRow,
  type WalletAdjustmentLeanRow,
  type WithdrawableConversionRow,
  type WithdrawFeeRateRow,
  type WithdrawLeanRow,
  type WithdrawMemberRow,
} from './withdraw-read.port';
import { PostgresWithdrawReadAdapter } from './withdraw-read.postgres.adapter';

/**
 * #6405 Part 24: `WithdrawReadPort` on MongoDB. Each method sends the read
 * `WithdrawService` sends on main (`withdraw.service.ts`, `checkWithdraw` and
 * `checkWithdrawMyCashback`): the same filter in the same key order, the same
 * pipeline, built by the same helpers, and `.lean()` exactly where main reads
 * lean. Where main reads hydrated, the document is answered as `toObject()`.
 * A read awaits its query where main does (the member) and calls `.exec()`
 * where main does (the fee row and the MyCashback owner).
 * No read carries a time limit or a session, as on main. The service moves
 * onto it in Part 25.
 *
 * `withdrawableConversions` is not `async`: it returns the model's own
 * `Aggregate`, which starts when it is awaited, as main's bare
 * `aggregate([...])` did inside its `Promise.all`.
 */
@Injectable()
export class MongoWithdrawReadAdapter extends WithdrawReadPort {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    @InjectModel(UserMyCashback.name)
    private readonly userMyCashbackModel: Model<UserMyCashback>,
  ) {
    super();
  }

  /** Main: `checkWithdraw` `:2012` and `checkWithdrawMyCashback` `:3546`. */
  async findMember(memberId: string): Promise<WithdrawMemberRow | null> {
    const member = await this.userModel.findOne({
      _id: new Types.ObjectId(memberId),
    });
    return member ? (member.toObject() as WithdrawMemberRow) : null;
  }

  /** Main: `checkWithdraw` `:2015`. */
  async findFeeRate(): Promise<WithdrawFeeRateRow | null> {
    const fee = await this.feeRateModel.findOne().exec();
    return fee ? (fee.toObject() as WithdrawFeeRateRow) : null;
  }

  /** Main: `checkWithdraw` `:2048-2095`. */
  withdrawableConversions(
    memberId: Types.ObjectId,
    paidOnlyFrom: Date | null,
    feeMaxCap: number,
  ): PromiseLike<WithdrawableConversionRow[]> {
    return this.conversionModel.aggregate<WithdrawableConversionRow>([
      {
        $match: buildWithdrawableUserConversionsFilter(memberId, paidOnlyFrom),
      },
      {
        $lookup: {
          from: 'offers',
          let: buildConversionOfferLookupVariables(),
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                    { $eq: ['$offer_id', '$$oid'] },
                  ],
                },
              },
            },
            { $limit: 1 },
          ],
          as: 'offer',
        },
      },
      { $unwind: { path: '$offer', preserveNullAndEmptyArrays: true } },
      {
        $addFields: {
          max_cap: buildConversionMaxCapExpression(feeMaxCap),
          catalog_policy_resolved: buildConversionPolicyResolvedExpression(),
        },
      },
    ]);
  }

  /** Main: `checkWithdraw` `:2096-2107`. */
  async reservedWithdrawals(
    memberId: Types.ObjectId,
  ): Promise<WithdrawLeanRow[]> {
    return (await this.withdrawModel
      .find({
        user_id: new Types.ObjectId(memberId),
        mycashback_id: [],
        status: reservedWithdrawStatusMongoMatch(),
      })
      .lean()) as unknown as WithdrawLeanRow[];
  }

  /** Main: `checkWithdraw` `:2108-2110`. */
  async walletAdjustments(
    memberId: Types.ObjectId,
  ): Promise<WalletAdjustmentLeanRow[]> {
    return (await this.walletAdjustmentModel
      .find({ user_id: new Types.ObjectId(memberId) })
      .lean()) as unknown as WalletAdjustmentLeanRow[];
  }

  /** Main: `checkWithdrawMyCashback` `:3571`. */
  async findMyCashbackAccount(
    accountId: string,
  ): Promise<MyCashbackAccountLeanRow | null> {
    return (await this.userMyCashbackModel
      .findById(accountId)
      .lean()) as unknown as MyCashbackAccountLeanRow | null;
  }

  /** Main: `findUserByLinkedMyCashbackId` `:2461-2469`. */
  async findMyCashbackOwner(
    accountId: Types.ObjectId | string,
  ): Promise<WithdrawMemberRow | null> {
    const filter = buildMyCashbackLinkOwnerFilter(accountId);
    if (!filter) {
      return null;
    }
    const owner = await this.userModel.findOne(filter).exec();
    return owner ? (owner.toObject() as WithdrawMemberRow) : null;
  }

  /** Main: `checkWithdrawMyCashback` `:3612-3614`. */
  async myCashbackAccounts(
    accountIds: Types.ObjectId[],
  ): Promise<MyCashbackAccountLeanRow[]> {
    return (await this.userMyCashbackModel
      .find({ _id: { $in: accountIds } })
      .lean()) as unknown as MyCashbackAccountLeanRow[];
  }

  /** Main: `checkWithdrawMyCashback` `:3723-3735`. */
  async myCashbackReservedWithdrawals(
    accountIds: Types.ObjectId[],
  ): Promise<WithdrawLeanRow[]> {
    return (await this.withdrawModel
      .find({
        mycashback_id: {
          $in: accountIds,
        },
        status: reservedWithdrawStatusMongoMatch(),
        mycashback_voided_at: null,
      })
      .lean()) as unknown as WithdrawLeanRow[];
  }
}

export const WITHDRAW_READ_PORT_PROVIDER: Provider = {
  provide: WithdrawReadPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
    { token: getModelToken(WalletAdjustment.name), optional: true },
    { token: getModelToken(UserMyCashback.name), optional: true },
  ],
  useFactory: (
    pool?: Pool,
    userModel?: Model<User>,
    feeRateModel?: Model<FeeRate>,
    conversionModel?: Model<Conversion>,
    withdrawModel?: Model<Withdraw>,
    walletAdjustmentModel?: Model<WalletAdjustment>,
    userMyCashbackModel?: Model<UserMyCashback>,
  ): WithdrawReadPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresWithdrawReadAdapter(pool);
    }
    if (
      !userModel ||
      !feeRateModel ||
      !conversionModel ||
      !withdrawModel ||
      !walletAdjustmentModel ||
      !userMyCashbackModel
    ) {
      throw new Error(
        'User, FeeRate, Conversion, Withdraw, WalletAdjustment, and UserMyCashback models are required when DATA_STORE is mongo',
      );
    }
    return new MongoWithdrawReadAdapter(
      userModel,
      feeRateModel,
      conversionModel,
      withdrawModel,
      walletAdjustmentModel,
      userMyCashbackModel,
    );
  },
};
