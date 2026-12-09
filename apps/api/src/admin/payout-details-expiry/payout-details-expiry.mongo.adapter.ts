import { Injectable, type Provider } from '@nestjs/common';
import {
  getConnectionToken,
  getModelToken,
  InjectConnection,
  InjectModel,
} from '@nestjs/mongoose';
import { Connection, Model, Types, type ClientSession } from 'mongoose';
import type { Pool } from 'pg';

import { currentWriteFence } from 'src/common/scheduler-lock/scheduler-fence';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  liveCompanionMongoFilter,
  type DualPayoutCompanionRow,
} from 'src/withdraw/withdraw-dual-payout';
import { assertWithdrawalsEnabledForJob } from 'src/withdraw/withdraw-gate';
import { PAYOUT_DETAILS_EXPIRED_REJECTION_CODE } from 'src/withdraw/withdraw-rejection-code';
import {
  AWAITING_PAYOUT_DETAILS,
  canonicalWithdrawStatus,
  isReservedWithdrawStatus,
} from 'src/withdraw/withdraw-status';

import { AdminActivityService } from '../activity/admin-activity.service';
import { releaseWithdrawReservation } from '../withdraw-reservation-release';
import { payoutCorrectionClockUnset } from './payout-details-expiry';
import {
  type AccountFields,
  type ExpiryWrite,
  PayoutDetailsExpiryBlockedError,
  PayoutDetailsExpiryPort,
  type PayoutRow,
} from './payout-details-expiry.port';
import { PostgresPayoutDetailsExpiryAdapter } from './payout-details-expiry.postgres.adapter';

const DEFAULT_BATCH_LIMIT = 500;

/**
 * MongoDB adapter for {@link PayoutDetailsExpiryPort} (#3473).
 */
@Injectable()
export class MongoPayoutDetailsExpiryAdapter extends PayoutDetailsExpiryPort {
  constructor(
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(GoGoPassBenefitRedemption.name)
    private readonly goGoPassBenefitRedemptionModel: Model<GoGoPassBenefitRedemption>,
    @InjectModel(WithdrawFeeCouponRedemption.name)
    private readonly withdrawFeeCouponRedemptionModel: Model<WithdrawFeeCouponRedemption>,
    @InjectModel(WithdrawFeeCoupon.name)
    private readonly withdrawFeeCouponModel: Model<WithdrawFeeCoupon>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminActivity: AdminActivityService,
  ) {
    super();
  }

  async groupAwaitingByUser(
    filter: Record<string, unknown>,
  ): Promise<Array<{ _id: Types.ObjectId | null; requests: number }>> {
    return (await this.withdrawModel
      .aggregate([
        { $match: filter },
        { $group: { _id: '$user_id', requests: { $sum: 1 } } },
      ])
      .exec()) as Array<{ _id: Types.ObjectId | null; requests: number }>;
  }

  async findAwaitingRows(
    filter: Record<string, unknown>,
    sort: Record<string, 1 | -1>,
    limit = DEFAULT_BATCH_LIMIT,
  ): Promise<PayoutRow[]> {
    return (await this.withdrawModel
      .find(filter)
      .sort(sort)
      .limit(limit)
      .lean()
      .exec()) as unknown as PayoutRow[];
  }

  countAwaitingRows(filter: Record<string, unknown>): Promise<number> {
    return this.withdrawModel.countDocuments(filter).exec();
  }

  async findAccountsByIds(
    userIds: readonly Types.ObjectId[],
  ): Promise<AccountFields[]> {
    if (userIds.length === 0) return [];
    return (await this.userModel
      .find({ _id: { $in: [...userIds] } })
      .select({ email: 1, email_verified: 1 })
      .lean()
      .exec()) as unknown as AccountFields[];
  }

  async findLiveCompanions(parentIds: readonly Types.ObjectId[]): Promise<
    Array<{
      parent_withdraw_id?: Types.ObjectId | string;
      amount_total?: number;
    }>
  > {
    if (parentIds.length === 0) return [];
    return (await this.withdrawModel
      .find({
        parent_withdraw_id: { $in: [...parentIds] },
        mycashback_voided_at: null,
      })
      .lean()
      .exec()) as unknown as Array<{
      parent_withdraw_id?: Types.ObjectId | string;
      amount_total?: number;
    }>;
  }

  async compareAndSetStampDeadline(input: {
    id: Types.ObjectId;
    requestedAt: Date | null;
    expiresAt: Date;
  }): Promise<boolean> {
    const res = await this.withdrawModel
      .updateOne(
        {
          _id: input.id,
          status: AWAITING_PAYOUT_DETAILS,
          method: 'bank_transfer',
          payout_correction_expires_at: null,
          payout_correction_requested_at: input.requestedAt,
        },
        { $set: { payout_correction_expires_at: input.expiresAt } },
      )
      .exec();
    return res.matchedCount === 1;
  }

