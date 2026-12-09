import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import type { MergedListRow } from 'src/user/merged-account';

/**
 * The member fields `AdminMemberErasureService` reads to judge geo-scope,
 * current deletion/anonymization state, and merged-account followers.
 */
export type ErasureStateRow = {
  _id: Types.ObjectId;
  market?: unknown;
  deletion_requested_at?: Date | null;
  deletion_scheduled_for?: Date | null;
  anonymized_at?: Date | null;
  merged_into_user_id?: unknown;
  merged_account_ids?: unknown;
  deletion_follows_user_id?: unknown;
};

/** Deletion timestamps stamped onto a member and its merged followers. */
export type AccountDeletionStampUpdate = {
  deletion_requested_at: Date;
  deletion_scheduled_for: Date;
};

/**
 * #6405: data access for `AdminMemberErasureService` (`POST /withdraw/delete-user-data`).
 *
 * Reads are lean and return plain rows; transactional writes run through
 * `TransactionToken` and propagate `DuplicateKeyError` if a unique constraint
 * fails inside a transaction.
 */
export abstract class AdminMemberErasurePort {
  /**
   * Loads the erasure state fields for `userId`, lean, or null when missing.
   */
  abstract findMemberErasureState(
    userId: Types.ObjectId,
  ): Promise<ErasureStateRow | null>;

  /**
   * Loads `MERGED_LIST_PROJECTION` rows for the given `_id` list, lean.
   */
  abstract findMergedListRows(
    ids: readonly Types.ObjectId[],
  ): Promise<MergedListRow[]>;

  /**
   * Stamps `update` on `userId` inside `tx`, guarded by
   * `accountDeletionRequestFilter(userId)`. Returns true when matched/updated,
   * false when a concurrent deletion request already stamped it.
   */
  abstract stampDeletionRequest(
    tx: TransactionToken,
    userId: Types.ObjectId,
    update: AccountDeletionStampUpdate,
  ): Promise<boolean>;

  /**
   * Stamps `update` plus `deletion_follows_user_id: keeperId` on live
   * un-scheduled follower accounts listed in `followerIds` inside `tx`.
   */
  abstract stampFollowerDeletions(
    tx: TransactionToken,
    keeperId: Types.ObjectId,
    followerIds: readonly string[],
    update: AccountDeletionStampUpdate,
  ): Promise<void>;

  /**
   * Clears `deletion_follows_user_id` on `userId` inside `tx` while
   * `anonymized_at` is null and `deletion_follows_user_id` equals
   * `followsUserId`. Returns true when matched/updated, false otherwise.
   */
  abstract clearDeletionFollows(
    tx: TransactionToken,
    userId: Types.ObjectId,
    followsUserId: Types.ObjectId,
  ): Promise<boolean>;
}
