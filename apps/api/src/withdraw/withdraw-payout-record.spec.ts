import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { fakePayoutRecordsDb } from '../test-support/payout-records-fake-db';
import { fakeRewardKeyStore } from '../test-support/reward-key-store';
import { WithdrawService } from './withdraw.service';

/**
 * #3114 S2b: Create Reward writes its payout record in the grant's own
 * transaction. The fake transaction undoes its writes when its body throws,
 * as Mongo does, so "nothing is kept" is proven by counting rows.
 */

type Row = Record<string, unknown>;
const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };
const DUAL_ENV = 'PAYOUT_RECORD_DUAL_WRITE_ENABLED';
const READY_ENV = 'REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY';
const RECORD_ENV = 'REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED';

function buildHarness(options: { failWrites?: boolean } = {}) {
  const userId = new Types.ObjectId();
  const conversions: Row[] = [];
  const adjustments: Row[] = [];
  const activityRows: Row[] = [];
  const rewardKeys = fakeRewardKeyStore();
  const fake = fakePayoutRecordsDb({
    conversions,
    walletadjustments: adjustments,
    failWrites: options.failWrites,
  });
  const sessions: unknown[] = [];
  const sessionQuery = <T>(resolve: () => T) => ({
    session: () => ({ exec: async () => resolve() }),
    exec: async () => resolve(),
  });
  const userModel = {
    findById: jest.fn(async () => ({ _id: userId, market: 'TH' })),
    findOneAndUpdate: jest.fn(() => ({
      lean: () => ({ exec: async () => ({ _id: userId, market: 'TH' }) }),
    })),
  };
  const conversionModel = {
    findOne: jest.fn((filter: Row) =>
      sessionQuery(() => {
        const hit = conversions.find(
          (row) => row.reward_idempotency_key === filter.reward_idempotency_key,
        );
        return hit ? { ...hit } : null;
      }),
    ),
    create: jest.fn(async (docs: Row[]) => {
      const row = { _id: new Types.ObjectId(), ...docs[0] };
      conversions.push(row);
      return [row];
    }),
  };
  const walletAdjustmentModel = {
    findOne: jest.fn((filter: Row) =>
      sessionQuery(() => {
        const hit = adjustments.find(
          (row) =>
            String(row.user_id) === String(filter.user_id) &&
            row.idempotency_key === filter.idempotency_key,
        );
        return hit ? { ...hit, toObject: () => ({ ...hit }) } : null;
      }),
    ),
    create: jest.fn(async (docs: Row[]) => {
      const row = {
        _id: new Types.ObjectId(),
        createdAt: new Date(),
        ...docs[0],
      };
      adjustments.push(row);
      return [{ ...row, toObject: () => ({ ...row }) }];
    }),
  };
  const adminActivity = {
    appendRequired: jest.fn(async (row: Row) => {
      activityRows.push(row);
    }),
  };
  const connection = {
    db: fake.db as unknown,
    startSession: jest.fn(async () => {
      const session = {
        withTransaction: async (body: () => Promise<void>) => {
          const sizes = [
            conversions.length,
            adjustments.length,
            fake.records.length,
            activityRows.length,
          ];
          try {
            await body();
          } catch (error) {
            conversions.length = sizes[0];
            adjustments.length = sizes[1];
            fake.records.length = sizes[2];
            activityRows.length = sizes[3];
            throw error;
          }
        },
        endSession: async () => undefined,
      };
      sessions.push(session);
      return session;
    }),
  };
  const unused = {};
  const service = new WithdrawService(
    userModel as never,
    unused as never, // withdraw
    unused as never, // feeRate
    unused as never, // offer
    conversionModel as never,
    unused as never, // rewardList
    unused as never, // quest
    unused as never, // withdrawMethod
    unused as never, // userMyCashback
    unused as never, // withdrawFeeCoupon
    unused as never, // withdrawFeeCouponRedemption
    unused as never, // gogopassBenefitRedemption
    unused as never, // membership
    walletAdjustmentModel as never,
    unused as never, // involveService
    unused as never, // pointService
    connection as never,
    adminActivity as never,
    unused as never, // notifications
    unused as never, // opsAlerts
    unused as never, // revenueCatOptions
    unused as never, // gogopassIndexReadiness
    unused as never, // marketAvailability
    undefined, // analytics
    undefined, // countries
    undefined, // reauthProofs
    rewardKeys.refusalModel as never,
    rewardKeys.releaseModel as never,
  );
  return {
    service,
    userId: userId.toHexString(),
    conversions,
    adjustments,
    activityRows,
    fake,
    sessions,
    connection,
  };
}

