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
import {
  ADMIN_V2_CONVERSION_EXPORT_COLUMNS,
  ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS,
  ADMIN_V2_CONVERSION_EXPORT_PATH,
  ADMIN_V2_CONVERSION_EXPORT_TOO_LARGE_MESSAGE,
} from '@gogocash/contracts';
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
import { CONVERSION_EXPORT_MARKET_MESSAGE } from './conversion-export';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';
import { RolesGuard } from './roles.guard';
import { AdminScopeService } from './scope/admin-scope.service';
import { HQ_ACCESS, type AdminGeoAccess } from './scope/admin-geo-scope';
import { AdminSessionService } from './session/admin-session.service';
import { UserAdminService } from './user-admin/user-admin-service';

/*
 * #4364 (BE-23): the HTTP boundary of the conversion list export. The real
 * route table, the real global ValidationPipe and SanitisedExceptionFilter,
 * and the real AdminService over fake collections, behind stand-in guards
 * (who may reach the route is pinned in admin-rbac-guards.spec.ts). The read
 * sink refuses an unregistered action, as AdminActivityService.appendRead
 * does.
 */

const PATH = ADMIN_V2_CONVERSION_EXPORT_PATH;
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const ADMIN = {
  sub: 'th-admin',
  email: 'th.ops@gogocash.co',
  role: 'support',
};
const SEARCH = '665f0c0ffee0000000000001';
const ROWS = [
  {
    conversion_id: 600102,
    datetime_conversion: new Date('2026-10-27T08:15:00.000Z'),
    offer_name: 'Shopee TH',
    offer_id: 5005,
    merchant_id: 103851,
    market: 'TH',
    aff_sub1: `user_id:${SEARCH}`,
    adv_sub1: 'A-1',
    currency: 'THB',
    sale_amount: 100.456,
    payout: 5.999,
    payoutNew: 4.8,
    conversion_status: 'paid',
  },
  {
    conversion_id: 600101,
    datetime_conversion: new Date('2026-10-26T08:15:00.000Z'),
    offer_name: '=Promo shop',
    offer_id: 5005,
    merchant_id: 103851,
    market: 'TH',
    aff_sub1: `user_id:${SEARCH}`,
    adv_sub1: 'A-2',
    currency: 'THB',
    sale_amount: 10,
    payout: 1,
    payoutNew: 0.8,
    conversion_status: 'pending',
  },
];
const EXPECTED_CSV =
  '﻿' +
  [
    ADMIN_V2_CONVERSION_EXPORT_COLUMNS.join(','),
    `600102,2026-10-27T08:15:00.000Z,Shopee TH,5005,103851,TH,${SEARCH},A-1,,,,THB,100.45,5.99,4.80,approved`,
    `600101,2026-10-26T08:15:00.000Z,'=Promo shop,5005,103851,TH,${SEARCH},A-2,,,,THB,10.00,1.00,0.80,pending`,
  ].join('\n') +
  '\n';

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

/** The real export over fake collections: `count` matches, `rows` read. */
function realService() {
  const state = { count: ROWS.length, rows: ROWS as unknown[] };
  const conversionModel = {
    aggregate: jest.fn((pipeline: Array<Record<string, unknown>>) => ({
      exec: async () =>
        pipeline.some((stage) => '$count' in stage)
          ? [{ total: state.count }]
          : state.rows,
    })),
  };
  const feeRateModel = {
    findOne: jest.fn(() => ({
      exec: async () => ({ system: 20, max_cap: 300 }),
    })),
  };
  const service = Object.create(AdminService.prototype) as AdminService;
  Object.assign(service as unknown as Record<string, unknown>, {
    conversionModel,
    feeRateModel,
  });
  return { service, state, conversionModel };
}

const utcDay = () => new Date().toISOString().slice(0, 10);

