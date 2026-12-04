import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { GototrackActivationEvent } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { convertToUSD, convertToUSDWithSource } from 'src/utils/helper';
import { ConversionIngestService } from './conversion-ingest.service';
import {
  CONVERSION_INGEST_PORT_PROVIDER,
  MongoConversionIngestAdapter,
} from './conversion-ingest.mongo.adapter';

// #1912 — the FX quote is the only thing separating a retryable refusal from a
// permanent one, so the ingest specs need to drive it. Everything else in
// `utils/helper` stays real (thaiBanks, convertToTHB, ...).
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual('src/utils/helper'),
  convertToUSD: jest.fn(),
  // #3097: ingest asks this one. By default it answers what `convertToUSD`
  // answers, with no source (see the beforeEach).
  convertToUSDWithSource: jest.fn(),
}));
const mockedConvertToUSD = convertToUSD as jest.Mock;
const mockedConvertToUSDWithSource = convertToUSDWithSource as jest.Mock;
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Deeplink, XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { NotificationService } from 'src/notification/notification.service';
import { Types } from 'mongoose';
import { matchesMongoFilter } from 'src/test-support/matches-mongo-filter';
import { queryReturning } from 'src/test-support/query-returning';
import { User } from 'src/user/schemas/user.schema';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { DEFAULT_MARKET, marketListFilterMatch } from 'src/utils/market';
import { mapAccesstradeConversionToConversionPayload } from 'src/accesstrade/accesstrade.mappers';
import { mapImpactNoticeToConversionPayload } from 'src/impact/impact.mappers';
import { mapOptimiseConversionToConversionPayload } from 'src/optimise/optimise.mappers';
import { USER_READ_PORT_PROVIDER } from 'src/user/user-read.mongo.adapter';

// #3107 D36: a test that pins the earlier postback rule sets the brake off
// itself; every other test runs with the guard on, as production does.
afterEach(() => {
  delete process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED;
});

