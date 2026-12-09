import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { ADMIN_V2_SUMMARY_PATHS } from '@gogocash/contracts';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminScopeService } from '../scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from '../scope/admin-scope.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { AdminRegion } from '../scope/admin-region.schema';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { CreditScoresController } from './credit-scores.controller';
import { CreditScoresService } from './credit-scores.service';

/*
 * #4361 (BE-02, page 25): the HTTP boundary of the tier counts. The real
 * global ValidationPipe in front of the real controller proves the route
 * order (`summary` above `:userId`) and the list's own query over HTTP.
 */

const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const MEMBER_ID = '65f0000000000000000000a1';
const ANSWER = {
  summary: {
    counts: { Gold: 2, none: 1 },
    totals: {},
    items: {},
    asOf: '2026-10-30T05:00:00.000Z',
  },
};

describe('GET /admin/credit-scores/summary over HTTP (#4361)', () => {
  let app: INestApplication;
  const service = {
    findAll: jest.fn(async () => ({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    })),
    getConfig: jest.fn(async () => ({})),
    getUserDetail: jest.fn(async (_userId: string, _access: unknown) => ({
      user: {},
      breakdown: {},
    })),
    getAudit: jest.fn(async () => []),
    summary: jest.fn(async (_query: unknown, _access: unknown) => ANSWER),
    // #5041: the summary handler also reads the members a search matched.
    summaryMatchedIds: jest.fn(async () => [] as string[]),
  };
  // Answers by the request it is given, like the real service: this admin's
  // token resolves to TH; a request with no admin resolves to head office.
  const scope = {
    resolveFromRequest: jest.fn(async (req: { user?: { sub?: string } }) =>
      req?.user?.sub === 'th-admin' ? TH_ONLY : HQ_ACCESS,
    ),
  };

  beforeAll(async () => {
    const allow = {
      canActivate: (context: {
        switchToHttp(): { getRequest(): Record<string, unknown> };
      }) => {
        context.switchToHttp().getRequest().user = {
          sub: 'th-admin',
          role: 'viewer',
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [CreditScoresController],
      providers: [
        Reflector,
        { provide: CreditScoresService, useValue: service },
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
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  it('routes /summary to the counts, never to the member read (:userId)', async () => {
    const res = await request(app.getHttpServer())
      .get(ADMIN_V2_SUMMARY_PATHS.creditScores)
      .expect(200);
    expect(service.summary).toHaveBeenCalledTimes(1);
    expect(service.getUserDetail).not.toHaveBeenCalled();
    expect(res.body).toEqual(ANSWER);
  });

  it('still routes a member id to the member read', async () => {
    await request(app.getHttpServer())
      .get(`/admin/credit-scores/${MEMBER_ID}`)
      .expect(200);
    expect(service.getUserDetail).toHaveBeenCalledWith(MEMBER_ID, TH_ONLY);
    expect(service.summary).not.toHaveBeenCalled();
  });

  it("takes the list's own query, paging included, and counts in the scope this request resolves to", async () => {
    await request(app.getHttpServer())
      .get(ADMIN_V2_SUMMARY_PATHS.creditScores)
      .query({
        search: 'ann',
        tier: 'Gold',
        minScore: '100',
        maxScore: '500',
        page: '2',
        limit: '5',
      })
      .expect(200);
    expect(service.summary).toHaveBeenCalledWith(
      expect.objectContaining({
        search: 'ann',
        tier: 'Gold',
        minScore: '100',
        maxScore: '500',
        page: '2',
        limit: '5',
      }),
      TH_ONLY,
    );
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        originalUrl: expect.stringContaining(
          ADMIN_V2_SUMMARY_PATHS.creditScores,
        ),
        user: { sub: 'th-admin', role: 'viewer' },
      }),
    );
  });

  it.each([
    [
      'a key the list does not take',
      { status: 'active' },
      'property status should not exist',
    ],
    [
      'a score bound that is not a number',
      { minScore: 'abc' },
      'minScore must be a number string',
    ],
  ])(
    'refuses %s with 400 before anything is counted',
    async (_label, query, message) => {
      const res = await request(app.getHttpServer())
        .get(ADMIN_V2_SUMMARY_PATHS.creditScores)
        .query(query)
        .expect(400);
      expect(JSON.stringify(res.body)).toContain(message);
      expect(service.summary).not.toHaveBeenCalled();
    },
  );
});

describe('CreditScoresController.summary (#4361)', () => {
  it('resolves the scope from this request and hands the service that scope', async () => {
    const req = { user: { sub: 'th-admin' } };
    const service = {
      summary: jest.fn(async (_query: unknown, _access: unknown) => ANSWER),
      // #5041: the summary handler also reads the members a search matched.
      summaryMatchedIds: jest.fn(async () => [] as string[]),
    };
    // Answers by the request object it is given; any other object (an empty
    // one, a copy) resolves to head office, as the real service does.
    const scope = {
      resolveFromRequest: jest.fn(async (r: unknown) =>
        r === req ? TH_ONLY : HQ_ACCESS,
      ),
    };
    const controller = new CreditScoresController(
      service as never,
      { appendRead: jest.fn() } as never,
      scope as never,
    );
    const query = { search: 'ann', tier: 'Gold' };
    await expect(
      controller.summary(query as never, req as never),
    ).resolves.toBe(ANSWER);
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest.mock.calls[0][0]).toBe(req);
    expect(service.summary).toHaveBeenCalledWith(query, TH_ONLY);
  });
});

describe('GET /admin/credit-scores/summary with the real AdminScopeService (#4361)', () => {
  let app: INestApplication;
  const service = {
    summary: jest.fn(async (_query: unknown, _access: unknown) => ANSWER),
    // #5041: the summary handler also reads the members a search matched.
    summaryMatchedIds: jest.fn(async () => [] as string[]),
  };
  // The admin_regions store behind the real AdminScopeService: the boot seed
  // (updateOne) and listRegions (find). No rows are stored, so listRegions
  // answers SEA; a country scope such as the one below ignores the regions.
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
    const thAdmin = {
      canActivate: (context: {
        switchToHttp(): { getRequest(): Record<string, unknown> };
      }) => {
        context.switchToHttp().getRequest().user = {
          sub: 'th-admin',
          role: 'viewer',
          scope: { kind: 'country', countryCodes: ['TH'] },
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [CreditScoresController],
      providers: [
        Reflector,
        AdminScopeService,
        ADMIN_SCOPE_PORT_PROVIDER,
        { provide: CreditScoresService, useValue: service },
        { provide: AdminActivityService, useValue: { appendRead: jest.fn() } },
        {
          provide: getModelToken(AdminRegion.name),
          useValue: adminRegionModel,
        },
        {
          provide: getModelToken(UserAdmin.name),
          useValue: { findById: jest.fn() },
        },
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

  it('counts in the market this request resolves to, through the real scope service', async () => {
    await request(app.getHttpServer())
      .get(ADMIN_V2_SUMMARY_PATHS.creditScores)
      .expect(200);
    expect(service.summary).toHaveBeenCalledTimes(1);
    expect(service.summary).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ countrySet: ['TH'] }),
    );
  });
});
