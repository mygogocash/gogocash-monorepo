import mongoose from 'mongoose';
import { ConflictException } from '@nestjs/common';
import type { ClientSession, Model, Types } from 'mongoose';

import type { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import type { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import type { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { isReleasedWithdrawStatus } from 'src/withdraw/withdraw-status';

import type { AdminActivityService } from './activity/admin-activity.service';
import { shouldRestoreWithdrawFeeCoupon } from './restore-withdraw-fee-coupon';

/**
 * Who a release is written as. An admin's reject keeps the admin's identity;
 * the payout-details expiry job writes `system` (#3473).
 */
export type ReservationReleaseActor =
  | { actor_type: 'admin'; actor_id: string; actor_label: string }
  | { actor_type: 'system'; actor_id: string; actor_label?: string };

export interface ReservationReleaseModels {
  readonly goGoPassBenefitRedemptionModel: Model<GoGoPassBenefitRedemption>;
  readonly withdrawFeeCouponRedemptionModel: Model<WithdrawFeeCouponRedemption>;
  readonly withdrawFeeCouponModel: Model<WithdrawFeeCoupon>;
  readonly adminActivity: AdminActivityService;
}

export interface ReservationReleaseInput {
  readonly withdrawId: Types.ObjectId;
  /** The row's fee coupon, as read in the caller's transaction. */
  readonly couponId: unknown;
  readonly previousStatus: string | undefined;
  readonly nextStatus: string;
  /** Words for the audit summaries, e.g. "withdraw reject". */
  readonly releaseLabel: string;
  readonly actor: ReservationReleaseActor;
  readonly session: ClientSession | undefined;
}

/**
 * Gives a withdrawal's reservation back: its GoGoPass slot and its fee coupon.
 *
 * The admin reject and return path and the payout-details expiry job both call
 * this, so the two cannot release differently. Both steps are claim-once: the
 * redemption is deleted in the same transaction that releases it, so a replay
 * finds nothing to restore.
 *
 * Runs inside the caller's transaction and throws when the coupon inventory
 * cannot be restored safely, which aborts that transaction. Writes no balance:
 * a released row leaves the reserved statuses, and every balance reader counts
 * it back into Available.
 *
 * The caller decides whether a status change happened. The GoGoPass step only
 * runs for a released next status; the coupon step runs only for a move into
 * rejected or returned from a status that held the reservation.
 */
export async function releaseWithdrawReservation(
  models: ReservationReleaseModels,
  input: ReservationReleaseInput,
): Promise<void> {
  const { withdrawId, session, actor } = input;
  const entityId = String(withdrawId);

  if (isReleasedWithdrawStatus(input.nextStatus)) {
    const redemption = await models.goGoPassBenefitRedemptionModel
      .findOneAndDelete({ withdraw_id: withdrawId }, { session })
      .exec();
    if (redemption) {
      await models.adminActivity.appendRequired(
        {
          ...actor,
          action: 'withdraw.gogopass_benefit.released',
          entity_type: 'withdraw',
          entity_id: entityId,
          summary: `Released GoGoPass benefit slot ${redemption.slot} after ${input.releaseLabel}`,
          metadata: {
            redemption_id: String(redemption._id),
            membership_id: String(redemption.membership_id),
            benefit_key: redemption.benefit_key,
            period_start: redemption.period_start,
            period_end: redemption.period_end,
            slot: redemption.slot,
            discount_amount: redemption.discount_amount,
            previous_status: input.previousStatus,
            next_status: input.nextStatus,
          },
        },
        session,
      );
    }
  }

  if (
    shouldRestoreWithdrawFeeCoupon({
      previousStatus: input.previousStatus,
      nextStatus: input.nextStatus,
      couponId: input.couponId,
    })
  ) {
    // findOneAndDelete is the idempotency claim: only the transaction that
    // actually consumes the redemption may restore one inventory unit.
    const redemption = await models.withdrawFeeCouponRedemptionModel
      .findOneAndDelete({ withdraw_id: withdrawId }, { session })
      .exec();
    if (redemption) {
      const inventory = await models.withdrawFeeCouponModel
        .updateOne(
          {
            _id: redemption.coupon_id,
            quantity_used: mongoose.trusted({ $gt: 0 }),
          },
          { $inc: { quantity_used: -1 } },
          { session },
        )
        .exec();
      if (inventory.modifiedCount !== 1) {
        throw new ConflictException(
          'Coupon inventory could not be restored safely.',
        );
      }
      await models.adminActivity.appendRequired(
        {
          ...actor,
          action: 'withdraw.fee_coupon.restored',
          entity_type: 'withdraw',
          entity_id: entityId,
          summary: `Restored fee coupon ${redemption.code_snapshot ?? ''} after ${input.releaseLabel}`,
          metadata: {
            coupon_id: String(redemption.coupon_id),
            code: redemption.code_snapshot,
            previous_status: input.previousStatus,
            next_status: input.nextStatus,
          },
        },
        session,
      );
    }
  }
}
