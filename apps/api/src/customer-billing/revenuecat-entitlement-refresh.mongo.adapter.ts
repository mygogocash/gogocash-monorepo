import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { Membership } from 'src/admin/membership/schemas/membership.schema';
import {
  RevenueCatEntitlementRefreshPort,
  type RefreshMembershipCandidate,
  type RefreshMembershipQuery,
  type RefreshPurchaseCandidate,
} from './revenuecat-entitlement-refresh.port';
import { GoGoPassEnrollmentPermit } from './schemas/gogopass-enrollment-permit.schema';

/**
 * #6404 Part 5: the MongoDB side of `RevenueCatEntitlementRefreshPort`, and
 * the only part of the hourly refresh that injects a model. Each read is the
 * one `RevenueCatEntitlementRefreshService` sent before the move, with the
 * same filter (keys in the same order), projection, sort and limit, `lean()`
 * and `exec()`: the stale RevenueCat memberships (the `Membership` schema
 * casts the tier id to an ObjectId) and the started purchases. Each method
 * builds its query and calls `exec()` before its first `await`, so the two
 * reads the refresh starts together still start together, in the same
 * order. Of each row the port answers the app user id the refresh read.
 * Nothing is caught: an error reaches the refresh as it came.
 */
@Injectable()
export class MongoRevenueCatEntitlementRefreshAdapter extends RevenueCatEntitlementRefreshPort {
  constructor(
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(GoGoPassEnrollmentPermit.name)
    private readonly enrollmentPermitModel: Model<GoGoPassEnrollmentPermit>,
  ) {
    super();
  }

  async findMembershipsDue(
    query: RefreshMembershipQuery,
  ): Promise<RefreshMembershipCandidate[]> {
    const rows = await this.membershipModel
      .find({
        $or: [
          { last_verified_at: { $exists: false } },
          { last_verified_at: null },
          { last_verified_at: { $lt: query.verifiedBefore } },
        ],
        provider_app_user_id: { $type: 'string', $ne: '' },
        provider_entitlement_id: query.entitlementId,
        provider_environment: query.environment,
        provider_product_id: { $in: [...query.productIds] },
        source: 'revenuecat',
        tier_id: query.tierId,
      })
      .select('provider_app_user_id')
      .sort({ last_verified_at: 1, _id: 1 })
      .limit(query.limit)
      .lean()
      .exec();
    return rows.map((row) => ({
      provider_app_user_id: row.provider_app_user_id as string,
    }));
  }

  async findPendingPurchases(
    limit: number,
  ): Promise<RefreshPurchaseCandidate[]> {
    const rows = await this.enrollmentPermitModel
      .find({
        app_user_id: { $type: 'string', $ne: '' },
        status: 'purchase_started',
      })
      .select('app_user_id')
      .sort({ purchase_started_at: 1, _id: 1 })
      .limit(limit)
      .lean()
      .exec();
    return rows.map((row) => ({ app_user_id: row.app_user_id as string }));
  }
}

/** The hourly refresh's port, on MongoDB, for `CustomerBillingModule`. */
export const REVENUECAT_ENTITLEMENT_REFRESH_PORT_PROVIDER: Provider = {
  provide: RevenueCatEntitlementRefreshPort,
  useClass: MongoRevenueCatEntitlementRefreshAdapter,
};
