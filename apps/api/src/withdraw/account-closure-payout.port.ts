import type { Types } from 'mongoose';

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
 * #6405 Part 20a: the reads of the account-closure payout plan
 * (`AccountClosurePayoutService.plan`, which the deletion's filing and
 * `GET /withdraw/account-closure-payout` run). Read only; nothing here
 * writes. Every read is lean, so a stored value keeps its stored type, and a
 * store error rejects (never an empty answer). The cancel, its transaction
 * and the daily sweep's read stay in account-closure-payout-cancel.ts until
 * Part 20b.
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
   * The `_id` of the member's closure payout (`user_id` the ObjectId
   * `ownerId`, `idempotency_key` exactly `idempotencyKey`), whatever its
   * status, or null when none was filed. Only `_id` is answered.
   */
  abstract filedClosurePayout(
    ownerId: Types.ObjectId,
    idempotencyKey: string,
  ): Promise<{ _id: unknown } | null>;

  /**
   * Every withdrawal method saved under `ownerId` (`user_id` the ObjectId),
   * whole and as stored, in the store's order (no sort). No method answers an
   * empty list.
   */
  abstract savedMethods(
    ownerId: Types.ObjectId,
  ): Promise<AccountClosureSavedMethod[]>;
}
