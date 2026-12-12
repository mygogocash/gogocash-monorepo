import { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AccesstradeController } from 'src/accesstrade/accesstrade.controller';
import { AccesstradePostbackTokenGuard } from 'src/accesstrade/accesstrade-postback-token.guard';
import { InvolveController } from './involve.controller';
import { InvolvePostbackTokenGuard } from './involve-postback-token.guard';
import { InvolveService } from './involve.service';
import { OptimiseController } from 'src/optimise/optimise.controller';
import { OptimisePostbackTokenGuard } from 'src/optimise/optimise-postback-token.guard';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { ApiKeyGuard } from 'src/common/api-key.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { MongoConversionLifecycleAdapter } from 'src/quest-task-engine/conversion-lifecycle.mongo.adapter';

import { queryReturning } from 'src/test-support/query-returning';

import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';

/**
 * #2066 — duplicate vendor ids must not credit twice.
 *
 * Production ingest always has QuestConversionLifecycleService wired. The
 * lifecycle already returns `duplicate` for an identical replay and does not
 * write a second conversion row. This file pins the remaining money-adjacent
 * side effect: provisional quest-score enqueue. Until this ticket, ingest
 * enqueued on every non-quarantine outcome, so a provider retry could score
 * the same conversion twice even though the wallet row was unique.
 *
 * HTTP cases use the real ingest service (not a mocked upsert) so Involve,
 * Optimise, and AccessTrade retries share one proof.
 */
