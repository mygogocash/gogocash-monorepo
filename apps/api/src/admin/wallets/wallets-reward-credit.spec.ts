import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Types } from 'mongoose';

import { WalletsService } from './wallets.service';

/**
 * #3483: "Add extra cashback" writes the one reward record — a
 * `walletadjustments` credit with `reward_kind`, a free-text `reason` and an
 * optional `reference` — instead of putting Giveaway/Reward into `reason`.
 *
 * The adjustment store below enforces the real unique index
 * (`user_id + idempotency_key`), so the retry tests prove the wallet is
 * credited once, not merely that a lookup ran.
 */

const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };

function buildHarness() {
  const userId = new Types.ObjectId();
  const adjustments: Record<string, unknown>[] = [];
  const activityRows: Record<string, unknown>[] = [];

  const userModel = {
    findById: jest.fn(() => ({
      lean: () => ({ exec: async () => ({ _id: userId, market: 'TH' }) }),
    })),
    findOneAndUpdate: jest.fn(() => ({
      lean: () => ({ exec: async () => ({ _id: userId, market: 'TH' }) }),
    })),
  };

  const walletAdjustmentModel = {
    findOne: jest.fn(
      (filter: { user_id: unknown; idempotency_key: string }) => ({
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
      }),
    ),
    create: jest.fn(async (docs: Record<string, unknown>[]) => {
      const doc = docs[0];
      if (
        adjustments.some(
          (row) =>
            String(row.user_id) === String(doc.user_id) &&
            row.idempotency_key === doc.idempotency_key,
        )
      ) {
        throw Object.assign(new Error('E11000 duplicate key'), {
          code: 11000,
        });
      }
      const row = {
        _id: new Types.ObjectId(),
        createdAt: new Date(),
        ...doc,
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

  const withdrawService = {
    checkWithdraw: jest.fn(async () => ({
      netAmount: 100,
      netAmountTHB: 3500,
    })),
  };

  const connection = {
    startSession: jest.fn(async () => ({
      withTransaction: async (body: () => Promise<void>) => body(),
      endSession: async () => undefined,
    })),
  };

  const service = Object.create(WalletsService.prototype) as WalletsService;
  Object.assign(service as unknown as Record<string, unknown>, {
    userModel,
    walletAdjustmentModel,
    adminActivity,
    withdrawService,
    connection,
  });
  return {
    service,
    userId: userId.toHexString(),
    adjustments,
    activityRows,
    walletAdjustmentModel,
  };
}

const COMPENSATION = {
  type: 'credit',
  amount: 50,
  currency: 'THB',
  reward_kind: 'compensation',
  reason: 'Order not tracked',
  reference: 'Shopee #EXAMPLE123',
} as const;

describe('WalletsService.adjust reward credits (#3483)', () => {
  it('writes one credit with reward_kind, reason, reference, admin_id and admin_name', async () => {
    const h = buildHarness();

    const record = await h.service.adjust(
      h.userId,
      { ...COMPENSATION, reason: '  Order not tracked  ' } as never,
      ACTOR,
      'reward-key-1',
    );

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
    });
    expect(record).toMatchObject({ reward_kind: 'compensation' });
    expect(h.activityRows).toEqual([
      expect.objectContaining({
        action: 'wallet.adjusted',
        metadata: expect.objectContaining({
          reward_kind: 'compensation',
          reason: 'Order not tracked',
          reference: 'Shopee #EXAMPLE123',
        }),
      }),
    ]);
  });

  it('returns the same record and credits once when the same Idempotency-Key is retried', async () => {
    const h = buildHarness();

    const first = await h.service.adjust(
      h.userId,
      { ...COMPENSATION } as never,
      ACTOR,
      'reward-key-2',
    );
    const second = await h.service.adjust(
      h.userId,
      { ...COMPENSATION } as never,
      ACTOR,
      'reward-key-2',
    );

    expect(h.adjustments).toHaveLength(1);
    expect(String(second._id)).toBe(String(first._id));
    expect(h.activityRows).toHaveLength(1);
  });

  it('refuses a retry that reuses the key with a different reference', async () => {
    const h = buildHarness();
    await h.service.adjust(h.userId, { ...COMPENSATION } as never, ACTOR, 'k3');

    await expect(
      h.service.adjust(
        h.userId,
        { ...COMPENSATION, reference: 'Lazada #OTHER' } as never,
        ACTOR,
        'k3',
      ),
    ).rejects.toThrow(ConflictException);
    expect(h.adjustments).toHaveLength(1);
  });

  it.each([
    ['a compensation without a reference', { reference: undefined }],
    ['a compensation with a blank reference', { reference: '   ' }],
    ['an unknown reward_kind', { reward_kind: 'bonus' }],
    ['a reference over 200 characters', { reference: 'x'.repeat(201) }],
    ['more than 2 decimal places', { amount: 10.005 }],
    ['a reward_kind on a debit', { type: 'debit' }],
  ])('returns 400 and writes nothing for %s', async (_label, patch) => {
    const h = buildHarness();
    await expect(
      h.service.adjust(
        h.userId,
        { ...COMPENSATION, ...patch } as never,
        ACTOR,
        'k4',
      ),
    ).rejects.toThrow(BadRequestException);
    expect(h.adjustments).toHaveLength(0);
    expect(h.activityRows).toHaveLength(0);
  });

  it('accepts a giveaway with no reference', async () => {
    const h = buildHarness();
    await h.service.adjust(
      h.userId,
      {
        type: 'credit',
        amount: 20,
        currency: 'THB',
        reward_kind: 'giveaway',
        reason: 'October campaign winner',
      } as never,
      ACTOR,
      'k5',
    );
    expect(h.adjustments[0]).toMatchObject({ reward_kind: 'giveaway' });
    expect(h.adjustments[0]).not.toHaveProperty('reference');
  });

  it('hashes a reward credit with the literal the admin also pins (walletAdjustmentCommandStorage.test.ts)', async () => {
    const h = buildHarness();
    await h.service.adjust(h.userId, { ...COMPENSATION } as never, ACTOR, 'kh');
    expect(h.adjustments[0].idempotency_effect_hash).toBe(
      createHash('sha256')
        .update(
          '{"amount":50,"currency":"THB","reason":"Order not tracked","reference":"Shopee #EXAMPLE123","reward_kind":"compensation","type":"credit"}',
        )
        .digest('hex'),
    );
  });

  it('keeps the effect hash of a legacy credit unchanged, so a retry of an old command still matches', async () => {
    const h = buildHarness();
    const legacy = {
      type: 'credit',
      amount: 25,
      currency: 'THB',
      reason: 'Reward',
    } as const;

    await h.service.adjust(h.userId, { ...legacy } as never, ACTOR, 'old-key');

    expect(h.adjustments[0].idempotency_effect_hash).toBe(
      createHash('sha256')
        .update(
          JSON.stringify({
            amount: 25,
            currency: 'THB',
            reason: 'Reward',
            type: 'credit',
          }),
        )
        .digest('hex'),
    );
    expect(h.adjustments[0]).not.toHaveProperty('reward_kind');
  });
});