const grant = (userId: string) =>
  ({
    reward_type: 'Order not tracked',
    reward_amount: 50,
    reward_currency: 'THB',
    user: userId,
    reward_kind: 'prize',
    reason: 'Order not tracked',
  }) as never;

const recordWrites = (h: ReturnType<typeof buildHarness>) =>
  h.fake.calls.filter(
    (call) =>
      call.collection === 'payout_records' && call.method === 'updateOne',
  );

describe('Create Reward and its payout record (#3114 S2b)', () => {
  const saved = {
    dual: process.env[DUAL_ENV],
    ready: process.env[READY_ENV],
    record: process.env[RECORD_ENV],
  };
  beforeEach(() => {
    process.env[READY_ENV] = 'true';
    process.env[DUAL_ENV] = '1';
    delete process.env[RECORD_ENV];
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    for (const [name, value] of [
      [DUAL_ENV, saved.dual],
      [READY_ENV, saved.ready],
      [RECORD_ENV, saved.record],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('given 1 > the conversion and its record commit in the grant transaction, in its session', async () => {
    const h = buildHarness();
    await h.service.createConversionReward(grant(h.userId), 'key-1', ACTOR);
    expect(h.conversions).toHaveLength(1);
    expect(h.fake.records).toEqual([
      expect.objectContaining({
        record_type: 'payout_point_cash',
        kind: 'create_reward',
        status: 'approved',
        origin_id: h.conversions[0]._id,
        origin_key: 'key-1',
      }),
    ]);
    expect(recordWrites(h)[0].options?.session).toBe(h.sessions[0]);
  });

  it('given a quest rank grant > its record is a quest_rank_prize named by the payout key', async () => {
    const h = buildHarness();
    await h.service.createConversionReward(
      grant(h.userId),
      'key-q',
      ACTOR,
      undefined,
      {
        questId: new Types.ObjectId().toHexString(),
        rank: 1,
        payoutKey: 'legacy:quest:q1:rank:1:user:u1',
        reason: 'Rank 1 prize, paid by hand',
      },
    );
    expect(h.fake.records[0]).toMatchObject({
      kind: 'quest_rank_prize',
      origin_key: 'legacy:quest:q1:rank:1:user:u1',
    });
  });

  it('given a record write that fails > the grant fails and no conversion or audit row is kept', async () => {
    const h = buildHarness({ failWrites: true });
    await expect(
      h.service.createConversionReward(grant(h.userId), 'key-1', ACTOR),
    ).rejects.toThrow('write failed');
    expect(h.conversions).toEqual([]);
    expect(h.activityRows).toEqual([]);
  });

  it('given a replayed key > one conversion and one record', async () => {
    const h = buildHarness();
    await h.service.createConversionReward(grant(h.userId), 'key-1', ACTOR);
    await h.service.createConversionReward(grant(h.userId), 'key-1', ACTOR);
    expect(h.conversions).toHaveLength(1);
    expect(recordWrites(h)).toHaveLength(1);
  });

  it('given the reward record switch on > the walletadjustments credit gets its wallet_prize record', async () => {
    process.env[RECORD_ENV] = '1';
    const h = buildHarness();
    await h.service.createConversionReward(grant(h.userId), 'key-r', ACTOR);
    expect(h.conversions).toEqual([]);
    expect(h.fake.records).toEqual([
      expect.objectContaining({
        kind: 'wallet_prize',
        origin_collection: 'walletadjustments',
        origin_id: h.adjustments[0]._id,
      }),
    ]);
  });

  it('control: given the switch off > the database behind the connection is never read', async () => {
    delete process.env[DUAL_ENV];
    const h = buildHarness();
    const collection = jest.fn(() => {
      throw new Error('touched');
    });
    h.connection.db = { collection };
    await h.service.createConversionReward(grant(h.userId), 'key-1', ACTOR);
    expect(h.conversions).toHaveLength(1);
    expect(collection).not.toHaveBeenCalled();
  });

  it('given dry-run > no record and no session use; the insert it would make is logged after the commit', async () => {
    process.env[DUAL_ENV] = 'dry-run';
    const h = buildHarness();
    await h.service.createConversionReward(grant(h.userId), 'key-1', ACTOR);
    expect(h.conversions).toHaveLength(1);
    expect(h.fake.records).toEqual([]);
    expect(recordWrites(h)).toEqual([]);
    expect(
      h.fake.calls.every((call) => call.options?.session === undefined),
    ).toBe(true);
    const logged = (
      Logger.prototype.log as unknown as jest.Mock
    ).mock.calls.map((call) => String(call[0]));
    expect(logged).toContain(
      `payout_record_dual_write (dry-run) would insert origin=conversions id=${String(h.conversions[0]._id)} record_type=payout_point_cash kind=create_reward status=approved`,
    );
  });
});