  async compareAndSetRestartDeadline(input: {
    id: Types.ObjectId;
    previousExpiresAt: Date;
    requestedAt: Date | null;
    restarted: Date;
  }): Promise<boolean> {
    const res = await this.withdrawModel
      .updateOne(
        {
          _id: input.id,
          status: AWAITING_PAYOUT_DETAILS,
          method: 'bank_transfer',
          payout_correction_expires_at: input.previousExpiresAt,
          payout_correction_noticed_at: null,
          payout_correction_requested_at: input.requestedAt,
        },
        { $set: { payout_correction_expires_at: input.restarted } },
      )
      .exec();
    return res.matchedCount === 1;
  }

  async recordDeadlineNoticeSent(input: {
    id: Types.ObjectId;
    expiresAt: Date;
    requestedAt: Date | null;
    noticedAt: Date;
  }): Promise<void> {
    await this.withdrawModel
      .updateOne(
        {
          _id: input.id,
          status: AWAITING_PAYOUT_DETAILS,
          method: 'bank_transfer',
          payout_correction_expires_at: input.expiresAt,
          payout_correction_requested_at: input.requestedAt,
        },
        { $set: { payout_correction_noticed_at: input.noticedAt } },
      )
      .exec();
  }

  async claimReminder(input: {
    id: Types.ObjectId;
    expiresAt: Date;
    requestedAt: Date | null;
    remindedAt: Date;
  }): Promise<boolean> {
    const res = await this.withdrawModel
      .updateOne(
        {
          _id: input.id,
          status: AWAITING_PAYOUT_DETAILS,
          method: 'bank_transfer',
          payout_correction_expires_at: input.expiresAt,
          payout_correction_noticed_at: { $ne: null },
          payout_correction_reminded_at: null,
          payout_correction_requested_at: input.requestedAt,
        },
        { $set: { payout_correction_reminded_at: input.remindedAt } },
      )
      .exec();
    return res.matchedCount === 1;
  }

  async clearHeldClock(input: {
    id: Types.ObjectId;
    expiresAt: Date | null;
    noticedAt: Date | null;
    requestedAt: Date | null;
  }): Promise<boolean> {
    const res = await this.withdrawModel
      .updateOne(
        {
          _id: input.id,
          status: AWAITING_PAYOUT_DETAILS,
          method: 'bank_transfer',
          payout_correction_expires_at: input.expiresAt,
          payout_correction_noticed_at: input.noticedAt,
          payout_correction_requested_at: input.requestedAt,
        },
        { $unset: payoutCorrectionClockUnset() },
      )
      .exec();
    return res.matchedCount === 1;
  }

  async clearRefusedNotice(input: {
    id: Types.ObjectId;
    expiresAt: Date | null;
    noticedAt: Date | null;
    requestedAt: Date | null;
  }): Promise<boolean> {
    const res = await this.withdrawModel
      .updateOne(
        {
          _id: input.id,
          status: AWAITING_PAYOUT_DETAILS,
          method: 'bank_transfer',
          payout_correction_expires_at: input.expiresAt,
          payout_correction_noticed_at: input.noticedAt,
          payout_correction_requested_at: input.requestedAt,
        },
        {
          $unset: {
            payout_correction_noticed_at: '',
            payout_correction_reminded_at: '',
          },
        },
      )
      .exec();
    return res.matchedCount === 1;
  }

  async readWithdrawPrimary(id: Types.ObjectId): Promise<PayoutRow | null> {
    return (await this.withdrawModel
      .findById(id)
      .read('primary')
      .lean()
      .exec()) as unknown as PayoutRow | null;
  }

