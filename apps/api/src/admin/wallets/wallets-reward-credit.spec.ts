import {
  BadRequestException,
  ConflictException,
  HttpException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import {
  claimedOrderFilter,
  trackedOrderFilter,
} from 'src/offer/missing-order-tracked-order';
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';
import { fakeRewardKeyStore } from 'src/test-support/reward-key-store';

import { WalletsService } from './wallets.service';

/**
 * #3483: "Add extra cashback" writes the one reward record — a
 * `walletadjustments` credit with `reward_kind`, a free-text `reason` and an
 * optional `reference` — instead of putting Giveaway/Reward into `reason`.
 *
 * #3114: a compensation names its order (partner, shop offer ID, order number),
 * and a second compensation, a tracked order or an open claim on that order
 * is refused before anything is written.
 *
 * The adjustment store below enforces the real unique index
 * (`user_id + idempotency_key`), so the retry tests prove the wallet is
 * credited once, not merely that a lookup ran. The other stores answer the
 * filters the service sends: a filter that is not scoped to the member
 * matches nothing it should not, and every filter is recorded.
 */

const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };
const MEMBER = 'aaaaaaaaaaaaaaaaaaaa3516';
const OTHER = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const EARLIER_ID = '6a1b2c3d4e5f60718293a4b5';
const EARLIER_AT = new Date('2026-10-20T03:00:00.000Z');

type Row = Record<string, unknown>;

function valueAt(row: Row, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        node && typeof node === 'object' ? (node as Row)[key] : undefined,
      row,
    );
}

/** The operators the wallet, conversion and claim filters send. Throws on any other. */
function matchesFilter(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((part) => matchesFilter(row, part));
    }
    if (key === '$and') {
      return (condition as Row[]).every((part) => matchesFilter(row, part));
    }
    const value = valueAt(row, key);
    if (
      condition &&
      typeof condition === 'object' &&
      !(condition instanceof Types.ObjectId)
    ) {
      const operators = condition as Row;
      return Object.entries(operators).every(([operator, operand]) => {
        if (operator === '$options') return true;
        if (operator === '$exists') return (value !== undefined) === operand;
        if (operator === '$ne') return String(value) !== String(operand);
        if (operator === '$regex') {
          return (
            typeof value === 'string' &&
            new RegExp(String(operand), String(operators.$options ?? '')).test(
              value,
            )
          );
        }
        throw new Error(`unsupported operator ${operator}`);
      });
    }
    return value !== undefined && String(value) === String(condition);
  });
}

