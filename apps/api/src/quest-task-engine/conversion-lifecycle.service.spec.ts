import { ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';

import { QuestConversionLifecycleService } from './conversion-lifecycle.service';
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
      conversionModel as never,
      transitionModel as never,
      quarantineModel as never,
      outboxModel as never,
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
    expect(mocks.opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.conversion.merchant_order_identity_conflict',
        occurrenceId: expect.stringMatching(/^merchant-order-conflict:/),
      }),
    );
  });

  it('#3093 > allows two Shopee line items on one order to both approve', async () => {
    const mocks = makeService();
    // First ingest claims; then simulate owner read returning same identity
    // for the second line's distinct claim id via the default findOne mock.

    await expect(
      mocks.service.ingest(
        conversion({
          offer_name: 'Shopee TH - CPS',
          provider_account: 'publisher-th',
          provider_conversion_id: '111',
          adv_sub1: '99 | 260224gr68u4u3',
          adv_sub2: 'Wireless earbuds',
          conversion_status: 'approved',
        }),
      ),
    ).resolves.toMatchObject({ outcome: 'applied' });

    await expect(
      mocks.service.ingest(
        conversion({
          offer_name: 'Shopee TH - CPS',
          conversion_id: 9002,
          provider_account: 'publisher-th',
          provider_conversion_id: '222',
          adv_sub1: '99 | 260224gr68u4u3',
          adv_sub2: 'Wireless earbuds',
          conversion_status: 'approved',
        }),
      ),
    ).resolves.toMatchObject({ outcome: 'applied' });

    expect(mocks.orderClaims.updateOne).toHaveBeenCalledTimes(2);
    const claimIds = mocks.orderClaims.updateOne.mock.calls.map(
      (call) => (call[0] as { _id: string })._id,
    );
    expect(claimIds[0]).not.toBe(claimIds[1]);
    expect(mocks.opsAlerts.dispatch).not.toHaveBeenCalled();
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

  it('includes manual policy fields in the lifecycle payload hash', () => {
    const mocks = makeService();
    expect(mocks.service.payloadHash(conversion(manualAttribution))).not.toBe(
      mocks.service.payloadHash(
        conversion({ ...manualAttribution, catalog_max_cap: 251 }),
      ),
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
      mocks.session,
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
    // Same member-ladder rung (both Pending) so #3107 forward-only does not
    // fire first — this pins the version high-water fence alone.
    const mocks = makeService(
      current({
        conversion_status: 'approved',
        lifecycle_transition_version: 3,
      }),
    );

    await expect(
      mocks.service.ingest(
        conversion({ conversion_status: 'approved', sale_amount: 50 }),
        {
          provider_transition_version: 2,
        },
      ),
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
    ['paid', 'approved', 'paid', 4],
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

  it('ignores a late pending notice after paid on the legacy path (#3107)', async () => {
    const mocks = makeService(
      current({
        conversion_status: 'paid',
        lifecycle_transition_version: undefined,
      }),
    );
    mocks.transactions.durableJournalRequired.mockResolvedValue(false);

    await expect(
      mocks.service.ingest(conversion({ conversion_status: 'pending' })),
    ).resolves.toMatchObject({
      outcome: 'ignored_regression',
      from_status: 'paid',
      to_status: 'pending',
      ignore_reason: 'status_regression_ignored',
    });
    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          reason: 'status_regression_ignored',
        }),
      }),
      expect.anything(),
    );
  });

  it('ignores Confirmed → Rejected on the v2 path (reversals are their own line)', async () => {
    const mocks = makeService(
      current({
        conversion_status: 'paid',
        lifecycle_transition_version: 2,
      }),
    );

    await expect(
      mocks.service.ingest(conversion({ conversion_status: 'rejected' }), {
        provider_transition_version: 3,
      }),
    ).resolves.toMatchObject({
      outcome: 'ignored_regression',
      ignore_reason: 'status_regression_ignored',
    });
    expect(mocks.conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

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
});
