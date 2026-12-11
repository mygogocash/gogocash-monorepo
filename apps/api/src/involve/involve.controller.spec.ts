import 'reflect-metadata';
import { Test, TestingModule } from '@nestjs/testing';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Request } from 'express';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { InvolveController } from './involve.controller';
import { InvolveService } from './involve.service';
import { ConversionIngestService } from './conversion-ingest.service';
import { AnalyticsService } from 'src/analytics/analytics.service';
import {
  CreateAffiliateDto,
  CreateAffiliateAiDto,
  ImportInvolveOfferDto,
  RequestGetConversion,
} from './dto/create-involve.dto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RolesGuard } from 'src/admin/roles.guard';
import { UpdateInvolveDto } from './dto/update-involve.dto';
import {
  ADMIN_WRITE_OPERATION_KEY,
  AuthAdminGuard,
} from 'src/admin/jwt-auth-admin.guard';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { ApiKeyGuard } from 'src/common/api-key.guard';
import { InvolvePostbackTokenGuard } from './involve-postback-token.guard';
import { RateLimitGuard, RATE_LIMIT_KEY } from 'src/auth/rate-limit.guard';
import {
  CREATE_AFFILIATE_AI_RATE_LIMIT,
  CREATE_AFFILIATE_RATE_LIMIT,
  POSTBACK_RATE_LIMIT,
  XTRA_CLICK_RATE_LIMIT,
} from './involve.controller';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

/**
 * InvolveController is a thin HTTP boundary in front of InvolveService. The
 * behaviour worth pinning is: (1) each route delegates to the right service
 * method with the right arguments, (2) string path params that the service
 * treats as numbers are coerced with `+id`, (3) the authenticated user id is
 * threaded from `req.user.sub` (never trusted from the body/path), and (4) the
 * affiliate-deeplink flow fires its analytics event with the generated link's
 * offer/merchant after the link is produced.
 */
