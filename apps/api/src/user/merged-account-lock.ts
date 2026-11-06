import { ConflictException } from '@nestjs/common';
import type { ClientSession, Model, Types } from 'mongoose';

import type { User } from './schemas/user.schema';

/**
 * #4336 (#5199 review M2): the per-member money lock refuses an account that
 * was merged into another one.
 *
 * Every money write to one member locks that member's `users` row inside its
 * own transaction first: `$inc withdraw_lock_seq` (withdrawals, wallet
 * adjustments, admin rewards and points) or `quest_task_award_lock_seq`
 * (quest awards), or the freeze write itself. A member merge locks both rows
 * the same way, so a money write that races a merge waits for it (a
 * WriteConflict and a retry). Ordering alone is not enough: after the merge
 * commits, the retry would land the money on the closed account, where it is
 * stuck once its sessions end.
 *
 * So each lock site adds {@link NOT_MERGED} to its lock filter. Mongo's
 * `{ field: null }` matches a missing field and a null one only, so any
 * stored pointer, including one that is not an id at all, matches nothing:
 * the lock fails closed. When a lock matches nothing, the site calls
 * {@link refuseIfMerged} before its own "not found" answer, so a merged
 * account gets {@link mergedAccountRefusal} and nothing is written.
 *
 * The lock sites: `WithdrawService.runSerializedWithdraw` (every withdrawal
 * create, the expired-signature reconcile, and the manual and automatic
 * payout approvals), `WithdrawService`'s admin reward credit,
 * `commitWalletAdjustment`, `PointService.assertAdminPointRecipientOpen`,
 * `WalletsService.assertCashbackRequestOwnerOpen` (approving an "Extra
 * cashback" request, #5559), `QuestTaskProgressService.acquireAwardCapacity`
 * and `WalletsService.changeFreezeState`. The merge's own lock
 * (`member-merge-write.ts`) does not use it: it reads the pointer itself to
 * answer `already_merged` with the kept account's name.
 */

/** The lock filter's extra condition: no merge pointer stored (absent or null). */
export const NOT_MERGED = { merged_into_user_id: null } as const;

export const MERGED_ACCOUNT_REFUSED_MESSAGE =
  'This account was merged into another account, so nothing was changed. Use the account it was merged into.';

/**
 * The code a client branches on (allowlisted in `feature-error-codes.ts`).
 * #4336 review round 3 (MR3-5): the one refusal of a money write to a closed
 * (merged) account. Slice C's own 403 for admin credits was unreachable
 * behind this lock and is gone.
 */
const MEMBER_ACCOUNT_MERGED = 'MEMBER_ACCOUNT_MERGED';

/** 409: the account is closed by a merge; the money belongs on the kept account. */
export function mergedAccountRefusal(): ConflictException {
  return new ConflictException({
    code: MEMBER_ACCOUNT_MERGED,
    message: MERGED_ACCOUNT_REFUSED_MESSAGE,
  });
}

/** True for any stored pointer: an id, or a malformed value (fails closed). */
export function hasMergePointer(
  row: { merged_into_user_id?: unknown } | null | undefined,
): boolean {
  const pointer = row?.merged_into_user_id;
  return pointer !== undefined && pointer !== null;
}

/**
 * After a lock with {@link NOT_MERGED} matched nothing: throws
 * {@link mergedAccountRefusal} when the member exists and holds a merge
 * pointer. Read in the lock's own transaction, so it sees the same snapshot
 * the lock filter did. Returns when there is no such member (or another
 * condition of the caller's filter refused it), so the caller answers as it
 * did before.
 */
export async function refuseIfMerged(
  userModel: Pick<Model<User>, 'findOne'>,
  userId: Types.ObjectId,
  // #4336 slice B2, privacy review L-P2: none for a write outside a
  // transaction (saving a payout method, filing a missing-order claim). A
  // read is not a lock: it narrows the window, the late sweep does not move
  // these rows.
  session?: ClientSession,
): Promise<void> {
  const current = (await userModel.findOne(
    { _id: userId },
    { _id: 1, merged_into_user_id: 1 },
    session ? { session, lean: true } : { lean: true },
  )) as { merged_into_user_id?: unknown } | null;
  if (hasMergePointer(current)) throw mergedAccountRefusal();
}
