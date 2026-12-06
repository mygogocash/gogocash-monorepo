import type { RevenueCatEnvironment } from './revenuecat.types';

/**
 * RevenueCatEntitlementRefreshPort: the data-access port of
 * `RevenueCatEntitlementRefreshService`, the hourly RevenueCat entitlement
 * refresh (#6404 Part 5). The refresh reads the store only through it, and
 * `MongoRevenueCatEntitlementRefreshAdapter` is the MongoDB side; every
 * adapter runs `revenuecat-entitlement-refresh.port.contract.ts`.
 *
 * Each method is one of the refresh's two reads before the move, call for
 * call. Memberships belong to `admin/membership`; the refresh reads them
 * here as it did before the move (#6402 question 2, option A). Each answer
 * carries only the RevenueCat app user id, as stored: text that is not
 * empty, and not trimmed. (MongoDB's `$type: 'string'` also matches an
 * array holding text; the schemas cast every write to text, so no writer
 * stores one, and the move keeps main's filter.) The refresh starts both
 * reads together, and what it does with their answers (the overlap guard,
 * the trimming, the deduplication, the purchase-first task budget and every
 * call to RevenueCat) stays in the service.
 *
 * No method logs, and neither answers an empty list for a store that is
 * down: any failure rejects with the store's own error, unchanged.
 */

/** A membership due for a refresh: its RevenueCat app user id, as stored. */
export type RefreshMembershipCandidate = { provider_app_user_id: string };

/** A started purchase: its RevenueCat app user id, as stored. */
export type RefreshPurchaseCandidate = { app_user_id: string };

/** Which memberships are due, and how many to read at most. */
export type RefreshMembershipQuery = {
  /** A membership last verified before this instant is due. */
  verifiedBefore: Date;
  entitlementId: string;
  environment: RevenueCatEnvironment;
  productIds: readonly string[];
  /** The GoGoPass tier, as 24 hex characters. */
  tierId: string;
  limit: number;
};

export abstract class RevenueCatEntitlementRefreshPort {
  /**
   * At most `limit` memberships whose source is `revenuecat`, of the tier,
   * entitlement and environment asked for, on one of `productIds`, whose app
   * user id is non-empty text, and which were never verified (no
   * verification time stored, or null) or were last verified before
   * `verifiedBefore` (exclusive): the never verified first, then the oldest
   * verified, ties by the store's row id ascending.
   */
  abstract findMembershipsDue(
    query: RefreshMembershipQuery,
  ): Promise<RefreshMembershipCandidate[]>;

  /**
   * At most `limit` enrollment permits whose status is `purchase_started`
   * and whose app user id is non-empty text: those with no start time (none
   * stored, or null) first, then the earliest started, ties by the store's
   * row id ascending.
   */
  abstract findPendingPurchases(
    limit: number,
  ): Promise<RefreshPurchaseCandidate[]>;
}
