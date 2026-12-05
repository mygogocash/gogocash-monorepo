import 'reflect-metadata';
import {
  ForbiddenException,
  INestApplication,
  Logger,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import {
  ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  ADMIN_V2_REFERRAL_PAYOUT_STATE_MESSAGE,
  ADMIN_V2_SUMMARY_PATHS,
} from '@gogocash/contracts';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminRegion } from '../scope/admin-region.schema';
import { AdminScopeService } from '../scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from '../scope/admin-scope.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { ReferralsController } from './referrals.controller';
import { ReferralsService } from './referrals.service';

/*
 * #4361 (BE-02, page 13): the HTTP boundary of the referral payout frames.
 * The real route table, the real global ValidationPipe and the real
 * SanitisedExceptionFilter, behind stand-in guards (who may reach the route
 * is pinned in admin-rbac-guards.spec.ts).
 */

const PATH = ADMIN_V2_SUMMARY_PATHS.referralPayouts;
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const ADMIN = { sub: 'th-admin', email: 'th.ops@gogocash.co', role: 'viewer' };
const ANSWER = {
  summary: {
    counts: { paid: 5, not_paid: 4 },
    totals: { paid: { amount: 56.89, currency: 'THB' } },
    items: {},
    asOf: '2026-12-15T05:00:00.000Z',
  },
};
const LEDGER_PAGE = {
  data: [],
  meta: { total: 0, page: 1, limit: 20, totalPages: 1 },
};

const asAdmin = (user: Record<string, unknown>) => ({
  canActivate: (context: {
    switchToHttp(): { getRequest(): Record<string, unknown> };
  }) => {
    context.switchToHttp().getRequest().user = { ...user };
    return true;
  },
});