describe('GET /admin/conversion-all/export over HTTP (#4364)', () => {
  let app: INestApplication;
  let errorLog: jest.SpyInstance;
  const { service, state, conversionModel } = realService();
  const exportSpy = jest.spyOn(service, 'exportConversionList');
  const listSpy = jest
    .spyOn(service, 'getConversionAll')
    .mockResolvedValue({ data: [], pagination: {} } as never);
  // Answers by the request it is given, like the real service.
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
    state.count = ROWS.length;
    state.rows = ROWS;
  });

  it('sends the file as an uncached CSV download named for the day', async () => {
    const before = utcDay();
    const res = await request(app.getHttpServer()).get(PATH).expect(200);
    const after = utcDay();

    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect([
      `attachment; filename="conversions-${before}.csv"`,
      `attachment; filename="conversions-${after}.csv"`,
    ]).toContain(res.headers['content-disposition']);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(Buffer.from(res.text, 'utf8').subarray(0, 3)).toEqual(
      Buffer.from([0xef, 0xbb, 0xbf]),
    );
    expect(res.text).toBe(EXPECTED_CSV);
  });

  it('is its own route: it never answers the list, and the list never answers it', async () => {
    await request(app.getHttpServer()).get(PATH).expect(200);
    expect(exportSpy).toHaveBeenCalledTimes(1);
    expect(listSpy).not.toHaveBeenCalled();

    jest.clearAllMocks();
    await request(app.getHttpServer()).get('/admin/conversion-all').expect(200);
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(exportSpy).not.toHaveBeenCalled();
    expect(activity.appendRead).not.toHaveBeenCalled();
  });

  it("takes the list's filters and exports in the countries this request resolves to", async () => {
    await request(app.getHttpServer())
      .get(PATH)
      .query({ search: SEARCH, key: 'aff_sub1', status: 'paid', market: 'th' })
      .expect(200);

    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({ user: ADMIN }),
    );
    expect(exportSpy).toHaveBeenCalledWith(
      { search: SEARCH, key: 'aff_sub1', status: 'paid', market: 'th' },
      TH_ONLY,
    );
  });

  it('writes one conversion.list_exported read with the count and the search kind, never the search', async () => {
    await request(app.getHttpServer())
      .get(PATH)
      .query({ search: SEARCH, key: 'aff_sub1' })
      .expect(200);

    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    expect(activity.appendRead).toHaveBeenCalledWith({
      actor_id: 'th-admin',
      actor_label: 'th.ops@gogocash.co',
      action: 'conversion.list_exported',
      entity_type: 'conversion',
      summary: 'Exported the conversion list',
      metadata: { result_count: 2, query_kind: 'objectid', query_len: 24 },
    });
    expect(JSON.stringify(activity.appendRead.mock.calls)).not.toContain(
      SEARCH,
    );
  });

  it('logs a search with no field picked as no search, because the list ignores it', async () => {
    await request(app.getHttpServer())
      .get(PATH)
      .query({ search: 'ann@example.com' })
      .expect(200);

    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { result_count: 2, query_kind: 'empty', query_len: 0 },
      }),
    );
    expect(JSON.stringify(activity.appendRead.mock.calls)).not.toContain(
      'ann@example.com',
    );
  });

  it('logs a header-only export as a read of 0 rows', async () => {
    state.count = 0;
    state.rows = [];

    const res = await request(app.getHttpServer()).get(PATH).expect(200);

    expect(res.text).toBe(`﻿${ADMIN_V2_CONVERSION_EXPORT_COLUMNS.join(',')}\n`);
    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ result_count: 0 }),
      }),
    );
  });

  it('sends no file when the read cannot be logged', async () => {
    activity.appendRead.mockRejectedValueOnce(new Error('activity log down'));

    const res = await request(app.getHttpServer()).get(PATH).expect(500);

    expect(res.body).toEqual({
      statusCode: 500,
      message: 'Internal server error',
      timestamp: expect.any(String),
      path: PATH,
    });
    expect(res.text).not.toContain('Shopee TH');
    expect(res.headers['content-disposition']).toBeUndefined();
  });

  it.each([
    ['page', { page: '1' }, 'property page should not exist'],
    ['limit', { limit: '10' }, 'property limit should not exist'],
    ['an unknown key', { email: 'x' }, 'property email should not exist'],
    ['two markets', { market: ['TH', 'VN'] }, 'market must be a string'],
  ])(
    'refuses %s with the API envelope, and reads and logs nothing',
    async (_label, query, message) => {
      const res = await request(app.getHttpServer())
        .get(PATH)
        .query(query)
        .expect(400);

      expect(res.body).toEqual({
        statusCode: 400,
        message,
        timestamp: expect.any(String),
        path: expect.stringMatching(/^\/admin\/conversion-all\/export\?/),
      });
      expect(conversionModel.aggregate).not.toHaveBeenCalled();
      expect(activity.appendRead).not.toHaveBeenCalled();
    },
  );

  it.each(['THA', 'Thailand', 'T1'])(
    'refuses the mistyped market %p with a 400, never a wider file, and logs nothing',
    async (market) => {
      const res = await request(app.getHttpServer())
        .get(PATH)
        .query({ market })
        .expect(400);

      expect(res.body).toMatchObject({
        statusCode: 400,
        message: CONVERSION_EXPORT_MARKET_MESSAGE,
      });
      expect(conversionModel.aggregate).not.toHaveBeenCalled();
      expect(activity.appendRead).not.toHaveBeenCalled();
    },
  );

  it(`refuses more than ${ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS} matches with the agreed message, and logs nothing`, async () => {
    state.count = ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS + 1;

    const res = await request(app.getHttpServer()).get(PATH).expect(400);

    expect(res.body).toEqual({
      statusCode: 400,
      message: ADMIN_V2_CONVERSION_EXPORT_TOO_LARGE_MESSAGE,
      timestamp: expect.any(String),
      path: PATH,
    });
    expect(activity.appendRead).not.toHaveBeenCalled();
  });
});

describe('AdminController.exportConversionList refusals (#4364)', () => {
  const build = (adminScope: unknown) => {
    const adminService = { exportConversionList: jest.fn() };
    const activity = { appendRead: jest.fn() };
    const controller = new AdminController(
      adminService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      adminScope as never,
      {} as never,
      activity as never,
    );
    const res = { setHeader: jest.fn(), send: jest.fn() };
    return { controller, adminService, activity, res };
  };

  it('refuses without the scope service instead of exporting as head office', async () => {
    const { controller, adminService, activity, res } = build(undefined);

    await expect(
      controller.exportConversionList(
        {},
        { user: ADMIN } as never,
        res as never,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(adminService.exportConversionList).not.toHaveBeenCalled();
    expect(activity.appendRead).not.toHaveBeenCalled();
    expect(res.send).not.toHaveBeenCalled();
  });

  it('refuses a session with no admin identity before reading the scope', async () => {
    const resolveFromRequest = jest.fn();
    const { controller, adminService, res } = build({ resolveFromRequest });

    await expect(
      controller.exportConversionList({}, {} as never, res as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(resolveFromRequest).not.toHaveBeenCalled();
    expect(adminService.exportConversionList).not.toHaveBeenCalled();
    expect(res.send).not.toHaveBeenCalled();
  });
});
