import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { GoGoPassBillingEvent } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { GoGoPassEnrollmentPermit } from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';

/**
 * Handles GoGoPass membership, permit and billing-ledger anonymization during
 * account erasure.
 *
 * Scope note (#2292): This service manages subscription entitlements and permits
 * for RevenueCat. Cross-collection anonymization (including PDPA consent ACCOUNT_LINK
 * detachment via `PdpaConsentService`, payout methods via `WithdrawMethodModel`, and
 * export files via `PdpaExportRetentionService`) is orchestrated directly by
 * `UserService.purgeDueAccountDeletions`.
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

  async prepareAnonymization(userId: Types.ObjectId, now: Date): Promise<void> {
    // Read the RevenueCat link before the membership update below unsets it:
    // ledger rows written before the member could be matched carry only it.
    const membership = (await this.membershipModel
      .findOne({ source: 'revenuecat', user_id: userId })
      .select('provider_app_user_id')
      .lean()
      .exec()) as { provider_app_user_id?: unknown } | null;
    const appUserId =
      typeof membership?.provider_app_user_id === 'string' &&
      membership.provider_app_user_id
        ? membership.provider_app_user_id
        : null;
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
    // Brief §7: billing rows are accounting records and are kept, but the
    // member link is dropped so the ledger is pseudonymous after erasure.
    await this.billingLedgerModel.updateMany(
      {
        $or: [
          { user_id: userId },
          ...(appUserId ? [{ app_user_id: appUserId }] : []),
        ],
      },
      { $unset: { app_user_id: '', user_id: '' } },
    );
  }
}
