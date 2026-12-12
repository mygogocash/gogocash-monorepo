import type { ClientSession, Types } from 'mongoose';

import type { AdminV2MemberMergeMoved } from '@gogocash/contracts';

import type { InviterRow } from 'src/user/referral-chain';
import { MEMBER_MERGE_MOVE_FIELDS } from './member-merge-collection-inventory';
import {
  MEMBER_MERGE_RECORD_MOVERS,
  type MemberMergeAfterCommitModels,
  type MemberMergeLatePass,
  type MemberMergeMoverModels,
  type MemberMergeTrail,
} from './member-merge-record-movers';

/** What a mover gets: the open transaction and the two locked accounts. */
export type MemberMergeMoveContext = Readonly<{
  session: ClientSession;
  keptId: Types.ObjectId;
  closedId: Types.ObjectId;
  mergeId: string;
  now: Date;
  /** The collections the slice B2 movers write; absent in frame-only specs. */
  models?: MemberMergeMoverModels;
  /**
   * One hop of the referral loop check, read through
   * `MemberMergeWritePort.inviterRowIn` in the merge's own run (#9101), so
   * the walk sees the run's writes on either store. Absent in frame-only
   * specs.
   */
  inviterRow?: (memberId: Types.ObjectId) => Promise<InviterRow | null>;
  /**
   * What each mover moved and left, for the merge record and the activity
   * entry, not the 201 answer (#4336 slice B2 review L3, privacy review
   * M-P1). Fresh on every attempt of the transaction.
   */
  trail?: MemberMergeTrail;
}>;

/** What `afterCommit` gets: the committed pair, and no transaction. */
export type MemberMergeAfterCommitContext = Readonly<{
  keptId: Types.ObjectId;
  closedId: Types.ObjectId;
  mergeId: string;
  models?: MemberMergeAfterCommitModels;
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
  /**
   * Optional: runs after the merge committed, again when the same
   * `mergeId` is replayed, and from the scheduled late sweep while the
   * record's `late_sweep_due` is set, outside any transaction. For rows a
   * writer that takes no member lock added to the closed account while the
   * merge ran. Must be safe to run any number of times; after the commit a
   * failure is logged, never answered (the merge itself is done). Returns
   * how many rows it found to move (a pass that finds none is clean) and the
   * ids of the rows it moved, which the caller appends to the merge record
   * and a Platform activity entry.
   */
  afterCommit?(
    context: MemberMergeAfterCommitContext,
  ): Promise<MemberMergeLatePass>;
}

/**
 * The movers, run in this order. Slice B2 adds the movers for the
 * inventory's `move:B2` rows (`member-merge-record-movers.ts`). The
 * slice C rows have one for push devices only (`remove:C`: deleted at the
 * merge, like sign-out): GoGoPass memberships and pilot slots, consent and
 * account-link rows, and sign-in identities wait on founder decisions
 * (#4336), so the write frame still refuses to run at all (see
 * `memberMergeFieldsWithoutMover`).
 */
export const MEMBER_MERGE_MOVERS: readonly MemberMergeMover[] =
  MEMBER_MERGE_RECORD_MOVERS;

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
