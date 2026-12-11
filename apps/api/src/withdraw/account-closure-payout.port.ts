import type { Types } from 'mongoose';
import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The four member fields the closure plan reads, lean: each as stored, or
 * absent when the record has none. The plan reads them as `unknown` on
 * purpose: a stored value keeps its stored type.
 */
export type AccountClosureMember = {
  _id?: unknown;
  market?: unknown;
  wallet_frozen?: unknown;
  anonymized_at?: unknown;
  deletion_requested_at?: unknown;
};

/** A saved withdrawal method, lean: every stored field as stored. */
export type AccountClosureSavedMethod = Readonly<Record<string, unknown>>;

/**
 * #3113 Call 4: a stored closure payout as the plan reads it, lean: `_id`,
 * `idempotency_key` and `status` as stored (each absent when not stored).
 */
export type AccountClosureFiledPayout = {
  _id: unknown;
  idempotency_key?: unknown;
  status?: unknown;
};

/**
 * #6405 Part 20b / #3113 Call 4: a closure payout as the reject reads it,
 * lean: `_id`, and `idempotency_key`, `status` and `coupon_id` as stored, each
 * absent when not stored.
 */
export type AccountClosurePayoutUnderReject = {
  _id: Types.ObjectId;
  idempotency_key?: unknown;
  status?: unknown;
  coupon_id?: unknown;
};

/** #6405 Part 20b: a live MyCashback half, lean: `_id` and `status` as stored. */
export type AccountClosurePayoutHalf = { _id: unknown; status?: unknown };

/**
 * #6405 Part 20a: the reads of the account-closure payout plan
 * (`AccountClosurePayoutService.plan`, which the deletion's filing and
 * `GET /withdraw/account-closure-payout` run). Read only; nothing here
 * writes. Every read is lean, so a stored value keeps its stored type, and a
 * store error rejects (never an empty answer).
 *
 * #6405 Part 20b: the cancel of a closure payout
 * (`account-closure-payout-cancel.ts`): the daily sweep's two reads, and the
 * reads and writes of the reject, each inside the reject's
 * `TransactionPort.run` (the `tx` token). Every method of the reject reads
 * and writes in that transaction only, so a write commits or aborts with
 * it, and a store error rejects and reaches `run` unchanged.
 */
export abstract class AccountClosurePayoutPort {
  /**
   * The member stored under `userId`, with only `_id`, `market`,
   * `wallet_frozen`, `anonymized_at` and `deletion_requested_at`, or null when
   * no member has that id.
   */
  abstract closureMember(
    userId: Types.ObjectId,
  ): Promise<AccountClosureMember | null>;

  /**
   * #3113 Call 4: every closure payout filed for `ownerId` (`user_id` the
   * ObjectId `ownerId`, `idempotency_key` equal to `idempotencyKey` or
   * starting with `${idempotencyKey}:`), whatever its status, with `_id`,
   * `idempotency_key` and `status` as stored. When all matched parents are
   * released (`rejected` or `returned`), also appends any live
   * (`mycashback_voided_at == null`) non-released companion half linked by
   * `parent_withdraw_id` so re-filing fails closed. Empty list when none was
   * filed.
   */
  abstract filedClosurePayouts(
    ownerId: Types.ObjectId,
    idempotencyKey: string,
  ): Promise<AccountClosureFiledPayout[]>;

  /**
   * Every withdrawal method saved under `ownerId` (`user_id` the ObjectId),
   * whole and as stored, in the store's order (no sort). No method answers an
   * empty list.
   */
  abstract savedMethods(
    ownerId: Types.ObjectId,
  ): Promise<AccountClosureSavedMethod[]>;

  /**
   * #6405 Part 20b / #3113 Call 4, the daily sweep: every distinct `user_id`
   * stored on a withdrawal whose `idempotency_key` is `idempotencyKey` or
   * starts with `${idempotencyKey}:` and whose `status` is exactly one of
   * `statuses` (no case folding), each as stored (an ObjectId, or any other
   * stored type), in the store's order. Outside any transaction. None answers
   * an empty list.
   */
  abstract closurePayoutOwnersInStatuses(
    idempotencyKey: string,
    statuses: readonly string[],
  ): Promise<unknown[]>;

