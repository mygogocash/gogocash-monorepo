import type { ClientSession, Model } from 'mongoose';

import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import type { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import type { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';

import type {
  ReleasedFeeCouponRedemption,
  ReleasedGoGoPassRedemption,
  WithdrawReservationReleaseStore,
} from './withdraw-reservation-release';

export type { WithdrawReservationReleaseStore };

function resolveSession(
  session?: ClientSession,
  tx?: TransactionToken | null,
): ClientSession | undefined {
  return session ?? (tx ? mongoSessionOf(tx) : undefined);
}

export function createMongoWithdrawReservationReleaseStore(models: {
  readonly goGoPassBenefitRedemptionModel: Model<GoGoPassBenefitRedemption>;
  readonly withdrawFeeCouponRedemptionModel: Model<WithdrawFeeCouponRedemption>;
  readonly withdrawFeeCouponModel: Model<WithdrawFeeCoupon>;
}): WithdrawReservationReleaseStore {
  return {
    async deleteGoGoPassRedemption(withdrawId, session, tx) {
      return (await models.goGoPassBenefitRedemptionModel
        .findOneAndDelete(
          { withdraw_id: withdrawId },
          { session: resolveSession(session, tx) },
        )
        .exec()) as ReleasedGoGoPassRedemption | null;
    },
    async deleteWithdrawFeeCouponRedemption(withdrawId, session, tx) {
      return (await models.withdrawFeeCouponRedemptionModel
        .findOneAndDelete(
          { withdraw_id: withdrawId },
          { session: resolveSession(session, tx) },
        )
        .exec()) as ReleasedFeeCouponRedemption | null;
    },
    async decrementCouponQuantityUsed(couponId, session, tx) {
      const inventory = await models.withdrawFeeCouponModel
        .updateOne(
          {
            _id: couponId,
            quantity_used: { $gt: 0 },
          },
          { $inc: { quantity_used: -1 } },
          { session: resolveSession(session, tx) },
        )
        .exec();
      return inventory.modifiedCount;
    },
  };
}