describe('InvolveController', () => {
  let controller: InvolveController;

  // Service collaborators are mocked: the controller owns no DB/network of its
  // own, so a real service would pull in Mongoose + HTTP and make the suite slow
  // and flaky. We assert on how the controller calls them.
  let involveService: {
    findAll: jest.Mock;
    checkOfferDuplicate: jest.Mock;
    update: jest.Mock;
    remove: jest.Mock;
    createAffiliate: jest.Mock;
    checkLegacyMintDestination: jest.Mock;
    createAffiliateAi: jest.Mock;
    activateManualOffer: jest.Mock;
    registerXtraClick: jest.Mock;
    getConversion: jest.Mock;
    getConversationAllPage: jest.Mock;
    importOfferFromFeed: jest.Mock;
  };
  let conversionIngestService: { upsertFromPostback: jest.Mock };
  let analytics: { capture: jest.Mock };
  let adminScope: { resolveFromRequest: jest.Mock };

  const makeRequest = (
    overrides: Partial<Request> & { user?: unknown } = {},
  ): Request =>
    ({
      headers: {},
      ...overrides,
    }) as unknown as Request;

  beforeEach(async () => {
    involveService = {
      findAll: jest.fn().mockResolvedValue(['offer-1']),
      checkOfferDuplicate: jest.fn().mockResolvedValue({ duplicates: 0 }),
      update: jest.fn().mockReturnValue({ updated: true }),
      remove: jest.fn().mockReturnValue({ removed: true }),
      createAffiliate: jest.fn().mockResolvedValue('https://deeplink.test/abc'),
      checkLegacyMintDestination: jest.fn().mockResolvedValue(undefined),
      createAffiliateAi: jest.fn().mockResolvedValue({ ok: true }),
      activateManualOffer: jest.fn().mockResolvedValue({
        activationEventId: 'activation-1',
        deeplink: 'https://invl.me/manual?aff_sub=safe',
      }),
      registerXtraClick: jest.fn().mockResolvedValue({
        deeplink: 'https://xtra.test/click',
        brandName: 'Shopee Thailand',
        shopName: 'Mall Shop',
        merchantId: 77,
      }),
      getConversion: jest.fn().mockResolvedValue({ page: 1, rows: [] }),
      getConversationAllPage: jest.fn().mockResolvedValue({ total: 0 }),
      importOfferFromFeed: jest.fn().mockResolvedValue({
        outcome: 'imported',
        offer: {
          _id: 'o1',
          offer_id: 5120,
          status: 'pending_review',
          name: 'Makro PRO',
        },
      }),
    };
    analytics = { capture: jest.fn().mockResolvedValue(undefined) };
    conversionIngestService = {
      upsertFromPostback: jest.fn().mockResolvedValue('upserted'),
    };

    adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue(HQ_ACCESS),
    };

    // The route guards (AuthAdminGuard / FirebaseAuthGuard) inject JwtService and
    // are not the subject under test — we call the controller methods directly,
    // so stub the guards to keep the test module free of auth/Jwt wiring.
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [InvolveController],
      providers: [
        { provide: InvolveService, useValue: involveService },
        { provide: AnalyticsService, useValue: analytics },
        {
          provide: ConversionIngestService,
          useValue: conversionIngestService,
        },
        {
          provide: AdminScopeService,
          useValue: adminScope,
        },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(FirebaseAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get<InvolveController>(InvolveController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  // ---------------------------------------------------------------------------
  // Authorization wiring (V-5 + involve stubs). These routes had NO guard:
  //   - PATCH/DELETE /involve/:id  -> anyone could mutate/delete offer data
  //   - GET /involve/checkOfferDuplicate -> unauthenticated admin utility
  //   - POST /involve/create-affiliate-ai/:email -> deeplink minting +
  //     email-enumeration + affiliate-API cost abuse (V-5)
  // Guards are per-method on this controller (not class-level), so each must be
  // pinned. AuthAdminGuard is the fail-closed default for create-affiliate-ai
  // pending the owner's caller decision (external/AI service may need an
  // API-key guard instead — tracked separately).
  // ---------------------------------------------------------------------------
  describe('authorization wiring (V-5 + involve stubs)', () => {
    const proto = InvolveController.prototype as unknown as Record<
      string,
      unknown
    >;
    const guardsOf = (method: string): unknown[] =>
      (Reflect.getMetadata(
        '__guards__',
        proto[method] as object,
      ) as unknown[]) ?? [];

    for (const method of ['checkOfferDuplicate', 'update', 'remove']) {
      it(`${method} > is protected by AuthAdminGuard (was an unguarded mutation/leak route)`, () => {
        expect(guardsOf(method)).toContain(AuthAdminGuard);
      });
    }

    it('registerXtraClick > authenticates before enforcing its own budget, and does NOT share the mint bucket', () => {
      expect(
        Reflect.getMetadata(
          GUARDS_METADATA,
          InvolveController.prototype.registerXtraClick,
        ),
      ).toEqual([FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard]);
      expect(
        Reflect.getMetadata(
          RATE_LIMIT_KEY,
          InvolveController.prototype.registerXtraClick,
        ),
      ).toEqual(XTRA_CLICK_RATE_LIMIT);
      // Must not carry an explicit `key` matching the mint routes: an Xtra click
      // is a cheap local upsert, and sharing the paid mint's 10/min bucket would
      // let ordinary browsing starve real mints.
      expect(XTRA_CLICK_RATE_LIMIT).not.toMatchObject({
        key: 'gototrack:activate-mint',
      });
    });

    it('activateManualOffer > authenticates before enforcing the local click budget', () => {
      expect(
        Reflect.getMetadata(
          GUARDS_METADATA,
          InvolveController.prototype.activateManualOffer,
        ),
      ).toEqual([FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard]);
      expect(
        Reflect.getMetadata(
          RATE_LIMIT_KEY,
          InvolveController.prototype.activateManualOffer,
        ),
      ).toEqual(XTRA_CLICK_RATE_LIMIT);
    });

    it('createAffiliateAi > authenticates via API key before enforcing the pinned mint budget', () => {
      expect(
        Reflect.getMetadata(
          GUARDS_METADATA,
          InvolveController.prototype.createAffiliateAi,
        ),
      ).toEqual([ApiKeyGuard, RateLimitGuard]);
      expect(
        Reflect.getMetadata(
          RATE_LIMIT_KEY,
          InvolveController.prototype.createAffiliateAi,
        ),
      ).toEqual(CREATE_AFFILIATE_AI_RATE_LIMIT);
    });

    it('handlePostback > is protected by InvolvePostbackTokenGuard (fail-closed query token)', () => {
      expect(guardsOf('handlePostback')).toContain(InvolvePostbackTokenGuard);
    });

    it('findAll > classifies the legacy GET sync as a superadmin write', () => {
      expect(
        Reflect.getMetadata(
          ADMIN_WRITE_OPERATION_KEY,
          InvolveController.prototype.findAll,
        ),
      ).toBe(true);
      expect(
        Reflect.getMetadata(ROLES_KEY, InvolveController.prototype.findAll),
      ).toEqual(['superadmin']);
    });

    it('createAffiliate > authenticates before enforcing the pinned mint budget', () => {
      expect(guardsOf('createAffiliate')).toEqual([
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
        RateLimitGuard,
      ]);
      expect(
        Reflect.getMetadata(
          RATE_LIMIT_KEY,
          InvolveController.prototype.createAffiliate,
        ),
      ).toEqual(CREATE_AFFILIATE_RATE_LIMIT);
      // Raised 10 -> 20 (#1243) so a legit member re-tapping a slow merchant
      // can't self-inflict a 429 and lose cashback attribution behind the
      // fail-closed wall. The 100/min client ceiling is unchanged.
      expect(CREATE_AFFILIATE_RATE_LIMIT).toMatchObject({
        max: 20,
        authenticatedPrincipal: { maxPerClient: 100 },
      });
    });
  });

  // #2885 — one-brand import is a catalogue write: same tier and audit
  // classification as the full sync it replaces for a single brand.
  describe('importOffer (#2885)', () => {
    it('importOffer > is an audited superadmin write behind the admin guards', () => {
      const handler = InvolveController.prototype.importOffer;
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
        AuthAdminGuard,
        RolesGuard,
      ]);
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['superadmin']);
      expect(Reflect.getMetadata(ADMIN_WRITE_OPERATION_KEY, handler)).toBe(
        true,
      );
    });

    it('importOffer > passes only the validated offer id to the service', async () => {
      const result = await controller.importOffer({ offer_id: 5120 });

      expect(involveService.importOfferFromFeed).toHaveBeenCalledWith(5120);
      expect(result).toEqual(expect.objectContaining({ outcome: 'imported' }));
    });

    it('importOffer > rejects a missing, zero, negative, fractional or text id', async () => {
      for (const offer_id of [undefined, 0, -1, 1.5, '5116abc']) {
        const dto = plainToInstance(ImportInvolveOfferDto, { offer_id });
        expect(await validate(dto)).not.toHaveLength(0);
      }
      const ok = plainToInstance(ImportInvolveOfferDto, { offer_id: 5116 });
      expect(await validate(ok)).toHaveLength(0);
    });
  });

  describe('findAll', () => {
    it('findAll > given a request > then it delegates to involveService.findAll and returns its result', async () => {
      const result = await controller.findAll();

      expect(involveService.findAll).toHaveBeenCalledTimes(1);
      expect(result).toEqual(['offer-1']);
    });
  });

  describe('checkOfferDuplicate', () => {
    it('checkOfferDuplicate > given a request > then it delegates to involveService.checkOfferDuplicate', async () => {
      const result = await controller.checkOfferDuplicate();

      expect(involveService.checkOfferDuplicate).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ duplicates: 0 });
    });
  });

  describe('update', () => {
    // The :id path param arrives as a string but the service signature is
    // (id: number, ...). The `+id` coercion is the contract — a regression to a
    // raw string would silently break every downstream numeric lookup.
    it('update > given a string id param > then it coerces to a number before calling the service', async () => {
      const dto = { offer_name: 'Renamed' } as unknown as UpdateInvolveDto;

      await controller.update('42', dto);

      expect(involveService.update).toHaveBeenCalledTimes(1);
      expect(involveService.update).toHaveBeenCalledWith(42, dto);
      const [passedId] = involveService.update.mock.calls[0];
      expect(typeof passedId).toBe('number');
    });

    it('update > given a non-numeric id > then it passes NaN (documents current coercion behaviour)', async () => {
      // `+'abc'` is NaN. The controller does no validation, so this documents the
      // actual current behaviour rather than asserting a guard that does not exist.
      await controller.update('abc', {} as UpdateInvolveDto);

      const [passedId] = involveService.update.mock.calls[0];
      expect(Number.isNaN(passedId)).toBe(true);
    });
  });

  describe('remove', () => {
    it('remove > given a string id param > then it coerces to a number before calling the service', async () => {
      await controller.remove('7');

      expect(involveService.remove).toHaveBeenCalledTimes(1);
      expect(involveService.remove).toHaveBeenCalledWith(7);
      expect(typeof involveService.remove.mock.calls[0][0]).toBe('number');
    });
  });

  describe('createAffiliate', () => {
    const dto: CreateAffiliateDto = {
      offer_id: 100,
      merchant_id: 200,
      deeplink: 'https://store.test/product/1',
    };

    // The user id is server-derived from the verified token (req.user.sub) and
    // passed to the service — it must NOT come from the request body. This is the
    // money-adjacent attribution boundary for affiliate links.
    it('createAffiliate > given an authenticated user > then it passes req.user.sub (not the body) as the owner id', async () => {
      const req = makeRequest({ user: { sub: 'firebase-uid-1' } } as never);

      const result = await controller.createAffiliate(dto, req);

      expect(involveService.createAffiliate).toHaveBeenCalledWith(
        dto,
        'firebase-uid-1',
      );
      expect(result).toBe('https://deeplink.test/abc');
    });

    // #2835: the destination checks the member mint makes run before any mint.
    it('createAffiliate > given a destination the member mint refuses > then it mints nothing and the refusal reaches the caller', async () => {
      involveService.checkLegacyMintDestination.mockRejectedValueOnce(
        new BadRequestException(
          'deeplink host does not match the selected merchant',
        ),
      );
      const req = makeRequest({ user: { sub: 'firebase-uid-1' } } as never);

      await expect(controller.createAffiliate(dto, req)).rejects.toThrow(
        'deeplink host does not match the selected merchant',
      );
      expect(involveService.createAffiliate).not.toHaveBeenCalled();
    });

    it("createAffiliate > checks the request body's destination before minting", async () => {
      const req = makeRequest({ user: { sub: 'firebase-uid-1' } } as never);

      await controller.createAffiliate(dto, req);

      expect(involveService.checkLegacyMintDestination).toHaveBeenCalledWith(
        dto,
      );
      expect(
        involveService.checkLegacyMintDestination.mock.invocationCallOrder[0],
      ).toBeLessThan(
        involveService.createAffiliate.mock.invocationCallOrder[0],
      );
    });

    // Same attribution boundary as createAffiliate, and higher stakes here: this
    // row is the evidence the postback quarantine trusts. A caller who could name
    // the user would be pre-authorising attribution for someone else — the exact
    // forgery the quarantine exists to stop.
    it('registerXtraClick > passes req.user.sub as the owner, ignoring any user id in the body', async () => {
      const req = makeRequest({ user: { sub: 'firebase-uid-1' } } as never);

      await controller.registerXtraClick(
        {
          offer_id: 4242,
          shop_id: 909,
          user_id: 'attacker-supplied',
        } as never,
        req,
      );

      expect(involveService.registerXtraClick).toHaveBeenCalledWith(
        'firebase-uid-1',
        4242,
        909,
      );
    });

    it('registerXtraClick > captures affiliate_deeplink_generated with Xtra shop identity', async () => {
      const req = makeRequest({ user: { sub: 'firebase-uid-1' } } as never);

      const result = await controller.registerXtraClick(
        { offer_id: 4242, shop_id: 909 } as never,
        req,
      );

      expect(result).toEqual({ deeplink: 'https://xtra.test/click' });
      expect(analytics.capture).toHaveBeenCalledWith(
        'affiliate_deeplink_generated',
        expect.objectContaining({ userId: 'firebase-uid-1' }),
        expect.objectContaining({
          offer_id: 4242,
          merchant_id: 77,
          source_flow: 'xtra_click',
          inventory_kind: 'xtra_shop',
          brand_name: 'Shopee Thailand',
          shop_id: '909',
          shop_name: 'Mall Shop',
          occurred_local_date: expect.any(String),
        }),
      );
    });

    it('registerXtraClick > given analytics capture rejects > then still returns the written deeplink', async () => {
      analytics.capture.mockRejectedValueOnce(new Error('consent lookup down'));
      const req = makeRequest({ user: { sub: 'firebase-uid-1' } } as never);

      await expect(
        controller.registerXtraClick(
          { offer_id: 4242, shop_id: 909 } as never,
          req,
        ),
      ).resolves.toEqual({ deeplink: 'https://xtra.test/click' });
    });

    it('activateManualOffer > resolves the owner from req.user.sub', async () => {
      const req = makeRequest({ user: { sub: 'firebase-uid-1' } } as never);

      await controller.activateManualOffer(
        { offer_id: 116955730846111 } as never,
        req,
      );

      expect(involveService.activateManualOffer).toHaveBeenCalledWith(
        'firebase-uid-1',
        116955730846111,
      );
    });

    // After the link is generated, the analytics event must fire with the
    // offer/merchant from the request and the web_app source flow. Attribution
    // breaking silently is a real revenue-reporting bug.
    it('createAffiliate > given a generated deeplink > then it captures affiliate_deeplink_generated with offer/merchant context', async () => {
      const req = makeRequest({ user: { sub: 'firebase-uid-1' } } as never);

      await controller.createAffiliate(dto, req);

      expect(analytics.capture).toHaveBeenCalledTimes(1);
      const [event, context, properties] = analytics.capture.mock.calls[0];
      expect(event).toBe('affiliate_deeplink_generated');
      expect(context).toMatchObject({ userId: 'firebase-uid-1' });
      expect(properties).toMatchObject({
        offer_id: 100,
        merchant_id: 200,
        source_flow: 'web_app',
        inventory_kind: 'offer',
        destination_host: 'store.test',
        destination_kind: 'product',
        occurred_local_date: expect.any(String),
        occurred_local_hour: expect.any(Number),
      });
      expect(JSON.stringify(properties)).not.toContain('/product/1');
    });

    // The analytics event is a side effect, not part of the response contract;
    // it must only fire after the deeplink resolves successfully.
    it('createAffiliate > given the service rejects > then no analytics event is captured', async () => {
      const req = makeRequest({ user: { sub: 'firebase-uid-1' } } as never);
      involveService.createAffiliate.mockRejectedValueOnce(
        new Error('upstream down'),
      );

      await expect(controller.createAffiliate(dto, req)).rejects.toThrow(
        'upstream down',
      );
      expect(analytics.capture).not.toHaveBeenCalled();
    });

    // A missing/anonymous user must not crash the handler; id resolves to
    // undefined and is threaded through unchanged.
    it('createAffiliate > given no user on the request > then it passes an undefined owner id without throwing', async () => {
      const req = makeRequest();

      await controller.createAffiliate(dto, req);

      expect(involveService.createAffiliate).toHaveBeenCalledWith(
        dto,
        undefined,
      );
    });
  });

  describe('createAffiliateAi', () => {
    const dto: CreateAffiliateAiDto = {
      email: 'user@test.com',
      offer_id: 5,
      merchant_id: 6,
    };

    it('createAffiliateAi > given a dto and an email path param > then it forwards both to the service in order', async () => {
      const result = await controller.createAffiliateAi(dto, 'agent@test.com');

      expect(involveService.createAffiliateAi).toHaveBeenCalledWith(
        dto,
        'agent@test.com',
      );
      expect(result).toEqual({ ok: true });
    });
  });

  describe('getConversion', () => {
    const body: RequestGetConversion = { page: 2, limit: 50 };

    // offer_id (path), pagination body, and the token-derived user id must all be
    // forwarded so conversions are scoped to the requesting user.
    it('getConversion > given offer_id, body, and an authenticated user > then it forwards all three to the service', async () => {
      const req = makeRequest({ user: { sub: 'uid-9' } } as never);

      const result = await controller.getConversion('offer-77', body, req);

      expect(involveService.getConversion).toHaveBeenCalledWith(
        'offer-77',
        body,
        'uid-9',
      );
      expect(result).toEqual({ page: 1, rows: [] });
    });

    it('getConversion > given no user on the request > then the owner id is undefined', async () => {
      const req = makeRequest();

      await controller.getConversion('offer-77', body, req);

      expect(involveService.getConversion).toHaveBeenCalledWith(
        'offer-77',
        body,
        undefined,
      );
    });
  });

  describe('handlePostback', () => {
    it('handlePostback > given query params > then upserts from postback and returns OK', async () => {
      const req = makeRequest({
        query: {
          token: 'secret',
          conversion_id: '123',
          offer_id: '45',
        },
      } as never);

      const result = await controller.handlePostback(req);

      expect(conversionIngestService.upsertFromPostback).toHaveBeenCalledWith({
        token: 'secret',
        conversion_id: '123',
        offer_id: '45',
      });
      expect(result).toBe('OK');
    });
  });

  describe('getConversionAll', () => {
    const body: RequestGetConversion = { page: 1, limit: 20 };

    it('getConversionAll > given a body and authenticated user > then it delegates to getConversationAllPage with the user id', async () => {
      const req = makeRequest({ user: { sub: 'uid-3' } } as never);

      const result = await controller.getConversionAll(body, req);

      expect(involveService.getConversationAllPage).toHaveBeenCalledWith(
        body,
        'uid-3',
      );
      expect(result).toEqual({ total: 0 });
    });
  });

  describe('postback route guards', () => {
    it('given the postback handler > declares a rate-limit budget', () => {
      const options = Reflect.getMetadata(
        RATE_LIMIT_KEY,
        InvolveController.prototype.handlePostback,
      );
      expect(options).toEqual(POSTBACK_RATE_LIMIT);
    });

    it('given the postback budget > allows well above a normal conversion burst', () => {
      expect(POSTBACK_RATE_LIMIT.max).toBeGreaterThanOrEqual(600);
    });

    it('given the postback handler > authenticates via the postback token before enforcing the rate limit, in that exact order', () => {
      // Order-sensitive (toEqual over the array, not toContain over names):
      // an attacker without the secret must never consume the per-IP rate
      // limit bucket. A reversed guard order (RateLimitGuard first) would
      // let unauthenticated traffic exhaust the shared bucket for a real
      // Involve postback sharing the same egress IP (NAT).
      expect(
        Reflect.getMetadata(
          GUARDS_METADATA,
          InvolveController.prototype.handlePostback,
        ),
      ).toEqual([InvolvePostbackTokenGuard, RateLimitGuard]);
    });
  });

  describe('superadmin global setting scope (#5650)', () => {
    const TH_ACCESS: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const REGION_ACCESS: AdminGeoAccess = {
      scope: { kind: 'region', regionIds: ['sea'] },
      countrySet: ['TH', 'VN'],
    };

    it.each([
      ['TH-only country admin', TH_ACCESS],
      ['region admin', REGION_ACCESS],
    ])(
      'refuses %s on findAll, importOffer, update, remove with 403 before calling InvolveService',
      async (_label, access) => {
        adminScope.resolveFromRequest.mockResolvedValue(access);
        const req = makeRequest();

        await expect(controller.findAll(req)).rejects.toThrow(
          ForbiddenException,
        );
        await expect(
          controller.importOffer({ offer_id: 5120 }, req),
        ).rejects.toThrow(ForbiddenException);
        await expect(
          controller.update('42', {} as UpdateInvolveDto, req),
        ).rejects.toThrow(ForbiddenException);
        await expect(controller.remove('42', req)).rejects.toThrow(
          ForbiddenException,
        );

        expect(involveService.findAll).not.toHaveBeenCalled();
        expect(involveService.importOfferFromFeed).not.toHaveBeenCalled();
        expect(involveService.update).not.toHaveBeenCalled();
        expect(involveService.remove).not.toHaveBeenCalled();
      },
    );

    it('refuses no-scope caller with 403 ADMIN_GEO_OUT_OF_SCOPE', async () => {
      adminScope.resolveFromRequest.mockResolvedValue(null);
      const req = makeRequest();

      await expect(controller.findAll(req)).rejects.toThrow(
        new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE),
      );
      await expect(
        controller.importOffer({ offer_id: 5120 }, req),
      ).rejects.toThrow(new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE));
      await expect(
        controller.update('42', {} as UpdateInvolveDto, req),
      ).rejects.toThrow(new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE));
      await expect(controller.remove('42', req)).rejects.toThrow(
        new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE),
      );
    });
  });
});
