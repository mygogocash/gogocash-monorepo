import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';
import { hashAnalyticsId } from 'src/analytics/actor-key';

import { QuestConversionLifecycleService } from './conversion-lifecycle.service';
import { MongoConversionLifecycleAdapter } from './conversion-lifecycle.mongo.adapter';
import { merchantOrderClaim } from './merchant-order-claim';

describe('QuestConversionLifecycleService', () => {
  const originalEnv = process.env;
  const conversionObjectId = new Types.ObjectId();
  const activationObjectId = new Types.ObjectId();
  const manualAttribution = {
    attribution_source: 'shop_detail_manual',
    activation_event_id: activationObjectId,
    catalog_offer_id: 116955730846111,
    catalog_offer_source: 'manual',
    catalog_max_cap: 250,
    catalog_currency: 'THB',
    catalog_policy_version: 1785412800000,
  };

  afterEach(() => {
    process.env = originalEnv;
  });

  function conversion(overrides: Record<string, unknown> = {}) {
    return {
      conversion_id: 9001,
      source: 'involve',
      network_account: 'publisher-th',
      offer_id: 10,
      offer_name: 'Shop',
      merchant_id: 20,
      aff_sub1: 'user_id:68bf99fed9667685c1637607',
      conversion_status: 'pending',
      datetime_conversion: new Date('2026-07-17T01:00:00.000Z'),
      currency: 'THB',
      sale_amount: 100,
      payout: 5,
      ...overrides,
    };
  }

  function current(overrides: Record<string, unknown> = {}) {
    return {
      _id: conversionObjectId,
      ...conversion({
        provider_account: 'publisher-th',
        provider_conversion_id: '9001',
        lifecycle_transition_version: 1,
        lifecycle_transition_id:
          'conversion:involve:publisher-th:9001:transition:v1',
        lifecycle_occurred_at: new Date('2026-07-17T01:00:00.000Z'),
        lifecycle_payload_hash: 'old-hash',
      }),
      ...overrides,
    };
  }

  function makeService(existing: Record<string, unknown> | null = null) {
    const session = {
      // #6403 Part 9b, remainder: the field `mongoTokenFor` reads.
      transaction: { isActive: true },
      withTransaction: jest.fn(async (operation: () => Promise<void>) =>
        operation(),
      ),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const orderClaims = {
      updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
      findOne: jest.fn(),
    };
    const connection = {
      startSession: jest.fn().mockResolvedValue(session),
      collection: jest.fn().mockReturnValue(orderClaims),
    };
    const conversionModel = {
      findOne: jest.fn().mockResolvedValue(existing),
      findOneAndUpdate: jest.fn().mockResolvedValue({
        _id: conversionObjectId,
      }),
    };
    const transitionModel = { create: jest.fn().mockResolvedValue([]) };
    const quarantineModel = {
      updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
    };
    const outboxModel = { create: jest.fn().mockResolvedValue([]) };
    const transactions = {
      enabled: true,
      durableJournalRequired: jest.fn().mockResolvedValue(true),
      assertReady: jest.fn().mockResolvedValue({ supported: true }),
    };
    const revisionFence = {
      freezeMatchingInSession: jest.fn().mockResolvedValue(1),
    };
    const analytics = { capture: jest.fn().mockResolvedValue(undefined) };
    const opsAlerts = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };
    const service = new QuestConversionLifecycleService(
      connection as never,
      new MongoConversionLifecycleAdapter(
        conversionModel as never,
        transitionModel as never,
        quarantineModel as never,
        outboxModel as never,
        connection as never,
      ),
      transactions as never,
      revisionFence as never,
      analytics as never,
      opsAlerts as never,
    );
    orderClaims.findOne.mockImplementation(
      (_filter: Record<string, unknown>) => {
        const calls = orderClaims.updateOne.mock.calls;
        const insert = calls[calls.length - 1]?.[1] as
          { $setOnInsert?: Record<string, unknown> } | undefined;
        return Promise.resolve(insert?.$setOnInsert ?? null);
      },
    );
    return {
      service,
      analytics,
      opsAlerts,
      session,
      connection,
      orderClaims,
      conversionModel,
      transitionModel,
      quarantineModel,
      outboxModel,
      transactions,
      revisionFence,
    };
  }

  it('derives one provider-independent claim per merchant order', () => {
    const manual = merchantOrderClaim(
      conversion({
        provider_account: 'default',
        provider_conversion_id: 'admin-order:abc',
        adv_sub2: '\u3000order-9\u3000',
      }),
    );
    const provider = merchantOrderClaim(
      conversion({
        provider_account: 'publisher-th',
        provider_conversion_id: '9001',
        adv_sub2: 'order-9',
      }),
    );

    expect(manual?.claimId).toBe(provider?.claimId);
    expect(manual?.canonicalIdentity).not.toBe(provider?.canonicalIdentity);
    expect(manual?.normalizedOrderId).toBe('order-9');
  });

  it('does not treat synthetic reward labels as merchant orders', () => {
    expect(
      merchantOrderClaim(
        conversion({
          adv_sub2: 'Songkran bonus',
          reward_idempotency_key: 'reward:1',
        }),
      ),
    ).toBeNull();
  });

  it('quarantines a provider postback when a manual row already owns the merchant order', async () => {
    const manual = current({
      provider_account: 'default',
      provider_conversion_id: 'admin-order:abc',
      adv_sub2: 'order-9',
    });
    const mocks = makeService();
    mocks.conversionModel.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(manual);

    await expect(
      mocks.service.ingest(
        conversion({
          provider_account: 'publisher-th',
          provider_conversion_id: '9001',
          adv_sub2: 'order-9',
          conversion_status: 'approved',
        }),
      ),
    ).resolves.toMatchObject({ outcome: 'quarantined' });

    expect(mocks.orderClaims.updateOne).not.toHaveBeenCalled();
    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          reason: 'merchant_order_identity_conflict',
        }),
      }),
      expect.objectContaining({ session: mocks.session, upsert: true }),
    );
    // #3093: a set-aside approval is never silent again.
    expect(mocks.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    expect(mocks.opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.conversion.merchant_order_identity_conflict',
      }),
    );
  });

  it('quarantines the concurrent loser of the atomic merchant-order claim', async () => {
    const mocks = makeService();
    mocks.orderClaims.findOne.mockResolvedValueOnce({
      canonical_identity: 'involve:other-account:other-conversion',
    });

    await expect(
      mocks.service.ingest(
        conversion({
          provider_account: 'publisher-th',
          provider_conversion_id: '9001',
          adv_sub2: 'order-9',
          conversion_status: 'approved',
        }),
      ),
    ).resolves.toMatchObject({ outcome: 'quarantined' });

    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          reason: 'merchant_order_identity_conflict',
        }),
      }),
      expect.objectContaining({ session: mocks.session, upsert: true }),
    );
    expect(mocks.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
  });

  it('retries a transactional E11000 only when the committed order owner is the same conversion', async () => {
    const mocks = makeService();
    mocks.orderClaims.updateOne.mockRejectedValueOnce({ code: 11000 });

    await expect(
      mocks.service.ingest(
        conversion({
          provider_account: 'publisher-th',
          provider_conversion_id: '9001',
          adv_sub2: 'order-9',
          conversion_status: 'approved',
        }),
      ),
    ).resolves.toMatchObject({ outcome: 'applied' });

    expect(mocks.connection.startSession).toHaveBeenCalledTimes(2);
    expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  it('turns a transactional E11000 owned by another conversion into quarantine', async () => {
    const mocks = makeService();
    mocks.orderClaims.updateOne.mockRejectedValueOnce({ code: 11000 });
    mocks.orderClaims.findOne.mockResolvedValue({
      canonical_identity: 'involve:other-account:other-conversion',
    });

    await expect(
      mocks.service.ingest(
        conversion({
          provider_account: 'publisher-th',
          provider_conversion_id: '9001',
          adv_sub2: 'order-9',
          conversion_status: 'approved',
        }),
      ),
    ).resolves.toMatchObject({ outcome: 'quarantined' });

    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          reason: 'merchant_order_identity_conflict',
        }),
      }),
      { upsert: true },
    );
    expect(mocks.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
  });

  it('does not reserve an order for a stale provider transition', async () => {
    const mocks = makeService(
      current({
        lifecycle_transition_version: 2,
        adv_sub2: 'order-9',
        conversion_status: 'approved',
      }),
    );

    await expect(
      mocks.service.ingest(
        conversion({
          provider_account: 'publisher-th',
          provider_conversion_id: '9001',
          adv_sub2: 'order-9',
          conversion_status: 'approved',
        }),
        { provider_transition_version: 1 },
      ),
    ).resolves.toMatchObject({ outcome: 'stale' });

    expect(mocks.orderClaims.updateOne).not.toHaveBeenCalled();
  });

  it('does not reserve an order for an immutable-order quarantine', async () => {
    const mocks = makeService(
      current({ adv_sub2: 'trusted-order', conversion_status: 'approved' }),
    );

    await expect(
      mocks.service.ingest(
        conversion({
          provider_account: 'publisher-th',
          provider_conversion_id: '9001',
          adv_sub2: 'forged-order',
          conversion_status: 'approved',
        }),
      ),
    ).resolves.toMatchObject({ outcome: 'quarantined' });

    expect(mocks.orderClaims.updateOne).not.toHaveBeenCalled();
    // A different quarantine reason; the merchant-order alert stays quiet.
    expect(mocks.opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('does not reserve an order for a rejected provider event', async () => {
    const mocks = makeService();

    await expect(
      mocks.service.ingest(
        conversion({
          provider_account: 'publisher-th',
          provider_conversion_id: '9001',
          adv_sub2: 'order-9',
          conversion_status: 'rejected',
        }),
      ),
    ).resolves.toMatchObject({ outcome: 'applied' });

    expect(mocks.orderClaims.updateOne).not.toHaveBeenCalled();
  });

  it('fails readiness before mutating the conversion source', async () => {
    const mocks = makeService();
    const unavailable = new ServiceUnavailableException('standalone');
    mocks.transactions.assertReady.mockRejectedValue(unavailable);

    await expect(mocks.service.ingest(conversion())).rejects.toBe(unavailable);
    expect(mocks.connection.startSession).not.toHaveBeenCalled();
    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.outboxModel.create).not.toHaveBeenCalled();
  });

  it('inserts a legacy Involve row by raw conversion id while keeping identity write-once', async () => {
    const mocks = makeService();
    mocks.transactions.enabled = false;
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);

    await expect(mocks.service.ingest(conversion())).resolves.toEqual({
      outcome: 'legacy_applied',
    });

    expect(mocks.transactions.assertReady).not.toHaveBeenCalled();
    const [filter, update, options] =
      mocks.conversionModel.findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual(
      expect.objectContaining({
        conversion_id: 9001,
        $and: expect.arrayContaining([
          { source: 'involve' },
          { provider_account: 'publisher-th' },
          { provider_conversion_id: '9001' },
          { offer_id: 10 },
          { merchant_id: 20 },
          { aff_sub1: 'user_id:68bf99fed9667685c1637607' },
        ]),
      }),
    );
    expect(update.$setOnInsert).toEqual(
      expect.objectContaining({
        source: 'involve',
        provider_account: 'publisher-th',
        provider_conversion_id: '9001',
        offer_id: 10,
        merchant_id: 20,
        aff_sub1: 'user_id:68bf99fed9667685c1637607',
      }),
    );
    for (const field of [
      'source',
      'provider_account',
      'provider_conversion_id',
      'offer_id',
      'merchant_id',
      'user_id',
      'aff_sub1',
      'activation_event_id',
      'catalog_offer_id',
    ]) {
      expect(update.$set).not.toHaveProperty(field);
    }
    expect(options).toEqual({ upsert: true, returnDocument: 'after' });
  });

  it('quarantines a conflicting concurrent winner before mutable money fields can be overwritten', async () => {
    const mocks = makeService();
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);
    const winner = conversion({
      ...manualAttribution,
      user_id: new Types.ObjectId('68bf99fed9667685c1637608'),
      aff_sub1: 'user_id:68bf99fed9667685c1637608',
      activation_event_id: new Types.ObjectId('507f1f77bcf86cd799439015'),
    });
    mocks.conversionModel.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(winner);
    mocks.conversionModel.findOneAndUpdate.mockRejectedValueOnce(
      Object.assign(new Error('duplicate conversion identity'), {
        code: 11000,
      }),
    );

    await expect(
      mocks.service.ingest(conversion(manualAttribution)),
    ).resolves.toMatchObject({ outcome: 'quarantined' });

    expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update] =
      mocks.conversionModel.findOneAndUpdate.mock.calls[0];
    expect(filter.$and).toEqual(
      expect.arrayContaining([
        { activation_event_id: activationObjectId },
        { catalog_offer_id: 116955730846111 },
        { aff_sub1: 'user_id:68bf99fed9667685c1637607' },
      ]),
    );
    for (const field of [
      'offer_id',
      'merchant_id',
      'user_id',
      'aff_sub1',
      'activation_event_id',
      'attribution_source',
      'catalog_offer_id',
      'catalog_max_cap',
    ]) {
      expect(update.$set).not.toHaveProperty(field);
    }
    expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          reason: 'immutable_attribution_conflict',
        }),
      }),
      { upsert: true },
    );
  });

  it('quarantines a changed manual money effect before authoritative projection', async () => {
    const existing = current({
      provider_account: 'default',
      provider_conversion_id: 'admin-order:abc',
      adv_sub2: 'order-9',
      raw: { source: 'admin_manual' },
      admin_manual_effect_hash: 'a'.repeat(64),
      payout: 25,
    });
    const mocks = makeService(existing);

    await expect(
      mocks.service.ingest(
        conversion({
          provider_account: 'default',
          provider_conversion_id: 'admin-order:abc',
          adv_sub2: 'order-9',
          raw: { source: 'admin_manual' },
          admin_manual_effect_hash: 'b'.repeat(64),
          payout: 50,
        }),
        { adapter: 'admin', authoritative: true },
      ),
    ).resolves.toMatchObject({ outcome: 'quarantined' });

    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          reason: 'immutable_attribution_conflict',
        }),
      }),
      expect.objectContaining({ session: mocks.session, upsert: true }),
    );
  });

  it('quarantines an unhashed legacy manual row during mixed-fleet ingestion', async () => {
    const existing = current({
      provider_account: 'default',
      provider_conversion_id: 'admin-order:abc',
      adv_sub2: 'order-9',
      raw: { source: 'admin_manual' },
      admin_manual_effect_hash: undefined,
    });
    const mocks = makeService(existing);

    await expect(
      mocks.service.ingest(
        conversion({
          provider_account: 'default',
          provider_conversion_id: 'admin-order:abc',
          adv_sub2: 'order-9',
          raw: { source: 'admin_manual' },
          admin_manual_effect_hash: 'b'.repeat(64),
        }),
        { adapter: 'admin', authoritative: true },
      ),
    ).resolves.toMatchObject({ outcome: 'quarantined' });

    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('keeps the manual attribution bundle write-once on the legacy path', async () => {
    const mocks = makeService(current(manualAttribution));
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);

    await expect(
      mocks.service.ingest(
        conversion({
          ...manualAttribution,
          catalog_offer_id: 116955730846112,
        }),
      ),
    ).resolves.toMatchObject({ outcome: 'quarantined' });

    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          reason: 'immutable_attribution_conflict',
        }),
      }),
      { upsert: true },
    );
  });

  it('treats a same-status provider retry as duplicate on the legacy path (#2066)', async () => {
    const mocks = makeService(
      current({
        conversion_status: 'approved',
        lifecycle_transition_version: undefined,
      }),
    );
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);

    await expect(
      mocks.service.ingest(conversion({ conversion_status: 'approved' })),
    ).resolves.toEqual({ outcome: 'duplicate' });
    expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalled();
  });

  it('still reports legacy_applied when a legacy row changes status', async () => {
    const mocks = makeService(
      current({
        conversion_status: 'pending',
        lifecycle_transition_version: undefined,
      }),
    );
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);

    await expect(
      mocks.service.ingest(conversion({ conversion_status: 'approved' })),
    ).resolves.toEqual({ outcome: 'legacy_applied' });
  });

  it('emits exactly one conversion_recorded for a first legacy write (#3923)', async () => {
    const mocks = makeService();
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);

    await expect(mocks.service.ingest(conversion())).resolves.toEqual({
      outcome: 'legacy_applied',
    });

    expect(mocks.analytics.capture).toHaveBeenCalledTimes(1);
    expect(mocks.analytics.capture).toHaveBeenCalledWith(
      'conversion_recorded',
      expect.objectContaining({ userId: '68bf99fed9667685c1637607' }),
      expect.objectContaining({
        status: 'pending',
        ingest_mode: 'live',
        occurred_at: '2026-07-17T01:00:00.000Z',
        conversion_id_hash: expect.any(String),
        insertId: expect.any(String),
      }),
    );
  });

  it('keeps occurred_at on a legacy pull row whose datetime_conversion is a string (#3923)', async () => {
    const mocks = makeService();
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);

    await expect(
      mocks.service.ingest(
        conversion({ datetime_conversion: '2026-07-31 12:00:00' }),
      ),
    ).resolves.toEqual({ outcome: 'legacy_applied' });

    // The helper parses this space-separated string as local time, so the
    // expectation uses the same local-time constructor. A pinned ISO literal
    // would pass in one time zone only (05:00Z in Bangkok, 12:00Z in UTC).
    expect(mocks.analytics.capture).toHaveBeenCalledWith(
      'conversion_recorded',
      expect.objectContaining({ userId: '68bf99fed9667685c1637607' }),
      expect.objectContaining({
        occurred_at: new Date(2026, 6, 31, 12, 0, 0).toISOString(),
      }),
    );
  });

  it('emits no conversion analytics for an identical legacy retry (#3923)', async () => {
    const mocks = makeService(
      current({
        conversion_status: 'approved',
        lifecycle_transition_version: undefined,
      }),
    );
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);

    await expect(
      mocks.service.ingest(conversion({ conversion_status: 'approved' })),
    ).resolves.toEqual({ outcome: 'duplicate' });

    expect(mocks.analytics.capture).not.toHaveBeenCalled();
  });

  it('emits exactly one conversion_status_changed and no conversion_recorded for a legacy status change (#3923)', async () => {
    const mocks = makeService(
      current({
        conversion_status: 'pending',
        lifecycle_transition_version: undefined,
      }),
    );
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);

    await expect(
      mocks.service.ingest(conversion({ conversion_status: 'approved' })),
    ).resolves.toEqual({ outcome: 'legacy_applied' });

    expect(mocks.analytics.capture).toHaveBeenCalledTimes(1);
    expect(mocks.analytics.capture).toHaveBeenCalledWith(
      'conversion_status_changed',
      expect.objectContaining({ userId: '68bf99fed9667685c1637607' }),
      expect.objectContaining({
        from_status: 'pending',
        to_status: 'approved',
        ingest_mode: 'live',
        occurred_at: '2026-07-17T01:00:00.000Z',
        conversion_id_hash: expect.any(String),
        insertId: expect.any(String),
      }),
    );
    expect(mocks.analytics.capture).not.toHaveBeenCalledWith(
      'conversion_recorded',
      expect.anything(),
      expect.anything(),
    );
  });

  it('keys the legacy insertId on the provider identity and status so a replayed transition dedupes (#3923)', async () => {
    const mocks = makeService(
      current({
        conversion_status: 'pending',
        lifecycle_transition_version: undefined,
      }),
    );
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);

    await mocks.service.ingest(conversion({ conversion_status: 'approved' }));

    expect(mocks.analytics.capture).toHaveBeenCalledWith(
      'conversion_status_changed',
      expect.anything(),
      expect.objectContaining({
        insertId: hashAnalyticsId(
          'conversion',
          'legacy:involve:publisher-th:9001:approved',
        ),
      }),
    );
  });

  it('gives id-less legacy conversions distinct insertIds so PostHog does not dedupe them', async () => {
    const first = makeService();
    first.transactions.durableJournalRequired.mockResolvedValue(false);
    const second = makeService();
    second.transactions.durableJournalRequired.mockResolvedValue(false);

    // A row without a conversion_id, and rows from different networks that
    // share a numeric id, must not share one key. The key comes from the
    // provider identity, not from String(undefined).
    await first.service.ingest(
      conversion({
        conversion_id: undefined,
        source: 'optimise',
        provider_account: 'default',
        provider_conversion_id: 'OPT-1',
      }),
    );
    await second.service.ingest(
      conversion({
        conversion_id: undefined,
        source: 'optimise',
        provider_account: 'default',
        provider_conversion_id: 'OPT-2',
      }),
    );

    const recorded = (calls: unknown[][]) =>
      calls.filter(([event]) => event === 'conversion_recorded');
    const firstRecorded = recorded(first.analytics.capture.mock.calls);
    const secondRecorded = recorded(second.analytics.capture.mock.calls);
    expect(firstRecorded).toHaveLength(1);
    expect(secondRecorded).toHaveLength(1);

    const insertIdOf = (call: unknown[]) =>
      (call[2] as { insertId?: string }).insertId;
    const firstInsertId = insertIdOf(firstRecorded[0]);
    const secondInsertId = insertIdOf(secondRecorded[0]);
    const undefinedKeyInsertId = hashAnalyticsId(
      'conversion',
      'legacy:undefined:pending',
    );

    expect(firstInsertId).not.toBe(undefinedKeyInsertId);
    expect(secondInsertId).not.toBe(undefinedKeyInsertId);
    expect(secondInsertId).not.toBe(firstInsertId);
  });

  it('atomically backfills first manual attribution on a legacy conversion', async () => {
    const mocks = makeService(current());
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);

    await expect(
      mocks.service.ingest(conversion(manualAttribution)),
    ).resolves.toEqual({ outcome: 'duplicate' });

    expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_id: 9001,
        $and: expect.arrayContaining([
          { activation_event_id: { $exists: false } },
          { catalog_offer_id: { $exists: false } },
          { catalog_max_cap: { $exists: false } },
          { user_id: { $exists: false } },
        ]),
      }),
      {
        $set: expect.objectContaining(manualAttribution),
      },
      { upsert: false, returnDocument: 'after' },
    );
  });

  it('quarantines when the legacy first-attribution CAS loses', async () => {
    const mocks = makeService(current());
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);
    mocks.conversionModel.findOneAndUpdate.mockResolvedValue(null);

    await expect(
      mocks.service.ingest(conversion(manualAttribution)),
    ).resolves.toMatchObject({ outcome: 'quarantined' });

    expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          reason: 'immutable_attribution_conflict',
        }),
      }),
      { upsert: true },
    );
  });

  /*
    #1874 — production is pre-task-v2 (no canonical fence, QUEST_TASK_V2_ENABLED
    off), so `durableJournalRequired()` is false there. The quarantine release
    is the only caller that needs a forensic side effect, and refusing it
    outright made the admin Release button a permanent 503 — the money stayed
    stuck and the ops alert pointed at a dead control.

    The refusal stays the DEFAULT: every ingest caller that has not thought
    about the weaker guarantee still gets it. Only a caller that opts in
    explicitly may proceed, and then the callback runs AFTER a successful apply
    with no session, because that is all the environment can offer.
  */
  it('refuses a forensic side effect on the legacy path unless the caller opts in', async () => {
    const mocks = makeService();
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);
    const audit = jest.fn().mockResolvedValue(undefined);

    await expect(
      mocks.service.ingest(conversion(), {
        afterApplyInTransaction: audit,
      }),
    ).rejects.toThrow('Transactional conversion auditing is not ready');
    expect(audit).not.toHaveBeenCalled();
    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('applies and audits after the write when the caller accepts a non-transactional audit', async () => {
    const mocks = makeService();
    mocks.transactions.enabled = false;
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);
    const audit = jest.fn().mockResolvedValue(undefined);

    await expect(
      mocks.service.ingest(conversion(), {
        afterApplyInTransaction: audit,
        allowNonTransactionalAudit: true,
      }),
    ).resolves.toEqual({ outcome: 'legacy_applied' });

    // No session to give it: the legacy path owns no transaction.
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(undefined, {
      outcome: 'legacy_applied',
    });
    // Order matters: audit only after the row actually moved.
    expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalled();
  });

  it('keeps the legacy write and its audit when the analytics emit throws (#3923)', async () => {
    const mocks = makeService();
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);
    mocks.analytics.capture.mockImplementation(() => {
      throw new Error('boom');
    });
    const logError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const audit = jest.fn().mockResolvedValue(undefined);

    try {
      await expect(
        mocks.service.ingest(conversion(), {
          afterApplyInTransaction: audit,
          allowNonTransactionalAudit: true,
        }),
      ).resolves.toEqual({ outcome: 'legacy_applied' });

      // Logged by error name only, never by its message.
      expect(logError).toHaveBeenCalledWith(
        'Analytics emit failed on the legacy lifecycle path: Error',
      );
    } finally {
      logError.mockRestore();
    }
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(undefined, {
      outcome: 'legacy_applied',
    });
  });

  it('propagates a failed non-transactional audit instead of reporting a clean release', async () => {
    // Without a transaction the status change cannot be rolled back, so the
    // operator MUST hear that the audit row is missing. The conversion itself
    // still carries released_at/released_by, which is the primary record.
    const mocks = makeService();
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);
    const audit = jest.fn().mockRejectedValue(new Error('audit insert failed'));

    await expect(
      mocks.service.ingest(conversion(), {
        afterApplyInTransaction: audit,
        allowNonTransactionalAudit: true,
      }),
    ).rejects.toThrow('audit insert failed');
    // The emit ran before the failing callback, so the event is not lost.
    expect(mocks.analytics.capture).toHaveBeenCalledWith(
      'conversion_recorded',
      expect.objectContaining({ userId: '68bf99fed9667685c1637607' }),
      expect.anything(),
    );
    expect(mocks.analytics.capture.mock.invocationCallOrder[0]).toBeLessThan(
      audit.mock.invocationCallOrder[0],
    );
  });

  it('does not reach the legacy audit fallback once the durable journal is ready', async () => {
    const mocks = makeService();
    mocks.transactions.durableJournalRequired.mockResolvedValue(true);
    const audit = jest.fn().mockResolvedValue(undefined);

    await mocks.service.ingest(conversion(), {
      afterApplyInTransaction: audit,
      allowNonTransactionalAudit: true,
    });

    // The transactional branch runs; assertReady proves which path was taken.
    expect(mocks.transactions.assertReady).toHaveBeenCalled();
  });

  /*
   * #5185 (#5740 review L4): a caller that checked the row before asking
   * for the write (the reviewed release) passes the condition the row must
   * still meet. It is part of the write on both paths, so of two such
   * writers only one matches; the other writes nothing, audits nothing and
   * hears `precondition_failed`.
   */
  describe('#5185 onlyIfStoredMatches', () => {
    const GUARD = {
      conversion_status: 'quarantined',
      hold_release: { $exists: false },
    };
    const member = new Types.ObjectId('68bf99fed9667685c1637607');
    const held = (overrides: Record<string, unknown> = {}) =>
      current({
        conversion_status: 'quarantined',
        user_id: member,
        ...overrides,
      });
    const release = conversion({ conversion_status: 'approved' });
    const releaseOptions = (audit: jest.Mock) => ({
      adapter: 'admin' as const,
      authoritative: true,
      afterApplyInTransaction: audit,
      allowNonTransactionalAudit: true,
      onlyIfStoredMatches: GUARD,
    });

    describe('legacy path (production today)', () => {
      it('the condition is a clause of the one conditional update', async () => {
        const mocks = makeService(held());
        mocks.transactions.durableJournalRequired.mockResolvedValue(false);
        const audit = jest.fn().mockResolvedValue(undefined);

        await expect(
          mocks.service.ingest(release, releaseOptions(audit)),
        ).resolves.toEqual({ outcome: 'legacy_applied' });
        expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledWith(
          { conversion_id: 9001, $and: [GUARD] },
          expect.anything(),
          { upsert: false, returnDocument: 'after' },
        );
        expect(audit).toHaveBeenCalledTimes(1);
      });

      it('another writer moved the row first: nothing is written, audited or sent to analytics', async () => {
        const mocks = makeService(held());
        mocks.transactions.durableJournalRequired.mockResolvedValue(false);
        mocks.conversionModel.findOneAndUpdate.mockResolvedValue(null);
        const audit = jest.fn().mockResolvedValue(undefined);

        await expect(
          mocks.service.ingest(release, releaseOptions(audit)),
        ).resolves.toEqual({ outcome: 'precondition_failed' });
        expect(audit).not.toHaveBeenCalled();
        expect(mocks.analytics.capture).not.toHaveBeenCalled();
        expect(mocks.quarantineModel.updateOne).not.toHaveBeenCalled();
      });

      it('a row that is gone is never inserted by a conditional caller', async () => {
        const mocks = makeService(null);
        mocks.transactions.durableJournalRequired.mockResolvedValue(false);
        const audit = jest.fn().mockResolvedValue(undefined);

        await expect(
          mocks.service.ingest(release, releaseOptions(audit)),
        ).resolves.toEqual({ outcome: 'precondition_failed' });
        expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(audit).not.toHaveBeenCalled();
      });

      it('with a first-attribution backfill: a row that no longer meets the condition is precondition_failed, not an attribution conflict', async () => {
        // No user_id stored, so the write also backfills it (`$exists: false`).
        const mocks = makeService(held({ user_id: undefined }));
        mocks.transactions.durableJournalRequired.mockResolvedValue(false);
        mocks.conversionModel.findOneAndUpdate.mockResolvedValue(null);
        mocks.conversionModel.findOne
          .mockResolvedValueOnce(held({ user_id: undefined }))
          .mockResolvedValueOnce(null);
        const audit = jest.fn().mockResolvedValue(undefined);

        await expect(
          mocks.service.ingest(release, releaseOptions(audit)),
        ).resolves.toEqual({ outcome: 'precondition_failed' });
        expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledWith(
          {
            conversion_id: 9001,
            $and: [{ user_id: { $exists: false } }, GUARD],
          },
          expect.anything(),
          { upsert: false, returnDocument: 'after' },
        );
        expect(mocks.conversionModel.findOne).toHaveBeenLastCalledWith(
          { conversion_id: 9001, $and: [GUARD] },
          { _id: 1 },
        );
        expect(mocks.quarantineModel.updateOne).not.toHaveBeenCalled();
        expect(audit).not.toHaveBeenCalled();
      });

      it('with a first-attribution backfill: a row that still meets the condition keeps the attribution-conflict answer', async () => {
        const mocks = makeService(held({ user_id: undefined }));
        mocks.transactions.durableJournalRequired.mockResolvedValue(false);
        mocks.conversionModel.findOneAndUpdate.mockResolvedValue(null);
        const audit = jest.fn().mockResolvedValue(undefined);

        await expect(
          mocks.service.ingest(release, releaseOptions(audit)),
        ).resolves.toMatchObject({ outcome: 'quarantined' });
        expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({
            $setOnInsert: expect.objectContaining({
              reason: 'immutable_attribution_conflict',
            }),
          }),
          { upsert: true },
        );
        expect(audit).not.toHaveBeenCalled();
      });
    });

    describe('task-v2 path', () => {
      it('the condition is read in the transaction before any write; a row that no longer meets it is not written', async () => {
        const mocks = makeService(held());
        mocks.conversionModel.findOne
          .mockResolvedValueOnce(held())
          .mockResolvedValueOnce(null);
        const audit = jest.fn().mockResolvedValue(undefined);

        await expect(
          mocks.service.ingest(release, releaseOptions(audit)),
        ).resolves.toEqual({
          outcome: 'precondition_failed',
          high_water_version: 1,
        });
        expect(mocks.conversionModel.findOne).toHaveBeenNthCalledWith(
          2,
          { _id: conversionObjectId, $and: [GUARD] },
          { _id: 1 },
          { session: mocks.session },
        );
        expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(mocks.transitionModel.create).not.toHaveBeenCalled();
        expect(mocks.outboxModel.create).not.toHaveBeenCalled();
        expect(mocks.quarantineModel.updateOne).not.toHaveBeenCalled();
        expect(mocks.analytics.capture).not.toHaveBeenCalled();
        expect(audit).not.toHaveBeenCalled();
      });

      it('a row that is gone is never inserted by a conditional caller', async () => {
        const mocks = makeService(null);
        const audit = jest.fn().mockResolvedValue(undefined);

        await expect(
          mocks.service.ingest(release, releaseOptions(audit)),
        ).resolves.toMatchObject({ outcome: 'precondition_failed' });
        expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(mocks.transitionModel.create).not.toHaveBeenCalled();
      });

      it('a row that still meets it is written, and the condition is part of the compare-and-set too', async () => {
        const mocks = makeService(held());
        const audit = jest.fn().mockResolvedValue(undefined);

        await expect(
          mocks.service.ingest(release, releaseOptions(audit)),
        ).resolves.toMatchObject({ outcome: 'applied' });
        expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledWith(
          {
            _id: conversionObjectId,
            lifecycle_transition_version: 1,
            $and: [GUARD],
          },
          expect.anything(),
          expect.objectContaining({ session: mocks.session }),
        );
        expect(audit).toHaveBeenCalledTimes(1);
      });
    });

    it('left out, the ingest writes as before: no condition in the write', async () => {
      const mocks = makeService(held());
      mocks.transactions.durableJournalRequired.mockResolvedValue(false);

      await mocks.service.ingest(release, { adapter: 'admin' });
      expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledWith(
        { conversion_id: 9001 },
        expect.anything(),
        { upsert: false, returnDocument: 'after' },
      );
    });
  });

  it('includes manual policy fields in the lifecycle payload hash', () => {
    const mocks = makeService();
    expect(mocks.service.payloadHash(conversion(manualAttribution))).not.toBe(
      mocks.service.payloadHash(
        conversion({ ...manualAttribution, catalog_max_cap: 251 }),
      ),
    );
  });

  // #4336 review round 2 (MR2-2): the quest referral half reads the friend
  // from the journalled snapshot, so the merge pin travels with it. It is
  // not part of the payload hash.
  it('carries the merge pin of a moved or forwarded order in the journalled snapshot, and only there', async () => {
    const pin = '68bf99fed9667685c1637aaa';
    const journal = async (row: Record<string, unknown>) => {
      const mocks = makeService(
        current({
          conversion_status: 'pending',
          lifecycle_transition_version: 2,
        }),
      );
      mocks.transactions.enabled = false;
      mocks.transactions.durableJournalRequired.mockResolvedValue(true);
      await mocks.service.ingest(row, {
        provider_transition_version: 3,
        occurred_at: new Date('2026-07-17T03:00:00.000Z'),
      });
      const [[outbox]] = mocks.outboxModel.create.mock.calls[0] as [
        [{ payload: { current: Record<string, unknown> } }],
      ];
      return outbox.payload.current;
    };

    const pinned = await journal(
      conversion({ conversion_status: 'approved', merged_from_user_id: pin }),
    );
    expect(pinned.merged_from_user_id).toBe(pin);

    const plain = await journal(conversion({ conversion_status: 'approved' }));
    expect(plain).not.toHaveProperty('merged_from_user_id');

    const mocks = makeService();
    expect(
      mocks.service.payloadHash(
        conversion({ conversion_status: 'approved', merged_from_user_id: pin }),
      ),
    ).toBe(
      mocks.service.payloadHash(conversion({ conversion_status: 'approved' })),
    );
  });

  it('journals a reversal while evaluation is disabled after task-v2 preparation', async () => {
    const mocks = makeService(
      current({
        conversion_status: 'approved',
        lifecycle_transition_version: 2,
      }),
    );
    mocks.transactions.enabled = false;
    mocks.transactions.durableJournalRequired.mockResolvedValue(true);

    await expect(
      mocks.service.ingest(conversion({ conversion_status: 'rejected' }), {
        provider_transition_version: 3,
        occurred_at: new Date('2026-07-17T03:00:00.000Z'),
      }),
    ).resolves.toMatchObject({
      outcome: 'applied',
      event_type: 'reversed',
      transition_version: 3,
      source_event_id: 'conversion:involve:publisher-th:9001:transition:v3',
    });

    expect(mocks.transactions.assertReady).toHaveBeenCalledTimes(1);
    expect(mocks.transitionModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          transition_id: 'conversion:involve:publisher-th:9001:transition:v3',
          from_status: 'approved',
          to_status: 'rejected',
          event_type: 'reversed',
        }),
      ],
      { session: mocks.session },
    );
    expect(mocks.outboxModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          source_event_id: 'conversion:involve:publisher-th:9001:transition:v3',
          event_type: 'reversed',
          status: 'pending',
          attempts: 0,
        }),
      ],
      { session: mocks.session },
    );
    expect(mocks.analytics.capture).toHaveBeenCalledWith(
      'conversion_status_changed',
      expect.objectContaining({ userId: '68bf99fed9667685c1637607' }),
      expect.objectContaining({
        from_status: 'approved',
        to_status: 'rejected',
        reason: 'reversed',
      }),
    );
    expect(mocks.analytics.capture).toHaveBeenCalledWith(
      'conversion_rejected',
      expect.objectContaining({ userId: '68bf99fed9667685c1637607' }),
      expect.objectContaining({
        brand_id: '20',
        rejection_reason: 'reversed',
        amount_band: '0-100',
      }),
    );
  });

  it('keeps a disabled-period journal retry exact-once', async () => {
    const payload = conversion({ conversion_status: 'rejected' });
    const mocks = makeService(
      current({
        conversion_status: 'rejected',
        lifecycle_transition_version: 3,
      }),
    );
    mocks.transactions.enabled = false;
    mocks.transactions.durableJournalRequired.mockResolvedValue(true);
    mocks.conversionModel.findOne.mockResolvedValue(
      current({
        conversion_status: 'rejected',
        lifecycle_transition_version: 3,
        lifecycle_payload_hash: mocks.service.payloadHash(payload),
      }),
    );

    await expect(
      mocks.service.ingest(payload, { provider_transition_version: 3 }),
    ).resolves.toMatchObject({
      outcome: 'duplicate',
      high_water_version: 3,
    });

    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.transitionModel.create).not.toHaveBeenCalled();
    expect(mocks.outboxModel.create).not.toHaveBeenCalled();
    expect(mocks.analytics.capture).not.toHaveBeenCalled();
  });

  it('commits initial projection, immutable pending transition, and outbox together', async () => {
    const mocks = makeService();

    await expect(
      mocks.service.ingest(conversion(), {
        adapter: 'postback',
        provider_transition_version: 1,
        occurred_at: new Date('2026-07-17T02:00:00.000Z'),
      }),
    ).resolves.toMatchObject({
      outcome: 'applied',
      event_type: 'pending',
      transition_version: 1,
    });
    expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.revisionFence.freezeMatchingInSession).toHaveBeenCalledWith(
      new Date('2026-07-17T01:00:00.000Z'),
      expect.objectContaining({ kind: 'transaction-token' }),
    );
    expect(mocks.transitionModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          transition_id: 'conversion:involve:publisher-th:9001:transition:v1',
          event_type: 'pending',
          transition_version: 1,
        }),
      ],
      { session: mocks.session },
    );
    expect(mocks.outboxModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          source_type: 'affiliate_conversion',
          source_event_id: 'conversion:involve:publisher-th:9001:transition:v1',
          event_type: 'pending',
        }),
      ],
      { session: mocks.session },
    );
  });

  it('emits conversion_recorded exactly once for a brand-new conversion, with idempotent replay producing nothing further', async () => {
    const mocks = makeService();

    await mocks.service.ingest(conversion(), {
      adapter: 'postback',
      provider_transition_version: 1,
      occurred_at: new Date('2026-07-17T02:00:00.000Z'),
    });

    expect(mocks.analytics.capture).toHaveBeenCalledTimes(1);
    expect(mocks.analytics.capture).toHaveBeenCalledWith(
      'conversion_recorded',
      expect.objectContaining({ userId: '68bf99fed9667685c1637607' }),
      expect.objectContaining({
        status: 'pending',
        amount_band: expect.any(String),
        ingest_mode: 'live',
        occurred_at: '2026-07-17T01:00:00.000Z',
        conversion_id_hash: expect.any(String),
        insertId: expect.any(String),
      }),
    );
    expect(mocks.analytics.capture).not.toHaveBeenCalledWith(
      'conversion_status_changed',
      expect.anything(),
      expect.anything(),
    );

    // Replay 100x (same version + payload) — this reduces to `outcome: 'duplicate'`
    // upstream (already proven by other cases in this file), so
    // captureLifecycleAnalytics never runs again. One recorded event total.
    const capturesBeforeReplay = mocks.analytics.capture.mock.calls.length;
    mocks.conversionModel.findOne.mockResolvedValue(
      current({
        conversion_status: 'pending',
        lifecycle_transition_version: 1,
        lifecycle_payload_hash: mocks.service.payloadHash({
          ...conversion(),
          datetime_conversion: new Date('2026-07-17T01:00:00.000Z'),
        }),
      }),
    );
    for (let i = 0; i < 100; i++) {
      await mocks.service.ingest(conversion(), {
        adapter: 'postback',
        provider_transition_version: 1,
      });
    }
    expect(mocks.analytics.capture).toHaveBeenCalledTimes(capturesBeforeReplay);
  });

  it('emits conversion_status_changed (not conversion_recorded) for a pending > approved transition, tagged backfill for reconciliation', async () => {
    const mocks = makeService(
      current({
        conversion_status: 'pending',
        lifecycle_transition_version: 1,
      }),
    );

    await mocks.service.ingest(conversion({ conversion_status: 'approved' }), {
      adapter: 'reconciliation',
      provider_transition_version: 2,
      occurred_at: new Date('2026-07-18T00:00:00.000Z'),
    });

    expect(mocks.analytics.capture).toHaveBeenCalledWith(
      'conversion_status_changed',
      expect.objectContaining({ userId: '68bf99fed9667685c1637607' }),
      expect.objectContaining({
        from_status: 'pending',
        to_status: 'approved',
        amount_band: expect.any(String),
        ingest_mode: 'backfill',
        conversion_id_hash: expect.any(String),
        insertId: expect.any(String),
      }),
    );
    expect(mocks.analytics.capture).not.toHaveBeenCalledWith(
      'conversion_recorded',
      expect.anything(),
      expect.anything(),
    );
  });

  it('adopts a legacy Involve row by raw conversion id instead of inserting a duplicate projection', async () => {
    const legacy = {
      _id: conversionObjectId,
      ...conversion(),
      source: 'involve',
      provider_conversion_id: undefined,
      provider_account: undefined,
      lifecycle_transition_version: undefined,
    };
    const mocks = makeService();
    mocks.conversionModel.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(legacy);

    await expect(
      mocks.service.ingest(conversion(), { adapter: 'postback' }),
    ).resolves.toMatchObject({ outcome: 'applied', transition_version: 1 });
    expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: conversionObjectId,
        $or: expect.arrayContaining([
          { lifecycle_transition_version: { $exists: false } },
        ]),
      }),
      expect.anything(),
      expect.objectContaining({ upsert: false, session: mocks.session }),
    );
  });

  it('treats the exact current payload as a duplicate with no event', async () => {
    const payload = conversion({ conversion_status: 'approved' });
    const mocks = makeService(
      current({
        conversion_status: 'approved',
        lifecycle_transition_version: 2,
      }),
    );
    const hash = mocks.service.payloadHash(payload);
    mocks.conversionModel.findOne.mockResolvedValue(
      current({
        conversion_status: 'approved',
        lifecycle_transition_version: 2,
        lifecycle_payload_hash: hash,
      }),
    );

    await expect(
      mocks.service.ingest(payload, { provider_transition_version: 2 }),
    ).resolves.toMatchObject({ outcome: 'duplicate' });
    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.transitionModel.create).not.toHaveBeenCalled();
    expect(mocks.outboxModel.create).not.toHaveBeenCalled();
  });

  it('quarantines a receipt or catalogue policy change on the durable path', async () => {
    const mocks = makeService(
      current({
        ...manualAttribution,
        conversion_status: 'approved',
        lifecycle_transition_version: 1,
      }),
    );

    await expect(
      mocks.service.ingest(
        conversion({
          ...manualAttribution,
          catalog_offer_id: 116955730846112,
          conversion_status: 'approved',
        }),
        { provider_transition_version: 2 },
      ),
    ).resolves.toMatchObject({
      outcome: 'quarantined',
      high_water_version: 1,
    });

    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          reason: 'immutable_attribution_conflict',
        }),
      }),
      expect.objectContaining({ session: mocks.session }),
    );
  });

  it('preserves the stored manual policy when a status update omits the bundle', async () => {
    const mocks = makeService(
      current({
        ...manualAttribution,
        conversion_status: 'pending',
        lifecycle_transition_version: 1,
      }),
    );

    await expect(
      mocks.service.ingest(conversion({ conversion_status: 'approved' }), {
        provider_transition_version: 2,
        occurred_at: new Date('2026-07-17T02:00:00.000Z'),
      }),
    ).resolves.toMatchObject({ outcome: 'applied' });

    expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $set: expect.objectContaining(manualAttribution),
      }),
      expect.anything(),
    );
  });

  it('advances an explicit higher provider version even when its payload is unchanged', async () => {
    const payload = conversion({ conversion_status: 'approved' });
    const mocks = makeService();
    const hash = mocks.service.payloadHash(payload);
    mocks.conversionModel.findOne.mockResolvedValue(
      current({
        conversion_status: 'approved',
        lifecycle_transition_version: 1,
        lifecycle_payload_hash: hash,
      }),
    );

    await expect(
      mocks.service.ingest(payload, { provider_transition_version: 3 }),
    ).resolves.toMatchObject({
      outcome: 'applied',
      transition_version: 3,
      high_water_version: 3,
    });
    expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ lifecycle_transition_version: 1 }),
      expect.objectContaining({
        $set: expect.objectContaining({ lifecycle_transition_version: 3 }),
      }),
      expect.objectContaining({ session: mocks.session }),
    );
  });

  it('rejects a delayed changed version below an unchanged explicit high-water mark', async () => {
    const accepted = conversion({ conversion_status: 'approved' });
    const mocks = makeService();
    mocks.conversionModel.findOne.mockResolvedValue(
      current({
        conversion_status: 'approved',
        lifecycle_transition_version: 3,
        lifecycle_payload_hash: mocks.service.payloadHash(accepted),
      }),
    );

    await expect(
      mocks.service.ingest(conversion({ conversion_status: 'rejected' }), {
        provider_transition_version: 2,
      }),
    ).resolves.toMatchObject({ outcome: 'stale', high_water_version: 3 });
    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('quarantines a changed payload that reuses the current provider version', async () => {
    const mocks = makeService(
      current({
        conversion_status: 'approved',
        lifecycle_transition_version: 3,
      }),
    );

    await expect(
      mocks.service.ingest(conversion({ conversion_status: 'rejected' }), {
        provider_transition_version: 3,
      }),
    ).resolves.toMatchObject({
      outcome: 'quarantined',
      high_water_version: 3,
    });
    expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          reason: 'provider_version_payload_conflict',
        }),
      }),
      expect.objectContaining({ session: mocks.session }),
    );
    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('ignores a stale out-of-order version and preserves the high-water projection', async () => {
    const mocks = makeService(
      current({
        conversion_status: 'rejected',
        lifecycle_transition_version: 3,
      }),
    );

    await expect(
      mocks.service.ingest(conversion({ conversion_status: 'approved' }), {
        provider_transition_version: 2,
      }),
    ).resolves.toMatchObject({ outcome: 'stale', high_water_version: 3 });
    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.outboxModel.create).not.toHaveBeenCalled();
  });

  it('quarantines status-order ambiguity instead of guessing or mutating', async () => {
    const mocks = makeService(current());

    await expect(
      mocks.service.ingest(conversion({ conversion_status: 'approved' }), {
        adapter: 'postback',
      }),
    ).resolves.toMatchObject({ outcome: 'quarantined' });
    expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ ambiguity_key: expect.any(String) }),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          reason: 'provider_order_ambiguous',
        }),
      }),
      expect.objectContaining({ upsert: true, session: mocks.session }),
    );
    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.outboxModel.create).not.toHaveBeenCalled();
  });

  it('preserves the first immutable purchase time when a later status payload omits it', async () => {
    const purchaseTime = new Date('2026-07-17T01:00:00.000Z');
    const mocks = makeService(
      current({
        datetime_conversion: purchaseTime,
        conversion_status: 'pending',
        lifecycle_transition_version: 1,
      }),
    );

    await expect(
      mocks.service.ingest(
        conversion({
          datetime_conversion: undefined,
          conversion_status: 'approved',
        }),
        { provider_transition_version: 2 },
      ),
    ).resolves.toMatchObject({ outcome: 'applied', event_type: 'approved' });
    expect(mocks.transitionModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          current: expect.objectContaining({
            datetime_conversion: purchaseTime,
          }),
        }),
      ],
      { session: mocks.session },
    );
  });

  it('quarantines an attempted purchase-time change before projection or outbox', async () => {
    const mocks = makeService(
      current({
        datetime_conversion: new Date('2026-07-17T01:00:00.000Z'),
        lifecycle_transition_version: 1,
      }),
    );

    await expect(
      mocks.service.ingest(
        conversion({
          datetime_conversion: new Date('2026-08-17T01:00:00.000Z'),
          conversion_status: 'approved',
        }),
        { provider_transition_version: 2 },
      ),
    ).resolves.toMatchObject({ outcome: 'quarantined' });
    expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          reason: 'immutable_datetime_conversion_conflict',
        }),
      }),
      expect.objectContaining({ session: mocks.session }),
    );
    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.outboxModel.create).not.toHaveBeenCalled();
  });

  it('quarantines an initial conversion without immutable purchase time instead of using epoch zero', async () => {
    const mocks = makeService();
    await expect(
      mocks.service.ingest(conversion({ datetime_conversion: undefined }), {
        provider_transition_version: 1,
      }),
    ).resolves.toMatchObject({ outcome: 'quarantined' });
    expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          reason: 'missing_immutable_datetime_conversion',
        }),
      }),
      expect.anything(),
    );
    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('aborts before transition/outbox when the projection CAS loses a race', async () => {
    const mocks = makeService(
      current({
        conversion_status: 'pending',
        lifecycle_transition_version: 1,
      }),
    );
    mocks.conversionModel.findOneAndUpdate.mockResolvedValue(null);

    await expect(
      mocks.service.ingest(conversion({ conversion_status: 'approved' }), {
        provider_transition_version: 2,
      }),
    ).rejects.toThrow('projection CAS');
    expect(mocks.transitionModel.create).not.toHaveBeenCalled();
    expect(mocks.outboxModel.create).not.toHaveBeenCalled();
  });

  it.each([
    ['approved', 'pending', 'approved', 2],
    ['reversed', 'approved', 'rejected', 3],
    ['requalified', 'rejected', 'approved', 4],
  ])(
    'emits distinct %s transition identity',
    async (eventType, fromStatus, toStatus, version) => {
      const mocks = makeService(
        current({
          conversion_status: fromStatus,
          lifecycle_transition_version: version - 1,
        }),
      );

      await expect(
        mocks.service.ingest(conversion({ conversion_status: toStatus }), {
          provider_transition_version: version,
        }),
      ).resolves.toMatchObject({
        event_type: eventType,
        source_event_id: `conversion:involve:publisher-th:9001:transition:v${version}`,
      });
    },
  );

  it('emits a correction when an approved amount changes at a newer version', async () => {
    const mocks = makeService(
      current({
        conversion_status: 'approved',
        lifecycle_transition_version: 5,
        sale_amount: 100,
      }),
    );

    await expect(
      mocks.service.ingest(
        conversion({ conversion_status: 'approved', sale_amount: 125 }),
        { provider_transition_version: 6 },
      ),
    ).resolves.toMatchObject({ event_type: 'correction' });
    expect(mocks.transitionModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          previous: expect.objectContaining({ sale_amount: 100 }),
          current: expect.objectContaining({ sale_amount: 125 }),
        }),
      ],
      { session: mocks.session },
    );
  });

  it('stores a synthetic quest conversion without emitting a quest event', async () => {
    const mocks = makeService();

    await expect(
      mocks.service.ingest(
        conversion({
          quest_synthetic_reward: true,
          conversion_status: 'approved',
        }),
        { provider_transition_version: 1 },
      ),
    ).resolves.toMatchObject({ outcome: 'excluded_synthetic' });
    expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.outboxModel.create).not.toHaveBeenCalled();
  });

  /**
   * #3107 — statuses only move forward. Production writes through the
   * pre-task-v2 (legacy) path, which saved whichever notice arrived last: a
   * late or repeated "pending" after "approved" moved the order back to
   * Pending and pulled the money out of Available until the next re-read.
   */
  describe('#3107 statuses only move forward', () => {
    function legacyService(storedStatus: string) {
      const mocks = makeService(
        current({
          conversion_status: storedStatus,
          lifecycle_transition_version: undefined,
        }),
      );
      mocks.transactions.durableJournalRequired.mockResolvedValue(false);
      return mocks;
    }

    function ignoredNoticeRecord(mocks: ReturnType<typeof makeService>) {
      const call = mocks.quarantineModel.updateOne.mock.calls.find(
        ([, update]) =>
          (update as { $setOnInsert?: { reason?: string } }).$setOnInsert
            ?.reason === 'status_regression_ignored',
      );
      return call as
        | [
            { ambiguity_key: string },
            { $setOnInsert: Record<string, unknown> },
            Record<string, unknown>,
          ]
        | undefined;
    }

    it.each([
      ['approved', 'pending'],
      ['paid', 'pending'],
      ['rejected', 'pending'],
      ['reversed', 'processing'],
    ])(
      'ignores a %s -> %s notice on the legacy path and records it',
      async (storedStatus, incomingStatus) => {
        const mocks = legacyService(storedStatus);

        await expect(
          mocks.service.ingest(
            conversion({ conversion_status: incomingStatus, payout: 9 }),
            { adapter: 'postback', authoritative: false },
          ),
        ).resolves.toMatchObject({
          outcome: 'ignored_regression',
          from_status: storedStatus,
          to_status: incomingStatus,
          ignore_reason: 'status_regression_ignored',
        });
        // Nothing about the conversion is rewritten: not the status, not the
        // amount the late notice carried.
        expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(mocks.orderClaims.updateOne).not.toHaveBeenCalled();
        const record = ignoredNoticeRecord(mocks);
        expect(record).toBeDefined();
        expect(record![1].$setOnInsert).toMatchObject({
          source: 'involve',
          provider_conversion_id: '9001',
          reason: 'status_regression_ignored',
          status: 'dismissed',
          payload: {
            from_status: storedStatus,
            to_status: incomingStatus,
            adapter: 'postback',
            conversion_id: 9001,
          },
        });
        expect(record![2]).toEqual({ upsert: true });
      },
    );

    it('ignores a held (quarantined) notice over an approved row', async () => {
      const mocks = legacyService('approved');

      await expect(
        mocks.service.ingest(
          conversion({
            conversion_status: 'quarantined',
            flagged: true,
            flag_reason: 'predates_mint',
            raw: { original_conversion_status: 'approved' },
          }),
          { adapter: 'postback', authoritative: false },
        ),
      ).resolves.toMatchObject({
        outcome: 'ignored_regression',
        from_status: 'approved',
        to_status: 'quarantined',
      });
      expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('records a repeated ignored notice once (same key, insert-only)', async () => {
      const first = legacyService('approved');
      const second = legacyService('approved');

      await first.service.ingest(conversion({ conversion_status: 'pending' }));
      await second.service.ingest(conversion({ conversion_status: 'pending' }));

      const a = ignoredNoticeRecord(first);
      const b = ignoredNoticeRecord(second);
      expect(a![0].ambiguity_key).toEqual(b![0].ambiguity_key);
      expect(Object.keys(a![1])).toEqual(['$setOnInsert']);
    });

    it('still lets a legacy notice move Pending forward and a settled row to Rejected', async () => {
      const forward = legacyService('pending');
      await expect(
        forward.service.ingest(conversion({ conversion_status: 'approved' })),
      ).resolves.toEqual({ outcome: 'legacy_applied' });

      const reversed = legacyService('approved');
      await expect(
        reversed.service.ingest(conversion({ conversion_status: 'rejected' })),
      ).resolves.toEqual({ outcome: 'legacy_applied' });
      expect(ignoredNoticeRecord(forward)).toBeUndefined();
      expect(ignoredNoticeRecord(reversed)).toBeUndefined();
    });

    it('leaves operator writes to their own guards', async () => {
      const mocks = legacyService('approved');

      await expect(
        mocks.service.ingest(conversion({ conversion_status: 'pending' }), {
          adapter: 'admin',
          authoritative: true,
        }),
      ).resolves.toEqual({ outcome: 'legacy_applied' });
      expect(ignoredNoticeRecord(mocks)).toBeUndefined();
    });

    /**
     * A partner notice carries no provider update time, so on the legacy path
     * a stale "approved" redelivered after a newer "rejected" looked exactly
     * like a re-approval and won by arriving last, putting the order back into
     * the withdrawable balance. Only an authoritative source may re-approve.
     */
    describe('a rejected row is re-approved only by an authoritative source', () => {
      function writtenStatus(mocks: ReturnType<typeof makeService>) {
        const [, update] = mocks.conversionModel.findOneAndUpdate.mock
          .calls[0] as [unknown, { $set: { conversion_status?: string } }];
        return update.$set.conversion_status;
      }

      it.each([
        ['rejected', 'approved'],
        ['reversed', 'approved'],
        ['cancelled', 'approved'],
        ['declined', 'approved'],
        ['rejected', 'paid'],
      ])(
        'ignores a postback moving a %s row to %s on the legacy path and records it',
        async (storedStatus, incomingStatus) => {
          const mocks = legacyService(storedStatus);

          await expect(
            mocks.service.ingest(
              conversion({ conversion_status: incomingStatus, payout: 9 }),
              { adapter: 'postback', authoritative: false },
            ),
          ).resolves.toMatchObject({
            outcome: 'ignored_regression',
            from_status: storedStatus,
            to_status: 'approved',
            ignore_reason: 'status_regression_ignored',
          });
          expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
          expect(mocks.orderClaims.updateOne).not.toHaveBeenCalled();
          const record = ignoredNoticeRecord(mocks);
          expect(record).toBeDefined();
          expect(record![1].$setOnInsert).toMatchObject({
            source: 'involve',
            provider_conversion_id: '9001',
            reason: 'status_regression_ignored',
            status: 'dismissed',
            payload: {
              from_status: storedStatus,
              to_status: 'approved',
              adapter: 'postback',
              conversion_id: 9001,
            },
          });
        },
      );

      it('treats a notice not marked authoritative as a postback', async () => {
        const mocks = legacyService('rejected');

        await expect(
          mocks.service.ingest(conversion({ conversion_status: 'approved' })),
        ).resolves.toMatchObject({ outcome: 'ignored_regression' });
        expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it.each([
        ['authoritative_pull' as const],
        ['reconciliation' as const],
        ['admin' as const],
      ])(
        'lets an authoritative %s write re-approve a rejected row',
        async (adapter) => {
          const mocks = legacyService('rejected');

          await expect(
            mocks.service.ingest(
              conversion({ conversion_status: 'approved' }),
              { adapter, authoritative: true },
            ),
          ).resolves.toEqual({ outcome: 'legacy_applied' });
          expect(writtenStatus(mocks)).toBe('approved');
          expect(ignoredNoticeRecord(mocks)).toBeUndefined();
        },
      );

      it.each([['approved'], ['paid']])(
        'still lets a postback move a %s row to rejected',
        async (storedStatus) => {
          const mocks = legacyService(storedStatus);

          await expect(
            mocks.service.ingest(
              conversion({ conversion_status: 'rejected' }),
              { adapter: 'postback', authoritative: false },
            ),
          ).resolves.toEqual({ outcome: 'legacy_applied' });
          expect(writtenStatus(mocks)).toBe('rejected');
          expect(ignoredNoticeRecord(mocks)).toBeUndefined();
        },
      );

      it('still lets a postback approve a pending row and repeat a rejection', async () => {
        const pending = legacyService('pending');
        await expect(
          pending.service.ingest(
            conversion({ conversion_status: 'approved' }),
            { adapter: 'postback', authoritative: false },
          ),
        ).resolves.toEqual({ outcome: 'legacy_applied' });
        expect(writtenStatus(pending)).toBe('approved');

        const repeated = legacyService('rejected');
        await expect(
          repeated.service.ingest(
            conversion({ conversion_status: 'rejected' }),
            { adapter: 'postback', authoritative: false },
          ),
        ).resolves.toEqual({ outcome: 'duplicate' });
        expect(ignoredNoticeRecord(pending)).toBeUndefined();
        expect(ignoredNoticeRecord(repeated)).toBeUndefined();
      });
    });

    it('ignores a newer pending notice after approved on the durable path', async () => {
      const mocks = makeService(
        current({
          conversion_status: 'approved',
          lifecycle_transition_version: 2,
        }),
      );

      await expect(
        mocks.service.ingest(conversion({ conversion_status: 'pending' }), {
          adapter: 'postback',
          provider_transition_version: 3,
        }),
      ).resolves.toMatchObject({
        outcome: 'ignored_regression',
        from_status: 'approved',
        to_status: 'pending',
        high_water_version: 2,
      });
      expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.transitionModel.create).not.toHaveBeenCalled();
      expect(mocks.outboxModel.create).not.toHaveBeenCalled();
      expect(mocks.orderClaims.updateOne).not.toHaveBeenCalled();
      const record = ignoredNoticeRecord(mocks);
      expect(record![1].$setOnInsert).toMatchObject({
        observed_high_water_version: 2,
        status: 'dismissed',
      });
      expect(record![2]).toEqual({ upsert: true, session: mocks.session });
    });

    it('ignores an authoritative re-read that would move a paid row back to pending', async () => {
      const mocks = makeService(
        current({ conversion_status: 'paid', lifecycle_transition_version: 4 }),
      );

      await expect(
        mocks.service.ingest(conversion({ conversion_status: 'pending' }), {
          adapter: 'authoritative_pull',
          authoritative: true,
        }),
      ).resolves.toMatchObject({
        outcome: 'ignored_regression',
        from_status: 'paid',
        to_status: 'pending',
      });
      expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.outboxModel.create).not.toHaveBeenCalled();
    });
  });

  /**
   * #3093 — 715 Shopee TH approvals and 7 Trip.com bookings stayed Pending
   * because the fence read the product name / booking type as the order
   * number. These go through `ingest` with a claim store that behaves like the
   * real `_id`-keyed collection, so a shared claim really does block the
   * second writer. Each network is checked in both directions: different
   * orders are paid, and a true repeat of one order is still refused.
   */
  describe('#3093 merchant-order identity', () => {
    function useClaimStore(mocks: ReturnType<typeof makeService>) {
      const store = new Map<string, Record<string, unknown>>();
      mocks.orderClaims.updateOne.mockImplementation(
        (
          filter: Record<string, unknown>,
          update: { $setOnInsert: Record<string, unknown> },
        ) => {
          const id = String(filter._id);
          if (!store.has(id)) store.set(id, { ...update.$setOnInsert });
          return Promise.resolve({ upsertedCount: 1 });
        },
      );
      mocks.orderClaims.findOne.mockImplementation(
        (filter: Record<string, unknown>) =>
          Promise.resolve(store.get(String(filter._id)) ?? null),
      );
      return store;
    }

    function shopeeApproval(overrides: Record<string, unknown> = {}) {
      return conversion({
        offer_name: 'Shopee TH - CPS',
        merchant_id: 5031,
        provider_account: 'publisher-th',
        provider_conversion_id: '742855124',
        adv_sub1: '11100001 | 260224GR68U4U3',
        adv_sub2: 'Popular phone case',
        conversion_status: 'approved',
        ...overrides,
      });
    }

    function lotusApproval(overrides: Record<string, unknown> = {}) {
      return conversion({
        offer_name: "Lotus's TH - CPS",
        merchant_id: 103606,
        provider_account: 'publisher-th',
        provider_conversion_id: '880000001',
        conversion_id: 880000001,
        adv_sub1: 'LTTH0000000001',
        adv_sub2: '123a45b67c890d123456ef7g8901h2',
        adv_sub3: '12345678',
        conversion_status: 'approved',
        ...overrides,
      });
    }

    function tripApproval(overrides: Record<string, unknown> = {}) {
      return conversion({
        offer_name: 'Trip.com - CPS',
        merchant_id: 103949,
        provider_account: 'publisher-th',
        provider_conversion_id: '782778421',
        adv_sub1: '1128471234567',
        adv_sub2: 'FlightInternate',
        conversion_status: 'approved',
        ...overrides,
      });
    }

    it('pays two Shopee customers who bought the same product', async () => {
      const mocks = makeService();
      useClaimStore(mocks);

      await expect(
        mocks.service.ingest(shopeeApproval()),
      ).resolves.toMatchObject({ outcome: 'applied' });
      await expect(
        mocks.service.ingest(
          shopeeApproval({
            conversion_id: 9002,
            provider_conversion_id: '755367943',
            adv_sub1: '11100002 | 260301KX11B2C9',
          }),
        ),
      ).resolves.toMatchObject({ outcome: 'applied' });

      expect(mocks.quarantineModel.updateOne).not.toHaveBeenCalled();
      expect(mocks.opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    it('pays two Shopee lines of the same product in one order', async () => {
      const mocks = makeService();
      useClaimStore(mocks);

      await expect(
        mocks.service.ingest(shopeeApproval()),
      ).resolves.toMatchObject({ outcome: 'applied' });
      await expect(
        mocks.service.ingest(
          shopeeApproval({
            conversion_id: 9002,
            provider_conversion_id: '742855125',
          }),
        ),
      ).resolves.toMatchObject({ outcome: 'applied' });

      expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
      expect(mocks.opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    it('refuses the same Shopee order line arriving under a second provider identity', async () => {
      const mocks = makeService();
      useClaimStore(mocks);

      await expect(
        mocks.service.ingest(shopeeApproval()),
      ).resolves.toMatchObject({ outcome: 'applied' });
      await expect(
        mocks.service.ingest(shopeeApproval({ provider_account: 'default' })),
      ).resolves.toMatchObject({ outcome: 'quarantined' });

      // Only the first identity's row was ever projected.
      expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $setOnInsert: expect.objectContaining({
            reason: 'merchant_order_identity_conflict',
            provider_account: 'default',
          }),
        }),
        expect.objectContaining({ session: mocks.session, upsert: true }),
      );
      expect(mocks.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(mocks.opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.conversion.merchant_order_identity_conflict',
        occurrenceId: expect.stringMatching(
          /^merchant-order-conflict:\d{4}-\d{2}-\d{2}:5031$/,
        ),
        vars: expect.objectContaining({
          shop: 'Shopee TH - CPS',
          reference: '742855124',
          occurredAt: expect.any(String),
        }),
      });
      // PDPA: no order number, product name or member in the alert.
      const alert = JSON.stringify(mocks.opsAlerts.dispatch.mock.calls[0][0]);
      expect(alert).not.toContain('260224GR68U4U3');
      expect(alert).not.toContain('Popular phone case');
      expect(alert).not.toContain('68bf99fed9667685c1637607');
    });

    it("pays two Lotus's TH lines of one order", async () => {
      const mocks = makeService();
      useClaimStore(mocks);

      await expect(
        mocks.service.ingest(lotusApproval()),
      ).resolves.toMatchObject({ outcome: 'applied' });
      await expect(
        mocks.service.ingest(
          lotusApproval({
            conversion_id: 880000002,
            provider_conversion_id: '880000002',
            adv_sub3: '23456789',
          }),
        ),
      ).resolves.toMatchObject({ outcome: 'applied' });

      expect(mocks.quarantineModel.updateOne).not.toHaveBeenCalled();
      expect(mocks.opsAlerts.dispatch).not.toHaveBeenCalled();
      expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    });

    /**
     * #4952 — nothing sends a numeric product id today, but the task-v2
     * durable path must key it the same way as the string form so a future
     * partner payload cannot open a second claim for the same line.
     */
    it("on the task-v2 path, a numeric Lotus's product id keys the same line as its string form", async () => {
      const mocks = makeService();
      useClaimStore(mocks);
      // Default makeService keeps the durable journal required (task-v2 path).
      mocks.transactions.durableJournalRequired.mockResolvedValue(true);

      await expect(
        mocks.service.ingest(lotusApproval({ adv_sub3: 12345678 })),
      ).resolves.toMatchObject({ outcome: 'applied' });
      await expect(
        mocks.service.ingest(
          lotusApproval({
            conversion_id: 880000003,
            provider_conversion_id: '880000003',
            adv_sub3: '12345678',
          }),
        ),
      ).resolves.toMatchObject({ outcome: 'quarantined' });

      expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $setOnInsert: expect.objectContaining({
            reason: 'merchant_order_identity_conflict',
          }),
        }),
        expect.anything(),
      );
      expect(mocks.transactions.durableJournalRequired).toHaveBeenCalled();
    });

    it("refuses the same Lotus's TH order line arriving under a second provider identity", async () => {
      const mocks = makeService();
      useClaimStore(mocks);

      await expect(
        mocks.service.ingest(lotusApproval()),
      ).resolves.toMatchObject({ outcome: 'applied' });
      await expect(
        mocks.service.ingest(lotusApproval({ provider_account: 'default' })),
      ).resolves.toMatchObject({ outcome: 'quarantined' });

      expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $setOnInsert: expect.objectContaining({
            reason: 'merchant_order_identity_conflict',
            provider_account: 'default',
          }),
        }),
        expect.objectContaining({ session: mocks.session, upsert: true }),
      );
      expect(mocks.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(mocks.opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.conversion.merchant_order_identity_conflict',
        occurrenceId: expect.stringMatching(
          /^merchant-order-conflict:\d{4}-\d{2}-\d{2}:103606$/,
        ),
        vars: expect.objectContaining({
          shop: "Lotus's TH - CPS",
          reference: '880000001',
          occurredAt: expect.any(String),
        }),
      });
      // PDPA: no order number, product code or member in the alert.
      const alert = JSON.stringify(mocks.opsAlerts.dispatch.mock.calls[0][0]);
      expect(alert).not.toContain('123a45b67c890d123456ef7g8901h2');
      expect(alert).not.toContain('12345678');
      expect(alert).not.toContain('68bf99fed9667685c1637607');
    });

    it("pays two Lotus's TH lines of one order with different products on the legacy path", async () => {
      const mocks = makeService();
      useClaimStore(mocks);
      mocks.transactions.durableJournalRequired.mockResolvedValue(false);

      await expect(
        mocks.service.ingest(lotusApproval()),
      ).resolves.toMatchObject({ outcome: 'legacy_applied' });
      await expect(
        mocks.service.ingest(
          lotusApproval({
            conversion_id: 880000002,
            provider_conversion_id: '880000002',
            adv_sub3: '23456789',
          }),
        ),
      ).resolves.toMatchObject({ outcome: 'legacy_applied' });

      expect(mocks.quarantineModel.updateOne).not.toHaveBeenCalled();
      expect(mocks.opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    it("refuses a re-issue of a Lotus's TH line under a new conversion id on the legacy path", async () => {
      const mocks = makeService();
      useClaimStore(mocks);
      mocks.transactions.durableJournalRequired.mockResolvedValue(false);

      await expect(
        mocks.service.ingest(lotusApproval()),
      ).resolves.toMatchObject({ outcome: 'legacy_applied' });
      await expect(
        mocks.service.ingest(
          lotusApproval({
            conversion_id: 880000003,
            provider_conversion_id: '880000003',
          }),
        ),
      ).resolves.toMatchObject({ outcome: 'quarantined' });

      expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $setOnInsert: expect.objectContaining({
            reason: 'merchant_order_identity_conflict',
          }),
        }),
        expect.anything(),
      );
    });

    it("refuses a Lotus's TH line when an admin entered the same order by hand", async () => {
      const mocks = makeService();
      useClaimStore(mocks);
      // Answers only the manual-row lookup of the line-item programmes. The
      // legacy `$exists` lookup must get null, or it fails for another reason.
      mocks.conversionModel.findOne.mockImplementation(
        (filter: Record<string, unknown>) =>
          Promise.resolve(
            (filter.provider_conversion_id as { $regex?: string } | undefined)
              ?.$regex === '^admin-order:'
              ? {
                  provider_conversion_id: 'admin-order:abc',
                  provider_account: 'default',
                  source: 'involve',
                  conversion_id: -1,
                  merchant_id: 103606,
                  adv_sub2: '123a45b67c890d123456ef7g8901h2',
                }
              : null,
          ),
      );

      await expect(
        mocks.service.ingest(lotusApproval()),
      ).resolves.toMatchObject({ outcome: 'quarantined' });

      expect(mocks.orderClaims.updateOne).not.toHaveBeenCalled();
      expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    });

    it('pays two Trip.com bookings of the same type', async () => {
      const mocks = makeService();
      useClaimStore(mocks);

      await expect(mocks.service.ingest(tripApproval())).resolves.toMatchObject(
        { outcome: 'applied' },
      );
      await expect(
        mocks.service.ingest(
          tripApproval({
            conversion_id: 9002,
            provider_conversion_id: '782778422',
            adv_sub1: '1128479876543',
          }),
        ),
      ).resolves.toMatchObject({ outcome: 'applied' });

      expect(mocks.quarantineModel.updateOne).not.toHaveBeenCalled();
      expect(mocks.opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    it('refuses a second Trip.com conversion for a booking another identity already claimed', async () => {
      const mocks = makeService();
      useClaimStore(mocks);

      await expect(mocks.service.ingest(tripApproval())).resolves.toMatchObject(
        { outcome: 'applied' },
      );
      await expect(
        mocks.service.ingest(
          tripApproval({
            conversion_id: 9002,
            provider_conversion_id: '782778499',
            adv_sub2: 'HotelInternate',
          }),
        ),
      ).resolves.toMatchObject({ outcome: 'quarantined' });

      expect(mocks.conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(mocks.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    });

    it('refuses a Trip.com booking that a pre-claim manual row holds in another adv_sub field', async () => {
      const mocks = makeService();
      useClaimStore(mocks);
      const manual = current({
        offer_name: 'Trip.com - CPS',
        merchant_id: 103949,
        provider_account: 'default',
        provider_conversion_id: 'admin-order:def',
        adv_sub2: '1128471234567',
      });
      mocks.conversionModel.findOne.mockImplementation(
        (filter: { $or?: Record<string, unknown>[] }) =>
          Promise.resolve(
            filter.$or?.some((clause) => 'adv_sub1' in clause) ? manual : null,
          ),
      );

      await expect(mocks.service.ingest(tripApproval())).resolves.toMatchObject(
        { outcome: 'quarantined' },
      );

      expect(mocks.orderClaims.updateOne).not.toHaveBeenCalled();
      expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    });

    it('alerts only after the transaction that parked the approval has committed', async () => {
      const mocks = makeService();
      let committed = false;
      mocks.session.withTransaction.mockImplementation(
        async (operation: () => Promise<void>) => {
          await operation();
          committed = true;
        },
      );
      let committedWhenAlerted: boolean | undefined;
      mocks.opsAlerts.dispatch.mockImplementation(() => {
        committedWhenAlerted = committed;
        return Promise.resolve({ status: 'sent' });
      });
      mocks.orderClaims.findOne.mockResolvedValue({
        canonical_identity: 'involve:other-account:other-conversion',
      });

      await expect(mocks.service.ingest(tripApproval())).resolves.toMatchObject(
        { outcome: 'quarantined' },
      );

      expect(committedWhenAlerted).toBe(true);
    });

    it('logs and alerts a parked approval on the pre-journal (legacy) path, once per shop per day', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const mocks = makeService();
        mocks.transactions.durableJournalRequired.mockResolvedValue(false);
        mocks.orderClaims.findOne.mockResolvedValue({
          canonical_identity: 'involve:other-account:other-conversion',
        });

        for (const id of ['782778421', '782778422']) {
          await expect(
            mocks.service.ingest(
              tripApproval({
                conversion_id: Number(id),
                provider_conversion_id: id,
              }),
            ),
          ).resolves.toMatchObject({ outcome: 'quarantined' });
        }

        expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({
            $setOnInsert: expect.objectContaining({
              reason: 'merchant_order_identity_conflict',
            }),
          }),
          { upsert: true },
        );
        // Every conflict is logged with the ids an operator searches by...
        const lines = warn.mock.calls.map((call) => String(call[0]));
        expect(
          lines.filter((line) =>
            line.startsWith('merchant_order_identity_conflict '),
          ),
        ).toEqual([
          expect.stringContaining('provider_conversion_id=782778421'),
          expect.stringContaining('provider_conversion_id=782778422'),
        ]);
        expect(lines.join('\n')).not.toContain('1128471234567');
        // ...but one shop's conflicts on one Bangkok day share one email.
        const occurrences = mocks.opsAlerts.dispatch.mock.calls.map(
          (call) => (call[0] as { occurrenceId: string }).occurrenceId,
        );
        expect(occurrences).toHaveLength(2);
        expect(new Set(occurrences).size).toBe(1);
      } finally {
        warn.mockRestore();
      }
    });
  });
});
