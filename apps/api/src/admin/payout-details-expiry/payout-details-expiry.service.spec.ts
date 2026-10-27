import { ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';

import { AdminActivityService } from '../activity/admin-activity.service';
import { NotificationService } from 'src/notification/notification.service';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { PayoutDetailsExpiryService } from './payout-details-expiry.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-11-09T03:10:00.000Z');
const WINDOW_MS = 15 * DAY_MS;
const AWAITING = 'awaiting_payout_details';
const EXPIRY_ACTOR = 'system:payout-details-expiry';

/** A chainable Mongoose query stand-in that resolves to `value`. */
function query(value: unknown) {
  const q: Record<string, unknown> = {};
  for (const method of ['sort', 'limit', 'select', 'session', 'lean']) {
    q[method] = jest.fn().mockReturnValue(q);
  }
  q.exec = jest.fn().mockResolvedValue(value);
  return q;
}

/** A parent row awaiting its details, asked `askAgo` before NOW. */
function awaitingRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    user_id: new Types.ObjectId(),
    status: AWAITING,
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 500,
    amount_net: 490,
    withdraw_fee_final: 10,
    coupon_id: undefined,
    payout_correction_requested_at: new Date(NOW.getTime() - 3 * DAY_MS),
    ...overrides,
  };
}

