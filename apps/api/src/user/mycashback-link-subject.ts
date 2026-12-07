import { BadRequestException } from '@nestjs/common';
import type { ClientSession, Model, Types } from 'mongoose';

import { assertMemberNotErased } from './erased-member-refusal';
import {
  createMongoMyCashbackLinkSubjectStore,
  type MyCashbackLinkSubjectStore,
} from './mycashback-link-subject.mongo.adapter';
import type { User } from './schemas/user.schema';

/**
 * #4786 (review round 1): who a MyCashback ownership decision may link an
 * account to, for the admin Contested screen (`AdminMoneyOperationsService`)
 * and the operator script (scripts/adjudicate-mycashback-link.ts) alike.
 *
 * - Erased (`anonymized_at` set): the contact edits' 409, first.
 * - Asked for deletion (`deletion_requested_at` set, the 30-day grace window
 *   included): 400 with the admin MyCashback claim's words, the refusal
 *   `AdminMyCashbackClaimService` already gives that member. A link is money:
 *   the member is leaving, and the purge would release the link again.
 */
export const USER_NOT_LINKABLE_MESSAGE = 'This user cannot be linked.';

export function assertMyCashbackLinkSubject(member: {
  anonymized_at?: unknown;
  deletion_requested_at?: unknown;
}): void {
  assertMemberNotErased(member);
  if (member.deletion_requested_at) {
    throw new BadRequestException(USER_NOT_LINKABLE_MESSAGE);
  }
}

function myCashbackLinkSubjectStoreOf(
  usersOrStore:
    Pick<Model<User>, 'updateOne' | 'findOne'> | MyCashbackLinkSubjectStore,
): MyCashbackLinkSubjectStore {
  const candidate = usersOrStore as Partial<MyCashbackLinkSubjectStore>;
  if (
    typeof candidate.claimEmptyLink === 'function' &&
    typeof candidate.findLinkSubject === 'function'
  ) {
    return candidate as MyCashbackLinkSubjectStore;
  }
  return createMongoMyCashbackLinkSubjectStore(
    usersOrStore as Pick<Model<User>, 'updateOne' | 'findOne'>,
  );
}

/**
 * The ownership decision's fenced write, shared by the admin Link and the
 * script. It writes only onto an EMPTY link set, so a link acquired mid-run
 * is never overwritten (the unique partial index rejects a second user taking
 * the same account), and only onto a member who is neither erased nor
 * deleting, so a purge or a deletion request that commits after the read
 * leaves it unmatched. On a miss it reads the member again (in the same
 * session) and throws that member's refusal; otherwise the member gained a
 * link.
 */
export async function writeAdjudicatedLink(
  usersOrStore:
    Pick<Model<User>, 'updateOne' | 'findOne'> | MyCashbackLinkSubjectStore,
  input: {
    userId: Types.ObjectId;
    accountId: Types.ObjectId;
    linkedBy: string;
    session?: ClientSession;
  },
): Promise<'linked' | 'user_gained_link'> {
  const store = myCashbackLinkSubjectStoreOf(usersOrStore);
  const write = await store.claimEmptyLink(input);
  if (write.matchedCount === 1) return 'linked';
  const current = await store.findLinkSubject(input.userId, input.session);
  if (current) assertMyCashbackLinkSubject(current);
  return 'user_gained_link';
}
