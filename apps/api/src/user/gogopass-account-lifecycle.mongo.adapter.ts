import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { gogopassBillingMemberRowsFilter } from 'src/customer-billing/gogopass-billing-ledger.contract';
import { GoGoPassBillingEvent } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { GoGoPassEnrollmentPermit } from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';

import { GoGoPassAccountLifecyclePort } from './gogopass-account-lifecycle.port';

/**
 * `GoGoPassAccountLifecyclePort` on MongoDB (#6399 Part 6).
 *
 * The five updates are the ones GoGoPassAccountLifecycleService sent
 * before the move, in the same order, with the same filters and updates.
 * None of them is caught here: a failure still skips the rest.
 */
@Injectable()
export class MongoGoGoPassAccountLifecycleAdapter extends GoGoPassAccountLifecyclePort {
  constructor(
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(GoGoPassEnrollmentPermit.name)
    private readonly permitModel: Model<GoGoPassEnrollmentPermit>,
    @InjectModel(GoGoPassBillingEvent.name)
    private readonly billingLedgerModel: Model<GoGoPassBillingEvent>,
  ) {
    super();
  }

  async prepareAnonymization(
    userId: Types.ObjectId,
    now: Date,
    revenueCatAppUserId?: string,
  ): Promise<void> {
    await this.membershipModel.updateOne(
      { source: 'revenuecat', user_id: userId },
      {
        $min: { benefits_terminated_at: now, end_date: now },
        $set: {
          last_verified_at: now,
          provider_status: 'account_deleted',
          status: 'expired',
          will_renew: false,
        },
        $unset: {
          provider_app_user_id: '',
          provider_management_url: '',
        },
      },
    );
    await this.permitModel.updateMany(
      { status: 'reserved', user_id: userId },
      {
        $set: { status: 'available' },
        $unset: {
          activated_at: '',
          app_user_id: '',
          reservation_attempt_id: '',
          reserved_until: '',
          user_id: '',
        },
      },
    );
    await this.permitModel.updateMany(
      { status: 'purchase_started', user_id: userId },
      {
        $push: {
          reconciliation_history: {
            $each: [{ action: 'released_on_account_purge', at: now }],
            $slice: -20,
          },
        },
        $set: { status: 'available' },
        $unset: {
          activated_at: '',
          app_user_id: '',
          last_provider_inactive_at: '',
          last_provider_status: '',
          provider_inactive_observations: '',
          purchase_started_at: '',
          reservation_attempt_id: '',
          reserved_until: '',
          user_id: '',
        },
      },
    );
    await this.permitModel.updateMany(
      { status: 'activated', user_id: userId },
      {
        $unset: {
          app_user_id: '',
          reservation_attempt_id: '',
          reserved_until: '',
          user_id: '',
        },
      },
    );
    await this.billingLedgerModel.updateMany(
      gogopassBillingMemberRowsFilter(userId, revenueCatAppUserId),
      { $unset: { app_user_id: '', user_id: '' } },
    );
  }
}

/** The erasure port, on MongoDB, for UserModule's providers. */
export const GOGOPASS_ACCOUNT_LIFECYCLE_PORT_PROVIDER: Provider = {
  provide: GoGoPassAccountLifecyclePort,
  useClass: MongoGoGoPassAccountLifecycleAdapter,
};