function buildHarness(
  seed: {
    offers?: Row[];
    /** Extra fields on the member row the in-transaction lock returns. */
    lockedUser?: Row;
  } = {},
) {
  const userObjectId = new Types.ObjectId(MEMBER);
  const adjustments: Row[] = [];
  const activityRows: Row[] = [];
  const conversions: Row[] = [];
  const claims: Row[] = [];
  const offers: Row[] = seed.offers ?? [
    {
      offer_id: 4648,
      source: 'involve',
      merchant_id: 1,
      offer_name: 'Lazada TH',
    },
  ];
  const filters = {
    offer: [] as Row[],
    conversion: [] as Row[],
    claim: [] as Row[],
    compensation: [] as Row[],
  };

  const userModel = {
    findById: jest.fn(() => ({
      lean: () => ({
        exec: async () => ({ _id: userObjectId, market: 'TH' }),
      }),
    })),
    findOneAndUpdate: jest.fn(() => ({
      lean: () => ({
        exec: async () => ({
          _id: userObjectId,
          market: 'TH',
          ...seed.lockedUser,
        }),
      }),
    })),
  };

  const walletAdjustmentModel = {
    findOne: jest.fn((filter: Row) => {
      if ('compensation_order.order_number_key' in filter) {
        filters.compensation.push(filter);
        return {
          sort: () => ({
            session: () => ({
              lean: async () => {
                const hit = adjustments
                  .filter((row) => matchesFilter(row, filter))
                  .sort(
                    (a, b) =>
                      new Date(a.createdAt as Date).getTime() -
                      new Date(b.createdAt as Date).getTime(),
                  )[0];
                return hit ? { ...hit } : null;
              },
            }),
          }),
        };
      }
      return {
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
      };
    }),
    create: jest.fn(async (docs: Row[]) => {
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

  const conversionModel = {
    find: jest.fn((filter: Row) => {
      filters.conversion.push(filter);
      return {
        session: () => ({
          lean: async () =>
            conversions
              .filter((row) => matchesFilter(row, filter))
              .map((row) => ({ ...row })),
        }),
      };
    }),
  };

  const offerModel = {
    findOne: jest.fn((filter: Row) => {
      filters.offer.push(filter);
      return {
        select: () => ({
          lean: async () => {
            const hit = offers.find((row) => matchesFilter(row, filter));
            return hit ? { ...hit } : null;
          },
        }),
      };
    }),
  };

  const missionOrderModel = {
    findOne: jest.fn((filter: Row) => {
      filters.claim.push(filter);
      return {
        session: () => ({
          lean: async () => {
            const hit = claims.find((row) => matchesFilter(row, filter));
            return hit ? { ...hit } : null;
          },
        }),
      };
    }),
  };

  const adminActivity = {
    appendRequired: jest.fn(async (row: Row) => {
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

  // #5484 review L1: every credit reads the reward key store; none released.
  const keys = fakeRewardKeyStore();

  const service = Object.create(WalletsService.prototype) as WalletsService;
  Object.assign(service as unknown as Row, {
    userModel,
    walletAdjustmentModel,
    conversionModel,
    offerModel,
    missionOrderModel,
    adminActivity,
    withdrawService,
    connection,
    rewardKeyRefusalModel: keys.refusalModel,
    rewardKeyReleaseModel: keys.releaseModel,
  });
  return {
    service,
    userId: MEMBER,
    userObjectId,
    adjustments,
    activityRows,
    conversions,
    claims,
    offers,
    filters,
    walletAdjustmentModel,
  };
}

/** The member's earlier compensation for the Lazada order, as #3114 stores it. */
function earlierCompensation(
  userObjectId: Types.ObjectId,
  key = 'LZ2410ABC123',
) {
  return {
    _id: new Types.ObjectId(EARLIER_ID),
    createdAt: EARLIER_AT,
    user_id: userObjectId,
    type: 'credit',
    amount: 50,
    currency: 'THB',
    reason: 'Order not tracked',
    reward_kind: 'compensation',
    compensation_order: {
      partner: 'involve',
      shop_offer_id: 4648,
      shop_merchant_id: 1,
      shop_name: 'Lazada TH',
      order_number: key,
      order_number_key: key,
    },
    admin_id: 'admin-7',
    admin_name: 'Admin A',
    idempotency_key: 'earlier-key',
    idempotency_effect_hash: 'not-compared',
  } satisfies Row;
}

/** A Lazada conversion for the order, as the partner wrote it. */
function lazadaRow(userObjectId: Types.ObjectId, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(),
    user_id: userObjectId,
    offer_id: 4648,
    merchant_id: 1,
    offer_name: 'Lazada TH',
    adv_sub2: 'LZ2410ABC123',
    conversion_status: 'pending',
    ...overrides,
  };
}

/** Every member id a filter names: each user_id, and each legacy aff_sub1 tag. */
function membersNamedBy(filter: unknown): string[] {
  if (Array.isArray(filter)) return filter.flatMap(membersNamedBy);
  if (
    !filter ||
    typeof filter !== 'object' ||
    filter instanceof Types.ObjectId
  ) {
    return [];
  }
  return Object.entries(filter as Row).flatMap(([key, value]) => {
    if (key === 'user_id') return [String(value)];
    if (key === 'aff_sub1' && typeof value === 'string') {
      return [value.replace(/^user_id:/, '')];
    }
    return membersNamedBy(value);
  });
}

/**
 * The grant's conversion read (#3114): the member's scope (user_id or the legacy
 * aff_sub1 tag), and the order's adv_sub match.
 */
function scopedTrackedOrderFilter(
  userObjectId: Types.ObjectId,
  orderNumber: string,
): Row {
  return {
    $and: [
      buildUserConversionScopeFilter(userObjectId),
      { $or: trackedOrderFilter(userObjectId, orderNumber).$or },
    ],
  };
}

/** A missing-order claim on the number, as the member filed it. */
function claimRow(userObjectId: Types.ObjectId, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(),
    user_id: userObjectId,
    order_id: 'lz2410abc123',
    status: 'pending',
    ...overrides,
  };
}

/** Runs a write that must be refused, and returns the HTTP refusal. */
async function refusalOf(run: Promise<unknown>): Promise<HttpException> {
  const outcome = await run.then(
    () => null,
    (error: unknown) => error,
  );
  if (!(outcome instanceof HttpException)) {
    throw new Error(
      outcome === null
        ? 'expected the write to be refused, but it was written'
        : `expected an HTTP refusal, got ${String(outcome)}`,
    );
  }
  return outcome;
}

function expectRefusal(refusal: HttpException, status: number, code: string) {
  expect(refusal.getStatus()).toBe(status);
  expect(refusal.getResponse()).toMatchObject({ code });
}

const sha256 = (text: string) =>
  createHash('sha256').update(text).digest('hex');

const COMPENSATION = {
  type: 'credit',
  amount: 50,
  currency: 'THB',
  reward_kind: 'compensation',
  reason: 'Order not tracked',
  reference: 'Shopee #EXAMPLE123',
  order_partner: 'involve',
  order_shop_offer_id: 4648,
  order_number: 'LZ2410ABC123',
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
    ['an unknown reward_kind', { reward_kind: 'bonus' }],
    ['a reference over 200 characters', { reference: 'x'.repeat(201) }],
    ['more than 2 decimal places', { amount: 10.005 }],
    ['a reward_kind on a debit', { type: 'debit' }],
    ['an order number with a space', { order_number: 'LZ 2410' }],
    ['a partner outside the three', { order_partner: 'shopee' }],
    [
      'a shop offer ID that is not a whole number',
      { order_shop_offer_id: 1.5 },
    ],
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

  it('hashes a prize with a reference with the literal the admin also pins (walletAdjustmentCommandStorage.test.ts)', async () => {
    const h = buildHarness();
    await h.service.adjust(
      h.userId,
      {
        type: 'credit',
        amount: 50,
        currency: 'THB',
        reward_kind: 'prize',
        reason: 'Order not tracked',
        reference: 'Shopee #EXAMPLE123',
      } as never,
      ACTOR,
      'kh',
    );
    expect(h.adjustments[0].idempotency_effect_hash).toBe(
      sha256(
        '{"amount":50,"currency":"THB","reason":"Order not tracked","reference":"Shopee #EXAMPLE123","reward_kind":"prize","type":"credit"}',
      ),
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
      sha256(
        JSON.stringify({
          amount: 25,
          currency: 'THB',
          reason: 'Reward',
          type: 'credit',
        }),
      ),
    );
    expect(h.adjustments[0]).not.toHaveProperty('reward_kind');
  });
});

describe('a compensation names its order (#3114)', () => {
  it('W1: refuses a compensation without the order fields and writes nothing', async () => {
    const h = buildHarness();
    const refusal = await refusalOf(
      h.service.adjust(
        h.userId,
        {
          ...COMPENSATION,
          order_partner: undefined,
          order_shop_offer_id: undefined,
          order_number: undefined,
        } as never,
        ACTOR,
        'w1',
      ),
    );
    expectRefusal(refusal, 400, 'COMPENSATION_ORDER_REQUIRED');
    expect(h.adjustments).toHaveLength(0);
    expect(h.activityRows).toHaveLength(0);
  });

  it('W2: stores the order link and no reference, and names the order in the activity row', async () => {
    const h = buildHarness();
    await h.service.adjust(
      h.userId,
      { ...COMPENSATION, reference: undefined } as never,
      ACTOR,
      'w2',
    );
    expect(h.adjustments[0]).toMatchObject({
      reward_kind: 'compensation',
      compensation_order: {
        partner: 'involve',
        shop_offer_id: 4648,
        shop_merchant_id: 1,
        shop_name: 'Lazada TH',
        order_number: 'LZ2410ABC123',
        order_number_key: 'LZ2410ABC123',
      },
    });
    expect(h.adjustments[0]).not.toHaveProperty('reference');
    expect(h.activityRows).toEqual([
      expect.objectContaining({
        metadata: expect.objectContaining({
          compensation_order: {
            partner: 'involve',
            shop_offer_id: 4648,
            shop_name: 'Lazada TH',
            order_number: 'LZ2410ABC123',
          },
        }),
      }),
    ]);
  });

  it('W3: folds a full-width, padded order number and keys it upper case', async () => {
    const h = buildHarness();
    await h.service.adjust(
      h.userId,
      {
        ...COMPENSATION,
        order_number: '　lz２４１０abc１２３ ',
      } as never,
      ACTOR,
      'w3',
    );
    expect(h.adjustments[0]).toMatchObject({
      compensation_order: {
        order_number: 'lz2410abc123',
        order_number_key: 'LZ2410ABC123',
      },
    });
  });

  it.each([
    ['AB1 (too short)', 'AB1', 'COMPENSATION_ORDER_NUMBER_INVALID'],
    ['ORDER (no digit)', 'ORDER', 'COMPENSATION_ORDER_NUMBER_INVALID'],
    ['2026-10-20 (a date)', '2026-10-20', 'COMPENSATION_ORDER_NUMBER_INVALID'],
    ['LZ 2410 (a space)', 'LZ 2410', 'COMPENSATION_ORDER_NUMBER_INVALID'],
    ['shopee as the partner', 'shopee', 'COMPENSATION_PARTNER_INVALID'],
    [
      'accesstrade as the partner',
      'accesstrade',
      'COMPENSATION_PARTNER_UNSUPPORTED',
    ],
    ['optimise as the partner', 'optimise', 'COMPENSATION_PARTNER_UNSUPPORTED'],
    ['shop 0', 0, 'COMPENSATION_SHOP_INVALID'],
    ['shop -3', -3, 'COMPENSATION_SHOP_INVALID'],
    ['shop 1.5', 1.5, 'COMPENSATION_SHOP_INVALID'],
    ['shop 999 (not in the catalogue)', 999, 'COMPENSATION_SHOP_NOT_FOUND'],
  ])(
    'W4: refuses %s with 400 and writes nothing',
    async (_label, value, code) => {
      const h = buildHarness();
      const patch =
        code === 'COMPENSATION_PARTNER_INVALID' ||
        code === 'COMPENSATION_PARTNER_UNSUPPORTED'
          ? { order_partner: value }
          : code === 'COMPENSATION_SHOP_INVALID' ||
              code === 'COMPENSATION_SHOP_NOT_FOUND'
            ? { order_shop_offer_id: value }
            : { order_number: value };
      const refusal = await refusalOf(
        h.service.adjust(
          h.userId,
          { ...COMPENSATION, ...patch } as never,
          ACTOR,
          'w4',
        ),
      );
      expectRefusal(refusal, 400, code);
      expect(h.adjustments).toHaveLength(0);
    },
  );

  it('W4: refuses a compensation that names only two of the three order fields', async () => {
    const h = buildHarness();
    const refusal = await refusalOf(
      h.service.adjust(
        h.userId,
        { ...COMPENSATION, order_partner: undefined } as never,
        ACTOR,
        'w4-two',
      ),
    );
    expectRefusal(refusal, 400, 'COMPENSATION_ORDER_REQUIRED');
    expect(h.adjustments).toHaveLength(0);
  });

  it('W5: asks the Involve catalogue for the explicit offer, then for a legacy row', async () => {
    const h = buildHarness({
      offers: [{ offer_id: 4648, merchant_id: 1, offer_name: 'Lazada TH' }],
    });
    await h.service.adjust(
      h.userId,
      { ...COMPENSATION } as never,
      ACTOR,
      'w5-involve',
    );
    expect(h.filters.offer).toEqual([
      { offer_id: 4648, source: 'involve' },
      { offer_id: 4648, source: { $exists: false } },
    ]);
    expect(h.adjustments[0]).toMatchObject({
      compensation_order: { shop_merchant_id: 1 },
    });
  });

  it('W5: refuses an AccessTrade order before any shop lookup, since its rows carry no order number yet', async () => {
    const h = buildHarness({
      offers: [
        {
          offer_id: 4648,
          source: 'accesstrade',
          merchant_id: 3,
          offer_name: 'AT Shop',
        },
      ],
    });
    const refusal = await refusalOf(
      h.service.adjust(
        h.userId,
        {
          ...COMPENSATION,
          order_partner: 'accesstrade',
        } as never,
        ACTOR,
        'w5-at',
      ),
    );
    expectRefusal(refusal, 400, 'COMPENSATION_PARTNER_UNSUPPORTED');
    expect(h.filters.offer).toEqual([]);
    expect(h.adjustments).toHaveLength(0);
  });

  it('W6: refuses order fields on a prize, and on a debit, and writes nothing', async () => {
    const h = buildHarness();
    const prize = await refusalOf(
      h.service.adjust(
        h.userId,
        { ...COMPENSATION, reward_kind: 'prize' } as never,
        ACTOR,
        'w6-prize',
      ),
    );
    expectRefusal(prize, 400, 'COMPENSATION_ORDER_FIELDS_UNEXPECTED');

    const debit = await refusalOf(
      h.service.adjust(
        h.userId,
        { ...COMPENSATION, type: 'debit' } as never,
        ACTOR,
        'w6-debit',
      ),
    );
    expect(debit.getStatus()).toBe(400);
    expect(h.adjustments).toHaveLength(0);
  });

  it('W7: refuses a second compensation for the same order under another key (409, one row stays)', async () => {
    const h = buildHarness();
    h.adjustments.push(earlierCompensation(h.userObjectId));

    const refusal = await refusalOf(
      h.service.adjust(
        h.userId,
        {
          ...COMPENSATION,
          order_number: 'LZ2410abc123',
        } as never,
        ACTOR,
        'w7-second',
      ),
    );
    expectRefusal(refusal, 409, 'ORDER_ALREADY_COMPENSATED');
    expect(refusal.getResponse()).toMatchObject({
      message: expect.stringContaining('2026-10-20'),
    });
    expect(h.adjustments).toHaveLength(1);
  });

  it('W8: the same key retried with the same body returns the first record and writes nothing new', async () => {
    const h = buildHarness();
    const first = await h.service.adjust(
      h.userId,
      { ...COMPENSATION } as never,
      ACTOR,
      'w8',
    );
    const second = await h.service.adjust(
      h.userId,
      { ...COMPENSATION } as never,
      ACTOR,
      'w8',
    );
    expect(h.adjustments).toHaveLength(1);
    expect(String(second._id)).toBe(String(first._id));
    expect(h.activityRows).toHaveLength(1);
  });

  it.each([
    ['pending', 'pending'],
    ['approved', 'approved'],
    ['paid', 'paid'],
    ['quarantined', 'quarantined'],
  ])(
    'W9: refuses while the partner has the order as %s (409, nothing written)',
    async (_label, status) => {
      const h = buildHarness();
      h.conversions.push(
        lazadaRow(h.userObjectId, { conversion_status: status }),
      );

      const refusal = await refusalOf(
        h.service.adjust(h.userId, { ...COMPENSATION } as never, ACTOR, 'w9'),
      );
      expectRefusal(refusal, 409, 'ORDER_ALREADY_TRACKED');
      expect(h.filters.conversion).toContainEqual(
        scopedTrackedOrderFilter(new Types.ObjectId(MEMBER), 'LZ2410ABC123'),
      );
      expect(h.adjustments).toHaveLength(0);
    },
  );

  it('W9: allows the compensation when every conversion for the order was rejected', async () => {
    const h = buildHarness();
    h.conversions.push(
      lazadaRow(h.userObjectId, { conversion_status: 'rejected' }),
    );
    await h.service.adjust(
      h.userId,
      { ...COMPENSATION } as never,
      ACTOR,
      'w9-rejected',
    );
    expect(h.adjustments).toHaveLength(1);
  });

  it.each([
    ['0', 0],
    ['missing', undefined],
  ])(
    'W9: refuses while a partner row whose merchant id is %s names the order (409, nothing written)',
    async (_label, merchantId) => {
      const h = buildHarness();
      h.conversions.push(
        lazadaRow(h.userObjectId, {
          merchant_id: merchantId,
          conversion_status: 'approved',
        }),
      );
      const refusal = await refusalOf(
        h.service.adjust(h.userId, { ...COMPENSATION } as never, ACTOR, 'w9-m'),
      );
      expectRefusal(refusal, 409, 'ORDER_ALREADY_TRACKED');
      expect(h.adjustments).toHaveLength(0);
    },
  );

  it('W9: refuses a Shopee checkout id typed as the order, though the reader keys the order part of adv_sub1', async () => {
    const h = buildHarness({
      offers: [
        {
          offer_id: 9001,
          source: 'involve',
          merchant_id: 9,
          offer_name: 'Shopee TH',
        },
      ],
    });
    h.conversions.push({
      _id: new Types.ObjectId(),
      user_id: h.userObjectId,
      merchant_id: 9,
      offer_name: 'Shopee TH',
      adv_sub1: 'CHK9988|2410SHP123456',
      adv_sub2: 'Shopee Talent Shampoo',
      conversion_status: 'approved',
    });

    const refusal = await refusalOf(
      h.service.adjust(
        h.userId,
        {
          ...COMPENSATION,
          order_shop_offer_id: 9001,
          order_number: 'CHK9988',
        } as never,
        ACTOR,
        'w9-checkout',
      ),
    );
    expectRefusal(refusal, 409, 'ORDER_ALREADY_TRACKED');
    expect(h.filters.conversion).toContainEqual(
      scopedTrackedOrderFilter(new Types.ObjectId(MEMBER), 'CHK9988'),
    );
    expect(h.adjustments).toHaveLength(0);
  });

  it('W9: refuses an order number in adv_sub1 when adv_sub2 holds a product label', async () => {
    const h = buildHarness();
    h.conversions.push(
      lazadaRow(h.userObjectId, {
        adv_sub1: 'LZ2410ABC123',
        adv_sub2: 'Lazada Shampoo',
        conversion_status: 'approved',
      }),
    );

    const refusal = await refusalOf(
      h.service.adjust(
        h.userId,
        { ...COMPENSATION } as never,
        ACTOR,
        'w9-label',
      ),
    );
    expectRefusal(refusal, 409, 'ORDER_ALREADY_TRACKED');
    expect(h.adjustments).toHaveLength(0);
  });

  it('W9: refuses a legacy approved row that carries the member only in aff_sub1, with no user_id (409, nothing written)', async () => {
    const h = buildHarness();
    h.conversions.push(
      lazadaRow(h.userObjectId, {
        user_id: undefined,
        aff_sub1: `user_id:${MEMBER}`,
        conversion_status: 'approved',
      }),
    );

    const refusal = await refusalOf(
      h.service.adjust(
        h.userId,
        { ...COMPENSATION } as never,
        ACTOR,
        'w9-legacy-aff-sub1',
      ),
    );
    expectRefusal(refusal, 409, 'ORDER_ALREADY_TRACKED');
    expect(h.adjustments).toHaveLength(0);
  });

  it.each([['pending'], ['under_review'], ['approved']])(
    'W10: refuses while a missing-order claim on the number is %s (409)',
    async (status) => {
      const h = buildHarness();
      h.claims.push(claimRow(h.userObjectId, { status }));

      const refusal = await refusalOf(
        h.service.adjust(h.userId, { ...COMPENSATION } as never, ACTOR, 'w10'),
      );
      expectRefusal(refusal, 409, 'ORDER_CLAIM_OPEN');
      expect(h.filters.claim).toContainEqual(
        claimedOrderFilter(new Types.ObjectId(MEMBER), 'LZ2410ABC123'),
      );
      expect(h.adjustments).toHaveLength(0);
    },
  );

  it('W10: allows the compensation when the claim on the number was rejected', async () => {
    const h = buildHarness();
    h.claims.push(claimRow(h.userObjectId, { status: 'rejected' }));
    await h.service.adjust(
      h.userId,
      { ...COMPENSATION } as never,
      ACTOR,
      'w10-rejected',
    );
    expect(h.adjustments).toHaveLength(1);
  });

  it('W11: another member compensation, conversion or claim for the same order never blocks', async () => {
    const h = buildHarness();
    const other = new Types.ObjectId(OTHER);
    h.adjustments.push(earlierCompensation(other));
    h.conversions.push(lazadaRow(other, { conversion_status: 'approved' }));
    h.claims.push(claimRow(other, { status: 'pending' }));

    await h.service.adjust(
      h.userId,
      { ...COMPENSATION } as never,
      ACTOR,
      'w11',
    );

    expect(
      h.adjustments.filter((row) => String(row.user_id) === MEMBER),
    ).toHaveLength(1);
    const scoped = [
      ...h.filters.compensation,
      ...h.filters.conversion,
      ...h.filters.claim,
    ];
    for (const filter of scoped) {
      // The member a filter names: its user_id, or the legacy aff_sub1 tag that
      // the conversion read keeps inside its `$and` scope (#3114 round 2).
      const named = membersNamedBy(filter);
      expect(named.length).toBeGreaterThan(0);
      for (const member of named) expect(member).toBe(MEMBER);
    }
  });

  it('W12: a compensation written before this change replays with its key, without order fields', async () => {
    const h = buildHarness();
    h.adjustments.push({
      _id: new Types.ObjectId(),
      createdAt: new Date('2026-10-19T03:00:00.000Z'),
      user_id: h.userObjectId,
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: 'Order not tracked',
      reward_kind: 'compensation',
      reference: 'Shopee #EXAMPLE123',
      admin_id: 'admin-7',
      admin_name: 'Admin A',
      idempotency_key: 'w12',
      idempotency_effect_hash: sha256(
        '{"amount":50,"currency":"THB","reason":"Order not tracked","reference":"Shopee #EXAMPLE123","reward_kind":"compensation","type":"credit"}',
      ),
    });

    const replayed = await h.service.adjust(
      h.userId,
      {
        type: 'credit',
        amount: 50,
        currency: 'THB',
        reason: 'Order not tracked',
        reward_kind: 'compensation',
        reference: 'Shopee #EXAMPLE123',
      } as never,
      ACTOR,
      'w12',
    );

    expect(h.adjustments).toHaveLength(1);
    expect(String(replayed._id)).toBe(String(h.adjustments[0]._id));
  });

  it('W13: hashes an order-named compensation with the literal the admin also pins', async () => {
    const h = buildHarness();
    await h.service.adjust(
      h.userId,
      { ...COMPENSATION, reference: undefined } as never,
      ACTOR,
      'w13',
    );
    expect(h.adjustments[0].idempotency_effect_hash).toBe(
      sha256(
        '{"amount":50,"currency":"THB","order_number":"LZ2410ABC123","order_partner":"involve","order_shop_offer_id":4648,"reason":"Order not tracked","reference":null,"reward_kind":"compensation","type":"credit"}',
      ),
    );
  });
});

/**
 * #4179, founder decision A (1 Nov 2026): a compensation for a problem with
 * no order (a late payout, a double fee, an outage) is marked not for an
 * order, and its `reference` then names the support ticket. It names no order
 * field, so it never meets the order checks of #3114 and never holds a
 * partner row. A compensation that names its order keeps every rule above.
 */
const TICKET = 'CS-2041';
const NOT_FOR_ORDER = {
  type: 'credit',
  amount: 50,
  currency: 'THB',
  reward_kind: 'compensation',
  reason: 'Payout was three days late',
  reference: TICKET,
  not_for_order: true,
} as const;

describe('a compensation not for an order names its ticket (#4179)', () => {
  it('N1: credits it with the mark and the ticket, runs no order check, and writes one activity entry carrying both', async () => {
    const h = buildHarness();

    const record = await h.service.adjust(
      h.userId,
      { ...NOT_FOR_ORDER, reference: `  ${TICKET}  ` } as never,
      ACTOR,
      'n1',
    );

    expect(h.adjustments).toHaveLength(1);
    expect(h.adjustments[0]).toMatchObject({
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reward_kind: 'compensation',
      reason: 'Payout was three days late',
      reference: TICKET,
      not_for_order: true,
      admin_id: 'admin-7',
    });
    expect(h.adjustments[0]).not.toHaveProperty('compensation_order');
    expect(record).toMatchObject({ not_for_order: true, reference: TICKET });
    // No catalogue, partner-row, claim or earlier-compensation read ran.
    expect(h.filters).toEqual({
      offer: [],
      conversion: [],
      claim: [],
      compensation: [],
    });
    expect(h.activityRows).toHaveLength(1);
    expect(h.activityRows[0]).toMatchObject({
      action: 'wallet.adjusted',
      entity_type: 'user',
      entity_id: MEMBER,
      metadata: {
        reward_kind: 'compensation',
        reason: 'Payout was three days late',
        reference: TICKET,
        not_for_order: true,
      },
    });
    // The entry carries no more about the member than its neighbours do.
    expect(Object.keys(h.activityRows[0].metadata as Row).sort()).toEqual([
      'adjustment_id',
      'amount',
      'currency',
      'not_for_order',
      'reason',
      'reference',
      'reward_kind',
      'type',
    ]);
  });

  it.each([
    ['3 characters', '#12'],
    ['100 characters', `CS-${'1'.repeat(97)}`],
    ['Thai digits', 'LINE ๒๐๔๑'],
    ['Thai text with tone marks', 'ตั๋ว ๒๐๔๑'],
  ])('N2: accepts a ticket of %s', async (_label, ticket) => {
    const h = buildHarness();
    await h.service.adjust(
      h.userId,
      { ...NOT_FOR_ORDER, reference: ticket } as never,
      ACTOR,
      'n2',
    );
    expect(h.adjustments[0]).toMatchObject({ reference: ticket });
  });

  it.each([
    ['no reference', undefined],
    ['an empty reference', ''],
    ['a blank reference', '    '],
  ])(
    'N3: refuses it with %s (400, nothing written)',
    async (_label, reference) => {
      const h = buildHarness();
      const refusal = await refusalOf(
        h.service.adjust(
          h.userId,
          { ...NOT_FOR_ORDER, reference } as never,
          ACTOR,
          'n3',
        ),
      );
      expectRefusal(refusal, 400, 'COMPENSATION_TICKET_REQUIRED');
      expect(refusal.getResponse()).toMatchObject({
        message:
          'A compensation not for an order must name its support ticket in the reference. Nothing was credited.',
      });
      expect(h.adjustments).toHaveLength(0);
      expect(h.activityRows).toHaveLength(0);
    },
  );

  it.each([
    ['no digit', 'n/a'],
    ['2 characters', '#7'],
    ['101 characters', `CS-${'1'.repeat(98)}`],
    ['two lines', 'CS-2041\nmember was upset'],
    ['a tab', 'CS\t2041'],
    // #4179 review: invisible characters that hide or reorder what an
    // auditor reads (Cf), private-use (Co) and unassigned (Cn) code points.
    ['a zero-width space', 'CS-\u200B2041'],
    ['a right-to-left override', 'CS-2041\u202E'],
    ['a left-to-right isolate', '\u2066CS-2041'],
    ['a soft hyphen', 'CS-20\u00AD41'],
    ['a byte order mark inside', 'CS\uFEFF-2041'],
    ['a private-use character', 'CS-2041\uE000'],
    ['an unassigned code point', 'CS-2041\u0378'],
  ])(
    'N4: refuses a ticket with %s (400, nothing written)',
    async (_label, reference) => {
      const h = buildHarness();
      const refusal = await refusalOf(
        h.service.adjust(
          h.userId,
          { ...NOT_FOR_ORDER, reference } as never,
          ACTOR,
          'n4',
        ),
      );
      expectRefusal(refusal, 400, 'COMPENSATION_TICKET_INVALID');
      expect(refusal.getResponse()).toMatchObject({
        message:
          'The ticket reference must be 3 to 100 visible characters on one line, with at least one digit, for example CS-2041. Nothing was credited.',
      });
      expect(h.adjustments).toHaveLength(0);
    },
  );

  it.each([
    ['the partner', { order_partner: 'involve' }],
    ['the shop offer ID', { order_shop_offer_id: 4648 }],
    ['the order number', { order_number: 'LZ2410ABC123' }],
    [
      'the whole order',
      {
        order_partner: 'involve',
        order_shop_offer_id: 4648,
        order_number: 'LZ2410ABC123',
      },
    ],
  ])(
    'N5: refuses the mark with %s, so it cannot skip the order checks (400, nothing written)',
    async (_label, order) => {
      const h = buildHarness();
      const refusal = await refusalOf(
        h.service.adjust(
          h.userId,
          { ...NOT_FOR_ORDER, ...order } as never,
          ACTOR,
          'n5',
        ),
      );
      expectRefusal(refusal, 400, 'COMPENSATION_NOT_FOR_ORDER_WITH_ORDER');
      expect(refusal.getResponse()).toMatchObject({
        message:
          'A compensation marked not for an order names no order: remove the partner, shop offer ID and order number, or remove the mark. Nothing was credited.',
      });
      expect(h.filters.offer).toEqual([]);
      expect(h.adjustments).toHaveLength(0);
      expect(h.activityRows).toHaveLength(0);
    },
  );

  it.each([['prize'], ['giveaway']])(
    'N6: refuses the mark on a %s (400, nothing written)',
    async (kind) => {
      const h = buildHarness();
      const refusal = await refusalOf(
        h.service.adjust(
          h.userId,
          { ...NOT_FOR_ORDER, reward_kind: kind } as never,
          ACTOR,
          'n6',
        ),
      );
      expectRefusal(refusal, 400, 'COMPENSATION_NOT_FOR_ORDER_UNEXPECTED');
      expect(h.adjustments).toHaveLength(0);
    },
  );

  it('N6: refuses the mark on a debit (400, nothing written)', async () => {
    const h = buildHarness();
    await expect(
      h.service.adjust(
        h.userId,
        { ...NOT_FOR_ORDER, type: 'debit' } as never,
        ACTOR,
        'n6-debit',
      ),
    ).rejects.toThrow(BadRequestException);
    expect(h.adjustments).toHaveLength(0);
  });

  it.each([
    ['the text "true"', 'true'],
    ['the number 1', 1],
  ])(
    'N6: refuses the mark sent as %s, which the pipe refuses first (400)',
    async (_label, mark) => {
      const h = buildHarness();
      const refusal = await refusalOf(
        h.service.adjust(
          h.userId,
          { ...NOT_FOR_ORDER, not_for_order: mark } as never,
          ACTOR,
          'n6-mark',
        ),
      );
      expectRefusal(refusal, 400, 'COMPENSATION_NOT_FOR_ORDER_INVALID');
      expect(h.adjustments).toHaveLength(0);
    },
  );

  it.each([
    ['without the mark', undefined],
    ['with the mark false', false],
  ])(
    'N7: still refuses a compensation %s that names no order (400 COMPENSATION_ORDER_REQUIRED)',
    async (_label, mark) => {
      const h = buildHarness();
      const refusal = await refusalOf(
        h.service.adjust(
          h.userId,
          { ...NOT_FOR_ORDER, not_for_order: mark } as never,
          ACTOR,
          'n7',
        ),
      );
      expectRefusal(refusal, 400, 'COMPENSATION_ORDER_REQUIRED');
      expect(h.adjustments).toHaveLength(0);
    },
  );

  it('N7: an order compensation is unchanged by the mark false: same checks, no mark stored, same hash', async () => {
    const h = buildHarness();
    await h.service.adjust(
      h.userId,
      { ...COMPENSATION, reference: undefined, not_for_order: false } as never,
      ACTOR,
      'n7-order',
    );
    expect(h.filters.compensation).toHaveLength(1);
    expect(h.adjustments[0]).not.toHaveProperty('not_for_order');
    expect(h.adjustments[0].idempotency_effect_hash).toBe(
      sha256(
        '{"amount":50,"currency":"THB","order_number":"LZ2410ABC123","order_partner":"involve","order_shop_offer_id":4648,"reason":"Order not tracked","reference":null,"reward_kind":"compensation","type":"credit"}',
      ),
    );
  });

  it('N8: the same key and body sent again returns the first record and writes nothing new', async () => {
    const h = buildHarness();
    const first = await h.service.adjust(
      h.userId,
      { ...NOT_FOR_ORDER } as never,
      ACTOR,
      'n8',
    );
    const second = await h.service.adjust(
      h.userId,
      { ...NOT_FOR_ORDER } as never,
      ACTOR,
      'n8',
    );
    expect(h.adjustments).toHaveLength(1);
    expect(String(second._id)).toBe(String(first._id));
    expect(h.activityRows).toHaveLength(1);
  });

  it('N9: the same key with another ticket is 409, and one record stays', async () => {
    const h = buildHarness();
    await h.service.adjust(
      h.userId,
      { ...NOT_FOR_ORDER } as never,
      ACTOR,
      'n9',
    );

    await expect(
      h.service.adjust(
        h.userId,
        { ...NOT_FOR_ORDER, reference: 'CS-2042' } as never,
        ACTOR,
        'n9',
      ),
    ).rejects.toThrow(ConflictException);
    expect(h.adjustments).toHaveLength(1);
    expect(h.activityRows).toHaveLength(1);
  });

  it('N9: a key spent on a compensation written before #3114 (no order, no mark) is 409 when sent with the mark: the mark is in the hash', async () => {
    const h = buildHarness();
    h.adjustments.push({
      _id: new Types.ObjectId(),
      createdAt: new Date('2026-10-19T03:00:00.000Z'),
      user_id: h.userObjectId,
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: 'Payout was three days late',
      reward_kind: 'compensation',
      reference: TICKET,
      admin_id: 'admin-7',
      admin_name: 'Admin A',
      idempotency_key: 'n9-legacy',
      idempotency_effect_hash: sha256(
        `{"amount":50,"currency":"THB","reason":"Payout was three days late","reference":"${TICKET}","reward_kind":"compensation","type":"credit"}`,
      ),
    });

    await expect(
      h.service.adjust(
        h.userId,
        { ...NOT_FOR_ORDER } as never,
        ACTOR,
        'n9-legacy',
      ),
    ).rejects.toThrow(ConflictException);
    expect(h.adjustments).toHaveLength(1);
    expect(h.activityRows).toHaveLength(0);
  });

  it('N10: hashes the mark with the amount, currency, reason, ticket, kind and type', async () => {
    const h = buildHarness();
    await h.service.adjust(
      h.userId,
      { ...NOT_FOR_ORDER } as never,
      ACTOR,
      'n10',
    );
    expect(h.adjustments[0].idempotency_effect_hash).toBe(
      sha256(
        `{"amount":50,"currency":"THB","not_for_order":true,"reason":"Payout was three days late","reference":"${TICKET}","reward_kind":"compensation","type":"credit"}`,
      ),
    );
  });

  it('N11: a frozen wallet takes none (403 MEMBER_WALLET_FROZEN, nothing written)', async () => {
    const h = buildHarness({ lockedUser: { wallet_frozen: true } });
    const refusal = await refusalOf(
      h.service.adjust(h.userId, { ...NOT_FOR_ORDER } as never, ACTOR, 'n11'),
    );
    expectRefusal(refusal, 403, 'MEMBER_WALLET_FROZEN');
    expect(h.adjustments).toHaveLength(0);
    expect(h.activityRows).toHaveLength(0);
  });

  it('N12: it pays for no order, so a later compensation for an order is still checked and allowed', async () => {
    const h = buildHarness();
    await h.service.adjust(
      h.userId,
      { ...NOT_FOR_ORDER } as never,
      ACTOR,
      'n12-ticket',
    );
    await h.service.adjust(
      h.userId,
      { ...COMPENSATION } as never,
      ACTOR,
      'n12-order',
    );
    expect(h.adjustments).toHaveLength(2);
    expect(h.filters.compensation).toHaveLength(1);
  });
});
