import type { Types } from 'mongoose';

/** One bank connection's Salt Edge customer reference, as stored. */
export type SpendSaltEdgeCustomerRef = {
  _id: Types.ObjectId;
  /** Unconverted: a missing field stays missing, and any stored value comes back as it is. */
  saltedge_customer_id?: unknown;
};

/**
 * The GoGoSpend rows account erasure reads and removes (#6404 Part 7).
 *
 * Every method matches the member by their ObjectId only: a row that stores
 * the id as text is not read, changed or deleted. Nothing here promises an
 * order of rows or runs in a transaction, and each call commits on its own.
 * A store that is down rejects with its own error, never an empty answer or
 * a resolved call. Nothing here mints, credits or debits.
 */
export abstract class SpendDataErasurePort {
  /**
   * The member's bank connections, each with only its id and Salt Edge
   * customer id, in no promised order. No row is filtered out and no value
   * is trimmed or converted: the caller decides which ids to revoke.
   */
  abstract findSaltEdgeCustomerRefs(
    userId: Types.ObjectId,
  ): Promise<SpendSaltEdgeCustomerRef[]>;

  /**
   * Marks the member's queued and running import jobs failed with
   * `ACCOUNT_DELETED` at `finishedAt`, and removes their uploaded payload.
   * Finished jobs and other members' jobs are left as they are.
   */
  abstract failInFlightImportJobs(
    userId: Types.ObjectId,
    finishedAt: Date,
  ): Promise<void>;

  /**
   * Deletes the member's rows from all five Spend collections: import jobs,
   * transactions, wallets, categories and bank connections. If one delete
   * fails the call rejects with that error; what the other collections then
   * hold is not promised, and a later call finishes the erasure.
   */
  abstract deleteAllForMember(userId: Types.ObjectId): Promise<void>;
}
