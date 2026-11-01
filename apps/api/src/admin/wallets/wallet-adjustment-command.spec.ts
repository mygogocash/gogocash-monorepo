import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { fakePayoutRecordsDb } from '../../test-support/payout-records-fake-db';
import { commitWalletAdjustment } from './wallet-adjustment-command';

/**
 * #3114 S2b: a reward credit's payout record is written in the adjustment's own
 * transaction, through the S2a mapping. A wallet credit without a reward kind
 * (founder decision 2) and a debit get none. The transaction below undoes its
 * writes when its body throws, as Mongo does.
 */

type Row = Record<string, unknown>;
const ENV = 'PAYOUT_RECORD_DUAL_WRITE_ENABLED';
const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };

function harness(options: { indexes?: 'missing'; failWrites?: boolean } = {}) {
  const userId = new Types.ObjectId();
  const adjustments: Row[] = [];
  const activity: Row[] = [];
  const fake = fakePayoutRecordsDb({
    walletadjustments: adjustments,
    ...options,
  });
  const sessions: unknown[] = [];
  const connection = {
    db: fake.db as unknown,
    startSession: jest.fn(async () => {
      const session = {
        withTransaction: async (body: () => Promise<void>) => {
          const sizes = [
            adjustments.length,
            fake.records.length,
            activity.length,
          ];
          try {
            await body();
          } catch (error) {
            adjustments.length = sizes[0];
            fake.records.length = sizes[1];
            activity.length = sizes[2];
            throw error;
          }
        },
        endSession: async () => undefined,
      };
      sessions.push(session);
      return session;
    }),
  };
  const deps = {
    userModel: {
      findOneAndUpdate: jest.fn(() => ({
        lean: () => ({ exec: async () => ({ _id: userId }) }),
      })),
    },
    walletAdjustmentModel: {
      findOne: jest.fn((filter: Row) => ({
        session: () => ({
          exec: async () => {
            const hit = adjustments.find(
              (row) =>
                String(row.user_id) === String(filter.user_id) &&
                row.idempotency_key === filter.idempotency_key,
            );
            return hit ? { ...hit, toObject: () => ({ ...hit }) } : null;
          },
        }),
      })),
      create: jest.fn(async (docs: Row[]) => {
        const row = {
          _id: new Types.ObjectId(),
          createdAt: new Date('2026-10-29T03:00:00.000Z'),
          ...docs[0],
        };
        adjustments.push(row);
        return [{ ...row, toObject: () => ({ ...row }) }];
      }),
    },
    connection,
    adminActivity: {
      appendRequired: jest.fn(async (row: Row) => {
        activity.push(row);
      }),
    },
  };
  return {
    deps,
    userId: userId.toHexString(),
    adjustments,
    activity,
    fake,
    sessions,
    connection,
  };
}

function adjust(
  h: ReturnType<typeof harness>,
  effect: Row = {},
  key = 'key-1',
) {
  return commitWalletAdjustment(h.deps as never, {
    userId: h.userId,
    effect: {
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: 'Order not tracked',
      reward_kind: 'prize',
      ...effect,
    } as never,
    actor: ACTOR,
    idempotencyKey: key,
    activity: (adjustmentId) => ({
      actor_type: 'admin',
      actor_id: ACTOR.id,
      actor_label: ACTOR.label,
      action: 'wallet.adjusted',
      entity_type: 'user',
      entity_id: adjustmentId,
      summary: 'test',
      metadata: {},
    }),
  });
}

const recordWrites = (h: ReturnType<typeof harness>) =>
  h.fake.calls.filter(
    (call) =>
      call.collection === 'payout_records' && call.method === 'updateOne',
  );

let warn: jest.SpyInstance;
let log: jest.SpyInstance;
const saved = process.env[ENV];
beforeEach(() => {
  warn = jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
  log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  delete process.env[ENV];
});
afterEach(() => {
  jest.restoreAllMocks();
  if (saved === undefined) delete process.env[ENV];
  else process.env[ENV] = saved;
});

describe('a wallet adjustment and its payout record (#3114 S2b)', () => {
  it('given 1 > a prize credit and its record commit together, in the same session', async () => {
    process.env[ENV] = '1';
    const h = harness();

    await adjust(h);

    expect(h.adjustments).toHaveLength(1);
    expect(h.fake.records).toEqual([
      expect.objectContaining({
        record_type: 'payout_point_cash',
        kind: 'wallet_prize',
        status: 'approved',
        origin_collection: 'walletadjustments',
        origin_id: h.adjustments[0]._id,
      }),
    ]);
    expect(String(h.fake.records[0].amount)).toBe('50');
    expect(recordWrites(h)[0].options?.session).toBe(h.sessions[0]);
  });

  it('given 1 > a compensation gets a wallet_compensation record', async () => {
    process.env[ENV] = '1';
    const h = harness();
    await adjust(h, {
      reward_kind: 'compensation',
      compensation_order: {
        partner: 'involve',
        shop_offer_id: 101,
        shop_name: 'Shop',
        order_number: 'A-1',
        order_number_key: 'a1',
      },
    });
    expect(h.fake.records[0]).toMatchObject({ kind: 'wallet_compensation' });
  });

  it('given 1 and a record write that fails > nothing is committed and the error reaches the caller', async () => {
    process.env[ENV] = '1';
    const h = harness({ failWrites: true });

    await expect(adjust(h)).rejects.toThrow('write failed');

    expect(h.adjustments).toEqual([]);
    expect(h.activity).toEqual([]);
  });

  it('given 1 and a replayed key > no second record write', async () => {
    process.env[ENV] = '1';
    const h = harness();
    await adjust(h);
    await adjust(h);
    expect(h.adjustments).toHaveLength(1);
    expect(recordWrites(h)).toHaveLength(1);
  });

  it('given dry-run > writes no record, and logs the insert it would make after the commit, outside the session', async () => {
    process.env[ENV] = 'dry-run';
    const h = harness();

    await adjust(h);

    expect(h.fake.records).toEqual([]);
    expect(lines(log)).toEqual([
      `payout_record_dual_write (dry-run) would insert origin=walletadjustments id=${String(h.adjustments[0]._id)} record_type=payout_point_cash kind=wallet_prize status=approved`,
    ]);
    expect(
      h.fake.calls.every((call) => call.options?.session === undefined),
    ).toBe(true);
  });

  it('control: given 1 > a debit and a credit without a reward kind get no record (decision 2 stays out)', async () => {
    process.env[ENV] = '1';
    const h = harness();
    await adjust(h, { type: 'debit', reward_kind: undefined }, 'key-debit');
    await adjust(h, { reward_kind: undefined }, 'key-plain');
    expect(h.adjustments).toHaveLength(2);
    expect(h.fake.records).toEqual([]);
    expect(lines(warn)).toEqual([]);
  });

  it('control: given 1 before the first sync apply > the credit commits without a record', async () => {
    process.env[ENV] = '1';
    const h = harness({ indexes: 'missing' });
    await adjust(h);
    expect(h.adjustments).toHaveLength(1);
    expect(h.fake.records).toEqual([]);
    expect(lines(warn)).toContain(
      'payout_record_dual_write_skipped reason=index_missing',
    );
  });

  it('control: given the switch off > the database behind the connection is never read', async () => {
    const h = harness();
    const collection = jest.fn(() => {
      throw new Error('touched');
    });
    h.connection.db = { collection };
    await adjust(h);
    expect(h.adjustments).toHaveLength(1);
    expect(collection).not.toHaveBeenCalled();
  });
});

const lines = (spy: jest.SpyInstance) =>
  spy.mock.calls.map((call) => String(call[0]));
