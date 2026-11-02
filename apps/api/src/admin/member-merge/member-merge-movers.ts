import type { ClientSession, Types } from 'mongoose';

import type { AdminV2MemberMergeMoved } from '@gogocash/contracts';

import { MEMBER_MERGE_MOVE_FIELDS } from './member-merge-collection-inventory';

/** What a mover gets: the open transaction and the two locked accounts. */
export type MemberMergeMoveContext = Readonly<{
  session: ClientSession;
  keptId: Types.ObjectId;
  closedId: Types.ObjectId;
  mergeId: string;
  now: Date;
}>;

/**
 * #4336 slice B1: the extension point slices B2 and C fill. A mover
 * re-points one collection's rows from the closed account to the kept one,
 * inside the merge's transaction, after every block was re-checked on the
 * locked rows. It writes only through `context.session` and throws to abort
 * the whole merge. It returns its part of the 201 answer's `moved` summary.
 */
export interface MemberMergeMover {
  /** The `move` rows of the collection inventory this mover re-points. */
  readonly fields: readonly string[];
  move(
    context: MemberMergeMoveContext,
  ): Promise<Partial<AdminV2MemberMergeMoved>>;
}

/**
 * The movers, run in this order. Empty in slice B1, so the write frame
 * refuses to run at all (see `memberMergeFieldsWithoutMover`).
 */
export const MEMBER_MERGE_MOVERS: readonly MemberMergeMover[] = [];

/**
 * The inventory's `move` fields no mover covers. The write frame refuses
 * (501) while this is not empty, before it reads or writes anything: the
 * merged-into pointer may be written only by a merge that moves everything
 * the inventory says moves. A merged account whose data did not move cannot
 * be made.
 */
export function memberMergeFieldsWithoutMover(
  movers: readonly MemberMergeMover[],
  required: readonly string[] = MEMBER_MERGE_MOVE_FIELDS,
): string[] {
  const covered = new Set(movers.flatMap((mover) => mover.fields));
  return required.filter((field) => !covered.has(field));
}

/** The `moved` summary before any mover adds to it. */
export function emptyMemberMergeMoved(): AdminV2MemberMergeMoved {
  return {
    walletBalance: 0,
    conversions: 0,
    friendsInvited: 0,
    withdrawals: 0,
    pendingWithdrawals: 0,
    questPoints: 0,
    payoutMethods: 0,
    gogopass: 'none',
    signInMethods: [],
  };
}
