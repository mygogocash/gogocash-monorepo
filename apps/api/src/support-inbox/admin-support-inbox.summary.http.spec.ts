import 'reflect-metadata';
import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import {
  ADMIN_V2_INBOX_SEARCH_MESSAGE,
  ADMIN_V2_SUMMARY_PATHS,
} from '@gogocash/contracts';
import request from 'supertest';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { AdminRegion } from '../admin/scope/admin-region.schema';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from '../admin/scope/admin-scope.mongo.adapter';
import { UserAdmin } from '../admin/user-admin/schemas/user-admin.schema';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../common/validation-pipe.options';

import { AdminSupportInboxController } from './admin-support-inbox.controller';
import { SupportInboxService } from './support-inbox.service';

/*
 * #4361 (BE-02, page 12): the HTTP boundary of the side menu counts. The real
 * global ValidationPipe and the list's own query pipe sit in front of the real
 * controller, so the route order (`summary` above `:threadId`) and the list's
 * filters are proven over HTTP.
 */

const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const THREAD_ID = '65f0000000000000000000aa';
const ANSWER = {
  summary: {
    counts: { all: 4, waiting: 2, in_app: 2, line_oa: 1, messenger: 1 },
    totals: {},
    items: {},
    asOf: '2026-10-30T05:00:00.000Z',
  },
};

const MEMBER = '65f0000000000000000000a1';

describe('GET /admin/customer-inbox/summary over HTTP (#4361)', () => {
  let app: INestApplication;
  const inbox = {
    summarizeThreads: jest.fn(
      async (_query: unknown, _access: unknown) => ANSWER,
    ),
    // #4273 slice 3: a searched count also names the members it matched.
    summarizeThreadSearch: jest.fn(
      async (_query: unknown, _access: unknown) => ({
        response: ANSWER,
        matchedMemberIds: [MEMBER],
      }),
    ),
    getThread: jest.fn(async (_id: string, _access: unknown) => ({
      thread: { id: THREAD_ID, gogocashUserId: null },
      messages: [],
    })),
    getThreadPaged: jest.fn(async () => ({
      thread: { id: THREAD_ID, gogocashUserId: null },
      messages: [],
      next_before: null,
    })),
    listThreads: jest.fn(async () => []),
    listThreadsPaged: jest.fn(async () => ({ items: [], next_cursor: null })),
  };
  const activity = {
    append: jest.fn(async (_input: unknown) => undefined),
    appendRead: jest.fn(async (_input: unknown) => undefined),
  };
  // Answers by the request it is given, like the real service.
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
          username: 'agent',
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminSupportInboxController],
      providers: [
        Reflector,
        { provide: SupportInboxService, useValue: inbox },
        { provide: AdminActivityService, useValue: activity },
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

  it('routes /summary to the counts, never to the thread read (:threadId), and writes no read row', async () => {
    const res = await request(app.getHttpServer())
      .get(ADMIN_V2_SUMMARY_PATHS.customerInbox)
      .expect(200);
    expect(inbox.summarizeThreads).toHaveBeenCalledTimes(1);
    expect(inbox.summarizeThreads).toHaveBeenCalledWith(
      { unanswered: false },
      TH_ONLY,
    );
    expect(inbox.getThread).not.toHaveBeenCalled();
    expect(inbox.getThreadPaged).not.toHaveBeenCalled();
    expect(activity.appendRead).not.toHaveBeenCalled();
    expect(res.body).toEqual(ANSWER);
  });

  it('still routes a thread id to the thread read', async () => {
    await request(app.getHttpServer())
      .get(`/admin/customer-inbox/${THREAD_ID}`)
      .expect(200);
    expect(inbox.getThread).toHaveBeenCalledWith(THREAD_ID, TH_ONLY);
    expect(inbox.summarizeThreads).not.toHaveBeenCalled();
  });

  it("takes the list's filters, ignores its paging, and counts in the scope this request resolves to", async () => {
    await request(app.getHttpServer())
      .get(ADMIN_V2_SUMMARY_PATHS.customerInbox)
      .query({
        channel: 'line_oa',
        status: 'open',
        unanswered: '1',
        paged: '1',
        limit: '20',
        cursor: 'abc_1',
      })
      .expect(200);
    expect(inbox.summarizeThreads).toHaveBeenCalledWith(
      { channel: 'line_oa', status: 'open', unanswered: true },
      TH_ONLY,
    );
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        originalUrl: expect.stringContaining(
          ADMIN_V2_SUMMARY_PATHS.customerInbox,
        ),
        user: { sub: 'th-admin', username: 'agent' },
      }),
    );
  });

  it("takes the list's search, trimmed, and refuses a blank one before counting (#4273)", async () => {
    const res = await request(app.getHttpServer())
      .get(ADMIN_V2_SUMMARY_PATHS.customerInbox)
      .query({ search: '  Ploy  ', channel: 'in_app' })
      .expect(200);
    expect(res.body).toEqual(ANSWER);
    expect(inbox.summarizeThreadSearch).toHaveBeenCalledWith(
      { channel: 'in_app', unanswered: false, search: 'Ploy' },
      TH_ONLY,
    );
    expect(inbox.summarizeThreads).not.toHaveBeenCalled();
    inbox.summarizeThreadSearch.mockClear();
    activity.appendRead.mockClear();
    await request(app.getHttpServer())
      .get(ADMIN_V2_SUMMARY_PATHS.customerInbox)
      .query({ search: '   ' })
      .expect(400);
    expect(inbox.summarizeThreads).not.toHaveBeenCalled();
    expect(inbox.summarizeThreadSearch).not.toHaveBeenCalled();
    expect(activity.appendRead).not.toHaveBeenCalled();
  });

  it('refuses a NUL byte in the search with 400 and the contract words, before anything is counted or logged (review round 1, L7)', async () => {
    const res = await request(app.getHttpServer())
      .get(ADMIN_V2_SUMMARY_PATHS.customerInbox)
      .query({ search: 'ab\u0000cd' })
      .expect(400);
    // No exception filter here: the pipe's own body lists each message.
    expect(res.body.message).toEqual([ADMIN_V2_INBOX_SEARCH_MESSAGE]);
    expect(inbox.summarizeThreadSearch).not.toHaveBeenCalled();
    expect(inbox.summarizeThreads).not.toHaveBeenCalled();
    expect(activity.appendRead).not.toHaveBeenCalled();
  });

  it('writes one access-log row for a searched count, with the kind and length of the trimmed search and the members matched, never the words (#4273 slice 3)', async () => {
    await request(app.getHttpServer())
      .get(ADMIN_V2_SUMMARY_PATHS.customerInbox)
      .query({ search: '  U-line-abc  ' })
      .expect(200);
    expect(activity.append).not.toHaveBeenCalled();
    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    const row = activity.appendRead.mock.calls[0]?.[0];
    expect(row).toMatchObject({
      actor_id: 'th-admin',
      action: 'support_inbox.summary_viewed',
      entity_type: 'support_thread',
      metadata: {
        result_count: 4,
        query_kind: 'text',
        query_len: 'U-line-abc'.length,
        subject_ids: [MEMBER],
      },
    });
    expect(JSON.stringify(row)).not.toMatch(/line-abc/i);
  });

  it.each([
    [
      'a channel the list does not have',
      { channel: 'email' },
      'channel must be one of the following values: line_oa, messenger, in_app',
    ],
    [
      'an unanswered flag other than 1',
      { unanswered: 'yes' },
      'unanswered must be one of the following values: 1',
    ],
  ])(
    'refuses %s with 400 before anything is counted',
    async (_label, query, message) => {
      const res = await request(app.getHttpServer())
        .get(ADMIN_V2_SUMMARY_PATHS.customerInbox)
        .query(query)
        .expect(400);
      expect(JSON.stringify(res.body)).toContain(message);
      expect(inbox.summarizeThreads).not.toHaveBeenCalled();
    },
  );
});

