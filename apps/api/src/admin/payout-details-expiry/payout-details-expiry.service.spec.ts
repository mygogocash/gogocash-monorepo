import { ConflictException, Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';

import { AdminActivityService } from '../activity/admin-activity.service';
import { NotificationService } from 'src/notification/notification.service';
import { renderNotificationCopy } from 'src/notification/notification-copy.catalog';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { User } from 'src/user/schemas/user.schema';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import {
  type WriteFence,
  WriteFenceLostError,
  runWithWriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';

import { canExpireOnDeadline } from './payout-details-expiry';
import { PAYOUT_DETAILS_EXPIRY_PORT_PROVIDER } from './payout-details-expiry.mongo.adapter';
import {
  PayoutDetailsExpiryFenceRefusedError,
  PayoutDetailsExpiryService,
} from './payout-details-expiry.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-11-09T03:10:00.000Z');
const WINDOW_MS = 15 * DAY_MS;
const AWAITING = 'awaiting_payout_details';
const EXPIRY_ACTOR = 'system:payout-details-expiry';
/**
 * A notice sent at NOW is due at the end of the Bangkok day 15 days on: 25 Nov
 * 00:00 Bangkok (#3473 M1). The day the notice states is 24 Nov.
 */
const DEADLINE = new Date('2026-11-24T17:00:00.000Z');
/** The notice's `dueAt`: the last instant of the stated day. */
const LAST_INSTANT = new Date(DEADLINE.getTime() - 1);

/**
 * A chainable Mongoose query stand-in that resolves to `value`. `limit` caps an
 * array result, as the database does.
 */
function query(value: unknown) {
  const q: Record<string, unknown> = {};
  let cap: number | undefined;
  q.limit = jest.fn((n: number) => {
    cap = n;
    return q;
  });
  for (const method of ['sort', 'select', 'session', 'lean', 'read']) {
    q[method] = jest.fn().mockReturnValue(q);
  }
  // The cap is read when the query runs, after any limit() in the chain.
  q.exec = jest.fn(async () =>
    Array.isArray(value) && cap !== undefined ? value.slice(0, cap) : value,
  );
  return q;
}

/**
 * A parent row awaiting its details, asked `askAgo` before NOW. Shaped like a
 * stored bank transfer: `createBankTransfer` writes `amount_net` equal to
 * `amount_total` and keeps the fee in `withdraw_fee_final`, so a notice or
 * alert built from `amount_net` without the fee names 500.00 here, not 490.00,
 * and the amount pins catch it.
 */
function awaitingRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    user_id: new Types.ObjectId(),
    status: AWAITING,
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 500,
    amount_net: 500,
    withdraw_fee_final: 10,
    coupon_id: undefined,
    payout_correction_requested_at: new Date(NOW.getTime() - 3 * DAY_MS),
    ...overrides,
  };
}

