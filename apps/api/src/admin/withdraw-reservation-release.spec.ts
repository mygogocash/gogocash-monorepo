import { ConflictException } from '@nestjs/common';
import { Types, type ClientSession } from 'mongoose';

import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  releaseWithdrawReservation,
  type WithdrawReservationReleaseStore,
} from './withdraw-reservation-release';
import { createMongoWithdrawReservationReleaseStore } from './withdraw-reservation-release.mongo.adapter';

describe('releaseWithdrawReservation', () => {
  const withdrawId = new Types.ObjectId('64b000000000000000000101');
  const couponId = new Types.ObjectId('64b000000000000000000202');
  const actor = {
    actor_type: 'admin' as const,
    actor_id: 'admin-1',
    actor_label: 'Admin One',
  };

  function makeDeps() {
    const store: jest.Mocked<WithdrawReservationReleaseStore> = {
      deleteGoGoPassRedemption: jest.fn().mockResolvedValue({
        _id: new Types.ObjectId('64b000000000000000000303'),
        membership_id: new Types.ObjectId('64b000000000000000000404'),
        benefit_key: 'fee_free',
        period_start: new Date('2026-12-01T00:00:00.000Z'),
        period_end: new Date('2026-12-31T23:59:59.999Z'),
        slot: 1,
        discount_amount: 10,
      }),
      deleteWithdrawFeeCouponRedemption: jest.fn().mockResolvedValue({
        coupon_id: couponId,
        code_snapshot: 'FREEFEE',
      }),
      decrementCouponQuantityUsed: jest.fn().mockResolvedValue(1),
    };
    const adminActivity = {
      appendRequired: jest.fn().mockResolvedValue(undefined),
      appendRequiredInTx: jest.fn().mockResolvedValue(undefined),
    };
    return { store, adminActivity };
  }

  it('uses appendRequiredInTx and passes tx to the store when tx is provided', async () => {
    const { store, adminActivity } = makeDeps();
    const tx = { kind: 'transaction-token' } as unknown as TransactionToken;

    await releaseWithdrawReservation(
      { store, adminActivity: adminActivity as never },
      {
        withdrawId,
        couponId,
        previousStatus: 'pending',
        nextStatus: 'rejected',
        releaseLabel: 'withdraw reject',
        actor,
        tx,
      },
    );

    expect(store.deleteGoGoPassRedemption).toHaveBeenCalledWith(
      withdrawId,
      undefined,
      tx,
    );
    expect(store.deleteWithdrawFeeCouponRedemption).toHaveBeenCalledWith(
      withdrawId,
      undefined,
      tx,
    );
    expect(store.decrementCouponQuantityUsed).toHaveBeenCalledWith(
      couponId,
      undefined,
      tx,
    );
    expect(adminActivity.appendRequiredInTx).toHaveBeenCalledTimes(2);
    expect(adminActivity.appendRequiredInTx).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        action: 'withdraw.gogopass_benefit.released',
        entity_id: String(withdrawId),
      }),
      tx,
    );
    expect(adminActivity.appendRequiredInTx).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        action: 'withdraw.fee_coupon.restored',
        entity_id: String(withdrawId),
      }),
      tx,
    );
    expect(adminActivity.appendRequired).not.toHaveBeenCalled();
  });

  it('uses appendRequiredInTx with null when tx is null', async () => {
    const { store, adminActivity } = makeDeps();

    await releaseWithdrawReservation(
      { store, adminActivity: adminActivity as never },
      {
        withdrawId,
        couponId,
        previousStatus: 'pending',
        nextStatus: 'returned',
        releaseLabel: 'withdraw return',
        actor,
        tx: null,
      },
    );

    expect(store.deleteGoGoPassRedemption).toHaveBeenCalledWith(
      withdrawId,
      undefined,
      null,
    );
    expect(adminActivity.appendRequiredInTx).toHaveBeenCalledTimes(2);
    expect(adminActivity.appendRequiredInTx).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ action: 'withdraw.gogopass_benefit.released' }),
      null,
    );
    expect(adminActivity.appendRequired).not.toHaveBeenCalled();
  });

  it('keeps legacy appendRequired when tx is omitted', async () => {
    const { store, adminActivity } = makeDeps();
    const session = {
      transaction: { isActive: true },
    } as unknown as ClientSession;

    await releaseWithdrawReservation(
      { store, adminActivity: adminActivity as never },
      {
        withdrawId,
        couponId,
        previousStatus: 'pending',
        nextStatus: 'rejected',
        releaseLabel: 'withdraw reject',
        actor,
        session,
      },
    );

    expect(store.deleteGoGoPassRedemption).toHaveBeenCalledWith(
      withdrawId,
      session,
      undefined,
    );
    expect(adminActivity.appendRequired).toHaveBeenCalledTimes(2);
    expect(adminActivity.appendRequired).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ action: 'withdraw.gogopass_benefit.released' }),
      session,
    );
    expect(adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
  });

  it('throws ConflictException when coupon inventory decrement updates zero rows', async () => {
    const { store, adminActivity } = makeDeps();
    store.decrementCouponQuantityUsed.mockResolvedValueOnce(0);
    const tx = { kind: 'transaction-token' } as unknown as TransactionToken;

    await expect(
      releaseWithdrawReservation(
        { store, adminActivity: adminActivity as never },
        {
          withdrawId,
          couponId,
          previousStatus: 'pending',
          nextStatus: 'rejected',
          releaseLabel: 'withdraw reject',
          actor,
          tx,
        },
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(adminActivity.appendRequiredInTx).toHaveBeenCalledTimes(1);
  });
});

