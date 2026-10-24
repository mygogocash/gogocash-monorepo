import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import { REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV } from 'src/admin/rewards/reward-record';
import { WithdrawService } from './withdraw.service';

/**
 * #3483 step 8: the Create Reward write switch.
 *
 * Off (default): Create Reward writes today's approved `reward_conversion_quest`
 * conversion — the rollback. On: it writes the one reward record, a
 * `walletadjustments` credit with `reward_kind`, `reason` and `reference`.
 * Quest rank payouts keep the conversion path either way.
 *
 * Both stores honour their real unique indexes here, so "credits once" is
 * proven by counting rows, including a retry that spans a flip of the switch.
 */

const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };
const READY_ENV = 'REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY';

function buildHarness() {
  const userId = new Types.ObjectId();
  const conversions: Record<string, unknown>[] = [];
  const adjustments: Record<string, unknown>[] = [];
  const activityRows: Record<string, unknown>[] = [];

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
    findOne: jest.fn((filter: Record<string, unknown>) =>
      sessionQuery(() => {
        const hit = conversions.find(
          (row) => row.reward_idempotency_key === filter.reward_idempotency_key,
        );
        return hit ? { ...hit } : null;
      }),
    ),
    create: jest.fn(async (docs: Record<string, unknown>[]) => {
      const row = { _id: new Types.ObjectId(), ...docs[0] };
      conversions.push(row);
      return [row];
    }),
  };
  const walletAdjustmentModel = {
    findOne: jest.fn((filter: Record<string, unknown>) =>
      sessionQuery(() => {
        const hit = adjustments.find(
          (row) =>
            String(row.user_id) === String(filter.user_id) &&
            row.idempotency_key === filter.idempotency_key,
        );
        return hit ? { ...hit, toObject: () => ({ ...hit }) } : null;
      }),
    ),
    create: jest.fn(async (docs: Record<string, unknown>[]) => {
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
    appendRequired: jest.fn(async (row: Record<string, unknown>) => {
      activityRows.push(row);
    }),
  };
  const connection = {
    startSession: jest.fn(async () => ({
      withTransaction: async (body: () => Promise<void>) => body(),
      endSession: async () => undefined,
    })),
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
  );
  return {
    service,
    userId: userId.toHexString(),
    conversions,
    adjustments,
    activityRows,
  };
}

const grant = (userId: string, patch: Record<string, unknown> = {}) =>
  ({
    reward_type: 'Order not tracked',
    reward_amount: 50,
    reward_currency: 'THB',
    user: userId,
    reward_kind: 'compensation',
    reason: 'Order not tracked',
    reference: 'Shopee #EXAMPLE123',
    ...patch,
  }) as never;

describe('Create Reward write switch (#3483)', () => {
  const saved = {
    flag: process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV],
    ready: process.env[READY_ENV],
  };
  beforeEach(() => {
    process.env[READY_ENV] = 'true';
    delete process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV];
  });
  afterAll(() => {
    for (const [name, value] of [
      [REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV, saved.flag],
      [READY_ENV, saved.ready],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('with the switch off, writes the approved conversion exactly as before and no reward record', async () => {
    const h = buildHarness();

    const result = (await h.service.createConversionReward(
      grant(h.userId),
      'key-off-1',
      ACTOR,
    )) as Record<string, unknown>;

    expect(h.adjustments).toHaveLength(0);
    expect(h.conversions).toHaveLength(1);
    expect(result).toMatchObject({
      offer_name: 'reward_conversion_quest',
      conversion_status: 'approved',
      payout: 50,
      adv_sub1: 'Order not tracked',
      reward_idempotency_key: 'key-off-1',
    });
    expect(result).not.toHaveProperty('reward_kind');
  });

  it.each(['0', 'true', ' 1 ', 'yes'])(
    'treats %p as off; only the literal 1 turns the switch on',
    async (value) => {
      process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = value;
      const h = buildHarness();
      await h.service.createConversionReward(grant(h.userId), 'k', ACTOR);
      expect(h.adjustments).toHaveLength(0);
      expect(h.conversions).toHaveLength(1);
    },
  );

  describe('with the switch on', () => {
    beforeEach(() => {
      process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = '1';
    });

    it('writes one reward record with type, reason, reference and the admin, and no conversion', async () => {
      const h = buildHarness();

      const result = (await h.service.createConversionReward(
        grant(h.userId),
        'key-on-1',
        ACTOR,
      )) as Record<string, unknown>;

      expect(h.conversions).toHaveLength(0);
      expect(h.adjustments).toHaveLength(1);
      expect(h.adjustments[0]).toMatchObject({
        type: 'credit',
        amount: 50,
        currency: 'THB',
        reward_kind: 'compensation',
        reason: 'Order not tracked',
        reference: 'Shopee #EXAMPLE123',
        admin_id: 'admin-7',
        admin_name: 'Admin A',
        idempotency_key: 'key-on-1',
      });
      expect(result).toMatchObject({
        record: 'wallet_adjustment',
        reward_kind: 'compensation',
        idempotency_key: 'key-on-1',
      });
      expect(h.activityRows).toEqual([
        expect.objectContaining({
          action: 'conversion.reward_granted',
          entity_type: 'wallet_adjustment',
          metadata: expect.objectContaining({
            user_id: h.userId,
            reward_kind: 'compensation',
            reason: 'Order not tracked',
            reference: 'Shopee #EXAMPLE123',
            amount: 50,
            currency: 'THB',
          }),
        }),
      ]);
    });

    it('returns the same record and credits once when the Idempotency-Key is retried', async () => {
      const h = buildHarness();
      const first = (await h.service.createConversionReward(
        grant(h.userId),
        'key-on-2',
        ACTOR,
      )) as Record<string, unknown>;
      const second = (await h.service.createConversionReward(
        grant(h.userId),
        'key-on-2',
        ACTOR,
      )) as Record<string, unknown>;

      expect(h.adjustments).toHaveLength(1);
      expect(String(second._id)).toBe(String(first._id));
      expect(h.activityRows).toHaveLength(1);
    });

    it('returns 400 for a compensation without a reference and writes nothing', async () => {
      const h = buildHarness();
      await expect(
        h.service.createConversionReward(
          grant(h.userId, { reference: undefined }),
          'key-on-3',
          ACTOR,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(h.adjustments).toHaveLength(0);
      expect(h.conversions).toHaveLength(0);
    });

    it('returns 400 without a reward type, or with more than 2 decimals', async () => {
      const h = buildHarness();
      await expect(
        h.service.createConversionReward(
          grant(h.userId, { reward_kind: undefined }),
          'k4',
          ACTOR,
        ),
      ).rejects.toThrow(BadRequestException);
      await expect(
        h.service.createConversionReward(
          grant(h.userId, { reward_amount: 1.005 }),
          'k5',
          ACTOR,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(h.adjustments).toHaveLength(0);
    });

    it('does not pay again when the same key already granted a conversion before the switch was turned on', async () => {
      const h = buildHarness();
      process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = '0';
      const before = (await h.service.createConversionReward(
        grant(h.userId),
        'key-flip',
        ACTOR,
      )) as Record<string, unknown>;
      process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = '1';

      const retried = (await h.service.createConversionReward(
        grant(h.userId),
        'key-flip',
        ACTOR,
      )) as Record<string, unknown>;

      expect(h.conversions).toHaveLength(1);
      expect(h.adjustments).toHaveLength(0);
      expect(String(retried._id)).toBe(String(before._id));
    });

    it('refuses to write a conversion when the switch is turned back off and the key already granted a reward record', async () => {
      const h = buildHarness();
      await h.service.createConversionReward(
        grant(h.userId),
        'key-rollback',
        ACTOR,
      );
      process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = '0';

      await expect(
        h.service.createConversionReward(
          grant(h.userId),
          'key-rollback',
          ACTOR,
        ),
      ).rejects.toThrow(ConflictException);
      expect(h.adjustments).toHaveLength(1);
      expect(h.conversions).toHaveLength(0);
    });

    it('keeps a quest rank payout on the conversion path', async () => {
      const h = buildHarness();
      await h.service.createConversionReward(
        grant(h.userId),
        'key-quest',
        ACTOR,
        undefined,
        {
          questId: new Types.ObjectId().toHexString(),
          rank: 1,
          payoutKey: 'quest:payout:1',
        },
      );
      expect(h.conversions).toHaveLength(1);
      expect(h.adjustments).toHaveLength(0);
    });
  });
});
