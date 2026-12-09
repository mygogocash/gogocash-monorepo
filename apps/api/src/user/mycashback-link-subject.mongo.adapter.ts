import type { ClientSession, Model, Types } from 'mongoose';

import { NOT_ERASED } from './erased-member-refusal';
import type { User } from './schemas/user.schema';

/** The member fields `assertMyCashbackLinkSubject` reads; select both. */
const MYCASHBACK_LINK_SUBJECT_PROJECTION = {
  anonymized_at: 1,
  deletion_requested_at: 1,
} as const;

export interface MyCashbackLinkSubjectStore {
  claimEmptyLink(input: {
    userId: Types.ObjectId;
    accountId: Types.ObjectId;
    linkedBy: string;
    session?: ClientSession;
  }): Promise<{ matchedCount: number }>;
  findLinkSubject(
    userId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<{
    anonymized_at?: unknown;
    deletion_requested_at?: unknown;
  } | null>;
}

const myCashbackLinkSubjectStores = new WeakSet<object>();

export function isMyCashbackLinkSubjectStore(
  value: unknown,
): value is MyCashbackLinkSubjectStore {
  return (
    typeof value === 'object' &&
    value !== null &&
    myCashbackLinkSubjectStores.has(value)
  );
}

export function createMongoMyCashbackLinkSubjectStore(
  users: Pick<Model<User>, 'updateOne' | 'findOne'>,
): MyCashbackLinkSubjectStore {
  const store: MyCashbackLinkSubjectStore = {
    async claimEmptyLink(input) {
      return users
        .updateOne(
          {
            _id: input.userId,
            ...NOT_ERASED,
            deletion_requested_at: null,
            $or: [
              { mycashback_linked_ids: null },
              { mycashback_linked_ids: { $size: 0 } },
            ],
          },
          {
            $set: {
              mycashback_linked_ids: [input.accountId],
              mycashback_linked_at: new Date(),
              mycashback_linked_by: input.linkedBy,
            },
          },
          input.session ? { session: input.session } : {},
        )
        .exec();
    },
    async findLinkSubject(userId, session) {
      return (await users
        .findOne({ _id: userId })
        .select(MYCASHBACK_LINK_SUBJECT_PROJECTION)
        .session(session ?? null)
        .lean()
        .exec()) as unknown as {
        anonymized_at?: unknown;
        deletion_requested_at?: unknown;
      } | null;
    },
  };
  myCashbackLinkSubjectStores.add(store);
  return store;
}
