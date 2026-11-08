import {
  BadRequestException,
  ConflictException,
  HttpException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Types } from 'mongoose';

import { ADMIN_V2_REWARD_KEY_RELEASED_MESSAGE } from '@gogocash/contracts';

import { REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV } from 'src/admin/rewards/reward-record';
import { MERGED_ACCOUNT_REFUSED_MESSAGE } from 'src/user/merged-account-lock';
import { fakeRewardKeyStore } from 'src/test-support/reward-key-store';
import { WithdrawService } from './withdraw.service';

/**
 * #3483 step 8: the Create Reward write switch.
 *
 * Off (default): Create Reward writes today's approved `reward_conversion_quest`
 * conversion — the rollback. On: it writes the one reward record, a
 * `walletadjustments` credit with `reward_kind`, `reason` and `reference`.
 * Quest rank payouts keep the conversion path either way.
 *
 * #3114: Create Reward refuses every NEW compensation, with the switch on or
 * off, because it cannot name the order. A key that already granted one
 * replays exactly as before.
 *
 * Both stores honour their real unique indexes here, so "credits once" is
 * proven by counting rows, including a retry that spans a flip of the switch.
 */

const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };
const READY_ENV = 'REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY';
const FLAG_ENV = REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV;

function buildHarness(
  options: {
    /** Extra fields on the member row read before the transaction. */
    storedUser?: Record<string, unknown>;
    /** Extra fields on the member row the in-transaction lock returns. */
    lockedUser?: Record<string, unknown>;
    /** #5484: no member has the id, at the lookup or (lock) under the lock. */
    memberGone?: 'lookup' | 'lock';
  } = {},
) {
  const userId = new Types.ObjectId();
  const storedUser: Record<string, unknown> = { ...options.storedUser };
  const lockedUser: Record<string, unknown> = { ...options.lockedUser };
  const conversions: Record<string, unknown>[] = [];
  const adjustments: Record<string, unknown>[] = [];
  const activityRows: Record<string, unknown>[] = [];
  const keys = fakeRewardKeyStore();

  const sessionQuery = <T>(resolve: () => T) => ({
    session: () => ({ exec: async () => resolve() }),
    exec: async () => resolve(),
  });

  const userModel = {
    findById: jest.fn(async () =>
      options.memberGone === 'lookup'
        ? null
        : { _id: userId, market: 'TH', ...storedUser },
    ),
    findOneAndUpdate: jest.fn((filter: Record<string, unknown>) => ({
      lean: () => ({
        exec: async () => {
          if (options.memberGone === 'lock') return null;
          const row: Record<string, unknown> = {
            _id: userId,
            market: 'TH',
            ...lockedUser,
          };
          // Mongo's `{ merged_into_user_id: null }` matches no stored pointer.
          const pointer = row.merged_into_user_id;
          if (
            filter.merged_into_user_id === null &&
            pointer !== undefined &&
            pointer !== null
          ) {
            return null;
          }
          return row;
        },
      }),
    })),
    // The read after a lock that matched nothing (`refuseIfMerged`).
    findOne: jest.fn(async () =>
      options.memberGone === 'lock' ? null : { _id: userId, ...lockedUser },
    ),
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
    undefined, // analytics
    undefined, // countries
    undefined, // reauthProofs
    keys.refusalModel as never,
    keys.releaseModel as never,
  );
  return {
    service,
    userId: userId.toHexString(),
    conversions,
    adjustments,
    activityRows,
    userModel,
    conversionModel,
    walletAdjustmentModel,
    lockedUser,
    storedUser,
    keys,
  };
}

const grant = (userId: string, patch: Record<string, unknown> = {}) =>
  ({
    reward_type: 'Order not tracked',
    reward_amount: 50,
    reward_currency: 'THB',
    user: userId,
    reward_kind: 'prize',
    reason: 'Order not tracked',
    reference: 'Shopee #EXAMPLE123',
    ...patch,
  }) as never;

/** Runs a write that must be refused, and returns the HTTP refusal. */
async function refusalOf(run: Promise<unknown>): Promise<HttpException> {
  const outcome = await run.then(
    () => null,
    (error: unknown) => error,
  );
  if (!(outcome instanceof HttpException)) {
    throw new Error(
      outcome === null
        ? 'expected the grant to be refused, but it was written'
        : `expected an HTTP refusal, got ${String(outcome)}`,
    );
  }
  return outcome;
}

function expectRefusal(refusal: HttpException, status: number, code: string) {
  expect(refusal.getStatus()).toBe(status);
  expect(refusal.getResponse()).toMatchObject({ code });
}

/**
 * A conversion Create Reward wrote before the cap (#3504 S0), shaped exactly
 * as the conversion path's replay check (`assertRewardCommandWinner`) reads it.
 */
function seedConversionGrant(
  h: ReturnType<typeof buildHarness>,
  key: string,
  amount: number,
) {
  const row = {
    _id: new Types.ObjectId(),
    reward_idempotency_key: key,
    reward_idempotency_actor_id: ACTOR.id,
    reward_idempotency_effect_hash: createHash('sha256')
      .update(
        JSON.stringify({
          version: 2,
          actor_id: ACTOR.id,
          user_id: h.userId,
          reward_type: 'Order not tracked',
          reward_amount: amount,
          reward_currency: 'THB',
        }),
      )
      .digest('hex'),
    user_id: new Types.ObjectId(h.userId),
    offer_name: 'reward_conversion_quest',
    quest_synthetic_reward: true,
    conversion_status: 'approved',
    source: 'involve',
    provider_account: 'admin-reward',
    provider_conversion_id: `admin-reward:${createHash('sha256').update(key).digest('hex')}`,
    adv_sub1: 'Order not tracked',
    payout: amount,
    currency: 'THB',
  };
  h.conversions.push(row);
  return row;
}

