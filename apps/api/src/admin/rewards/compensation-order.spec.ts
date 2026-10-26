import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  assertCompensationAllowed,
  conversionOrderNumberKey,
  orderCompensationFilter,
  readCompensationOrderInput,
  resolveCompensationShop,
} from './compensation-order';

/** #3114: the order link, the shop lookup and the grant-time refusals. */

const MEMBER = 'aaaaaaaaaaaaaaaaaaaa3516';
const USER = new Types.ObjectId(MEMBER);

/** The request body, as the DTO hands it to the reader. */
const DTO = {
  order_partner: 'involve',
  order_shop_offer_id: 4648,
  order_number: 'LZ2410ABC123',
};

/** The validated input the shop lookup takes. */
const INPUT = {
  partner: 'involve' as const,
  shop_offer_id: 4648,
  order_number: 'LZ2410ABC123',
};

function refusalOf(
  run: () => unknown,
): BadRequestException | ConflictException {
  try {
    run();
  } catch (error) {
    return error as BadRequestException | ConflictException;
  }
  throw new Error('expected a refusal');
}

describe('readCompensationOrderInput (#3114)', () => {
  it('returns null when the request names no order', () => {
    expect(
      readCompensationOrderInput({
        order_partner: undefined,
        order_shop_offer_id: null,
        order_number: undefined,
      }),
    ).toBeNull();
  });

  it('reads a named order: the partner lower-cased, the order folded and trimmed', () => {
    expect(
      readCompensationOrderInput({
        order_partner: ' Involve ',
        order_shop_offer_id: 4648,
        order_number: '　lz２４１０abc１２３ ',
      }),
    ).toEqual({
      partner: 'involve',
      shop_offer_id: 4648,
      order_number: 'lz2410abc123',
    });
  });

  it('refuses a partial order with COMPENSATION_ORDER_REQUIRED', () => {
    const refusal = refusalOf(() =>
      readCompensationOrderInput({
        order_partner: 'involve',
        order_shop_offer_id: 4648,
      }),
    );
    expect(refusal.getResponse()).toMatchObject({
      code: 'COMPENSATION_ORDER_REQUIRED',
    });
  });

  it.each([
    ['shopee', 'COMPENSATION_PARTNER_INVALID', { order_partner: 'shopee' }],
    [
      'accesstrade',
      'COMPENSATION_PARTNER_UNSUPPORTED',
      { order_partner: 'accesstrade' },
    ],
    [
      'optimise',
      'COMPENSATION_PARTNER_UNSUPPORTED',
      { order_partner: 'optimise' },
    ],
    ['shop 0', 'COMPENSATION_SHOP_INVALID', { order_shop_offer_id: 0 }],
    ['shop -3', 'COMPENSATION_SHOP_INVALID', { order_shop_offer_id: -3 }],
    ['shop 1.5', 'COMPENSATION_SHOP_INVALID', { order_shop_offer_id: 1.5 }],
    [
      'shop as text',
      'COMPENSATION_SHOP_INVALID',
      { order_shop_offer_id: '4648' },
    ],
    ['AB1', 'COMPENSATION_ORDER_NUMBER_INVALID', { order_number: 'AB1' }],
    ['ORDER', 'COMPENSATION_ORDER_NUMBER_INVALID', { order_number: 'ORDER' }],
    [
      'a date',
      'COMPENSATION_ORDER_NUMBER_INVALID',
      { order_number: '2026-10-20' },
    ],
    [
      'a space',
      'COMPENSATION_ORDER_NUMBER_INVALID',
      { order_number: 'LZ 2410' },
    ],
  ])('refuses %s with %s', (_label, code, patch) => {
    const refusal = refusalOf(() =>
      readCompensationOrderInput({ ...DTO, ...patch }),
    );
    expect(refusal).toBeInstanceOf(BadRequestException);
    expect(refusal.getResponse()).toMatchObject({ code });
  });
});