describe('AdminSupportInboxController.summary (#4361)', () => {
  const req = { user: { sub: 'th-admin', username: 'agent' } };

  function makeController() {
    const inbox = {
      summarizeThreads: jest.fn(
        async (_query: unknown, _access: unknown) => ANSWER,
      ),
    };
    const activity = { append: jest.fn(), appendRead: jest.fn() };
    // Answers by the request object it is given; any other object (an empty
    // one, a copy) resolves to head office, as the real service does.
    const scope = {
      resolveFromRequest: jest.fn(async (r: unknown) =>
        r === req ? TH_ONLY : HQ_ACCESS,
      ),
    };
    const controller = new AdminSupportInboxController(
      inbox as never,
      activity as never,
      scope as never,
    );
    return { controller, inbox, activity, scope };
  }

  it('resolves the scope from this request and hands the service that scope', async () => {
    const { controller, inbox, activity, scope } = makeController();
    await expect(
      controller.summary(
        { channel: 'in_app', unanswered: '1' } as never,
        req as never,
      ),
    ).resolves.toBe(ANSWER);
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest.mock.calls[0][0]).toBe(req);
    expect(inbox.summarizeThreads).toHaveBeenCalledWith(
      { channel: 'in_app', unanswered: true },
      TH_ONLY,
    );
    expect(activity.appendRead).not.toHaveBeenCalled();
  });

  it('refuses a session with no admin identity before resolving a scope or counting', async () => {
    const { controller, inbox, scope } = makeController();
    await expect(
      controller.summary({} as never, { user: {} } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(scope.resolveFromRequest).not.toHaveBeenCalled();
    expect(inbox.summarizeThreads).not.toHaveBeenCalled();
  });
});

describe('GET /admin/customer-inbox/summary with the real AdminScopeService (#4361)', () => {
  let app: INestApplication;
  const inbox = {
    summarizeThreads: jest.fn(
      async (_query: unknown, _access: unknown) => ANSWER,
    ),
  };
  const activity = { append: jest.fn(), appendRead: jest.fn() };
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
          username: 'agent',
          scope: { kind: 'country', countryCodes: ['TH'] },
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminSupportInboxController],
      providers: [
        Reflector,
        AdminScopeService,
        ADMIN_SCOPE_PORT_PROVIDER,
        { provide: SupportInboxService, useValue: inbox },
        { provide: AdminActivityService, useValue: activity },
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

  it('counts in the markets this request resolves to, through the real scope service', async () => {
    await request(app.getHttpServer())
      .get(ADMIN_V2_SUMMARY_PATHS.customerInbox)
      .expect(200);
    expect(inbox.summarizeThreads).toHaveBeenCalledTimes(1);
    expect(inbox.summarizeThreads).toHaveBeenCalledWith(
      { unanswered: false },
      expect.objectContaining({ countrySet: ['TH'] }),
    );
    expect(activity.appendRead).not.toHaveBeenCalled();
  });
});
