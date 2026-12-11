import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';
import type { Pool } from 'pg';
import { User } from 'src/user/schemas/user.schema';

import { currentWriteFence } from 'src/common/scheduler-lock/scheduler-fence';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { closurePayoutKeyMongoMatch } from './account-closure-payout';
import { isReleasedWithdrawStatus } from './withdraw-status';
import {
  type AccountClosureFiledPayout,
  type AccountClosureMember,
  type AccountClosurePayoutHalf,
  AccountClosurePayoutPort,
  type AccountClosurePayoutUnderReject,
  type AccountClosureSavedMethod,
} from './account-closure-payout.port';
import { PostgresAccountClosurePayoutAdapter } from './account-closure-payout.postgres.adapter';
import { Withdraw } from './schemas/withdraw.schema';
import { liveCompanionMongoFilter } from './withdraw-dual-payout';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';

@Injectable()
export class MongoAccountClosurePayoutAdapter extends AccountClosurePayoutPort {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(WithdrawMethod.name)
    private readonly withdrawMethodModel: Model<WithdrawMethod>,
  ) {
    super();
  }

  async closureMember(
    userId: Types.ObjectId,
  ): Promise<AccountClosureMember | null> {
    return (await this.userModel
      .findById(userId, {
        market: 1,
        wallet_frozen: 1,
        anonymized_at: 1,
        deletion_requested_at: 1,
      })
      .lean()) as AccountClosureMember | null;
  }

  async filedClosurePayouts(
    ownerId: Types.ObjectId,
    idempotencyKey: string,
  ): Promise<AccountClosureFiledPayout[]> {
    const parents = (await this.withdrawModel
      .find(
        { user_id: ownerId, ...closurePayoutKeyMongoMatch(idempotencyKey) },
        { _id: 1, idempotency_key: 1, status: 1 },
      )
      .lean()) as AccountClosureFiledPayout[];
    if (
      parents.length === 0 ||
      parents.some((row) => !isReleasedWithdrawStatus(row.status))
    ) {
      return parents;
    }
    const parentIds = parents
      .map((row) => row._id)
      .filter((id): id is Types.ObjectId => id instanceof Types.ObjectId);
    if (parentIds.length === 0) return parents;
    const liveCompanions = (await this.withdrawModel
      .find(
        {
          user_id: ownerId,
          parent_withdraw_id: { $in: parentIds },
          mycashback_voided_at: null,
        },
        { _id: 1, status: 1 },
      )
      .lean()) as Array<{ _id: unknown; status?: unknown }>;
    const blockingCompanions = liveCompanions.filter(
      (row) => !isReleasedWithdrawStatus(row.status),
    );
    return blockingCompanions.length > 0
      ? [...parents, ...blockingCompanions]
      : parents;
  }

  async savedMethods(
    ownerId: Types.ObjectId,
  ): Promise<AccountClosureSavedMethod[]> {
    return (await this.withdrawMethodModel
      .find({ user_id: ownerId })
      .lean()) as unknown as AccountClosureSavedMethod[];
  }

  /*
   * #6405 Part 20b: the cancel's calls, moved from
   * account-closure-payout-cancel.ts with each filter, update, option and
   * query step as it was (the PR A recordings pin their wire text).
   */

  async closurePayoutOwnersInStatuses(
    idempotencyKey: string,
    statuses: readonly string[],
  ): Promise<unknown[]> {
    return (await this.withdrawModel
      .distinct('user_id', {
        ...closurePayoutKeyMongoMatch(idempotencyKey),
        status: { $in: [...statuses] },
      })
      .exec()) as unknown[];
  }

  async membersWithNoDeletion(
    memberIds: readonly Types.ObjectId[],
  ): Promise<Array<{ _id: unknown }>> {
    return (await this.userModel
      .find(
        {
          _id: { $in: [...memberIds] },
          deletion_requested_at: null,
          anonymized_at: null,
        },
        { _id: 1 },
      )
      .lean()
      .exec()) as Array<{ _id: unknown }>;
  }

  async assertWriteFence(tx: TransactionToken): Promise<void> {
    await currentWriteFence()?.assertInSession(mongoSessionOf(tx));
  }

  async closurePayoutsInTransaction(
    tx: TransactionToken,
    ownerId: Types.ObjectId,
    idempotencyKey: string,
  ): Promise<AccountClosurePayoutUnderReject[]> {
    return (await this.withdrawModel
      .find(
        { user_id: ownerId, ...closurePayoutKeyMongoMatch(idempotencyKey) },
        { _id: 1, idempotency_key: 1, status: 1, coupon_id: 1 },
      )
      .session(mongoSessionOf(tx))
      .lean()
      .exec()) as AccountClosurePayoutUnderReject[];
  }

  async lockMemberWithNoDeletion(
    tx: TransactionToken,
    memberId: Types.ObjectId,
  ): Promise<{ _id: unknown } | null> {
    return (await this.userModel
      .findOneAndUpdate(
        { _id: memberId, deletion_requested_at: null, anonymized_at: null },
        { $inc: { withdraw_lock_seq: 1 } },
        { session: mongoSessionOf(tx), projection: { _id: 1 } },
      )
      .lean()
      .exec()) as { _id: unknown } | null;
  }

  async rejectClosurePayoutInStatus(
    tx: TransactionToken,
    payoutId: Types.ObjectId,
    storedStatus: unknown,
    reason: string,
  ): Promise<boolean> {
    const ended = await this.withdrawModel
      .findOneAndUpdate(
        { _id: payoutId, status: storedStatus },
        { $set: { status: 'rejected', rejection_reason: reason } },
        {
          returnDocument: 'after',
          runValidators: true,
          session: mongoSessionOf(tx),
        },
      )
      .lean()
      .exec();
    return ended !== null;
  }

  async liveHalvesOf(
    tx: TransactionToken,
    payoutId: Types.ObjectId,
  ): Promise<AccountClosurePayoutHalf[]> {
    return (await this.withdrawModel
      .find(liveCompanionMongoFilter(payoutId), { _id: 1, status: 1 })
      .session(mongoSessionOf(tx))
      .lean()
      .exec()) as AccountClosurePayoutHalf[];
  }

  async rejectLiveHalvesInStatus(
    tx: TransactionToken,
    payoutId: Types.ObjectId,
    storedStatus: unknown,
  ): Promise<number> {
    const moved = await this.withdrawModel
      .updateMany(
        { ...liveCompanionMongoFilter(payoutId), status: storedStatus },
        { $set: { status: 'rejected' } },
        { session: mongoSessionOf(tx) },
      )
      .exec();
    return Number(moved.matchedCount ?? 0);
  }
}

export const ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER: Provider = {
  provide: AccountClosurePayoutPort,
  useFactory: (
    pool?: Pool | null,
    userModel?: Model<User>,
    withdrawModel?: Model<Withdraw>,
    withdrawMethodModel?: Model<WithdrawMethod>,
  ): AccountClosurePayoutPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresAccountClosurePayoutAdapter(pool);
    }
    if (!userModel || !withdrawModel || !withdrawMethodModel) {
      throw new Error(
        'User, Withdraw, and WithdrawMethod models are required when DATA_STORE is mongo',
      );
    }
    return new MongoAccountClosurePayoutAdapter(
      userModel,
      withdrawModel,
      withdrawMethodModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
    { token: getModelToken(WithdrawMethod.name), optional: true },
  ],
};