describe('Create Reward write switch (#3483)', () => {
  const saved = {
    flag: process.env[FLAG_ENV],
    ready: process.env[READY_ENV],
  };
  beforeEach(() => {
    process.env[READY_ENV] = 'true';
    delete process.env[FLAG_ENV];
  });
  afterAll(() => {
    for (const [name, value] of [
      [FLAG_ENV, saved.flag],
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
      process.env[FLAG_ENV] = value;
      const h = buildHarness();
      await h.service.createConversionReward(grant(h.userId), 'k', ACTOR);
      expect(h.adjustments).toHaveLength(0);
      expect(h.conversions).toHaveLength(1);
    },
  );

  describe('with the switch on', () => {
    beforeEach(() => {
      process.env[FLAG_ENV] = '1';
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
        reward_kind: 'prize',
        reason: 'Order not tracked',
        reference: 'Shopee #EXAMPLE123',
        admin_id: 'admin-7',
        admin_name: 'Admin A',
        idempotency_key: 'key-on-1',
      });
      expect(result).toMatchObject({
        record: 'wallet_adjustment',
        reward_kind: 'prize',
        idempotency_key: 'key-on-1',
      });
      expect(h.activityRows).toEqual([
        expect.objectContaining({
          action: 'conversion.reward_granted',
          entity_type: 'wallet_adjustment',
          metadata: expect.objectContaining({
            user_id: h.userId,
            reward_kind: 'prize',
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
      process.env[FLAG_ENV] = '0';
      const before = (await h.service.createConversionReward(
        grant(h.userId),
        'key-flip',
        ACTOR,
      )) as Record<string, unknown>;
      process.env[FLAG_ENV] = '1';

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
      process.env[FLAG_ENV] = '0';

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
          reason: 'Rank 1 prize, paid by hand',
        },
      );
      expect(h.conversions).toHaveLength(1);
      expect(h.adjustments).toHaveLength(0);
    });
  });

  it.each(['0', '1'])(
    'C5: a prize and a giveaway are granted as before (switch %s)',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness();
      await h.service.createConversionReward(
        grant(h.userId, { reward_kind: 'prize' }),
        'key-c5-prize',
        ACTOR,
      );
      await h.service.createConversionReward(
        grant(h.userId, { reward_kind: 'giveaway', reference: undefined }),
        'key-c5-giveaway',
        ACTOR,
      );
      if (flag === '1') {
        expect(h.conversions).toHaveLength(0);
        expect(h.adjustments).toHaveLength(2);
      } else {
        expect(h.conversions).toHaveLength(2);
        expect(h.adjustments).toHaveLength(0);
      }
    },
  );
});

describe('Create Reward refuses a new compensation (#3114)', () => {
  const saved = {
    flag: process.env[FLAG_ENV],
    ready: process.env[READY_ENV],
  };
  beforeEach(() => {
    process.env[READY_ENV] = 'true';
    delete process.env[FLAG_ENV];
  });
  afterAll(() => {
    for (const [name, value] of [
      [FLAG_ENV, saved.flag],
      [READY_ENV, saved.ready],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('C1: with the switch off, refuses a new compensation before any write', async () => {
    const h = buildHarness();
    const refusal = await refusalOf(
      h.service.createConversionReward(
        grant(h.userId, { reward_kind: 'compensation' }),
        'key-c1',
        ACTOR,
      ),
    );
    expectRefusal(refusal, 400, 'COMPENSATION_FROM_MEMBER_WALLET');
    expect(h.conversions).toHaveLength(0);
    expect(h.activityRows).toHaveLength(0);
  });

  it('C2: with the switch on, refuses a new compensation and writes no reward record', async () => {
    process.env[FLAG_ENV] = '1';
    const h = buildHarness();
    const refusal = await refusalOf(
      h.service.createConversionReward(
        grant(h.userId, { reward_kind: 'compensation' }),
        'key-c2',
        ACTOR,
      ),
    );
    expectRefusal(refusal, 400, 'COMPENSATION_FROM_MEMBER_WALLET');
    expect(h.adjustments).toHaveLength(0);
    expect(h.conversions).toHaveLength(0);
    expect(h.activityRows).toHaveLength(0);
  });

  it('C3: with the switch off, a key that already granted a compensation conversion replays that row', async () => {
    const h = buildHarness();
    // The old path wrote the same conversion whatever reward_kind it was
    // granted under (the reward kind is dropped and the conversion hash does
    // not read it), so a prize grant seeds the row the old path left behind.
    const before = (await h.service.createConversionReward(
      grant(h.userId, { reward_kind: 'prize' }),
      'key-c3',
      ACTOR,
    )) as Record<string, unknown>;

    const retried = (await h.service.createConversionReward(
      grant(h.userId, { reward_kind: 'compensation' }),
      'key-c3',
      ACTOR,
    )) as Record<string, unknown>;

    expect(h.conversions).toHaveLength(1);
    expect(h.adjustments).toHaveLength(0);
    expect(String(retried._id)).toBe(String(before._id));
  });

  it('C4: with the switch on, a key that already granted a compensation reward record replays it', async () => {
    process.env[FLAG_ENV] = '1';
    const h = buildHarness();
    const userObjectId = new Types.ObjectId(h.userId);
    h.adjustments.push({
      _id: new Types.ObjectId(),
      createdAt: new Date('2026-10-19T03:00:00.000Z'),
      user_id: userObjectId,
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: 'Order not tracked',
      reward_kind: 'compensation',
      reference: 'Shopee #EXAMPLE123',
      admin_id: 'admin-7',
      admin_name: 'Admin A',
      idempotency_key: 'key-c4',
      idempotency_effect_hash: createHash('sha256')
        .update(
          '{"amount":50,"currency":"THB","reason":"Order not tracked","reference":"Shopee #EXAMPLE123","reward_kind":"compensation","type":"credit"}',
        )
        .digest('hex'),
    });
    const seeded = h.adjustments[0];

    const replayed = (await h.service.createConversionReward(
      grant(h.userId, { reward_kind: 'compensation' }),
      'key-c4',
      ACTOR,
    )) as Record<string, unknown>;

    expect(h.adjustments).toHaveLength(1);
    expect(h.conversions).toHaveLength(0);
    expect(String(replayed._id)).toBe(String(seeded._id));
  });
});

/**
 * #5124: decision A on #3504, "a frozen wallet is never paid". Create Reward
 * refuses a frozen wallet with the switch on or off, and writes nothing. The
 * flag is read from the member row locked inside the grant's transaction, so a
 * freeze that lands after the member lookup is still refused.
 *
 * Quest rank prizes share this method but are left as they are until the
 * founder answers batch question 5; the last test pins that.
 */
describe('Create Reward refuses a frozen wallet (#5124)', () => {
  const saved = {
    flag: process.env[FLAG_ENV],
    ready: process.env[READY_ENV],
  };
  beforeEach(() => {
    process.env[READY_ENV] = 'true';
    delete process.env[FLAG_ENV];
  });
  afterAll(() => {
    for (const [name, value] of [
      [FLAG_ENV, saved.flag],
      [READY_ENV, saved.ready],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const FROZEN_MESSAGE =
    "This member's wallet is frozen. Unfreeze it before giving a reward. Nothing was credited.";

  it.each(['0', '1'])(
    'given a frozen wallet (switch %s) > refused with a plain message, and nothing is written',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({
        storedUser: { wallet_frozen: true },
        lockedUser: { wallet_frozen: true },
      });

      const refusal = await refusalOf(
        h.service.createConversionReward(grant(h.userId), 'key-frozen', ACTOR),
      );

      expectRefusal(refusal, 403, 'MEMBER_WALLET_FROZEN');
      expect(refusal.getResponse()).toMatchObject({ message: FROZEN_MESSAGE });
      expect(h.conversions).toHaveLength(0);
      expect(h.adjustments).toHaveLength(0);
      expect(h.activityRows).toHaveLength(0);
    },
  );

  it.each(['0', '1'])(
    'given a wallet frozen after the member lookup (switch %s) > still refused, because the flag is read under the lock',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({ lockedUser: { wallet_frozen: true } });

      const refusal = await refusalOf(
        h.service.createConversionReward(grant(h.userId), 'key-race', ACTOR),
      );

      expectRefusal(refusal, 403, 'MEMBER_WALLET_FROZEN');
      expect(h.conversions).toHaveLength(0);
      expect(h.adjustments).toHaveLength(0);
      expect(h.activityRows).toHaveLength(0);
      expect(h.userModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(h.userId), merged_into_user_id: null },
        { $inc: { withdraw_lock_seq: 1 } },
        expect.objectContaining({ session: expect.anything() }),
      );
    },
  );

  // #4336 (#5199 review M2): after a merge commits, the closed account takes
  // no reward; the lock matches only an account with no merge pointer.
  it.each([
    ['0', 'an id', () => new Types.ObjectId()],
    ['1', 'an id', () => new Types.ObjectId()],
    ['0', 'a malformed value', () => 'not-an-id'],
    ['1', 'a malformed value', () => 'not-an-id'],
  ])(
    'given an account merged into another (switch %s, pointer: %s) > refused 409, and nothing is written',
    async (flag, _label, pointer) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({
        lockedUser: { merged_into_user_id: pointer() },
      });

      const refusal = await refusalOf(
        h.service.createConversionReward(grant(h.userId), 'key-merged', ACTOR),
      );

      expect(refusal).toEqual(
        new ConflictException(MERGED_ACCOUNT_REFUSED_MESSAGE),
      );
      expect(h.conversions).toHaveLength(0);
      expect(h.adjustments).toHaveLength(0);
      expect(h.activityRows).toHaveLength(0);
      expect(h.userModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(h.userId), merged_into_user_id: null },
        { $inc: { withdraw_lock_seq: 1 } },
        expect.objectContaining({ session: expect.anything() }),
      );
    },
  );

  // Review LOW-1 on #5137: a key that already paid must never be answered
  // "Nothing was credited", or the admin drops the command and may grant
  // again. Every replay and already-granted check wins over the refusal.
  it('given a same-key conversion granted before the freeze, retried with the switch on > returns that original grant, not 403', async () => {
    const h = buildHarness();
    process.env[FLAG_ENV] = '0';
    const original = (await h.service.createConversionReward(
      grant(h.userId),
      'key-flip-frozen',
      ACTOR,
    )) as Record<string, unknown>;
    h.lockedUser.wallet_frozen = true;
    process.env[FLAG_ENV] = '1';

    const retried = (await h.service.createConversionReward(
      grant(h.userId),
      'key-flip-frozen',
      ACTOR,
    )) as Record<string, unknown>;

    expect(String(retried._id)).toBe(String(original._id));
    expect(h.conversions).toHaveLength(1);
    expect(h.adjustments).toHaveLength(0);
    expect(h.activityRows).toHaveLength(1);
  });

  it('given a same-key conversion that commits while the switch-on grant is in flight, on a now-frozen wallet > answers already granted, not 403', async () => {
    process.env[FLAG_ENV] = '1';
    const h = buildHarness({ lockedUser: { wallet_frozen: true } });
    // The conversion from the other instance is not there when the grant
    // first looks, and is there inside the grant's transaction.
    const racing = {
      _id: new Types.ObjectId(),
      reward_idempotency_key: 'key-racing-frozen',
    };
    h.conversionModel.findOne.mockImplementation(() => ({
      session: () => ({ exec: async () => racing }),
      exec: async () => null,
    }));

    const refusal = await refusalOf(
      h.service.createConversionReward(
        grant(h.userId),
        'key-racing-frozen',
        ACTOR,
      ),
    );

    expectRefusal(refusal, 409, 'REWARD_KEY_ALREADY_GRANTED_AS_CONVERSION');
    expect(h.adjustments).toHaveLength(0);
    expect(h.activityRows).toHaveLength(0);
  });

  it('given a reward granted before the freeze (switch off) > its retry replays the conversion and writes nothing new', async () => {
    const h = buildHarness();
    const first = (await h.service.createConversionReward(
      grant(h.userId),
      'key-before-freeze',
      ACTOR,
    )) as Record<string, unknown>;
    h.lockedUser.wallet_frozen = true;

    const retried = (await h.service.createConversionReward(
      grant(h.userId),
      'key-before-freeze',
      ACTOR,
    )) as Record<string, unknown>;

    expect(String(retried._id)).toBe(String(first._id));
    expect(h.conversions).toHaveLength(1);
    expect(h.activityRows).toHaveLength(1);
  });

  it.each(['0', '1'])(
    'control: given a wallet that is not frozen (switch %s) > the reward is written as before',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({ lockedUser: { wallet_frozen: false } });

      await h.service.createConversionReward(grant(h.userId), 'key-ok', ACTOR);

      expect(h.conversions.length + h.adjustments.length).toBe(1);
      expect(h.activityRows).toHaveLength(1);
    },
  );

  it.each(['0', '1'])(
    'quest rank prize to a frozen wallet (switch %s) > paid exactly as today, pending founder batch question 5',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({
        storedUser: { wallet_frozen: true },
        lockedUser: { wallet_frozen: true },
      });
      const questId = new Types.ObjectId().toHexString();

      const result = (await h.service.createConversionReward(
        {
          reward_type: 'GoGoQuest rank 1',
          reward_amount: 1200,
          reward_currency: 'THB',
          user: h.userId,
        },
        'key-quest-frozen',
        ACTOR,
        undefined,
        {
          questId,
          rank: 1,
          payoutKey: 'quest:payout:frozen',
          reason: 'Rank 1 prize, paid by hand',
        },
      )) as Record<string, unknown>;

      expect(h.conversions).toHaveLength(1);
      expect(h.adjustments).toHaveLength(0);
      expect(result).toMatchObject({
        offer_name: 'reward_conversion_quest',
        conversion_status: 'approved',
        payout: 1200,
        currency: 'THB',
        adv_sub3: questId,
        adv_sub5: '1',
        quest_payout_key: 'quest:payout:frozen',
      });
      // The quest path reads no frozen flag. Since #5199 round 2 (F1) it
      // takes the member lock, which refuses only a merged account.
      expect(h.userModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(h.userId), merged_into_user_id: null },
        { $inc: { withdraw_lock_seq: 1 } },
        expect.objectContaining({ session: expect.anything() }),
      );
    },
  );

  // #4336 (#5199 review round 2, F1): a quest rank prize is a money write
  // too. Paid to an account merged into another, it is refused with the
  // merged 409 and nothing is written; it is not forwarded to the kept
  // account (a founder decision). A malformed pointer is refused the same way.
  it.each([
    ['0', 'an id', () => new Types.ObjectId()],
    ['1', 'an id', () => new Types.ObjectId()],
    ['0', 'a malformed value', () => 'not-an-id'],
    ['1', 'a malformed value', () => ''],
  ])(
    'quest rank prize to an account merged into another (switch %s, pointer: %s) > refused 409, nothing written',
    async (flag, _label, pointer) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({
        lockedUser: { merged_into_user_id: pointer() },
      });
      const questId = new Types.ObjectId().toHexString();

      const refusal = await refusalOf(
        h.service.createConversionReward(
          {
            reward_type: 'GoGoQuest rank 2',
            reward_amount: 600,
            reward_currency: 'THB',
            user: h.userId,
          },
          'key-quest-merged',
          ACTOR,
          undefined,
          {
            questId,
            rank: 2,
            payoutKey: 'quest:payout:merged',
            reason: 'Rank 2 prize, paid by hand',
          },
        ),
      );

      expect(refusal).toEqual(
        new ConflictException(MERGED_ACCOUNT_REFUSED_MESSAGE),
      );
      expect(h.conversions).toHaveLength(0);
      expect(h.adjustments).toHaveLength(0);
      expect(h.activityRows).toHaveLength(0);
      expect(h.userModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(h.userId), merged_into_user_id: null },
        { $inc: { withdraw_lock_seq: 1 } },
        expect.objectContaining({ session: expect.anything() }),
      );
    },
  );
});

/**
 * #3504 S0: Create Reward pays at most 10,000.00 THB or 300.00 USD per reward,
 * switch on or off, compared in whole satang or cents. The cap runs after every
 * replay and already-granted check, so a key that paid before the cap still
 * replays. Quest rank prizes keep today's rules.
 */
describe('Create Reward cap (#3504 S0)', () => {
  const saved = {
    flag: process.env[FLAG_ENV],
    ready: process.env[READY_ENV],
  };
  beforeEach(() => {
    process.env[READY_ENV] = 'true';
    delete process.env[FLAG_ENV];
  });
  afterAll(() => {
    for (const [name, value] of [
      [FLAG_ENV, saved.flag],
      [READY_ENV, saved.ready],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const amountOf = (currency: 'THB' | 'USD', amount: number) => ({
    reward_amount: amount,
    reward_currency: currency,
  });

  it.each<[string, 'THB' | 'USD', number]>([
    ['0', 'THB', 10000],
    ['1', 'THB', 10000],
    ['0', 'USD', 300],
    ['1', 'USD', 300],
  ])(
    'switch %s: %s %s is written (the cap itself is allowed)',
    async (flag, currency, amount) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness();

      await h.service.createConversionReward(
        grant(h.userId, amountOf(currency, amount)),
        `key-cap-ok-${flag}-${currency}`,
        ACTOR,
      );

      expect(h.conversions.length + h.adjustments.length).toBe(1);
      expect(h.activityRows).toHaveLength(1);
    },
  );

  it.each<[string, 'THB' | 'USD', number, string]>([
    ['0', 'THB', 10000.01, '10,000.00 THB'],
    ['1', 'THB', 10000.01, '10,000.00 THB'],
    ['0', 'USD', 300.01, '300.00 USD'],
    ['1', 'USD', 300.01, '300.00 USD'],
  ])(
    'switch %s: %s %s > 400 REWARD_OVER_CAP, and nothing is written',
    async (flag, currency, amount, capText) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness();

      const refusal = await refusalOf(
        h.service.createConversionReward(
          grant(h.userId, amountOf(currency, amount)),
          `key-cap-over-${flag}-${currency}`,
          ACTOR,
        ),
      );

      expectRefusal(refusal, 400, 'REWARD_OVER_CAP');
      expect(refusal.getResponse()).toMatchObject({
        message: `A reward can be at most ${capText}. Nothing was credited.`,
      });
      expect(h.conversions).toHaveLength(0);
      expect(h.adjustments).toHaveLength(0);
      expect(h.activityRows).toHaveLength(0);
    },
  );

  it('switch 0: 10,000.000001 THB (six decimals, the old path allows them) > 400 REWARD_OVER_CAP', async () => {
    const h = buildHarness();

    const refusal = await refusalOf(
      h.service.createConversionReward(
        grant(h.userId, { reward_amount: 10000.000001 }),
        'key-cap-micro',
        ACTOR,
      ),
    );

    expectRefusal(refusal, 400, 'REWARD_OVER_CAP');
    expect(h.conversions).toHaveLength(0);
  });

  it('switch 0: a key that paid 15,000.00 THB before the cap replays that conversion, not 400', async () => {
    const h = buildHarness();
    const seeded = seedConversionGrant(h, 'key-precap-off', 15000);

    const replayed = (await h.service.createConversionReward(
      grant(h.userId, { reward_amount: 15000 }),
      'key-precap-off',
      ACTOR,
    )) as Record<string, unknown>;

    expect(String(replayed._id)).toBe(String(seeded._id));
    expect(h.conversions).toHaveLength(1);
    expect(h.activityRows).toHaveLength(0);
  });

  it('switch 1: a key that paid 15,000.00 THB before the cap replays that reward record, not 400', async () => {
    process.env[FLAG_ENV] = '1';
    const h = buildHarness();
    h.adjustments.push({
      _id: new Types.ObjectId(),
      createdAt: new Date('2026-10-19T03:00:00.000Z'),
      user_id: new Types.ObjectId(h.userId),
      type: 'credit',
      amount: 15000,
      currency: 'THB',
      reason: 'Order not tracked',
      reward_kind: 'prize',
      reference: 'Shopee #EXAMPLE123',
      admin_id: 'admin-7',
      admin_name: 'Admin A',
      idempotency_key: 'key-precap-on',
      idempotency_effect_hash: createHash('sha256')
        .update(
          '{"amount":15000,"currency":"THB","reason":"Order not tracked","reference":"Shopee #EXAMPLE123","reward_kind":"prize","type":"credit"}',
        )
        .digest('hex'),
    });
    const seeded = h.adjustments[0];

    const replayed = (await h.service.createConversionReward(
      grant(h.userId, { reward_amount: 15000 }),
      'key-precap-on',
      ACTOR,
    )) as Record<string, unknown>;

    expect(String(replayed._id)).toBe(String(seeded._id));
    expect(h.adjustments).toHaveLength(1);
    expect(h.activityRows).toHaveLength(0);
  });

  it('switch 0: a key already spent on a 15,000.00 THB reward record > 409 REWARD_KEY_ALREADY_GRANTED_AS_RECORD, not 400 (the cap runs after the spent-key check)', async () => {
    const h = buildHarness();
    h.adjustments.push({
      _id: new Types.ObjectId(),
      createdAt: new Date('2026-10-19T03:00:00.000Z'),
      user_id: new Types.ObjectId(h.userId),
      type: 'credit',
      amount: 15000,
      currency: 'THB',
      reason: 'Order not tracked',
      reward_kind: 'prize',
      reference: 'Shopee #EXAMPLE123',
      admin_id: 'admin-7',
      admin_name: 'Admin A',
      idempotency_key: 'key-spent-precap',
      idempotency_effect_hash: createHash('sha256')
        .update(
          '{"amount":15000,"currency":"THB","reason":"Order not tracked","reference":"Shopee #EXAMPLE123","reward_kind":"prize","type":"credit"}',
        )
        .digest('hex'),
    });

    const refusal = await refusalOf(
      h.service.createConversionReward(
        grant(h.userId, { reward_amount: 15000 }),
        'key-spent-precap',
        ACTOR,
      ),
    );

    expectRefusal(refusal, 409, 'REWARD_KEY_ALREADY_GRANTED_AS_RECORD');
    expect(h.conversions).toHaveLength(0);
    expect(h.adjustments).toHaveLength(1);
    expect(h.activityRows).toHaveLength(0);
  });

  it.each(['0', '1'])(
    'switch %s: a quest rank prize of 20,000.00 THB is paid as today (quest prizes skip the cap)',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness();
      const questId = new Types.ObjectId().toHexString();

      await h.service.createConversionReward(
        {
          reward_type: 'GoGoQuest rank 1',
          reward_amount: 20000,
          reward_currency: 'THB',
          user: h.userId,
        },
        `key-quest-cap-${flag}`,
        ACTOR,
        undefined,
        {
          questId,
          rank: 1,
          payoutKey: `quest:payout:cap-${flag}`,
          reason: 'Rank 1 prize, paid by hand',
        },
      );

      expect(h.conversions).toHaveLength(1);
      expect(h.conversions[0]).toMatchObject({
        payout: 20000,
        adv_sub3: questId,
      });
    },
  );

  it.each(['0', '1'])(
    'switch %s: over the cap and closed > 400 REWARD_OVER_CAP (the amount is checked before the member)',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({
        lockedUser: { anonymized_at: new Date('2026-10-30T00:00:00.000Z') },
      });

      const refusal = await refusalOf(
        h.service.createConversionReward(
          grant(h.userId, { reward_amount: 10000.01 }),
          `key-cap-closed-${flag}`,
          ACTOR,
        ),
      );

      expectRefusal(refusal, 400, 'REWARD_OVER_CAP');
      expect(h.conversions.length + h.adjustments.length).toBe(0);
    },
  );
});

/**
 * #3504 S0: Create Reward refuses a closed account (#5124's rule: anonymized,
 * or a deletion scheduled) with 403 MEMBER_ACCOUNT_CLOSED, switch on or off,
 * read from the member row locked inside the grant's transaction and checked
 * before the frozen wallet. A merged account keeps #4336's 409 (pinned above).
 * Quest rank prizes keep today's rules.
 */
describe('Create Reward refuses a closed account (#3504 S0)', () => {
  const saved = {
    flag: process.env[FLAG_ENV],
    ready: process.env[READY_ENV],
  };
  beforeEach(() => {
    process.env[READY_ENV] = 'true';
    delete process.env[FLAG_ENV];
  });
  afterAll(() => {
    for (const [name, value] of [
      [FLAG_ENV, saved.flag],
      [READY_ENV, saved.ready],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const CLOSED_MESSAGE =
    "This member's account is closed or is being deleted. Nothing was credited.";
  const ANONYMIZED = { anonymized_at: new Date('2026-10-30T00:00:00.000Z') };
  const DELETING = {
    deletion_scheduled_for: new Date('2026-11-30T00:00:00.000Z'),
  };

  it.each<[string, string, Record<string, unknown>]>([
    ['0', 'anonymized', ANONYMIZED],
    ['1', 'anonymized', ANONYMIZED],
    ['0', 'scheduled for deletion', DELETING],
    ['1', 'scheduled for deletion', DELETING],
  ])(
    'switch %s: an account %s > 403 MEMBER_ACCOUNT_CLOSED, and nothing is written',
    async (flag, _label, closed) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({ storedUser: closed, lockedUser: closed });

      const refusal = await refusalOf(
        h.service.createConversionReward(
          grant(h.userId),
          `key-closed-${flag}`,
          ACTOR,
        ),
      );

      expectRefusal(refusal, 403, 'MEMBER_ACCOUNT_CLOSED');
      expect(refusal.getResponse()).toMatchObject({ message: CLOSED_MESSAGE });
      expect(h.conversions).toHaveLength(0);
      expect(h.adjustments).toHaveLength(0);
      expect(h.activityRows).toHaveLength(0);
    },
  );

  it.each(['0', '1'])(
    'switch %s: closed after the member lookup > still refused, because it is read under the lock',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({ lockedUser: DELETING });

      const refusal = await refusalOf(
        h.service.createConversionReward(
          grant(h.userId),
          `key-closed-race-${flag}`,
          ACTOR,
        ),
      );

      expectRefusal(refusal, 403, 'MEMBER_ACCOUNT_CLOSED');
      expect(h.conversions.length + h.adjustments.length).toBe(0);
      expect(h.userModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(h.userId), merged_into_user_id: null },
        { $inc: { withdraw_lock_seq: 1 } },
        expect.objectContaining({ session: expect.anything() }),
      );
    },
  );

  it.each(['0', '1'])(
    'switch %s: closed and frozen > MEMBER_ACCOUNT_CLOSED, because closed is checked first',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({
        lockedUser: { ...ANONYMIZED, wallet_frozen: true },
      });

      const refusal = await refusalOf(
        h.service.createConversionReward(
          grant(h.userId),
          `key-closed-frozen-${flag}`,
          ACTOR,
        ),
      );

      expectRefusal(refusal, 403, 'MEMBER_ACCOUNT_CLOSED');
    },
  );

  it.each(['0', '1'])(
    'switch %s: a key granted before the account closed > its retry replays the grant, not 403',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness();
      const first = (await h.service.createConversionReward(
        grant(h.userId),
        `key-before-close-${flag}`,
        ACTOR,
      )) as Record<string, unknown>;
      Object.assign(h.lockedUser, ANONYMIZED);
      // S0 review LOW-1(b): the looked-up row is closed too, so a closed
      // check moved before the transaction fails this pin.
      Object.assign(h.storedUser, ANONYMIZED);

      const retried = (await h.service.createConversionReward(
        grant(h.userId),
        `key-before-close-${flag}`,
        ACTOR,
      )) as Record<string, unknown>;

      expect(String(retried._id)).toBe(String(first._id));
      expect(h.conversions.length + h.adjustments.length).toBe(1);
      expect(h.activityRows).toHaveLength(1);
    },
  );

  it.each(['0', '1'])(
    'switch %s: a quest rank prize to a closed account is paid as today',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({
        storedUser: ANONYMIZED,
        lockedUser: ANONYMIZED,
      });
      const questId = new Types.ObjectId().toHexString();

      await h.service.createConversionReward(
        {
          reward_type: 'GoGoQuest rank 3',
          reward_amount: 300,
          reward_currency: 'THB',
          user: h.userId,
        },
        `key-quest-closed-${flag}`,
        ACTOR,
        undefined,
        {
          questId,
          rank: 3,
          payoutKey: `quest:payout:closed-${flag}`,
          reason: 'Rank 3 prize, paid by hand',
        },
      );

      expect(h.conversions).toHaveLength(1);
      expect(h.adjustments).toHaveLength(0);
    },
  );

  it.each(['0', '1'])(
    'control: switch %s, anonymized_at and deletion_scheduled_for both null > written',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({
        lockedUser: { anonymized_at: null, deletion_scheduled_for: null },
      });

      await h.service.createConversionReward(
        grant(h.userId),
        `key-open-${flag}`,
        ACTOR,
      );

      expect(h.conversions.length + h.adjustments.length).toBe(1);
    },
  );
});

