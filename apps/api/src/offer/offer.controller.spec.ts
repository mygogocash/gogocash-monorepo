import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';
import { UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { OfferController } from './offer.controller';
import { OfferService } from './offer.service';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import {
  GetMissingOrderDto,
  GetMyOfferDto,
  SaveMissingOrderDto,
} from './dto/create-offer.dto';
import { UpdateCouponDto } from './dto/update-offer.dto';

/**
 * OfferController is a thin HTTP delegation layer over OfferService. The
 * behavior that matters here — and is NOT exercised by the service's own
 * tests — is:
 *   - query-string parsing / defaulting for the paginated GET endpoints,
 *   - the admin endpoint forwarding `admin=true` plus the curation filters,
 *   - auth-gated endpoints extracting the caller id from `request.user.sub`,
 *   - the write-json endpoint staying deleted (#1761).
 *
 * Every OfferService method is mocked; no Mongoose, network, or filesystem is
 * touched, and the guards/interceptors are bypassed by instantiating the
 * controller directly (they never run on a hand-built instance).
 */

type OfferServiceMock = {
  [K in keyof OfferService]: OfferService[K] extends (
    ...args: never[]
  ) => unknown
    ? jest.Mock
    : OfferService[K];
};

function createOfferServiceMock(): OfferServiceMock {
  return {
    getOfferExtraPoint: jest.fn().mockResolvedValue({ point: 1 }),
    getBannerHome: jest.fn().mockResolvedValue({ banner: 'home' }),
    getAllBrandBanner: jest.fn().mockResolvedValue({ banner: 'all-brand' }),
    getSpecificPageBanner: jest.fn().mockResolvedValue({ banner: 'specific' }),
    getDisplayTopBrands: jest.fn().mockResolvedValue({ data: [] }),
    getDisplayLandingRails: jest.fn().mockResolvedValue({ data: [] }),
    createAdminOffer: jest.fn().mockResolvedValue({ _id: 'offer-new' }),
    getCoupon: jest.fn().mockResolvedValue({ data: [], total: 0 }),
    getCouponId: jest.fn().mockResolvedValue({ _id: 'coupon-1' }),
    getPublicCoupons: jest.fn().mockResolvedValue([]),
    updateCoupon: jest.fn().mockResolvedValue({ updated: true }),
    archiveCoupon: jest.fn().mockResolvedValue({ archived: true }),
    findAll: jest.fn().mockResolvedValue({
      page: 1,
      limit: 10,
      total: 0,
      totalPages: 0,
      data: [],
    }),
    findAllExtra: jest.fn().mockResolvedValue([]),
    listClaimBrandOptions: jest.fn().mockResolvedValue({ data: [] }),
    findOne: jest.fn().mockResolvedValue({ _id: 'offer-1' }),
    findOneAdmin: jest.fn().mockResolvedValue({
      _id: 'offer-1',
      merchant_domains: ['merchant.example'],
    }),
    getCategoryList: jest.fn().mockResolvedValue([]),
    getAdminCategoryList: jest.fn().mockResolvedValue([]),
    findMyOffer: jest.fn().mockResolvedValue([]),
    favoriteOfferByUser: jest.fn().mockResolvedValue({ favorited: true }),
    getFavoriteOfferByUser: jest.fn().mockResolvedValue({ data: [] }),
    saveMissingOrder: jest.fn().mockResolvedValue({ saved: true }),
    getMissingOrder: jest.fn().mockResolvedValue({ data: [] }),
  } as unknown as OfferServiceMock;
}

/**
 * Build a minimal Express-like Request whose `query` is what the controller
 * reads for the unauthenticated paginated endpoints.
 */
function makeRequest(query: Record<string, unknown> = {}): Request {
  return { query } as unknown as Request;
}

/**
 * Build an authenticated request: the controller reads `request.user.sub`.
 */
function makeAuthRequest(sub: string, query: Record<string, unknown> = {}) {
  // The `user` shape needs the index signature to stay assignable to the
  // controller's `AuthenticatedUser` (offer.controller.ts), which declares
  // `[key: string]: unknown`. A bare `{ sub: string }` has no index signature and
  // so is rejected — TS2345 at every call site below.
  return { user: { sub }, query } as unknown as Request & {
    user: { sub: string; [key: string]: unknown };
  };
}

function createAdminScopeStub(): AdminScopeService {
  return {
    resolveFromRequest: jest.fn().mockResolvedValue(HQ_ACCESS),
  } as unknown as AdminScopeService;
}

describe('OfferController', () => {
  let controller: OfferController;
  let service: OfferServiceMock;

  beforeEach(() => {
    // Instantiate the real controller directly against a mocked service.
    // Guards/interceptors are metadata-only and never run on a hand-built
    // instance, so we avoid pulling JwtService/Reflector/Firebase into the test.
    service = createOfferServiceMock();
    controller = new OfferController(
      service as unknown as OfferService,
      createAdminScopeStub(),
    );
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('getOfferExtraPoint', () => {
    it('getOfferExtraPoint > given a request > then delegates to OfferService.getOfferExtraPoint and returns its result', async () => {
      await expect(controller.getOfferExtraPoint()).resolves.toEqual({
        point: 1,
      });
      expect(service.getOfferExtraPoint).toHaveBeenCalledTimes(1);
    });
  });

  describe('getBannerHome', () => {
    it('getBannerHome > given a request > then delegates to OfferService.getBannerHome', async () => {
      await expect(controller.getBannerHome()).resolves.toEqual({
        banner: 'home',
      });
      expect(service.getBannerHome).toHaveBeenCalledWith(undefined);
    });

    it('getBannerHome > given country VN > then forwards the query', async () => {
      await controller.getBannerHome('VN');
      expect(service.getBannerHome).toHaveBeenCalledWith('VN');
    });
  });

  describe('getAllBrandBanner', () => {
    it('getAllBrandBanner > then delegates to the separate banner service', async () => {
      await expect(controller.getAllBrandBanner()).resolves.toEqual({
        banner: 'all-brand',
      });
      expect(service.getAllBrandBanner).toHaveBeenCalledTimes(1);
    });
  });

  describe('getSpecificPageBanner', () => {
    it('getSpecificPageBanner > then delegates the stable target key', async () => {
      await expect(
        controller.getSpecificPageBanner('all-shops'),
      ).resolves.toEqual({ banner: 'specific' });
      expect(service.getSpecificPageBanner).toHaveBeenCalledWith(
        'all-shops',
        undefined,
      );
    });

    it('getSpecificPageBanner > given country VN > then forwards the query', async () => {
      await controller.getSpecificPageBanner('all-shops', 'VN');
      expect(service.getSpecificPageBanner).toHaveBeenCalledWith(
        'all-shops',
        'VN',
      );
    });
  });

  describe('getTopBrands', () => {
    it('getTopBrands > given a request > then delegates to OfferService.getDisplayTopBrands', async () => {
      await expect(controller.getTopBrands()).resolves.toEqual({ data: [] });
      expect(service.getDisplayTopBrands).toHaveBeenCalledTimes(1);
    });
  });

  describe('getLandingRails', () => {
    it('getLandingRails > given a request > then delegates to OfferService.getDisplayLandingRails', async () => {
      await expect(controller.getLandingRails()).resolves.toEqual({ data: [] });
      expect(service.getDisplayLandingRails).toHaveBeenCalledTimes(1);
    });
  });

  describe('createOffer', () => {
    it('createOffer > given multipart body and files > then delegates to OfferService.createAdminOffer', async () => {
      const body = {
        brand_name: 'Orbit Airways',
        affiliate_tracking_link: 'https://track.example/orbit',
      };
      const logo = { originalname: 'logo.png' } as Express.Multer.File;

      await expect(
        controller.createOffer(body, { logo_desktop: [logo] }, makeRequest({})),
      ).resolves.toEqual({ _id: 'offer-new' });
      expect(service.createAdminOffer).toHaveBeenCalledWith(
        body,
        {
          logo_desktop: [logo],
        },
        HQ_ACCESS,
      );
    });

    it('createOffer > requires brands:manage in addition to approver rank', () => {
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          OfferController.prototype.createOffer,
        ),
      ).toEqual(['brands:manage']);
    });
  });

  describe('getCoupon', () => {
    // Admin coupon listing forwards pagination + search verbatim; getting the
    // argument order wrong silently corrupts admin pagination.
    it('getCoupon > given page/limit/search > then forwards them positionally to OfferService.getCoupon', async () => {
      await controller.getCoupon(makeRequest(), 3, 25, 'nike');

      expect(service.getCoupon).toHaveBeenCalledTimes(1);
      expect(service.getCoupon).toHaveBeenCalledWith(3, 25, 'nike', HQ_ACCESS);
    });
  });

  describe('getCouponId', () => {
    it('getCouponId > given an offerId path param > then forwards it to OfferService.getCouponId', async () => {
      await controller.getCouponId(makeRequest(), 'offer-42');

      expect(service.getCouponId).toHaveBeenCalledWith('offer-42');
    });
  });

  // #2611 — the cross-brand browse. `get-coupon` next door lists coupons for
  // ADMINS and is guarded accordingly; this one is the customer half.
  describe('getPublicCoupons', () => {
    it('getPublicCoupons > then delegates to OfferService.getPublicCoupons', async () => {
      await controller.getPublicCoupons();

      expect(service.getPublicCoupons).toHaveBeenCalledTimes(1);
    });

    /**
     * Deliberately unauthenticated, exactly like `get-coupon-id/:offerId`:
     * a member browsing deals has not necessarily signed in. This asserts the
     * absence of a guard on purpose, so that if anyone ever attaches an admin
     * guard here — or, far worse, routes browse at the admin `getCoupon` — the
     * change has to be argued for rather than made quietly.
     */
    it('getPublicCoupons > carries no auth guard, and is not the admin coupon list', () => {
      const method = OfferController.prototype.getPublicCoupons;
      const guards = Reflect.getMetadata(GUARDS_METADATA, method) ?? [];

      expect(guards).toEqual([]);
      expect(Reflect.getMetadata(ROLES_KEY, method)).toBeUndefined();
      expect(Reflect.getMetadata(PERMISSIONS_KEY, method)).toBeUndefined();
      expect(service.getCoupon).not.toHaveBeenCalled();
    });
  });

  describe('updateCoupon', () => {
    // The coupon body is forwarded as-is; this is a money/eligibility write so
    // the payload must reach the service unmodified.
    it('updateCoupon > given a coupon body > then forwards the whole body to OfferService.updateCoupon', async () => {
      const body = {
        id: 'coupon-1',
        name: 'Summer',
        code: 'SUMMER10',
        discount: 10,
        quantity: 100,
      } as unknown as UpdateCouponDto;

      await controller.updateCoupon(
        {
          user: {
            sub: '65f0c0ffee1234567890abce',
            username: 'ops',
            role: 'superadmin',
          },
        } as never,
        body,
      );

      expect(service.updateCoupon).toHaveBeenCalledTimes(1);
      // #3960: the signed-in admin, so the save records who saved it.
      expect(service.updateCoupon).toHaveBeenCalledWith(body, HQ_ACCESS, {
        id: '65f0c0ffee1234567890abce',
        label: 'ops',
        role: 'superadmin',
      });
    });

    it('updateCoupon > given a session with no admin identity > then refuses with 401 before it saves a coupon (#3960)', async () => {
      await expect(
        controller.updateCoupon(makeRequest(), {
          name: 'Summer',
        } as unknown as UpdateCouponDto),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(service.updateCoupon).not.toHaveBeenCalled();
    });

    it('updateCoupon > requires coupon:manage in addition to approver rank', () => {
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          OfferController.prototype.updateCoupon,
        ),
      ).toEqual(['coupon:manage']);
    });
  });

  describe('archiveCoupon', () => {
    it('requires approver auth metadata and forwards auditable actor identity', async () => {
      const method = OfferController.prototype.archiveCoupon;
      const guards = Reflect.getMetadata(GUARDS_METADATA, method) ?? [];

      expect(guards).toEqual(
        expect.arrayContaining([AuthAdminGuard, RolesGuard]),
      );
      expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual(['approver']);
      expect(Reflect.getMetadata(PERMISSIONS_KEY, method)).toEqual([
        'coupon:manage',
      ]);

      await expect(
        controller.archiveCoupon(
          {
            user: {
              email: 'approver@gogocash.co',
              sub: 'admin-42',
            },
          } as never,
          'coupon-1',
        ),
      ).resolves.toEqual({ archived: true });
      expect(service.archiveCoupon).toHaveBeenCalledWith(
        'coupon-1',
        {
          adminEmail: 'approver@gogocash.co',
          adminId: 'admin-42',
        },
        HQ_ACCESS,
      );
    });

    it('fails closed when the authenticated token lacks an operator id', async () => {
      await expect(
        controller.archiveCoupon(
          { user: { email: 'admin@gogocash.co' } } as never,
          'coupon-1',
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(service.archiveCoupon).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    // The public listing endpoint must NOT pass admin=true; that flag is what
    // unhides pending/rejected offers, so a regression here would leak
    // unapproved offers to the customer app.
    it('findAll > given an empty query > then applies default page/limit and never requests admin data', async () => {
      await controller.findAll(makeRequest({}));

      expect(service.findAll).toHaveBeenCalledTimes(1);
      // page=1, limit=10, search='', category='', country=''
      expect(service.findAll).toHaveBeenCalledWith(1, 10, '', '', '');
    });

    it('findAll > given string query params > then casts page/limit to numbers and passes search/category/country', async () => {
      await controller.findAll(
        makeRequest({
          page: '4',
          limit: '50',
          search: 'shoes',
          category: 'fashion',
          country: 'Thailand',
        }),
      );

      expect(service.findAll).toHaveBeenCalledWith(
        4,
        50,
        'shoes',
        'fashion',
        'Thailand',
      );
    });

    // Paging bounds. Before this, `?limit=100000` returned the whole catalogue
    // in one response and `?page=1e9` became an unindexed skip.
    it('findAll > given a limit above the public cap > then clamps to 100', async () => {
      await controller.findAll(makeRequest({ limit: '500' }));

      expect(service.findAll).toHaveBeenCalledWith(1, 100, '', '', '');
    });

    it('findAll > given the largest real client limit (80) > then forwards it unchanged', async () => {
      // CATEGORY_OFFER_BROWSE_LIMIT in the customer app. If this ever fails the
      // cap has been lowered under a live caller.
      await controller.findAll(makeRequest({ limit: '80' }));

      expect(service.findAll).toHaveBeenCalledWith(1, 80, '', '', '');
    });

    it.each([['abc'], ['-1'], ['0'], ['NaN']])(
      'findAll > given a non-positive/garbage limit %s > then falls back to the default 10',
      async (limit) => {
        await controller.findAll(makeRequest({ limit }));

        expect(service.findAll).toHaveBeenCalledWith(1, 10, '', '', '');
      },
    );

    it('findAll > given an absurd page > then clamps the skip depth', async () => {
      await controller.findAll(makeRequest({ page: '99999999' }));

      expect(service.findAll).toHaveBeenCalledWith(1000, 10, '', '', '');
    });

    it.each([['-3'], ['abc']])(
      'findAll > given a non-positive/garbage page %s > then falls back to page 1 (never a negative skip)',
      async (page) => {
        await controller.findAll(makeRequest({ page }));

        expect(service.findAll).toHaveBeenCalledWith(1, 10, '', '', '');
      },
    );
  });

  describe('listClaimBrandOptions (#1093)', () => {
    it('given no country > then delegates with an empty country filter', async () => {
      await expect(
        controller.listClaimBrandOptions(makeRequest({})),
      ).resolves.toEqual({ data: [] });
      expect(service.listClaimBrandOptions).toHaveBeenCalledWith('');
    });

    it('given a country query > then forwards it', async () => {
      await controller.listClaimBrandOptions(makeRequest({ country: 'TH' }));

      expect(service.listClaimBrandOptions).toHaveBeenCalledWith('TH');
    });

    it('given the route > then it is authenticated (non-live brand names are not public)', () => {
      const guards =
        Reflect.getMetadata(
          GUARDS_METADATA,
          OfferController.prototype.listClaimBrandOptions,
        ) ?? [];

      expect(guards).toEqual(expect.arrayContaining([FirebaseAuthGuard]));
    });

    it('given route declaration order > then claim-brands is declared before the :id route', () => {
      // Nest matches in declaration order: `@Get(':id')` would otherwise treat
      // "claim-brands" as an offer id and 404 the dropdown.
      // Read decorator LINES, not raw offsets: prose mentioning a route (such as
      // the comment on the route below) would otherwise match first.
      const routes = fs
        .readFileSync(path.join(__dirname, 'offer.controller.ts'), 'utf8')
        .split('\n')
        .map((line) => /^\s*@Get\((.*)\)$/.exec(line)?.[1])
        .filter((route): route is string => route !== undefined);

      const claimBrands = routes.indexOf("'claim-brands'");
      const byId = routes.indexOf("':id'");

      expect(claimBrands).toBeGreaterThanOrEqual(0);
      expect(byId).toBeGreaterThanOrEqual(0);
      expect(claimBrands).toBeLessThan(byId);
    });
  });

  describe('findAllExtra', () => {
    it('findAllExtra > given a request > then delegates to OfferService.findAllExtra', async () => {
      await expect(controller.findAllExtra()).resolves.toEqual([]);
      expect(service.findAllExtra).toHaveBeenCalledTimes(1);
    });
  });

  describe('findAllAdmin', () => {
    // Admin listing must forward admin=true AND the curation filters in the
    // 7th positional slot — this is the boundary that lets admins see
    // pending_review / rejected / per-source offers.
    it('findAllAdmin > given empty query > then forwards defaults, admin=true, and empty (undefined) curation filters', async () => {
      await controller.findAllAdmin(makeRequest({}));

      expect(service.findAll).toHaveBeenCalledTimes(1);
      expect(service.findAll).toHaveBeenCalledWith(1, 10, '', '', '', true, {
        status: undefined,
        source: undefined,
        market: undefined,
        countrySet: 'all',
      });
    });

    // The public findAll clamps limit to 100. That clamp MUST NOT be moved into
    // offerService.findAll, which both endpoints share: the admin console asks
    // for 300 (QuestTable) and 200 (pending review). If someone "tidies" the
    // clamp down into the service, this fails instead of the console silently
    // truncating to 100 rows.
    it('findAllAdmin > given the admin console limit of 300 > then forwards it untruncated', async () => {
      await controller.findAllAdmin(makeRequest({ limit: '300' }));

      expect(service.findAll).toHaveBeenCalledWith(1, 300, '', '', '', true, {
        status: undefined,
        source: undefined,
        market: undefined,
        countrySet: 'all',
      });
    });

    // Code-health audit 2026-09: the admin list had no ceiling at all, and
    // `limit=0` reached Mongo as `.limit(0)`: "no limit". It clamps to 500
    // (headroom over the console's largest request, 300) instead of
    // rejecting, matching the public list's clamp.
    it.each([
      ['100000', 500],
      ['501', 500],
      ['500', 500],
      ['0', 10],
      ['-4', 10],
      ['abc', 10],
    ])(
      'findAllAdmin > given limit=%p > then forwards the clamped limit %p',
      async (raw, expected) => {
        await controller.findAllAdmin(makeRequest({ limit: raw }));

        expect(service.findAll).toHaveBeenCalledWith(
          1,
          expected,
          '',
          '',
          '',
          true,
          expect.any(Object),
        );
      },
    );

    it('findAllAdmin > given status and source filters > then forwards them inside the curation-filter object', async () => {
      await controller.findAllAdmin(
        makeRequest({
          page: '2',
          limit: '20',
          search: 'q',
          category: 'cat',
          country: 'TH',
          status: 'pending_review',
          source: 'involve',
        }),
      );

      expect(service.findAll).toHaveBeenCalledWith(
        2,
        20,
        'q',
        'cat',
        'TH',
        true,
        {
          status: 'pending_review',
          source: 'involve',
          market: undefined,
          countrySet: 'all',
        },
      );
    });

    it.each([
      ['100000', 10000],
      ['10001', 10000],
      ['10000', 10000],
      ['0', 1],
      ['-4', 1],
      ['abc', 1],
    ])(
      'findAllAdmin > given page=%p > then forwards the clamped page %p',
      async (raw, expected) => {
        await controller.findAllAdmin(makeRequest({ page: raw }));

        expect(service.findAll).toHaveBeenCalledWith(
          expected,
          10,
          '',
          '',
          '',
          true,
          expect.any(Object),
        );
      },
    );
  });

  describe('findOne', () => {
    it('findOne > given an id path param > then forwards it to OfferService.findOne', async () => {
      await controller.findOne('offer-7');

      expect(service.findOne).toHaveBeenCalledWith('offer-7');
    });
  });

  describe('findOneAdmin', () => {
    it('findOneAdmin > given an id path param > then forwards it to the full admin detail read', async () => {
      await expect(
        controller.findOneAdmin('offer-7', makeRequest({})),
      ).resolves.toEqual({
        _id: 'offer-1',
        merchant_domains: ['merchant.example'],
      });
      expect(service.findOneAdmin).toHaveBeenCalledWith('offer-7', HQ_ACCESS);
    });
  });

  describe('removeOffer', () => {
    it('removeOffer > requires brands:manage in addition to approver rank', () => {
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          OfferController.prototype.removeOffer,
        ),
      ).toEqual(['brands:manage']);
    });
  });

  describe('getCategoryList', () => {
    it('getCategoryList > given a search query > then forwards the search term', async () => {
      await controller.getCategoryList(makeRequest({ search: 'beauty' }));

      expect(service.getCategoryList).toHaveBeenCalledWith('beauty');
    });

    it('getCategoryList > given no search query > then forwards an empty string', async () => {
      await controller.getCategoryList(makeRequest({}));

      expect(service.getCategoryList).toHaveBeenCalledWith('');
    });

    it('getCategoryList > stays public and never serves the admin list', async () => {
      const method = OfferController.prototype.getCategoryList;

      await controller.getCategoryList(makeRequest({}));

      expect(Reflect.getMetadata(GUARDS_METADATA, method) ?? []).toEqual([]);
      expect(Reflect.getMetadata(ROLES_KEY, method)).toBeUndefined();
      expect(service.getAdminCategoryList).not.toHaveBeenCalled();
    });
  });

  describe('getAdminCategoryList (#2842)', () => {
    it('getAdminCategoryList > requires an admin session with viewer rank', () => {
      const method = OfferController.prototype.getAdminCategoryList;

      expect(Reflect.getMetadata(GUARDS_METADATA, method)).toEqual(
        expect.arrayContaining([AuthAdminGuard, RolesGuard]),
      );
      expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual(['viewer']);
    });

    it('getAdminCategoryList > given a search query > then forwards it to the admin list', async () => {
      await controller.getAdminCategoryList(makeRequest({ search: 'beauty' }));

      expect(service.getAdminCategoryList).toHaveBeenCalledWith('beauty');
      expect(service.getCategoryList).not.toHaveBeenCalled();
    });
  });

  describe('myOffers', () => {
    // Auth-gated: the offer list must be scoped to the authenticated caller's
    // id (request.user.sub), never to a client-supplied id.
    it('myOffers > given an authenticated user > then scopes the query to request.user.sub', async () => {
      const body = { page: 1, limit: 10 } as GetMyOfferDto;

      await controller.myOffers(makeAuthRequest('user-123'), body);

      expect(service.findMyOffer).toHaveBeenCalledTimes(1);
      expect(service.findMyOffer).toHaveBeenCalledWith('user-123', body);
    });
  });

  describe('write-json (removed, #1761)', () => {
    /**
     * #1761 — POST /offer/write-json let ANY signed-in customer trigger a
     * 1000-row DB read and write the result into uploads/data/offers.json,
     * which main.ts serves publicly and unauthenticated. No client called it;
     * its only other caller was a commented-out cron. Pure attack surface,
     * deleted rather than admin-gated. This spec keeps it deleted.
     */
    it('the controller no longer exposes a write-json handler', () => {
      expect(
        (controller as unknown as Record<string, unknown>).writeJJsonToFile,
      ).toBeUndefined();
    });
  });

  describe('favoriteOffer', () => {
    // Favoriting writes a row keyed by the caller; it must use the
    // authenticated id, not anything from the body/query.
    it('favoriteOffer > given an authenticated user and offerId > then toggles favorite for request.user.sub', async () => {
      await controller.favoriteOffer(makeAuthRequest('user-9'), 'offer-55');

      expect(service.favoriteOfferByUser).toHaveBeenCalledTimes(1);
      expect(service.favoriteOfferByUser).toHaveBeenCalledWith(
        'user-9',
        'offer-55',
      );
    });
  });

  describe('getFavoriteOffer', () => {
    it('getFavoriteOffer > given page/limit path params > then forwards user id with pagination', async () => {
      await controller.getFavoriteOffer(makeAuthRequest('user-3'), 2, 15);

      expect(service.getFavoriteOfferByUser).toHaveBeenCalledWith(
        'user-3',
        2,
        15,
      );
    });
  });

  describe('saveMissingOrder', () => {
    // Missing-order claims are user-submitted disputes with file uploads. The
    // claim must be attributed to the authenticated caller, and the uploaded
    // files must be forwarded for storage.
    it('saveMissingOrder > given body and uploaded files > then forwards caller id, body, and files', async () => {
      const body = {
        offer_id: 'offer-1',
        orderId: 'ORD-1',
        purchaseDate: new Date(
          Date.now() - 7 * 24 * 60 * 60 * 1000,
        ).toISOString(),
        note: 'missing cashback',
        amount: '199',
      } as SaveMissingOrderDto;
      const files = [
        { originalname: 'receipt.png' },
      ] as unknown as Express.Multer.File[];

      await controller.saveMissingOrder(
        makeAuthRequest('user-77'),
        body,
        files,
      );

      expect(service.saveMissingOrder).toHaveBeenCalledTimes(1);
      expect(service.saveMissingOrder).toHaveBeenCalledWith(
        'user-77',
        body,
        files,
      );
    });
  });

  describe('getMissingOrder', () => {
    it('getMissingOrder > given filters in the body > then they reach the service, and the caller id still comes from the token', async () => {
      const body = {
        page: 1,
        limit: 10,
        search: '',
        status: 'approved',
        dateFrom: '2026-07-01T00:00:00.000Z',
        dateTo: '2026-07-31T00:00:00.000Z',
        // A body-supplied user id must be ignored: the scope comes from the token.
        user_id: 'someone-else',
      } as GetMissingOrderDto;

      await controller.getMissingOrder(makeAuthRequest('user-11'), body);

      expect(service.getMissingOrder).toHaveBeenCalledWith(
        1,
        10,
        '',
        'user-11',
        {
          status: 'approved',
          dateFrom: '2026-07-01T00:00:00.000Z',
          dateTo: '2026-07-31T00:00:00.000Z',
        },
      );
    });

    // This endpoint destructures pagination out of the BODY (not the query) and
    // scopes results to the authenticated caller.
    it('getMissingOrder > given a body with pagination > then forwards page/limit/search plus the caller id', async () => {
      const body = {
        page: 2,
        limit: 5,
        search: 'pending',
      } as GetMissingOrderDto;

      await controller.getMissingOrder(makeAuthRequest('user-11'), body);

      expect(service.getMissingOrder).toHaveBeenCalledTimes(1);
      // The filter bag arrived on 2026-08-14; absent fields stay undefined so the service
      // applies nothing rather than defaulting a member into a narrower list.
      expect(service.getMissingOrder).toHaveBeenCalledWith(
        2,
        5,
        'pending',
        'user-11',
        { status: undefined, dateFrom: undefined, dateTo: undefined },
      );
    });
  });
});
