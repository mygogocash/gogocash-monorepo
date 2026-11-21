/**
 * CustomerBillingAccountPort: the data-access port of `CustomerBillingService`
 * (#6404 Part 1b). The service reads the store only through it, and
 * `MongoCustomerBillingAccountAdapter` is the MongoDB side; every adapter runs
 * `customer-billing.port.contract.ts`. Nothing here writes.
 *
 * Its one method is the member read the service sent before the move, at both
 * of its sites (the subscription status and the checkout and portal), call
 * for call. Members belong to `user`; the billing service reads them here as
 * it did before the move (#6402 question 2, option A).
 *
 * The method never logs. It never answers null for a store that is down: a
 * failed read rejects, and so does an id the store cannot read (the service
 * answers both with the same 401 it always gave).
 */

/** The member a billing call is for: only the fields the service reads. */
export type CustomerBillingAccountRow = {
  /**
   * The member's id as text: an id stored as an ObjectId as 24 lower-case hex
   * characters. Absent only when the stored row has no id.
   */
  _id?: string;
  /**
   * The stored email, exactly as stored: absent when the member has none,
   * null when it is stored as null, never trimmed or lower-cased here.
   */
  email?: string | null;
};

export abstract class CustomerBillingAccountPort {
  /**
   * The member whose id is `userId`, or null when no member has it. `userId`
   * is 24 hex characters in either case; any other text rejects, before the
   * store is asked. Another member's row is never answered.
   */
  abstract findAccount(
    userId: string,
  ): Promise<CustomerBillingAccountRow | null>;
}
