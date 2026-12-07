import type { ClientSession, Model, Types } from 'mongoose';

import type { User } from './schemas/user.schema';

const MERGE_LINK_PROJECTION = {
  _id: 1,
  merged_into_user_id: 1,
} as const;

type MergeLinkRow = {
  _id: Types.ObjectId;
  merged_into_user_id?: unknown;
};

export interface MergedAccountLockStore {
  readMergePointerRow(
    userId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<{ merged_into_user_id?: unknown } | null>;
  readMergeLinkRow(
    userId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<MergeLinkRow | null>;
}

export interface MergeLinkStore {
  findMergeLinkById(
    id: Types.ObjectId,
    session?: ClientSession | null,
  ): Promise<MergeLinkRow | null>;
}

export function createMongoMergedAccountLockStore(
  userModel: Pick<Model<User>, 'findOne'>,
): MergedAccountLockStore {
  return {
    async readMergePointerRow(userId, session) {
      return (await userModel.findOne(
        { _id: userId },
        MERGE_LINK_PROJECTION,
        session ? { session, lean: true } : { lean: true },
      )) as unknown as { merged_into_user_id?: unknown } | null;
    },
    async readMergeLinkRow(userId, session) {
      return (await userModel.findOne(
        { _id: userId },
        MERGE_LINK_PROJECTION,
        session ? { session, lean: true } : { lean: true },
      )) as unknown as MergeLinkRow | null;
    },
  };
}

export function createMongoMergeLinkStore(
  userModel: Pick<Model<User>, 'findById'>,
): MergeLinkStore {
  return {
    async findMergeLinkById(id, session) {
      return (await userModel.findById(id, MERGE_LINK_PROJECTION, {
        lean: true,
        ...(session ? { session } : {}),
      })) as unknown as MergeLinkRow | null;
    },
  };
}
