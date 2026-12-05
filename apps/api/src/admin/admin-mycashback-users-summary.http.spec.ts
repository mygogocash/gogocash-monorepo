import 'reflect-metadata';
import {
  BadRequestException,
  INestApplication,
  Logger,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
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
import { AdminRegion } from './scope/admin-region.schema';
import { AdminScopeService } from './scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from './scope/admin-scope.mongo.adapter';
import { HQ_ACCESS, type AdminGeoAccess } from './scope/admin-geo-scope';
import { AdminSessionService } from './session/admin-session.service';
import { UserAdmin } from './user-admin/schemas/user-admin.schema';
import { UserAdminService } from './user-admin/user-admin-service';

/*
 * #4361 (BE-02, page 24): the HTTP boundary of the MyCashback users counts.
 * The real route table, the real global ValidationPipe and the real
 * SanitisedExceptionFilter, behind stand-in guards (who may reach the route
 * is pinned in admin-rbac-guards.spec.ts). The read sink refuses an
 * unregistered action, as AdminActivityService.appendRead does.
 */

const PATH = ADMIN_V2_SUMMARY_PATHS.myCashbackUsers;
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const ADMIN = { sub: 'th-admin', email: 'th.ops@gogocash.co', role: 'viewer' };
const ANSWER = {
  summary: {
    counts: { linked: 3, unlinked: 1, banned: 2 },
    totals: {},
    items: {},
    asOf: '2026-10-30T05:00:00.000Z',
  },
};
const LIST = {
  status: 'success',
  data: [],
  pagination: { page: 1, limit: 12, total: 0, totalPages: 0 },
};

// Two accounts a search matched, as the service answers them.
const MATCHED = ['6600000000000000000000a1', '6600000000000000000000a2'];

const readSink = () => ({
  appendRead: jest.fn(async (input: { action: string }) => {
    if (!isAdminReadAction(input.action)) {
      throw new BadRequestException('action is not a registered read event');
    }
  }),
});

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

describe('GET /admin/list-mycashback-users/summary over HTTP (#4361)', () => {
  let app: INestApplication;
  let errorLog: jest.SpyInstance;
  const service = {
    listMyCashbackUsers: jest.fn(async (_q: unknown, _a: unknown) => LIST),
    myCashbackUsersSummary: jest.fn(async (_q: unknown, _a: unknown) => ANSWER),
    myCashbackUsersMatchedIds: jest.fn(async (_q: unknown, _a: unknown) => []),
  };
  // Answers by the request it is given, like the real service: this admin's
  // token resolves to TH; a request with no admin resolves to head office.
  const scope = {
    resolveFromRequest: jest.fn(async (req: { user?: { sub?: string } }) =>
      req?.user?.sub === 'th-admin' ? TH_ONLY : HQ_ACCESS,
    ),
  };
  const activity = readSink();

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

  beforeEach(() => jest.clearAllMocks());

  it('routes /summary to the counts, never to the list', async () => {
    const res = await request(app.getHttpServer()).get(PATH).expect(200);
    expect(res.body).toEqual(ANSWER);
    expect(service.myCashbackUsersSummary).toHaveBeenCalledTimes(1);
    expect(service.listMyCashbackUsers).not.toHaveBeenCalled();
  });

  it('still routes the list to the list', async () => {
    await request(app.getHttpServer())
      .get('/admin/list-mycashback-users')
      .expect(200);
    expect(service.listMyCashbackUsers).toHaveBeenCalledTimes(1);
    expect(service.myCashbackUsersSummary).not.toHaveBeenCalled();
  });

  it('answers 404 for any other path under the list, and counts nothing', async () => {
    await request(app.getHttpServer())
      .get('/admin/list-mycashback-users/linked')
      .expect(404);
    expect(service.myCashbackUsersSummary).not.toHaveBeenCalled();
    expect(service.listMyCashbackUsers).not.toHaveBeenCalled();
  });

  it("takes the list's own query, paging and sort included, and counts in the scope this request resolves to", async () => {
    await request(app.getHttpServer())
      .get(PATH)
      .query({
        search: 'ann',
        status: 'linked',
        banned: 'active',
        sort: 'name',
        page: '2',
        limit: '20',
      })
      .expect(200);
    expect(service.myCashbackUsersSummary).toHaveBeenCalledWith(
      expect.objectContaining({
        search: 'ann',
        status: 'linked',
        banned: 'active',
        sort: 'name',
        page: 2,
        limit: 20,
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

  it.each([
    [
      'a key the list does not take',
      { market: 'TH' },
      'property market should not exist',
    ],
    [
      'a status the list does not have',
      { status: 'pending' },
      'status must be one of the following values',
    ],
    [
      'a ban filter the list does not have',
      { banned: 'yes' },
      'banned must be one of the following values',
    ],
    [
      'a search longer than the list takes',
      { search: 'a'.repeat(101) },
      'search must be shorter than or equal to 100 characters',
    ],
    ['a page size below 1', { limit: '0' }, 'limit must not be less than 1'],
  ])(
    'refuses %s with 400 before anything is counted or logged',
    async (_label, query, message) => {
      const res = await request(app.getHttpServer())
        .get(PATH)
        .query(query)
        .expect(400);
      expect(res.body.message).toContain(message);
      expect(service.myCashbackUsersSummary).not.toHaveBeenCalled();
      expect(activity.appendRead).not.toHaveBeenCalled();
    },
  );

  it('writes one usermycashback.summary_viewed read row: kind, length and the accounts counted, never the search', async () => {
    await request(app.getHttpServer())
      .get(PATH)
      .query({ search: 'ann@example.com' })
      .expect(200);
    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    expect(activity.appendRead).toHaveBeenCalledWith({
      actor_id: 'th-admin',
      actor_label: 'th.ops@gogocash.co',
      action: 'usermycashback.summary_viewed',
      entity_type: 'usermycashback',
      entity_id: undefined,
      summary: 'Viewed MyCashback user counts',
      // Linked and Not linked split every account counted: 3 + 1.
      metadata: {
        result_count: 4,
        query_kind: 'email',
        query_len: 15,
        subject_ids: [],
      },
    });
    expect(JSON.stringify(activity.appendRead.mock.calls)).not.toContain(
      'ann@example.com',
    );
  });

  it('logs a view with no search too, as the list does', async () => {
    await request(app.getHttpServer()).get(PATH).expect(200);
    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'usermycashback.summary_viewed',
        metadata: {
          result_count: 4,
          query_kind: 'empty',
          query_len: 0,
          subject_ids: [],
        },
      }),
    );
  });

  it('answers no counts when the read row cannot be written', async () => {
    activity.appendRead.mockRejectedValueOnce(new Error('activity store down'));
    const res = await request(app.getHttpServer())
      .get(PATH)
      .query({ search: 'ann' });
    expect(res.status).toBe(500);
    expect(res.body.summary).toBeUndefined();
  });

  it("a searched view's row names the accounts the search matched, as the list's row does, beside every account counted", async () => {
    // The stub answers as head office would; the service owns the scope.
    service.myCashbackUsersMatchedIds.mockResolvedValueOnce(MATCHED);
    const res = await request(app.getHttpServer())
      .get(PATH)
      .query({ search: 'ann@example.com', banned: 'active' })
      .expect(200);
    // The ids go to the row only, never to the page.
    expect(res.body).toEqual(ANSWER);
    expect(service.myCashbackUsersMatchedIds).toHaveBeenCalledTimes(1);
    expect(service.myCashbackUsersMatchedIds).toHaveBeenCalledWith(
      expect.objectContaining({ search: 'ann@example.com', banned: 'active' }),
      TH_ONLY,
    );
    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    expect(activity.appendRead).toHaveBeenCalledWith({
      actor_id: 'th-admin',
      actor_label: 'th.ops@gogocash.co',
      action: 'usermycashback.summary_viewed',
      entity_type: 'usermycashback',
      entity_id: undefined,
      summary: 'Viewed MyCashback user counts',
      // Two accounts named beside the four counted (3 + 1).
      metadata: {
        result_count: 4,
        query_kind: 'email',
        query_len: 15,
        subject_ids: MATCHED,
      },
    });
    expect(JSON.stringify(activity.appendRead.mock.calls)).not.toContain(
      'ann@example.com',
    );
  });

  it('a failed read of the matched accounts fails the view: no counts leave and no row is written', async () => {
    service.myCashbackUsersMatchedIds.mockRejectedValueOnce(
      new Error('operation exceeded time limit'),
    );
    const res = await request(app.getHttpServer())
      .get(PATH)
      .query({ search: 'ann' });
    expect(res.status).toBe(500);
    expect(res.body.summary).toBeUndefined();
    expect(activity.appendRead).not.toHaveBeenCalled();
  });

  it('names every matched account the service hands over, up to 100, in its order, whatever page the request asks for', async () => {
    // The most a row keeps, in falling order, with the list's paging sent: a
    // cut, a sort or a cut to the request's page in the controller fails here.
    const hundred = Array.from(
      { length: 100 },
      (_, n) => `66${'0'.repeat(19)}${(99 - n).toString(16).padStart(3, '0')}`,
    );
    // A hundred accounts named beside the hundred counted (60 + 40).
    service.myCashbackUsersSummary.mockResolvedValueOnce({
      summary: {
        ...ANSWER.summary,
        counts: { linked: 60, unlinked: 40, banned: 0 },
      },
    });
    service.myCashbackUsersMatchedIds.mockResolvedValueOnce(hundred);
    await request(app.getHttpServer())
      .get(PATH)
      .query({ search: 'member', page: '2', limit: '12' })
      .expect(200);
    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          result_count: 100,
          subject_ids: hundred,
        }),
      }),
    );
    // The counts ignore paging, so their row records no page and no limit.
    const [[row]] = activity.appendRead.mock.calls;
    expect(row).not.toHaveProperty('metadata.page');
    expect(row).not.toHaveProperty('metadata.limit');
  });
});

