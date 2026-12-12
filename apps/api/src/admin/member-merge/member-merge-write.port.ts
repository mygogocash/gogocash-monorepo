import type {
  AdminV2MemberMergeMoved,
  AdminV2MemberMergeResponse,
  AdminV2MemberMergeStoredPicture,
} from '@gogocash/contracts';

import type { TransactionToken } from 'src/data-access/transaction.port';
import type { InviterRow } from 'src/user/referral-chain';
import type {
  MemberMergeMembershipRow,
  MemberMergeUserRow,
} from './member-merge-facts';
import type { MemberMergeWithdrawalStatusRow } from './member-merge.port';
import type { MemberMerge } from './schemas/member-merge.schema';

/**
 * MemberMergeWritePort: the data access of the merge write
 * (`member-merge-write.ts`, `POST /admin/member-merges`), #6405 Part 5, PR B.
 * `MongoMemberMergeWriteAdapter` is the MongoDB side, and every adapter runs
 * `member-merge-write.port.contract.ts`. It sits beside `MemberMergePort`
 * (the compare sheet's reads). Since Part 6b the write runs on it and on
 * `TransactionPort`.
 *
 * The transaction is `TransactionPort.run`'s. Each method that takes a
 * `TransactionToken` reads or writes inside that run, so its writes commit
 * or roll back with it and its reads see the run's own writes. The other
 * three methods read or build outside any transaction.
 *
 * Ids: every member id handed in is 24 hex characters in lower case, as the
 * write makes them; the adapter stores and matches ObjectIds. A record id is
 * the hex text `claimRecord` answered.
 *
 * A store failure rejects: no method answers null, an empty list or a
 * named result for a database that is down, and no method logs. No read
 * here carries a time limit: the write sent none.
 *
 * Two refusals end the run, as the database aborts it, and must reach
 * `run` unchanged (the port's rules for `fn`):
 * - a merge id another merge already committed: `claimRecord` throws
 *   `DuplicateKeyError` (`src/data-access/duplicate-key.error.ts`), and
 *   `run` rejects with it after one attempt. The caller catches it outside
 *   `run` and reads the stored record (the replay).
 * - a row another open transaction is writing: `claimRecord` (the same
 *   merge id) and `lockMember` (the same member) throw
 *   `MemberMergeBusyError`, and `run` rejects with it after one attempt,
 *   not retried. The request may pass once the other transaction ends.
 */

/** A merge record as stored, with its `_id`. */
export type MemberMergeRecordRow = MemberMerge & { _id: unknown };

/** A stored member's `_id` and `market`, for the replay's scope check. */
export type MemberMergeScopeRow = { _id: unknown; market?: unknown };

/** The `running` record `claimRecord` inserts. */
export type MemberMergeClaim = {
  mergeId: string;
  keptId: string;
  closedId: string;
  mergedById: string;
  mergedByLabel: string;
  reason: string;
  pictures: AdminV2MemberMergeStoredPicture[];
  startedAt: Date;
  /** The zero summary the claim stores until the record is finished. */
  moved: AdminV2MemberMergeMoved;
};

/** What `finishRecord` stores with `status: done`. */
export type MemberMergeFinish = {
  mergedAt: Date;
  moved: AdminV2MemberMergeMoved;
  result: Omit<AdminV2MemberMergeResponse, 'duplicate'>;
  audit: NonNullable<MemberMerge['audit']>;
  movedIds: Record<string, string[]>;
  /** Only the collections a mover removed rows from (`MemberMergeTrail.removedIds`). */
  removedIds: Partial<Record<string, string[]>>;
  movedIdsTruncated: string[];
};

/**
 * Another open transaction is writing the row a write inside the run needs:
 * the merge record with the same id (`merge_record`), or the member's row
 * (`member`). The transaction is over.
 */
