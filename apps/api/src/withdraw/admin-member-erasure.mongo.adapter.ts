import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { accountDeletionRequestFilter } from 'src/user/account-deletion-schedule';
import {
  MERGED_LIST_PROJECTION,
  type MergedListRow,
} from 'src/user/merged-account';
import { User } from 'src/user/schemas/user.schema';

import {
  AdminMemberErasurePort,
  type AccountDeletionStampUpdate,
  type ErasureStateRow,
} from './admin-member-erasure.port';
import { PostgresAdminMemberErasureAdapter } from './admin-member-erasure.postgres.adapter';

const ERASURE_STATE_SELECT =
  '_id market deletion_requested_at deletion_scheduled_for anonymized_at merged_into_user_id merged_account_ids deletion_follows_user_id';

/**
 * MongoDB implementation of `AdminMemberErasurePort`, preserving the exact
 * filters, projections, options, and `.exec()` usage of
 * `AdminMemberErasureService`.
 */
@Injectable()
export class MongoAdminMemberErasureAdapter extends AdminMemberErasurePort {
  constructor(@InjectModel(User.name) private readonly userModel: Model<User>) {
    super();
  }

  async findMemberErasureState(
    userId: Types.ObjectId,
  ): Promise<ErasureStateRow | null> {
    return this.userModel
      .findById(userId)
      .select(ERASURE_STATE_SELECT)
      .lean<ErasureStateRow>()
      .exec();
  }

  async findMergedListRows(
    ids: readonly Types.ObjectId[],
  ): Promise<MergedListRow[]> {
    return (await this.userModel
      .find({ _id: { $in: [...ids] } }, MERGED_LIST_PROJECTION, { lean: true })
      .exec()) as unknown as MergedListRow[];
  }

  async stampDeletionRequest(
    tx: TransactionToken,
    userId: Types.ObjectId,
    update: AccountDeletionStampUpdate,
  ): Promise<boolean> {
    const session = mongoSessionOf(tx);
    try {
      const updated = await this.userModel.findOneAndUpdate(
        accountDeletionRequestFilter(userId),
        update,
        { returnDocument: 'after', session },
      );
      return updated !== null;
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async stampFollowerDeletions(
    tx: TransactionToken,
    keeperId: Types.ObjectId,
    followerIds: readonly string[],
    update: AccountDeletionStampUpdate,
  ): Promise<void> {
    const session = mongoSessionOf(tx);
    if (followerIds.length === 0) return;
    try {
      await this.userModel.updateMany(
        {
          _id: {
            $in: followerIds.map((id) => new Types.ObjectId(id)),
          },
          deletion_requested_at: null,
          anonymized_at: null,
        },
        { $set: { ...update, deletion_follows_user_id: keeperId } },
        { session },
      );
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async clearDeletionFollows(
    tx: TransactionToken,
    userId: Types.ObjectId,
    followsUserId: Types.ObjectId,
  ): Promise<boolean> {
    const session = mongoSessionOf(tx);
    try {
      const updated = await this.userModel.findOneAndUpdate(
        {
          _id: userId,
          anonymized_at: null,
          deletion_follows_user_id: followsUserId,
        },
        { $unset: { deletion_follows_user_id: '' } },
        { returnDocument: 'after', session },
      );
      return updated !== null;
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }
}

export const ADMIN_MEMBER_ERASURE_PORT_PROVIDER: Provider = {
  provide: AdminMemberErasurePort,
  useFactory: (
    pool?: Pool | null,
    userModel?: Model<User>,
  ): AdminMemberErasurePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresAdminMemberErasureAdapter(pool);
    }
    if (!userModel) {
      throw new Error('UserModel is required when DATA_STORE is mongo');
    }
    return new MongoAdminMemberErasureAdapter(userModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
  ],
};