describe('AdminController.listMyCashbackUsersSummary (#4361)', () => {
  const controllerWith = (
    service: unknown,
    scope: unknown,
    activity: unknown,
  ) =>
    new AdminController(
      service as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      scope as never,
      {} as never,
      activity as never,
    );

  it('resolves the scope from this request and hands the service that scope', async () => {
    const req = { user: { ...ADMIN } };
    const service = {
      myCashbackUsersSummary: jest.fn(
        async (_q: unknown, _a: unknown) => ANSWER,
      ),
      myCashbackUsersMatchedIds: jest.fn(
        async (_q: unknown, _a: unknown) => [],
      ),
    };
    // Answers by the request object it is given; any other object (an empty
    // one, a copy) resolves to head office, as the real service does.
    const scope = {
      resolveFromRequest: jest.fn(async (r: unknown) =>
        r === req ? TH_ONLY : HQ_ACCESS,
      ),
    };
    const controller = controllerWith(service, scope, readSink());
    const query = { search: 'ann', banned: 'active' };
    await expect(
      controller.listMyCashbackUsersSummary(query as never, req as never),
    ).resolves.toBe(ANSWER);
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest.mock.calls[0][0]).toBe(req);
    expect(service.myCashbackUsersSummary).toHaveBeenCalledWith(query, TH_ONLY);
  });

  it('refuses a session with no admin identity (401) before the scope, the counts or the log', async () => {
    const service = { myCashbackUsersSummary: jest.fn() };
    const scope = { resolveFromRequest: jest.fn(async () => HQ_ACCESS) };
    const activity = readSink();
    const controller = controllerWith(service, scope, activity);
    await expect(
      controller.listMyCashbackUsersSummary(
        {} as never,
        { user: { role: 'viewer' } } as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(scope.resolveFromRequest).not.toHaveBeenCalled();
    expect(service.myCashbackUsersSummary).not.toHaveBeenCalled();
    expect(activity.appendRead).not.toHaveBeenCalled();
  });

  it('fails closed with no scope service: nothing is counted as head office', async () => {
    const service = { myCashbackUsersSummary: jest.fn(async () => ANSWER) };
    const activity = readSink();
    const controller = controllerWith(service, undefined, activity);
    await expect(
      controller.listMyCashbackUsersSummary(
        {} as never,
        { user: { ...ADMIN } } as never,
      ),
    ).rejects.toBeInstanceOf(TypeError);
    expect(service.myCashbackUsersSummary).not.toHaveBeenCalled();
    expect(activity.appendRead).not.toHaveBeenCalled();
  });

  it('reads the matched accounts in the scope this request resolves to, and names them in the row', async () => {
    const req = { user: { ...ADMIN } };
    const service = {
      myCashbackUsersSummary: jest.fn(
        async (_q: unknown, _a: unknown) => ANSWER,
      ),
      myCashbackUsersMatchedIds: jest.fn(
        async (_q: unknown, _a: unknown) => MATCHED,
      ),
    };
    const scope = {
      resolveFromRequest: jest.fn(async (r: unknown) =>
        r === req ? TH_ONLY : HQ_ACCESS,
      ),
    };
    const activity = readSink();
    const controller = controllerWith(service, scope, activity);
    const query = { search: 'ann', banned: 'active' };
    await expect(
      controller.listMyCashbackUsersSummary(query as never, req as never),
    ).resolves.toBe(ANSWER);
    expect(service.myCashbackUsersMatchedIds).toHaveBeenCalledTimes(1);
    expect(service.myCashbackUsersMatchedIds).toHaveBeenCalledWith(
      query,
      TH_ONLY,
    );
    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          result_count: 4,
          subject_ids: MATCHED,
        }),
      }),
    );
  });
});