export class MemberMergeBusyError extends Error {
  constructor(readonly on: 'merge_record' | 'member') {
    super(`another transaction is writing the ${on.replace('_', ' ')}`);
    this.name = 'MemberMergeBusyError';
  }
}

export abstract class MemberMergeWritePort {
  /** Builds the merge records' indexes, the unique `merge_id` one among them, where missing. */
  abstract ensureRecordIndexes(): Promise<void>;

  /** The committed record under `mergeId`, or null when there is none. */
  abstract findRecord(mergeId: string): Promise<MemberMergeRecordRow | null>;

  /** `_id` and `market` of each stored member of the two, in no promised order. */
  abstract replayScopeRows(
    keptId: string,
    closedId: string,
  ): Promise<MemberMergeScopeRow[]>;

  /**
   * Inserts the `running` record and answers its id. `DuplicateKeyError` for
   * a committed record with this merge id, `MemberMergeBusyError`
   * (`merge_record`) while another open transaction holds it.
   */
  abstract claimRecord(
    tx: TransactionToken,
    claim: MemberMergeClaim,
  ): Promise<string>;

  /**
   * Adds 1 to the member's `withdraw_lock_seq` and
   * `quest_task_award_lock_seq` (the per-member lock) and answers the row as
   * it is after, with the fields the write's re-check reads; null when no
   * member has that id. The merge pointer comes back as stored, so one that
   * is not an id refuses the merge instead of reading as "not merged"
   * (#9101). `MemberMergeBusyError` (`member`) while another open
   * transaction is writing the row.
   */
  abstract lockMember(
    tx: TransactionToken,
    memberId: string,
  ): Promise<MemberMergeUserRow | null>;

  /** The status of each of the member's withdrawals, under either id form, in no promised order. */
  abstract withdrawalStatusesIn(
    tx: TransactionToken,
    memberId: string,
  ): Promise<MemberMergeWithdrawalStatusRow[]>;

  /**
   * At most 10 of the member's membership rows, with the fields the
   * membership rules read (`MEMBER_MERGE_MEMBERSHIP_PROJECTION`, no `_id`).
   */
  abstract membershipsIn(
    tx: TransactionToken,
    memberId: string,
  ): Promise<MemberMergeMembershipRow[]>;

  /** The kept account's `_id`, `username`, `anonymized_at` and `market`, or null. */
  abstract keptNameRowIn(
    tx: TransactionToken,
    keptId: string,
  ): Promise<MemberMergeUserRow | null>;

  /**
   * One hop of the referral loop check (#9101): the member's `_id`,
   * `referred_by` and merge pointer, or null for no member. The pointer
   * comes back as stored, so a link the walk cannot follow refuses instead
   * of reading as "not merged". Read in the run, so the walk sees every
   * write the merge made before it.
   */
  abstract inviterRowIn(
    tx: TransactionToken,
    memberId: string,
  ): Promise<InviterRow | null>;

  /**
   * Points the closed account at the kept one and ends its sessions
   * (`session_version` up by 1, `sessions_revoked_at` set to `now`), only
   * where it stores no pointer; a value that is not an id is a pointer too
   * (#9101). `'stale'` when no closed account without a pointer has that id.
   */
  abstract pointClosedAtKept(
    tx: TransactionToken,
    keptId: string,
    closedId: string,
    now: Date,
  ): Promise<'pointed' | 'stale'>;

  /** Adds the closed id to the kept account's `merged_account_ids`, once. `'missing'` when no account has the kept id. */
  abstract listClosedOnKept(
    tx: TransactionToken,
    keptId: string,
    closedId: string,
  ): Promise<'listed' | 'missing'>;

  /**
   * Stores the record as `done`, with `late_sweep_due` set, only while it is
   * `running`. `'stale'` when no `running` record has that id.
   */
  abstract finishRecord(
    tx: TransactionToken,
    recordId: string,
    finish: MemberMergeFinish,
  ): Promise<'done' | 'stale'>;
}
