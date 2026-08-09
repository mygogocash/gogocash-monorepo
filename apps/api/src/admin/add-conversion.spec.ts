import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { AdminService } from './admin.service';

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
    append?: (input: unknown) => Promise<void>;
  } = {},
) {
  type Payload = Record<string, unknown>;
  const upsert = jest.fn<Promise<unknown>, [Payload, Record<string, unknown>]>(
    over.upsert ?? (async (payload: Payload) => payload),
  );
  const append = jest.fn<Promise<void>, [Record<string, unknown>]>(
    over.append ?? (async () => undefined),
  );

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
  stub['offerModel'] = {
    findOne: () => ({
      select: () => ({
        lean: async () =>
          over.offer === undefined
            ? { offer_name: 'Starbucks TH', merchant_id: 77 }
            : over.offer,
      }),
    }),
  };
  stub['conversionModel'] = {
    findOne: () => ({
      select: () => ({ lean: async () => over.existing ?? null }),
    }),
  };
  stub['conversionIngest'] = { upsertConversion: upsert };
  stub['adminActivity'] = { append };
  return { service, upsert, append };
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
  it('FORCES pending — an approved row is instantly withdrawable', async () => {
    const { service, upsert } = makeService();
    const result = await service.addManualConversion(INPUT, ACTOR);

    // checkWithdraw computes balance as an aggregation over approved
    // conversions, so writing an approved row IS the credit. Approval stays a
    // separate, already-audited action.
    expect(upsert.mock.calls[0][0].conversion_status).toBe('pending');
    expect(result.conversion_status).toBe('pending');
  });

  it('goes through the sanctioned admin adapter, never a raw model write', async () => {
    const { service, upsert } = makeService();
    await service.addManualConversion(INPUT, ACTOR);

    // The admin adapter keeps the lifecycle journal, quest outbox, dedup
    // fences and money-authoritative analytics. createConversionReward's raw
    // conversionModel.create bypasses all of it.
    expect(upsert.mock.calls[0][1]).toEqual({
      adapter: 'admin',
      authoritative: true,
    });
  });

  it('NAMESPACES the provider identity so it cannot overwrite a real row', async () => {
    const { service, upsert } = makeService();
    const payload =
      (await service.addManualConversion(INPUT, ACTOR),
      upsert.mock.calls[0][0]);

    // canonicalConversionAddress falls back to conversion_id when
    // provider_conversion_id is absent, and the conversion_id index is
    // non-unique — an un-namespaced admin row could merge into a member's real
    // Involve conversion.
    expect(payload.provider_conversion_id as string).toMatch(
      /^admin:[a-f0-9]{24}$/,
    );
    expect(payload.provider_account).toBe('default');
  });

  it('REFUSES a duplicate order id — the double-credit vector', async () => {
    const { service, upsert } = makeService({
      existing: { conversion_id: 42, conversion_status: 'approved' },
    });

    // If Involve later postbacks the same order the rows have different
    // conversion_ids and nothing else dedups them: the member is paid twice,
    // in cashback AND in legacy points.
    await expect(
      service.addManualConversion(INPUT, ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('takes offer_name and merchant_id from the CATALOGUE, not the operator', async () => {
    const { service, upsert } = makeService();
    await service.addManualConversion(INPUT, ACTOR);

    const payload = upsert.mock.calls[0][0];
    expect(payload.offer_name).toBe('Starbucks TH');
    expect(payload.merchant_id).toBe(77);
    // reward_conversion_quest is a reserved sentinel that changes fee maths
    // and excludes the row from the legacy point writer.
    expect(payload.offer_name).not.toBe('reward_conversion_quest');
  });

  it('rejects an unknown member and an unknown offer before writing', async () => {
    const missingUser = makeService({ user: null });
    await expect(
      missingUser.service.addManualConversion(INPUT, ACTOR),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(missingUser.upsert).not.toHaveBeenCalled();

    const missingOffer = makeService({ offer: null });
    await expect(
      missingOffer.service.addManualConversion(INPUT, ACTOR),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(missingOffer.upsert).not.toHaveBeenCalled();
  });

  it('normalises currency and trims the order id', async () => {
    const { service, upsert } = makeService();
    await service.addManualConversion(INPUT, ACTOR);

    const payload = upsert.mock.calls[0][0];
    expect(payload.currency).toBe('THB');
    expect(payload.adv_sub2).toBe('order-9');
  });

  it('stamps admin authorship in raw for the audit trail', async () => {
    const { service, upsert } = makeService();
    await service.addManualConversion(INPUT, ACTOR);

    expect(upsert.mock.calls[0][0].raw).toMatchObject({
      source: 'admin_manual',
      admin_actor_id: 'admin-1',
      admin_actor_label: 'ops@example.co',
    });
  });

  it('appends a durable activity record naming the order', async () => {
    const { service, append } = makeService();
    await service.addManualConversion(INPUT, ACTOR);

    expect(append).toHaveBeenCalledTimes(1);
    expect(append.mock.calls[0][0]).toMatchObject({
      actor_type: 'admin',
      action: 'conversion.create',
      entity_type: 'conversion',
    });
    expect(append.mock.calls[0][0].summary).toContain('order-9');
  });

  it('does NOT report success when the lifecycle refuses the write', async () => {
    // upsertConversion returns null when it cannot record — reporting success
    // there is exactly the mock's behaviour this endpoint replaces.
    const { service, append } = makeService({ upsert: async () => null });

    await expect(
      service.addManualConversion(INPUT, ACTOR),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(append).not.toHaveBeenCalled();
  });

  it('refuses a blank order id', async () => {
    const { service } = makeService();
    await expect(
      service.addManualConversion({ ...INPUT, order_id: '   ' }, ACTOR),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
