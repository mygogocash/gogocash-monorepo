import type { ClientSession, Model, Types } from 'mongoose';

import type { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import type { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import type { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';

export type ReleasedGoGoPassRedemption = {
  _id: unknown;
  membership_id: unknown;
  benefit_key: unknown;
  period_start: unknown;
  period_end: unknown;
  slot: unknown;
  discount_amount: unknown;
};

export type ReleasedFeeCouponRedemption = {
  coupon_id: unknown;
  code_snapshot?: unknown;
};

export interface WithdrawReservationReleaseStore {
  deleteGoGoPassRedemption(
    withdrawId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<ReleasedGoGoPassRedemption | null>;
  deleteWithdrawFeeCouponRedemption(
    withdrawId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<ReleasedFeeCouponRedemption | null>;
  decrementCouponQuantityUsed(
    couponId: unknown,
    session?: ClientSession,
  ): Promise<number>;
}

export function createMongoWithdrawReservationReleaseStore(models: {
  readonly goGoPassBenefitRedemptionModel: Model<GoGoPassBenefitRedemption>;
  readonly withdrawFeeCouponRedemptionModel: Model<WithdrawFeeCouponRedemption>;
  readonly withdrawFeeCouponModel: Model<WithdrawFeeCoupon>;
}): WithdrawReservationReleaseStore {
  return {
    async deleteGoGoPassRedemption(withdrawId, session) {
      return (await models.goGoPassBenefitRedemptionModel
        .findOneAndDelete({ withdraw_id: withdrawId }, { session })
        .exec()) as ReleasedGoGoPassRedemption | null;
    },
    async deleteWithdrawFeeCouponRedemption(withdrawId, session) {
      return (await models.withdrawFeeCouponRedemptionModel
        .findOneAndDelete({ withdraw_id: withdrawId }, { session })
        .exec()) as ReleasedFeeCouponRedemption | null;
    },
    async decrementCouponQuantityUsed(couponId, session) {
      const inventory = await models.withdrawFeeCouponModel
        .updateOne(
          {
            _id: couponId,
            quantity_used: { $gt: 0 },
          },
          { $inc: { quantity_used: -1 } },
          { session },
        )
        .exec();
      return inventory.modifiedCount;
    },
  };
}
