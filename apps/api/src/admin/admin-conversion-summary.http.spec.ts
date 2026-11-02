import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  INestApplication,
  Logger,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ADMIN_V2_SUMMARY_PATHS } from '@gogocash/contracts';
import request from 'supertest';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AdminInviteService } from './admin-invite.service';
import { ClosedBetaInviteService } from './closed-beta-invite.service';
import { AdminActivityService } from './activity/admin-activity.service';
import { isAdminReadAction } from './activity/admin-activity-read';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';
import { RolesGuard } from './roles.guard';
import { AdminScopeService } from './scope/admin-scope.service';
import { HQ_ACCESS, type AdminGeoAccess } from './scope/admin-geo-scope';
import { AdminSessionService } from './session/admin-session.service';
import { UserAdminService } from './user-admin/user-admin-service';

/*
 * #4361 (BE-02, page 20): the HTTP boundary of the conversion counts. The
 * real route table, the real global ValidationPipe and
 * SanitisedExceptionFilter, and the real AdminService over a fake
 * collection that answers each frame's count, behind stand-in guards (who
 * may reach the route is pinned in admin-rbac-guards.spec.ts). The read
 * sink refuses an unregistered action, as AdminActivityService.appendRead
 * does.
 */

type Row = Record<string, unknown>;
type Pipeline = Row[];

const PATH = ADMIN_V2_SUMMARY_PATHS.conversions;
const FRAMES = ['pending', 'approved', 'rejected'] as const;
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN', 'MY', 'ID', 'PH', 'SG'],
};
const ADMIN = { sub: 'th-admin', email: 'th.ops@gogocash.co', role: 'viewer' };
const MEMBER = '665f0c0ffee0000000000001';
const TH_SCOPE = { $in: ['TH', null] };
const UNAVAILABLE = 'The conversion counts are unavailable right now.';
const TIMED_OUT = Object.assign(new Error('operation exceeded time limit'), {
  code: 50,
  codeName: 'MaxTimeMSExpired',
});
// What the collection answers for each frame's count. MongoDB answers a
// `$count` that matched nothing with no document at all.
const TOTALS: Record<string, number> = {
  pending: 7,
  approved: 11,
  rejected: 0,
};

const frameOf = (match: Row) => {
  const status = match.conversion_status as { $in: RegExp[] };
  return FRAMES.find((frame) => status.$in[0].source.includes(frame));
};

const standIns = [
  { provide: UserAdminService, useValue: {} },
  { provide: AdminInviteService, useValue: {} },
  { provide: ClosedBetaInviteService, useValue: {} },
  { provide: AdminSessionService, useValue: {} },
  { provide: AdminMyCashbackClaimService, useValue: {} },
];

const asAdmin = (user: Record<string, unknown>) => ({
  canActivate: (context: {
    switchToHttp(): { getRequest(): Record<string, unknown> };
  }) => {
    context.switchToHttp().getRequest().user = { ...user };
    return true;
  },
});

/** The real counts over a fake collection; every pipeline is recorded. */
function realService() {
  const state = { timeOut: false };
  const pipelines: Pipeline[] = [];
  const conversionModel = {
    aggregate: jest.fn((pipeline: Pipeline, _options?: unknown) => {
      pipelines.push(pipeline);
      return {
        exec: async () => {
          if (state.timeOut) throw TIMED_OUT;
          const total = TOTALS[frameOf(pipeline[0].$match as Row) ?? ''] ?? 0;
          return total > 0 ? [{ total }] : [];
        },
      };
    }),
  };
  const feeRateModel = { findOne: jest.fn() };
  const service = Object.create(AdminService.prototype) as AdminService;
  Object.assign(service as unknown as Row, { conversionModel, feeRateModel });
  return { service, state, pipelines, conversionModel, feeRateModel };
}