  /**
   * #6405 Part 20b, the daily sweep: the `_id` of every member in
   * `memberIds` whose `deletion_requested_at` and `anonymized_at` are both
   * null or absent, with only `_id`, in the store's order. Outside any
   * transaction. None answers an empty list.
   */
  abstract membersWithNoDeletion(
    memberIds: readonly Types.ObjectId[],
  ): Promise<Array<{ _id: unknown }>>;

  /**
   * #6405 Part 20b: the scheduler write fence of the running job
   * (`currentWriteFence()`), asserted inside `tx` as its first write. Writes
   * nothing and answers at once when no fence is set (the member's own
   * cancel). A fence another process took over rejects with
   * `WriteFenceLostError`, so `run` aborts and nothing of it commits.
   */
  abstract assertWriteFence(tx: TransactionToken): Promise<void>;

  /**
   * #6405 Part 20b / #3113 Call 4: every closure payout of `ownerId`
   * (`user_id` the ObjectId `ownerId`, `idempotency_key` equal to
   * `idempotencyKey` or starting with `${idempotencyKey}:`), read inside `tx`,
   * with only `_id`, `idempotency_key`, `status` and `coupon_id`, each as
   * stored (absent when not stored). Empty list when none was filed.
   */
  abstract closurePayoutsInTransaction(
    tx: TransactionToken,
    ownerId: Types.ObjectId,
    idempotencyKey: string,
  ): Promise<AccountClosurePayoutUnderReject[]>;

  /**
   * #6405 Part 20b: the member lock. Adds 1 to `withdraw_lock_seq` of the
   * member `memberId` inside `tx`, only while its `deletion_requested_at`
   * and `anonymized_at` are both null or absent, stamps its `updatedAt`
   * with the clock (the schema's timestamps), and answers that member with
   * only `_id`; answers null and writes nothing when no such member is
   * stored.
   */
  abstract lockMemberWithNoDeletion(
    tx: TransactionToken,
    memberId: Types.ObjectId,
  ): Promise<{ _id: unknown } | null>;

  /**
   * #6405 Part 20b, a money write: sets `status: 'rejected'` and
   * `rejection_reason: reason` on the withdrawal `payoutId` inside `tx`, only
   * while its `status` is still exactly `storedStatus` (the value as read,
   * whatever its type), with the schema's validators, and stamps its
   * `updatedAt` with the clock (the schema's timestamps). True when it was
   * rejected; false, and nothing written, when no row has that `_id` in that
   * status.
   */
  abstract rejectClosurePayoutInStatus(
    tx: TransactionToken,
    payoutId: Types.ObjectId,
    storedStatus: unknown,
    reason: string,
  ): Promise<boolean>;

  /**
   * #6405 Part 20b: every live MyCashback half of the payout `payoutId`
   * (`parent_withdraw_id` the ObjectId, `mycashback_voided_at` null or
   * absent), read inside `tx`, with only `_id` and `status` as stored, in the
   * store's order. None answers an empty list.
   */
  abstract liveHalvesOf(
    tx: TransactionToken,
    payoutId: Types.ObjectId,
  ): Promise<AccountClosurePayoutHalf[]>;

  /**
   * #6405 Part 20b, a money write: sets `status: 'rejected'` on every live
   * MyCashback half of `payoutId` whose `status` is exactly `storedStatus`,
   * inside `tx`, stamps each one's `updatedAt` with the clock (the schema's
   * timestamps), and answers how many rows the filter matched (0 when none,
   * and nothing written).
   */
  abstract rejectLiveHalvesInStatus(
    tx: TransactionToken,
    payoutId: Types.ObjectId,
    storedStatus: unknown,
  ): Promise<number>;
}
