import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { WithdrawalsBrakeError } from 'src/withdraw/withdraw-gate';

import { PayoutDetailsExpiryCron } from './payout-details-expiry.cron';
import { MongoPayoutDetailsExpiryAdapter } from './payout-details-expiry.mongo.adapter';
import {
  PayoutDetailsExpiryBrakeError,
  PayoutDetailsExpiryService,
} from './payout-details-expiry.service';

/**
 * #6758: the payout-details expiry is a worker job (CRON_ENABLED owner). The
 * master brake already stopped it at the start of a tick; it now also reads
 * the brake before every row of every pass and as the last step of each
 * ending's transaction, so a brake set while a tick runs ends it before the
 * next row is touched and an ending in flight commits nothing.
 *
 * Unit level, with stand-in models. The same cases on a real replica set,
 * with the rollback, are in payout-details-expiry.brake.mongo.spec.ts.
 */

const NOW = new Date('2026-11-18T03:10:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const AWAITING = 'awaiting_payout_details';

type Row = Record<string, any>;
type Pass = 'stamp' | 'retry' | 'remind' | 'expire' | 'clear';

/** A chainable query stand-in that resolves to `value`. */
function query(value: unknown) {
  const chain: Record<string, unknown> = {};
  for (const method of ['sort', 'limit', 'lean', 'select', 'session', 'read']) {
    chain[method] = () => chain;
  }
  chain.exec = async () => value;
  return chain;
}

/** Two rows of one member that only `pass` acts on. */
function rowsFor(pass: Pass, userId: Types.ObjectId): Row[] {
  const base = (index: number): Row => ({
    _id: new Types.ObjectId(),
    user_id: userId,
    status: AWAITING,
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 500 + index,
    amount_net: 500 + index,
    withdraw_fee_final: 10,
    payout_correction_requested_at: new Date(NOW.getTime() - 20 * DAY_MS),
  });
  return [0, 1].map((index) => {
    const row = base(index);
    if (pass === 'stamp') return row;
    if (pass === 'retry') {
      // Stamped long ago and never noticed: the retry restamps, then notices.
      return {
        ...row,
        payout_correction_expires_at: new Date(
          NOW.getTime() + 5 * DAY_MS + index * 60 * 60 * 1000,
        ),
      };
    }
    if (pass === 'remind') {
      const expiresAt = new Date(
        NOW.getTime() + 2 * DAY_MS + index * 60 * 60 * 1000,
      );
      return {
        ...row,
        payout_correction_expires_at: expiresAt,
        payout_correction_noticed_at: new Date(
          expiresAt.getTime() - 15 * DAY_MS,
        ),
      };
    }
    if (pass === 'expire') {
      const expiresAt = new Date(NOW.getTime() - (2 - index) * 60 * 60 * 1000);
      return {
        ...row,
        payout_correction_expires_at: expiresAt,
        payout_correction_noticed_at: new Date(
          expiresAt.getTime() - 15 * DAY_MS,
        ),
      };
    }
    // clear: a held member's request still carrying a deadline.
    return {
      ...row,
      payout_correction_expires_at: new Date(NOW.getTime() + 5 * DAY_MS),
    };
  });
}

/** The pass a pass read belongs to, from the shape of its filter. */
function passOf(filter: Row): Pass | 'held_sample' | null {
  if (filter.parent_withdraw_id !== null) return null;
  const expires = filter.payout_correction_expires_at;
  if (expires === null) return 'stamp';
  if (expires && typeof expires === 'object') {
    if ('$gt' in expires) return 'remind';
    if ('$lte' in expires) return 'expire';
    if ('$ne' in expires) return 'retry';
  }
  if (filter.user_id?.$in && Array.isArray(filter.$or)) return 'clear';
  if (Array.isArray(filter.$or)) return 'held_sample';
  return null;
}

function arrange(pass: Pass) {
  const userId = new Types.ObjectId();
  const rows = rowsFor(pass, userId);
  const held = pass === 'clear';
  const withdrawModel = {
    aggregate: jest.fn(() => query([{ _id: userId, requests: rows.length }])),
    find: jest.fn((filter: Row) => {
      const of = passOf(filter);
      if (of === pass) return query(rows);
      if (of === 'held_sample') return query(held ? rows : []);
      return query([]);
    }),
    updateOne: jest.fn(() => query({ matchedCount: 1, modifiedCount: 1 })),
    updateMany: jest.fn(() => query({ matchedCount: 0, modifiedCount: 0 })),
    findOneAndUpdate: jest.fn((filter: Row) =>
      query({
        ...rows.find((row) => String(row._id) === String(filter._id)),
        status: 'rejected',
        rejection_code: 'payout_details_expired',
      }),
    ),
    findById: jest.fn(() => query(null)),
  };
  const userModel = {
    find: jest.fn(() =>
      query([
        held
          ? { _id: userId, email: 'member@example.com', email_verified: false }
          : { _id: userId, email: 'member@example.com', email_verified: true },
      ]),
    ),
  };
  const transaction: { threw?: unknown } = {};
  const connection = {
    startSession: jest.fn(async () => ({
      withTransaction: async (work: () => Promise<unknown>) => {
        try {
          return await work();
        } catch (error) {
          transaction.threw = error;
          throw error;
        }
      },
      endSession: async () => undefined,
    })),
  };
  const nothing = () => query(null);
  const adminActivity = { appendRequired: jest.fn(async () => undefined) };
  const notifications = {
    dispatch: jest.fn(async () => ({ status: 'sent' })),
  };
  const opsAlerts = { dispatch: jest.fn(async () => ({ status: 'sent' })) };
  const service = new PayoutDetailsExpiryService(
    new MongoPayoutDetailsExpiryAdapter(
      withdrawModel as never,
      { findOneAndDelete: jest.fn(nothing) } as never,
      { findOneAndDelete: jest.fn(nothing) } as never,
      { updateOne: jest.fn() } as never,
      userModel as never,
      connection as never,
      adminActivity as never,
    ),
    notifications as never,
    opsAlerts as never,
  );
  /** The ids a write of any kind named, in order. */
  const written = () =>
    [
      ...withdrawModel.updateOne.mock.calls,
      ...withdrawModel.findOneAndUpdate.mock.calls,
    ].map((call) => String((call as unknown as [Row])[0]._id));
  return {
    service,
    rows,
    withdrawModel,
    adminActivity,
    notifications,
    opsAlerts,
    transaction,
    written,
  };
}

/** What the brake error carried, or a failure if the sweep did not reject. */
async function stopped(
  run: Promise<unknown>,
): Promise<PayoutDetailsExpiryBrakeError> {
  const outcome = await run.then(
    () => new Error('the sweep resolved'),
    (error: unknown) => error,
  );
  expect(outcome).toBeInstanceOf(PayoutDetailsExpiryBrakeError);
  expect(outcome).toBeInstanceOf(WithdrawalsBrakeError);
  return outcome as PayoutDetailsExpiryBrakeError;
}

describe('PayoutDetailsExpiryService under the withdrawal brake (#6758)', () => {
  const saved = process.env.WITHDRAWALS_ENABLED;

  beforeEach(() => {
    delete process.env.WITHDRAWALS_ENABLED;
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.WITHDRAWALS_ENABLED;
    else process.env.WITHDRAWALS_ENABLED = saved;
    jest.restoreAllMocks();
  });

  /** Sets the brake the first time `mock` is called, after that call's work. */
  function brakeAfterFirst(mock: jest.Mock): void {
    const original = mock.getMockImplementation()!;
    mock.mockImplementationOnce((...args: unknown[]) => {
      const result = original(...args);
      process.env.WITHDRAWALS_ENABLED = 'false';
      return result;
    });
  }

  it.each<[Pass, Record<string, number>]>([
    ['stamp', { stamped: 1, noticed: 1 }],
    ['retry', { noticed: 1 }],
    ['remind', { reminded: 1 }],
    ['expire', { expired: 1 }],
    ['clear', { clock_cleared: 1 }],
  ])(
    'the %s pass: given the brake is set after the first row > then the second row is never written, and the sweep ends with the counts so far',
    async (pass, soFar) => {
      const w = arrange(pass);
      // The first row's last step: its notice, reminder or member notice, or
      // (clearing has no send) its only write.
      brakeAfterFirst(
        pass === 'clear' ? w.withdrawModel.updateOne : w.notifications.dispatch,
      );

      const error = await stopped(w.service.sweep({ apply: true, now: NOW }));

      expect(error.counts).toMatchObject({ ...soFar, blocked: 0 });
      const [first, second] = w.rows.map((row) => String(row._id));
      expect(w.written().length).toBeGreaterThan(0);
      expect(new Set(w.written())).toEqual(new Set([first]));
      expect(w.written()).not.toContain(second);
    },
  );

  it('the expire pass: given the brake is set inside an ending, after its writes > then its last step throws, the driver aborts it, and it is never counted or alerted as blocked', async () => {
    const w = arrange('expire');
    brakeAfterFirst(w.adminActivity.appendRequired);

    const error = await stopped(w.service.sweep({ apply: true, now: NOW }));

    expect(w.transaction.threw).toBeInstanceOf(WithdrawalsBrakeError);
    expect(error.counts).toMatchObject({ expired: 0, blocked: 0 });
    // One ending began; the second request was never tried.
    expect(w.withdrawModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    // An aborted ending is known not to have committed: no primary re-read,
    // no blocked alert, no member notice.
    expect(w.withdrawModel.findById).not.toHaveBeenCalled();
    expect(w.opsAlerts.dispatch).not.toHaveBeenCalled();
    expect(w.notifications.dispatch).not.toHaveBeenCalled();
  });

  it.each([undefined, '', 'true', 'FALSE', ' false', '0'])(
    'given WITHDRAWALS_ENABLED=%j > then every pass runs every row as today',
    async (raw) => {
      if (raw === undefined) delete process.env.WITHDRAWALS_ENABLED;
      else process.env.WITHDRAWALS_ENABLED = raw;

      for (const [pass, counts] of [
        ['stamp', { stamped: 2, noticed: 2 }],
        ['retry', { noticed: 2 }],
        ['remind', { reminded: 2 }],
        ['expire', { expired: 2 }],
        ['clear', { clock_cleared: 2 }],
      ] as Array<[Pass, Record<string, number>]>) {
        const w = arrange(pass);
        await expect(
          w.service.sweep({ apply: true, now: NOW }),
        ).resolves.toMatchObject(counts);
        expect(new Set(w.written())).toEqual(
          new Set(w.rows.map((row) => String(row._id))),
        );
      }
    },
  );
});

describe('PayoutDetailsExpiryCron under the withdrawal brake (#6758)', () => {
  const env = { ...process.env };

  beforeEach(() => {
    delete process.env.CRON_ENABLED;
    delete process.env.WITHDRAWALS_ENABLED;
    process.env.PAYOUT_DETAILS_EXPIRY_ENABLED = '1';
  });

  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  function spies() {
    return {
      warn: jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined),
      error: jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined),
      log: jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined),
    };
  }

  it('given WITHDRAWALS_ENABLED=false when the tick starts > then it sweeps nothing and logs the same one line as before', async () => {
    process.env.WITHDRAWALS_ENABLED = 'false';
    const sweep = jest.fn();
    const logs = spies();

    await new PayoutDetailsExpiryCron({ sweep } as never).run();

    expect(sweep).not.toHaveBeenCalled();
    expect(logs.warn.mock.calls).toEqual([
      [
        'Payout-details expiry skipped: WITHDRAWALS_ENABLED=false (PAYOUT_DETAILS_EXPIRY_ENABLED=apply).',
      ],
    ]);
    expect(logs.error).not.toHaveBeenCalled();
  });

  it('given the sweep stopped on the brake mid-run > then the tick logs one warning naming the brake, with the counts so far, and no failed tick', async () => {
    const soFar = {
      stamped: 1,
      noticed: 1,
      notice_failed: 0,
      notice_no_channel: 0,
      reminded: 0,
      remind_unsent: 0,
      expired: 1,
      refused: 0,
      blocked: 0,
      skipped: 0,
      clock_cleared: 0,
    };
    const sweep = jest
      .fn()
      .mockRejectedValue(new PayoutDetailsExpiryBrakeError(soFar));
    const logs = spies();

    await expect(
      new PayoutDetailsExpiryCron({ sweep } as never).run(),
    ).resolves.toBeUndefined();

    expect(sweep).toHaveBeenCalledWith({ apply: true });
    expect(logs.warn.mock.calls).toEqual([
      [
        {
          event: 'withdrawals_brake',
          job: 'payout_details_expiry',
          reason: 'WITHDRAWALS_ENABLED=false',
          mode: 'apply',
          ...soFar,
        },
      ],
    ]);
    expect(logs.error).not.toHaveBeenCalled();
    expect(logs.log).not.toHaveBeenCalled();
  });

  it('given a bare WithdrawalsBrakeError > then the same warning, without counts', async () => {
    const sweep = jest.fn().mockRejectedValue(new WithdrawalsBrakeError());
    const logs = spies();

    await new PayoutDetailsExpiryCron({ sweep } as never).run();

    expect(logs.warn.mock.calls).toEqual([
      [
        {
          event: 'withdrawals_brake',
          job: 'payout_details_expiry',
          reason: 'WITHDRAWALS_ENABLED=false',
          mode: 'apply',
        },
      ],
    ]);
    expect(logs.error).not.toHaveBeenCalled();
  });
});