/**
 * #5376 (founder, 3 Nov 2026): every admin credit refuses a disabled account
 * (it cannot sign in) with 403 MEMBER_ACCOUNT_DISABLED, as "Give points now"
 * (#5325) and "Add extra cashback" do. Switch on or off, read from the member
 * row locked inside the grant's transaction, after the replay checks, in the
 * order closed, disabled, frozen. Quest rank prizes keep today's rules.
 */
describe('Create Reward refuses a disabled account (#5376)', () => {
  const saved = {
    flag: process.env[FLAG_ENV],
    ready: process.env[READY_ENV],
  };
  beforeEach(() => {
    process.env[READY_ENV] = 'true';
    delete process.env[FLAG_ENV];
  });
  afterAll(() => {
    for (const [name, value] of [
      [FLAG_ENV, saved.flag],
      [READY_ENV, saved.ready],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const DISABLED_MESSAGE =
    "This member's account is disabled, so they cannot sign in. Nothing was credited.";
  const DISABLED = { disabled: true };
  const ANONYMIZED = { anonymized_at: new Date('2026-10-30T00:00:00.000Z') };

  it.each(['0', '1'])(
    'switch %s: a disabled account > 403 MEMBER_ACCOUNT_DISABLED, and nothing is written',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({ storedUser: DISABLED, lockedUser: DISABLED });

      const refusal = await refusalOf(
        h.service.createConversionReward(
          grant(h.userId),
          `key-disabled-${flag}`,
          ACTOR,
        ),
      );

      expectRefusal(refusal, 403, 'MEMBER_ACCOUNT_DISABLED');
      expect(refusal.getResponse()).toEqual({
        code: 'MEMBER_ACCOUNT_DISABLED',
        message: DISABLED_MESSAGE,
      });
      expect(h.conversions).toHaveLength(0);
      expect(h.adjustments).toHaveLength(0);
      expect(h.activityRows).toHaveLength(0);
    },
  );

  it.each(['0', '1'])(
    'switch %s: disabled after the member lookup > still refused, because it is read under the lock',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({ lockedUser: DISABLED });

      const refusal = await refusalOf(
        h.service.createConversionReward(
          grant(h.userId),
          `key-disabled-race-${flag}`,
          ACTOR,
        ),
      );

      expectRefusal(refusal, 403, 'MEMBER_ACCOUNT_DISABLED');
      expect(h.conversions.length + h.adjustments.length).toBe(0);
      expect(h.userModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(h.userId), merged_into_user_id: null },
        { $inc: { withdraw_lock_seq: 1 } },
        expect.objectContaining({ session: expect.anything() }),
      );
    },
  );

  it.each(['0', '1'])(
    'switch %s: anonymized and disabled > MEMBER_ACCOUNT_CLOSED, because closed is checked first',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({ lockedUser: { ...ANONYMIZED, ...DISABLED } });

      const refusal = await refusalOf(
        h.service.createConversionReward(
          grant(h.userId),
          `key-closed-disabled-${flag}`,
          ACTOR,
        ),
      );

      expectRefusal(refusal, 403, 'MEMBER_ACCOUNT_CLOSED');
    },
  );

  it.each(['0', '1'])(
    'switch %s: disabled and frozen > MEMBER_ACCOUNT_DISABLED, because disabled is checked before frozen',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({
        lockedUser: { ...DISABLED, wallet_frozen: true },
      });

      const refusal = await refusalOf(
        h.service.createConversionReward(
          grant(h.userId),
          `key-disabled-frozen-${flag}`,
          ACTOR,
        ),
      );

      expectRefusal(refusal, 403, 'MEMBER_ACCOUNT_DISABLED');
    },
  );

  it.each(['0', '1'])(
    'switch %s: a key granted before the account was disabled > its retry replays the grant, not 403',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness();
      const first = (await h.service.createConversionReward(
        grant(h.userId),
        `key-before-disable-${flag}`,
        ACTOR,
      )) as Record<string, unknown>;
      Object.assign(h.lockedUser, DISABLED);
      Object.assign(h.storedUser, DISABLED);

      const retried = (await h.service.createConversionReward(
        grant(h.userId),
        `key-before-disable-${flag}`,
        ACTOR,
      )) as Record<string, unknown>;

      expect(String(retried._id)).toBe(String(first._id));
      expect(h.conversions.length + h.adjustments.length).toBe(1);
      expect(h.activityRows).toHaveLength(1);
    },
  );

  it.each(['0', '1'])(
    'switch %s: a quest rank prize to a disabled account is paid as today',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({ storedUser: DISABLED, lockedUser: DISABLED });
      const questId = new Types.ObjectId().toHexString();

      await h.service.createConversionReward(
        {
          reward_type: 'GoGoQuest rank 3',
          reward_amount: 300,
          reward_currency: 'THB',
          user: h.userId,
        },
        `key-quest-disabled-${flag}`,
        ACTOR,
        undefined,
        {
          questId,
          rank: 3,
          payoutKey: `quest:payout:disabled-${flag}`,
          reason: 'Rank 3 prize, paid by hand',
        },
      );

      expect(h.conversions).toHaveLength(1);
      expect(h.adjustments).toHaveLength(0);
    },
  );

  it.each<[string, unknown]>([
    ['0', false],
    ['1', false],
    ['0', null],
    ['1', 'true'],
  ])(
    'control: switch %s, disabled %p (not the literal true) > written',
    async (flag, disabled) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({ lockedUser: { disabled } });

      await h.service.createConversionReward(
        grant(h.userId),
        `key-enabled-${flag}-${String(disabled)}`,
        ACTOR,
      );

      expect(h.conversions.length + h.adjustments.length).toBe(1);
    },
  );
});