describe('postback duplicate vendor-id credit (#2066)', () => {
  const HEX24 = '68bf99fed9667685c1637607';

  // SEC-9 postback-trust lookups: no stored row yet, and a mint with no
  // createdAt (legacy), so the purchase date is not judged against it.
  const conversionModel = {
    findOne: jest.fn(() => queryReturning(null)),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
  };
  const offerModel = {
    findOne: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ merchant_id: 77 }),
      }),
    }),
  };
  const deeplinkModel = {
    exists: jest.fn().mockResolvedValue({ _id: 'dl-stub' }),
    findOne: jest.fn(() => queryReturning({ _id: 'dl-stub' })),
  };
  const userModel = {
    findById: jest.fn(() => ({
      lean: () => ({ exec: () => Promise.resolve(null) }),
    })),
  };
  const lifecycle = {
    ingest: jest.fn(),
  };
  const provisionalScore = {
    enabledForIngestion: jest.fn().mockReturnValue(true),
    enqueuePersistedConversion: jest.fn().mockResolvedValue(1),
  };

  function makeService(): ConversionIngestService {
    return new ConversionIngestService(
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
      lifecycle as unknown as QuestConversionLifecycleService,
      undefined,
      undefined,
      undefined,
      provisionalScore as never,
    );
  }

  beforeEach(() => {
    jest.clearAllMocks();
    deeplinkModel.exists.mockResolvedValue({ _id: 'dl-stub' });
    provisionalScore.enabledForIngestion.mockReturnValue(true);
    provisionalScore.enqueuePersistedConversion.mockResolvedValue(1);
  });

  describe('lifecycle adapter', () => {
    it.each([
      ['duplicate', 'duplicate'],
      ['stale', 'stale'],
      ['excluded_synthetic', 'excluded_synthetic'],
      // #3107 — a notice that would move a final row back to open is not
      // written, so it must not score either.
      ['ignored_regression', 'ignored_regression'],
    ] as const)(
      'given a %s lifecycle outcome > then it does not enqueue a quest score',
      async (_label, outcome) => {
        lifecycle.ingest.mockResolvedValueOnce({
          outcome,
          transition_version: 1,
        });
        const service = makeService();

        await service.upsertConversion({
          conversion_id: 2066,
          conversion_status: 'approved',
          offer_id: 10,
        });

        expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
        expect(
          provisionalScore.enqueuePersistedConversion,
        ).not.toHaveBeenCalled();
        expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('given legacy_applied > then it still enqueues once (first durable write)', async () => {
      lifecycle.ingest.mockResolvedValueOnce({
        outcome: 'legacy_applied',
        transition_version: 1,
      });
      const service = makeService();

      await service.upsertConversion({
        conversion_id: 2066,
        conversion_status: 'approved',
        offer_id: 10,
      });

      expect(provisionalScore.enqueuePersistedConversion).toHaveBeenCalledTimes(
        1,
      );
    });
  });

  /**
   * A stale "approved" postback over a rejected row, end to end through the
   * real legacy (pre-task-v2) lifecycle: the row must stay rejected and no
   * quest score may be enqueued. The authoritative re-read still re-approves.
   */
  describe('re-approving a rejected row on the legacy lifecycle', () => {
    function makeServiceWithLegacyLifecycle() {
      const lifecycleConversions = {
        findOne: jest.fn().mockResolvedValue({
          conversion_id: 2066,
          source: 'involve',
          offer_id: 10,
          conversion_status: 'rejected',
        }),
        findOneAndUpdate: jest.fn().mockResolvedValue({ _id: 'row' }),
      };
      const quarantine = {
        updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
      };
      const realLifecycle = new QuestConversionLifecycleService(
        { collection: jest.fn() } as never,
        new MongoConversionLifecycleAdapter(
          lifecycleConversions as never,
          { create: jest.fn() } as never,
          quarantine as never,
          { create: jest.fn() } as never,
          { collection: jest.fn() } as never,
        ),
        { durableJournalRequired: jest.fn().mockResolvedValue(false) } as never,
        {} as never,
      );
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
        realLifecycle,
        undefined,
        undefined,
        undefined,
        provisionalScore as never,
      );
      return { service, lifecycleConversions };
    }

    const approvedNotice = {
      conversion_id: 2066,
      source: 'involve',
      conversion_status: 'approved',
      offer_id: 10,
    };

    it('given a postback > then the row stays rejected and no quest score is enqueued', async () => {
      const { service, lifecycleConversions } =
        makeServiceWithLegacyLifecycle();

      await service.upsertConversion(approvedNotice, {
        adapter: 'postback',
        authoritative: false,
      });

      expect(lifecycleConversions.findOneAndUpdate).not.toHaveBeenCalled();
      expect(
        provisionalScore.enqueuePersistedConversion,
      ).not.toHaveBeenCalled();
    });

    it('given the authoritative re-read > then the row is re-approved and scored once', async () => {
      const { service, lifecycleConversions } =
        makeServiceWithLegacyLifecycle();

      await service.upsertConversion(approvedNotice, {
        adapter: 'authoritative_pull',
        authoritative: true,
      });

      expect(lifecycleConversions.findOneAndUpdate).toHaveBeenCalledWith(
        expect.anything(),
        {
          $set: expect.objectContaining({ conversion_status: 'approved' }),
        },
        expect.anything(),
      );
      expect(provisionalScore.enqueuePersistedConversion).toHaveBeenCalledTimes(
        1,
      );
    });
  });

  describe.each([
    {
      network: 'involve' as const,
      first: () =>
        makeService().upsertFromPostback({
          conversion_id: '9001',
          offer_id: '10',
          offer_name: 'Shop',
          datetime_conversion: '2026-07-17 09:00:00',
          status: 'approved',
          aff_sub: `user_id:${HEX24}`,
        }),
    },
    {
      network: 'optimise' as const,
      first: () =>
        makeService().upsertFromNetworkPostback(
          {
            conversion_id: 4242,
            provider_conversion_id: 'OPT-1',
            source: 'optimise',
            offer_id: 10,
            offer_name: 'Optimise Shop',
            merchant_id: 77,
            conversion_status: 'approved',
            datetime_conversion: new Date('2026-07-17T09:00:00.000Z'),
            currency: 'THB',
            sale_amount: 100,
            payout: 5,
            aff_sub1: `user_id:${HEX24}`,
          },
          'optimise',
        ),
    },
    {
      network: 'accesstrade' as const,
      first: () =>
        makeService().upsertFromNetworkPostback(
          {
            conversion_id: 4343,
            provider_conversion_id: 'AT-1',
            source: 'accesstrade',
            offer_id: 10,
            offer_name: 'AccessTrade Shop',
            merchant_id: 77,
            conversion_status: 'approved',
            datetime_conversion: new Date('2026-07-17T09:00:00.000Z'),
            currency: 'THB',
            sale_amount: 100,
            payout: 5,
            aff_sub1: `user_id:${HEX24}`,
          },
          'accesstrade',
        ),
    },
  ])('$network postback replay', ({ first }) => {
    it('credits quest score once across an identical vendor-id retry', async () => {
      lifecycle.ingest
        .mockResolvedValueOnce({
          outcome: 'applied',
          transition_version: 1,
        })
        .mockResolvedValueOnce({
          outcome: 'duplicate',
          transition_version: 1,
        });

      await first();
      await first();

      expect(lifecycle.ingest).toHaveBeenCalledTimes(2);
      expect(provisionalScore.enqueuePersistedConversion).toHaveBeenCalledTimes(
        1,
      );
      expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });
});

describe('HTTP postback retries share the ingest credit fence (#2066)', () => {
  const HEX24 = '68bf99fed9667685c1637607';
  let app: INestApplication;
  const secrets = {
    INVOLVE_POSTBACK_SECRET: process.env.INVOLVE_POSTBACK_SECRET,
    OPTIMISE_POSTBACK_SECRET: process.env.OPTIMISE_POSTBACK_SECRET,
    ACCESSTRADE_POSTBACK_SECRET: process.env.ACCESSTRADE_POSTBACK_SECRET,
  };

  // SEC-9 postback-trust lookups: no stored row yet, and a mint with no
  // createdAt (legacy), so the purchase date is not judged against it.
  // `db.startSession` is the transaction support the service checks for at
  // boot (#8973). Only a write under a pull job's write fence opens a session,
  // and a postback has no fence, so it throws if one is ever opened here.
  const conversionModel = {
    findOne: jest.fn(() => queryReturning(null)),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    db: {
      startSession: jest.fn(() => {
        throw new Error('a postback write must not open a session');
      }),
    },
  };
  const offerModel = {
    findOne: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ merchant_id: 77 }),
      }),
    }),
  };
  const deeplinkModel = {
    exists: jest.fn().mockResolvedValue({ _id: 'dl-stub' }),
    findOne: jest.fn(() => queryReturning({ _id: 'dl-stub' })),
  };
  const userModel = {
    findById: jest.fn(() => ({
      lean: () => ({ exec: () => Promise.resolve(null) }),
    })),
  };
  const lifecycle = { ingest: jest.fn() };
  const provisionalScore = {
    enabledForIngestion: jest.fn().mockReturnValue(true),
    enqueuePersistedConversion: jest.fn().mockResolvedValue(1),
  };
  const involveService = {
    findAll: jest.fn(),
    checkOfferDuplicate: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
    createAffiliate: jest.fn(),
    createAffiliateAi: jest.fn(),
    getConversion: jest.fn(),
    getConversationAllPage: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env.INVOLVE_POSTBACK_SECRET = 'expected-postback-secret';
    process.env.OPTIMISE_POSTBACK_SECRET = 'expected-postback-secret';
    process.env.ACCESSTRADE_POSTBACK_SECRET = 'expected-postback-secret';
    lifecycle.ingest
      .mockResolvedValueOnce({ outcome: 'applied', transition_version: 1 })
      .mockResolvedValue({ outcome: 'duplicate', transition_version: 1 });
    provisionalScore.enabledForIngestion.mockReturnValue(true);

    const ingest = new ConversionIngestService(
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
      lifecycle as unknown as QuestConversionLifecycleService,
      undefined,
      undefined,
      undefined,
      provisionalScore as never,
    );
    const allow = { canActivate: () => true };
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [
        InvolveController,
        OptimiseController,
        AccesstradeController,
      ],
      providers: [
        InvolvePostbackTokenGuard,
        OptimisePostbackTokenGuard,
        AccesstradePostbackTokenGuard,
        RateLimitGuard,
        Reflector,
        { provide: ConversionIngestService, useValue: ingest },
        { provide: InvolveService, useValue: involveService },
        { provide: AnalyticsService, useValue: { capture: jest.fn() } },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(allow)
      .overrideGuard(ApiKeyGuard)
      .useValue(allow)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(allow)
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
    for (const [key, value] of Object.entries(secrets)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it.each([
    [
      'Involve GET',
      'get' as const,
      () =>
        `/involve/postback?token=expected-postback-secret&conversion_id=9001&offer_id=10&datetime_conversion=2026-07-17%2009:00:00&status=approved&aff_sub=user_id:${HEX24}`,
    ],
    [
      'Optimise GET',
      'get' as const,
      () =>
        `/optimise/postback?token=expected-postback-secret&conversionId=OPT-1&productId=10&status=approved&commission=5&uid=${HEX24}`,
    ],
    [
      'Optimise POST',
      'post' as const,
      () =>
        `/optimise/postback?token=expected-postback-secret&conversionId=OPT-1&productId=10&status=approved&commission=5&uid=${HEX24}`,
    ],
    [
      'AccessTrade GET',
      'get' as const,
      () =>
        `/accesstrade/postback?token=expected-postback-secret&conversionId=AT-1&campaignId=10&status=success&reward=5&uid=${HEX24}`,
    ],
    [
      'AccessTrade POST',
      'post' as const,
      () =>
        `/accesstrade/postback?token=expected-postback-secret&conversionId=AT-1&campaignId=10&status=success&reward=5&uid=${HEX24}`,
    ],
  ])(
    '%s retries ACK 200 and credit the quest score once',
    async (_label, method, path) => {
      const server = app.getHttpServer();
      const first = await request(server)[method](path());
      const retry = await request(server)[method](path());

      // GET returns 200; Nest POST defaults to 201. Providers treat any 2xx
      // as ACK and will not disable the URL.
      expect(first.status).toBeGreaterThanOrEqual(200);
      expect(first.status).toBeLessThan(300);
      expect(first.text).toBe('OK');
      expect(retry.status).toBeGreaterThanOrEqual(200);
      expect(retry.status).toBeLessThan(300);
      expect(retry.text).toBe('OK');
      expect(lifecycle.ingest).toHaveBeenCalledTimes(2);
      expect(provisionalScore.enqueuePersistedConversion).toHaveBeenCalledTimes(
        1,
      );
      expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    },
  );
});
