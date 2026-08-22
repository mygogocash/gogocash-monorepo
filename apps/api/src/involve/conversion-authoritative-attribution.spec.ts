import { Types } from 'mongoose';

import { ConversionIngestService } from './conversion-ingest.service';

describe('ConversionIngestService authoritative pull attribution', () => {
  const userId = '68bf99fed9667685c1637607';

  function build(
    receiptExists: boolean,
    activation: Record<string, unknown> | null = null,
  ) {
    const persisted: Record<string, unknown>[] = [];
    const conversionModel = {
      findOneAndUpdate: jest.fn(
        (_filter: unknown, payload: Record<string, unknown>) => {
          persisted.push(payload);
          return Promise.resolve(payload);
        },
      ),
    };
    const offerModel = {
      findOne: jest.fn(() => ({
        select: () => ({ lean: () => Promise.resolve(null) }),
      })),
    };
    const deeplinkModel = {
      exists: jest
        .fn()
        .mockResolvedValue(receiptExists ? { _id: 'receipt' } : null),
    };
    const activationEventModel = {
      findOne: jest.fn(() => ({ lean: () => Promise.resolve(activation) })),
    };
    // #1890 — the market lookup. This suite is about attribution receipts, not
    // market filing, so the owner is deliberately unresolvable: no `market` is
    // stamped and every persisted-row expectation below stays as it was.
    const userModel = {
      findById: jest.fn(() => ({
        lean: () => ({ exec: () => Promise.resolve(null) }),
      })),
    };
    // #1874 — the attributed-quarantine monitoring signal fires from this
    // shared receipt path too (network pulls and postbacks), not just the
    // Involve postback controller.
    const opsAlerts = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };
    return {
      deeplinkModel,
      offerModel,
      persisted,
      opsAlerts,
      service: new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        deeplinkModel as never,
        userModel as never,
        undefined,
        undefined,
        undefined,
        activationEventModel as never,
        undefined,
        opsAlerts as never,
      ),
    };
  }

  it('accepts an Optimise pull only when the same user/source/offer receipt exists', async () => {
    const { service, deeplinkModel, persisted } = build(true);

    await service.upsertFromAuthoritativePull(
      {
        conversion_id: 501,
        conversion_status: 'approved',
        offer_id: 42,
        merchant_id: 7,
        offer_name: 'Tracked Shop',
        datetime_conversion: new Date('2026-08-03T00:00:00.000Z'),
        currency: 'THB',
        sale_amount: 100,
        payout: 5,
        aff_sub1: `user_id:${userId}`,
        source: 'optimise',
      },
      'optimise',
    );

    expect(deeplinkModel.exists).toHaveBeenCalledWith({
      source: 'optimise',
      user_id: new Types.ObjectId(userId),
      offer_id: 42,
      merchant_id: 7,
    });
    expect(persisted[0]).toMatchObject({
      conversion_status: 'approved',
      source: 'optimise',
      user_id: new Types.ObjectId(userId),
    });
    expect(persisted[0].raw).toMatchObject({
      attribution_receipt_source: 'optimise',
    });
  });

  it('quarantines a provider pull whose user/source/offer receipt is missing', async () => {
    const { service, persisted, opsAlerts } = build(false);

    await service.upsertFromAuthoritativePull(
      {
        conversion_id: 502,
        conversion_status: 'approved',
        offer_id: 42,
        merchant_id: 7,
        offer_name: 'Unreceipted Shop',
        datetime_conversion: new Date('2026-08-03T00:00:00.000Z'),
        currency: 'THB',
        sale_amount: 100,
        payout: 5,
        aff_sub1: `user_id:${userId}`,
        source: 'accesstrade',
      },
      'accesstrade',
    );

    expect(persisted[0]).toMatchObject({
      conversion_status: 'quarantined',
      flagged: true,
      flag_reason: 'unmatched_attribution',
    });
    // #1874 — an ATTRIBUTED conversion entering quarantine alerts ops, keyed
    // by the trusted network so a daily re-pull can never re-alert.
    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    expect(opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.conversion.attributed_quarantine',
        occurrenceId: 'attributed-quarantine:accesstrade:502',
        vars: expect.objectContaining({
          reference: '502',
          userRef: `...${userId.slice(-6)}`,
          items: 'Unreceipted Shop',
          method: 'accesstrade',
        }),
      }),
    );
  });

  it.each(['gototrack', 'shop_detail_manual'])(
    'strips provider-injected attribution_source=%s before ownership evaluation',
    async (attributionSource) => {
      const { service, persisted } = build(false);

      await service.upsertFromAuthoritativePull(
        {
          conversion_id: 505,
          conversion_status: 'approved',
          offer_id: 42,
          merchant_id: 7,
          offer_name: 'Injected Ownership Shop',
          datetime_conversion: new Date('2026-08-03T00:00:00.000Z'),
          currency: 'THB',
          sale_amount: 100,
          payout: 5,
          aff_sub1: `user_id:${userId}`,
          source: 'involve',
          attribution_source: attributionSource,
          activation_event_id: new Types.ObjectId(),
          user_id: new Types.ObjectId(userId),
        },
        'involve',
      );

      expect(persisted[0]).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });
      expect(persisted[0].attribution_source).toBeUndefined();
    },
  );

  it('does not let a same-user GoGoTrack activation for another offer substitute for the exact mint receipt', async () => {
    const activationId = new Types.ObjectId();
    const { service, persisted } = build(false, {
      _id: activationId,
      user_id: userId,
      source: 'gototrack',
      offer_id: 999,
      network_merchant_id: 888,
    });

    await service.upsertFromAuthoritativePull(
      {
        conversion_id: 506,
        conversion_status: 'approved',
        offer_id: 42,
        merchant_id: 7,
        offer_name: 'Different Receipt Shop',
        datetime_conversion: new Date('2026-08-03T00:00:00.000Z'),
        currency: 'THB',
        sale_amount: 100,
        payout: 5,
        aff_sub1: `user_id:${userId}`,
        aff_sub2: activationId.toHexString(),
        source: 'involve',
      },
      'involve',
    );

    expect(persisted[0]).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
    });
  });

  it('ignores a payload source that tries to select another network receipt', async () => {
    const { service, deeplinkModel, persisted } = build(false);
    deeplinkModel.exists.mockImplementation((filter: Record<string, unknown>) =>
      Promise.resolve(filter.source === 'optimise' ? { _id: 'receipt' } : null),
    );

    await service.upsertFromAuthoritativePull(
      {
        conversion_id: 507,
        conversion_status: 'approved',
        offer_id: 42,
        merchant_id: 7,
        offer_name: 'Source Collision Shop',
        datetime_conversion: new Date('2026-08-03T00:00:00.000Z'),
        currency: 'THB',
        sale_amount: 100,
        payout: 5,
        aff_sub1: `user_id:${userId}`,
        source: 'optimise',
      },
      'involve',
    );

    expect(deeplinkModel.exists).toHaveBeenCalledWith({
      $or: [
        { source: 'involve' },
        { source: { $exists: false } },
        { source: 'involve_xtra_click' },
      ],
      user_id: new Types.ObjectId(userId),
      offer_id: 42,
      merchant_id: 7,
    });
    expect(persisted[0]).toMatchObject({
      source: 'involve',
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
    });
  });

  it('keeps Involve compatible with legacy mint rows and Xtra click receipts', async () => {
    const { service, deeplinkModel } = build(true);

    await service.hasIssuedMint(userId, 42, 'involve', 7);

    expect(deeplinkModel.exists).toHaveBeenCalledWith({
      $or: [
        { source: 'involve' },
        { source: { $exists: false } },
        { source: 'involve_xtra_click' },
      ],
      user_id: new Types.ObjectId(userId),
      offer_id: 42,
      merchant_id: 7,
    });
  });

  it('accepts a mint issued on the catalog id after Involve retargeted tracking', async () => {
    const { service, deeplinkModel, offerModel } = build(false);
    offerModel.findOne.mockImplementation(() => ({
      select: () => ({
        lean: () => Promise.resolve({ offer_id: 4216, merchant_id: 103062 }),
      }),
    }));
    deeplinkModel.exists.mockImplementation((filter: Record<string, unknown>) =>
      Promise.resolve(
        filter.offer_id === 4216 && filter.merchant_id === 103062
          ? { _id: 'catalog-mint' }
          : null,
      ),
    );

    await expect(
      service.hasIssuedMint(userId, 5103, 'involve', 103062),
    ).resolves.toBe(true);
  });

  it('does not let a mint issued for a different offer satisfy hasIssuedMint (#1874)', async () => {
    // 45 of the 60 backlog rows had activity on another offer. The receipt
    // predicate keys on the conversion's offer_id; a mint for 999 must not
    // approve a conversion on 42. The sibling-brand mismatch theory measured
    // 0 same-brand-other-offer — this is still the gate that would have
    // fired if it had been.
    const { service, deeplinkModel, persisted } = build(false);
    deeplinkModel.exists.mockImplementation((filter: Record<string, unknown>) =>
      Promise.resolve(filter.offer_id === 999 ? { _id: 'other-offer' } : null),
    );

    await service.upsertFromAuthoritativePull(
      {
        conversion_id: 508,
        conversion_status: 'approved',
        offer_id: 42,
        merchant_id: 7,
        offer_name: 'Sibling Offer Shop',
        datetime_conversion: new Date('2026-08-03T00:00:00.000Z'),
        currency: 'THB',
        sale_amount: 100,
        payout: 5,
        aff_sub1: `user_id:${userId}`,
        source: 'involve',
      },
      'involve',
    );

    expect(deeplinkModel.exists).toHaveBeenCalledWith(
      expect.objectContaining({ offer_id: 42, merchant_id: 7 }),
    );
    expect(persisted[0]).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
    });
  });

  it('fails closed before querying when merchant identity is absent', async () => {
    const { service, deeplinkModel } = build(true);

    await expect(service.hasIssuedMint(userId, 42, 'optimise')).resolves.toBe(
      false,
    );
    expect(deeplinkModel.exists).not.toHaveBeenCalled();
  });

  it('quarantines an out-of-range Optimise network postback centrally', async () => {
    const { service, persisted } = build(true);

    await service.upsertFromNetworkPostback(
      {
        conversion_id: 503,
        conversion_status: 'approved',
        offer_id: 42,
        merchant_id: 7,
        offer_name: 'Tracked Shop',
        datetime_conversion: new Date('2026-08-03T00:00:00.000Z'),
        currency: 'THB',
        sale_amount: 100,
        payout: 10_000_001,
        aff_sub1: `user_id:${userId}`,
        source: 'optimise',
      },
      'optimise',
    );

    expect(persisted[0]).toMatchObject({
      conversion_status: 'quarantined',
      flagged: true,
      flag_reason: 'amount_out_of_range',
    });
  });

  it('quarantines an out-of-range Accesstrade authoritative pull centrally', async () => {
    const { service, persisted } = build(true);

    await service.upsertFromAuthoritativePull(
      {
        conversion_id: 504,
        conversion_status: 'approved',
        offer_id: 42,
        merchant_id: 7,
        offer_name: 'Tracked Shop',
        datetime_conversion: new Date('2026-08-03T00:00:00.000Z'),
        currency: 'THB',
        sale_amount: 10_000_001,
        payout: 5,
        aff_sub1: `user_id:${userId}`,
        source: 'accesstrade',
      },
      'accesstrade',
    );

    expect(persisted[0]).toMatchObject({
      conversion_status: 'quarantined',
      flagged: true,
      flag_reason: 'amount_out_of_range',
    });
  });
});