/**
 * #5484 (founder answer 4 Nov 2026, option B). A send refused for a reason
 * that is final for its key is recorded after its transaction aborted: the
 * key, the member, the admin from the session and the refusal, the first one
 * only. That record is the server's own proof of who asked for a reward that
 * never paid, so a money approver can later release the key. Recording never
 * changes the refusal. A released key never pays again, on either path.
 */
describe('#5484 Create Reward records a refused key, and a released key never pays', () => {
  const saved = {
    flag: process.env[FLAG_ENV],
    ready: process.env[READY_ENV],
  };
  beforeEach(() => {
    process.env[READY_ENV] = 'true';
    delete process.env[FLAG_ENV];
  });
  afterAll(() => {
    for (const [name, value] of [
      [FLAG_ENV, saved.flag],
      [READY_ENV, saved.ready],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const ANONYMIZED = { anonymized_at: new Date('2026-10-30T00:00:00.000Z') };
  const OTHER_ACTOR = { id: 'admin-9', label: 'Admin B', role: 'superadmin' };
  type HarnessOptions = Parameters<typeof buildHarness>[0];
  type RefusalCase = [
    string,
    HarnessOptions,
    Record<string, unknown>,
    number,
    string,
  ];
  const REFUSALS: RefusalCase[] = [
    [
      'a closed account',
      { storedUser: ANONYMIZED, lockedUser: ANONYMIZED },
      {},
      403,
      'account_closed',
    ],
    [
      'a frozen wallet',
      { lockedUser: { wallet_frozen: true } },
      {},
      403,
      'wallet_frozen',
    ],
    [
      'a disabled account',
      { lockedUser: { disabled: true } },
      {},
      403,
      'account_disabled',
    ],
    [
      'a merged account',
      { lockedUser: { merged_into_user_id: new Types.ObjectId() } },
      {},
      409,
      'account_merged',
    ],
    [
      'no member at the lookup',
      { memberGone: 'lookup' },
      {},
      400,
      'member_not_found',
    ],
    ['over the cap', {}, { reward_amount: 10_000.01 }, 400, 'over_cap'],
    [
      'a new compensation',
      {},
      { reward_kind: 'compensation' },
      400,
      'compensation',
    ],
  ];
  const BOTH_SWITCHES = (['0', '1'] as const).flatMap((flag) =>
    REFUSALS.map(
      ([label, options, patch, status, code]) =>
        [flag, label, options, patch, status, code] as const,
    ),
  );

  it.each(BOTH_SWITCHES)(
    'switch %s, %s > the same refusal, nothing written, and one record of the key, the member and the session admin, outside the transaction',
    async (flag, _label, options, patch, status, code) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness(options);
      const key = `admin-reward:refused-${flag}-${code}`;

      const refusal = await refusalOf(
        h.service.createConversionReward(grant(h.userId, patch), key, ACTOR),
      );

      expect(refusal.getStatus()).toBe(status);
      expect(h.conversions.length + h.adjustments.length).toBe(0);
      expect(h.activityRows).toHaveLength(0);
      expect(h.keys.refusals).toEqual([
        {
          _id: expect.any(Types.ObjectId),
          idempotency_key: key,
          user_id: new Types.ObjectId(h.userId),
          actor_id: ACTOR.id,
          actor_label: ACTOR.label,
          code,
          source: 'single',
          createdAt: expect.any(Date),
        },
      ]);
      // An upsert with no session: never part of the aborted transaction.
      expect(h.keys.refusalWrites).toHaveLength(1);
      expect(h.keys.refusalWrites[0].options).toEqual({ upsert: true });
      expect(h.keys.refusalWrites[0].update).toEqual({
        $setOnInsert: expect.any(Object),
      });
    },
  );

  it.each(['0', '1'])(
    'switch %s: no member under the lock > refused, and recorded as member_not_found',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({ memberGone: 'lock' });

      const refusal = await refusalOf(
        h.service.createConversionReward(
          grant(h.userId),
          `admin-reward:gone-${flag}`,
          ACTOR,
        ),
      );

      expect(refusal.getStatus()).toBe(flag === '0' ? 400 : 404);
      expect(h.keys.refusals).toEqual([
        expect.objectContaining({
          idempotency_key: `admin-reward:gone-${flag}`,
          code: 'member_not_found',
        }),
      ]);
    },
  );

  it.each(['0', '1'])(
    'switch %s: a grant that pays writes no refusal record',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness();

      await h.service.createConversionReward(
        grant(h.userId),
        `admin-reward:paid-${flag}`,
        ACTOR,
      );

      expect(h.conversions.length + h.adjustments.length).toBe(1);
      expect(h.keys.refusals).toHaveLength(0);
      expect(h.keys.refusalWrites).toHaveLength(0);
    },
  );

  it.each(['0', '1'])(
    'switch %s: a key conflict (the key holds another reward) is never recorded',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness();
      seedConversionGrant(h, 'admin-reward:conflict', 75);

      const refusal = await refusalOf(
        h.service.createConversionReward(
          grant(h.userId),
          'admin-reward:conflict',
          ACTOR,
        ),
      );

      expect(refusal.getStatus()).toBe(409);
      expect(h.keys.refusals).toHaveLength(0);
    },
  );

  it.each(['0', '1'])(
    'switch %s: a failure that may not be final (a write conflict) is rethrown as it is and never recorded',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness();
      const writeConflict = Object.assign(new Error('WriteConflict'), {
        code: 112,
        errorLabels: ['TransientTransactionError'],
      });
      // Switch 1 writes the reward record through commitWalletAdjustment.
      const model = flag === '0' ? h.conversionModel : h.walletAdjustmentModel;
      model.create.mockRejectedValueOnce(writeConflict);

      const outcome = await h.service
        .createConversionReward(
          grant(h.userId),
          `admin-reward:transient-${flag}`,
          ACTOR,
        )
        .catch((error: unknown) => error);

      expect(outcome).toBe(writeConflict);
      expect(h.keys.refusals).toHaveLength(0);
      expect(h.keys.refusalWrites).toHaveLength(0);
    },
  );

  it.each(['0', '1'])(
    'switch %s: when the record cannot be written, the caller still gets the original refusal',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({ lockedUser: ANONYMIZED });
      h.keys.failures.refusalWrite = new Error('connection reset');
      const reference = buildHarness({ lockedUser: ANONYMIZED });

      const refusal = await refusalOf(
        h.service.createConversionReward(
          grant(h.userId),
          `admin-reward:record-fails-${flag}`,
          ACTOR,
        ),
      );
      const unrecorded = await refusalOf(
        reference.service.createConversionReward(
          grant(reference.userId),
          `admin-reward:record-works-${flag}`,
          ACTOR,
        ),
      );

      expectRefusal(refusal, 403, 'MEMBER_ACCOUNT_CLOSED');
      expect(refusal.getResponse()).toEqual(unrecorded.getResponse());
      expect(h.keys.refusals).toHaveLength(0);
      expect(reference.keys.refusals).toHaveLength(1);
    },
  );

  it('when the unique index cannot be built, nothing is recorded and the refusal is unchanged', async () => {
    const h = buildHarness({ lockedUser: ANONYMIZED });
    h.keys.failures.refusalIndexes = new Error('index build failed');

    const refusal = await refusalOf(
      h.service.createConversionReward(
        grant(h.userId),
        'admin-reward:no-index',
        ACTOR,
      ),
    );

    expectRefusal(refusal, 403, 'MEMBER_ACCOUNT_CLOSED');
    expect(h.keys.refusalWrites).toHaveLength(0);
    expect(h.keys.refusals).toHaveLength(0);
  });

  it('a later refusal of the same key, by another admin or for another member, never overwrites the first record', async () => {
    const h = buildHarness({ lockedUser: ANONYMIZED });
    const key = 'admin-reward:first-wins';
    const otherMember = new Types.ObjectId().toHexString();

    await refusalOf(
      h.service.createConversionReward(grant(h.userId), key, ACTOR),
    );
    await refusalOf(
      h.service.createConversionReward(grant(h.userId), key, OTHER_ACTOR),
    );
    await refusalOf(
      h.service.createConversionReward(grant(otherMember), key, OTHER_ACTOR),
    );

    expect(h.keys.refusals).toHaveLength(1);
    expect(h.keys.refusals[0]).toMatchObject({
      idempotency_key: key,
      user_id: new Types.ObjectId(h.userId),
      actor_id: ACTOR.id,
      actor_label: ACTOR.label,
    });
  });

  it('a quest rank prize refusal is not recorded (the release covers Create Reward only)', async () => {
    const h = buildHarness({
      lockedUser: { merged_into_user_id: new Types.ObjectId() },
    });

    const refusal = await refusalOf(
      h.service.createConversionReward(
        {
          reward_type: 'GoGoQuest rank 3',
          reward_amount: 300,
          reward_currency: 'THB',
          user: h.userId,
        } as never,
        'quest-key-merged',
        ACTOR,
        undefined,
        {
          questId: new Types.ObjectId().toHexString(),
          rank: 3,
          payoutKey: 'quest:payout:merged',
          reason: 'Rank 3 prize',
        },
      ),
    );

    expect(refusal.getStatus()).toBe(409);
    expect(h.keys.refusals).toHaveLength(0);
  });

  it.each([
    ['0', 'an open account', {}],
    ['1', 'an open account', {}],
    ['0', 'a closed account', ANONYMIZED],
    ['1', 'a closed account', ANONYMIZED],
  ])(
    'switch %s, %s: a released key > 409 REWARD_KEY_RELEASED, read under the member lock, and nothing written or recorded',
    async (flag, _label, member) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness({ storedUser: member, lockedUser: member });
      const key = `admin-reward:released-${flag}`;
      h.keys.seedRelease(key, h.userId);
      const read = jest.spyOn(h.keys.releaseModel, 'findOne');

      const refusal = await refusalOf(
        h.service.createConversionReward(grant(h.userId), key, ACTOR),
      );

      expectRefusal(refusal, 409, 'REWARD_KEY_RELEASED');
      expect(refusal.getResponse()).toMatchObject({
        message: ADMIN_V2_REWARD_KEY_RELEASED_MESSAGE,
      });
      expect(h.conversions.length + h.adjustments.length).toBe(0);
      expect(h.activityRows).toHaveLength(0);
      expect(h.keys.refusals).toHaveLength(0);
      expect(h.keys.releaseReads).toEqual([{ key, inSession: true }]);
      expect(read.mock.invocationCallOrder[0]).toBeGreaterThan(
        h.userModel.findOneAndUpdate.mock.invocationCallOrder[0],
      );
    },
  );

  it.each(['0', '1'])(
    'switch %s: a quest rank prize under a released key is refused too',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness();
      h.keys.seedRelease('quest-key-released', h.userId);

      const refusal = await refusalOf(
        h.service.createConversionReward(
          {
            reward_type: 'GoGoQuest rank 2',
            reward_amount: 500,
            reward_currency: 'THB',
            user: h.userId,
          } as never,
          'quest-key-released',
          ACTOR,
          undefined,
          {
            questId: new Types.ObjectId().toHexString(),
            rank: 2,
            payoutKey: 'quest:payout:released',
            reason: 'Rank 2 prize',
          },
        ),
      );

      expectRefusal(refusal, 409, 'REWARD_KEY_RELEASED');
      expect(h.conversions).toHaveLength(0);
    },
  );

  it.each(['0', '1'])(
    'switch %s: a key that is not released pays as before, after one in-session read of the release',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness();
      h.keys.seedRelease('admin-reward:another-key', h.userId);

      await h.service.createConversionReward(
        grant(h.userId),
        `admin-reward:open-${flag}`,
        ACTOR,
      );

      expect(h.conversions.length + h.adjustments.length).toBe(1);
      expect(h.keys.releaseReads).toEqual([
        { key: `admin-reward:open-${flag}`, inSession: true },
      ]);
    },
  );
});

