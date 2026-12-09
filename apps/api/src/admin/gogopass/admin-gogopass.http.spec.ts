import 'reflect-metadata';
import { ExecutionContext, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import type { Connection } from 'mongoose';
import request from 'supertest';

import {
  ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE,
  ADMIN_V2_GOGOPASS_QUERY_MESSAGE,
  ADMIN_V2_GOGOPASS_STATUS_MESSAGE,
} from '@gogocash/contracts';

import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { Point } from 'src/point/schemas/point.schema';
import { User } from 'src/user/schemas/user.schema';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { UserReadPort } from 'src/user/user-read.port';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Membership } from '../membership/schemas/membership.schema';
import { RolesGuard } from '../roles.guard';
import { AdminRegion } from '../scope/admin-region.schema';
import { AdminScopeService } from '../scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from '../scope/admin-scope.mongo.adapter';
import { MongoAdminGuardAccountsAdapter } from '../user-admin/admin-guard-accounts.mongo.adapter';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { AdminGoGoPassController } from './admin-gogopass.controller';
import { ADMIN_GOGOPASS_PORT_PROVIDER } from './admin-gogopass.mongo.adapter';
import { AdminGoGoPassService } from './admin-gogopass.service';
import {
  FIXTURE_NOW,
  IDS,
  addVietnamMember,
  goGoPassFixture,
  goGoPassModels,
  type GoGoPassModels,
} from './testing/fake-gogopass-store';

/**
 * #4209 (BE-10): the three GoGoPass admin reads on the wire. The REAL
 * controller, service, AdminScopeService and RolesGuard, behind the REAL
 * global ValidationPipe and SanitisedExceptionFilter. Only the collections
 * (in memory, filters evaluated) and the sign-in are stood in. A request with
 * no Authorization header reaches the REAL AuthAdminGuard, which refuses it.
 * The clock is the admin mock's (only Date is faked).
 */
const SUMMARY = '/admin/gogopass';
const LIST = '/admin/gogopass/members';
const one = (id: string) => `/admin/gogopass/members/${id}`;
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const OUT_OF_SCOPE = 'This record is outside your assigned markets.';

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' && value ? value : undefined;
}

/**
 * Signed in as AuthAdminGuard leaves it (stored id, role and scope) when the
 * request carries a bearer; otherwise the real guard decides.
 */
function signedIn(real: AuthAdminGuard) {
  return {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest<Request>();
      if (!req.headers.authorization) return real.canActivate(context);
      const country = header(req, 'x-test-country');
      req.user = {
        sub: 'admin-1',
        email: 'ops@gogocash.co',
        username: 'Viewer One',
        role: header(req, 'x-test-role') ?? 'viewer',
        scope:
          country === undefined
            ? { kind: 'hq' }
            : {
                kind: 'country',
                countryCodes: country === 'none' ? [] : [country],
              },
      };
      return true;
    },
  };
}