describe('GET /admin/referral-payouts/summary over HTTP (#4361)', () => {
  let app: INestApplication;
  let errorLog: jest.SpyInstance;
  const service = {
    listPayouts: jest.fn(async (_q: unknown, _a: unknown) => LEDGER_PAGE),
    referralPayoutsSummary: jest.fn(async (_q: unknown, _a: unknown) => ANSWER),
  };
  // Answers by the request it is given, like the real service: this admin's
  // token resolves to TH; a request with no admin resolves to head office.
  const scope = {
    resolveFromRequest: jest.fn(async (req: { user?: { sub?: string } }) =>
      req?.user?.sub === 'th-admin' ? TH_ONLY : HQ_ACCESS,
    ),
  };

  beforeAll(async () => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const allow = asAdmin(ADMIN);
    const moduleRef = await Test.createTestingModule({
      controllers: [ReferralsController],
      providers: [
        Reflector,
        { provide: ReferralsService, useValue: service },
        { provide: AdminActivityService, useValue: { appendRead: jest.fn() } },
        { provide: AdminScopeService, useValue: scope },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
    errorLog.mockRestore();
  });

  beforeEach(() => jest.clearAllMocks());

  it('routes /summary to the frames, never to the ledger', async () => {
    const res = await request(app.getHttpServer()).get(PATH).expect(200);
    expect(res.body).toEqual(ANSWER);
    expect(service.referralPayoutsSummary).toHaveBeenCalledTimes(1);
    expect(service.listPayouts).not.toHaveBeenCalled();
  });

  it('still routes the ledger to the ledger', async () => {
    await request(app.getHttpServer())
      .get('/admin/referral-payouts')
      .expect(200);
    expect(service.listPayouts).toHaveBeenCalledTimes(1);
    expect(service.referralPayoutsSummary).not.toHaveBeenCalled();
  });

  it('answers 404 for any other path under the ledger, and counts nothing', async () => {
    await request(app.getHttpServer())
      .get('/admin/referral-payouts/paid')
      .expect(404);
    expect(service.referralPayoutsSummary).not.toHaveBeenCalled();
    expect(service.listPayouts).not.toHaveBeenCalled();
  });

  it("takes the ledger's own query, paging included, and counts in the scope this request resolves to", async () => {
    await request(app.getHttpServer())
      .get(PATH)
      .query({
        search: '700003',
        from: '2026-11-01',
        to: '2026-11-30',
        page: '2',
        limit: '50',
      })
      .expect(200);
    expect(service.referralPayoutsSummary).toHaveBeenCalledWith(
      expect.objectContaining({
        search: '700003',
        from: '2026-11-01',
        to: '2026-11-30',
        page: '2',
        limit: '50',
      }),
      TH_ONLY,
    );
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        originalUrl: expect.stringContaining(PATH),
        user: ADMIN,
      }),
    );
  });

  /*
   * #4195 BE-30b: the summary takes the list's own filters, so it takes the
   * list's `state` too and hands it on; the service ignores it, so picking a
   * frame never zeroes the other (pinned in referral-payouts-summary.spec.ts).
   */
  it.each(['paid', 'not_paid'])(
    "takes the list's state=%s and hands the query on in the scope this request resolves to",
    async (state) => {
      const res = await request(app.getHttpServer())
        .get(PATH)
        .query({ state, search: '700003' })
        .expect(200);
      expect(res.body).toEqual(ANSWER);
      expect(service.referralPayoutsSummary).toHaveBeenCalledWith(
        expect.objectContaining({ state, search: '700003' }),
        TH_ONLY,
      );
    },
  );

  it.each([
    [
      "the unpaid list's reason",
      { reason: 'stuck' },
      'property reason should not exist',
    ],
    [
      // #4195 BE-30b: the list takes `state` now, so its summary does too;
      // a value that is no frame is still refused.
      'a state that is no frame',
      { state: 'pending' },
      ADMIN_V2_REFERRAL_PAYOUT_STATE_MESSAGE,
    ],
    [
      'a page that is not a number',
      { page: 'abc' },
      'page must be a number string',
    ],
  ])(
    'refuses %s with 400 before anything is counted',
    async (_label, query, message) => {
      const res = await request(app.getHttpServer())
        .get(PATH)
        .query(query)
        .expect(400);
      expect(res.body.message).toContain(message);
      expect(scope.resolveFromRequest).not.toHaveBeenCalled();
      expect(service.referralPayoutsSummary).not.toHaveBeenCalled();
    },
  );

  it('a read that times out answers 500 and no frames, never zeros', async () => {
    const timedOut = Object.assign(new Error('operation exceeded time limit'), {
      code: 50,
      codeName: 'MaxTimeMSExpired',
    });
    service.referralPayoutsSummary.mockRejectedValueOnce(timedOut);
    const res = await request(app.getHttpServer()).get(PATH);
    expect(res.status).toBe(500);
    expect(res.body.summary).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('exceeded time limit');
  });

  /*
   * #4195 BE-30b: the ledger itself (and its CSV export, which is this list
   * read with a larger limit) takes `state`, the split the two frames count.
   */
  describe('the ledger state filter (#4195 BE-30b)', () => {
    const LEDGER = '/admin/referral-payouts';

    it.each(['paid', 'not_paid'])(
      'takes state=%s with the other keys and gives the service the query as sent, in the scope this request resolves to',
      async (state) => {
        await request(app.getHttpServer())
          .get(LEDGER)
          .query({
            state,
            search: '700003',
            from: '2026-11-01',
            to: '2026-11-30',
            page: '2',
            limit: '1000',
          })
          .expect(200);
        expect(service.listPayouts).toHaveBeenCalledWith(
          {
            state,
            search: '700003',
            from: '2026-11-01',
            to: '2026-11-30',
            page: '2',
            limit: '1000',
          },
          TH_ONLY,
        );
        expect(scope.resolveFromRequest).toHaveBeenCalledWith(
          expect.objectContaining({ user: ADMIN }),
        );
      },
    );

    it.each([
      ['a row state', 'pending'],
      ['the other row state', 'voided'],
      ['another case', 'PAID'],
      ['a blank', ''],
    ])(
      'refuses %s (%p) with 400 in the contract words, before the scope or the ledger',
      async (_label, state) => {
        const res = await request(app.getHttpServer())
          .get(LEDGER)
          .query({ state })
          .expect(400);
        expect(res.body.message).toBe(ADMIN_V2_REFERRAL_PAYOUT_STATE_MESSAGE);
        expect(scope.resolveFromRequest).not.toHaveBeenCalled();
        expect(service.listPayouts).not.toHaveBeenCalled();
      },
    );

    it('refuses a repeated state in the contract words', async () => {
      const res = await request(app.getHttpServer())
        .get(`${LEDGER}?state=paid&state=not_paid`)
        .expect(400);
      expect(res.body.message).toBe(ADMIN_V2_REFERRAL_PAYOUT_STATE_MESSAGE);
      expect(service.listPayouts).not.toHaveBeenCalled();
    });

    it('reports a bad state before a bad page, the own key of the DTO first', async () => {
      const res = await request(app.getHttpServer())
        .get(LEDGER)
        .query({ state: 'waiting', page: 'abc' })
        .expect(400);
      expect(res.body.message).toBe(
        `${ADMIN_V2_REFERRAL_PAYOUT_STATE_MESSAGE}, page must be a number string`,
      );
    });

    it("still refuses the unpaid list's reason", async () => {
      const res = await request(app.getHttpServer())
        .get(LEDGER)
        .query({ reason: 'stuck' })
        .expect(400);
      expect(res.body.message).toContain('property reason should not exist');
      expect(service.listPayouts).not.toHaveBeenCalled();
    });
  });
});

