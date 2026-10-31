import 'reflect-metadata';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { ADMIN_V2_SUMMARY_PATHS } from '@gogocash/contracts';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminRegion } from '../scope/admin-region.schema';
import { AdminScopeService } from '../scope/admin-scope.service';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { WithdrawFeeCouponsController } from './withdraw-fee-coupons.controller';
import { WithdrawFeeCouponsService } from './withdraw-fee-coupons.service';

/*
 * #4361 (BE-02, page 49): the HTTP boundary of the fee coupon frames. The
 * real route table, the real global ValidationPipe and the real
 * SanitisedExceptionFilter, behind stand-in guards (who may reach the route
 * is pinned in admin-rbac-guards.spec.ts). Like the list, the frames read
 * no country scope: the stub scope throws if it is asked, and the real
 * scope service's store stays unread for every kind of admin.
 */

const PATH = ADMIN_V2_SUMMARY_PATHS.feeCoupons;
const LIST = '/admin/withdraw-fee-coupons';
const ANSWER = {
  summary: {
    counts: { live: 6, ended: 1, used_this_month: 10 },
    totals: { waived_this_month: { amount: 119.34, currency: 'THB' } },
    items: {
      [`c0${'0'.repeat(21)}1`]: {
        counts: { used_this_month: 4 },
        totals: { waived: { amount: 80, currency: 'THB' } },
      },
    },
    asOf: '2026-11-15T05:00:00.000Z',
  },
};
const LIST_PAGE = { data: [], total: 0, page: 1, limit: 20 };
const HQ_ADMIN = { sub: 'hq-admin', role: 'viewer', scope: { kind: 'hq' } };

const couponService = () => ({
  list: jest.fn(async (_params: unknown) => LIST_PAGE),
  summary: jest.fn(async (_search?: string) => ANSWER),
});

const standIn = (who: () => Record<string, unknown>) => ({
  canActivate: (context: {
    switchToHttp(): { getRequest(): Record<string, unknown> };
  }) => {
    context.switchToHttp().getRequest().user = { ...who() };
    return true;
  },
});