async function makeApp(models: GoGoPassModels) {
  const adminRegionModel = {
    updateOne: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(undefined),
    })),
    find: jest.fn(() => ({
      sort: () => ({ lean: () => ({ exec: () => Promise.resolve([]) }) }),
    })),
  };
  const appendRead = jest.fn().mockResolvedValue(undefined);
  const realGuard = new AuthAdminGuard(
    {} as JwtService,
    new Reflector(),
    new MongoAdminGuardAccountsAdapter({} as Connection),
  );
  const moduleRef = await Test.createTestingModule({
    controllers: [AdminGoGoPassController],
    providers: [
      Reflector,
      RolesGuard,
      AdminGoGoPassService,
      ADMIN_GOGOPASS_PORT_PROVIDER,
      AdminScopeService,
      ADMIN_SCOPE_PORT_PROVIDER,
      { provide: getModelToken(Membership.name), useValue: models.memberships },
      { provide: getModelToken(User.name), useValue: models.users },
      {
        provide: UserReadPort,
        useValue: new MongoUserReadAdapter(models.users as never),
      },
      {
        provide: getModelToken(GoGoPassBenefitRedemption.name),
        useValue: models.redemptions,
      },
      { provide: getModelToken(Point.name), useValue: models.points },
      { provide: getModelToken(AdminRegion.name), useValue: adminRegionModel },
      {
        provide: getModelToken(UserAdmin.name),
        useValue: { findById: jest.fn() },
      },
      { provide: AdminActivityService, useValue: { appendRead } },
    ],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(signedIn(realGuard))
    .compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return { app, models, appendRead };
}

type Harness = Awaited<ReturnType<typeof makeApp>>;

const savedEnv = {
  REVENUECAT_ACCEPTED_ENVIRONMENT: process.env.REVENUECAT_ACCEPTED_ENVIRONMENT,
  GOGOPASS_BILLING_LEDGER_ENABLED: process.env.GOGOPASS_BILLING_LEDGER_ENABLED,
};
let logSpies: jest.SpyInstance[] = [];

beforeAll(() => {
  // A local shell may set either; the answers below assume neither.
  delete process.env.REVENUECAT_ACCEPTED_ENVIRONMENT;
  delete process.env.GOGOPASS_BILLING_LEDGER_ENABLED;
  logSpies = (['error', 'warn', 'log'] as const).map((level) =>
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
  );
  // Only Date: the HTTP server keeps its real timers.
  jest.useFakeTimers({
    now: FIXTURE_NOW,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
});

afterAll(() => {
  jest.useRealTimers();
  for (const spy of logSpies) spy.mockRestore();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function get(h: Harness, path: string, headers: Record<string, string> = {}) {
  let call = request(h.app.getHttpServer())
    .get(path)
    .set('Authorization', 'Bearer test');
  for (const [name, value] of Object.entries(headers)) {
    call = call.set(name, value);
  }
  return call;
}

function envelope(status: number, message: string) {
  return {
    statusCode: status,
    message,
    timestamp: expect.any(String),
    path: expect.any(String),
  };
}

describe('GoGoPass admin reads on the wire (#4209)', () => {
  let h: Harness;
  beforeEach(async () => {
    const fixture = goGoPassFixture();
    addVietnamMember(fixture);
    h = await makeApp(goGoPassModels(fixture));
  });
  afterEach(async () => {
    await h?.app.close();
  });

  it.each([SUMMARY, LIST, one(String(IDS.u1))])(
    'answers 401 with no token on %s, before any read',
    async (path) => {
      const response = await request(h.app.getHttpServer()).get(path);
      expect(response.status).toBe(401);
      expect(response.body).toEqual(envelope(401, 'token not found'));
      expect(h.models.memberships.calls).toEqual([]);
      expect(h.models.users.calls).toEqual([]);
      expect(h.appendRead).not.toHaveBeenCalled();
    },
  );

  it('gives a Thailand viewer the summary in exactly the contract keys, with the mock’s numbers', async () => {
    const response = await get(h, SUMMARY, { 'x-test-country': 'TH' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      entitlementId: 'gogopass',
      pilotMembers: 4,
      pilotCap: 100,
      freeWithdrawalsUsed: 3,
      feesWaived: { amount: 47.9, currency: 'THB' },
      extraQuestPoints: 38,
      benefits: {
        questBoostPercent: 20,
        freeWithdrawalsPerMonth: 2,
        waiverCap: { amount: 20, currency: 'THB' },
      },
      renewalsRecorded: false,
    });
    expect(h.appendRead).not.toHaveBeenCalled();
  });

  it('counts the Vietnam member for head office', async () => {
    const response = await get(h, SUMMARY);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      pilotMembers: 5,
      freeWithdrawalsUsed: 4,
      feesWaived: { amount: 52.9, currency: 'THB' },
      extraQuestPoints: 45,
    });
  });

  it('gives an admin with no country assigned zeros', async () => {
    const response = await get(h, SUMMARY, { 'x-test-country': 'none' });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      pilotMembers: 0,
      freeWithdrawalsUsed: 0,
      feesWaived: { amount: 0, currency: 'THB' },
      extraQuestPoints: 0,
      pilotCap: 100,
    });
  });

  it('lists a Thailand viewer’s members, leaves Vietnam out, and logs one read', async () => {
    const response = await get(h, LIST, { 'x-test-country': 'TH' });
    expect(response.status).toBe(200);
    expect(response.body.meta).toEqual({
      total: 5,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
    expect(
      response.body.data.map((row: { userId: string }) => row.userId),
    ).toEqual([
      String(IDS.u7),
      String(IDS.u4),
      String(IDS.u2),
      String(IDS.u1),
      String(IDS.u8),
    ]);
    expect(h.appendRead).toHaveBeenCalledTimes(1);
    expect(h.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'gogopass.members_viewed',
        metadata: expect.objectContaining({
          result_count: 5,
          page: 1,
          limit: 20,
          query_kind: 'empty',
          query_len: 0,
        }),
      }),
    );
  });

  it.each([
    ['81 characters', 'a'.repeat(81)],
    ['81 characters after trimming', `%20${'a'.repeat(81)}%20`],
    ['U+0000', 'a%00b'],
    ['U+001F', 'a%1Fb'],
    ['U+007F', 'a%7Fb'],
    ['U+0080', 'a%C2%80b'],
    ['U+009F', 'a%C2%9Fb'],
    ['a repeated q', 'a&q=b'],
  ])(
    'answers a q of %s with 400 and the one contract message, before any read',
    async (_label, q) => {
      const response = await get(h, `${LIST}?q=${q}`);
      expect(response.status).toBe(400);
      expect(response.body).toEqual(
        envelope(400, ADMIN_V2_GOGOPASS_QUERY_MESSAGE),
      );
      expect(response.body.path).not.toContain('aaaa');
      expect(h.models.memberships.calls).toEqual([]);
      expect(h.appendRead).not.toHaveBeenCalled();
    },
  );

  it('takes 80 characters after trimming', async () => {
    const response = await get(h, `${LIST}?q=%20${'a'.repeat(80)}%20`);
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
    expect(h.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          query_kind: 'text',
          query_len: 80,
        }),
      }),
    );
  });

  it('reads ".*" as two ordinary characters', async () => {
    const response = await get(h, `${LIST}?q=.*`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    });
  });

  it('finds a member by username part, case ignored, and never logs the text', async () => {
    const response = await get(h, `${LIST}?q=SOMCHAI`);
    expect(response.status).toBe(200);
    expect(
      response.body.data.map((row: { userId: string }) => row.userId),
    ).toEqual([String(IDS.u1)]);
    expect(JSON.stringify(h.appendRead.mock.calls)).not.toMatch(/somchai/i);
    for (const spy of logSpies) {
      expect(JSON.stringify(spy.mock.calls)).not.toMatch(/somchai/i);
    }
  });

  it('answers a bad status with 400 and the contract words', async () => {
    const response = await get(h, `${LIST}?status=paused`);
    expect(response.status).toBe(400);
    expect(response.body).toEqual(
      envelope(400, ADMIN_V2_GOGOPASS_STATUS_MESSAGE),
    );
    expect(h.models.memberships.calls).toEqual([]);
  });

  it.each([
    ['page', '0', 'page must not be less than 1'],
    ['page', '1001', 'page must not be greater than 1000'],
    ['limit', '0', 'limit must not be less than 1'],
    ['limit', '101', 'limit must not be greater than 100'],
  ])('answers %s=%s with the pipe’s words', async (key, value, words) => {
    const response = await get(h, `${LIST}?${key}=${value}`);
    expect(response.status).toBe(400);
    expect(response.body).toEqual(envelope(400, words));
  });

  it('answers an unknown key with the pipe’s 400', async () => {
    const response = await get(h, `${LIST}?market=VN`);
    expect(response.status).toBe(400);
    expect(response.body).toEqual(
      envelope(400, 'property market should not exist'),
    );
  });

  it('checks q, status, page and limit in that order', async () => {
    const response = await get(
      h,
      `${LIST}?limit=0&page=0&status=paused&q=${'a'.repeat(81)}`,
    );
    expect(response.status).toBe(400);
    expect(response.body.message).toBe(
      [
        ADMIN_V2_GOGOPASS_QUERY_MESSAGE,
        ADMIN_V2_GOGOPASS_STATUS_MESSAGE,
        'page must not be less than 1',
        'limit must not be less than 1',
      ].join(', '),
    );
  });

  it('answers one member and logs one read on that user', async () => {
    const response = await get(h, one(String(IDS.u2)));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      userId: String(IDS.u2),
      memberName: { displayName: 'Nok_Thai', source: 'username' },
      joinedAt: '2026-03-01T00:00:00.000Z',
      store: 'play_store',
      status: 'cancelled',
      freeWithdrawalsUsed: 2,
      renewsAt: null,
      renewalsRecorded: false,
      feesWaived: { amount: 32.4, currency: 'THB' },
      extraQuestPoints: 8,
    });
    expect(h.appendRead).toHaveBeenCalledTimes(1);
    expect(h.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'gogopass.member_viewed',
        entity_type: 'user',
        entity_id: String(IDS.u2),
      }),
    );
  });

  it('answers 400 "User not found" for an id that is not 24 hex characters', async () => {
    const response = await get(h, one('not-an-id'));
    expect(response.status).toBe(400);
    expect(response.body).toEqual(envelope(400, 'User not found'));
    expect(h.models.users.calls).toEqual([]);
    expect(h.appendRead).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown member', '665f0c0ffee0000000000dd1'],
    ['an erased member', String(IDS.anonymized)],
  ])('answers 404 "User not found" for %s', async (_label, id) => {
    const response = await get(h, one(id));
    expect(response.status).toBe(404);
    expect(response.body).toEqual(envelope(404, 'User not found'));
    expect(h.models.memberships.calls).toEqual([]);
    expect(h.appendRead).not.toHaveBeenCalled();
  });

  it('answers 403 for an out-of-market member before the membership is read', async () => {
    const response = await get(h, one(String(IDS.vietnam)), {
      'x-test-country': 'TH',
    });
    expect(response.status).toBe(403);
    expect(response.body).toEqual(envelope(403, OUT_OF_SCOPE));
    expect(h.models.memberships.calls).toEqual([]);
    expect(h.appendRead).not.toHaveBeenCalled();
  });

  it('answers 404 with the no-membership words for a member with no GoGoPass row', async () => {
    const response = await get(h, one(String(IDS.noMembership)));
    expect(response.status).toBe(404);
    expect(response.body).toEqual(
      envelope(404, ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE),
    );
    expect(h.appendRead).not.toHaveBeenCalled();
  });

  it.each([SUMMARY, LIST, one(String(IDS.u1))])(
    'refuses a custom role at RolesGuard on %s',
    async (path) => {
      const response = await get(h, path, { 'x-test-role': 'ops_custom' });
      expect(response.status).toBe(403);
      expect(response.body).toEqual(envelope(403, FORBIDDEN));
      expect(h.models.memberships.calls).toEqual([]);
    },
  );

  it.each([SUMMARY, LIST, one(String(IDS.u1))])(
    'answers a database error on %s with a sanitised 500',
    async (path) => {
      const leak = new Error(
        'MongoServerError: connection to mongodb://user:secret@db.internal refused',
      );
      h.models.memberships.failWith = leak;
      h.models.users.failWith = leak;
      const response = await get(h, path);
      expect(response.status).toBe(500);
      expect(response.body).toEqual(envelope(500, 'Internal server error'));
      expect(JSON.stringify(response.body)).not.toContain('secret');
      expect(h.appendRead).not.toHaveBeenCalled();
    },
  );
});