/**
 * #5484 review LOW-2: a release of K for member A locks A's row, and a grant
 * of K for member B locks B's: they would never meet. So a grant reads the
 * key's refusal record under its own member lock and refuses a key the
 * server recorded for another member. The same member's retry still pays.
 */
describe('#5484 review: Create Reward refuses a key recorded as refused for another member', () => {
  const saved = {
    flag: process.env[FLAG_ENV],
    ready: process.env[READY_ENV],
  };
  beforeEach(() => {
    process.env[READY_ENV] = 'true';
    delete process.env[FLAG_ENV];
  });
  afterAll(() => {
    for (const [name, value] of [
      [FLAG_ENV, saved.flag],
      [READY_ENV, saved.ready],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it.each(['0', '1'])(
    'switch %s: a key refused for another member > 409 REWARD_KEY_HELD_FOR_ANOTHER_MEMBER, read under the member lock, nothing written or recorded',
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness();
      const key = `admin-reward:other-member-${flag}`;
      const other = new Types.ObjectId().toHexString();
      h.keys.seedRefusal(key, other);
      const read = jest.spyOn(h.keys.refusalModel, 'findOne');

      const refusal = await refusalOf(
        h.service.createConversionReward(grant(h.userId), key, ACTOR),
      );

      expectRefusal(refusal, 409, 'REWARD_KEY_HELD_FOR_ANOTHER_MEMBER');
      expect(h.conversions.length + h.adjustments.length).toBe(0);
      expect(h.activityRows).toHaveLength(0);
      expect(h.keys.refusals).toHaveLength(1);
      expect(h.keys.refusals[0].user_id).toEqual(new Types.ObjectId(other));
      expect(h.keys.refusalReads).toEqual([{ key, inSession: true }]);
      expect(read.mock.invocationCallOrder[0]).toBeGreaterThan(
        h.userModel.findOneAndUpdate.mock.invocationCallOrder[0],
      );
    },
  );

  it.each(['0', '1'])(
    "switch %s: the same member's retry of a refused key pays once the member can be paid",
    async (flag) => {
      process.env[FLAG_ENV] = flag;
      const h = buildHarness();
      const key = `admin-reward:same-member-${flag}`;
      h.keys.seedRefusal(key, h.userId, { code: 'wallet_frozen' });

      await h.service.createConversionReward(grant(h.userId), key, ACTOR);

      expect(h.conversions.length + h.adjustments.length).toBe(1);
    },
  );
});

/**
 * #4179, founder decision A (1 Nov 2026): Create Reward (the route Give a
 * reward on page 4 sends to) gives a compensation marked not for an order,
 * whose `reference` names the support ticket, as the one reward record. It
 * names no order, so it needs none of #3114's order checks. With the switch
 * off the grant would be a conversion, which keeps neither the kind, the mark
 * nor the ticket, so it is refused there. A compensation without the mark is
 * refused as before. The cap, the closed account and the frozen wallet apply.
 */
describe('Create Reward: a compensation not for an order (#4179)', () => {
  const saved = {
    flag: process.env[FLAG_ENV],
    ready: process.env[READY_ENV],
  };
  beforeEach(() => {
    process.env[READY_ENV] = 'true';
    process.env[FLAG_ENV] = '1';
  });
  afterAll(() => {
    for (const [name, value] of [
      [FLAG_ENV, saved.flag],
      [READY_ENV, saved.ready],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const TICKET = 'CS-2041';
  const notForOrder = (userId: string, patch: Record<string, unknown> = {}) =>
    grant(userId, {
      reward_type: 'Payout was three days late',
      reason: 'Payout was three days late',
      reward_kind: 'compensation',
      reference: TICKET,
      not_for_order: true,
      ...patch,
    });

  it('G1: writes one reward record with the mark and the ticket, and one activity entry carrying both', async () => {
    const h = buildHarness();

    const result = (await h.service.createConversionReward(
      notForOrder(h.userId),
      'key-g1',
      ACTOR,
    )) as Record<string, unknown>;

    expect(h.conversions).toHaveLength(0);
    expect(h.adjustments).toHaveLength(1);
    expect(h.adjustments[0]).toMatchObject({
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reward_kind: 'compensation',
      reason: 'Payout was three days late',
      reference: TICKET,
      not_for_order: true,
      idempotency_key: 'key-g1',
    });
    expect(h.adjustments[0]).not.toHaveProperty('compensation_order');
    expect(result).toMatchObject({
      record: 'wallet_adjustment',
      not_for_order: true,
      reference: TICKET,
    });
    expect(h.activityRows).toHaveLength(1);
    expect(h.activityRows[0]).toMatchObject({
      action: 'conversion.reward_granted',
      entity_type: 'wallet_adjustment',
      metadata: {
        user_id: h.userId,
        reward_kind: 'compensation',
        reason: 'Payout was three days late',
        reference: TICKET,
        not_for_order: true,
        amount: 50,
        currency: 'THB',
      },
    });
    // The entry carries no more about the member than its neighbours do.
    expect(
      Object.keys(h.activityRows[0].metadata as Record<string, unknown>).sort(),
    ).toEqual([
      'adjustment_id',
      'amount',
      'currency',
      'not_for_order',
      'reason',
      'record',
      'reference',
      'reward_kind',
      'user_id',
    ]);
  });

  it('G2: hashes the mark with the amount, currency, reason, ticket, kind and type, as Add extra cashback does', async () => {
    const h = buildHarness();
    await h.service.createConversionReward(
      notForOrder(h.userId),
      'key-g2',
      ACTOR,
    );
    expect(h.adjustments[0].idempotency_effect_hash).toBe(
      createHash('sha256')
        .update(
          `{"amount":50,"currency":"THB","not_for_order":true,"reason":"Payout was three days late","reference":"${TICKET}","reward_kind":"compensation","type":"credit"}`,
        )
        .digest('hex'),
    );
  });

  it.each([
    ['no reference', undefined, 'COMPENSATION_TICKET_REQUIRED'],
    ['a blank reference', '   ', 'COMPENSATION_TICKET_REQUIRED'],
    ['a reference with no digit', 'n/a', 'COMPENSATION_TICKET_INVALID'],
  ])(
    'G3: refuses it with %s (400, nothing written)',
    async (_label, reference, code) => {
      const h = buildHarness();
      const refusal = await refusalOf(
        h.service.createConversionReward(
          notForOrder(h.userId, { reference }),
          'key-g3',
          ACTOR,
        ),
      );
      expectRefusal(refusal, 400, code);
      expect(h.adjustments).toHaveLength(0);
      expect(h.conversions).toHaveLength(0);
      expect(h.activityRows).toHaveLength(0);
    },
  );

  it('G4: refuses the mark with an order field (the pipe refuses the field first; 400, nothing written)', async () => {
    const h = buildHarness();
    const refusal = await refusalOf(
      h.service.createConversionReward(
        notForOrder(h.userId, { order_number: 'LZ2410ABC123' }),
        'key-g4',
        ACTOR,
      ),
    );
    expectRefusal(refusal, 400, 'COMPENSATION_NOT_FOR_ORDER_WITH_ORDER');
    expect(h.adjustments).toHaveLength(0);
  });

  it('G5: refuses the mark on a prize (400, nothing written)', async () => {
    const h = buildHarness();
    const refusal = await refusalOf(
      h.service.createConversionReward(
        notForOrder(h.userId, { reward_kind: 'prize' }),
        'key-g5',
        ACTOR,
      ),
    );
    expectRefusal(refusal, 400, 'COMPENSATION_NOT_FOR_ORDER_UNEXPECTED');
    expect(h.adjustments).toHaveLength(0);
  });

  it.each([
    ['without the mark', undefined],
    ['with the mark false', false],
  ])(
    'G6: still refuses a compensation %s (400 COMPENSATION_FROM_MEMBER_WALLET)',
    async (_label, mark) => {
      const h = buildHarness();
      const refusal = await refusalOf(
        h.service.createConversionReward(
          notForOrder(h.userId, { not_for_order: mark }),
          'key-g6',
          ACTOR,
        ),
      );
      expectRefusal(refusal, 400, 'COMPENSATION_FROM_MEMBER_WALLET');
      expect(h.adjustments).toHaveLength(0);
      expect(h.activityRows).toHaveLength(0);
    },
  );

  it('G7: the same key and body sent again returns the first record and writes nothing new', async () => {
    const h = buildHarness();
    const first = (await h.service.createConversionReward(
      notForOrder(h.userId),
      'key-g7',
      ACTOR,
    )) as Record<string, unknown>;
    const second = (await h.service.createConversionReward(
      notForOrder(h.userId),
      'key-g7',
      ACTOR,
    )) as Record<string, unknown>;

    expect(h.adjustments).toHaveLength(1);
    expect(String(second._id)).toBe(String(first._id));
    expect(h.activityRows).toHaveLength(1);
  });

  it.each([
    ['another ticket', { reference: 'CS-2042' }],
    ['a prize first', null],
  ])(
    'G8: the same key with %s is 409, and one record stays',
    async (_label, patch) => {
      const h = buildHarness();
      if (patch === null) {
        await h.service.createConversionReward(
          grant(h.userId, { reason: 'Payout was three days late' }),
          'key-g8',
          ACTOR,
        );
      } else {
        await h.service.createConversionReward(
          notForOrder(h.userId),
          'key-g8',
          ACTOR,
        );
      }

      await expect(
        h.service.createConversionReward(
          notForOrder(h.userId, patch ?? {}),
          'key-g8',
          ACTOR,
        ),
      ).rejects.toThrow(ConflictException);
      expect(h.adjustments).toHaveLength(1);
      expect(h.activityRows).toHaveLength(1);
    },
  );

  it('G9: the cap applies (10,000.01 THB > 400 REWARD_OVER_CAP, nothing written)', async () => {
    const h = buildHarness();
    const refusal = await refusalOf(
      h.service.createConversionReward(
        notForOrder(h.userId, { reward_amount: 10000.01 }),
        'key-g9',
        ACTOR,
      ),
    );
    expectRefusal(refusal, 400, 'REWARD_OVER_CAP');
    expect(h.adjustments).toHaveLength(0);
  });

  it.each<[string, Record<string, unknown>, number, string]>([
    [
      'a closed account',
      { anonymized_at: new Date('2026-10-30T00:00:00.000Z') },
      403,
      'MEMBER_ACCOUNT_CLOSED',
    ],
    ['a frozen wallet', { wallet_frozen: true }, 403, 'MEMBER_WALLET_FROZEN'],
  ])(
    'G10: %s takes none (nothing written)',
    async (_label, lockedUser, status, code) => {
      const h = buildHarness({ lockedUser });
      const refusal = await refusalOf(
        h.service.createConversionReward(
          notForOrder(h.userId),
          'key-g10',
          ACTOR,
        ),
      );
      expectRefusal(refusal, status, code);
      expect(h.adjustments).toHaveLength(0);
      expect(h.activityRows).toHaveLength(0);
    },
  );

  // #4179 review: with the switch off the mark is checked as the record path
  // checks it (400 for a mark on another kind, or a bad ticket), so it never
  // slips into a conversion; a well-formed mark then waits for the switch.
  it.each([
    ['a prize', 'prize'],
    ['a giveaway', 'giveaway'],
    ['no kind', undefined],
  ])(
    'G12: with the switch off, the mark on %s is refused 400 COMPENSATION_NOT_FOR_ORDER_UNEXPECTED, as with the switch on, and no conversion is written',
    async (_label, kind) => {
      process.env[FLAG_ENV] = '0';
      const h = buildHarness();
      const refusal = await refusalOf(
        h.service.createConversionReward(
          notForOrder(h.userId, { reward_kind: kind }),
          'key-g12',
          ACTOR,
        ),
      );
      expectRefusal(refusal, 400, 'COMPENSATION_NOT_FOR_ORDER_UNEXPECTED');
      expect(h.conversions).toHaveLength(0);
      expect(h.adjustments).toHaveLength(0);
      expect(h.activityRows).toHaveLength(0);
    },
  );

  it('G12: with the switch off, a marked compensation with a blank ticket is refused 400 COMPENSATION_TICKET_REQUIRED, as with the switch on', async () => {
    process.env[FLAG_ENV] = '0';
    const h = buildHarness();
    const refusal = await refusalOf(
      h.service.createConversionReward(
        notForOrder(h.userId, { reference: '   ' }),
        'key-g12-ticket',
        ACTOR,
      ),
    );
    expectRefusal(refusal, 400, 'COMPENSATION_TICKET_REQUIRED');
    expect(h.conversions).toHaveLength(0);
  });

  it('G12 control: with the switch off, a prize with the mark false is the conversion as before', async () => {
    process.env[FLAG_ENV] = '0';
    const h = buildHarness();
    await h.service.createConversionReward(
      notForOrder(h.userId, { reward_kind: 'prize', not_for_order: false }),
      'key-g12-control',
      ACTOR,
    );
    expect(h.conversions).toHaveLength(1);
    expect(h.adjustments).toHaveLength(0);
  });

  it('G13: with the switch off, a key already spent on a reward record answers 409 REWARD_KEY_ALREADY_GRANTED_AS_RECORD, not 503', async () => {
    process.env[FLAG_ENV] = '0';
    const h = buildHarness();
    h.adjustments.push({
      _id: new Types.ObjectId(),
      createdAt: new Date('2026-11-03T03:00:00.000Z'),
      user_id: new Types.ObjectId(h.userId),
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: 'Payout was three days late',
      reward_kind: 'compensation',
      reference: TICKET,
      not_for_order: true,
      admin_id: 'admin-7',
      admin_name: 'Admin A',
      idempotency_key: 'key-g13-record',
      idempotency_effect_hash: 'not-compared',
    });

    const refusal = await refusalOf(
      h.service.createConversionReward(
        notForOrder(h.userId),
        'key-g13-record',
        ACTOR,
      ),
    );

    expectRefusal(refusal, 409, 'REWARD_KEY_ALREADY_GRANTED_AS_RECORD');
    expect(h.conversions).toHaveLength(0);
    expect(h.adjustments).toHaveLength(1);
    expect(h.activityRows).toHaveLength(0);
  });

  it('G13: with the switch off, a key that already granted a conversion replays it, not 503', async () => {
    process.env[FLAG_ENV] = '0';
    const h = buildHarness();
    // The old path wrote the same conversion whatever kind it was granted
    // under (its hash reads no kind, mark or ticket).
    const before = (await h.service.createConversionReward(
      notForOrder(h.userId, { reward_kind: 'prize', not_for_order: undefined }),
      'key-g13-conversion',
      ACTOR,
    )) as Record<string, unknown>;

    const retried = (await h.service.createConversionReward(
      notForOrder(h.userId),
      'key-g13-conversion',
      ACTOR,
    )) as Record<string, unknown>;

    expect(String(retried._id)).toBe(String(before._id));
    expect(h.conversions).toHaveLength(1);
    expect(h.adjustments).toHaveLength(0);
    expect(h.activityRows).toHaveLength(1);
  });

  it('G11: with the switch off it is refused, since a conversion keeps no kind, mark or ticket (503, nothing written)', async () => {
    process.env[FLAG_ENV] = '0';
    const h = buildHarness();
    const refusal = await refusalOf(
      h.service.createConversionReward(notForOrder(h.userId), 'key-g11', ACTOR),
    );
    expectRefusal(refusal, 503, 'COMPENSATION_NOT_FOR_ORDER_OFF');
    expect(refusal.getResponse()).toMatchObject({
      message:
        'Giving a compensation not for an order is switched off. Nothing was credited.',
    });
    expect(h.conversions).toHaveLength(0);
    expect(h.adjustments).toHaveLength(0);
    expect(h.activityRows).toHaveLength(0);
  });

  /*
   * #5484 review L2: #4179's refusals are about the body or the switch, not
   * the key, so none is final for it and none is recorded. A released key
   * sent with the mark is refused either way. A marked compensation refused
   * for the cap or a frozen wallet is final for its key and is recorded.
   */
  describe('#5484 review: the key record and #4179', () => {
    type NeverFinal = readonly [
      string,
      string,
      number,
      string,
      Record<string, unknown>,
    ];
    const BODY_REFUSALS: Array<[string, Record<string, unknown>, string]> = [
      [
        'a mark that is not a boolean',
        { not_for_order: 'yes' },
        'COMPENSATION_NOT_FOR_ORDER_INVALID',
      ],
      [
        'the mark on a prize',
        { reward_kind: 'prize' },
        'COMPENSATION_NOT_FOR_ORDER_UNEXPECTED',
      ],
      [
        'the mark with an order field',
        { order_number: 'LZ2410ABC123' },
        'COMPENSATION_NOT_FOR_ORDER_WITH_ORDER',
      ],
      ['no ticket', { reference: undefined }, 'COMPENSATION_TICKET_REQUIRED'],
      [
        'a reference that is not a ticket',
        { reference: 'n/a' },
        'COMPENSATION_TICKET_INVALID',
      ],
    ];
    const NEVER_FINAL: NeverFinal[] = [
      ...(['0', '1'] as const).flatMap((flag) =>
        BODY_REFUSALS.map(
          ([label, patch, code]) =>
            [flag, label, 400, code, patch] as NeverFinal,
        ),
      ),
      [
        '0',
        'a well-formed mark while the switch is off',
        503,
        'COMPENSATION_NOT_FOR_ORDER_OFF',
        {},
      ],
    ];

    it.each(NEVER_FINAL)(
      'switch %s, %s > %i %s, nothing written, and the key is not recorded',
      async (flag, _label, status, code, patch) => {
        process.env[FLAG_ENV] = flag;
        const h = buildHarness();
        const key = `admin-reward:never-final-${flag}-${code}`;

        const refusal = await refusalOf(
          h.service.createConversionReward(
            notForOrder(h.userId, patch),
            key,
            ACTOR,
          ),
        );

        expectRefusal(refusal, status, code);
        expect(h.conversions.length + h.adjustments.length).toBe(0);
        expect(h.activityRows).toHaveLength(0);
        expect(h.keys.refusals).toHaveLength(0);
        expect(h.keys.refusalWrites).toHaveLength(0);
      },
    );

    it.each<[string, number, string]>([
      ['1', 409, 'REWARD_KEY_RELEASED'],
      ['0', 503, 'COMPENSATION_NOT_FOR_ORDER_OFF'],
    ])(
      'switch %s: a released key sent with the mark > %i %s, nothing written or recorded',
      async (flag, status, code) => {
        process.env[FLAG_ENV] = flag;
        const h = buildHarness();
        const key = `admin-reward:released-mark-${flag}`;
        h.keys.seedRefusal(key, h.userId, { code: 'wallet_frozen' });
        h.keys.seedRelease(key, h.userId);

        const refusal = await refusalOf(
          h.service.createConversionReward(notForOrder(h.userId), key, ACTOR),
        );

        expectRefusal(refusal, status, code);
        expect(h.conversions.length + h.adjustments.length).toBe(0);
        expect(h.activityRows).toHaveLength(0);
        expect(h.keys.refusals).toHaveLength(1);
        expect(h.keys.refusalWrites).toHaveLength(0);
        expect(h.keys.releases).toHaveLength(1);
      },
    );

    it.each<
      [
        string,
        number,
        string,
        string,
        Parameters<typeof buildHarness>[0],
        Record<string, unknown>,
      ]
    >([
      [
        'over the cap',
        400,
        'REWARD_OVER_CAP',
        'over_cap',
        {},
        { reward_amount: 10_000.01 },
      ],
      [
        'to a frozen wallet',
        403,
        'MEMBER_WALLET_FROZEN',
        'wallet_frozen',
        { lockedUser: { wallet_frozen: true } },
        {},
      ],
    ])(
      'switch 1: a marked compensation %s > %i %s, nothing written, and the key is recorded as %s',
      async (_label, status, code, recorded, options, patch) => {
        const h = buildHarness(options);
        const key = `admin-reward:final-mark-${recorded}`;

        const refusal = await refusalOf(
          h.service.createConversionReward(
            notForOrder(h.userId, patch),
            key,
            ACTOR,
          ),
        );

        expectRefusal(refusal, status, code);
        expect(h.conversions.length + h.adjustments.length).toBe(0);
        expect(h.activityRows).toHaveLength(0);
        expect(h.keys.refusals).toEqual([
          expect.objectContaining({
            idempotency_key: key,
            user_id: new Types.ObjectId(h.userId),
            actor_id: ACTOR.id,
            code: recorded,
            source: 'single',
          }),
        ]);
      },
    );
  });
});