describe('createMongoWithdrawReservationReleaseStore', () => {
  const withdrawId = new Types.ObjectId('64b000000000000000000102');
  const couponId = new Types.ObjectId('64b000000000000000000203');

  function makeModels() {
    const goGoPassBenefitRedemptionModel = {
      findOneAndDelete: jest.fn(() => ({
        exec: jest.fn().mockResolvedValue(null),
      })),
    };
    const withdrawFeeCouponRedemptionModel = {
      findOneAndDelete: jest.fn(() => ({
        exec: jest.fn().mockResolvedValue(null),
      })),
    };
    const withdrawFeeCouponModel = {
      updateOne: jest.fn(() => ({
        exec: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      })),
    };
    return {
      goGoPassBenefitRedemptionModel,
      withdrawFeeCouponRedemptionModel,
      withdrawFeeCouponModel,
    };
  }

  it('resolves tx via mongoSessionOf when session is omitted', async () => {
    const models = makeModels();
    const store = createMongoWithdrawReservationReleaseStore(models as never);
    const session = {
      transaction: { isActive: true },
    } as unknown as ClientSession;
    const tx = mongoTokenFor(session);

    await store.deleteGoGoPassRedemption(withdrawId, undefined, tx);
    await store.deleteWithdrawFeeCouponRedemption(withdrawId, undefined, tx);
    await store.decrementCouponQuantityUsed(couponId, undefined, tx);

    expect(
      models.goGoPassBenefitRedemptionModel.findOneAndDelete,
    ).toHaveBeenCalledWith({ withdraw_id: withdrawId }, { session });
    expect(
      models.withdrawFeeCouponRedemptionModel.findOneAndDelete,
    ).toHaveBeenCalledWith({ withdraw_id: withdrawId }, { session });
    expect(models.withdrawFeeCouponModel.updateOne).toHaveBeenCalledWith(
      { _id: couponId, quantity_used: { $gt: 0 } },
      { $inc: { quantity_used: -1 } },
      { session },
    );
  });

  it('prefers explicit session when both session and tx are present, and handles null tx', async () => {
    const models = makeModels();
    const store = createMongoWithdrawReservationReleaseStore(models as never);
    const explicitSession = {
      transaction: { isActive: true },
    } as unknown as ClientSession;
    const otherSession = {
      transaction: { isActive: true },
    } as unknown as ClientSession;
    const tx = mongoTokenFor(otherSession);

    await store.deleteGoGoPassRedemption(withdrawId, explicitSession, tx);
    await store.deleteGoGoPassRedemption(withdrawId, undefined, null);

    expect(
      models.goGoPassBenefitRedemptionModel.findOneAndDelete,
    ).toHaveBeenNthCalledWith(
      1,
      { withdraw_id: withdrawId },
      { session: explicitSession },
    );
    expect(
      models.goGoPassBenefitRedemptionModel.findOneAndDelete,
    ).toHaveBeenNthCalledWith(
      2,
      { withdraw_id: withdrawId },
      { session: undefined },
    );
  });
});
