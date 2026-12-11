import type { Model } from 'mongoose';

import type { User } from './schemas/user.schema';

export type ReferrerCardRow = {
  avatar_url?: unknown;
  disabled?: unknown;
  username?: unknown;
};

export interface ReferrerCardStore {
  findReferrerByFilter(
    filter: Record<string, unknown>,
  ): Promise<ReferrerCardRow | null>;
}

const referrerCardStores = new WeakSet<object>();

export function isReferrerCardStore(
  value: unknown,
): value is ReferrerCardStore {
  return (
    typeof value === 'object' && value !== null && referrerCardStores.has(value)
  );
}

export function createMongoReferrerCardStore(
  userModel: Pick<Model<User>, 'findOne'>,
): ReferrerCardStore {
  const store: ReferrerCardStore = {
    async findReferrerByFilter(filter) {
      return (await userModel
        .findOne(filter, 'username avatar_url disabled')
        .lean()) as ReferrerCardRow | null;
    },
  };
  referrerCardStores.add(store);
  return store;
}