describe('GET /admin/list-mycashback-users/summary with the real AdminScopeService (#4361)', () => {
  let app: INestApplication;
  const service = {
    myCashbackUsersSummary: jest.fn(async (_q: unknown, _a: unknown) => ANSWER),
    myCashbackUsersMatchedIds: jest.fn(async (_q: unknown, _a: unknown) => []),
  };
  const activity = readSink();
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
      controllers: [AdminController],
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
        ...standIns,
        { provide: AdminService, useValue: service },
        { provide: AdminActivityService, useValue: activity },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(thAdmin)
      .overrideGuard(RolesGuard)
      .useValue(thAdmin)
      .overrideGuard(RateLimitGuard)
      .useValue(thAdmin)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('counts in the scope this request resolves to through the real scope service, and logs the view', async () => {
    await request(app.getHttpServer()).get(PATH).expect(200);
    expect(service.myCashbackUsersSummary).toHaveBeenCalledTimes(1);
    expect(service.myCashbackUsersSummary).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ countrySet: ['TH'] }),
    );
    expect(activity.appendRead).toHaveBeenCalledTimes(1);
  });

  it('reads the matched accounts in that same scope', async () => {
    await request(app.getHttpServer())
      .get(PATH)
      .query({ search: 'ann' })
      .expect(200);
    expect(service.myCashbackUsersMatchedIds).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: 'ann' }),
      expect.objectContaining({ countrySet: ['TH'] }),
    );
  });
});