describe('ReferralsController.listPayoutsSummary (#4361)', () => {
  it('resolves the scope from this request and hands the service that scope', async () => {
    const req = { user: { ...ADMIN } };
    const service = {
      referralPayoutsSummary: jest.fn(
        async (_q: unknown, _a: unknown) => ANSWER,
      ),
    };
    // Answers by the request object it is given; any other object (an empty
    // one, a copy) resolves to head office, as the real service does.
    const scope = {
      resolveFromRequest: jest.fn(async (r: unknown) =>
        r === req ? TH_ONLY : HQ_ACCESS,
      ),
    };
    const controller = new ReferralsController(
      service as never,
      { appendRead: jest.fn() } as never,
      scope as never,
    );
    const query = { search: '700003', from: '2026-11-01' };
    await expect(
      controller.listPayoutsSummary(query as never, req as never),
    ).resolves.toBe(ANSWER);
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest.mock.calls[0][0]).toBe(req);
    expect(service.referralPayoutsSummary).toHaveBeenCalledWith(query, TH_ONLY);
  });

  it('refuses a session with no admin identity (401) before the scope or the counts', async () => {
    const service = { referralPayoutsSummary: jest.fn() };
    const scope = { resolveFromRequest: jest.fn(async () => HQ_ACCESS) };
    const controller = new ReferralsController(
      service as never,
      { appendRead: jest.fn() } as never,
      scope as never,
    );
    await expect(
      controller.listPayoutsSummary(
        {} as never,
        { user: { role: 'viewer' } } as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(scope.resolveFromRequest).not.toHaveBeenCalled();
    expect(service.referralPayoutsSummary).not.toHaveBeenCalled();
  });

  it('fails closed with no scope service: nothing is counted as head office', async () => {
    const service = { referralPayoutsSummary: jest.fn(async () => ANSWER) };
    const controller = new ReferralsController(
      service as never,
      { appendRead: jest.fn() } as never,
    );
    await expect(
      controller.listPayoutsSummary(
        {} as never,
        { user: { ...ADMIN } } as never,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.referralPayoutsSummary).not.toHaveBeenCalled();
  });

  it('refuses a Vietnam admin through the real service, before any read', async () => {
    const req = { user: { ...ADMIN } };
    const payouts = { find: jest.fn(), countDocuments: jest.fn() };
    const service = new ReferralsService(
      { find: jest.fn() } as never,
      payouts as never,
      {} as never,
    );
    const scope = {
      resolveFromRequest: jest.fn(async (r: unknown) =>
        r === req ? VN_ONLY : HQ_ACCESS,
      ),
    };
    const controller = new ReferralsController(
      service,
      { appendRead: jest.fn() } as never,
      scope as never,
    );
    await expect(
      controller.listPayoutsSummary({} as never, req as never),
    ).rejects.toThrow(new ForbiddenException(ADMIN_V2_OUT_OF_SCOPE_MESSAGE));
    expect(payouts.find).not.toHaveBeenCalled();
  });
});

describe('GET /admin/referral-payouts/summary with the real AdminScopeService (#4361)', () => {
  let app: INestApplication;
  const service = {
    referralPayoutsSummary: jest.fn(async (_q: unknown, _a: unknown) => ANSWER),
  };
  // The admin_regions store behind the real AdminScopeService: the boot seed
  // (updateOne) and listRegions (find). No rows, so listRegions answers SEA.
  const adminRegionModel = {
    updateOne: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(undefined),
    })),
    find: jest.fn(() => ({
      sort: () => ({ lean: () => ({ exec: () => Promise.resolve([]) }) }),
    })),
  };

  beforeAll(async () => {
    // AuthAdminGuard sets req.user.scope from the admin's stored row
    // (useradmins), never from the token; this stand-in sets it directly.
    const thAdmin = asAdmin({
      ...ADMIN,
      scope: { kind: 'country', countryCodes: ['TH'] },
    });
    const moduleRef = await Test.createTestingModule({
      controllers: [ReferralsController],
      providers: [
        Reflector,
        AdminScopeService,
        ADMIN_SCOPE_PORT_PROVIDER,
        {
          provide: getModelToken(AdminRegion.name),
          useValue: adminRegionModel,
        },
        {
          provide: getModelToken(UserAdmin.name),
          useValue: { findById: jest.fn() },
        },
        { provide: ReferralsService, useValue: service },
        { provide: AdminActivityService, useValue: { appendRead: jest.fn() } },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(thAdmin)
      .overrideGuard(RolesGuard)
      .useValue(thAdmin)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('counts in the scope this request resolves to through the real scope service', async () => {
    await request(app.getHttpServer()).get(PATH).expect(200);
    expect(service.referralPayoutsSummary).toHaveBeenCalledTimes(1);
    expect(service.referralPayoutsSummary).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ countrySet: ['TH'] }),
    );
  });
});
