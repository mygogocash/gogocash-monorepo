import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { gogopassBillingMemberRowsFilter } from 'src/customer-billing/gogopass-billing-ledger.contract';
import { GoGoPassBillingEvent } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { GoGoPassEnrollmentPermit } from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';

/**
 * Handles GoGoPass membership and permit anonymization during account erasure.
 *
 * Scope note (#2292): This service manages subscription entitlements and permits
 * for RevenueCat. Cross-collection anonymization (including PDPA consent ACCOUNT_LINK
 * detachment via `PdpaConsentService`, payout methods via `WithdrawMethodModel`, and
 * export files via `PdpaExportRetentionService`) is orchestrated directly by
 * `UserService.purgeDueAccountDeletions`.
 *
 * GoGoPass billing ledger rows (#4069) keep their billing facts and lose the
 * member link and the former RevenueCat id.
 */
@Injectable()
export class GoGoPassAccountLifecycleService {
  constructor(
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(GoGoPassEnrollmentPermit.name)
    private readonly permitModel: Model<GoGoPassEnrollmentPermit>,
    @InjectModel(GoGoPassBillingEvent.name)
    private readonly billingLedgerModel: Model<GoGoPassBillingEvent>,
  ) {}

  /**
   * `revenueCatAppUserId` is the member's RevenueCat id as it stands before
   * the user's own id is cleared. Ledger rows that carry it are unlinked even
   * when no member link was ever written for them.
   */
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
          reconciliation_history: mongoose.trusted({
            $each: [{ action: 'released_on_account_purge', at: now }],
            $slice: -20,
          }),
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
    // #4069: billing rows stay as records; the member link and the RevenueCat
    // id they carry go, whether or not a member link was ever written for them.
    // Member reads select with the same filter, return nothing once the
    // account is anonymized and drop rows linked to another account
    // (GoGoPassBillingMemberDataService). So no read shows a row this leaves
    // behind, nor one a webhook links after it while a cancelled deletion
    // races the purge.
    await this.billingLedgerModel.updateMany(
      gogopassBillingMemberRowsFilter(userId, revenueCatAppUserId),
      { $unset: { app_user_id: '', user_id: '' } },
    );
  }
}
