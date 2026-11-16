import type { Types } from 'mongoose';

/**
 * The GoGoPass rows account erasure unlinks (#6399 Part 6).
 *
 * One call runs the five updates in today's order: the RevenueCat
 * membership, reserved permits, purchase-started permits, activated
 * permits, then billing rows. The first failure throws and the later
 * updates do not run. Nothing is returned: callers do not read these rows
 * back. A down database throws; it does not report success.
 *
 * This does not mint, credit, or debit. It expires the entitlement and
 * removes the member link from billing facts.
 */
export abstract class GoGoPassAccountLifecyclePort {
  /**
   * `revenueCatAppUserId` is the member's RevenueCat id before the account
   * write clears it. A blank or missing id adds no `app_user_id` clause.
   */
  abstract prepareAnonymization(
    userId: Types.ObjectId,
    now: Date,
    revenueCatAppUserId?: string,
  ): Promise<void>;
}
