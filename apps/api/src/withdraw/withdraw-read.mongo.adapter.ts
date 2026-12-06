import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { escapeRegexLiteral } from 'src/common/escape-regex';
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
import {
  WITHDRAW_RELEASED_STATUSES,
  reservedWithdrawStatusMongoMatch,
  settledWithdrawStatusMongoMatch,
} from './withdraw-status';
import {
  WithdrawReadPort,
  type MemberWithdrawalBucket,
  type MemberWithdrawalPage,
  type MyCashbackAccountLeanRow,
  type WithdrawalDetailRow,
  type WalletAdjustmentLeanRow,
  type WithdrawableConversionRow,
  type WithdrawFeeRateRow,
  type WithdrawLeanRow,
  type WithdrawMemberRow,
} from './withdraw-read.port';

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
 * `aggregate([...])` did inside its `Promise.all`. *
 * #6405 Part 25b: the member's withdrawal history, as `findAll` and
 * `detailWithdraw` read it on main.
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

  /** Main: `findAll` `:6627-6669`, the page. */
  async memberWithdrawals(
    memberId: Types.ObjectId,
    page: MemberWithdrawalPage,
  ): Promise<WithdrawLeanRow[]> {
    return (await this.withdrawModel
      .find(memberWithdrawalsFilter(memberId, page.search))
      .skip(page.skip)
      .limit(page.limit)
      .sort({ createdAt: -1 })
      .lean()) as unknown as WithdrawLeanRow[];
  }

  /** Main: `findAll` `:6669`, the total. */
  async countMemberWithdrawals(
    memberId: Types.ObjectId,
    search?: string,
  ): Promise<number> {
    return await this.withdrawModel.countDocuments(
      memberWithdrawalsFilter(memberId, search),
    );
  }

  /** Main: `findAll` `:6677-6694`, the three status counts. */
  async countMemberWithdrawalsIn(
    memberId: Types.ObjectId,
    bucket: MemberWithdrawalBucket,
  ): Promise<number> {
    return await this.withdrawModel.countDocuments({
      user_id: new Types.ObjectId(memberId),
      status: MEMBER_WITHDRAWAL_BUCKETS[bucket](),
    });
  }

  /** Main: `detailWithdraw` `:3275-3285`. */
  async findWithdrawalDetail(
    withdrawalId: string,
    requesterId?: string,
  ): Promise<WithdrawalDetailRow | null> {
    return (await this.withdrawModel
      .findOne({
        _id: new Types.ObjectId(withdrawalId),
        // When a requester id is supplied (customer route), constrain to their
        // own withdrawals so the detail can't be enumerated by ObjectId.
        ...(requesterId ? { user_id: new Types.ObjectId(requesterId) } : {}),
      })
      .populate('user_id', 'email mobile')
      .lean()) as unknown as WithdrawalDetailRow | null;
  }
}

/**
 * The status clause of each history count, as main spells it: `pending`
 * literally, the settled set (#1351: a withdrawal settled through mark-paid,
 * or a legacy `completed` row, counts as approved), and the released set
 * (#3113: a bank return is refunded in full, like a rejection).
 */
const MEMBER_WITHDRAWAL_BUCKETS: Record<
  MemberWithdrawalBucket,
  () => string | { $in: string[] }
> = {
  pending: () => 'pending',
  settled: () => settledWithdrawStatusMongoMatch(),
  released: () => ({ $in: [...WITHDRAW_RELEASED_STATUSES] }),
};

/**
 * The member's withdrawals, narrowed by the search box when it holds text
 * (`findAll`'s `query`, key for key). The search is matched literally: the
 * box is text, not a regular expression.
 */
function memberWithdrawalsFilter(
  memberId: Types.ObjectId,
  search: string | undefined,
): Record<string, unknown> {
  const filter: Record<string, unknown> = {
    user_id: new Types.ObjectId(memberId),
  };
  if (search) {
    const pattern = escapeRegexLiteral(search);
    filter.$or = [
      { address: { $regex: pattern, $options: 'i' } },
      { account_name: { $regex: pattern, $options: 'i' } },
      { bank_name: { $regex: pattern, $options: 'i' } },
      { account_number: { $regex: pattern, $options: 'i' } },
    ];
  }
  return filter;
}
