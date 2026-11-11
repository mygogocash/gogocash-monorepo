import mongoose from 'mongoose';
import { BadRequestException } from '@nestjs/common';
import type { ClientSession, Model, Types } from 'mongoose';

import { NOT_ERASED, assertMemberNotErased } from './erased-member-refusal';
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

/** The member fields {@link assertMyCashbackLinkSubject} reads; select both. */
const MYCASHBACK_LINK_SUBJECT_PROJECTION = {
  anonymized_at: 1,
  deletion_requested_at: 1,
} as const;

export function assertMyCashbackLinkSubject(member: {
  anonymized_at?: unknown;
  deletion_requested_at?: unknown;
}): void {
  assertMemberNotErased(member);
  if (member.deletion_requested_at) {
    throw new BadRequestException(USER_NOT_LINKABLE_MESSAGE);
  }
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
  users: Pick<Model<User>, 'updateOne' | 'findOne'>,
  input: {
    userId: Types.ObjectId;
    accountId: Types.ObjectId;
    linkedBy: string;
    session?: ClientSession;
  },
): Promise<'linked' | 'user_gained_link'> {
  const write = await users
    .updateOne(
      {
        _id: input.userId,
        ...NOT_ERASED,
        deletion_requested_at: null,
        $or: [
          { mycashback_linked_ids: null },
          { mycashback_linked_ids: mongoose.trusted({ $size: 0 }) },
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
  if (write.matchedCount === 1) return 'linked';
  const current = await users
    .findOne({ _id: input.userId })
    .select(MYCASHBACK_LINK_SUBJECT_PROJECTION)
    .session(input.session ?? null)
    .lean()
    .exec();
  if (current) assertMyCashbackLinkSubject(current);
  return 'user_gained_link';
}