describe('resolveCompensationShop (#3114)', () => {
  function offers(rows: Record<string, unknown>[]) {
    const seen: Record<string, unknown>[] = [];
    const model = {
      findOne: jest.fn((filter: Record<string, unknown>) => {
        seen.push(filter);
        const hit = rows.find((row) =>
          Object.entries(filter).every(([key, value]) =>
            typeof value === 'object' && value !== null
              ? !(key in row)
              : String(row[key]) === String(value),
          ),
        );
        const query = {
          select: () => query,
          lean: async () => (hit ? { ...hit } : null),
        };
        return query;
      }),
    };
    return { model, seen };
  }

  it('reads the shop from the Involve offer and keys the order', async () => {
    const { model, seen } = offers([
      {
        offer_id: 4648,
        source: 'involve',
        merchant_id: 1,
        offer_name: '  Lazada TH  ',
      },
    ]);
    await expect(
      resolveCompensationShop(model as never, {
        ...INPUT,
        order_number: 'lz2410abc123',
      }),
    ).resolves.toEqual({
      partner: 'involve',
      shop_offer_id: 4648,
      order_number: 'lz2410abc123',
      shop_merchant_id: 1,
      shop_name: 'Lazada TH',
      order_number_key: 'LZ2410ABC123',
    });
    expect(seen).toEqual([{ offer_id: 4648, source: 'involve' }]);
  });

  it('falls back to the legacy row that has no source, and only then', async () => {
    const { model, seen } = offers([
      { offer_id: 4648, merchant_id: 7, offer_name: 'Legacy shop' },
    ]);
    await expect(
      resolveCompensationShop(model as never, INPUT),
    ).resolves.toMatchObject({ shop_merchant_id: 7 });
    expect(seen).toHaveLength(2);
  });

  it.each([
    ['no offer', []],
    [
      'a merchant id of 0',
      [{ offer_id: 4648, source: 'involve', merchant_id: 0, offer_name: 'X' }],
    ],
    [
      'a blank name',
      [
        {
          offer_id: 4648,
          source: 'involve',
          merchant_id: 1,
          offer_name: '   ',
        },
      ],
    ],
  ])('refuses %s with COMPENSATION_SHOP_NOT_FOUND', async (_label, rows) => {
    const { model } = offers(rows as Record<string, unknown>[]);
    await expect(
      resolveCompensationShop(model as never, INPUT),
    ).rejects.toMatchObject({
      response: { code: 'COMPENSATION_SHOP_NOT_FOUND' },
    });
  });

  it('cuts a long shop name to 200 characters', async () => {
    const { model } = offers([
      {
        offer_id: 4648,
        source: 'involve',
        merchant_id: 1,
        offer_name: 'x'.repeat(260),
      },
    ]);
    const record = await resolveCompensationShop(model as never, INPUT);
    expect(record.shop_name).toHaveLength(200);
  });
});

describe('conversionOrderNumberKey (#3114)', () => {
  it('reads a Lazada order from adv_sub2, upper case', () => {
    expect(
      conversionOrderNumberKey({
        merchant_id: 1,
        offer_name: 'Lazada TH',
        adv_sub2: 'lz2410abc123',
      }),
    ).toBe('LZ2410ABC123');
  });

  it('reads a Shopee order from the second part of adv_sub1', () => {
    expect(
      conversionOrderNumberKey({
        merchant_id: 9,
        offer_name: 'Shopee TH',
        adv_sub1: 'CHK9988|2410SHP123456',
        conversion_id: 900003634,
      }),
    ).toBe('2410SHP123456');
  });

  it('reads the order of a row whose merchant id is 0 or missing: the order number still names it', () => {
    expect(
      conversionOrderNumberKey({
        merchant_id: 0,
        offer_name: 'Lazada TH',
        adv_sub2: 'lz2410abc123',
      }),
    ).toBe('LZ2410ABC123');
    expect(
      conversionOrderNumberKey({
        offer_name: 'Lazada TH',
        adv_sub2: 'LZ2410ABC123',
      }),
    ).toBe('LZ2410ABC123');
  });

  it('is null for a synthetic reward and for a row with no readable order', () => {
    expect(
      conversionOrderNumberKey({
        merchant_id: 1,
        offer_name: 'reward_conversion_quest',
        adv_sub2: 'LZ2410ABC123',
      }),
    ).toBeNull();
    expect(
      conversionOrderNumberKey({ merchant_id: 1, offer_name: 'Lazada TH' }),
    ).toBeNull();
  });
});

describe('orderCompensationFilter (#3114)', () => {
  it('is scoped to the member, the credit type, the compensation kind and the key', () => {
    expect(orderCompensationFilter(USER, 'LZ2410ABC123')).toEqual({
      user_id: USER,
      type: 'credit',
      reward_kind: 'compensation',
      'compensation_order.order_number_key': 'LZ2410ABC123',
    });
  });
});

