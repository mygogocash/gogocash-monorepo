import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';

import {
  UserIdentity,
  type UserIdentityDocument,
} from './schemas/user-identity.schema';
import {
  UserIdentityPort,
  type UserIdentityInsert,
  type UserIdentityListRow,
  type UserIdentityOwner,
  type UserIdentityRelease,
} from './user-identity.port';

/**
 * `UserIdentityPort` on MongoDB, collection `user_identities` (#6399 Part 6).
 *
 * Each method sends the command UserIdentityService sent before the move:
 * - `findActive`: `findOne({ provider, external_user_id, released: false })`.
 * - `insertActive`: `new Model({ released: false, ... }).save()`.
 * - `releaseActive`: `updateOne` of the active pair, `$set` released.
 * - `listForUser`: `find(filter).sort({ provider: 1, external_user_id: 1 }).lean()`.
 * - `purgeForUser`: `deleteMany({ user_id: { $in: [id, hex] } })`.
 *
 * A duplicate key on the insert is `'duplicate'`. Every other store error
 * is rethrown. The returned objects carry only the fields the callers read.
 */
@Injectable()
export class MongoUserIdentityAdapter extends UserIdentityPort {
  constructor(
    @InjectModel(UserIdentity.name)
    private readonly identityModel: Model<UserIdentityDocument>,
  ) {
    super();
  }

  async findActive(
    provider: string,
    externalUserId: string,
  ): Promise<UserIdentityOwner | null> {
    const found = await this.identityModel.findOne({
      provider,
      external_user_id: externalUserId,
      released: false,
    });
    if (!found) return null;
    return { user_id: found.user_id };
  }

  async insertActive(
    row: UserIdentityInsert,
  ): Promise<UserIdentityOwner | 'duplicate'> {
    const doc = new this.identityModel({
      user_id: row.user_id,
      provider: row.provider,
      external_user_id: row.external_user_id,
      released: false,
      linked_at: row.linked_at,
      ...(row.verified_by ? { verified_by: row.verified_by } : {}),
      ...(row.metadata ? { metadata: row.metadata } : {}),
    });
    try {
      const saved = await doc.save();
      return { user_id: saved.user_id };
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }

  async releaseActive(input: UserIdentityRelease): Promise<void> {
    await this.identityModel.updateOne(
      {
        user_id: input.user_id,
        provider: input.provider,
        external_user_id: input.external_user_id,
        released: false,
      },
      { $set: { released: true, released_at: input.released_at } },
    );
  }

  async listForUser(
    userId: Types.ObjectId | string,
    includeReleased: boolean,
  ): Promise<UserIdentityListRow[]> {
    const filter: Record<string, unknown> = { user_id: userId };
    if (!includeReleased) filter.released = false;
    const docs = await this.identityModel
      .find(filter)
      .sort({ provider: 1, external_user_id: 1 })
      .lean();
    return docs.map((doc) => ({
      provider: doc.provider,
      external_user_id: doc.external_user_id,
    }));
  }

  async purgeForUser(userId: Types.ObjectId): Promise<number> {
    const result = await this.identityModel.deleteMany({
      user_id: { $in: [userId, userId.toHexString()] },
    });
    return result.deletedCount ?? 0;
  }
}

/** The identity port, on MongoDB, for UserModule's providers. */
export const USER_IDENTITY_PORT_PROVIDER: Provider = {
  provide: UserIdentityPort,
  useClass: MongoUserIdentityAdapter,
};
