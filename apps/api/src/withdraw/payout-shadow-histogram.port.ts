import type {
  PayoutIdentifierField,
  PayoutIdentifierReason,
} from '@gogocash/contracts';

/**
 * One day's count of one shadow rejection (#2065): the row's id
 * (`shadowRejectionKey`) and the fields stored when the row is created. It
 * never holds the rejected identifier itself.
 */
export type PayoutShadowRejectionDay = Readonly<{
  _id: string;
  day: string;
  dto: string;
  field: PayoutIdentifierField;
  reason: PayoutIdentifierReason;
}>;

/**
 * #6405 Part 8: the durable payout shadow histogram's storage, which
 * `MongoPayoutShadowHistogramStore` reaches through this port.
 * `MongoPayoutShadowHistogramAdapter` is the only file that holds its
 * collection. The allowlist, the day, the row id and the expiry time are the
 * caller's; this port only stores them. A store failure rejects.
 */
export abstract class PayoutShadowHistogramStorePort {
  /**
   * Adds one to the count of the row with `row._id`. When there is no such
   * row it creates one with count 1 and `row`'s day, dto, field and reason;
   * a row already stored keeps the day, dto, field and reason it was created
   * with. Every call sets `updatedAt` to `at` and `expiresAt` to `expiresAt`.
   * Two calls at once for the same id both count. The write is given 2
   * seconds of server time.
   */
  abstract countRejection(
    row: PayoutShadowRejectionDay,
    at: Date,
    expiresAt: Date,
  ): Promise<void>;

  /**
   * Builds, in this order, the index that forgets a row at its `expiresAt`,
   * then the index on day, field and reason. Building an index that is
   * already there succeeds. The first failure rejects and the rest is not
   * tried.
   */
  abstract ensureIndexes(): Promise<void>;
}