describe('assertCompensationAllowed (#3114)', () => {
  const KEY = 'LZ2410ABC123';

  function models(opts: {
    compensation?: Record<string, unknown> | null;
    rows?: Record<string, unknown>[];
    claim?: Record<string, unknown> | null;
  }) {
    const compensationModel = {
      findOne: jest.fn(() => ({
        sort: () => ({
          session: () => ({ lean: async () => opts.compensation ?? null }),
        }),
      })),
    };
    const conversionModel = {
      find: jest.fn(() => ({
        session: () => ({ lean: async () => opts.rows ?? [] }),
      })),
    };
    const missionOrderModel = {
      findOne: jest.fn(() => ({
        session: () => ({ lean: async () => opts.claim ?? null }),
      })),
    };
    return {
      deps: {
        walletAdjustmentModel: compensationModel,
        conversionModel,
        missionOrderModel,
      },
      compensationModel,
      conversionModel,
      missionOrderModel,
    };
  }

  const lazada = (status: string) => ({
    user_id: USER,
    merchant_id: 1,
    offer_name: 'Lazada TH',
    adv_sub2: 'LZ2410ABC123',
    conversion_status: status,
  });

  it('allows the grant when nothing is compensated, tracked or claimed', async () => {
    const m = models({});
    await expect(
      assertCompensationAllowed(
        m.deps as never,
        { userId: USER, orderNumberKey: KEY },
        undefined,
      ),
    ).resolves.toBeUndefined();
  });

  it('refuses an earlier compensation for the order, naming its day (409)', async () => {
    const m = models({
      compensation: { createdAt: new Date('2026-10-20T03:00:00.000Z') },
      rows: [lazada('pending')],
    });
    const error = await assertCompensationAllowed(
      m.deps as never,
      { userId: USER, orderNumberKey: KEY },
      undefined,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'ORDER_ALREADY_COMPENSATED',
      message: expect.stringContaining('2026-10-20'),
    });
    expect(m.conversionModel.find).not.toHaveBeenCalled();
  });

  it('names the day in Bangkok time: 00:30 on 26 October is the 26th, not the 25th (409)', async () => {
    const m = models({
      compensation: { createdAt: new Date('2026-10-25T17:30:00.000Z') },
    });
    const error = await assertCompensationAllowed(
      m.deps as never,
      { userId: USER, orderNumberKey: KEY },
      undefined,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'ORDER_ALREADY_COMPENSATED',
      message:
        'This member was already compensated for this order on 2026-10-26. Nothing was credited.',
    });
  });

  it.each(['pending', 'approved', 'quarantined', ''])(
    'refuses a partner row for the order with status %p (409)',
    async (status) => {
      const m = models({ rows: [lazada(status)] });
      await expect(
        assertCompensationAllowed(
          m.deps as never,
          { userId: USER, orderNumberKey: KEY },
          undefined,
        ),
      ).rejects.toMatchObject({
        response: { code: 'ORDER_ALREADY_TRACKED' },
      });
    },
  );

  it('allows the grant when every row for the order is rejected', async () => {
    const m = models({ rows: [lazada('rejected'), lazada('declined')] });
    await expect(
      assertCompensationAllowed(
        m.deps as never,
        { userId: USER, orderNumberKey: KEY },
        undefined,
      ),
    ).resolves.toBeUndefined();
  });

  it('ignores a row for another order of the same shop', async () => {
    const other = { ...lazada('approved'), adv_sub2: 'LZ2410ZZZ999' };
    const m = models({ rows: [other] });
    await expect(
      assertCompensationAllowed(
        m.deps as never,
        { userId: USER, orderNumberKey: KEY },
        undefined,
      ),
    ).resolves.toBeUndefined();
  });

  it.each([
    ['0', 0],
    ['missing', undefined],
  ])(
    'refuses a partner row whose merchant id is %s, because the order number still names it (409)',
    async (_label, merchantId) => {
      const m = models({
        rows: [{ ...lazada('approved'), merchant_id: merchantId }],
      });
      await expect(
        assertCompensationAllowed(
          m.deps as never,
          { userId: USER, orderNumberKey: KEY },
          undefined,
        ),
      ).rejects.toMatchObject({
        response: { code: 'ORDER_ALREADY_TRACKED' },
      });
    },
  );

  it('refuses a Shopee checkout id typed as the order, though the reader keys the order part of adv_sub1 (409)', async () => {
    const m = models({
      rows: [
        {
          user_id: USER,
          merchant_id: 9,
          offer_name: 'Shopee TH',
          adv_sub1: 'CHK9988|2410SHP123456',
          adv_sub2: 'Shopee Talent Shampoo',
          conversion_status: 'approved',
        },
      ],
    });
    await expect(
      assertCompensationAllowed(
        m.deps as never,
        { userId: USER, orderNumberKey: 'CHK9988' },
        undefined,
      ),
    ).rejects.toMatchObject({
      response: { code: 'ORDER_ALREADY_TRACKED' },
    });
  });

  it('refuses an order number in adv_sub1 when adv_sub2 holds a label (409)', async () => {
    const m = models({
      rows: [
        {
          user_id: USER,
          merchant_id: 1,
          offer_name: 'Lazada TH',
          adv_sub1: KEY,
          adv_sub2: 'Lazada Shampoo',
          conversion_status: 'pending',
        },
      ],
    });
    await expect(
      assertCompensationAllowed(
        m.deps as never,
        { userId: USER, orderNumberKey: KEY },
        undefined,
      ),
    ).rejects.toMatchObject({
      response: { code: 'ORDER_ALREADY_TRACKED' },
    });
  });

  it('refuses an open missing-order claim on the number (409)', async () => {
    const m = models({ claim: { status: 'under_review' } });
    await expect(
      assertCompensationAllowed(
        m.deps as never,
        { userId: USER, orderNumberKey: KEY },
        undefined,
      ),
    ).rejects.toMatchObject({
      response: { code: 'ORDER_CLAIM_OPEN' },
    });
  });

  it('runs the three checks in order: compensation, then tracked order, then claim', async () => {
    const m = models({
      compensation: { createdAt: new Date('2026-10-20T03:00:00.000Z') },
      rows: [lazada('pending')],
      claim: { status: 'pending' },
    });
    await expect(
      assertCompensationAllowed(
        m.deps as never,
        { userId: USER, orderNumberKey: KEY },
        undefined,
      ),
    ).rejects.toMatchObject({
      response: { code: 'ORDER_ALREADY_COMPENSATED' },
    });
    expect(m.missionOrderModel.findOne).not.toHaveBeenCalled();
  });
});
