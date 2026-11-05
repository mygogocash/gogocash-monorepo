import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { AdminService } from './admin.service';
import { HQ_ACCESS } from './scope/admin-geo-scope';
import { CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG } from 'src/quest-task-engine/merchant-order-claim';

/**
 * Unit-level guards on the manual conversion path. These pin the four safety
 * decisions rather than the plumbing: forced pending status, namespaced
 * identity, order dedup, and catalogue-sourced offer naming.
 */
function makeService(
  over: {
    user?: unknown;
    offer?: unknown;
    existing?: unknown;
    upsert?: (payload: unknown, options: unknown) => Promise<unknown>;
    append?: (input: unknown, session?: unknown) => Promise<void>;
    offerLookup?: (filter: Record<string, unknown>) => unknown;
  } = {},
) {
  type Payload = Record<string, unknown>;
  const append = jest.fn<Promise<void>, [Record<string, unknown>, unknown?]>(
    over.append ?? (async () => undefined),
  );
  const transactionSession = { id: 'manual-conversion-session' };
  const defaultUpsert = async (
    payload: Payload,
    options: Record<string, unknown>,
  ) => {
    const hook = options.afterApplyInTransaction as
      ((session: unknown, outcome: unknown) => Promise<void>) | undefined;
    if (hook) {
      await hook(transactionSession, { outcome: 'applied' });
    }
    return payload;
  };
  const upsert = jest.fn<Promise<unknown>, [Payload, Record<string, unknown>]>(
    over.upsert ?? defaultUpsert,
  );
  const findOne = jest.fn(() => ({
    select: () => ({ lean: async () => over.existing ?? null }),
  }));

  // Prototype instance with hand-stubbed collaborators: constructing the real
  // AdminService would require ~20 Mongoose models to exercise four branches.
  // Indexed writes because the fields are private and readonly on the class.
  const service = Object.create(AdminService.prototype) as AdminService &
    Record<string, unknown>;
  const stub = service as unknown as Record<string, unknown>;
  stub['userModel'] = {
    findById: () => ({
      // A real ObjectId: affSub1ForUserId constructs one and rejects anything else.
      lean: async () =>
        over.user === undefined
          ? { _id: '507f1f77bcf86cd799439011' }
          : over.user,
    }),
  };
  const findOffer = jest.fn((filter: Record<string, unknown>) => ({
    select: () => ({
      lean: async () =>
        over.offerLookup
          ? over.offerLookup(filter)
          : over.offer === undefined
            ? { offer_name: 'Starbucks TH', merchant_id: 77, currency: 'THB' }
            : over.offer,
    }),
  }));
  stub['offerModel'] = {
    findOne: findOffer,
  };
  stub['conversionModel'] = {
    findOne,
  };
  stub['conversionIngest'] = { upsertConversion: upsert };
  stub['adminActivity'] = { appendRequired: append };
  return {
    service,
    upsert,
    append,
    findOne,
    findOffer,
    transactionSession,
  };
}

const INPUT = {
  offer_id: 1001,
  user: '507f1f77bcf86cd799439011',
  sale_amount: 500,
  payout: 25,
  currency: 'thb',
  order_id: ' order-9 ',
  remark: 'support ticket 412',
};
const ACTOR = { id: 'admin-1', label: 'ops@example.co' };