describe('PayoutDetailsExpiryService (#3473)', () => {
  let service: PayoutDetailsExpiryService;
  let withdrawModel: Record<string, jest.Mock>;
  let userModel: { find: jest.Mock };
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
  let remindRows: unknown[];
  let companionsByParent: Map<string, unknown[]>;
  let casResultById: Map<string, unknown>;
  let redemptionByWithdraw: Map<string, unknown>;
  let rereadById: Map<string, unknown>;
  /**
   * The member accounts the lookups answer from. A member is verified unless a
   * test says otherwise; null means no account on file.
   */
  let accounts: Map<
    string,
    { email?: string; email_verified?: boolean } | null
  >;

  /** The rows a query's filter selects, as the database would for the job's selections. */
  function rowsFor(filter: Record<string, any>): unknown[] {
    if ('$expr' in filter) {
      return expireRows.filter((row) =>
        canExpireOnDeadline(row as Parameters<typeof canExpireOnDeadline>[0]),
      );
    }
    const expires = filter.payout_correction_expires_at;
    if (expires === null) return stampRows;
    // The reminder pass reads a window: after now, up to the lead.
    if (expires && typeof expires === 'object' && '$gt' in expires) {
      return remindRows;
    }
    if (expires && typeof expires === 'object' && '$lte' in expires) {
      return expireRows;
    }
    if (expires && typeof expires === 'object' && '$ne' in expires) {
      return retryRows;
    }
    if (expires === undefined) {
      // Every awaiting request once, whatever its deadline state.
      const seen = new Set<string>();
      return [...stampRows, ...retryRows, ...remindRows, ...expireRows].filter(
        (item) => {
          const key = String((item as { _id: unknown })._id);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        },
      );
    }
    throw new Error(`unrouted rows: ${JSON.stringify(Object.keys(filter))}`);
  }

  /** The rows grouped by member, as the aggregate's $group returns them. */
  function groupsOf(rows: unknown[]) {
    const groups = new Map<
      string,
      { _id: Types.ObjectId | null; requests: number }
    >();
    for (const row of rows as Array<{ user_id?: Types.ObjectId }>) {
      const key = row.user_id ? String(row.user_id) : 'none';
      const group = groups.get(key) ?? {
        _id: row.user_id ?? null,
        requests: 0,
      };
      group.requests += 1;
      groups.set(key, group);
    }
    return [...groups.values()];
  }

  /** Equality for ids, with null and a missing field equal to each other. */
  function sameValue(a: unknown, b: unknown): boolean {
    if (a == null || b == null) return a == null && b == null;
    return String(a) === String(b);
  }

  /**
   * Whether a stored value meets one condition of a job filter. An operator
   * object can carry several operators, and all of them must hold.
   */
  function matchesValue(value: unknown, condition: unknown): boolean {
    if (condition === null) return value == null;
    if (condition && typeof condition === 'object') {
      const op = condition as Record<string, any>;
      return Object.entries(op).every(([operator, arg]) => {
        if (operator === '$ne') return !matchesValue(value, arg);
        if (operator === '$in') {
          return (arg as unknown[]).some((item) => sameValue(value, item));
        }
        if (operator === '$nin') {
          return !(arg as unknown[]).some((item) => sameValue(value, item));
        }
        if (operator === '$gt') {
          return (
            value instanceof Date && value.getTime() > (arg as Date).getTime()
          );
        }
        if (operator === '$lte') {
          return (
            value instanceof Date && value.getTime() <= (arg as Date).getTime()
          );
        }
        throw new Error(`unrouted operator: ${operator}`);
      });
    }
    return sameValue(value, condition);
  }

  /** Whether a row meets every field clause of a `$or` branch. */
  function matchesClause(
    row: Record<string, any>,
    clause: Record<string, any>,
  ) {
    return Object.keys(clause).every((key) =>
      matchesValue(row[key], clause[key]),
    );
  }

  /**
   * The rows a filter selects: the rows routed to it, narrowed by the member,
   * the clock and any $or, as the database would narrow them.
   */
  function selectRows(filter: Record<string, any>): unknown[] {
    const keys = [
      'user_id',
      'payout_correction_expires_at',
      'payout_correction_noticed_at',
      'payout_correction_reminded_at',
    ];
    return rowsFor(filter).filter((item) => {
      const row = item as Record<string, any>;
      if (
        !keys.every(
          (key) => !(key in filter) || matchesValue(row[key], filter[key]),
        )
      ) {
        return false;
      }
      return (
        !Array.isArray(filter.$or) ||
        filter.$or.some((clause: Record<string, any>) =>
          matchesClause(row, clause),
        )
      );
    });
  }

  /** What countDocuments answers: how many rows its filter selects. */
  function countFor(filter: Record<string, any>): number {
    return selectRows(filter).length;
  }

  /**
   * The MyCashback halves a companion read selects. Both job reads carry
   * `mycashback_voided_at: null`, which Mongo matches on null and on a missing
   * field, so a voided half is left out here as the database leaves it out. A
   * read without the clause gets every half.
   */
  function honourVoidClause(
    rows: unknown[],
    filter: Record<string, any>,
  ): unknown[] {
    if (!('mycashback_voided_at' in filter)) return rows;
    return rows.filter((row) =>
      matchesValue(
        (row as Record<string, any>).mycashback_voided_at,
        filter.mycashback_voided_at,
      ),
    );
  }

  beforeEach(async () => {
    stampRows = [];
    retryRows = [];
    expireRows = [];
    remindRows = [];
    companionsByParent = new Map();
    casResultById = new Map();
    redemptionByWithdraw = new Map();
    rereadById = new Map();
    accounts = new Map();

    withdrawModel = {
      find: jest.fn((filter: Record<string, any>) => {
        if (
          'payout_correction_expires_at' in filter ||
          'user_id' in filter ||
          '$or' in filter
        ) {
          return query(selectRows(filter));
        }
        if (filter.parent_withdraw_id?.$in) {
          const parents = (
            filter.parent_withdraw_id.$in as Types.ObjectId[]
          ).map(String);
          return query(
            honourVoidClause(
              [...companionsByParent.entries()]
                .filter(([parent]) => parents.includes(parent))
                .flatMap(([, rows]) => rows),
              filter,
            ),
          );
        }
        if (filter.parent_withdraw_id) {
          return query(
            honourVoidClause(
              companionsByParent.get(String(filter.parent_withdraw_id)) ?? [],
              filter,
            ),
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
      findById: jest.fn((id: Types.ObjectId) =>
        query(rereadById.get(String(id)) ?? null),
      ),
      countDocuments: jest.fn((filter: Record<string, any>) => ({
        exec: jest.fn().mockResolvedValue(countFor(filter)),
      })),
      aggregate: jest.fn((pipeline: Array<Record<string, any>>) =>
        query(groupsOf(selectRows(pipeline[0].$match))),
      ),
    };
    userModel = {
      find: jest.fn((filter: { _id: { $in: Types.ObjectId[] } }) =>
        query(
          filter._id.$in.flatMap((id) => {
            const key = String(id);
            if (!accounts.has(key)) {
              return [
                { _id: id, email: 'member@example.com', email_verified: true },
              ];
            }
            const account = accounts.get(key);
            return account ? [{ _id: id, ...account }] : [];
          }),
        ),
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
        PAYOUT_DETAILS_EXPIRY_PORT_PROVIDER,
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
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getConnectionToken(), useValue: connection },
        { provide: AdminActivityService, useValue: adminActivity },
        { provide: NotificationService, useValue: notifications },
        { provide: OpsAlertService, useValue: opsAlerts },
      ],
    }).compile();

    service = moduleRef.get(PayoutDetailsExpiryService);
  });

  // The deadline for a row stamped at NOW.
  const deadline = () => DEADLINE;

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
          occurrenceId: `${String(row._id)}:${LAST_INSTANT.toISOString()}`,
          vars: expect.objectContaining({
            dueAt: LAST_INSTANT.toISOString(),
            currency: 'THB',
            reference: String(row._id),
          }),
        }),
      );
      // The stamp is written before the notice that quotes it.
      expect(withdrawModel.updateOne.mock.invocationCallOrder[0]).toBeLessThan(
        notifications.dispatch.mock.invocationCallOrder[0],
      );
      // The notice is recorded against that same deadline, once it has gone out.
      expect(withdrawModel.updateOne).toHaveBeenLastCalledWith(
        {
          _id: row._id,
          status: AWAITING,
          method: 'bank_transfer',
          payout_correction_expires_at: deadline(),
          payout_correction_requested_at: row.payout_correction_requested_at,
        },
        { $set: { payout_correction_noticed_at: expect.any(Date) } },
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
      // stamped, noticed row matches neither. Every acting read also leaves out
      // held members and requests with no member (R2-M1).
      expect(withdrawModel.find).toHaveBeenCalledWith({
        status: AWAITING,
        method: 'bank_transfer',
        parent_withdraw_id: null,
        payout_correction_expires_at: null,
        user_id: { $nin: [], $ne: null },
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

    it('given a MyCashback half on one request and none on another > then each deadline notice amount is the full amount of that request less the fee', async () => {
      // A bank-transfer row stores amount_net equal to amount_total and keeps
      // the fee in withdraw_fee_final, so a notice that skipped the fee would
      // name 500.00 and 540.00 here.
      const plain = awaitingRow({ amount_net: 500 });
      const withHalf = awaitingRow({ amount_net: 500 });
      // The half belongs to the second row read, so a total keyed to the
      // wrong request shows on both notices.
      stampRows = [plain, withHalf];
      companionsByParent.set(String(withHalf._id), [
        {
          _id: new Types.ObjectId(),
          parent_withdraw_id: withHalf._id,
          status: AWAITING,
          amount_total: 40,
          mycashback_voided_at: null,
        },
      ]);

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ stamped: 2, noticed: 2 });
      expect(notifications.dispatch).toHaveBeenCalledTimes(2);
      // 500 - 10 fee without a half, 500 + 40 - 10 fee with one: the same wire
      // amount the reminder and the expiry notice name.
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_requested',
          vars: expect.objectContaining({
            reference: String(plain._id),
            amount: '490.00',
          }),
        }),
      );
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_requested',
          vars: expect.objectContaining({
            reference: String(withHalf._id),
            amount: '530.00',
          }),
        }),
      );
    });

    it('given a stored amount_net that is not the total, with a live MyCashback half > then the deadline notice still names the total plus the half less the fee', async () => {
      // Production writes amount_net equal to amount_total. A leftover pin
      // from #4807: a mutant that reads amount_net still passed those equal
      // fixtures (400 + 40 - 10 fee would be 430.00).
      const row = awaitingRow({ amount_total: 500, amount_net: 400 });
      stampRows = [row];
      companionsByParent.set(String(row._id), [
        {
          _id: new Types.ObjectId(),
          parent_withdraw_id: row._id,
          status: AWAITING,
          amount_total: 40,
          mycashback_voided_at: null,
        },
      ]);

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ stamped: 1, noticed: 1 });
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_requested',
          vars: expect.objectContaining({
            reference: String(row._id),
            amount: '530.00',
          }),
        }),
      );
    });

    it('given a voided MyCashback half beside a live one > then the deadline notice names the request plus the live half less the fee, never the voided half', async () => {
      // A voided half no longer settles (#810): it is not paid, so the notice
      // does not name it. 555.00 would count it; 490.00 would drop the live
      // half as well.
      const row = awaitingRow();
      stampRows = [row];
      companionsByParent.set(String(row._id), [
        {
          _id: new Types.ObjectId(),
          parent_withdraw_id: row._id,
          status: AWAITING,
          amount_total: 40,
          mycashback_voided_at: null,
        },
        {
          _id: new Types.ObjectId(),
          parent_withdraw_id: row._id,
          status: 'pending',
          amount_total: 25,
          mycashback_voided_at: new Date('2026-10-01T00:00:00.000Z'),
        },
      ]);

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ stamped: 1, noticed: 1 });
      // 500 + 40 - 10 fee.
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_requested',
          vars: expect.objectContaining({
            reference: String(row._id),
            amount: '530.00',
          }),
        }),
      );
    });
  });

  describe('retry pass for stamped requests whose notice did not go out', () => {
    it('given a fresh stamp with no notice yet > then it is noticed on its own deadline, not re-stamped', async () => {
      // Stamped 30 seconds before NOW, so its deadline is the same DEADLINE.
      const row = awaitingRow({
        payout_correction_expires_at: DEADLINE,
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
          vars: expect.objectContaining({ dueAt: LAST_INSTANT.toISOString() }),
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
          occurrenceId: `${String(row._id)}:${LAST_INSTANT.toISOString()}`,
          vars: expect.objectContaining({ dueAt: LAST_INSTANT.toISOString() }),
        }),
      );
    });

    it('given a request whose deadline notice is sent again, with a MyCashback half > then the deadline notice amount is the full amount less the fee', async () => {
      const row = awaitingRow({
        amount_net: 500,
        payout_correction_expires_at: DEADLINE,
        payout_correction_noticed_at: null,
      });
      retryRows = [row];
      companionsByParent.set(String(row._id), [
        {
          _id: new Types.ObjectId(),
          parent_withdraw_id: row._id,
          status: AWAITING,
          amount_total: 40,
          mycashback_voided_at: null,
        },
      ]);

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ noticed: 1 });
      // 500 + 40 - 10 fee, as the first notice names it.
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_requested',
          vars: expect.objectContaining({ amount: '530.00' }),
        }),
      );
    });

    it('given a request whose deadline notice is sent again, with a voided MyCashback half beside a live one > then the notice leaves the voided half out', async () => {
      const row = awaitingRow({
        payout_correction_expires_at: DEADLINE,
        payout_correction_noticed_at: null,
      });
      retryRows = [row];
      companionsByParent.set(String(row._id), [
        {
          _id: new Types.ObjectId(),
          parent_withdraw_id: row._id,
          status: AWAITING,
          amount_total: 40,
          mycashback_voided_at: null,
        },
        {
          _id: new Types.ObjectId(),
          parent_withdraw_id: row._id,
          status: 'pending',
          amount_total: 25,
          mycashback_voided_at: new Date('2026-10-01T00:00:00.000Z'),
        },
      ]);

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ noticed: 1 });
      // 500 + 40 - 10 fee, as the stamp pass names it: the voided 25 is not
      // paid, so it is not named.
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_requested',
          vars: expect.objectContaining({ amount: '530.00' }),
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
        notice_failed: 0,
        notice_no_channel: 0,
        reminded: 0,
        remind_unsent: 0,
        expired: 1,
        refused: 0,
        blocked: 0,
        skipped: 0,
        clock_cleared: 0,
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

  describe('day-12 reminder (#3473 slice 2)', () => {
    /** Due 13 Nov 00:00 Bangkok, 3 days 13 h 50 min after NOW: the last day is 12 Nov. */
    const SOON = new Date('2026-11-12T17:00:00.000Z');
    const SOON_LAST_INSTANT = new Date(SOON.getTime() - 1);
    const remindable = (overrides: Record<string, unknown> = {}) =>
      awaitingRow({
        payout_correction_expires_at: SOON,
        payout_correction_noticed_at: new Date(SOON.getTime() - WINDOW_MS),
        payout_correction_reminded_at: null,
        ...overrides,
      });

    it('given a noticed request within 4 days of its deadline > then it is claimed with a compare-and-set, then reminded once with its last day', async () => {
      const row = remindable();
      remindRows = [row];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({
        reminded: 1,
        remind_unsent: 0,
        expired: 0,
      });
      expect(withdrawModel.updateOne).toHaveBeenCalledTimes(1);
      expect(withdrawModel.updateOne).toHaveBeenCalledWith(
        {
          _id: row._id,
          status: AWAITING,
          method: 'bank_transfer',
          payout_correction_expires_at: SOON,
          payout_correction_noticed_at: { $ne: null },
          payout_correction_reminded_at: null,
          payout_correction_requested_at: row.payout_correction_requested_at,
        },
        { $set: { payout_correction_reminded_at: NOW } },
      );
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_reminder',
          userId: String(row.user_id),
          occurrenceId: `${String(row._id)}:${SOON_LAST_INSTANT.toISOString()}`,
          vars: expect.objectContaining({
            dueAt: SOON_LAST_INSTANT.toISOString(),
            currency: 'THB',
            reference: String(row._id),
          }),
        }),
      );
      // Claimed before it is sent, so a rerun can never send it twice.
      expect(withdrawModel.updateOne.mock.invocationCallOrder[0]).toBeLessThan(
        notifications.dispatch.mock.invocationCallOrder[0],
      );
    });

    it('given a request already reminded > then a rerun claims and sends nothing', async () => {
      remindRows = [
        remindable({
          payout_correction_reminded_at: new Date(NOW.getTime() - DAY_MS),
        }),
      ];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ reminded: 0, remind_unsent: 0 });
      expect(withdrawModel.updateOne).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given another run claimed it first > then nothing is sent', async () => {
      remindRows = [remindable()];
      withdrawModel.updateOne.mockReturnValueOnce(
        query({ matchedCount: 0, modifiedCount: 0 }),
      );

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ reminded: 0, skipped: 1 });
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given a deadline more than 4 days away > then no reminder yet', async () => {
      remindRows = [
        remindable({
          payout_correction_expires_at: new Date('2026-11-13T17:00:00.000Z'),
        }),
      ];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ reminded: 0 });
      expect(withdrawModel.updateOne).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given a deadline already passed > then no reminder, ever after the deadline', async () => {
      const passed = new Date(NOW.getTime() - 60 * 1000);
      remindRows = [
        remindable({
          payout_correction_expires_at: passed,
          payout_correction_noticed_at: new Date(passed.getTime() - WINDOW_MS),
        }),
      ];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ reminded: 0 });
      expect(withdrawModel.updateOne).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given a request whose deadline notice never went out > then no reminder', async () => {
      remindRows = [remindable({ payout_correction_noticed_at: null })];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ reminded: 0 });
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given a member with no verified email > then no reminder, and the held clock clear drops the reminder stamp too', async () => {
      const row = remindable();
      remindRows = [row];
      accounts.set(String(row.user_id), {
        email: 'member@example.com',
        email_verified: false,
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ reminded: 0, remind_unsent: 0 });
      expect(notifications.dispatch).not.toHaveBeenCalled();
      expect(withdrawModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: row._id }),
        {
          $unset: {
            payout_correction_expires_at: '',
            payout_correction_noticed_at: '',
            payout_correction_reminded_at: '',
          },
        },
      );
    });

    it('given the send fails > then the claim stays, it counts as unsent, and it is not retried', async () => {
      remindRows = [remindable()];
      notifications.dispatch.mockResolvedValueOnce({ status: 'failed' });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ reminded: 0, remind_unsent: 1 });
      // Only the claim: nothing un-claims it.
      expect(withdrawModel.updateOne).toHaveBeenCalledTimes(1);
    });

    it('given a dry run > then it counts the reminders due and writes or sends nothing', async () => {
      remindRows = [
        remindable(),
        remindable({
          payout_correction_reminded_at: new Date(NOW.getTime() - DAY_MS),
        }),
      ];

      const result = await service.sweep({ apply: false, now: NOW });

      expect(result).toMatchObject({ reminded: 1, remind_unsent: 0 });
      expect(withdrawModel.updateOne).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given a MyCashback half with the request > then the reminder names the full amount less the fee, as the expiry notice does', async () => {
      const row = remindable();
      remindRows = [row];
      companionsByParent.set(String(row._id), [
        {
          _id: new Types.ObjectId(),
          parent_withdraw_id: row._id,
          status: AWAITING,
          amount_total: 40,
          mycashback_voided_at: null,
        },
      ]);

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ reminded: 1 });
      // 500 + 40 - 10 fee, the same wire amount the expiry notice names.
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_reminder',
          vars: expect.objectContaining({ amount: '530.00' }),
        }),
      );
    });

    it('given one reminder claim throws > then that request is left for the next run, the next one is still reminded, and the expiry pass still runs', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const claimFails = remindable();
      const claimed = remindable();
      remindRows = [claimFails, claimed];
      const dueAt = new Date(NOW.getTime() - 60 * 60 * 1000);
      const due = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: new Date(dueAt.getTime() - WINDOW_MS),
      });
      expireRows = [due];
      casResultById.set(String(due._id), { ...due, status: 'rejected' });
      withdrawModel.updateOne.mockImplementation(
        (filter: Record<string, any>) =>
          String(filter._id) === String(claimFails._id)
            ? {
                exec: jest
                  .fn()
                  .mockRejectedValue(new Error('primary stepped down')),
              }
            : query({ matchedCount: 1, modifiedCount: 1 }),
      );

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ reminded: 1, expired: 1 });
      const remindedMembers = notifications.dispatch.mock.calls
        .map(([input]) => input)
        .filter((input) => input.event === 'withdrawal.payout_details_reminder')
        .map((input) => input.userId);
      expect(remindedMembers).toEqual([String(claimed.user_id)]);
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_expired',
          userId: String(due.user_id),
        }),
      );
      // Logged, and left for the next daily run to claim again.
      expect(
        error.mock.calls.some(([message]) =>
          String(message).includes('a reminder could not be claimed'),
        ),
      ).toBe(true);
      error.mockRestore();
    });

    it('given a dry run and reminders due to members with no verified email or no account > then it counts only the reminder the real run sends', async () => {
      const unverified = new Types.ObjectId();
      const noAccount = new Types.ObjectId();
      accounts.set(String(unverified), {
        email: 'member@example.com',
        email_verified: false,
      });
      accounts.set(String(noAccount), null);
      const emailable = remindable();
      remindRows = [
        emailable,
        remindable({ user_id: unverified }),
        remindable({ user_id: noAccount }),
      ];

      const preview = await service.sweep({ apply: false, now: NOW });

      expect(preview).toMatchObject({ reminded: 1, remind_unsent: 0 });
      expect(notifications.dispatch).not.toHaveBeenCalled();

      // The real run reminds that same one request, and no held member.
      const real = await service.sweep({ apply: true, now: NOW });

      expect(real.reminded).toBe(preview.reminded);
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_reminder',
          userId: String(emailable.user_id),
        }),
      );
    });
  });

  describe('expiry guard', () => {
    it('given a deadline set less than 15 days after the notice > then the request is refused, its notice is cleared so the next run sends a fresh one, and ops is told', async () => {
      const dueAt = new Date(NOW.getTime() - 60 * 60 * 1000);
      // Noticed 10 days before the deadline: too little notice.
      const noticedEarly = new Date(dueAt.getTime() - 10 * DAY_MS);
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedEarly,
      });
      expireRows = [row];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 0, refused: 1 });
      expect(connection.startSession).not.toHaveBeenCalled();
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
      // The notice is cleared with a compare-and-set on the state it was refused
      // in, so the next run restamps the request and sends a fresh notice.
      expect(withdrawModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: row._id,
          payout_correction_noticed_at: noticedEarly,
        }),
        {
          $unset: {
            payout_correction_noticed_at: '',
            payout_correction_reminded_at: '',
          },
        },
      );
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_expiry_blocked',
          vars: expect.objectContaining({
            blockedReason: expect.stringContaining('sent again'),
          }),
        }),
      );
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
        { returnDocument: 'after', runValidators: true, session },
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
      // Ops hears about the day's endings once, as one digest with no member
      // contact in it.
      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.withdrawal.payout_details_expired',
        occurrenceId: '2026-11-09',
        batchSize: 1,
        vars: { count: '1', items: String(row._id) },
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

    it('given a MyCashback half reserved in another state > then the blocked alert names the request plus the half less the fee', async () => {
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
      // 500 + 40 - 10 fee, the wire amount the notices name. On this row an
      // alert that skipped the fee, or built the amount from amount_net, would
      // name 540.00; one that dropped the half, 490.00.
      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.withdrawal.payout_details_expiry_blocked',
        occurrenceId: `${String(row._id)}:2026-11-09`,
        vars: expect.objectContaining({
          amount: '530.00',
          currency: 'THB',
          method: 'bank_transfer',
          reference: String(row._id),
        }),
      });
    });

    it('given a stored amount_net that is not the total, with a MyCashback half reserved in another state > then the blocked alert still names the total plus the half less the fee', async () => {
      const row = awaitingRow({
        amount_total: 500,
        amount_net: 400,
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
      // Same wire amount as the deadline notice. Reading amount_net here
      // names 430.00.
      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.withdrawal.payout_details_expiry_blocked',
        occurrenceId: `${String(row._id)}:2026-11-09`,
        vars: expect.objectContaining({
          amount: '530.00',
          currency: 'THB',
          method: 'bank_transfer',
          reference: String(row._id),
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

    it('given a voided MyCashback half that never moved with the request > then the request still ends, and the expiry notice leaves the voided half out', async () => {
      // Voided before the ask, so the half stayed pending: an ask moves only
      // live halves. Both job reads leave a voided half out, so it neither
      // blocks the ending nor enters the amount.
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
          amount_total: 25,
          mycashback_voided_at: new Date('2026-10-01T00:00:00.000Z'),
        },
      ]);

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 1, blocked: 0 });
      expect(opsAlerts.dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_expiry_blocked',
        }),
      );
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'withdraw.status_changed',
          metadata: expect.objectContaining({ companion_status_changes: 0 }),
        }),
        session,
      );
      // 500 - 10 fee: the voided 25 is not paid, so it is not named.
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_expired',
          vars: expect.objectContaining({ amount: '490.00' }),
        }),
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
      // Only an ending that could not be confirmed carries the flag. A release
      // that failed leaves the money reserved, so the copy must not say otherwise.
      const blocked = opsAlerts.dispatch.mock.calls
        .map(([input]) => input)
        .find(
          (input) =>
            input.event === 'ops.withdrawal.payout_details_expiry_blocked',
        );
      expect(blocked?.vars).not.toHaveProperty('unconfirmed');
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

  describe('deadline notices that did not go out (H1, L1)', () => {
    it('given the notice fails > then no noticed_at is written, the request is counted, and ops gets one digest', async () => {
      const row = awaitingRow();
      stampRows = [row];
      notifications.dispatch.mockResolvedValueOnce({ status: 'failed' });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({
        stamped: 1,
        noticed: 0,
        notice_failed: 1,
        notice_no_channel: 0,
      });
      // Only the stamp is written: a notice that did not go out is never recorded.
      expect(withdrawModel.updateOne).toHaveBeenCalledTimes(1);
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.withdrawal.payout_details_notice_undelivered',
        occurrenceId: '2026-11-09',
        batchSize: 1,
        vars: {
          count: '1',
          outcomes: 'send failed: 1',
          items: String(row._id),
        },
      });
    });

    it('given the member has no verified email > then the notice counts as no channel, and the request is not ended', async () => {
      stampRows = [awaitingRow()];
      notifications.dispatch.mockResolvedValueOnce({
        status: 'skipped_no_verified_email',
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({
        noticed: 0,
        notice_failed: 0,
        notice_no_channel: 1,
        expired: 0,
      });
      expect(withdrawModel.updateOne).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_notice_undelivered',
          vars: expect.objectContaining({ outcomes: 'no verified email: 1' }),
        }),
      );
    });

    // #5724 slice 3.2: the member's address bounced or complained, so the
    // notice was not sent. Like no verified email: no channel, not a failure,
    // and the digest says why.
    it('given the member address is marked undeliverable > then the notice counts as no channel, the request is not ended, and the digest names it', async () => {
      stampRows = [awaitingRow()];
      notifications.dispatch.mockResolvedValueOnce({
        status: 'skipped_undeliverable',
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({
        noticed: 0,
        notice_failed: 0,
        notice_no_channel: 1,
        expired: 0,
      });
      expect(withdrawModel.updateOne).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_notice_undelivered',
          vars: expect.objectContaining({
            outcomes: 'email address bounced or complained: 1',
          }),
        }),
      );
    });

    it('given a notice that failed in the stamp pass > then the same tick does not send it again', async () => {
      const row = awaitingRow();
      stampRows = [row];
      // The retry pass reads the stamped row back as still unnoticed.
      retryRows = [
        {
          ...row,
          payout_correction_expires_at: DEADLINE,
          payout_correction_noticed_at: null,
        },
      ];
      notifications.dispatch.mockResolvedValueOnce({ status: 'failed' });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        stamped: 1,
        noticed: 0,
        notice_failed: 1,
      });
    });

    it('given a failed notice > then the next tick restarts the deadline from then, and the notice that goes out starts the clock', async () => {
      const row = awaitingRow();
      stampRows = [row];
      notifications.dispatch.mockResolvedValueOnce({ status: 'failed' });

      await service.sweep({ apply: true, now: NOW });

      expect(withdrawModel.updateOne).toHaveBeenCalledTimes(1);
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);

      // The next day the row is still stamped and unnoticed, so the retry pass
      // restamps it from that day and sends the notice.
      const nextDay = new Date(NOW.getTime() + DAY_MS);
      const restarted = new Date('2026-11-25T17:00:00.000Z');
      stampRows = [];
      retryRows = [
        {
          ...row,
          payout_correction_expires_at: DEADLINE,
          payout_correction_noticed_at: null,
        },
      ];
      withdrawModel.updateOne.mockClear();
      notifications.dispatch.mockClear();
      notifications.dispatch.mockResolvedValueOnce({ status: 'sent' });

      const result = await service.sweep({ apply: true, now: nextDay });

      expect(result).toMatchObject({ noticed: 1, notice_failed: 0 });
      expect(withdrawModel.updateOne).toHaveBeenNthCalledWith(
        1,
        {
          _id: row._id,
          status: AWAITING,
          method: 'bank_transfer',
          payout_correction_expires_at: DEADLINE,
          payout_correction_noticed_at: null,
          payout_correction_requested_at: row.payout_correction_requested_at,
        },
        { $set: { payout_correction_expires_at: restarted } },
      );
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          occurrenceId: `${String(row._id)}:${new Date(restarted.getTime() - 1).toISOString()}`,
        }),
      );
      expect(withdrawModel.updateOne).toHaveBeenLastCalledWith(
        {
          _id: row._id,
          status: AWAITING,
          method: 'bank_transfer',
          payout_correction_expires_at: restarted,
          payout_correction_requested_at: row.payout_correction_requested_at,
        },
        { $set: { payout_correction_noticed_at: expect.any(Date) } },
      );
    });

    it('given a notice that was sent > then noticed_at is taken after the send, not at the tick start', async () => {
      // A tick a day in the past, so the time of the send cannot equal it.
      const tick = new Date(Date.now() - DAY_MS);
      stampRows = [awaitingRow()];
      const before = Date.now();

      await service.sweep({ apply: true, now: tick });

      const after = Date.now();
      const writes = withdrawModel.updateOne.mock.calls;
      const noticed = writes[writes.length - 1][1].$set
        .payout_correction_noticed_at as Date;
      expect(noticed.getTime()).toBeGreaterThanOrEqual(before);
      expect(noticed.getTime()).toBeLessThanOrEqual(after);
    });

    it('given every notice goes out > then no undelivered digest is raised', async () => {
      stampRows = [awaitingRow(), awaitingRow()];

      await service.sweep({ apply: true, now: NOW });

      expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    it('given a read fails after a notice did not go out > then ops still gets the digest for it, and the tick still reports the failure', async () => {
      const row = awaitingRow();
      stampRows = [row];
      notifications.dispatch.mockResolvedValueOnce({ status: 'failed' });
      const realFind = withdrawModel.find;
      // The retry pass's read fails after the stamp pass has already failed to send.
      withdrawModel.find = jest.fn((filter: Record<string, any>) => {
        if (filter.payout_correction_expires_at?.$ne !== undefined) {
          throw new Error('read failed');
        }
        return realFind(filter);
      });

      await expect(service.sweep({ apply: true, now: NOW })).rejects.toThrow(
        'read failed',
      );
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_notice_undelivered',
          vars: expect.objectContaining({ items: String(row._id) }),
        }),
      );
    });
  });

  describe('deadline day (M1)', () => {
    it('given a deadline notice > then the deadline is the end of the stated Bangkok day, and the day shown is the one before the first tick that may end the request', async () => {
      stampRows = [awaitingRow()];

      await service.sweep({ apply: true, now: NOW });

      const notice = notifications.dispatch.mock.calls[0][0];
      const expiresAt = withdrawModel.updateOne.mock.calls[0][1].$set
        .payout_correction_expires_at as Date;
      expect(expiresAt.toISOString()).toBe('2026-11-24T17:00:00.000Z');
      // The notice carries the last instant of the stated day: 24 Nov in Bangkok.
      expect(notice.vars.dueAt).toBe('2026-11-24T16:59:59.999Z');
      expect(bangkokDayKey(new Date(notice.vars.dueAt))).toBe('2026-11-24');
      // 06:10 on 24 Nov Bangkok is still before the deadline. 06:10 on 25 Nov
      // Bangkok is the first daily tick allowed to end the request.
      expect(new Date('2026-11-23T23:10:00.000Z').getTime()).toBeLessThan(
        expiresAt.getTime(),
      );
      expect(
        new Date('2026-11-24T23:10:00.000Z').getTime(),
      ).toBeGreaterThanOrEqual(expiresAt.getTime());
      // Each locale shows that same day.
      const shown = (locale: 'en' | 'th' | 'vi') =>
        renderNotificationCopy(
          'withdrawal.payout_details_requested',
          notice.vars,
          locale,
        ).text;
      expect(shown('en')).toContain('24 Nov 2026');
      expect(shown('th')).toContain('24 พ.ย. 2569');
      expect(shown('vi')).toContain('24 thg 11, 2026');
    });
  });

  describe('one digest per tick (L5)', () => {
    const dueAt = new Date(NOW.getTime() - 60 * 60 * 1000);
    const noticedAt = new Date(dueAt.getTime() - WINDOW_MS);

    it('given two requests end on one tick > then ops gets one digest for the Bangkok day, listing both ids', async () => {
      const first = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedAt,
      });
      const second = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedAt,
      });
      expireRows = [first, second];
      casResultById.set(String(first._id), { ...first, status: 'rejected' });
      casResultById.set(String(second._id), { ...second, status: 'rejected' });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 2, blocked: 0 });
      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.withdrawal.payout_details_expired',
        occurrenceId: '2026-11-09',
        batchSize: 2,
        vars: {
          count: '2',
          items: `${String(first._id)}, ${String(second._id)}`,
        },
      });
    });

    it('given 23 requests end on one tick > then the digest lists 20 ids and says 3 more are not listed', async () => {
      const rows = Array.from({ length: 23 }, () =>
        awaitingRow({
          payout_correction_expires_at: dueAt,
          payout_correction_noticed_at: noticedAt,
        }),
      );
      expireRows = rows;
      for (const row of rows) {
        casResultById.set(String(row._id), { ...row, status: 'rejected' });
      }

      await service.sweep({ apply: true, now: NOW });

      const digests = opsAlerts.dispatch.mock.calls.filter(
        ([input]) => input.event === 'ops.withdrawal.payout_details_expired',
      );
      expect(digests).toHaveLength(1);
      expect(digests[0][0].vars).toEqual({
        count: '23',
        items: rows
          .slice(0, 20)
          .map((row) => String(row._id))
          .join(', '),
        overflowCount: '3',
      });
    });

    it('given 22 notices not sent on one tick > then ops gets one digest, listing 20 ids with the overflow count', async () => {
      const rows = Array.from({ length: 22 }, () => awaitingRow());
      stampRows = rows;
      notifications.dispatch.mockResolvedValue({ status: 'failed' });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({
        stamped: 22,
        noticed: 0,
        notice_failed: 22,
      });
      const digests = opsAlerts.dispatch.mock.calls.filter(
        ([input]) =>
          input.event === 'ops.withdrawal.payout_details_notice_undelivered',
      );
      expect(digests).toHaveLength(1);
      expect(digests[0][0]).toEqual({
        event: 'ops.withdrawal.payout_details_notice_undelivered',
        occurrenceId: '2026-11-09',
        batchSize: 22,
        vars: {
          count: '22',
          outcomes: 'send failed: 22',
          items: rows
            .slice(0, 20)
            .map((row) => String(row._id))
            .join(', '),
          overflowCount: '2',
        },
      });
    });

    it('given notices that failed and members with no verified email > then the digest counts each outcome', async () => {
      stampRows = [awaitingRow(), awaitingRow(), awaitingRow()];
      notifications.dispatch
        .mockResolvedValueOnce({ status: 'failed' })
        .mockResolvedValueOnce({ status: 'skipped_no_verified_email' })
        .mockResolvedValueOnce({ status: 'failed' });

      await service.sweep({ apply: true, now: NOW });

      const digests = opsAlerts.dispatch.mock.calls.filter(
        ([input]) =>
          input.event === 'ops.withdrawal.payout_details_notice_undelivered',
      );
      expect(digests).toHaveLength(1);
      expect(digests[0][0].vars).toMatchObject({
        count: '3',
        outcomes: 'send failed: 2, no verified email: 1',
      });
    });

    it('given undelivered notices on two ticks of one Bangkok day > then both digests name that day, and the next day names another', async () => {
      notifications.dispatch.mockResolvedValue({ status: 'failed' });
      for (const tick of [
        NOW,
        new Date(NOW.getTime() + 2 * 60 * 60 * 1000),
        new Date(NOW.getTime() + DAY_MS),
      ]) {
        stampRows = [awaitingRow()];
        await service.sweep({ apply: true, now: tick });
      }

      const occurrences = opsAlerts.dispatch.mock.calls
        .filter(
          ([input]) =>
            input.event === 'ops.withdrawal.payout_details_notice_undelivered',
        )
        .map(([input]) => input.occurrenceId);
      expect(occurrences).toEqual(['2026-11-09', '2026-11-09', '2026-11-10']);
    });

    it('given requests ended on two ticks of one Bangkok day > then both digests name that day, and the next day names another', async () => {
      for (const tick of [
        NOW,
        new Date(NOW.getTime() + 2 * 60 * 60 * 1000),
        new Date(NOW.getTime() + DAY_MS),
      ]) {
        const row = awaitingRow({
          payout_correction_expires_at: dueAt,
          payout_correction_noticed_at: noticedAt,
        });
        expireRows = [row];
        casResultById.set(String(row._id), { ...row, status: 'rejected' });
        await service.sweep({ apply: true, now: tick });
      }

      const occurrences = opsAlerts.dispatch.mock.calls
        .filter(
          ([input]) => input.event === 'ops.withdrawal.payout_details_expired',
        )
        .map(([input]) => input.occurrenceId);
      expect(occurrences).toEqual(['2026-11-09', '2026-11-09', '2026-11-10']);
    });
  });

  describe('an expiry the driver could not confirm (L2) and refusals (L3)', () => {
    const dueAt = new Date(NOW.getTime() - 60 * 60 * 1000);
    const noticedAt = new Date(dueAt.getTime() - WINDOW_MS);

    it('given the commit landed though the driver raised > then the member is told it expired, it counts as expired, and ops is not told it is blocked', async () => {
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedAt,
      });
      expireRows = [row];
      session.withTransaction.mockRejectedValueOnce(
        new ConflictException('conflict'),
      );
      const reread = query({
        ...row,
        status: 'rejected',
        rejection_code: 'payout_details_expired',
      });
      withdrawModel.findById.mockReturnValueOnce(reread);

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 1, blocked: 0 });
      expect(withdrawModel.findById).toHaveBeenCalledWith(row._id);
      expect(reread.read).toHaveBeenCalledWith('primary');
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_expired',
          occurrenceId: String(row._id),
        }),
      );
      expect(opsAlerts.dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_expiry_blocked',
        }),
      );
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_expired',
          vars: { count: '1', items: String(row._id) },
        }),
      );
    });

    it('given the re-read finds the request moved on to another deadline > then it is blocked, as before', async () => {
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedAt,
      });
      expireRows = [row];
      session.withTransaction.mockRejectedValueOnce(
        new ConflictException('conflict'),
      );
      withdrawModel.findById.mockReturnValueOnce(
        query({
          ...row,
          status: 'rejected',
          rejection_code: 'payout_details_expired',
          payout_correction_expires_at: new Date(dueAt.getTime() + 1000),
        }),
      );

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 0, blocked: 1 });
      expect(notifications.dispatch).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_expiry_blocked',
        }),
      );
    });

    it('given a request the guard refuses > then its id is logged and ops is alerted once for the day', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: new Date(dueAt.getTime() - 10 * DAY_MS),
      });
      expireRows = [row];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 0, refused: 1 });
      expect(
        warn.mock.calls.some(([message]) =>
          String(message).includes(String(row._id)),
        ),
      ).toBe(true);
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.withdrawal.payout_details_expiry_blocked',
        occurrenceId: `${String(row._id)}:2026-11-09`,
        vars: expect.objectContaining({
          reference: String(row._id),
          blockedReason: expect.stringContaining('notice'),
        }),
      });
      warn.mockRestore();
    });

    it('given a request the guard refuses, with a MyCashback half > then the blocked alert names the request plus the half less the fee', async () => {
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: new Date(dueAt.getTime() - 10 * DAY_MS),
      });
      expireRows = [row];
      companionsByParent.set(String(row._id), [
        {
          _id: new Types.ObjectId(),
          parent_withdraw_id: row._id,
          status: AWAITING,
          amount_total: 40,
          mycashback_voided_at: null,
        },
      ]);

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 0, refused: 1 });
      // The refusal sends the same alert, with the same wire amount:
      // 500 + 40 - 10 fee.
      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.withdrawal.payout_details_expiry_blocked',
        occurrenceId: `${String(row._id)}:2026-11-09`,
        vars: expect.objectContaining({
          amount: '530.00',
          currency: 'THB',
          method: 'bank_transfer',
          reference: String(row._id),
        }),
      });
    });
  });

  describe('dry run totals (L4)', () => {
    it('given more than 500 awaiting requests > then the dry run reports the true totals, leaving out the requests whose member has no channel', async () => {
      const unverifiedMember = new Types.ObjectId();
      accounts.set(String(unverifiedMember), {
        email: 'member@example.com',
        email_verified: false,
      });
      stampRows = [
        ...Array.from({ length: 600 }, () => awaitingRow()),
        ...Array.from({ length: 4 }, () =>
          awaitingRow({ user_id: unverifiedMember }),
        ),
        awaitingRow({ user_id: undefined }),
      ];

      const result = await service.sweep({ apply: false, now: NOW });

      expect(result).toMatchObject({
        stamped: 600,
        noticed: 600,
        notice_failed: 0,
        notice_no_channel: 5,
      });
      expect(withdrawModel.updateOne).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });
  });

  describe('no verified email or no account (option B, #3473)', () => {
    const dueAt = new Date(NOW.getTime() - 60 * 60 * 1000);
    const noticedAt = new Date(dueAt.getTime() - WINDOW_MS);
    const NEXT_DAY = new Date(NOW.getTime() + DAY_MS);

    it('given a member with no verified email > then the request is not stamped or sent a notice, and it is counted and listed', async () => {
      const row = awaitingRow();
      stampRows = [row];
      accounts.set(String(row.user_id), {
        email: 'member@example.com',
        email_verified: false,
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({
        stamped: 0,
        noticed: 0,
        notice_failed: 0,
        notice_no_channel: 1,
      });
      expect(withdrawModel.updateOne).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.withdrawal.payout_details_notice_undelivered',
        occurrenceId: '2026-11-09',
        batchSize: 1,
        vars: {
          count: '1',
          outcomes: 'no verified email: 1',
          items: String(row._id),
        },
      });
    });

    it('given a member with no account > then the request is not stamped or sent a notice, and it is counted and listed', async () => {
      const row = awaitingRow();
      stampRows = [row];
      accounts.set(String(row.user_id), null);

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({
        stamped: 0,
        noticed: 0,
        notice_no_channel: 1,
      });
      expect(withdrawModel.updateOne).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_notice_undelivered',
          vars: expect.objectContaining({
            outcomes: 'no account: 1',
            items: String(row._id),
          }),
        }),
      );
    });

    it('given a member who verifies an email later > then the next run stamps the request and notifies the member', async () => {
      const row = awaitingRow();
      stampRows = [row];
      accounts.set(String(row.user_id), {
        email: 'member@example.com',
        email_verified: false,
      });
      await service.sweep({ apply: true, now: NOW });
      expect(withdrawModel.updateOne).not.toHaveBeenCalled();

      // The member verifies. An account that is not in the map is verified.
      accounts.delete(String(row.user_id));
      const result = await service.sweep({ apply: true, now: NEXT_DAY });

      expect(result).toMatchObject({
        stamped: 1,
        noticed: 1,
        notice_no_channel: 0,
      });
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_requested',
        }),
      );
    });

    it('given the send reports no verified email after the check > then no noticed_at is written, and the next run holds the request without a send', async () => {
      const row = awaitingRow();
      stampRows = [row];
      notifications.dispatch.mockResolvedValueOnce({
        status: 'skipped_no_verified_email',
      });

      const first = await service.sweep({ apply: true, now: NOW });

      expect(first).toMatchObject({
        stamped: 1,
        noticed: 0,
        notice_no_channel: 1,
      });
      // Only the stamp was written: the notice that did not go out is not recorded.
      expect(withdrawModel.updateOne).toHaveBeenCalledTimes(1);

      // The next run finds the member still without a verified email. The
      // pre-check holds the request: no restamp, no send.
      accounts.set(String(row.user_id), {
        email: 'member@example.com',
        email_verified: false,
      });
      stampRows = [];
      retryRows = [
        {
          ...row,
          payout_correction_expires_at: DEADLINE,
          payout_correction_noticed_at: null,
        },
      ];
      withdrawModel.updateOne.mockClear();
      notifications.dispatch.mockClear();

      const next = await service.sweep({ apply: true, now: NEXT_DAY });

      expect(next).toMatchObject({ noticed: 0, notice_no_channel: 1 });
      // The held request still has its deadline, so the clock is cleared with a
      // compare-and-set. Nothing is restamped and nothing is sent.
      expect(withdrawModel.updateOne).toHaveBeenCalledTimes(1);
      expect(withdrawModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: row._id,
          payout_correction_expires_at: DEADLINE,
        }),
        {
          $unset: {
            payout_correction_expires_at: '',
            payout_correction_noticed_at: '',
            payout_correction_reminded_at: '',
          },
        },
      );
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given a request stamped earlier whose member has no verified email now > then it is not restamped, sent a notice, or ended', async () => {
      const row = awaitingRow();
      accounts.set(String(row.user_id), {
        email: 'member@example.com',
        email_verified: false,
      });
      retryRows = [
        {
          ...row,
          payout_correction_expires_at: DEADLINE,
          payout_correction_noticed_at: null,
        },
      ];

      const result = await service.sweep({ apply: true, now: NEXT_DAY });

      expect(result).toMatchObject({
        noticed: 0,
        notice_no_channel: 1,
        expired: 0,
      });
      // The clock is cleared with a compare-and-set; nothing is restamped.
      expect(withdrawModel.updateOne).toHaveBeenCalledTimes(1);
      expect(withdrawModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: row._id,
          payout_correction_expires_at: DEADLINE,
        }),
        {
          $unset: {
            payout_correction_expires_at: '',
            payout_correction_noticed_at: '',
            payout_correction_reminded_at: '',
          },
        },
      );
      expect(notifications.dispatch).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_notice_undelivered',
          vars: expect.objectContaining({ outcomes: 'no verified email: 1' }),
        }),
      );
    });

    it('given a due request whose member has no verified email > then it is held: not ended, not refused, and listed', async () => {
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedAt,
      });
      accounts.set(String(row.user_id), {
        email: 'member@example.com',
        email_verified: false,
      });
      expireRows = [row];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({
        expired: 0,
        refused: 0,
        notice_no_channel: 1,
      });
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_notice_undelivered',
          vars: expect.objectContaining({ outcomes: 'no verified email: 1' }),
        }),
      );
    });

    it('given a due request whose member has no account > then it is held: not ended, not refused, and listed', async () => {
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: noticedAt,
      });
      accounts.set(String(row.user_id), null);
      expireRows = [row];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({
        expired: 0,
        refused: 0,
        notice_no_channel: 1,
      });
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_notice_undelivered',
          vars: expect.objectContaining({ outcomes: 'no account: 1' }),
        }),
      );
    });

    it('given a late request with no verified email in both the retry and the expiry selections > then it is counted once', async () => {
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: null,
      });
      accounts.set(String(row.user_id), {
        email: 'member@example.com',
        email_verified: false,
      });
      retryRows = [row];
      expireRows = [row];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({
        notice_no_channel: 1,
        refused: 0,
        expired: 0,
      });
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_notice_undelivered',
          vars: expect.objectContaining({ count: '1' }),
        }),
      );
    });
  });

  describe('held requests never starve the reads (R2-M1, R2-L1)', () => {
    const digestOf = () =>
      opsAlerts.dispatch.mock.calls.find(
        ([input]) =>
          input.event === 'ops.withdrawal.payout_details_notice_undelivered',
      )?.[0];

    it('given 500 held requests older than one request whose member can be emailed > then that request is stamped, and the digest reports the true held total', async () => {
      const heldMember = new Types.ObjectId();
      accounts.set(String(heldMember), {
        email: 'member@example.com',
        email_verified: false,
      });
      const held = Array.from({ length: 500 }, () =>
        awaitingRow({ user_id: heldMember }),
      );
      const reachable = awaitingRow();
      stampRows = [...held, reachable];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({
        stamped: 1,
        noticed: 1,
        notice_no_channel: 500,
      });
      // Two writes: the reachable request's stamp and its notice. The held
      // requests were left out of the read, so none of them was written.
      expect(withdrawModel.updateOne).toHaveBeenCalledTimes(2);
      const digest = digestOf();
      expect(digest.vars).toMatchObject({
        count: '500',
        outcomes: 'no verified email: 500',
        overflowCount: '480',
      });
      const listed = String(digest.vars.items).split(', ');
      expect(listed).toHaveLength(20);
      expect(listed[0]).toBe(String(held[0]._id));
    });

    it('given a failed send and held requests on one tick > then the digest names the failed request first, and the held ones after it', async () => {
      const heldMember = new Types.ObjectId();
      accounts.set(String(heldMember), {
        email: 'member@example.com',
        email_verified: false,
      });
      const held = Array.from({ length: 3 }, () =>
        awaitingRow({ user_id: heldMember }),
      );
      const failing = awaitingRow();
      stampRows = [...held, failing];
      notifications.dispatch.mockResolvedValueOnce({ status: 'failed' });

      await service.sweep({ apply: true, now: NOW });

      const digest = digestOf();
      expect(digest.vars).toMatchObject({
        count: '4',
        outcomes: 'send failed: 1, no verified email: 3',
      });
      const listed = String(digest.vars.items).split(', ');
      expect(listed[0]).toBe(String(failing._id));
      expect(listed.slice(1)).toEqual(held.map((row) => String(row._id)));
    });
  });

  describe('a held request keeps no clock (R2-L2)', () => {
    it('given a request that already has a deadline and notice when its member has no verified email > then the clock is cleared with a compare-and-set, and nothing is sent', async () => {
      const row = awaitingRow({
        payout_correction_expires_at: DEADLINE,
        payout_correction_noticed_at: NOW,
      });
      accounts.set(String(row.user_id), {
        email: 'member@example.com',
        email_verified: false,
      });
      stampRows = [row];

      const result = await service.sweep({ apply: true, now: NOW });

      expect(withdrawModel.updateOne).toHaveBeenCalledWith(
        {
          _id: row._id,
          status: AWAITING,
          method: 'bank_transfer',
          payout_correction_expires_at: DEADLINE,
          payout_correction_noticed_at: NOW,
          payout_correction_requested_at: row.payout_correction_requested_at,
        },
        {
          $unset: {
            payout_correction_expires_at: '',
            payout_correction_noticed_at: '',
            payout_correction_reminded_at: '',
          },
        },
      );
      expect(result).toMatchObject({
        stamped: 0,
        noticed: 0,
        expired: 0,
        notice_no_channel: 1,
      });
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given a request noticed, then held, then verified > then it gets a fresh stamp and notice, not an expiry', async () => {
      const row = awaitingRow();
      stampRows = [row];
      await service.sweep({ apply: true, now: NOW });
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);

      // Five days on, the address is removed. The request is held, and its clock
      // is cleared.
      accounts.set(String(row.user_id), {
        email: 'member@example.com',
        email_verified: false,
      });
      expireRows = [
        {
          ...row,
          payout_correction_expires_at: DEADLINE,
          payout_correction_noticed_at: NOW,
        },
      ];
      stampRows = [];
      withdrawModel.updateOne.mockClear();
      notifications.dispatch.mockClear();
      await service.sweep({
        apply: true,
        now: new Date(NOW.getTime() + 5 * DAY_MS),
      });
      expect(withdrawModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: row._id }),
        {
          $unset: {
            payout_correction_expires_at: '',
            payout_correction_noticed_at: '',
            payout_correction_reminded_at: '',
          },
        },
      );
      expect(notifications.dispatch).not.toHaveBeenCalled();

      // Twenty days on, past the old deadline, the member verifies. The cleared
      // request is stamped and noticed afresh. It does not end.
      accounts.delete(String(row.user_id));
      expireRows = [];
      stampRows = [
        {
          ...row,
          payout_correction_expires_at: null,
          payout_correction_noticed_at: null,
        },
      ];
      withdrawModel.updateOne.mockClear();
      notifications.dispatch.mockClear();
      const result = await service.sweep({
        apply: true,
        now: new Date(NOW.getTime() + 20 * DAY_MS),
      });

      expect(result).toMatchObject({ stamped: 1, noticed: 1, expired: 0 });
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawal.payout_details_requested',
        }),
      );
    });
  });

  describe('an overdue request that was never noticed (R2-L5)', () => {
    it('given a stamped request that was never noticed and is overdue > then the dry run counts it neither as expired nor as refused', async () => {
      const dueAt = new Date(NOW.getTime() - 60 * 60 * 1000);
      expireRows = [
        awaitingRow({
          payout_correction_expires_at: dueAt,
          payout_correction_noticed_at: null,
        }),
      ];

      const result = await service.sweep({ apply: false, now: NOW });

      expect(result).toMatchObject({ expired: 0, refused: 0 });
    });
  });

  describe('clock clears are counted and previewed (R3-L2)', () => {
    it('given a held request with a clock and a refused notice > then the dry run counts both clears, and the real run makes the same count', async () => {
      const heldRow = awaitingRow({
        payout_correction_expires_at: DEADLINE,
        payout_correction_noticed_at: NOW,
      });
      accounts.set(String(heldRow.user_id), {
        email: 'member@example.com',
        email_verified: false,
      });
      const dueAt = new Date(NOW.getTime() - 60 * 60 * 1000);
      const refusedRow = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: new Date(dueAt.getTime() - 10 * DAY_MS),
      });
      stampRows = [heldRow];
      expireRows = [refusedRow];

      const preview = await service.sweep({ apply: false, now: NOW });
      expect(preview).toMatchObject({ clock_cleared: 2, refused: 1 });
      expect(withdrawModel.updateOne).not.toHaveBeenCalled();

      const result = await service.sweep({ apply: true, now: NOW });
      expect(result).toMatchObject({ clock_cleared: 2, refused: 1 });
    });

    it('given an overdue request that was never noticed > then no clock is cleared, in the real run or the dry run', async () => {
      const dueAt = new Date(NOW.getTime() - 60 * 60 * 1000);
      expireRows = [
        awaitingRow({
          payout_correction_expires_at: dueAt,
          payout_correction_noticed_at: null,
        }),
      ];

      const preview = await service.sweep({ apply: false, now: NOW });
      expect(preview.clock_cleared).toBe(0);

      const result = await service.sweep({ apply: true, now: NOW });
      expect(result.clock_cleared).toBe(0);
      expect(withdrawModel.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('an ending that cannot be confirmed (R2-L6)', () => {
    it('given the primary re-read itself fails after a commit attempt > then ops is told the ending could not be confirmed, and the member is not told', async () => {
      const dueAt = new Date(NOW.getTime() - 60 * 60 * 1000);
      const row = awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: new Date(dueAt.getTime() - WINDOW_MS),
      });
      expireRows = [row];
      session.withTransaction.mockRejectedValueOnce(
        new ConflictException('conflict'),
      );
      const reread = query(null);
      reread.exec = jest.fn().mockRejectedValue(new Error('read failed'));
      withdrawModel.findById.mockReturnValueOnce(reread);

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ expired: 0, blocked: 1 });
      expect(notifications.dispatch).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_expiry_blocked',
          vars: expect.objectContaining({
            blockedReason:
              'The ending could not be confirmed. Open the request to check whether it is still reserved.',
            unconfirmed: 'yes',
          }),
        }),
      );
    });
  });

  describe('the scheduler write fence (#6358 Part 2 B)', () => {
    const dueAt = new Date(NOW.getTime() - 60 * 60 * 1000);
    const dueRow = () =>
      awaitingRow({
        payout_correction_expires_at: dueAt,
        payout_correction_noticed_at: new Date(dueAt.getTime() - WINDOW_MS),
      });

    it('given the run lost the lock > then the ending writes nothing and the sweep ends, with no blocked count and no alert', async () => {
      const rows = [dueRow(), dueRow()];
      expireRows = rows;
      const fence: WriteFence = {
        assertInSession: jest.fn().mockRejectedValue(new WriteFenceLostError()),
        assertHeld: jest.fn(),
      };

      // The session stand-in rethrows what the callback threw, as the driver
      // does after it aborts.
      await expect(
        runWithWriteFence(fence, () =>
          service.sweep({ apply: true, now: NOW }),
        ),
      ).rejects.toThrow(WriteFenceLostError);

      expect(fence.assertInSession).toHaveBeenCalledTimes(1);
      expect(fence.assertInSession).toHaveBeenCalledWith(session);
      expect(connection.startSession).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(withdrawModel.updateMany).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      // Not read back as a failed ending: nothing could have committed.
      expect(withdrawModel.findById).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given the run holds the lock > then the fence check is the first write of each ending, in its session', async () => {
      const row = dueRow();
      expireRows = [row];
      casResultById.set(String(row._id), {
        ...row,
        status: 'rejected',
        rejection_code: 'payout_details_expired',
      });
      const fence: WriteFence = {
        assertInSession: jest.fn().mockResolvedValue(undefined),
        assertHeld: jest.fn(),
      };

      const result = await runWithWriteFence(fence, () =>
        service.sweep({ apply: true, now: NOW }),
      );

      expect(result).toMatchObject({ expired: 1, blocked: 0 });
      expect(fence.assertInSession).toHaveBeenCalledTimes(1);
      expect(fence.assertInSession).toHaveBeenCalledWith(session);
      expect(
        (fence.assertInSession as jest.Mock).mock.invocationCallOrder[0],
      ).toBeLessThan(
        withdrawModel.findOneAndUpdate.mock.invocationCallOrder[0],
      );
      // A plain read is never the check: only the transaction's write is.
      expect(fence.assertHeld).not.toHaveBeenCalled();
    });

    it('given any other error in the ending > then it is still counted and alerted as blocked', async () => {
      const row = dueRow();
      expireRows = [row];
      const fence: WriteFence = {
        assertInSession: jest.fn().mockResolvedValue(undefined),
        assertHeld: jest.fn(),
      };
      session.withTransaction.mockRejectedValueOnce(new Error('write failed'));

      const result = await runWithWriteFence(fence, () =>
        service.sweep({ apply: true, now: NOW }),
      );

      expect(result).toMatchObject({ expired: 0, blocked: 1 });
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_expiry_blocked',
          vars: expect.objectContaining({
            blockedReason:
              'The reservation could not be released; nothing was changed.',
          }),
        }),
      );
    });

    it('given the fence check itself fails (a time limit, the network) > then the request is blocked with that reason, not as a failed release', async () => {
      const row = dueRow();
      expireRows = [row];
      const timeLimit = Object.assign(
        new Error('operation exceeded time limit'),
        { code: 50 },
      );
      const fence: WriteFence = {
        assertInSession: jest.fn().mockRejectedValue(timeLimit),
        assertHeld: jest.fn(),
      };

      const result = await runWithWriteFence(fence, () =>
        service.sweep({ apply: true, now: NOW }),
      );

      expect(result).toMatchObject({ expired: 0, blocked: 1 });
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.payout_details_expiry_blocked',
          vars: expect.objectContaining({
            blockedReason:
              'The scheduler lock could not be checked, so nothing was changed. The next daily run tries again.',
          }),
        }),
      );
    });

    it('given the run lost the lock after it stamped a request > then the refusal carries what the tick did before it', async () => {
      stampRows = [awaitingRow()];
      expireRows = [dueRow()];
      const fence: WriteFence = {
        assertInSession: jest.fn().mockRejectedValue(new WriteFenceLostError()),
        assertHeld: jest.fn(),
      };

      const refused = await runWithWriteFence(fence, () =>
        service.sweep({ apply: true, now: NOW }),
      ).catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(PayoutDetailsExpiryFenceRefusedError);
      expect(refused).toBeInstanceOf(WriteFenceLostError);
      expect((refused as PayoutDetailsExpiryFenceRefusedError).counts).toEqual(
        expect.objectContaining({
          stamped: 1,
          noticed: 1,
          expired: 0,
          blocked: 0,
        }),
      );
    });
  });
});