describe('ConversionIngestService', () => {
  let service: ConversionIngestService;
  let conversionModel: {
    findOneAndUpdate: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
  };
  let offerModel: {
    findOne: jest.Mock;
  };
  let deeplinkModel: {
    exists: jest.Mock;
    findOne: jest.Mock;
  };
  let userModel: { findById: jest.Mock };
  let analytics: { capture: jest.Mock };
  let notifications: { dispatch: jest.Mock };

  const HEX24 = '68bf99fed9667685c1637607';
  /**
   * Deterministic stand-in for the live FX quote. Any finite rate works; what
   * matters is that the default is a QUOTE rather than `undefined`, so the
   * non-THB paths in this file run the real normaliser instead of a
   * crash-shaped stub. The `#1912` describe overrides it per test.
   */
  const STUB_USD_RATE = 0.03;
  const MANUAL_CATALOG_POLICY = {
    catalog_offer_id: 116955730846111,
    catalog_offer_source: 'manual',
    catalog_max_cap: 250,
    catalog_currency: 'THB',
    catalog_policy_version: 1785412800000,
  } as const;

  beforeEach(async () => {
    conversionModel = {
      findOneAndUpdate: jest.fn().mockResolvedValue({}),
      // #3484: the partner word and paid time are written after an accepted notice.
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
      // Pinned-ingest-FX lookup (non-THB/USD currency) and the SEC-9
      // postback-trust predecessor lookup. Default: no stored row.
      findOne: jest.fn(() => queryReturning(null)),
    };
    mockedConvertToUSD.mockReset();
    // `mockReset()` alone leaves the mock returning `undefined`, which is not a
    // quote at all — every non-THB test in this file would then be asserting
    // against a stub that can only ever produce a pricing refusal, instead of
    // exercising the real normaliser. Restore a deterministic successful quote
    // as the default; the `#1912` describe sets its own where the quote IS the
    // thing under test.
    mockedConvertToUSD.mockImplementation((_currency: string, amount: number) =>
      Promise.resolve({
        usdAmount: amount * STUB_USD_RATE,
        exchangeRate: STUB_USD_RATE,
      }),
    );
    // #3097: ingest now asks `convertToUSDWithSource`. By default it answers
    // whatever `mockedConvertToUSD` answers, with no source, so every test
    // that drives the quote through `mockedConvertToUSD` keeps doing so.
    mockedConvertToUSDWithSource.mockReset();
    mockedConvertToUSDWithSource.mockImplementation(
      async (currency: string, amount: number) => ({
        ...(await mockedConvertToUSD(currency, amount)),
        fxSource: null,
      }),
    );
    offerModel = {
      findOne: jest.fn((filter: Record<string, unknown>) => ({
        select: jest.fn().mockReturnValue({
          lean: jest
            .fn()
            .mockResolvedValue(
              filter.source === 'manual' ? null : { merchant_id: 77 },
            ),
        }),
      })),
    };
    // Existing tests in this describe predate the attribution-quarantine
    // check; a truthy `exists()` preserves their "matched mint" expectations
    // unchanged (see postback-attribution.spec.ts + the dedicated
    // `attribution` describe below for the unmatched-mint paths).
    deeplinkModel = {
      exists: jest.fn().mockResolvedValue({ _id: 'dl-stub' }),
      // SEC-9 — when the member first got the link. No createdAt (a legacy
      // mint) means the purchase date is not judged against it.
      findOne: jest.fn(() => queryReturning({ _id: 'dl-stub' })),
    };
    // #1890 — the market lookup. The fixtures in this file use a synthetic
    // HEX24 that has no `users` row, so the honest default is "owner not
    // found": no market is stamped and every pre-existing expectation in this
    // file stays byte-identical. The `#1890` describe below supplies real
    // owners.
    userModel = {
      findById: jest.fn(() => ({
        lean: () => ({ exec: () => Promise.resolve(null) }),
      })),
    };
    analytics = { capture: jest.fn().mockResolvedValue(undefined) };
    notifications = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        ConversionIngestService,
        USER_READ_PORT_PROVIDER,
        CONVERSION_INGEST_PORT_PROVIDER,
        // #6466 Part 7: the adapter also takes the activation and
        // wallet-adjustment models. The service is given neither here, as
        // before, so both tokens resolve to nothing and its activation and
        // compensation reads stay switched off.
        {
          provide: getModelToken(GototrackActivationEvent.name),
          useValue: undefined,
        },
        { provide: getModelToken(WalletAdjustment.name), useValue: undefined },
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: getModelToken(Deeplink.name), useValue: deeplinkModel },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: AnalyticsService, useValue: analytics },
        { provide: NotificationService, useValue: notifications },
      ],
    }).compile();

    service = moduleRef.get(ConversionIngestService);
  });

  describe('conversion_recorded analytics (PDPA-safe)', () => {
    const postback = (overrides: Record<string, string> = {}) => ({
      conversion_id: '9001',
      offer_id: '100',
      offer_name: 'Test Offer',
      datetime_conversion: '2026-06-01 10:00:00',
      payout_local: '3',
      sale_amount_local: '50',
      conversion_currency: 'THB',
      aff_sub: `user_id:${HEX24}`,
      status: 'pending',
      ...overrides,
    });

    it('captures conversion_recorded with source/status/offer/amount_band/has_user on a new postback', async () => {
      await service.upsertFromPostback(postback());

      expect(analytics.capture).toHaveBeenCalledWith(
        'conversion_recorded',
        expect.objectContaining({ userId: HEX24 }),
        expect.objectContaining({
          source: 'involve',
          status: 'pending',
          offer_id: 100,
          amount_band: '0-100',
          has_user: true,
        }),
      );
    });

    it('emits conversion_orphaned under the system distinct id when aff_sub is unresolvable', async () => {
      await service.upsertFromPostback(postback({ aff_sub: 'no-user-here' }));

      expect(analytics.capture).toHaveBeenCalledWith(
        'conversion_orphaned',
        expect.objectContaining({ requestDistinctId: 'system' }),
        expect.objectContaining({
          network: 'involve',
          reason: 'unattributed_manual_link',
        }),
      );
      expect(analytics.capture).not.toHaveBeenCalledWith(
        'conversion_recorded',
        expect.anything(),
        expect.anything(),
      );
    });

    it('does NOT capture when the payload is skipped (non-numeric conversion_id)', async () => {
      const result = await service.upsertFromPostback(
        postback({ conversion_id: 'not-a-number' }),
      );

      expect(result).toBe('skipped');
      expect(analytics.capture).not.toHaveBeenCalled();
    });

    it('lets lifecycle own conversion_recorded on authoritative-pull when it applies (#1944)', async () => {
      const lifecycle = {
        ingest: jest.fn().mockResolvedValue({ outcome: 'applied' }),
      };
      const pullService = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        new MongoConversionIngestAdapter(
          offerModel as never,
          deeplinkModel as never,
          conversionModel as never,
          undefined as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        lifecycle as never,
        analytics as never,
        notifications as never,
      );

      await pullService.upsertConversion({
        conversion_id: 9100,
        conversion_status: 'pending',
        offer_id: 100,
        payout: 42,
        aff_sub1: `user_id:${HEX24}`,
        source: 'involve',
      });

      expect(lifecycle.ingest).toHaveBeenCalled();
      expect(analytics.capture).not.toHaveBeenCalledWith(
        'conversion_recorded',
        expect.anything(),
        expect.anything(),
      );
    });

    it('does not re-emit conversion_recorded on a postback once lifecycle is wired (#1944)', async () => {
      const lifecycle = {
        ingest: jest.fn().mockResolvedValue({ outcome: 'applied' }),
      };
      const postbackService = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        new MongoConversionIngestAdapter(
          offerModel as never,
          deeplinkModel as never,
          conversionModel as never,
          undefined as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        lifecycle as never,
        analytics as never,
        notifications as never,
      );

      await postbackService.upsertFromPostback(postback());

      expect(lifecycle.ingest).toHaveBeenCalled();
      expect(analytics.capture).not.toHaveBeenCalledWith(
        'conversion_recorded',
        expect.anything(),
        expect.anything(),
      );
    });

    it('keeps the ingest service silent on conversion_recorded when the legacy lifecycle path applies (#3923)', async () => {
      const lifecycle = {
        ingest: jest.fn().mockResolvedValue({ outcome: 'legacy_applied' }),
      };
      const legacyService = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        new MongoConversionIngestAdapter(
          offerModel as never,
          deeplinkModel as never,
          conversionModel as never,
          undefined as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        lifecycle as never,
        analytics as never,
        notifications as never,
      );

      await legacyService.upsertFromPostback(postback());
      await legacyService.upsertConversion({
        conversion_id: 9102,
        conversion_status: 'pending',
        offer_id: 100,
        payout: 42,
        aff_sub1: `user_id:${HEX24}`,
        source: 'involve',
      });

      expect(lifecycle.ingest).toHaveBeenCalled();
      expect(analytics.capture).not.toHaveBeenCalledWith(
        'conversion_recorded',
        expect.anything(),
        expect.anything(),
      );
    });

    it('still emits conversion_orphaned when lifecycle is wired and aff_sub is unresolvable', async () => {
      const lifecycle = {
        ingest: jest.fn().mockResolvedValue({ outcome: 'applied' }),
      };
      const postbackService = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        new MongoConversionIngestAdapter(
          offerModel as never,
          deeplinkModel as never,
          conversionModel as never,
          undefined as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        lifecycle as never,
        analytics as never,
        notifications as never,
      );

      await postbackService.upsertFromPostback(
        postback({ aff_sub: 'no-user-here' }),
      );

      expect(analytics.capture).toHaveBeenCalledWith(
        'conversion_orphaned',
        expect.objectContaining({ requestDistinctId: 'system' }),
        expect.objectContaining({
          network: 'involve',
          reason: 'unattributed_manual_link',
        }),
      );
    });

    it('does NOT capture conversion_recorded on authoritative-pull duplicate', async () => {
      const lifecycle = {
        ingest: jest.fn().mockResolvedValue({ outcome: 'duplicate' }),
      };
      const pullService = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        new MongoConversionIngestAdapter(
          offerModel as never,
          deeplinkModel as never,
          conversionModel as never,
          undefined as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        lifecycle as never,
        analytics as never,
        notifications as never,
      );

      await pullService.upsertConversion({
        conversion_id: 9101,
        conversion_status: 'pending',
        offer_id: 100,
        payout: 42,
        aff_sub1: `user_id:${HEX24}`,
      });

      expect(analytics.capture).not.toHaveBeenCalled();
    });

    it('never puts raw aff_sub or sale/payout amounts in the event properties', async () => {
      await service.upsertFromPostback(postback());

      const props = analytics.capture.mock.calls[0]?.[2] ?? {};
      expect(props).not.toHaveProperty('aff_sub');
      expect(props).not.toHaveProperty('payout');
      expect(props).not.toHaveProperty('sale_amount');
    });
  });

  /*
   * #1463 — the money-losing asymmetry.
   *
   * resolveMerchantId was the ONLY Involve offer lookup in the repo matching
   * `source` strictly. Every sibling tolerates a missing one: hasIssuedMint
   * ($or with { source: { $exists: false } }), the catalogue sync
   * ($in: ['involve', null]), the admin aggregation ($ifNull), the mint.
   *
   * A legacy offer row predating the `source` field — there is a dedicated
   * backfill for exactly this, apps/api/scripts/backfill-offer-source.ts — was
   * therefore invisible to this one query. It returns merchant_id 0, which
   * makes hasIssuedMint fail closed BEFORE it reads deeplinks, which
   * quarantines a genuine member conversion.
   *
   * The quarantine is terminal: merchant_id is an immutable financial-identity
   * field, so a later re-pull carrying the real id is rejected by the lifecycle
   * fence and the row can never be recovered. Stopping the write is the cheap
   * half of #1463; recovering existing rows is a separate R0 decision.
   */
  it('resolveMerchantId > given a legacy offer row with no source field > then still resolves its merchant', async () => {
    offerModel.findOne = jest.fn((filter: Record<string, unknown>) => ({
      select: jest.fn().mockReturnValue({
        // Only the pre-`source` catalogue row exists: it names a real merchant
        // and simply carries no `source`.
        lean: jest
          .fn()
          .mockResolvedValue(
            filter.source === 'involve' ? null : { merchant_id: 77 },
          ),
      }),
    }));

    await expect(service.resolveMerchantId(100)).resolves.toBe(77);
    expect(offerModel.findOne).toHaveBeenCalledWith({
      offer_id: 100,
      source: { $exists: false },
    });
  });

  it('resolveMerchantId > given BOTH an explicit and a legacy row > then the explicit one wins', async () => {
    // They can coexist: the unique index is { source, offer_id }. If their
    // merchant_ids disagree, picking the legacy one is itself a money bug.
    offerModel.findOne = jest.fn((filter: Record<string, unknown>) => ({
      select: jest.fn().mockReturnValue({
        lean: jest
          .fn()
          .mockResolvedValue(
            filter.source === 'involve'
              ? { merchant_id: 77 }
              : { merchant_id: 999 },
          ),
      }),
    }));

    await expect(service.resolveMerchantId(100)).resolves.toBe(77);
  });

  it('resolveMerchantId > given no offer row at all > then reports 0 so attribution fails closed', async () => {
    // Over-correction guard: loosening the filter must not turn "no catalogue
    // entry" into a fabricated merchant id.
    offerModel.findOne = jest.fn(() => ({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      }),
    }));

    await expect(service.resolveMerchantId(4242)).resolves.toBe(0);
  });

  it('resolveMerchantId > given a live brand retargeted onto a new Involve id > then resolves the catalog merchant', async () => {
    offerModel.findOne = jest.fn((filter: Record<string, unknown>) => ({
      select: jest.fn().mockReturnValue({
        lean: jest
          .fn()
          .mockResolvedValue(
            filter.offer_id === 5103
              ? null
              : Array.isArray((filter as { $or?: unknown }).$or)
                ? { merchant_id: 103062 }
                : null,
          ),
      }),
    }));

    await expect(service.resolveMerchantId(5103)).resolves.toBe(103062);
  });

  it('upsertFromPostback > given valid token payload > then upserts conversion with merchant_id from offer', async () => {
    const result = await service.upsertFromPostback({
      conversion_id: '9001',
      offer_id: '100',
      offer_name: 'Test Offer',
      datetime_conversion: '2026-06-01 10:00:00',
      payout_local: '3',
      sale_amount_local: '50',
      conversion_currency: 'THB',
      aff_sub: `user_id:${HEX24}`,
      status: 'pending',
    });

    expect(result).toBe('upserted');
    expect(offerModel.findOne).toHaveBeenCalledWith({
      offer_id: 100,
      source: 'involve',
    });
    expect(conversionModel.findOneAndUpdate).toHaveBeenCalledWith(
      { conversion_id: 9001 },
      expect.objectContaining({
        conversion_id: 9001,
        merchant_id: 77,
        aff_sub1: `user_id:${HEX24}`,
        user_id: new Types.ObjectId(HEX24),
      }),
      { upsert: true, returnDocument: 'after' },
    );
  });

  it('upsertFromPostback > given same conversion_id twice > then upserts twice (idempotent key)', async () => {
    // #3107 D36: pins the earlier postback rule, which the brake restores.
    process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
    // The second postback must see the row the first one stored, as Mongo
    // would — otherwise its approval reads as first-seen and is held (SEC-9).
    let stored: Record<string, unknown> | null = null;
    conversionModel.findOneAndUpdate.mockImplementation(
      async (_filter: unknown, doc: Record<string, unknown>) => {
        stored = doc;
        return doc;
      },
    );
    conversionModel.findOne.mockImplementation(() => queryReturning(stored));
    await service.upsertFromPostback({
      conversion_id: '1',
      offer_id: '2',
      offer_name: 'Offer',
      datetime_conversion: '2026-06-01 10:00:00',
      status: 'pending',
      aff_sub: `user_id:${HEX24}`,
    });
    await service.upsertFromPostback({
      conversion_id: '1',
      offer_id: '2',
      offer_name: 'Offer',
      datetime_conversion: '2026-06-01 10:00:00',
      status: 'approved',
      aff_sub: `user_id:${HEX24}`,
    });

    expect(conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(conversionModel.findOneAndUpdate.mock.calls[1][1]).toMatchObject({
      conversion_status: 'approved',
    });
  });

  it('upsertFromPostback > given missing conversion_id > then skips upsert', async () => {
    const result = await service.upsertFromPostback({ offer_id: '1' });

    expect(result).toBe('skipped');
    expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('upsertConversion > strips provider-supplied internal attribution and derives ownership from aff_sub1', async () => {
    const forgedActivation = new Types.ObjectId();

    await service.upsertConversion({
      conversion_id: 123,
      offer_id: 1,
      merchant_id: 77,
      conversion_status: 'approved',
      aff_sub1: `user_id:${HEX24}`,
      user_id: new Types.ObjectId('68bf99fed9667685c1637608'),
      attribution_source: 'shop_detail_manual',
      activation_event_id: forgedActivation,
      catalog_offer_id: 999,
      catalog_offer_source: 'manual',
      catalog_max_cap: 999999,
      catalog_currency: 'THB',
      catalog_policy_version: 1,
    });

    const persisted = conversionModel.findOneAndUpdate.mock.calls[0][1];
    expect(String(persisted.user_id)).toBe(HEX24);
    expect(persisted.attribution_source).toBeUndefined();
    expect(persisted.activation_event_id).toBeUndefined();
    expect(persisted.catalog_offer_id).toBeUndefined();
    expect(persisted.catalog_max_cap).toBeUndefined();
  });

  it('upsertConversion > a feed cannot set the release receipt (#3108)', async () => {
    await service.upsertConversion({
      conversion_id: 124,
      offer_id: 1,
      merchant_id: 77,
      conversion_status: 'approved',
      aff_sub1: `user_id:${HEX24}`,
      hold_release: {
        at: new Date(),
        by: 'ops@gogocash.co',
        reason: 'unmatched_attribution',
      },
    });

    expect(conversionModel.findOneAndUpdate).toHaveBeenCalled();
    for (const [, update] of conversionModel.findOneAndUpdate.mock.calls) {
      expect(update).not.toHaveProperty('hold_release');
    }
  });

  it('upsertConversion > a feed cannot set the Keep record (#5218)', async () => {
    await service.upsertConversion({
      conversion_id: 126,
      offer_id: 1,
      merchant_id: 77,
      conversion_status: 'pending',
      aff_sub1: `user_id:${HEX24}`,
      hold_keep: {
        at: new Date(),
        by: 'partner',
        note: 'kept by the partner',
      },
    });

    expect(conversionModel.findOneAndUpdate).toHaveBeenCalled();
    for (const [, update] of conversionModel.findOneAndUpdate.mock.calls) {
      expect(update).not.toHaveProperty('hold_keep');
    }
  });

  it('upsertFromAuthoritativePull > a feed cannot set the release receipt (#3108)', async () => {
    await service.upsertFromAuthoritativePull(
      {
        conversion_id: 125,
        offer_id: 1,
        merchant_id: 77,
        conversion_status: 'approved',
        aff_sub1: `user_id:${HEX24}`,
        currency: 'THB',
        sale_amount: 100,
        payout: 5,
        datetime_conversion: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
        hold_release: {
          at: new Date(),
          by: 'ops@gogocash.co',
          reason: 'unmatched_attribution',
        },
      },
      'involve',
    );

    expect(conversionModel.findOneAndUpdate).toHaveBeenCalled();
    for (const [, update] of conversionModel.findOneAndUpdate.mock.calls) {
      expect(update).not.toHaveProperty('hold_release');
    }
  });

  describe('order number keys (#3132)', () => {
    const base = {
      offer_id: 1,
      merchant_id: 77,
      offer_name: 'Lazada TH',
      conversion_status: 'pending',
      aff_sub1: `user_id:${HEX24}`,
    };

    it('stores the order-number keys the row names', async () => {
      await service.upsertConversion({
        ...base,
        conversion_id: 130,
        adv_sub2: ' lzd-555 ',
      });

      const persisted = conversionModel.findOneAndUpdate.mock.calls[0][1];
      expect(persisted.order_number_keys).toEqual(['LZD-555']);
    });

    it('a feed cannot set them: they are computed from the row', async () => {
      await service.upsertConversion({
        ...base,
        conversion_id: 131,
        order_number_keys: ['FORGED-1'],
      });

      const persisted = conversionModel.findOneAndUpdate.mock.calls[0][1];
      expect(persisted.order_number_keys).toEqual([]);
    });

    it("the partner pull strips a feed's keys before the stamp, so the stamp is never handed them (#3132)", async () => {
      // The stamp overwrites the field, so the stored keys alone cannot show
      // the strip. The row the stamp is handed does: a feed's own keys must be
      // gone by then, whatever a later stamp does with an incoming value.
      const keyed = service as unknown as {
        stampOrderNumberKeys(
          row: Record<string, unknown>,
          stored: unknown,
        ): void;
      };
      const stamp = keyed.stampOrderNumberKeys.bind(service);
      const handedToStamp: unknown[] = [];
      jest
        .spyOn(keyed, 'stampOrderNumberKeys')
        .mockImplementation((row, stored) => {
          handedToStamp.push(row.order_number_keys);
          stamp(row, stored);
        });

      await service.upsertFromAuthoritativePull(
        {
          ...base,
          conversion_id: 137,
          conversion_status: 'approved',
          adv_sub2: 'LZD-560',
          order_number_keys: ['FORGED-1'],
          currency: 'THB',
          sale_amount: 100,
          payout: 5,
          datetime_conversion: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
        },
        'involve',
      );

      expect(handedToStamp).toEqual([undefined]);
      const persisted = conversionModel.findOneAndUpdate.mock.calls[0][1];
      expect(persisted.order_number_keys).toEqual(['LZD-560']);
    });

    it('keeps the keys of the stored order fields when a write does not carry them', async () => {
      conversionModel.findOne.mockImplementation(() =>
        queryReturning({
          conversion_id: 132,
          offer_name: 'Lazada TH',
          merchant_id: 77,
          adv_sub2: 'LZD-777',
          conversion_status: 'pending',
        }),
      );

      await service.upsertConversion({ ...base, conversion_id: 132 });

      const persisted = conversionModel.findOneAndUpdate.mock.calls[0][1];
      expect(persisted.order_number_keys).toEqual(['LZD-777']);
    });

    it('a rejected write keeps the keys of the stored order fields, which the hold never reads (#3132)', async () => {
      conversionModel.findOne.mockImplementation(() =>
        queryReturning({
          conversion_id: 135,
          offer_name: 'Lazada TH',
          merchant_id: 77,
          adv_sub2: 'LZD-888',
          conversion_status: 'pending',
        }),
      );

      await service.upsertConversion({
        ...base,
        conversion_id: 135,
        conversion_status: 'rejected',
      });

      const persisted = conversionModel.findOneAndUpdate.mock.calls[0][1];
      expect(persisted.conversion_status).toBe('rejected');
      expect(persisted.order_number_keys).toEqual(['LZD-888']);
    });

    it('a held write still carries the keys of its stored and written order fields (#3114, #3132)', async () => {
      // The compensation lookup, as in conversion-ingest.compensated-order.spec.ts:
      // the member has a compensation for the order, so the write is held.
      const compensatedOrder = {
        _id: new Types.ObjectId(),
        createdAt: new Date('2026-10-01T00:00:00.000Z'),
      };
      const compensationQuery = {
        sort: () => compensationQuery,
        select: () => compensationQuery,
        lean: async () => compensatedOrder,
      };
      const moduleRef: TestingModule = await Test.createTestingModule({
        providers: [
          ConversionIngestService,
          USER_READ_PORT_PROVIDER,
          CONVERSION_INGEST_PORT_PROVIDER,
          // #6466 Part 7: the adapter also takes the activation model. The
          // service is given none here, as before, so the token resolves to
          // nothing and its activation reads stay switched off; the
          // wallet-adjustment model below is shared by both, as in production.
          {
            provide: getModelToken(GototrackActivationEvent.name),
            useValue: undefined,
          },
          {
            provide: getModelToken(Conversion.name),
            useValue: conversionModel,
          },
          { provide: getModelToken(Offer.name), useValue: offerModel },
          { provide: getModelToken(Deeplink.name), useValue: deeplinkModel },
          { provide: getModelToken(User.name), useValue: userModel },
          {
            provide: getModelToken(WalletAdjustment.name),
            useValue: { findOne: jest.fn(() => compensationQuery) },
          },
          { provide: AnalyticsService, useValue: analytics },
          { provide: NotificationService, useValue: notifications },
        ],
      }).compile();
      const holding = moduleRef.get(ConversionIngestService);
      conversionModel.findOne.mockImplementation(() =>
        queryReturning({
          conversion_id: 136,
          offer_name: 'Lazada TH',
          merchant_id: 77,
          adv_sub2: 'LZD-901',
          conversion_status: 'pending',
        }),
      );

      await holding.upsertConversion({
        ...base,
        conversion_id: 136,
        adv_sub5: 'LZD-902',
      });

      const persisted = conversionModel.findOneAndUpdate.mock.calls[0][1];
      expect(persisted.flag_reason).toBe('order_compensated');
      expect([...persisted.order_number_keys].sort()).toEqual([
        'LZD-901',
        'LZD-902',
      ]);
    });

    it('stores an empty list for a quest reward, which names no order', async () => {
      await service.upsertConversion({
        ...base,
        conversion_id: 133,
        adv_sub2: 'QUEST-123',
        quest_synthetic_reward: true,
      });

      const persisted = conversionModel.findOneAndUpdate.mock.calls[0][1];
      expect(persisted.order_number_keys).toEqual([]);
    });

    it('hands the keys to the lifecycle write too', async () => {
      const lifecycle = {
        ingest: jest.fn().mockResolvedValue({ outcome: 'applied' }),
      };
      const withLifecycle = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        new MongoConversionIngestAdapter(
          offerModel as never,
          deeplinkModel as never,
          conversionModel as never,
          undefined as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        lifecycle as never,
        analytics as never,
        notifications as never,
      );

      await withLifecycle.upsertConversion({
        ...base,
        conversion_id: 134,
        adv_sub2: 'LZD-558',
      });

      expect(lifecycle.ingest.mock.calls[0][0].order_number_keys).toEqual([
        'LZD-558',
      ]);
    });
  });

  describe('upsertFromPostback > attribution', () => {
    const USER_HEX = '68bf99fed9667685c1637607';

    function buildService(
      deeplinkExists: boolean,
      activation?: {
        _id: Types.ObjectId;
        user_id: string;
        source: string;
        expires_at: Date;
        offer_id?: number;
        provider_offer_id?: number;
        provider_merchant_id?: number;
        catalog_offer_id?: number;
        catalog_offer_source?: 'manual';
        catalog_max_cap?: number;
        catalog_currency?: string;
        catalog_policy_version?: number;
      } | null,
      persistedConversion: Record<string, unknown> | null = null,
      manualProviderBound = activation?.source === 'shop_detail_manual',
    ) {
      const captured: Record<string, unknown>[] = [];
      const conversionModel = {
        findOne: jest.fn(() => {
          const query = {
            select: () => query,
            lean: () => Promise.resolve(persistedConversion),
          };
          return query;
        }),
        updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
        findOneAndUpdate: jest.fn(
          (_f: unknown, doc: Record<string, unknown>) => {
            captured.push(doc);
            return { exec: () => Promise.resolve(doc) };
          },
        ),
      };
      const offerModel = {
        findOne: (filter: Record<string, unknown>) => {
          const row =
            filter.source === 'manual'
              ? manualProviderBound
                ? { _id: 'manual-binding' }
                : null
              : { merchant_id: 77 };
          return {
            select: () => ({ lean: () => Promise.resolve(row) }),
          };
        },
      };
      const deeplinkModel = {
        exists: jest.fn(() =>
          Promise.resolve(deeplinkExists ? { _id: 'dl1' } : null),
        ),
        findOne: jest.fn(() =>
          queryReturning(deeplinkExists ? { _id: 'dl1' } : null),
        ),
      };
      const activationEventModel =
        activation !== undefined
          ? {
              findOne: jest.fn((filter: Record<string, unknown>) => {
                const matchesId =
                  activation !== null &&
                  String(filter._id) === String(activation._id);
                const matchesUser =
                  activation !== null &&
                  (filter.user_id === undefined ||
                    filter.user_id === activation.user_id);
                const matchesSource =
                  activation !== null &&
                  (filter.source === undefined ||
                    filter.source === activation.source);
                const matchesProviderOffer =
                  activation !== null &&
                  (filter.provider_offer_id === undefined ||
                    filter.provider_offer_id === activation.provider_offer_id);
                const matchesExpiry =
                  activation !== null &&
                  (filter.expires_at === undefined ||
                    activation.expires_at > new Date());
                const row =
                  activation !== null &&
                  matchesId &&
                  matchesUser &&
                  matchesSource &&
                  matchesProviderOffer &&
                  matchesExpiry
                    ? activation
                    : null;
                const query = {
                  lean: () => Promise.resolve(row),
                  select: () => query,
                };
                return query;
              }),
            }
          : undefined;
      const service = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        new MongoConversionIngestAdapter(
          offerModel as never,
          deeplinkModel as never,
          conversionModel as never,
          activationEventModel as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        undefined,
        undefined,
        undefined,
        activationEventModel as never,
        undefined,
      );
      return {
        service,
        captured,
        conversionModel,
        deeplinkModel,
        activationEventModel,
      };
    }

    const query = {
      conversion_id: '999',
      offer_id: '1',
      status: 'paid',
      aff_sub: `user_id:${USER_HEX}`,
      payout: '5000',
      sale_amount: '5000',
    };

    it('given a postback whose user+offer has an issued mint > stays approved', async () => {
      // #3107 D36: pins the earlier postback rule, which the brake restores.
      process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
      // An approval for a conversion already recorded as pending. A
      // first-seen approval is held instead (SEC-9,
      // postback-trust-quarantine.spec.ts).
      const { service, captured } = buildService(true, undefined, {
        conversion_status: 'pending',
      });
      await service.upsertFromPostback(query);
      expect(captured[0].conversion_status).toBe('approved');
      expect(captured[0].flagged).toBeUndefined();
    });

    it('given an Involve paid postback > records the partner word from the query, not the folded status (#3484)', async () => {
      // #3107 D36: pins the earlier postback rule, which the brake restores.
      process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
      const { service, captured, conversionModel } = buildService(
        true,
        undefined,
        { conversion_status: 'pending' },
      );
      await service.upsertFromPostback(query);
      expect(captured[0].conversion_status).toBe('approved');
      expect(conversionModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          conversion_id: 999,
          partner_status: { $ne: 'paid' },
        }),
        { $set: { partner_status: 'paid' } },
      );
      expect(conversionModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          conversion_id: 999,
          partner_paid_at: null,
        }),
        { $set: { partner_paid_at: expect.any(Date) } },
      );
    });

    it('given a forged postback with no issued mint > is quarantined', async () => {
      const { service, captured } = buildService(false);
      await service.upsertFromPostback(query);
      expect(captured[0].conversion_status).toBe('quarantined');
      expect(captured[0].flag_reason).toBe('unmatched_attribution');
    });

    /**
     * #1874 moved the alert OUT of ingest.
     *
     * It used to dispatch here the moment a row was quarantined — one email per
     * conversion, which a bad afternoon turned into twenty. Filtered inboxes
     * are how the previous backlog sat unseen for months, so the signal is now
     * one daily digest (`OnHoldConversionDigestService`) repeating until the
     * rows are released.
     *
     * This fence is not decorative. Re-adding an inline dispatch breaks nothing
     * else: the digest keys its occurrence on the Bangkok DATE and the inline
     * alert keyed on the CONVERSION, so both would send and the operator would
     * be told about the same frozen conversion twice.
     */
    it('does not alert from ingest — the daily digest owns that signal', async () => {
      const dispatch = jest.fn();
      const { service } = buildService(false);
      (service as unknown as { opsAlerts?: unknown }).opsAlerts = { dispatch };

      await service.upsertFromPostback(query);

      expect(dispatch).not.toHaveBeenCalled();
    });

    /**
     * #3133 C1/F3 — every Involve order notice is noted in the notice log.
     * The log is bookkeeping: it is started and not awaited, and nothing it
     * does (fail, hang, throw) can change what the postback saves or answers.
     */
    describe('order-notice log (#3133)', () => {
      function withNotices(
        service: ConversionIngestService,
        record: jest.Mock,
      ): void {
        (service as unknown as { partnerNotices?: unknown }).partnerNotices = {
          record,
        };
      }

      it('notes a saved notice with its saved status', async () => {
        // #3107 D36: pins the earlier postback rule, which the brake restores.
        process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
        const record = jest.fn().mockResolvedValue(undefined);
        const { service } = buildService(true, undefined, {
          conversion_status: 'pending',
        });
        withNotices(service, record);

        await expect(service.upsertFromPostback(query)).resolves.toBe(
          'upserted',
        );

        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith({
          partner: 'involve',
          outcome: 'saved',
          reason: 'approved',
          conversion_id: 999,
          offer_id: 1,
          conversion_status: 'approved',
        });
      });

      it('notes a held notice with the hold reason', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service, captured } = buildService(false);
        withNotices(service, record);

        await service.upsertFromPostback(query);

        expect(captured[0].conversion_status).toBe('quarantined');
        expect(record).toHaveBeenCalledWith(
          expect.objectContaining({
            partner: 'involve',
            outcome: 'held',
            reason: 'unmatched_attribution',
          }),
        );
      });

      it('notes an unreadable notice as dropped and still answers skipped', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service, captured } = buildService(true);
        withNotices(service, record);

        await expect(
          service.upsertFromPostback({ ...query, conversion_id: undefined }),
        ).resolves.toBe('skipped');

        expect(captured).toHaveLength(0);
        expect(record).toHaveBeenCalledWith(
          expect.objectContaining({
            partner: 'involve',
            outcome: 'dropped',
            reason: 'unmappable_payload',
          }),
        );
      });

      it('notes a refused save as save_failed and still answers skipped', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service } = buildService(true);
        withNotices(service, record);
        jest.spyOn(service, 'upsertConversion').mockResolvedValue(null);

        await expect(service.upsertFromPostback(query)).resolves.toBe(
          'skipped',
        );

        expect(record).toHaveBeenCalledWith(
          expect.objectContaining({
            outcome: 'save_failed',
            reason: 'refused',
            conversion_id: 999,
          }),
        );
      });

      it('notes a thrown save as save_failed and rethrows the same error, so Involve retries', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service } = buildService(true);
        withNotices(service, record);
        const boom = new Error('write failed');
        jest.spyOn(service, 'upsertConversion').mockRejectedValue(boom);

        await expect(service.upsertFromPostback(query)).rejects.toBe(boom);

        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith(
          expect.objectContaining({
            outcome: 'save_failed',
            reason: 'ingest_exception',
            conversion_id: 999,
          }),
        );
      });

      it('notes a lookup that throws as save_failed and rethrows the same error, so Involve retries', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service, captured } = buildService(true);
        withNotices(service, record);
        const boom = new Error('issued mint lookup failed');
        jest.spyOn(service, 'hasIssuedMint').mockRejectedValue(boom);

        await expect(service.upsertFromPostback(query)).rejects.toBe(boom);

        expect(captured).toHaveLength(0);
        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith(
          expect.objectContaining({
            outcome: 'save_failed',
            reason: 'lookup_exception',
            conversion_id: 999,
            offer_id: 1,
          }),
        );
      });

      it('notes a merchant lookup that throws before the payload is mapped, with the query ids, and rethrows the same error', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service, captured } = buildService(true);
        withNotices(service, record);
        const boom = new Error('offer lookup failed');
        jest.spyOn(service, 'resolveMerchantId').mockRejectedValue(boom);

        await expect(service.upsertFromPostback(query)).rejects.toBe(boom);

        expect(captured).toHaveLength(0);
        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith(
          expect.objectContaining({
            outcome: 'save_failed',
            reason: 'lookup_exception',
            conversion_id: '999',
            offer_id: 1,
          }),
        );
      });

      it('notes a postback-trust lookup that throws as lookup_exception and rethrows the same error, so Involve retries', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service, captured } = buildService(true);
        withNotices(service, record);
        const boom = new Error('postback trust lookup failed');
        const trust = service as unknown as {
          applyPostbackTrust: () => Promise<unknown>;
        };
        jest.spyOn(trust, 'applyPostbackTrust').mockRejectedValue(boom);

        await expect(service.upsertFromPostback(query)).rejects.toBe(boom);

        expect(captured).toHaveLength(0);
        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith(
          expect.objectContaining({
            outcome: 'save_failed',
            reason: 'lookup_exception',
            conversion_id: 999,
            offer_id: 1,
          }),
        );
      });

      it('notes a manual-offer lookup that throws as lookup_exception and rethrows the same error, so Involve retries', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service, captured } = buildService(true);
        withNotices(service, record);
        const boom = new Error('manual offer lookup failed');
        const lookups = service as unknown as {
          findOwnedManualOfferActivation: () => Promise<unknown>;
        };
        const lookup = jest.spyOn(lookups, 'findOwnedManualOfferActivation');
        lookup.mockRejectedValue(boom);

        await expect(service.upsertFromPostback(query)).rejects.toBe(boom);

        expect(lookup).toHaveBeenCalledTimes(1);
        expect(captured).toHaveLength(0);
        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith(
          expect.objectContaining({
            outcome: 'save_failed',
            reason: 'lookup_exception',
            conversion_id: '999',
            offer_id: 1,
          }),
        );
      });

      it('saves and answers exactly the same when the notice log fails', async () => {
        // #3107 D36: pins the earlier postback rule, which the brake restores.
        process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
        // A postback with no conversion time is stamped with "now", so the two
        // runs below must share one clock or they differ by a millisecond under
        // load. Only Date is faked; setImmediate stays real for the settle wait.
        jest.useFakeTimers({
          now: new Date('2026-10-21T00:00:00.000Z'),
          doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
        });
        try {
          await expectSameAnswerWhenNoticeLogFails();
        } finally {
          jest.useRealTimers();
        }
      });

      async function expectSameAnswerWhenNoticeLogFails(): Promise<void> {
        const baseline = buildService(true, undefined, {
          conversion_status: 'pending',
        });
        await expect(baseline.service.upsertFromPostback(query)).resolves.toBe(
          'upserted',
        );

        const failing = buildService(true, undefined, {
          conversion_status: 'pending',
        });
        withNotices(
          failing.service,
          jest.fn().mockRejectedValue(new Error('notice log down')),
        );
        await expect(failing.service.upsertFromPostback(query)).resolves.toBe(
          'upserted',
        );
        // Let the rejected note settle: it must not surface anywhere.
        await new Promise((resolve) => setImmediate(resolve));

        expect(failing.captured).toEqual(baseline.captured);
      }

      it('answers without waiting for a notice log that never finishes', async () => {
        // #3107 D36: pins the earlier postback rule, which the brake restores.
        process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
        const { service } = buildService(true, undefined, {
          conversion_status: 'pending',
        });
        withNotices(
          service,
          jest.fn(() => new Promise<void>(() => undefined)),
        );

        await expect(service.upsertFromPostback(query)).resolves.toBe(
          'upserted',
        );
      });

      it('answers when the notice log throws before it starts', async () => {
        const { service } = buildService(false);
        withNotices(
          service,
          jest.fn(() => {
            throw new Error('not wired');
          }),
        );

        await expect(service.upsertFromPostback(query)).resolves.toBe(
          'upserted',
        );
      });

      it('never hands the log the query string, the token or the member tag', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service } = buildService(false);
        withNotices(service, record);

        await service.upsertFromPostback({
          ...query,
          token: 'postback-secret-value',
        });

        const noted = JSON.stringify(record.mock.calls);
        expect(noted).not.toContain('postback-secret-value');
        expect(noted).not.toContain(USER_HEX);
        expect(noted).not.toMatch(/aff_sub|token|payout|sale_amount/);
      });

      it('leaves the partner re-read alone: it never notes a notice, even when the log would fail', async () => {
        const record = jest
          .fn()
          .mockRejectedValue(new Error('notice log down'));
        const { service, captured } = buildService(true, undefined, {
          conversion_status: 'pending',
        });
        withNotices(service, record);

        await expect(
          service.upsertFromAuthoritativePull(
            {
              conversion_id: 999,
              offer_id: 1,
              conversion_status: 'approved',
              aff_sub1: `user_id:${USER_HEX}`,
              payout: 5000,
              sale_amount: 5000,
            },
            'involve',
          ),
        ).resolves.not.toBeNull();

        expect(captured).toHaveLength(1);
        // A re-read is our own pull, not an Involve notice: counting it would
        // hide a postback stop from the 24-hour silence check.
        expect(record).not.toHaveBeenCalled();
      });
    });

    /**
     * #3133 F3: every Optimise and AccessTrade order notice is noted in the
     * notice log, as Involve's is. The note is bookkeeping: it is started and
     * not awaited, and nothing it does can change the save, the answer or the
     * error. The authoritative pull never notes.
     */
    describe('network postback notice log (#3133 F3)', () => {
      function withNotices(
        service: ConversionIngestService,
        record: jest.Mock,
      ): void {
        (service as unknown as { partnerNotices?: unknown }).partnerNotices = {
          record,
        };
      }

      /** An Optimise postback as its controller maps it. A fixed date keeps two runs equal. */
      function optimiseNotice(overrides: Record<string, unknown> = {}) {
        return mapOptimiseConversionToConversionPayload({
          conversionId: 'OPT-1',
          productId: 1,
          advertiserId: 77,
          uid: USER_HEX,
          status: 'pending',
          orderValue: 100,
          commission: 5,
          conversionDate: '2026-10-20T00:00:00.000Z',
          ...overrides,
        }) as Record<string, unknown>;
      }

      /** An AccessTrade postback as its controller maps it. */
      function accesstradeNotice(overrides: Record<string, unknown> = {}) {
        return mapAccesstradeConversionToConversionPayload({
          conversionId: 'ACT-1',
          campaignId: 2,
          uid: USER_HEX,
          status: 'pending',
          totalAmount: 100,
          reward: 5,
          conversionTime: '2026-10-20T00:00:00.000Z',
          ...overrides,
        }) as Record<string, unknown>;
      }

      /** An Impact notice as its controller maps it (#3111 mint-match). */
      function impactNotice(overrides: Record<string, unknown> = {}) {
        return mapImpactNoticeToConversionPayload({
          Id: 'IMP-1',
          CampaignId: 50251,
          State: 'APPROVED',
          Payout: '5',
          Amount: '100',
          Currency: 'THB',
          EventDate: '2026-10-20T00:00:00.000Z',
          SubId1: USER_HEX,
          ...overrides,
        }) as Record<string, unknown>;
      }

      /** A stored order that a reviewed release left (#3108); a postback must skip it. */
      const RELEASED_ROW = {
        conversion_status: 'pending',
        flagged: false,
        hold_release: {
          at: new Date('2026-10-01T00:00:00.000Z'),
          by: 'admin-test',
          reason: 'unmatched_attribution',
        },
      };

      it('#3133 > given an Optimise postback that is saved > then it notes saved with the partner order id and the offer id', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service } = buildService(true);
        withNotices(service, record);

        await expect(
          service.upsertFromNetworkPostback(optimiseNotice(), 'optimise'),
        ).resolves.not.toBeNull();

        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith({
          partner: 'optimise',
          outcome: 'saved',
          reason: 'pending',
          conversion_id: 'OPT-1',
          offer_id: 1,
          conversion_status: 'pending',
        });
      });

      it('#3133 > given an AccessTrade postback with no issued mint > then it notes held with the hold reason and answers the quarantined row', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service, captured } = buildService(false);
        withNotices(service, record);

        await service.upsertFromNetworkPostback(
          accesstradeNotice(),
          'accesstrade',
        );

        expect(captured[0].conversion_status).toBe('quarantined');
        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith({
          partner: 'accesstrade',
          outcome: 'held',
          reason: 'unmatched_attribution',
          conversion_id: 'ACT-1',
          offer_id: 2,
          conversion_status: 'quarantined',
        });
      });

      it('#3111 > given an Impact notice with no issued mint > then it notes dropped impact_notice_without_mint and writes nothing', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service, captured } = buildService(false);
        withNotices(service, record);

        await expect(
          service.upsertFromNetworkPostback(impactNotice(), 'impact'),
        ).resolves.toBeNull();

        expect(captured).toHaveLength(0);
        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith({
          partner: 'impact',
          outcome: 'dropped',
          reason: 'impact_notice_without_mint',
          conversion_id: 'IMP-1',
          offer_id: 50251,
        });
      });

      it('#3111 > given an Impact notice with an issued mint > then it stores pending (D36) and notes saved', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service, captured } = buildService(true);
        withNotices(service, record);

        await expect(
          service.upsertFromNetworkPostback(impactNotice(), 'impact'),
        ).resolves.not.toBeNull();

        expect(captured[0]).toMatchObject({
          conversion_status: 'pending',
          source: 'impact',
        });
        expect(record).toHaveBeenCalledWith({
          partner: 'impact',
          outcome: 'saved',
          reason: 'pending',
          conversion_id: 'IMP-1',
          offer_id: 50251,
          conversion_status: 'pending',
        });
      });

      it('#3133 > given an Optimise save that is refused > then it notes save_failed with reason refused and still answers null', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service } = buildService(true);
        withNotices(service, record);
        const store = jest.spyOn(
          service as unknown as {
            storeConversion: () => Promise<Record<string, unknown> | null>;
          },
          'storeConversion',
        );
        store.mockResolvedValue(null);

        await expect(
          service.upsertFromNetworkPostback(optimiseNotice(), 'optimise'),
        ).resolves.toBeNull();

        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith(
          expect.objectContaining({
            partner: 'optimise',
            outcome: 'save_failed',
            reason: 'refused',
            conversion_id: 'OPT-1',
            offer_id: 1,
          }),
        );
      });

      it('#3133 > given an AccessTrade save that throws > then it notes save_failed with reason ingest_exception and rethrows the same error', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service } = buildService(true);
        withNotices(service, record);
        const boom = new Error('write failed');
        const store = jest.spyOn(
          service as unknown as {
            storeConversion: () => Promise<Record<string, unknown> | null>;
          },
          'storeConversion',
        );
        store.mockRejectedValue(boom);

        await expect(
          service.upsertFromNetworkPostback(accesstradeNotice(), 'accesstrade'),
        ).rejects.toBe(boom);

        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith(
          expect.objectContaining({
            partner: 'accesstrade',
            outcome: 'save_failed',
            reason: 'ingest_exception',
            conversion_id: 'ACT-1',
            offer_id: 2,
          }),
        );
      });

      it('#3133 > given an Optimise lookup that throws before the save > then it notes save_failed with reason lookup_exception and rethrows the same error', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service, captured } = buildService(true);
        withNotices(service, record);
        const boom = new Error('issued mint lookup failed');
        jest.spyOn(service, 'hasIssuedMint').mockRejectedValue(boom);

        await expect(
          service.upsertFromNetworkPostback(optimiseNotice(), 'optimise'),
        ).rejects.toBe(boom);

        expect(captured).toHaveLength(0);
        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith(
          expect.objectContaining({
            partner: 'optimise',
            outcome: 'save_failed',
            reason: 'lookup_exception',
            conversion_id: 'OPT-1',
            offer_id: 1,
          }),
        );
      });

      it('#3133 > given an Optimise postback for a released order > then it notes dropped with reason released_row_postback and never save_failed', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service, captured } = buildService(
          true,
          undefined,
          RELEASED_ROW,
        );
        withNotices(service, record);

        await expect(
          service.upsertFromNetworkPostback(
            optimiseNotice({ status: 'approved' }),
            'optimise',
          ),
        ).resolves.toBeNull();

        expect(captured).toHaveLength(0);
        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith({
          partner: 'optimise',
          outcome: 'dropped',
          reason: 'released_row_postback',
          conversion_id: 'OPT-1',
          offer_id: 1,
        });
        expect(record).not.toHaveBeenCalledWith(
          expect.objectContaining({ outcome: 'save_failed' }),
        );
      });

      it('#3133 > given the notice log fails > then an Optimise postback saves and answers exactly the same', async () => {
        // The postback stamps "now" when it has no conversion time, so both runs
        // share one fake clock. Only Date is faked; setImmediate stays real.
        jest.useFakeTimers({
          now: new Date('2026-10-21T00:00:00.000Z'),
          doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
        });
        try {
          const baseline = buildService(true, undefined, {
            conversion_status: 'pending',
          });
          const baselineAnswer =
            await baseline.service.upsertFromNetworkPostback(
              optimiseNotice(),
              'optimise',
            );

          const failing = buildService(true, undefined, {
            conversion_status: 'pending',
          });
          withNotices(
            failing.service,
            jest.fn().mockRejectedValue(new Error('notice log down')),
          );
          const failingAnswer = await failing.service.upsertFromNetworkPostback(
            optimiseNotice(),
            'optimise',
          );
          // Let the rejected note settle: it must not surface anywhere.
          await new Promise((resolve) => setImmediate(resolve));

          expect(failingAnswer).toEqual(baselineAnswer);
          expect(failing.captured).toEqual(baseline.captured);
        } finally {
          jest.useRealTimers();
        }
      });

      it('#3133 > given a notice log that never finishes > then a network postback still answers', async () => {
        const { service } = buildService(true);
        withNotices(
          service,
          jest.fn(() => new Promise<void>(() => undefined)),
        );

        await expect(
          service.upsertFromNetworkPostback(optimiseNotice(), 'optimise'),
        ).resolves.not.toBeNull();
      });

      it('#3133 > given a notice log that throws before it starts > then a network postback still answers', async () => {
        const { service } = buildService(true);
        withNotices(
          service,
          jest.fn(() => {
            throw new Error('not wired');
          }),
        );

        await expect(
          service.upsertFromNetworkPostback(accesstradeNotice(), 'accesstrade'),
        ).resolves.not.toBeNull();
      });

      it('#3133 > given an Optimise postback that carries a token > then the notice holds no token and no member data', async () => {
        const record = jest.fn().mockResolvedValue(undefined);
        const { service } = buildService(true);
        withNotices(service, record);

        await service.upsertFromNetworkPostback(
          optimiseNotice({ token: 'postback-secret-value' }),
          'optimise',
        );

        expect(record).toHaveBeenCalledTimes(1);
        const noted = JSON.stringify(record.mock.calls);
        expect(noted).not.toContain('postback-secret-value');
        expect(noted).not.toContain(USER_HEX);
        expect(noted).not.toMatch(
          /aff_sub|token|payout|sale_amount|orderValue|commission|uid/,
        );
      });

      it('#3133 > given an authoritative pull of an Optimise order > then it never notes, even when the log would fail', async () => {
        const record = jest
          .fn()
          .mockRejectedValue(new Error('notice log down'));
        const { service, captured } = buildService(true, undefined, {
          conversion_status: 'pending',
        });
        withNotices(service, record);

        await expect(
          service.upsertFromAuthoritativePull(optimiseNotice(), 'optimise'),
        ).resolves.not.toBeNull();

        expect(captured).toHaveLength(1);
        // A re-read is our own pull, not a partner notice: counting it would
        // hide a postback stop from the partner's silence check.
        expect(record).not.toHaveBeenCalled();
      });
    });

    it('given a valid manual-offer activation receipt > accepts the postback without a matching synthetic offer id', async () => {
      // #3107 D36: pins the earlier postback rule, which the brake restores.
      process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
      const activationId = new Types.ObjectId('507f1f77bcf86cd799439014');
      const { service, captured } = buildService(
        false,
        {
          _id: activationId,
          user_id: USER_HEX,
          source: 'shop_detail_manual',
          offer_id: 116955730846111,
          provider_offer_id: 1,
          provider_merchant_id: 77,
          ...MANUAL_CATALOG_POLICY,
          expires_at: new Date(Date.now() + 60_000),
        },
        // Approving a conversion already recorded as pending (SEC-9 holds a
        // first-seen approval).
        { conversion_status: 'pending' },
      );

      await service.upsertFromPostback({
        ...query,
        aff_sub2: activationId.toHexString(),
      });

      expect(captured[0]).toMatchObject({
        conversion_status: 'approved',
        attribution_source: 'shop_detail_manual',
        activation_event_id: activationId,
        catalog_offer_id: 116955730846111,
        catalog_offer_source: 'manual',
        catalog_max_cap: 250,
        catalog_currency: 'THB',
        catalog_policy_version: 1785412800000,
      });
    });

    it('given a manual receipt bound to another provider offer > quarantines the postback', async () => {
      const activationId = new Types.ObjectId('507f1f77bcf86cd799439014');
      const { service, captured } = buildService(false, {
        _id: activationId,
        user_id: USER_HEX,
        source: 'shop_detail_manual',
        offer_id: 116955730846111,
        provider_offer_id: 2,
        provider_merchant_id: 77,
        ...MANUAL_CATALOG_POLICY,
        expires_at: new Date(Date.now() + 60_000),
      });

      await service.upsertFromPostback({
        ...query,
        aff_sub2: activationId.toHexString(),
      });

      expect(captured[0]).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'manual_activation_identity_mismatch',
      });
    });

    it('given a manual receipt whose provider merchant conflicts with the catalogue > quarantines the postback', async () => {
      const activationId = new Types.ObjectId('507f1f77bcf86cd799439014');
      const { service, captured } = buildService(false, {
        _id: activationId,
        user_id: USER_HEX,
        source: 'shop_detail_manual',
        offer_id: 116955730846111,
        provider_offer_id: 1,
        provider_merchant_id: 88,
        ...MANUAL_CATALOG_POLICY,
        expires_at: new Date(Date.now() + 60_000),
      });

      await service.upsertFromPostback({
        ...query,
        aff_sub2: activationId.toHexString(),
      });

      expect(captured[0]).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'manual_activation_identity_mismatch',
      });
    });

    it('given a manual receipt whose cap currency differs from the conversion > quarantines the postback', async () => {
      const activationId = new Types.ObjectId('507f1f77bcf86cd799439014');
      const { service, captured } = buildService(false, {
        _id: activationId,
        user_id: USER_HEX,
        source: 'shop_detail_manual',
        offer_id: 116955730846111,
        provider_offer_id: 1,
        provider_merchant_id: 77,
        ...MANUAL_CATALOG_POLICY,
        expires_at: new Date(Date.now() + 60_000),
      });

      await service.upsertFromPostback({
        ...query,
        conversion_currency: 'USD',
        aff_sub2: activationId.toHexString(),
      });

      expect(captured[0]).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'manual_activation_identity_mismatch',
      });
    });

    it('given an expired manual receipt > quarantines the postback without linking catalogue identity', async () => {
      const activationId = new Types.ObjectId('507f1f77bcf86cd799439014');
      const { service, captured } = buildService(false, {
        _id: activationId,
        user_id: USER_HEX,
        source: 'shop_detail_manual',
        offer_id: 116955730846111,
        provider_offer_id: 1,
        provider_merchant_id: 77,
        ...MANUAL_CATALOG_POLICY,
        expires_at: new Date(Date.now() - 60_000),
      });

      await service.upsertFromPostback({
        ...query,
        aff_sub2: activationId.toHexString(),
      });

      expect(captured[0]).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'manual_activation_expired',
      });
      expect(captured[0].catalog_offer_id).toBeUndefined();
      expect(captured[0].activation_event_id).toBeUndefined();
    });

    it.each([
      ['expired', new Date(Date.now() - 60_000)],
      ['deleted', null],
    ])(
      'given an exact stored manual conversion after its receipt is %s > preserves the provider status',
      async (_state, expiresAt) => {
        // #3107 D36: pins the earlier postback rule, which the brake restores.
        process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
        const activationId = new Types.ObjectId('507f1f77bcf86cd799439014');
        const persisted = {
          conversion_id: 999,
          source: 'involve',
          offer_id: 1,
          merchant_id: 77,
          aff_sub1: `user_id:${USER_HEX}`,
          attribution_source: 'shop_detail_manual',
          activation_event_id: activationId,
          ...MANUAL_CATALOG_POLICY,
        };
        const activation =
          expiresAt === null
            ? null
            : {
                _id: activationId,
                user_id: USER_HEX,
                source: 'shop_detail_manual',
                offer_id: 116955730846111,
                provider_offer_id: 1,
                provider_merchant_id: 77,
                ...MANUAL_CATALOG_POLICY,
                expires_at: expiresAt,
              };
        const { service, captured } = buildService(
          false,
          activation,
          persisted,
          true,
        );

        await service.upsertFromPostback({
          ...query,
          aff_sub2: activationId.toHexString(),
        });

        expect(captured[0]).toMatchObject({
          conversion_status: 'approved',
          attribution_source: 'shop_detail_manual',
          ...MANUAL_CATALOG_POLICY,
        });
      },
    );

    it('given a bound manual provider and an Xtra mint without a receipt > quarantines instead of downgrading policy', async () => {
      const { service, captured, deeplinkModel } = buildService(
        true,
        undefined,
        null,
        true,
      );

      await service.upsertFromPostback({
        ...query,
        aff_sub2: 'not-a-receipt',
      });

      expect(deeplinkModel.exists).not.toHaveBeenCalled();
      expect(captured[0]).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });
      expect(captured[0].catalog_offer_id).toBeUndefined();
    });

    it('given a postback with no parsable aff_sub > is quarantined without a mint lookup', async () => {
      const { service, captured, deeplinkModel } = buildService(true);
      await service.upsertFromPostback({ ...query, aff_sub: 'garbage' });
      expect(deeplinkModel.exists).not.toHaveBeenCalled();
      expect(captured[0].conversion_status).toBe('quarantined');
    });

    it('given no parsable aff_sub (hand-pasted link) > uses the unattributed reason', async () => {
      const { service, captured } = buildService(true);
      await service.upsertFromPostback({ ...query, aff_sub: '' });
      expect(captured[0].flag_reason).toBe('unattributed_manual_link');
      // #1874 — the unattributed buckets are expected volume; alerting on them
    });

    it('given a logged-out guest click > uses the guest reason, not the hand-pasted-link reason', async () => {
      // The app buckets logged-out Xtra clicks as aff_sub=user_id:guest
      // (appendUserAffSub, #711 REQ-OPEN-3). "guest" is not 24 hex, so it does
      // not parse to a user and lands in the same no-parsable-user branch as an
      // admin-pasted partner link. Those are different ops follow-ups — chase a
      // brand's missing mintable link vs. accept that anonymous traffic
      // converts — and guest volume is the larger of the two, so sharing one
      // label would bury the brand-config signal it exists to surface.
      const { service, captured } = buildService(true);
      await service.upsertFromPostback({ ...query, aff_sub: 'user_id:guest' });
      expect(captured[0].conversion_status).toBe('quarantined');
      expect(captured[0].flag_reason).toBe('unattributed_guest_click');
    });

    it('given a parsable user with no mint (forgery) > uses the mismatch reason', async () => {
      const { service, captured } = buildService(false);
      await service.upsertFromPostback(query);
      expect(captured[0].flag_reason).toBe('unmatched_attribution');
    });

    it('given a late postback with a parsable member, no mint, and no Xtra click > stays unmatched_attribution (#1874)', async () => {
      // The issue body blamed offer 4648 on 2026-08-03. Those six rows were
      // late postbacks of older orders across several offers — not a new 4648
      // wave. Pre-#711 Xtra reused a shared link and wrote no mint. Without a
      // mint AND without an involve_xtra_click row, the receipt gate
      // fail-closes. Pin that the Aug 3 window is this signature, not an
      // offer-identity exception.
      const { service, captured, deeplinkModel } = buildService(false);
      await service.upsertFromPostback({
        ...query,
        datetime_conversion: '2026-08-03 12:00:00',
      });
      expect(deeplinkModel.exists).toHaveBeenCalled();
      expect(captured[0].flag_reason).toBe('unmatched_attribution');
    });

    it('given a forged postback > the quarantined row cannot match the approved balance filter', async () => {
      const { service, captured } = buildService(false);
      await service.upsertFromPostback(query);
      expect(captured[0].conversion_status).not.toBe('approved');
    });

    it('given a legacy mint row with no `source` field > still counts as an issued mint and stays approved', async () => {
      // #3107 D36: pins the earlier postback rule, which the brake restores.
      process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
      // Deeplink rows minted before the `source` field existed (commit
      // c6524b0d, 2026-07-13) have no `source` key at all — not `source: null`,
      // simply absent. `findOne({ source: 'involve' })` never matches a
      // missing key, so a naive equality predicate would quarantine every
      // legacy-minted conversion as an unmatched/forged claim.
      const legacyDeeplink = {
        user_id: new Types.ObjectId(USER_HEX),
        offer_id: 1,
        merchant_id: 77,
      };
      const captured: Record<string, unknown>[] = [];
      const conversionModel = {
        // The approval of a conversion already recorded as pending; a
        // first-seen approval is held instead (SEC-9).
        findOne: jest.fn(() =>
          queryReturning({ conversion_status: 'pending' }),
        ),
        updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
        findOneAndUpdate: jest.fn(
          (_f: unknown, doc: Record<string, unknown>) => {
            captured.push(doc);
            return { exec: () => Promise.resolve(doc) };
          },
        ),
      };
      const offerModel = {
        findOne: (filter: Record<string, unknown>) => ({
          select: () => ({
            lean: () =>
              Promise.resolve(
                filter.source === 'manual' ? null : { merchant_id: 77 },
              ),
          }),
        }),
      };
      const deeplinkModel = {
        exists: jest.fn((filter: Record<string, unknown>) =>
          Promise.resolve(
            matchesMongoFilter(filter, legacyDeeplink)
              ? { _id: 'legacy-dl' }
              : null,
          ),
        ),
      };
      const service = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        new MongoConversionIngestAdapter(
          offerModel as never,
          deeplinkModel as never,
          conversionModel as never,
          undefined as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        undefined,
        undefined,
      );

      await service.upsertFromPostback(query);

      expect(deeplinkModel.exists).toHaveBeenCalled();
      expect(captured[0].conversion_status).toBe('approved');
      expect(captured[0].flagged).toBeUndefined();
    });

    it('given an Xtra click-registration row instead of a mint > counts as attributable and stays approved', async () => {
      // #3107 D36: pins the earlier postback rule, which the brake restores.
      process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
      // Involve Xtra "Shop Now" deliberately never mints (#711 REQ-ATTR-1 — the
      // /deeplink/generate cap), so there is no `source: 'involve'` deeplink to
      // find. `POST /involve/xtra-click` records the click under its own source
      // instead, and that row is what makes a legitimate Xtra purchase
      // attributable rather than quarantined as a forgery.
      const xtraClickRow = {
        user_id: new Types.ObjectId(USER_HEX),
        offer_id: 1,
        merchant_id: 77,
        source: XTRA_CLICK_SOURCE,
      };
      const captured: Record<string, unknown>[] = [];
      const conversionModel = {
        // The approval of a conversion already recorded as pending; a
        // first-seen approval is held instead (SEC-9).
        findOne: jest.fn(() =>
          queryReturning({ conversion_status: 'pending' }),
        ),
        updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
        findOneAndUpdate: jest.fn(
          (_f: unknown, doc: Record<string, unknown>) => {
            captured.push(doc);
            return { exec: () => Promise.resolve(doc) };
          },
        ),
      };
      const offerModel = {
        findOne: (filter: Record<string, unknown>) => ({
          select: () => ({
            lean: () =>
              Promise.resolve(
                filter.source === 'manual' ? null : { merchant_id: 77 },
              ),
          }),
        }),
      };
      const deeplinkModel = {
        exists: jest.fn((filter: Record<string, unknown>) =>
          Promise.resolve(
            matchesMongoFilter(filter, xtraClickRow)
              ? { _id: 'xtra-click' }
              : null,
          ),
        ),
      };
      const service = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        new MongoConversionIngestAdapter(
          offerModel as never,
          deeplinkModel as never,
          conversionModel as never,
          undefined as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        undefined,
        undefined,
        undefined,
      );

      await service.upsertFromPostback(query);

      expect(captured[0].conversion_status).toBe('approved');
      expect(captured[0].flagged).toBeUndefined();
    });

    it('given a forged postback routed through the lifecycle service (production path) > the projected status is still quarantined', async () => {
      const lifecycleCaptured: Record<string, unknown>[] = [];
      const lifecycleStub = {
        ingest: jest.fn((doc: Record<string, unknown>) => {
          lifecycleCaptured.push(doc);
          return Promise.resolve({ outcome: 'applied' });
        }),
      };
      const conversionModel = {
        findOne: jest.fn(() => queryReturning(null)),
        updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
        findOneAndUpdate: jest.fn(),
      };
      const offerModel = {
        findOne: () => ({
          select: () => ({ lean: () => Promise.resolve({ merchant_id: 77 }) }),
        }),
      };
      const deeplinkModel = { exists: jest.fn(() => Promise.resolve(null)) };
      const service = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        new MongoConversionIngestAdapter(
          offerModel as never,
          deeplinkModel as never,
          conversionModel as never,
          undefined as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        lifecycleStub as never,
        undefined,
      );

      await service.upsertFromPostback(query);

      // InvolveModule imports QuestTaskEngineModule, which provides
      // QuestConversionLifecycleService — so in production the @Optional()
      // lifecycleService IS injected, and upsertConversion routes through
      // `this.lifecycleService.ingest(...)` instead of
      // `conversionModel.findOneAndUpdate`. This test exercises that branch
      // directly so the quarantine guarantee is pinned on the writer
      // production actually uses, not only on the DI-less fallback.
      expect(lifecycleStub.ingest).toHaveBeenCalled();
      expect(lifecycleCaptured[0].conversion_status).toBe('quarantined');
      expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given lifecycle quarantines an attribution replay > suppresses cashback acceptance side effects', async () => {
      const lifecycleStub = {
        ingest: jest.fn().mockResolvedValue({ outcome: 'quarantined' }),
      };
      const localNotifications = {
        dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
      };
      const provisionalScore = {
        enabledForIngestion: jest.fn().mockReturnValue(true),
        enqueuePersistedConversion: jest.fn(),
      };
      const inlineConversionModel = {
        findOne: jest.fn(() => queryReturning(null)),
        updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
        findOneAndUpdate: jest.fn(),
      };
      const localService = new ConversionIngestService(
        inlineConversionModel as never,
        {
          findOne: () => ({
            select: () => ({
              lean: () => Promise.resolve({ merchant_id: 77 }),
            }),
          }),
        } as never,
        new MongoConversionIngestAdapter(
          {
            findOne: () => ({
              select: () => ({
                lean: () => Promise.resolve({ merchant_id: 77 }),
              }),
            }),
          } as never,
          { exists: jest.fn().mockResolvedValue({ _id: 'issued' }) } as never,
          inlineConversionModel as never,
          undefined as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        lifecycleStub as never,
        undefined,
        localNotifications as never,
        undefined,
        provisionalScore as never,
      );

      await expect(
        localService.upsertFromPostback({
          ...query,
          status: 'pending',
          offer_name: 'Shop',
        }),
      ).resolves.toBe('upserted');

      expect(localNotifications.dispatch).not.toHaveBeenCalled();
      expect(
        provisionalScore.enqueuePersistedConversion,
      ).not.toHaveBeenCalled();
    });

    it('given a postback that is BOTH out-of-range AND unmatched > quarantine wins but the amount-range signal survives in raw', async () => {
      // Seam between Task 2 (amount bounds-checking in the mapper) and Task 1
      // (attribution quarantine): the mapper already stamps
      // flag_reason: 'amount_out_of_range' before this guard ever runs, since
      // payout magnitude here (99999999999) exceeds MAX_CONVERSION_AMOUNT.
      // The row must still land quarantined (unmatched_attribution is the
      // primary, balance-relevant reason), but the out-of-range diagnostic
      // must not be silently lost for ops review.
      const { service, captured } = buildService(false);
      await service.upsertFromPostback({ ...query, payout: '99999999999' });

      expect(captured[0].conversion_status).toBe('quarantined');
      expect(captured[0].flag_reason).toBe('unmatched_attribution');
      expect(
        (captured[0].raw as Record<string, unknown>).original_flag_reason,
      ).toBe('amount_out_of_range');
    });

    it('given a matched mint with an out-of-range payout > still quarantines (soft flag alone is not balance-safe)', async () => {
      const { service, captured } = buildService(true);
      await service.upsertFromPostback({ ...query, payout: '99999999999' });

      expect(captured[0].conversion_status).toBe('quarantined');
      expect(captured[0].flag_reason).toBe('amount_out_of_range');
      expect(captured[0].conversion_status).not.toBe('approved');
    });

    it('given a matched mint with offer_name=reward_conversion_quest > quarantines forged quest reward naming', async () => {
      const { service, captured } = buildService(true);
      await service.upsertFromPostback({
        ...query,
        offer_name: 'reward_conversion_quest',
      });

      expect(captured[0].conversion_status).toBe('quarantined');
      expect(captured[0].flag_reason).toBe('forged_quest_reward_name');
    });
  });

  // ---------------------------------------------------------------------------
  // Phase D — per-click aff_sub2 → activation event linkage.
  //
  // GototrackService pre-generates an ObjectId per activation, appends it to the
  // click URL as `aff_sub2`, and stores the decorated link on the activation row.
  // Involve echoes `aff_sub2` back on the conversion postback. On ingest we
  // resolve that id back to the activation event so the conversion carries an
  // auditable `attribution_source: 'gototrack'` + activation_event_id — and if
  // the activation's user does NOT match the aff_sub1 user, we flag the row
  // (mismatch is a forgery/replay signal, not a credit).
  // ---------------------------------------------------------------------------
  describe('upsertConversion > gototrack aff_sub2 attribution linkage', () => {
    const USER_HEX = '68bf99fed9667685c1637607';
    const OTHER_USER_HEX = '68bf99fed9667685c1637608';
    const ACTIVATION_HEX = '507f1f77bcf86cd799439014';

    type ActivationRow = {
      _id: Types.ObjectId;
      user_id: string;
      merchant_id: string;
      source?: string;
      expires_at?: Date;
      offer_id?: number;
      provider_offer_id?: number;
      provider_merchant_id?: number;
      catalog_offer_id?: number;
      catalog_offer_source?: 'manual';
      catalog_max_cap?: number;
      catalog_currency?: string;
      catalog_policy_version?: number;
    } | null;

    function buildServiceWithActivations(
      lookup: (id: string) => ActivationRow,
      persistedConversion: Record<string, unknown> | null = null,
      manualProviderBound = false,
    ) {
      const captured: Record<string, unknown>[] = [];
      const conversionModel = {
        findOne: jest.fn(() => {
          const query = {
            select: () => query,
            lean: () => Promise.resolve(persistedConversion),
          };
          return query;
        }),
        updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
        findOneAndUpdate: jest.fn(
          (_f: unknown, doc: Record<string, unknown>) => {
            captured.push(doc);
            return { exec: () => Promise.resolve(doc) };
          },
        ),
      };
      const offerModel = {
        findOne: (filter: Record<string, unknown>) => {
          const row =
            filter.source === 'manual'
              ? manualProviderBound
                ? { _id: 'manual-binding' }
                : null
              : { merchant_id: 77 };
          return {
            select: () => ({ lean: () => Promise.resolve(row) }),
          };
        },
      };
      const deeplinkModel = {
        exists: jest.fn(() => Promise.resolve({ _id: 'dl1' })),
      };
      const activationEventModel = {
        findOne: jest.fn((filter: { _id?: unknown }) => ({
          lean: () =>
            Promise.resolve(
              lookup(
                String(
                  (filter?._id as Types.ObjectId)?.toString?.() ?? filter?._id,
                ),
              ),
            ),
        })),
      };
      // Positional args must line up with the ConversionIngestService
      // constructor. The activation lookup is threaded in as an additional
      // @Optional() dependency after the notification service.
      const service = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        new MongoConversionIngestAdapter(
          offerModel as never,
          deeplinkModel as never,
          conversionModel as never,
          activationEventModel as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        undefined,
        undefined,
        undefined,
        activationEventModel as never,
      );
      return { service, captured, activationEventModel };
    }

    const postback = (overrides: Record<string, string> = {}) => ({
      conversion_id: '9200',
      offer_id: '1',
      status: 'paid',
      aff_sub: `user_id:${USER_HEX}`,
      aff_sub2: ACTIVATION_HEX,
      payout: '50',
      sale_amount: '500',
      ...overrides,
    });

    it('upsertConversion > given aff_sub2 resolving to an activation for the same user > then attribution_source is gototrack', async () => {
      // #3107 D36: pins the earlier postback rule, which the brake restores.
      process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
      const { service, captured, activationEventModel } =
        buildServiceWithActivations(
          (id) =>
            id === ACTIVATION_HEX
              ? {
                  _id: new Types.ObjectId(ACTIVATION_HEX),
                  user_id: USER_HEX,
                  merchant_id: 'shopee-th',
                }
              : null,
          // Approving a conversion already recorded as pending (SEC-9 holds a
          // first-seen approval).
          { conversion_status: 'pending' },
        );

      await service.upsertFromPostback(postback());

      // The row must NOT be flagged — same user across aff_sub1 and the
      // activation binding is exactly the receipt Phase D was built to give.
      expect(captured[0].conversion_status).toBe('approved');
      expect(captured[0].flagged).toBeUndefined();
      expect(captured[0].attribution_source).toBe('gototrack');
      expect(String(captured[0].activation_event_id)).toBe(ACTIVATION_HEX);
      expect(activationEventModel.findOne).toHaveBeenCalled();
    });

    it('upsertConversion > given aff_sub2 belonging to a different user > then it flags rather than credits', async () => {
      // Attacker replays another user's aff_sub2 on their own click. The row
      // must land quarantined — never approved — because the activation
      // record binds a DIFFERENT user than the one aff_sub1 claims.
      const { service, captured } = buildServiceWithActivations((id) =>
        id === ACTIVATION_HEX
          ? {
              _id: new Types.ObjectId(ACTIVATION_HEX),
              user_id: OTHER_USER_HEX,
              merchant_id: 'shopee-th',
            }
          : null,
      );

      await service.upsertFromPostback(postback());

      expect(captured[0].conversion_status).not.toBe('approved');
      expect(captured[0].flagged).toBe(true);
      // Distinct flag reason so ops can triage a replay/forgery apart from
      // ordinary unattributed traffic.
      expect(captured[0].flag_reason).toBe('activation_user_mismatch');
      // #5305: the system's own flag says so.
      expect(captured[0].flag_source).toBe('system');
      // The mismatched activation id survives in raw so ops can reconstruct
      // which record was replayed against which user.
      expect((captured[0].raw as Record<string, unknown>).aff_sub2).toBe(
        ACTIVATION_HEX,
      );
    });

    it('upsertConversion > given aff_sub2 that is not a valid ObjectId > then leaves attribution_source unset (no lookup)', async () => {
      // Only 24-hex candidates are activation-event ids. Any other shape is
      // either legacy traffic or a garbage claim, and must not spend a Mongo
      // lookup on every postback.
      const { service, captured, activationEventModel } =
        buildServiceWithActivations(() => null);

      await service.upsertFromPostback(postback({ aff_sub2: 'not-hex' }));

      expect(activationEventModel.findOne).not.toHaveBeenCalled();
      expect(captured[0].attribution_source).toBeUndefined();
      expect(captured[0].activation_event_id).toBeUndefined();
    });

    it('upsertConversion > given aff_sub2 with no matching activation > then quarantines even when a regular mint exists', async () => {
      // A 24-hex aff_sub2 is GoGoCash activation-receipt syntax. Once a manual
      // receipt expires and Mongo deletes it, allowing a regular provider mint
      // to carry the row would silently fall back to the wrong catalogue cap.
      const { service, captured } = buildServiceWithActivations(() => null);

      await service.upsertFromPostback(postback());

      expect(captured[0]).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'activation_receipt_unresolved',
      });
      expect(captured[0].attribution_source).toBeUndefined();
      expect(captured[0].activation_event_id).toBeUndefined();
    });

    it('upsertConversion > given an expired manual receipt from authoritative pull > then quarantines it', async () => {
      const { service, captured } = buildServiceWithActivations(() => ({
        _id: new Types.ObjectId(ACTIVATION_HEX),
        user_id: USER_HEX,
        merchant_id: '116955730846111',
        source: 'shop_detail_manual',
        offer_id: 116955730846111,
        provider_offer_id: 1,
        provider_merchant_id: 77,
        ...MANUAL_CATALOG_POLICY,
        expires_at: new Date(Date.now() - 60_000),
      }));

      await service.upsertConversion({
        ...postback(),
        aff_sub1: `user_id:${USER_HEX}`,
        merchant_id: 77,
        offer_id: 1,
        conversion_status: 'approved',
      });

      expect(captured[0]).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'manual_activation_expired',
      });
      expect(captured[0].catalog_offer_id).toBeUndefined();
      expect(captured[0].activation_event_id).toBeUndefined();
    });

    it('upsertConversion > given a deleted activation receipt from authoritative pull > then quarantines it', async () => {
      const { service, captured } = buildServiceWithActivations(() => null);

      await service.upsertConversion({
        ...postback(),
        aff_sub1: `user_id:${USER_HEX}`,
        merchant_id: 77,
        offer_id: 1,
        conversion_status: 'approved',
      });

      expect(captured[0]).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'activation_receipt_unresolved',
      });
      expect(captured[0].activation_event_id).toBeUndefined();
    });

    it.each([undefined, 'not-hex'])(
      'upsertConversion > given a bound manual provider and receipt %s > then authoritative pull cannot downgrade the policy',
      async (affSub2) => {
        const { service, captured } = buildServiceWithActivations(
          () => null,
          null,
          true,
        );

        await service.upsertConversion({
          ...postback(affSub2 === undefined ? {} : { aff_sub2: affSub2 }),
          ...(affSub2 === undefined ? { aff_sub2: undefined } : {}),
          aff_sub1: `user_id:${USER_HEX}`,
          merchant_id: 77,
          offer_id: 1,
          conversion_status: 'approved',
        });

        expect(captured[0]).toMatchObject({
          conversion_status: 'quarantined',
          flag_reason: 'manual_activation_receipt_required',
        });
        expect(captured[0].catalog_offer_id).toBeUndefined();
      },
    );

    it.each([undefined, 0, Number.NaN])(
      'upsertConversion > given a bound manual provider with merchant %p and no receipt > then missing merchant cannot bypass policy',
      async (merchantId) => {
        const { service, captured } = buildServiceWithActivations(
          () => null,
          null,
          true,
        );

        await service.upsertConversion({
          ...postback(),
          aff_sub2: undefined,
          aff_sub1: `user_id:${USER_HEX}`,
          merchant_id: merchantId,
          offer_id: 1,
          conversion_status: 'approved',
        });

        expect(captured[0]).toMatchObject({
          conversion_status: 'quarantined',
          flag_reason: 'manual_activation_receipt_required',
        });
      },
    );

    it('upsertConversion > given an exact stored manual conversion and omitted receipt > then authoritative status recovery is allowed', async () => {
      const persisted = {
        conversion_id: 9200,
        source: 'involve',
        offer_id: 1,
        merchant_id: 77,
        aff_sub1: `user_id:${USER_HEX}`,
        attribution_source: 'shop_detail_manual',
        activation_event_id: new Types.ObjectId(ACTIVATION_HEX),
        ...MANUAL_CATALOG_POLICY,
      };
      const { service, captured } = buildServiceWithActivations(
        () => null,
        persisted,
        true,
      );

      await service.upsertConversion({
        ...postback(),
        aff_sub2: undefined,
        aff_sub1: `user_id:${USER_HEX}`,
        merchant_id: 77,
        offer_id: 1,
        conversion_status: 'approved',
        currency: 'THB',
      });

      expect(captured[0]).toMatchObject({
        conversion_status: 'approved',
        attribution_source: 'shop_detail_manual',
        ...MANUAL_CATALOG_POLICY,
      });
      expect(String(captured[0].activation_event_id)).toBe(ACTIVATION_HEX);
    });

    it.each([undefined, 'not-hex', ACTIVATION_HEX])(
      'upsertConversion > given an Optimise conversion with colliding ids and aff_sub2 %s > then manual Involve policy does not apply',
      async (affSub2) => {
        const { service, captured, activationEventModel } =
          buildServiceWithActivations(() => null, null, true);

        await service.upsertConversion({
          ...postback(),
          source: 'optimise',
          aff_sub2: affSub2,
          aff_sub1: `user_id:${USER_HEX}`,
          merchant_id: 77,
          offer_id: 1,
          conversion_status: 'approved',
        });

        expect(captured[0]).toMatchObject({
          source: 'optimise',
          conversion_status: 'approved',
        });
        expect(captured[0].flagged).toBeUndefined();
        expect(activationEventModel.findOne).not.toHaveBeenCalled();
      },
    );

    it('upsertConversion > given a verified stored receipt after TTL deletion > then preserves policy and applies the status update', async () => {
      const { service, captured } = buildServiceWithActivations(() => null, {
        conversion_id: 9200,
        source: 'involve',
        offer_id: 1,
        merchant_id: 77,
        aff_sub1: `user_id:${USER_HEX}`,
        attribution_source: 'shop_detail_manual',
        activation_event_id: new Types.ObjectId(ACTIVATION_HEX),
        ...MANUAL_CATALOG_POLICY,
      });

      await service.upsertConversion({
        ...postback(),
        aff_sub1: `user_id:${USER_HEX}`,
        merchant_id: 77,
        offer_id: 1,
        conversion_status: 'approved',
        currency: 'THB',
      });

      expect(captured[0]).toMatchObject({
        conversion_status: 'approved',
        attribution_source: 'shop_detail_manual',
        ...MANUAL_CATALOG_POLICY,
      });
      expect(String(captured[0].activation_event_id)).toBe(ACTIVATION_HEX);
    });

    it('upsertConversion > given a different stored activation after TTL deletion > then quarantines the replay', async () => {
      const { service, captured } = buildServiceWithActivations(() => null, {
        conversion_id: 9200,
        source: 'involve',
        offer_id: 1,
        merchant_id: 77,
        aff_sub1: `user_id:${USER_HEX}`,
        attribution_source: 'shop_detail_manual',
        activation_event_id: new Types.ObjectId('507f1f77bcf86cd799439015'),
        ...MANUAL_CATALOG_POLICY,
      });

      await service.upsertConversion({
        ...postback(),
        aff_sub1: `user_id:${USER_HEX}`,
        merchant_id: 77,
        offer_id: 1,
        conversion_status: 'approved',
        currency: 'THB',
      });

      expect(captured[0]).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'activation_receipt_unresolved',
      });
    });

    it('upsertConversion > given an expired receipt and its verified stored conversion > then reuses the write-once policy', async () => {
      const persisted = {
        conversion_id: 9200,
        source: 'involve',
        offer_id: 1,
        merchant_id: 77,
        aff_sub1: `user_id:${USER_HEX}`,
        attribution_source: 'shop_detail_manual',
        activation_event_id: new Types.ObjectId(ACTIVATION_HEX),
        ...MANUAL_CATALOG_POLICY,
      };
      const { service, captured } = buildServiceWithActivations(
        () => ({
          _id: new Types.ObjectId(ACTIVATION_HEX),
          user_id: USER_HEX,
          merchant_id: '116955730846111',
          source: 'shop_detail_manual',
          offer_id: 116955730846111,
          provider_offer_id: 1,
          provider_merchant_id: 77,
          ...MANUAL_CATALOG_POLICY,
          expires_at: new Date(Date.now() - 60_000),
        }),
        persisted,
      );

      await service.upsertConversion({
        ...postback(),
        aff_sub1: `user_id:${USER_HEX}`,
        merchant_id: 77,
        offer_id: 1,
        conversion_status: 'approved',
        currency: 'THB',
      });

      expect(captured[0]).toMatchObject({
        conversion_status: 'approved',
        ...MANUAL_CATALOG_POLICY,
      });
    });

    it('upsertConversion > given a deleted receipt replayed as another user > then refuses stored-policy recovery', async () => {
      const { service, captured } = buildServiceWithActivations(() => null, {
        conversion_id: 9200,
        source: 'involve',
        offer_id: 1,
        merchant_id: 77,
        aff_sub1: `user_id:${USER_HEX}`,
        attribution_source: 'shop_detail_manual',
        activation_event_id: new Types.ObjectId(ACTIVATION_HEX),
        ...MANUAL_CATALOG_POLICY,
      });

      await service.upsertConversion({
        ...postback(),
        aff_sub1: `user_id:${OTHER_USER_HEX}`,
        merchant_id: 77,
        offer_id: 1,
        conversion_status: 'approved',
        currency: 'THB',
      });

      expect(captured[0]).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'activation_receipt_unresolved',
      });
    });
  });

  // ---------------------------------------------------------------------------
  // cashback.tracked notification.
  //
  // Deliberately wired to the POSTBACK path only, never to upsertConversion.
  // The postback is the live "we just saw your purchase" moment; upsertConversion
  // is also the authoritative-pull/cron reconciliation path, and a backfill pass
  // over historical pending rows there would email thousands of members at once
  // about purchases they made months ago.
  // ---------------------------------------------------------------------------
  describe('cashback.tracked notification', () => {
    const trackedPostback = (overrides: Record<string, string> = {}) => ({
      conversion_id: '9100',
      offer_id: '100',
      offer_name: 'Shopee',
      datetime_conversion: '2026-06-01 10:00:00',
      payout_local: '42.5',
      sale_amount_local: '500',
      conversion_currency: 'THB',
      aff_sub: `user_id:${HEX24}`,
      status: 'pending',
      ...overrides,
    });

    // #3107: these tests own PAID_ONLY_WITHDRAW_FROM, so a value in the shell
    // or an .env file cannot change what they see.
    const savedPaidOnlyFrom = process.env.PAID_ONLY_WITHDRAW_FROM;
    const CUT_OVER = '2026-11-10T00:00:00+07:00';
    beforeEach(() => {
      delete process.env.PAID_ONLY_WITHDRAW_FROM;
    });
    afterEach(() => {
      if (savedPaidOnlyFrom === undefined) {
        delete process.env.PAID_ONLY_WITHDRAW_FROM;
      } else {
        process.env.PAID_ONLY_WITHDRAW_FROM = savedPaidOnlyFrom;
      }
    });

    it('given a pending postback for a known user > then dispatches cashback.tracked keyed on the conversion id', async () => {
      await service.upsertFromPostback(trackedPostback());

      expect(notifications.dispatch).toHaveBeenCalledWith({
        userId: HEX24,
        event: 'cashback.tracked',
        occurrenceId: 'involve:conversion:9100',
        vars: {
          amount: '42.50',
          currency: 'THB',
          merchant: 'Shopee',
          reference: '9100',
        },
      });
    });

    it('given a payout past 2 decimals > then the notice prints it cut, never rounded (#3106)', async () => {
      await service.upsertFromPostback(
        trackedPostback({ payout_local: '24.958', conversion_id: '9110' }),
      );

      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'cashback.tracked',
          vars: expect.objectContaining({ amount: '24.95' }),
        }),
      );
    });

    it("given the paid-only cut-over is set and a pending Involve postback > then the tracked notice says the cashback waits for the store's payment, even for a purchase made before the cut-over (#3107)", async () => {
      process.env.PAID_ONLY_WITHDRAW_FROM = CUT_OVER;

      await service.upsertFromPostback(
        trackedPostback({ conversion_id: '9120' }),
      );

      expect(notifications.dispatch).toHaveBeenCalledWith({
        userId: HEX24,
        event: 'cashback.tracked',
        occurrenceId: 'involve:conversion:9120',
        vars: {
          amount: '42.50',
          currency: 'THB',
          merchant: 'Shopee',
          reference: '9120',
          withdrawableWhen: 'partner_paid',
        },
      });
    });

    it.each([[''], ['   '], ['10 Nov please']])(
      "given the paid-only cut-over is %p > then the tracked vars are exactly today's",
      async (value) => {
        const warn = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        process.env.PAID_ONLY_WITHDRAW_FROM = value;

        await service.upsertFromPostback(
          trackedPostback({ conversion_id: '9121' }),
        );

        expect(notifications.dispatch).toHaveBeenCalledWith({
          userId: HEX24,
          event: 'cashback.tracked',
          occurrenceId: 'involve:conversion:9121',
          vars: {
            amount: '42.50',
            currency: 'THB',
            merchant: 'Shopee',
            reference: '9121',
          },
        });
        expect(notifications.dispatch.mock.calls[0][0].vars).not.toHaveProperty(
          'withdrawableWhen',
        );
        warn.mockRestore();
      },
    );

    it.each([['approved'], ['paid']])(
      'given the paid-only cut-over is set and a %s postback > then no member notice is sent (#3107)',
      async (status) => {
        process.env.PAID_ONLY_WITHDRAW_FROM = CUT_OVER;

        await service.upsertFromPostback(
          trackedPostback({ status, conversion_id: '9122' }),
        );

        expect(notifications.dispatch).not.toHaveBeenCalled();
      },
    );

    it('given an already-approved postback > then no tracked notification is dispatched', async () => {
      // The approved transition has no member notice until a correct "confirmed"
      // notice is built (#3100 follow-up). Sending "we tracked it, it becomes
      // withdrawable once the store confirms" for a row that is ALREADY confirmed
      // would be a lie about the state of the member's money.
      await service.upsertFromPostback(
        trackedPostback({ status: 'approved', conversion_id: '9101' }),
      );

      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given a pending postback with no resolvable user > then no notification is dispatched', async () => {
      await service.upsertFromPostback(
        trackedPostback({ aff_sub: 'not-a-user-ref', conversion_id: '9102' }),
      );

      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given the notification transport throws > then the postback is still accepted', async () => {
      // Blast radius: Involve retries a non-2xx postback. A mail outage must not
      // make us re-ingest the same conversion on a retry loop.
      notifications.dispatch.mockRejectedValue(new Error('mail exploded'));

      await expect(
        service.upsertFromPostback(trackedPostback({ conversion_id: '9103' })),
      ).resolves.toBe('upserted');
      expect(conversionModel.findOneAndUpdate).toHaveBeenCalled();
    });

    it('given a pending postback whose user+offer has NO issued mint > then no notification is dispatched', async () => {
      // Merge seam between the attribution quarantine and this notification.
      // A postback carries an attacker-controlled aff_sub, so anyone holding a
      // leaked postback token could otherwise mail an arbitrary member a fake
      // "we tracked your purchase" for a purchase that never happened. The
      // quarantine rewrites conversion_status to 'quarantined', which must fail
      // the `pending` gate — so upsertFromPostback has to hand
      // notifyCashbackTracked the GUARDED payload, not the raw mapped one.
      deeplinkModel.exists.mockResolvedValue(null);

      await expect(
        service.upsertFromPostback(trackedPostback({ conversion_id: '9104' })),
      ).resolves.toBe('upserted');

      expect(notifications.dispatch).not.toHaveBeenCalled();
      // The row still persists for ops review — quarantine, not silent drop.
      expect(conversionModel.findOneAndUpdate).toHaveBeenCalled();
    });

    it('uses the post-linkage quarantine for analytics and notification side effects', async () => {
      const activationId = new Types.ObjectId('507f1f77bcf86cd799439014');
      const persisted: Record<string, unknown>[] = [];
      const localConversionModel = {
        findOne: jest.fn(() => queryReturning(null)),
        updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
        findOneAndUpdate: jest.fn(
          (_filter: unknown, doc: Record<string, unknown>) => {
            persisted.push(doc);
            return Promise.resolve(doc);
          },
        ),
      };
      const localOfferModel = {
        findOne: jest.fn(() => ({
          select: () => ({
            lean: () => Promise.resolve({ merchant_id: 77 }),
          }),
        })),
      };
      const localDeeplinkModel = {
        exists: jest.fn().mockResolvedValue({ _id: 'issued-mint' }),
      };
      const activation = {
        _id: activationId,
        user_id: HEX24,
        source: 'shop_detail_manual',
        offer_id: 116955730846111,
        provider_offer_id: 100,
        provider_merchant_id: 88,
        ...MANUAL_CATALOG_POLICY,
        expires_at: new Date(Date.now() + 60_000),
      };
      const localActivationModel = {
        findOne: jest.fn(() => ({
          select: () => ({
            lean: () => Promise.resolve(activation),
          }),
          lean: () => Promise.resolve(activation),
        })),
      };
      const localAnalytics = {
        capture: jest.fn().mockResolvedValue(undefined),
      };
      const localNotifications = {
        dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
      };
      const localService = new ConversionIngestService(
        localConversionModel as never,
        localOfferModel as never,
        new MongoConversionIngestAdapter(
          localOfferModel as never,
          localDeeplinkModel as never,
          localConversionModel as never,
          localActivationModel as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        undefined,
        localAnalytics as never,
        localNotifications as never,
        localActivationModel as never,
      );

      await expect(
        localService.upsertFromPostback(
          trackedPostback({
            aff_sub2: activationId.toHexString(),
            conversion_id: '9105',
          }),
        ),
      ).resolves.toBe('upserted');

      expect(persisted[0]).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'manual_activation_identity_mismatch',
      });
      expect(localNotifications.dispatch).not.toHaveBeenCalled();
      expect(localAnalytics.capture).toHaveBeenCalledWith(
        'conversion_recorded',
        expect.objectContaining({ userId: HEX24 }),
        expect.objectContaining({ status: 'quarantined' }),
      );
    });

    // #3107 (review L3 of #4479): the notice follows the lifecycle's verdict on
    // this postback's write, not the status the postback carries. The service
    // is built positionally with the lifecycle and notifications wired.
    describe('a notice the stored order did not take (#3107)', () => {
      const withLifecycle = (verdict: Record<string, unknown>) => {
        const lifecycle = { ingest: jest.fn().mockResolvedValue(verdict) };
        const svc = new ConversionIngestService(
          conversionModel as never,
          offerModel as never,
          new MongoConversionIngestAdapter(
            offerModel as never,
            deeplinkModel as never,
            conversionModel as never,
            undefined as never,
            undefined as never,
            userModel as never,
          ),
          userModel as never,
          lifecycle as never,
          analytics as never,
          notifications as never,
        );
        return { lifecycle, svc };
      };
      // What the forward-only guard returns for a late pending postback over a
      // stored approved order (conversion-lifecycle.service.ts recordIgnoredRegression).
      const REFUSED_LATE_PENDING = {
        outcome: 'ignored_regression',
        from_status: 'approved',
        to_status: 'pending',
        high_water_version: 0,
        ignore_reason: 'status_regression_ignored',
      };

      it.each([
        ['unset', undefined],
        ['set', CUT_OVER],
      ])(
        'given the paid-only cut-over is %s and the forward-only guard refuses a late pending postback for an approved order > then no tracked notice is sent',
        async (_label, cutOver) => {
          if (cutOver !== undefined) {
            process.env.PAID_ONLY_WITHDRAW_FROM = cutOver;
          }
          const { lifecycle, svc } = withLifecycle(REFUSED_LATE_PENDING);

          await expect(
            svc.upsertFromPostback(trackedPostback({ conversion_id: '9130' })),
          ).resolves.toBe('upserted');

          expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
          expect(lifecycle.ingest).toHaveBeenCalledWith(
            expect.objectContaining({ conversion_status: 'pending' }),
            { adapter: 'postback', authoritative: false },
          );
          expect(notifications.dispatch).not.toHaveBeenCalled();
        },
      );

      it.each([
        ['stale', 'older than the stored order, so not written'],
        ['excluded_synthetic', 'a quest prize row, not a member purchase'],
      ])(
        'given the lifecycle reports a pending postback %s (%s) > then no tracked notice is sent',
        async (outcome) => {
          const { lifecycle, svc } = withLifecycle({ outcome });

          await svc.upsertFromPostback(
            trackedPostback({ conversion_id: '9131' }),
          );

          expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
          expect(notifications.dispatch).not.toHaveBeenCalled();
        },
      );

      it.each([['applied'], ['legacy_applied'], ['duplicate']])(
        'given the lifecycle reports a pending postback %s, so the stored order says pending > then the tracked notice is sent once, as today',
        async (outcome) => {
          const { svc } = withLifecycle({ outcome });

          await svc.upsertFromPostback(
            trackedPostback({ conversion_id: '9132' }),
          );

          expect(notifications.dispatch).toHaveBeenCalledTimes(1);
          expect(notifications.dispatch).toHaveBeenCalledWith({
            userId: HEX24,
            event: 'cashback.tracked',
            occurrenceId: 'involve:conversion:9132',
            vars: {
              amount: '42.50',
              currency: 'THB',
              merchant: 'Shopee',
              reference: '9132',
            },
          });
        },
      );
    });
  });

  /**
   * #1912 / #3097 — an FX outage used to refuse the row whole: a postback was
   * ACKed 200 and never re-sent, and a pull lost it once it left the re-read
   * window. A partner order with no usable rate is now stored as pending in
   * its original currency (`ingest_fx_pending`), and the next pull/postback
   * that finds a rate fills in USD. Malformed money stays a permanent refusal,
   * and the admin lane keeps refusing.
   */
  describe('FX-pending ingest (#1912, #3097)', () => {
    const vndPostback = (overrides: Record<string, string> = {}) => ({
      conversion_id: '9101',
      offer_id: '100',
      offer_name: 'VN Offer',
      datetime_conversion: '2026-06-01 10:00:00',
      payout_local: '50000',
      sale_amount_local: '500000',
      conversion_currency: 'VND',
      aff_sub: `user_id:${HEX24}`,
      status: 'pending',
      ...overrides,
    });
    const fxDown = () =>
      mockedConvertToUSD.mockResolvedValue({
        usdAmount: null,
        exchangeRate: null,
      });
    const fxBack = () =>
      mockedConvertToUSD.mockResolvedValue({
        usdAmount: 2,
        exchangeRate: 0.00004,
      });

    it('saves the order as pending in its original currency when no USD rate exists', async () => {
      fxDown();
      const logged = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      await expect(service.upsertFromPostback(vndPostback())).resolves.toBe(
        'upserted',
      );

      expect(conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, written] = conversionModel.findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({ conversion_id: 9101 });
      expect(written).toEqual(
        expect.objectContaining({
          currency: 'VND',
          payout: 50000,
          sale_amount: 500000,
          original_currency: 'VND',
          original_payout: 50000,
          original_sale_amount: 500000,
          ingest_fx_pending: true,
          conversion_status: 'pending',
          flagged: true,
          flag_reason: 'ingest_fx_pending',
          // #5305: the system's own flag says so.
          flag_source: 'system',
        }),
      );
      // Never a guessed rate, never a USD zero.
      expect(written.ingest_fx_rate).toBeUndefined();
      expect(logged).toHaveBeenCalledWith(
        expect.stringContaining('conversion_fx_pending'),
      );
      // The member did buy: the tracked email goes out, in the real currency.
      expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      expect(notifications.dispatch.mock.calls[0][0].vars).toEqual(
        expect.objectContaining({ amount: '50000.00', currency: 'VND' }),
      );

      logged.mockRestore();
    });

    it('holds an approved order at pending so unvalued money is never withdrawable', async () => {
      fxDown();

      // The pull is the lane that delivers approvals (an approved postback is
      // held by the SEC-9 trust guard before pricing ever runs).
      await service.upsertConversion(
        {
          conversion_id: 9109,
          offer_id: 100,
          currency: 'VND',
          payout: 50000,
          aff_sub1: `user_id:${HEX24}`,
          conversion_status: 'approved',
        },
        { adapter: 'authoritative_pull', authoritative: true },
      );

      const written = conversionModel.findOneAndUpdate.mock.calls[0][1];
      expect(written.conversion_status).toBe('pending');
      expect(written.raw).toEqual(
        expect.objectContaining({ provider_conversion_status: 'approved' }),
      );
    });

    it('keeps a guard quarantine and its reason when FX is also down', async () => {
      fxDown();

      const result = await service.upsertConversion(
        {
          conversion_id: 9104,
          offer_id: 100,
          currency: 'VND',
          payout: 50000,
          aff_sub1: `user_id:${HEX24}`,
          conversion_status: 'quarantined',
          flagged: true,
          flag_reason: 'unmatched_attribution',
        },
        { adapter: 'postback', authoritative: false },
      );

      expect(result).toEqual(
        expect.objectContaining({
          conversion_status: 'quarantined',
          flagged: true,
          flag_reason: 'unmatched_attribution',
          ingest_fx_pending: true,
        }),
      );
    });

    it('fills in USD and clears only its own flag when the rate returns', async () => {
      fxDown();
      await service.upsertFromPostback(vndPostback());
      const stored = conversionModel.findOneAndUpdate.mock.calls[0][1];
      conversionModel.findOne.mockImplementation(() => queryReturning(stored));

      fxBack();
      await expect(service.upsertFromPostback(vndPostback())).resolves.toBe(
        'upserted',
      );

      // Same key both times: one row, rewritten — never a second row.
      expect(conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
      const [filter, priced] = conversionModel.findOneAndUpdate.mock.calls[1];
      expect(filter).toEqual({ conversion_id: 9101 });
      expect(priced).toEqual(
        expect.objectContaining({
          currency: 'USD',
          payout: 2,
          original_currency: 'VND',
          original_payout: 50000,
          ingest_fx_rate: 0.00004,
          ingest_fx_pending: false,
          flagged: false,
          flag_reason: null,
        }),
      );
      // The second tracked email carries the same occurrence id, so the
      // delivery ledger sends it once.
      expect(notifications.dispatch).toHaveBeenCalledTimes(2);
      expect(notifications.dispatch.mock.calls[1][0].occurrenceId).toBe(
        notifications.dispatch.mock.calls[0][0].occurrenceId,
      );
    });

    it('lets a guard that re-ran on the pricing ingest keep its own flag', async () => {
      conversionModel.findOne.mockImplementation(() =>
        queryReturning({
          original_currency: 'VND',
          ingest_fx_pending: true,
          flagged: true,
          flag_reason: 'ingest_fx_pending',
        }),
      );
      fxBack();

      const result = await service.upsertConversion(
        {
          conversion_id: 9105,
          offer_id: 100,
          currency: 'VND',
          payout: 50000,
          aff_sub1: `user_id:${HEX24}`,
          conversion_status: 'quarantined',
          flagged: true,
          flag_reason: 'unmatched_attribution',
        },
        { adapter: 'authoritative_pull', authoritative: true },
      );

      expect(result).toEqual(
        expect.objectContaining({
          currency: 'USD',
          conversion_status: 'quarantined',
          flagged: true,
          flag_reason: 'unmatched_attribution',
          ingest_fx_pending: false,
        }),
      );
    });

    it('also stores FX-pending rows on the authoritative pull path', async () => {
      fxDown();

      const result = await service.upsertConversion(
        {
          conversion_id: 9103,
          offer_id: 100,
          currency: 'VND',
          payout: 50000,
          aff_sub1: `user_id:${HEX24}`,
          conversion_status: 'pending',
        },
        { adapter: 'authoritative_pull', authoritative: true },
      );

      expect(result).toEqual(
        expect.objectContaining({
          currency: 'VND',
          payout: 50000,
          ingest_fx_pending: true,
          conversion_status: 'pending',
        }),
      );
      expect(conversionModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('never replaces an already-priced row with an unvalued one', async () => {
      // Priced earlier at a pinned VND rate; the provider now reports another
      // currency while FX is down. The stored row must stay exactly as it is.
      conversionModel.findOne.mockImplementation(() =>
        queryReturning({ original_currency: 'VND', ingest_fx_rate: 0.00004 }),
      );
      fxDown();

      await expect(
        service.upsertConversion(
          {
            conversion_id: 9106,
            offer_id: 100,
            currency: 'PHP',
            payout: 500,
            aff_sub1: `user_id:${HEX24}`,
            conversion_status: 'approved',
          },
          { adapter: 'authoritative_pull', authoritative: true },
        ),
      ).resolves.toBeNull();
      expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('keeps the admin lane on its refusal, so the operator sees it and retries', async () => {
      fxDown();

      await expect(
        service.upsertConversion(
          {
            conversion_id: 9107,
            offer_id: 100,
            currency: 'VND',
            payout: 50000,
            aff_sub1: `user_id:${HEX24}`,
            conversion_status: 'pending',
          },
          { adapter: 'admin', authoritative: true },
        ),
      ).resolves.toBeNull();
      expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('keeps the 200 ACK for a malformed payload no retry can fix', async () => {
      // Rate available; the payload itself is unpriceable.
      mockedConvertToUSD.mockResolvedValue({
        usdAmount: 1,
        exchangeRate: 0.00004,
      });

      await expect(
        service.upsertConversion(
          {
            conversion_id: 9102,
            offer_id: 100,
            currency: 'VND',
            payout: 'not-a-number',
            sale_amount: 500000,
            aff_sub1: `user_id:${HEX24}`,
            conversion_status: 'pending',
          },
          { adapter: 'postback', authoritative: false },
        ),
      ).resolves.toBeNull();
      expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('leaves THB orders off the FX path entirely', async () => {
      fxDown();

      await service.upsertConversion(
        {
          conversion_id: 9108,
          offer_id: 100,
          currency: 'THB',
          payout: 30,
          aff_sub1: `user_id:${HEX24}`,
          conversion_status: 'pending',
        },
        { adapter: 'postback', authoritative: false },
      );

      expect(mockedConvertToUSD).not.toHaveBeenCalled();
      const written = conversionModel.findOneAndUpdate.mock.calls[0][1];
      expect(written).toEqual(
        expect.objectContaining({ currency: 'THB', payout: 30 }),
      );
      expect(written.ingest_fx_pending).toBeUndefined();
      expect(written.flagged).toBeUndefined();
    });

    /**
     * Production routes through the lifecycle service, whose legacy path
     * reports `duplicate` whenever the status did not move — including the
     * pending -> pending write that prices a waiting row. The credit side
     * effects skipped while it waited must run on that write, once, and never
     * again on later re-sends.
     */
    it('credits a deferred order exactly once across the outage and every retry', async () => {
      const rows = new Map<string, Record<string, unknown>>();
      const lifecycle = {
        ingest: jest.fn(async (row: Record<string, unknown>) => {
          const key = String(row.conversion_id);
          const before = rows.get(key);
          rows.set(key, { ...before, ...row });
          return {
            outcome:
              before && before.conversion_status === row.conversion_status
                ? 'duplicate'
                : 'legacy_applied',
          };
        }),
      };
      const provisionalScore = {
        enabledForIngestion: jest.fn().mockReturnValue(true),
        enqueuePersistedConversion: jest.fn().mockResolvedValue(1),
      };
      const sponsor = { observeConversion: jest.fn() };
      const rowsConversionModel = {
        findOne: jest.fn((filter: { conversion_id?: unknown }) =>
          queryReturning(rows.get(String(filter?.conversion_id)) ?? null),
        ),
        updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
        findOneAndUpdate: jest.fn(),
      };
      const lifecycleService = new ConversionIngestService(
        rowsConversionModel as never,
        offerModel as never,
        new MongoConversionIngestAdapter(
          offerModel as never,
          deeplinkModel as never,
          rowsConversionModel as never,
          undefined as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        lifecycle as never,
        analytics as never,
        notifications as never,
        undefined,
        provisionalScore as never,
        sponsor as never,
      );
      const pull = {
        conversion_id: 9110,
        offer_id: 100,
        currency: 'VND',
        payout: 50000,
        datetime_conversion: '2026-06-01T10:00:00.000Z',
        aff_sub1: `user_id:${HEX24}`,
        conversion_status: 'pending',
      };
      const options = {
        adapter: 'authoritative_pull' as const,
        authoritative: true,
      };

      fxDown();
      await lifecycleService.upsertConversion({ ...pull }, options);
      await lifecycleService.upsertConversion({ ...pull }, options);
      expect(rows.get('9110')?.ingest_fx_pending).toBe(true);
      expect(
        provisionalScore.enqueuePersistedConversion,
      ).not.toHaveBeenCalled();
      expect(sponsor.observeConversion).not.toHaveBeenCalled();

      fxBack();
      await lifecycleService.upsertConversion({ ...pull }, options);
      await lifecycleService.upsertConversion({ ...pull }, options);
      await lifecycleService.upsertConversion({ ...pull }, options);

      expect(rows.size).toBe(1);
      expect(rows.get('9110')).toEqual(
        expect.objectContaining({
          currency: 'USD',
          payout: 2,
          ingest_fx_pending: false,
          flagged: false,
          flag_reason: null,
        }),
      );
      expect(provisionalScore.enqueuePersistedConversion).toHaveBeenCalledTimes(
        1,
      );
      expect(sponsor.observeConversion).toHaveBeenCalledTimes(1);
      expect(sponsor.observeConversion.mock.calls[0][0]).toEqual(
        expect.objectContaining({ currency: 'USD', payout: 2 }),
      );
    });
  });

  describe('FX at ingest keeps what an earlier ingest stored (#3106)', () => {
    it('reads the stored USD amounts with the pinned rate, so a re-pull keeps them', async () => {
      conversionModel.findOne.mockImplementation(() =>
        queryReturning({
          original_currency: 'VND',
          ingest_fx_rate: 0.0000393,
          payout: 4.851821,
        }),
      );
      mockedConvertToUSD.mockResolvedValue({
        usdAmount: null,
        exchangeRate: null,
      });

      const result = await service.upsertConversion(
        {
          conversion_id: 9201,
          offer_id: 100,
          currency: 'VND',
          payout: 123_456,
          aff_sub1: `user_id:${HEX24}`,
          conversion_status: 'pending',
        },
        { adapter: 'authoritative_pull', authoritative: true },
      );

      expect(conversionModel.findOne).toHaveBeenCalledWith(
        { conversion_id: 9201 },
        expect.objectContaining({
          ingest_fx_rate: 1,
          original_currency: 1,
          ingest_fx_pending: 1,
          payout: 1,
          sale_amount: 1,
          base_payout: 1,
          bonus_payout: 1,
        }),
      );
      expect(result).toEqual(
        expect.objectContaining({
          currency: 'USD',
          payout: 4.851821,
          original_payout: 123_456,
          ingest_fx_rate: 0.0000393,
        }),
      );
    });
  });

  /**
   * #3097 — which rate priced each non-THB order: written with a fresh rate,
   * never on a re-pull at the pinned rate, never from the incoming payload.
   */
  describe('FX source on each priced order (#3097)', () => {
    const BOT_SOURCE = 'bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE';
    const SOURCE_FIELDS = [
      'ingest_fx_source',
      'ingest_fx_bot_day',
      'ingest_fx_last_good',
    ];
    const FORGED = {
      ingest_fx_source: 'forged-by-feed',
      ingest_fx_bot_day: '1999-01-01',
      ingest_fx_last_good: false,
    };
    const PULL = {
      adapter: 'authoritative_pull',
      authoritative: true,
    } as const;
    const vndRow = (
      conversionId: number,
      extra: Record<string, unknown> = {},
    ) => ({
      conversion_id: conversionId,
      offer_id: 100,
      currency: 'VND',
      payout: 123_456,
      aff_sub1: `user_id:${HEX24}`,
      conversion_status: 'pending',
      ...extra,
    });
    /** The document the no-lifecycle write stored for this conversion. */
    const writtenFor = (conversionId: number) =>
      conversionModel.findOneAndUpdate.mock.calls.find(
        (call: unknown[]) =>
          (call[0] as { conversion_id?: unknown } | undefined)
            ?.conversion_id === conversionId,
      )?.[1] as Record<string, unknown> | undefined;
    const presentSourceFields = (
      written: Record<string, unknown> | undefined,
    ) => (written ? SOURCE_FIELDS.filter((field) => field in written) : null);

    it('given a first ingest priced by the Bank of Thailand > then the write stores the source, the BOT day and lastGood false', async () => {
      mockedConvertToUSDWithSource.mockResolvedValue({
        usdAmount: null,
        exchangeRate: 0.0000393,
        fxSource: {
          provider: BOT_SOURCE,
          botDay: '2026-10-02',
          lastGood: false,
        },
      });

      await service.upsertConversion(vndRow(9301), PULL);

      expect(mockedConvertToUSDWithSource).toHaveBeenCalledWith('VND', 1);
      expect(writtenFor(9301)).toEqual(
        expect.objectContaining({
          currency: 'USD',
          ingest_fx_rate: 0.0000393,
          ingest_fx_source: BOT_SOURCE,
          ingest_fx_bot_day: '2026-10-02',
          ingest_fx_last_good: false,
        }),
      );
    });

    it('given a re-pull at the pinned rate > then the write leaves the stored source alone and asks for no quote', async () => {
      conversionModel.findOne.mockImplementation(() =>
        queryReturning({
          original_currency: 'VND',
          ingest_fx_rate: 0.0000393,
          payout: 4.851821,
          ingest_fx_source: BOT_SOURCE,
          ingest_fx_bot_day: '2026-10-01',
          ingest_fx_last_good: false,
        }),
      );

      await service.upsertConversion(vndRow(9302), PULL);

      expect({
        present: presentSourceFields(writtenFor(9302)),
        asked: mockedConvertToUSDWithSource.mock.calls.length,
      }).toEqual({ present: [], asked: 0 });
    });

    it('given a re-pull whose payload carries the source fields > then none of them is stored', async () => {
      conversionModel.findOne.mockImplementation(() =>
        queryReturning({
          original_currency: 'VND',
          ingest_fx_rate: 0.0000393,
          payout: 4.851821,
        }),
      );

      await service.upsertConversion(vndRow(9303, FORGED), PULL);

      expect(presentSourceFields(writtenFor(9303))).toEqual([]);
    });

    it('given a THB order whose payload carries the source fields > then none of them is stored', async () => {
      await service.upsertConversion(
        {
          conversion_id: 9304,
          offer_id: 100,
          currency: 'THB',
          payout: 30,
          aff_sub1: `user_id:${HEX24}`,
          conversion_status: 'pending',
          ...FORGED,
        },
        { adapter: 'postback', authoritative: false },
      );

      expect(presentSourceFields(writtenFor(9304))).toEqual([]);
    });

    it('given an order that waited for a rate > then the write that prices it stores the source', async () => {
      conversionModel.findOne.mockImplementation(() =>
        queryReturning({
          original_currency: 'VND',
          ingest_fx_pending: true,
          flagged: true,
          flag_reason: 'ingest_fx_pending',
        }),
      );
      mockedConvertToUSDWithSource.mockResolvedValue({
        usdAmount: null,
        exchangeRate: 0.0000393,
        fxSource: {
          provider: BOT_SOURCE,
          botDay: '2026-10-02',
          lastGood: true,
        },
      });

      await service.upsertConversion(vndRow(9305), PULL);

      expect(writtenFor(9305)).toEqual(
        expect.objectContaining({
          ingest_fx_pending: false,
          ingest_fx_rate: 0.0000393,
          ingest_fx_source: BOT_SOURCE,
          ingest_fx_bot_day: '2026-10-02',
          ingest_fx_last_good: true,
        }),
      );
    });
  });

  /**
   * #1890 — the denormalised launch market on a conversion row.
   *
   * The schema field, the `{ market, conversion_status }` index and the admin
   * `?market=` read filter all shipped; nothing ever WROTE the field. The
   * consequence is silent rather than loud: `GET /admin/conversion-all?
   * market=VN` returns an empty ledger, which reads as "Vietnam has not earned
   * anything yet" rather than as a broken filter, while `?market=TH` still
   * returns every row because `marketListFilterMatch('TH')` folds unmarked
   * rows into the home market.
   *
   * `upsertConversion` is the single funnel — all four production writers
   * (both postback adapters, the authoritative pull, and the admin manual
   * conversion) route through it — so stamping here covers every lane.
   */
  describe('#1890 denormalised launch market', () => {
    /**
     * `owner: null` models an account that cannot be resolved (deleted, or an
     * `aff_sub1` pointing at an id that never existed). `{}` models a legacy
     * account predating the `market` field.
     */
    function build(owner: Record<string, unknown> | null) {
      const persisted: Record<string, unknown>[] = [];
      const conversions = {
        updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
        findOneAndUpdate: jest.fn(
          (_filter: unknown, doc: Record<string, unknown>) => {
            persisted.push(doc);
            return { exec: () => Promise.resolve(doc) };
          },
        ),
        findOne: jest.fn(() => queryReturning(null)),
      };
      const offers = {
        findOne: jest.fn(() => ({
          select: () => ({ lean: () => Promise.resolve({ merchant_id: 77 }) }),
        })),
      };
      const deeplinks = {
        exists: jest.fn().mockResolvedValue({ _id: 'dl-stub' }),
      };
      const users = {
        findById: jest.fn(() => ({
          lean: () => ({ exec: () => Promise.resolve(owner) }),
        })),
      };
      const ingest = new ConversionIngestService(
        conversions as never,
        offers as never,
        new MongoConversionIngestAdapter(
          offers as never,
          deeplinks as never,
          conversions as never,
          undefined as never,
          undefined as never,
          users as never,
        ),
        users as never,
      );
      return { ingest, persisted, users };
    }

    const pullRow = (overrides: Record<string, unknown> = {}) => ({
      conversion_id: 9200,
      conversion_status: 'pending',
      offer_id: 100,
      offer_name: 'Tracked Shop',
      merchant_id: 77,
      payout: 42,
      currency: 'THB',
      aff_sub1: `user_id:${HEX24}`,
      ...overrides,
    });

    it('given a VN member > stores the conversion under market VN', async () => {
      const { ingest, persisted, users } = build({ market: 'VN' });

      await ingest.upsertConversion(pullRow());

      // By indexed `_id`, projected to the single field — never a scan, and
      // never enough of the user document to leak anything else into a
      // conversion row.
      expect(users.findById).toHaveBeenCalledWith(new Types.ObjectId(HEX24), {
        market: 1,
      });
      expect(persisted[0].market).toBe('VN');
    });

    it('given a TH member > stores TH and leaves the rest of the row untouched', async () => {
      const { ingest, persisted } = build({ market: 'TH' });

      await ingest.upsertConversion(pullRow());

      expect(persisted[0]).toEqual(
        expect.objectContaining({
          conversion_id: 9200,
          conversion_status: 'pending',
          payout: 42,
          currency: 'THB',
          user_id: new Types.ObjectId(HEX24),
          market: 'TH',
        }),
      );
    });

    it('given a legacy lowercase market on the account > canonicalises it before storing', async () => {
      // `toMarket` is the write-side canonicaliser: storage contract is
      // uppercase ISO-2, and the admin filter compares exactly.
      const { ingest, persisted } = build({ market: 'vn' });

      await ingest.upsertConversion(pullRow());

      expect(persisted[0].market).toBe('VN');
    });

    it('given the owner cannot be resolved > writes NO market, so the row stays visible under All and TH', async () => {
      const { ingest, persisted } = build(null);

      await ingest.upsertConversion(pullRow());

      // Deliberately absent rather than defaulted to TH: this row's market is
      // unknown, and asserting the home market would turn a gap into a claim.
      expect(persisted[0]).not.toHaveProperty('market');
      // An unfiltered admin list sends no `market` clause at all, so the row is
      // listed; the TH view sends `$in: ['TH', null]`, which in Mongo also
      // matches a MISSING field — so it is listed there too.
      expect(marketListFilterMatch(DEFAULT_MARKET)).toEqual({
        $in: [DEFAULT_MARKET, null],
      });
    });

    it('given a legacy account carrying no market > writes no market either', async () => {
      const { ingest, persisted } = build({});

      await ingest.upsertConversion(pullRow());

      expect(persisted[0]).not.toHaveProperty('market');
    });

    it('given an unattributable row > never reads users at all', async () => {
      const { ingest, persisted, users } = build({ market: 'VN' });

      await ingest.upsertConversion(
        pullRow({ aff_sub1: 'guest', conversion_id: 9201 }),
      );

      expect(users.findById).not.toHaveBeenCalled();
      expect(persisted[0]).not.toHaveProperty('market');
    });

    it('given a re-ingest of a row that already carries a market > keeps it and skips the lookup', async () => {
      // The admin re-approval sweep (tasks.service) re-ingests the STORED
      // document. The market is immutable per row — same reason the withdraw
      // lane passes the parent's market to its children — so an account that
      // later moves market must not retro-file its old conversions.
      const { ingest, persisted, users } = build({ market: 'VN' });

      await ingest.upsertConversion(pullRow({ market: 'PH' }));

      // #4336 slice C: the owner's row is still read once for its merge
      // pointer, never for its market.
      expect(users.findById).toHaveBeenCalledTimes(1);
      expect(users.findById).toHaveBeenCalledWith(expect.anything(), {
        _id: 1,
        merged_into_user_id: 1,
      });
      expect(persisted[0].market).toBe('PH');
    });

    it('given the lifecycle writer (the production path) > the market reaches it', async () => {
      // InvolveModule imports QuestTaskEngineModule, so in production the
      // @Optional() lifecycleService IS injected and `findOneAndUpdate` is
      // never reached. The lifecycle projection spreads the whole payload, but
      // that is one refactor away from becoming a field whitelist — at which
      // point the stamp would be a silent no-op in prod while every test above
      // still passed.
      const ingested: Record<string, unknown>[] = [];
      const lifecycle = {
        ingest: jest.fn((doc: Record<string, unknown>) => {
          ingested.push(doc);
          return Promise.resolve({ outcome: 'applied' });
        }),
      };
      const users = {
        findById: jest.fn(() => ({
          lean: () => ({ exec: () => Promise.resolve({ market: 'VN' }) }),
        })),
      };
      const inlineConversionModel = {
        findOne: jest.fn(() => queryReturning(null)),
        updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
        findOneAndUpdate: jest.fn(),
      };
      const ingest = new ConversionIngestService(
        inlineConversionModel as never,
        {
          findOne: () => ({
            select: () => ({
              lean: () => Promise.resolve({ merchant_id: 77 }),
            }),
          }),
        } as never,
        new MongoConversionIngestAdapter(
          {
            findOne: () => ({
              select: () => ({
                lean: () => Promise.resolve({ merchant_id: 77 }),
              }),
            }),
          } as never,
          { exists: jest.fn().mockResolvedValue({ _id: 'dl-stub' }) } as never,
          inlineConversionModel as never,
          undefined as never,
          undefined as never,
          users as never,
        ),
        users as never,
        lifecycle as never,
      );

      await ingest.upsertConversion(pullRow({ conversion_id: 9203 }));

      expect(lifecycle.ingest).toHaveBeenCalled();
      expect(ingested[0].market).toBe('VN');
    });

    it('given the postback lane > stamps the market there too', async () => {
      const { ingest, persisted } = build({ market: 'VN' });

      await ingest.upsertFromPostback({
        conversion_id: '9202',
        offer_id: '100',
        offer_name: 'Tracked Shop',
        datetime_conversion: '2026-06-01 10:00:00',
        payout_local: '3',
        sale_amount_local: '50',
        conversion_currency: 'THB',
        aff_sub: `user_id:${HEX24}`,
        status: 'pending',
      });

      expect(persisted[0].market).toBe('VN');
    });
  });

  /**
   * #5305: the Transactions row says who set a flag, and an admin's Remove
   * flag can be refused for the system's. The system's flags reach the stored
   * row with their source; a feed can never say a flag is an admin's.
   */
  describe('the system flag source through the ingest (#5305)', () => {
    const unknownOfferPostback = {
      conversion_id: '9301',
      offer_id: '100',
      offer_name: 'Unknown Shop',
      datetime_conversion: '2026-06-01 10:00:00',
      payout_local: '3',
      sale_amount_local: '50',
      conversion_currency: 'THB',
      aff_sub: `user_id:${HEX24}`,
      status: 'pending',
    };
    const pullRow = (fields: Record<string, unknown>) => ({
      conversion_id: 9302,
      offer_id: 100,
      merchant_id: 77,
      conversion_status: 'pending',
      payout: 3,
      sale_amount: 50,
      currency: 'THB',
      datetime_conversion: '2026-06-01 10:00:00',
      aff_sub1: `user_id:${HEX24}`,
      ...fields,
    });
    const written = () =>
      conversionModel.findOneAndUpdate.mock.calls[0][1] as Record<
        string,
        unknown
      >;

    it("a postback for an offer with no merchant id is stored as the system's flag, whichever guard holds it last", async () => {
      offerModel.findOne.mockImplementation(() => ({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(null),
        }),
      }));

      await service.upsertFromPostback(unknownOfferPostback);

      // The mapper flags it missing_merchant_id; with no merchant id no mint
      // can match, so the attribution guard holds it too and keeps the
      // mapper's reason as the original.
      expect(written()).toMatchObject({
        conversion_status: 'quarantined',
        flagged: true,
        flag_reason: 'unmatched_attribution',
        flag_source: 'system',
        raw: expect.objectContaining({
          original_flag_reason: 'missing_merchant_id',
        }),
      });
    });

    it("a partner row that says its flag is an admin's is stored without that source", async () => {
      await service.upsertFromAuthoritativePull(
        pullRow({
          flagged: true,
          flag_reason: 'whatever',
          flag_source: 'admin',
          admin_flag_reason_flagged: true,
        }),
        'involve',
      );

      expect(written()).not.toHaveProperty('flag_source');
      expect(written()).not.toHaveProperty('admin_flag_reason_flagged');
    });

    it("a payload that carries the system's own stamp keeps it", async () => {
      await service.upsertConversion(
        pullRow({
          flagged: true,
          flag_reason: 'missing_merchant_id',
          flag_source: 'system',
        }),
      );

      expect(written()).toMatchObject({ flag_source: 'system' });
    });
  });
});