describe('addManualConversion', () => {
  const priorClaimsReady =
    process.env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG];

  beforeAll(() => {
    process.env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG] = 'true';
  });

  afterAll(() => {
    if (priorClaimsReady === undefined) {
      delete process.env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG];
    } else {
      process.env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG] =
        priorClaimsReady;
    }
  });

  it('fails closed before database work until historical order claims are ready', async () => {
    delete process.env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG];
    const { service, upsert, findOffer, findOne } = makeService();
    try {
      await expect(
        service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(upsert).not.toHaveBeenCalled();
      expect(findOffer).not.toHaveBeenCalled();
      expect(findOne).not.toHaveBeenCalled();
    } finally {
      process.env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG] = 'true';
    }
  });

  it('FORCES pending — an approved row is instantly withdrawable', async () => {
    const { service, upsert } = makeService();
    const result = await service.addManualConversion(INPUT, ACTOR, HQ_ACCESS);

    // checkWithdraw computes balance as an aggregation over approved
    // conversions, so writing an approved row IS the credit. Approval stays a
    // separate, already-audited action.
    expect(upsert.mock.calls[0][0].conversion_status).toBe('pending');
    expect(result.conversion_status).toBe('pending');
  });

  it('goes through the sanctioned admin adapter, never a raw model write', async () => {
    const { service, upsert } = makeService();
    await service.addManualConversion(INPUT, ACTOR, HQ_ACCESS);

    // The admin adapter keeps the lifecycle journal, quest outbox, dedup
    // fences and money-authoritative analytics. createConversionReward's raw
    // conversionModel.create bypasses all of it.
    expect(upsert.mock.calls[0][1]).toEqual({
      adapter: 'admin',
      authoritative: true,
      afterApplyInTransaction: expect.any(Function),
    });
  });

  it('NAMESPACES a deterministic order identity so concurrent requests converge', async () => {
    const { service, upsert } = makeService();
    const payload =
      (await service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
      upsert.mock.calls[0][0]);

    // canonicalConversionAddress falls back to conversion_id when
    // provider_conversion_id is absent, and the conversion_id index is
    // non-unique — an un-namespaced admin row could merge into a member's real
    // Involve conversion.
    expect(payload.provider_conversion_id as string).toMatch(
      /^admin-order:[a-f0-9]{64}$/,
    );
    expect(payload.provider_account).toBe('default');
    expect(payload.conversion_id).toEqual(expect.any(Number));
    expect(payload.conversion_id as number).toBeLessThan(0);
  });

  it('derives the same provider identity from normalized variants of one order', async () => {
    const first = makeService();
    const second = makeService();

    await Promise.all([
      first.service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
      second.service.addManualConversion(
        { ...INPUT, order_id: '\u3000order-9\u3000' },
        ACTOR,
        HQ_ACCESS,
      ),
    ]);

    expect(first.upsert.mock.calls[0][0].provider_conversion_id).toBe(
      second.upsert.mock.calls[0][0].provider_conversion_id,
    );
    expect(first.upsert.mock.calls[0][0].conversion_id).toBe(
      second.upsert.mock.calls[0][0].conversion_id,
    );
    expect(first.upsert.mock.calls[0][0].adv_sub2).toBe('order-9');
    expect(second.upsert.mock.calls[0][0].adv_sub2).toBe('order-9');
    expect(first.upsert.mock.calls[0][0].admin_manual_effect_hash).toBe(
      second.upsert.mock.calls[0][0].admin_manual_effect_hash,
    );
  });

  it('binds the exact manual money effect separately from the order identity', async () => {
    const first = makeService();
    const second = makeService();

    await first.service.addManualConversion(INPUT, ACTOR, HQ_ACCESS);
    await second.service.addManualConversion(
      { ...INPUT, payout: INPUT.payout + 1 },
      ACTOR,
      HQ_ACCESS,
    );

    const firstPayload = first.upsert.mock.calls[0][0];
    const secondPayload = second.upsert.mock.calls[0][0];
    expect(firstPayload.provider_conversion_id).toBe(
      secondPayload.provider_conversion_id,
    );
    expect(firstPayload.admin_manual_effect_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(firstPayload.admin_manual_effect_hash).not.toBe(
      secondPayload.admin_manual_effect_hash,
    );
  });

  it('keeps the same order number in two merchants in separate identities', async () => {
    const first = makeService({
      offer: { offer_name: 'Merchant A', merchant_id: 77, currency: 'THB' },
    });
    const second = makeService({
      offer: { offer_name: 'Merchant B', merchant_id: 88, currency: 'THB' },
    });

    await Promise.all([
      first.service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
      second.service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
    ]);

    expect(first.upsert.mock.calls[0][0].provider_conversion_id).not.toBe(
      second.upsert.mock.calls[0][0].provider_conversion_id,
    );
    expect(first.upsert.mock.calls[0][0].conversion_id).not.toBe(
      second.upsert.mock.calls[0][0].conversion_id,
    );
  });

  it('REFUSES a duplicate order id — the double-credit vector', async () => {
    const { service, upsert, findOne } = makeService({
      existing: { conversion_id: 42, conversion_status: 'approved' },
    });

    // If Involve later postbacks the same order the rows have different
    // conversion_ids and nothing else dedups them: the member is paid twice,
    // in cashback AND in legacy points.
    await expect(
      service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(upsert).not.toHaveBeenCalled();
    expect(findOne).toHaveBeenCalledWith({
      merchant_id: 77,
      adv_sub2: 'order-9',
    });
  });

  it('takes offer_name and merchant_id from the CATALOGUE, not the operator', async () => {
    const { service, upsert, findOffer } = makeService();
    await service.addManualConversion(INPUT, ACTOR, HQ_ACCESS);

    const payload = upsert.mock.calls[0][0];
    expect(payload.offer_name).toBe('Starbucks TH');
    expect(payload.merchant_id).toBe(77);
    // reward_conversion_quest is a reserved sentinel that changes fee maths
    // and excludes the row from the legacy point writer.
    expect(payload.offer_name).not.toBe('reward_conversion_quest');
    expect(findOffer).toHaveBeenCalledWith({
      source: 'involve',
      offer_id: INPUT.offer_id,
    });
  });

  it('falls back to a legacy missing-source Involve offer after an explicit miss', async () => {
    const legacyOffer = {
      offer_name: 'Legacy Involve',
      merchant_id: 77,
      currency: 'THB',
    };
    const { service, findOffer, upsert } = makeService({
      offerLookup: (filter) =>
        filter.source === 'involve' ? null : legacyOffer,
    });

    await service.addManualConversion(INPUT, ACTOR, HQ_ACCESS);

    expect(findOffer.mock.calls.map(([filter]) => filter)).toEqual([
      { source: 'involve', offer_id: INPUT.offer_id },
      {
        source: { $exists: false },
        offer_id: INPUT.offer_id,
      },
    ]);
    expect(upsert.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        offer_name: legacyOffer.offer_name,
        merchant_id: legacyOffer.merchant_id,
      }),
    );
  });

  it('never resolves a colliding offer id from another provider source', async () => {
    const { service, findOffer } = makeService({ offer: null });

    await expect(
      service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(findOffer).toHaveBeenCalledWith({
      source: 'involve',
      offer_id: INPUT.offer_id,
    });
  });

  it('rejects an unknown member and an unknown offer before writing', async () => {
    const missingUser = makeService({ user: null });
    await expect(
      missingUser.service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(missingUser.upsert).not.toHaveBeenCalled();

    const missingOffer = makeService({ offer: null });
    await expect(
      missingOffer.service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(missingOffer.upsert).not.toHaveBeenCalled();
  });

  it('rejects an offer without a durable merchant identity', async () => {
    const { service, upsert } = makeService({
      offer: { offer_name: 'Unscoped', merchant_id: 0 },
    });

    await expect(
      service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('normalises currency and trims the order id', async () => {
    const { service, upsert } = makeService();
    await service.addManualConversion(INPUT, ACTOR, HQ_ACCESS);

    const payload = upsert.mock.calls[0][0];
    expect(payload.currency).toBe('THB');
    expect(payload.adv_sub2).toBe('order-9');
  });

  it('derives currency from the source-scoped offer and rejects a mismatch', async () => {
    const usd = makeService({
      offer: { offer_name: 'USD Shop', merchant_id: 77, currency: 'usd' },
    });

    await expect(
      usd.service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(usd.upsert).not.toHaveBeenCalled();

    await usd.service.addManualConversion(
      { ...INPUT, currency: 'USD' },
      ACTOR,
      HQ_ACCESS,
    );
    expect(usd.upsert.mock.calls[0][0].currency).toBe('USD');
  });

  it('rejects non-finite, over-limit, and over-precision money inputs', async () => {
    for (const invalid of [Infinity, Number.NaN, 100_000_001, 0.0000001]) {
      const { service, upsert } = makeService();
      await expect(
        service.addManualConversion(
          { ...INPUT, payout: invalid },
          ACTOR,
          HQ_ACCESS,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(upsert).not.toHaveBeenCalled();
    }
  });

  it('stamps admin authorship in raw for the audit trail', async () => {
    const { service, upsert } = makeService();
    await service.addManualConversion(INPUT, ACTOR, HQ_ACCESS);

    expect(upsert.mock.calls[0][0].raw).toMatchObject({
      source: 'admin_manual',
      admin_actor_id: 'admin-1',
      admin_actor_label: 'ops@example.co',
    });
  });

  it('appends a durable activity record naming the order', async () => {
    const { service, append, transactionSession } = makeService();
    await service.addManualConversion(INPUT, ACTOR, HQ_ACCESS);

    expect(append).toHaveBeenCalledTimes(1);
    expect(append.mock.calls[0][0]).toMatchObject({
      actor_type: 'admin',
      action: 'conversion.create',
      entity_type: 'conversion',
    });
    expect(append.mock.calls[0][0].summary).toContain('order-9');
    expect(append.mock.calls[0][1]).toBe(transactionSession);
  });

  it('aborts the conversion transaction when required activity persistence fails', async () => {
    const { service } = makeService({
      append: async () => {
        throw new Error('audit unavailable');
      },
    });

    await expect(
      service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
    ).rejects.toThrow('audit unavailable');
  });

  it('does not append a second create event for a lifecycle duplicate', async () => {
    const { service, append } = makeService({
      // Lifecycle duplicates intentionally do not invoke the transactional
      // after-apply hook; the first committed transaction owns the audit.
      upsert: async (payload) => payload,
    });

    await expect(
      service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
    ).resolves.toEqual(
      expect.objectContaining({ conversion_status: 'pending' }),
    );
    expect(append).not.toHaveBeenCalled();
  });

  it('does NOT report success when the lifecycle refuses the write', async () => {
    // upsertConversion returns null when it cannot record — reporting success
    // there is exactly the mock's behaviour this endpoint replaces.
    const { service, append } = makeService({ upsert: async () => null });

    await expect(
      service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(append).not.toHaveBeenCalled();
  });

  it('reports a concurrent immutable-identity conflict instead of success', async () => {
    const { service, append } = makeService({
      upsert: async (payload) => ({
        ...(payload as Record<string, unknown>),
        conversion_status: 'quarantined',
      }),
    });

    await expect(
      service.addManualConversion(INPUT, ACTOR, HQ_ACCESS),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(append).not.toHaveBeenCalled();
  });

  it('refuses a blank order id', async () => {
    const { service } = makeService();
    await expect(
      service.addManualConversion(
        { ...INPUT, order_id: '   ' },
        ACTOR,
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