describe('GET /admin/conversion-all/summary over HTTP (#4361)', () => {
  let app: INestApplication;
  let errorLog: jest.SpyInstance;
  const { service, state, pipelines, conversionModel, feeRateModel } =
    realService();
  const summarySpy = jest.spyOn(service, 'conversionListSummary');
  const listSpy = jest
    .spyOn(service, 'getConversionAll')
    .mockResolvedValue({ data: [], pagination: {} } as never);
  const exportSpy = jest
    .spyOn(service, 'exportConversionList')
    .mockResolvedValue({ csv: '', rowCount: 0 });
  // Answers by the request it is given, like the real service: this admin's
  // token resolves to Thailand; a request with no admin to head office.
  const scope = {
    resolveFromRequest: jest.fn(async (req: { user?: { sub?: string } }) =>
      req?.user?.sub === 'th-admin' ? TH_ONLY : HQ_ACCESS,
    ),
  };
  const activity = {
    appendRead: jest.fn(async (input: { action: string }) => {
      if (!isAdminReadAction(input.action)) {
        throw new BadRequestException('action is not a registered read event');
      }
    }),
  };

  beforeAll(async () => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const allow = asAdmin(ADMIN);
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminController],
      providers: [
        Reflector,
        ...standIns,
        { provide: AdminService, useValue: service },
        { provide: AdminScopeService, useValue: scope },
        { provide: AdminActivityService, useValue: activity },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .overrideGuard(RateLimitGuard)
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

  beforeEach(() => {
    jest.clearAllMocks();
    pipelines.length = 0;
    state.timeOut = false;
  });

  it('answers the three counts in the countries this request resolves to, on its own route', async () => {
    const before = Date.now();
    const res = await request(app.getHttpServer()).get(PATH).expect(200);
    const after = Date.now();

    expect(res.body).toEqual({
      summary: {
        counts: { pending: 7, approved: 11, rejected: 0 },
        totals: {},
        items: {},
        asOf: expect.any(String),
      },
    });
    expect(Date.parse(res.body.summary.asOf)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(res.body.summary.asOf)).toBeLessThanOrEqual(after);
    expect(summarySpy).toHaveBeenCalledTimes(1);
    expect(listSpy).not.toHaveBeenCalled();
    expect(exportSpy).not.toHaveBeenCalled();
    expect(feeRateModel.findOne).not.toHaveBeenCalled();
    expect(pipelines).toHaveLength(3);
    for (const pipeline of pipelines) {
      expect(pipeline[0].$match).toMatchObject({ market: TH_SCOPE });
    }
  });

  it('still routes the list and the export to their own handlers', async () => {
    await request(app.getHttpServer()).get('/admin/conversion-all').expect(200);
    await request(app.getHttpServer())
      .get('/admin/conversion-all/export')
      .expect(200);

    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(exportSpy).toHaveBeenCalledTimes(1);
    expect(summarySpy).not.toHaveBeenCalled();
    expect(conversionModel.aggregate).not.toHaveBeenCalled();
  });

  it.each([
    '/admin/conversion-all/pending',
    '/admin/conversion-all/summary/pending',
  ])('answers 404 for %s and counts nothing', async (path) => {
    await request(app.getHttpServer()).get(path).expect(404);

    expect(summarySpy).not.toHaveBeenCalled();
    expect(conversionModel.aggregate).not.toHaveBeenCalled();
  });

  it("takes the list's search, search field and market, never its status or paging, in the scope of this request", async () => {
    await request(app.getHttpServer())
      .get(PATH)
      .query({
        search: MEMBER,
        key: 'aff_sub1',
        market: 'th',
        status: 'rejected',
        page: '3',
        limit: '5',
      })
      .expect(200);

    expect(summarySpy).toHaveBeenCalledTimes(1);
    expect(summarySpy).toHaveBeenCalledWith(
      { search: MEMBER, key: 'aff_sub1', market: 'th' },
      TH_ONLY,
    );
    expect(Object.keys(summarySpy.mock.calls[0][0]).sort()).toEqual([
      'key',
      'market',
      'search',
    ]);
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        originalUrl: expect.stringContaining(PATH),
        user: ADMIN,
      }),
    );
  });

  it('answers the same counts from the same reads with or without a status, paging or a key the list does not read', async () => {
    const plain = await request(app.getHttpServer())
      .get(PATH)
      .query({ market: 'TH' })
      .expect(200);
    const plainReads = pipelines.splice(0);

    const extra = await request(app.getHttpServer())
      .get(PATH)
      .query({
        market: 'TH',
        status: 'approved',
        page: '2',
        limit: '50',
        email: 'ann@example.com',
      })
      .expect(200);

    expect(extra.body.summary.counts).toEqual(plain.body.summary.counts);
    expect(pipelines).toEqual(plainReads);
  });

  it("counts zero and reads nothing for a market outside the admin's countries", async () => {
    const res = await request(app.getHttpServer())
      .get(PATH)
      .query({ market: 'VN' })
      .expect(200);

    expect(res.body.summary.counts).toEqual({
      pending: 0,
      approved: 0,
      rejected: 0,
    });
    expect(conversionModel.aggregate).not.toHaveBeenCalled();
  });

  it('reads a repeated market as the list does: one joined value that names no country, so zeros and no read', async () => {
    const res = await request(app.getHttpServer())
      .get(`${PATH}?market=TH&market=VN`)
      .expect(200);

    expect(summarySpy).toHaveBeenCalledWith(
      { search: undefined, key: undefined, market: 'TH,VN' },
      TH_ONLY,
    );
    expect(res.body.summary.counts).toEqual({
      pending: 0,
      approved: 0,
      rejected: 0,
    });
    expect(conversionModel.aggregate).not.toHaveBeenCalled();
  });

  it('reads a repeated search as the list does: one joined value', async () => {
    await request(app.getHttpServer())
      .get(`${PATH}?search=a&search=b&key=adv_sub1`)
      .expect(200);

    expect(summarySpy).toHaveBeenCalledWith(
      { search: 'a,b', key: 'adv_sub1', market: undefined },
      TH_ONLY,
    );
  });

  it("refuses a search field the list does not have with the API's 400, and reads nothing", async () => {
    const res = await request(app.getHttpServer())
      .get(PATH)
      .query({ search: 'ann@example.com', key: 'email' })
      .expect(400);

    expect(res.body).toEqual({
      statusCode: 400,
      message: 'The search key you provided is not valid.',
      timestamp: expect.any(String),
      path: expect.stringMatching(/^\/admin\/conversion-all\/summary\?/),
    });
    expect(JSON.stringify(res.body)).not.toContain('ann@example.com');
    expect(conversionModel.aggregate).not.toHaveBeenCalled();
  });

  it('answers 500 when a count runs past its bound, never zeros', async () => {
    state.timeOut = true;

    const res = await request(app.getHttpServer()).get(PATH).expect(500);

    expect(res.body).toEqual({
      statusCode: 500,
      message: 'Internal server error',
      timestamp: expect.any(String),
      path: PATH,
    });
  });

  it('writes no read row, with or without a search, as the list writes none', async () => {
    await request(app.getHttpServer()).get(PATH).expect(200);
    await request(app.getHttpServer())
      .get(PATH)
      .query({ search: MEMBER, key: 'aff_sub1' })
      .expect(200);

    expect(summarySpy).toHaveBeenCalledTimes(2);
    expect(activity.appendRead).not.toHaveBeenCalled();
  });
});