describe('PayoutDetailsExpiryService (#3473)', () => {
  let service: PayoutDetailsExpiryService;
  let withdrawModel: Record<string, jest.Mock>;
  let goGoPassModel: Record<string, jest.Mock>;
  let couponRedemptionModel: Record<string, jest.Mock>;
  let couponModel: Record<string, jest.Mock>;
  let session: Record<string, jest.Mock>;
  let connection: { startSession: jest.Mock };
  let adminActivity: { appendRequired: jest.Mock };
  let notifications: { dispatch: jest.Mock };
  let opsAlerts: { dispatch: jest.Mock };

  // Per-test data the mocks answer from.
  let stampRows: unknown[];
  let retryRows: unknown[];
  let expireRows: unknown[];
  let companionsByParent: Map<string, unknown[]>;
  let casResultById: Map<string, unknown>;
  let redemptionByWithdraw: Map<string, unknown>;

  beforeEach(async () => {
    stampRows = [];
    retryRows = [];
    expireRows = [];
    companionsByParent = new Map();
    casResultById = new Map();
    redemptionByWithdraw = new Map();

    withdrawModel = {
      find: jest.fn((filter: Record<string, any>) => {
        const expires = filter.payout_correction_expires_at;
        if (expires === null) return query(stampRows);
        if (expires && typeof expires === 'object' && '$lte' in expires) {
          return query(expireRows);
        }
        if (expires && typeof expires === 'object' && '$ne' in expires) {
          return query(retryRows);
        }
        if (filter.parent_withdraw_id?.$in) {
          const parents = (
            filter.parent_withdraw_id.$in as Types.ObjectId[]
          ).map(String);
          return query(
            [...companionsByParent.entries()]
              .filter(([parent]) => parents.includes(parent))
              .flatMap(([, rows]) => rows),
          );
        }
        if (filter.parent_withdraw_id) {
          return query(
            companionsByParent.get(String(filter.parent_withdraw_id)) ?? [],
          );
        }
        throw new Error(
          `unrouted find: ${JSON.stringify(Object.keys(filter))}`,
        );
      }),
      updateOne: jest.fn(() => query({ matchedCount: 1, modifiedCount: 1 })),
      updateMany: jest.fn(() => query({ matchedCount: 0, modifiedCount: 0 })),
      findOneAndUpdate: jest.fn((filter: Record<string, any>) =>
        query(casResultById.get(String(filter._id)) ?? null),
      ),
    };
    goGoPassModel = {
      findOneAndDelete: jest.fn(() => query(null)),
    };
    couponRedemptionModel = {
      findOneAndDelete: jest.fn((filter: Record<string, any>) =>
        query(redemptionByWithdraw.get(String(filter.withdraw_id)) ?? null),
      ),
    };
    couponModel = {
      updateOne: jest.fn(() => query({ matchedCount: 1, modifiedCount: 1 })),
    };
    session = {
      withTransaction: jest.fn(async (fn: () => Promise<unknown>) => fn()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    connection = { startSession: jest.fn().mockResolvedValue(session) };
    adminActivity = { appendRequired: jest.fn().mockResolvedValue(undefined) };
    notifications = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };
    opsAlerts = { dispatch: jest.fn().mockResolvedValue({ status: 'sent' }) };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        PayoutDetailsExpiryService,
        { provide: getModelToken(Withdraw.name), useValue: withdrawModel },
        {
          provide: getModelToken(GoGoPassBenefitRedemption.name),
          useValue: goGoPassModel,
        },
        {
          provide: getModelToken(WithdrawFeeCouponRedemption.name),
          useValue: couponRedemptionModel,
        },
        {
          provide: getModelToken(WithdrawFeeCoupon.name),
          useValue: couponModel,
        },
        { provide: getConnectionToken(), useValue: connection },
        { provide: AdminActivityService, useValue: adminActivity },
        { provide: NotificationService, useValue: notifications },
        { provide: OpsAlertService, useValue: opsAlerts },
      ],
    }).compile();

    service = moduleRef.get(PayoutDetailsExpiryService);
  });

  // The 15-day deadline for a row stamped at NOW.
  const deadline = () => new Date(NOW.getTime() + WINDOW_MS);

  describe('stamp pass', () => {
    it('given an awaiting request with no deadline > then it gets now + 15 days and one deadline notice', async () => {
      const row = awaitingRow();
      stampRows = [row];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ stamped: 1, noticed: 1, blocked: 0 });
      // The stamp is a compare-and-set on the state it was read in.
      expect(withdrawModel.updateOne).toHaveBeenCalledWith(
        {
          _id: row._id,
          status: AWAITING,
          method: 'bank_transfer',
          payout_correction_expires_at: null,
          payout_correction_requested_at: row.payout_correction_requested_at,
        },
        { $set: { payout_correction_expires_at: deadline() } },
      );
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_requested',
          userId: String(row.user_id),
          occurrenceId: `${String(row._id)}:${deadline().toISOString()}`,
          vars: expect.objectContaining({
            dueAt: deadline().toISOString(),
            currency: 'THB',
            reference: String(row._id),
          }),
        }),
      );
      // The stamp is written before the notice that quotes it.
      expect(withdrawModel.updateOne.mock.invocationCallOrder[0]).toBeLessThan(
        notifications.dispatch.mock.invocationCallOrder[0],
      );
      // The notice is recorded against that same deadline.
      expect(withdrawModel.updateOne).toHaveBeenLastCalledWith(
        {
          _id: row._id,
          status: AWAITING,
          method: 'bank_transfer',
          payout_correction_expires_at: deadline(),
          payout_correction_requested_at: row.payout_correction_requested_at,
        },
        { $set: { payout_correction_noticed_at: NOW } },
      );
    });

    it('given a request asked before switch-on > then it gets the same fresh 15 days, not an expiry on day one', async () => {
      const row = awaitingRow({
        payout_correction_requested_at: new Date(NOW.getTime() - 400 * DAY_MS),
      });
      stampRows = [row];

      await service.sweep({ apply: true, now: NOW });

      expect(withdrawModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ payout_correction_expires_at: null }),
        { $set: { payout_correction_expires_at: deadline() } },
      );
      expect(withdrawModel.updateOne).not.toHaveBeenCalledWith(
        expect.anything(),
        { $set: { status: 'rejected' } },
      );
    });

    it('given a request with no ask time on file > then it is still stamped and noticed', async () => {
      const row = awaitingRow({ payout_correction_requested_at: undefined });
      stampRows = [row];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ stamped: 1, noticed: 1 });
      expect(withdrawModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ payout_correction_requested_at: null }),
        { $set: { payout_correction_expires_at: deadline() } },
      );
    });

    it('given a request already stamped and noticed > then nothing rewrites its deadline or sends another notice', async () => {
      await service.sweep({ apply: true, now: NOW });

      // The selections name the rows that still need a stamp or a notice, so a
      // stamped, noticed row matches neither.
      expect(withdrawModel.find).toHaveBeenCalledWith({
        status: AWAITING,
        method: 'bank_transfer',
        parent_withdraw_id: null,
        payout_correction_expires_at: null,
      });
      expect(withdrawModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          status: AWAITING,
          method: 'bank_transfer',
          parent_withdraw_id: null,
          payout_correction_noticed_at: null,
          payout_correction_expires_at: { $ne: null },
        }),
      );
      expect(withdrawModel.updateOne).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given one notice fails > then the other rows still get theirs and nothing is thrown', async () => {
      const first = awaitingRow();
      const second = awaitingRow();
      stampRows = [first, second];
      notifications.dispatch
        .mockRejectedValueOnce(new Error('transport down'))
        .mockResolvedValueOnce({ status: 'sent' });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ stamped: 2, noticed: 1 });
      expect(notifications.dispatch).toHaveBeenCalledTimes(2);
    });
  });

  describe('retry pass for stamped requests whose notice did not go out', () => {
    it('given a fresh stamp with no notice yet > then it is noticed on its own deadline, not re-stamped', async () => {
      const stampedAt = new Date(NOW.getTime() - 30 * 1000);
      const expiresAt = new Date(stampedAt.getTime() + WINDOW_MS);
      const row = awaitingRow({
        payout_correction_expires_at: expiresAt,
        payout_correction_noticed_at: null,
      });
      retryRows = [row];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ noticed: 1, refused: 0 });
      expect(withdrawModel.updateOne).not.toHaveBeenCalledWith(
        expect.anything(),
        { $set: { payout_correction_expires_at: expect.anything() } },
      );
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          vars: expect.objectContaining({ dueAt: expiresAt.toISOString() }),
        }),
      );
    });

    it('given a stamp more than a minute old with no notice > then the deadline restarts from now, so the member gets the full 15 days', async () => {
      const stampedAt = new Date(NOW.getTime() - 2 * DAY_MS);
      const oldExpiresAt = new Date(stampedAt.getTime() + WINDOW_MS);
      const row = awaitingRow({
        payout_correction_expires_at: oldExpiresAt,
        payout_correction_noticed_at: null,
      });
      retryRows = [row];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ noticed: 1, expired: 0 });
      // Compare-and-set on the old deadline, so a racing write wins.
      expect(withdrawModel.updateOne).toHaveBeenCalledWith(
        {
          _id: row._id,
          status: AWAITING,
          method: 'bank_transfer',
          payout_correction_expires_at: oldExpiresAt,
          payout_correction_noticed_at: null,
          payout_correction_requested_at: row.payout_correction_requested_at,
        },
        { $set: { payout_correction_expires_at: deadline() } },
      );
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          occurrenceId: `${String(row._id)}:${deadline().toISOString()}`,
          vars: expect.objectContaining({ dueAt: deadline().toISOString() }),
        }),
      );
    });
  });

  describe('dry run', () => {
    it('given work for every pass > then it reports the counts and writes nothing', async () => {
      stampRows = [awaitingRow()];
      retryRows = [
        awaitingRow({
          payout_correction_expires_at: new Date(NOW.getTime() + WINDOW_MS),
          payout_correction_noticed_at: null,
        }),
      ];
      const dueAt = new Date(NOW.getTime() - 60 * 60 * 1000);
      expireRows = [
        awaitingRow({
          payout_correction_expires_at: dueAt,
          payout_correction_noticed_at: new Date(dueAt.getTime() - WINDOW_MS),
        }),
      ];

      const result = await service.sweep({ apply: false, now: NOW });

      expect(result).toEqual({
        stamped: 1,
        noticed: 2,
        expired: 1,
        refused: 0,
        blocked: 0,
        skipped: 0,
      });
      expect(withdrawModel.updateOne).not.toHaveBeenCalled();
      expect(withdrawModel.updateMany).not.toHaveBeenCalled();
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(connection.startSession).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });
  });

  describe('expiry guard', () => {
    it('given a deadline set less than 15 days after the notice > then the request is refused without a write', async () => {
      const dueAt = new Date(NOW.getTime() - 60 * 60 * 1000);
      expireRows = [
        awaitingRow({
          payout_correction_expires_at: dueAt,
          // Noticed 10 days before the deadline: too little notice.
          payout_correction_noticed_at: new Date(dueAt.getTime() - 10 * DAY_MS),
        }),
      ];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 0, refused: 1 });
      expect(connection.startSession).not.toHaveBeenCalled();
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given a request with no notice on file > then it is refused, however late the deadline', async () => {
      expireRows = [
        awaitingRow({
          payout_correction_expires_at: new Date(NOW.getTime() - DAY_MS),
          payout_correction_noticed_at: null,
        }),
      ];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 0, refused: 1 });
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('expiry pass', () => {
    const askedAt = new Date('2026-10-20T07:22:00.000Z');
    const dueAt = new Date(NOW.getTime() - 60 * 60 * 1000);
    const noticedAt = new Date(dueAt.getTime() - WINDOW_MS);

    it('given a request past its deadline > then it is rejected with the code and released exactly once, audited as the system, and both parties are told', async () => {
      const couponId = new Types.ObjectId();
      const row = awaitingRow({
        payout_correction_requested_at: askedAt,
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedAt,
        coupon_id: couponId,
      });
      expireRows = [row];
      casResultById.set(String(row._id), {
        ...row,
        status: 'rejected',
        rejection_code: 'payout_details_expired',
      });
      redemptionByWithdraw.set(String(row._id), {
        _id: new Types.ObjectId(),
        coupon_id: couponId,
        withdraw_id: row._id,
        code_snapshot: 'TESTFEE',
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 1, refused: 0, blocked: 0 });
      // The parent moves only from the state it was read in, with its clock.
      expect(withdrawModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: row._id,
          status: AWAITING,
          method: 'bank_transfer',
          payout_correction_requested_at: askedAt,
          payout_correction_expires_at: dueAt,
        },
        {
          $set: expect.objectContaining({
            status: 'rejected',
            rejection_code: 'payout_details_expired',
            rejection_reason: expect.stringContaining('within 15 days'),
          }),
        },
        { returnDocument: 'after', session },
      );
      // Released exactly once: the GoGoPass slot is claimed, and the fee coupon
      // redemption is claimed and its inventory unit restored.
      expect(goGoPassModel.findOneAndDelete).toHaveBeenCalledWith(
        { withdraw_id: row._id },
        { session },
      );
      expect(couponRedemptionModel.findOneAndDelete).toHaveBeenCalledTimes(1);
      expect(couponRedemptionModel.findOneAndDelete).toHaveBeenCalledWith(
        { withdraw_id: row._id },
        { session },
      );
      expect(couponModel.updateOne).toHaveBeenCalledTimes(1);
      expect(couponModel.updateOne).toHaveBeenCalledWith(
        { _id: couponId, quantity_used: { $gt: 0 } },
        { $inc: { quantity_used: -1 } },
        { session },
      );
      // The audit names the system actor, with the same fields the admin path
      // writes plus the deadline.
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'system',
          actor_id: EXPIRY_ACTOR,
          action: 'withdraw.fee_coupon.restored',
          entity_id: String(row._id),
        }),
        session,
      );
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'system',
          actor_id: EXPIRY_ACTOR,
          action: 'withdraw.status_changed',
          entity_id: String(row._id),
          metadata: expect.objectContaining({
            from: AWAITING,
            to: 'rejected',
            rejection_code: 'payout_details_expired',
            requested_at: askedAt,
            expires_at: dueAt,
            companion_status_changes: 0,
          }),
        }),
        session,
      );
      // The member gets the expiry notice, not the generic rejection.
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(notifications.dispatch).toHaveBeenCalledWith({
        userId: String(row.user_id),
        event: 'withdrawal.payout_details_expired',
        occurrenceId: String(row._id),
        vars: expect.objectContaining({
          amount: '490.00',
          currency: 'THB',
          reference: String(row._id),
        }),
      });
      expect(notifications.dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ event: 'withdrawal.rejected' }),
      );
      // Ops hears about it once, with no member contact in it.
      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.withdrawal.payout_details_expired',
        occurrenceId: String(row._id),
        vars: expect.objectContaining({
          amount: '490.00',
          currency: 'THB',
          reference: String(row._id),
          occurredAt: askedAt.toISOString(),
          dueAt: expect.any(String),
        }),
      });
    });

    it('given a request the member fixed, an admin acted on, or a re-ask moved > then the compare-and-set misses and the row is skipped without a write', async () => {
      // All three leave the row no longer awaiting in the state it was read in,
      // or with a different ask time. The CAS matches nothing.
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedAt,
      });
      expireRows = [row];
      casResultById.set(String(row._id), null);

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 0, skipped: 1, blocked: 0 });
      expect(withdrawModel.updateMany).not.toHaveBeenCalled();
      expect(goGoPassModel.findOneAndDelete).not.toHaveBeenCalled();
      expect(couponRedemptionModel.findOneAndDelete).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    it('given a MyCashback half still reserved in another state > then the request is not ended, and ops is told once for the day', async () => {
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedAt,
      });
      expireRows = [row];
      casResultById.set(String(row._id), { ...row, status: 'rejected' });
      companionsByParent.set(String(row._id), [
        {
          _id: new Types.ObjectId(),
          parent_withdraw_id: row._id,
          status: 'pending',
          amount_total: 40,
          mycashback_voided_at: null,
        },
      ]);

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 0, blocked: 1 });
      // The parent write was made inside the transaction, which aborts.
      expect(withdrawModel.updateMany).not.toHaveBeenCalled();
      expect(couponRedemptionModel.findOneAndDelete).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.withdrawal.payout_details_expiry_blocked',
        occurrenceId: `${String(row._id)}:2026-11-09`,
        vars: expect.objectContaining({
          reference: String(row._id),
          blockedReason: expect.stringContaining('MyCashback'),
        }),
      });
    });

    it('given a MyCashback half awaiting with the request > then it moves with the request and the expiry notice names the full amount', async () => {
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedAt,
      });
      expireRows = [row];
      casResultById.set(String(row._id), { ...row, status: 'rejected' });
      companionsByParent.set(String(row._id), [
        {
          _id: new Types.ObjectId(),
          parent_withdraw_id: row._id,
          status: AWAITING,
          amount_total: 40,
          mycashback_voided_at: null,
        },
      ]);
      withdrawModel.updateMany.mockReturnValueOnce(
        query({ matchedCount: 1, modifiedCount: 1 }),
      );

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 1, blocked: 0 });
      expect(withdrawModel.updateMany).toHaveBeenCalledWith(
        {
          parent_withdraw_id: row._id,
          mycashback_voided_at: null,
          status: AWAITING,
        },
        {
          $set: expect.objectContaining({
            status: 'rejected',
            rejection_code: 'payout_details_expired',
          }),
        },
        { session },
      );
      // 500 + 40 - 10 fee, the same wire amount the admin notice uses.
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          vars: expect.objectContaining({ amount: '530.00' }),
        }),
      );
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'withdraw.status_changed',
          metadata: expect.objectContaining({ companion_status_changes: 1 }),
        }),
        session,
      );
    });

    it('given a MyCashback half that does not all move > then the request aborts and ops is told', async () => {
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedAt,
      });
      expireRows = [row];
      casResultById.set(String(row._id), { ...row, status: 'rejected' });
      companionsByParent.set(String(row._id), [
        {
          _id: new Types.ObjectId(),
          parent_withdraw_id: row._id,
          status: AWAITING,
          amount_total: 40,
          mycashback_voided_at: null,
        },
      ]);
      withdrawModel.updateMany.mockReturnValueOnce(
        query({ matchedCount: 0, modifiedCount: 0 }),
      );

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 0, blocked: 1 });
      expect(couponRedemptionModel.findOneAndDelete).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_expiry_blocked',
        }),
      );
    });

    it('given the coupon inventory cannot be restored > then that row is skipped and logged, ops gets one alert, and the batch goes on', async () => {
      const couponId = new Types.ObjectId();
      const stuck = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedAt,
        coupon_id: couponId,
      });
      const fine = awaitingRow({
        payout_correction_expires_at: new Date(dueAt.getTime() + 1000),
        payout_correction_noticed_at: new Date(
          dueAt.getTime() + 1000 - WINDOW_MS,
        ),
      });
      expireRows = [stuck, fine];
      casResultById.set(String(stuck._id), { ...stuck, status: 'rejected' });
      casResultById.set(String(fine._id), { ...fine, status: 'rejected' });
      redemptionByWithdraw.set(String(stuck._id), {
        _id: new Types.ObjectId(),
        coupon_id: couponId,
        withdraw_id: stuck._id,
        code_snapshot: 'TESTFEE',
      });
      // The inventory restore matches nothing: the 409 the admin path returns.
      couponModel.updateOne.mockReturnValueOnce(
        query({ matchedCount: 0, modifiedCount: 0 }),
      );

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 1, blocked: 1 });
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.withdrawal.payout_details_expiry_blocked',
        occurrenceId: `${String(stuck._id)}:2026-11-09`,
        vars: expect.objectContaining({
          reference: String(stuck._id),
          blockedReason: expect.stringContaining('could not be released'),
        }),
      });
      // The stuck row's release never reached the notice or the expired alert.
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ occurrenceId: String(fine._id) }),
      );
    });

    it('given the same stuck row on a later tick the same day > then the alert names the same occurrence, so ops hears once per day', async () => {
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedAt,
      });
      expireRows = [row];
      companionsByParent.set(String(row._id), [
        {
          _id: new Types.ObjectId(),
          parent_withdraw_id: row._id,
          status: 'approved',
          amount_total: 40,
          mycashback_voided_at: null,
        },
      ]);
      casResultById.set(String(row._id), { ...row, status: 'rejected' });

      await service.sweep({ apply: true, now: NOW });
      await service.sweep({
        apply: true,
        now: new Date(NOW.getTime() + 2 * 60 * 60 * 1000),
      });
      await service.sweep({
        apply: true,
        now: new Date(NOW.getTime() + DAY_MS),
      });

      const occurrences = opsAlerts.dispatch.mock.calls.map(
        ([input]) => input.occurrenceId,
      );
      expect(occurrences).toEqual([
        `${String(row._id)}:2026-11-09`,
        `${String(row._id)}:2026-11-09`,
        `${String(row._id)}:2026-11-10`,
      ]);
    });

    it('given the transaction itself fails > then nothing is released or announced as ended, and ops is told it is blocked', async () => {
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedAt,
      });
      expireRows = [row];
      session.withTransaction.mockRejectedValueOnce(
        new ConflictException('conflict'),
      );

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 0, blocked: 1 });
      expect(goGoPassModel.findOneAndDelete).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });
  });
});