describe('GET /admin/withdraw-fee-coupons/summary over HTTP (#4361)', () => {
  let app: INestApplication;
  let errorLog: jest.SpyInstance;
  const service = couponService();
  const scope = {
    resolveFromRequest: jest.fn(async () => {
      throw new Error('the fee coupon frames must not read a scope');
    }),
  };

  beforeAll(async () => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const allow = standIn(() => HQ_ADMIN);
    const moduleRef = await Test.createTestingModule({
      controllers: [WithdrawFeeCouponsController],
      providers: [
        Reflector,
        { provide: WithdrawFeeCouponsService, useValue: service },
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

  it('routes /summary to the frames, never to the list, and never asks for a scope', async () => {
    const res = await request(app.getHttpServer()).get(PATH).expect(200);
    expect(res.body).toEqual(ANSWER);
    expect(service.summary).toHaveBeenCalledTimes(1);
    expect(service.list).not.toHaveBeenCalled();
    expect(scope.resolveFromRequest).not.toHaveBeenCalled();
  });

  it('still routes the list to the list (PIN)', async () => {
    await request(app.getHttpServer()).get(LIST).expect(200);
    expect(service.list).toHaveBeenCalledTimes(1);
    expect(service.summary).not.toHaveBeenCalled();
  });

  it('answers 404 for any other GET path under the list, and counts nothing (PIN)', async () => {
    await request(app.getHttpServer()).get(`${LIST}/live`).expect(404);
    expect(service.summary).not.toHaveBeenCalled();
    expect(service.list).not.toHaveBeenCalled();
  });

  it("takes the list's own query: the search; page, limit and any other key are ignored, with no 400", async () => {
    const query = {
      search: 'free',
      page: '2',
      limit: '5',
      status: 'live',
      market: 'TH',
    };
    await request(app.getHttpServer()).get(PATH).query(query).expect(200);
    await request(app.getHttpServer()).get(LIST).query(query).expect(200);
    expect(service.summary.mock.calls).toEqual([['free']]);
    expect(service.list.mock.calls).toEqual([
      [{ page: 2, limit: 5, search: 'free' }],
    ]);
  });

  const READINGS: Array<[string, string, string | undefined]> = [
    ['no search', '', undefined],
    ['an empty search', 'search=', ''],
    ['a plain search', 'search=free', 'free'],
    [
      'a padded search, passed on untrimmed',
      'search=%20%20free%20%20',
      '  free  ',
    ],
    ['a repeated key', 'search=free&search=team', 'free,team'],
  ];

  it.each(READINGS)(
    'reads the search exactly as the list reads it (%s)',
    async (_label, query, expected) => {
      const suffix = query ? `?${query}` : '';
      await request(app.getHttpServer()).get(`${PATH}${suffix}`).expect(200);
      await request(app.getHttpServer()).get(`${LIST}${suffix}`).expect(200);
      expect(service.summary.mock.calls).toEqual([[expected]]);
      expect(service.list.mock.calls[0][0]).toMatchObject({
        search: expected,
      });
    },
  );

  it('a read that times out answers 500 and no frames, never zeros', async () => {
    const timedOut = Object.assign(new Error('operation exceeded time limit'), {
      code: 50,
      codeName: 'MaxTimeMSExpired',
    });
    service.summary.mockRejectedValueOnce(timedOut);
    const res = await request(app.getHttpServer()).get(PATH);
    expect(res.status).toBe(500);
    expect(res.body.summary).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('exceeded time limit');
  });
});

describe('GET /admin/withdraw-fee-coupons/summary for every kind of admin, with the real AdminScopeService (#4361)', () => {
  let app: INestApplication;
  let user: Record<string, unknown> = HQ_ADMIN;
  const service = couponService();
  // The admin_regions store behind the real scope service: the boot seed
  // (updateOne) and listRegions (find), with a region that has Thailand and
  // one that does not.
  const regionModel = {
    updateOne: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(undefined),
    })),
    find: jest.fn(() => ({
      sort: () => ({
        lean: () => ({
          exec: () =>
            Promise.resolve([
              { slug: 'mekong', label: 'Mekong', countryCodes: ['VN', 'LA'] },
              {
                slug: 'sea',
                label: 'Southeast Asia',
                countryCodes: ['TH', 'VN', 'PH', 'LA'],
              },
            ]),
        }),
      }),
    })),
  };
  const userAdminModel = { findById: jest.fn() };
  // Thailand is the market the waived money comes from (the bank rail is
  // Thai only), so it is the one a gate would key on.
  const TOKENS: Array<[string, Record<string, unknown>]> = [
    ['head office', HQ_ADMIN],
    [
      'a country admin with Thailand',
      {
        sub: 'th-admin',
        role: 'viewer',
        scope: { kind: 'country', countryCodes: ['TH'] },
      },
    ],
    [
      'a country admin without Thailand',
      {
        sub: 'vn-admin',
        role: 'viewer',
        scope: { kind: 'country', countryCodes: ['VN'] },
      },
    ],
    [
      'an admin with an empty assignment',
      {
        sub: 'none-admin',
        role: 'viewer',
        scope: { kind: 'country', countryCodes: [] },
      },
    ],
    [
      'a region admin whose region has Thailand',
      {
        sub: 'sea-admin',
        role: 'viewer',
        scope: { kind: 'region', regionIds: ['sea'] },
      },
    ],
    [
      'a region admin whose region lacks Thailand',
      {
        sub: 'mekong-admin',
        role: 'viewer',
        scope: { kind: 'region', regionIds: ['mekong'] },
      },
    ],
  ];

  beforeAll(async () => {
    const asUser = standIn(() => user);
    const moduleRef = await Test.createTestingModule({
      controllers: [WithdrawFeeCouponsController],
      providers: [
        Reflector,
        AdminScopeService,
        { provide: getModelToken(AdminRegion.name), useValue: regionModel },
        { provide: getModelToken(UserAdmin.name), useValue: userAdminModel },
        { provide: WithdrawFeeCouponsService, useValue: service },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(asUser)
      .overrideGuard(RolesGuard)
      .useValue(asUser)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    user = HQ_ADMIN;
  });

  it.each(TOKENS)(
    'answers %s the same frames, and reads no scope, like the list',
    async (_label, token) => {
      user = token;
      const res = await request(app.getHttpServer())
        .get(PATH)
        .query({ search: 'free' })
        .expect(200);
      expect(res.body).toEqual(ANSWER);
      expect(service.summary.mock.calls).toEqual([['free']]);
      expect(regionModel.find).not.toHaveBeenCalled();
      expect(userAdminModel.findById).not.toHaveBeenCalled();
    },
  );
});

describe('WithdrawFeeCouponsController.summary (#4361)', () => {
  it('hands the service the search alone and never asks for a scope', async () => {
    const service = couponService();
    const scope = {
      resolveFromRequest: jest.fn(async () => {
        throw new Error('no scope here');
      }),
    };
    const controller = new WithdrawFeeCouponsController(
      service as never,
      scope as never,
    );
    await expect(controller.summary('free')).resolves.toBe(ANSWER);
    expect(service.summary.mock.calls).toEqual([['free']]);
    expect(scope.resolveFromRequest).not.toHaveBeenCalled();
  });

  it('answers without a scope service as well: it never needs one', async () => {
    const service = couponService();
    const controller = new WithdrawFeeCouponsController(service as never);
    await expect(controller.summary(undefined)).resolves.toBe(ANSWER);
    expect(service.summary.mock.calls).toEqual([[undefined]]);
  });
});