describe('AdminController.getConversionAllSummary before any count (#4361)', () => {
  const build = (adminScope: unknown) => {
    const adminService = {
      conversionListSummary: jest.fn(async () => ({ summary: {} })),
    };
    const controller = new AdminController(
      adminService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      adminScope as never,
      {} as never,
      {} as never,
    );
    return { controller, adminService };
  };

  it('refuses a session with no admin identity before reading the scope', async () => {
    const resolveFromRequest = jest.fn(async () => HQ_ACCESS);
    const { controller, adminService } = build({ resolveFromRequest });

    await expect(
      controller.getConversionAllSummary(
        undefined,
        undefined,
        undefined,
        {} as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(resolveFromRequest).not.toHaveBeenCalled();
    expect(adminService.conversionListSummary).not.toHaveBeenCalled();
  });

  it('refuses a session with no admin identity first, even without the scope service', async () => {
    const { controller, adminService } = build(undefined);

    await expect(
      controller.getConversionAllSummary(
        undefined,
        undefined,
        undefined,
        {} as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(adminService.conversionListSummary).not.toHaveBeenCalled();
  });

  it('refuses without the scope service instead of counting as head office', async () => {
    const { controller, adminService } = build(undefined);

    const refused = controller.getConversionAllSummary(
      undefined,
      undefined,
      undefined,
      { user: ADMIN } as never,
    );

    await expect(refused).rejects.toBeInstanceOf(ForbiddenException);
    await expect(refused).rejects.toThrow(UNAVAILABLE);
    expect(adminService.conversionListSummary).not.toHaveBeenCalled();
  });

  it('fails when the scope cannot be read, and counts nothing', async () => {
    const down = new Error('admin store down');
    const { controller, adminService } = build({
      resolveFromRequest: jest.fn(async () => {
        throw down;
      }),
    });

    await expect(
      controller.getConversionAllSummary(undefined, undefined, undefined, {
        user: ADMIN,
      } as never),
    ).rejects.toBe(down);
    expect(adminService.conversionListSummary).not.toHaveBeenCalled();
  });

  it('reads the scope from this very request and counts in it', async () => {
    const req = { user: { sub: 'region-admin', role: 'viewer' } };
    // Answers by the object it is given: only this request is a region admin.
    const resolveFromRequest = jest.fn(async (given: unknown) =>
      given === req ? SEA_REGION : HQ_ACCESS,
    );
    const { controller, adminService } = build({ resolveFromRequest });

    await controller.getConversionAllSummary(
      'ord-a',
      'adv_sub1',
      'VN',
      req as never,
    );

    expect(resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(resolveFromRequest.mock.calls[0][0]).toBe(req);
    expect(adminService.conversionListSummary).toHaveBeenCalledWith(
      { search: 'ord-a', key: 'adv_sub1', market: 'VN' },
      SEA_REGION,
    );
  });
});