  async expireOneInTransaction(input: {
    id: Types.ObjectId;
    requestedAt: Date | null;
    expiresAt: Date;
    actorId: string;
    rejectionReason: string;
    onFencePending: () => void;
    onFencePassed: () => void;
  }): Promise<ExpiryWrite> {
    let session: ClientSession | undefined;
    try {
      session = await this.connection.startSession();
      return await session.withTransaction(async (): Promise<ExpiryWrite> => {
        input.onFencePending();
        // #6358 Part 2: the first write, so a run that lost the scheduler lock
        // commits nothing. No fence outside the daily run, or with the switch off.
        await currentWriteFence()?.assertInSession(session!);
        input.onFencePassed();
        const ended = (await this.withdrawModel
          .findOneAndUpdate(
            {
              _id: input.id,
              status: AWAITING_PAYOUT_DETAILS,
              method: 'bank_transfer',
              payout_correction_requested_at: input.requestedAt,
              payout_correction_expires_at: input.expiresAt,
            },
            {
              $set: {
                status: 'rejected',
                rejection_code: PAYOUT_DETAILS_EXPIRED_REJECTION_CODE,
                rejection_reason: input.rejectionReason,
              },
            },
            { returnDocument: 'after', runValidators: true, session },
          )
          .exec()) as unknown as PayoutRow | null;
        // The member fixed it, an admin acted, or a re-ask moved the clock.
        if (!ended) return { kind: 'skipped' };

        const companions = (await this.withdrawModel
          .find(liveCompanionMongoFilter(input.id))
          .session(session!)
          .lean()
          .exec()) as unknown as DualPayoutCompanionRow[];
        // A MyCashback half still reserved in another state would stay
        // reserved after the parent is released. Refuse, rather than leave it.
        const reservedElsewhere = companions.some(
          (companion) =>
            isReservedWithdrawStatus(companion.status) &&
            canonicalWithdrawStatus(companion.status) !==
              AWAITING_PAYOUT_DETAILS,
        );
        if (reservedElsewhere) {
          throw new PayoutDetailsExpiryBlockedError('companion_reserved');
        }
        const awaitingCompanions = companions.filter(
          (companion) =>
            canonicalWithdrawStatus(companion.status) ===
            AWAITING_PAYOUT_DETAILS,
        ).length;
        let companionAmountTotal = 0;
        for (const companion of companions) {
          companionAmountTotal += Number(companion.amount_total) || 0;
        }

        const moved = await this.withdrawModel
          .updateMany(
            {
              parent_withdraw_id: input.id,
              mycashback_voided_at: null,
              status: AWAITING_PAYOUT_DETAILS,
            },
            {
              $set: {
                status: 'rejected',
                rejection_code: PAYOUT_DETAILS_EXPIRED_REJECTION_CODE,
              },
            },
            { session },
          )
          .exec();
        // Every awaiting half must move with the parent, or none does.
        if (Number(moved.matchedCount ?? 0) !== awaitingCompanions) {
          throw new PayoutDetailsExpiryBlockedError('companion_mismatch');
        }

        await releaseWithdrawReservation(
          {
            goGoPassBenefitRedemptionModel: this.goGoPassBenefitRedemptionModel,
            withdrawFeeCouponRedemptionModel:
              this.withdrawFeeCouponRedemptionModel,
            withdrawFeeCouponModel: this.withdrawFeeCouponModel,
            adminActivity: this.adminActivity,
          },
          {
            withdrawId: input.id,
            couponId: ended.coupon_id,
            previousStatus: AWAITING_PAYOUT_DETAILS,
            nextStatus: 'rejected',
            releaseLabel: 'payout details expiry',
            actor: {
              actor_type: 'system',
              actor_id: input.actorId,
            },
            session,
          },
        );

        await this.adminActivity.appendRequired(
          {
            actor_type: 'system',
            actor_id: input.actorId,
            action: 'withdraw.status_changed',
            entity_type: 'withdraw',
            entity_id: String(input.id),
            summary: `Withdraw status ${AWAITING_PAYOUT_DETAILS} → rejected: payout details not updated within 15 days`,
            metadata: {
              from: AWAITING_PAYOUT_DETAILS,
              to: 'rejected',
              rejection_code: PAYOUT_DETAILS_EXPIRED_REJECTION_CODE,
              requested_at: input.requestedAt,
              expires_at: input.expiresAt,
              companion_status_changes: awaitingCompanions,
            },
          },
          session,
        );

        // #6758: the brake, read again as the last step before the commit. A
        // brake set while this ending ran throws here and the driver aborts
        // the transaction, so nothing of it commits.
        assertWithdrawalsEnabledForJob();
        return { kind: 'expired', ended, companionAmountTotal };
      });
    } finally {
      await session?.endSession();
    }
  }
}

export const PAYOUT_DETAILS_EXPIRY_PORT_PROVIDER: Provider = {
  provide: PayoutDetailsExpiryPort,
  useFactory: (
    pool: Pool | null | undefined,
    withdrawModel: Model<Withdraw> | undefined,
    goGoPassBenefitRedemptionModel:
      Model<GoGoPassBenefitRedemption> | undefined,
    withdrawFeeCouponRedemptionModel:
      Model<WithdrawFeeCouponRedemption> | undefined,
    withdrawFeeCouponModel: Model<WithdrawFeeCoupon> | undefined,
    userModel: Model<User> | undefined,
    connection: Connection | undefined,
    adminActivity: AdminActivityService | undefined,
  ): PayoutDetailsExpiryPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresPayoutDetailsExpiryAdapter(pool);
    }
    if (
      !withdrawModel ||
      !goGoPassBenefitRedemptionModel ||
      !withdrawFeeCouponRedemptionModel ||
      !withdrawFeeCouponModel ||
      !userModel ||
      !connection ||
      !adminActivity
    ) {
      throw new Error(
        'PayoutDetailsExpiry Mongoose models, connection, and AdminActivityService are required when DATA_STORE is mongo',
      );
    }
    return new MongoPayoutDetailsExpiryAdapter(
      withdrawModel,
      goGoPassBenefitRedemptionModel,
      withdrawFeeCouponRedemptionModel,
      withdrawFeeCouponModel,
      userModel,
      connection,
      adminActivity,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
    { token: getModelToken(GoGoPassBenefitRedemption.name), optional: true },
    { token: getModelToken(WithdrawFeeCouponRedemption.name), optional: true },
    { token: getModelToken(WithdrawFeeCoupon.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getConnectionToken(), optional: true },
    { token: AdminActivityService, optional: true },
  ],
};
