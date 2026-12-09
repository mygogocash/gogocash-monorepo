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
  ADMIN_V2_SUMMARY_PATHS,
  resolveMarketAvailability,
} from '@gogocash/contracts';
import request from 'supertest';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { AdminRegion } from '../admin/scope/admin-region.schema';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from '../admin/scope/admin-scope.mongo.adapter';
import { UserAdmin } from '../admin/user-admin/schemas/user-admin.schema';
import { SanitisedExceptionFilter } from '../common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../common/validation-pipe.options';
import { AdminMarketAvailabilityController } from './admin-market-availability.controller';
import { MarketAvailabilityService } from './market-availability.service';
import { MongoMarketsSummaryAdapter } from './markets-summary.mongo.adapter';
import { MarketsSummaryService } from './markets-summary.service';

/*
 * #4361 (BE-02, page 71): the HTTP boundary of the Markets counts. The real
 * route table, the real global ValidationPipe and the real
 * SanitisedExceptionFilter, behind stand-in guards (who may reach the route
 * is pinned in admin-rbac-guards.spec.ts). Each admin gets the counts of its
 * own countries; an assignment that resolves to no country gets 403 before
 * any read.
 */

type Row = Record<string, unknown>;
type Counts = {
  members: number;
  signups_7d: number;
  withdrawals_in_review: number;
};

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(row, branch));
    }
    const value = row[key];
    // As MongoDB: `{ field: null }` also matches a missing field.
    if (condition === null) return value == null;
    if (typeof condition !== 'object' || condition instanceof Date) {
      return value === condition;
    }
    return Object.entries(condition as Row).every(([op, arg]) => {
      const time = value instanceof Date ? value.getTime() : undefined;
      const bound = arg instanceof Date ? arg.getTime() : undefined;
      switch (op) {
        case '$ne':
          // As MongoDB: `$ne` also matches a missing field.
          return value !== arg;
        case '$in':
          // As MongoDB: null in `$in` also matches a missing field.
          return (arg as unknown[]).some((item) =>
            item === null ? value == null : value === item,
          );
        case '$exists':
          return (value !== undefined) === arg;
        case '$gt':
          return time !== undefined && bound !== undefined && time > bound;
        case '$gte':
          return time !== undefined && bound !== undefined && time >= bound;
        case '$lt':
          return time !== undefined && bound !== undefined && time < bound;
        case '$lte':
          return time !== undefined && bound !== undefined && time <= bound;
        default:
          throw new Error(`fake: unsupported operator ${op}`);
      }
    });
  });
}

const CHAIN_METHODS = [
  'option',
  'allowDiskUse',
  'limit',
  'skip',
  'sort',
  'read',
  'hint',
  'session',
];

/*
 * What `Model.aggregate(pipeline, options)` answers: an Aggregate whose
 * `exec()` resolves `{ _id, count }` per group. Any chained method is
 * recorded (and is otherwise a no-op), so the reads pin sees it.
 */
function countModel(rows: Row[]) {
  const chains: string[][] = [];
  let open = true;
  const aggregate = jest.fn((pipeline: Row[], _options?: Row) => {
    if (!open) throw new Error('a refused admin was counted');
    const calls: string[] = [];
    chains.push(calls);
    const query: Record<string, unknown> = {};
    for (const method of CHAIN_METHODS) {
      query[method] = () => {
        calls.push(method);
        return query;
      };
    }
    query.exec = async () => {
      calls.push('exec');
      const [match, group, ...rest] = pipeline;
      const spec = (group?.$group ?? {}) as Row;
      const id = spec._id;
      if (
        rest.length > 0 ||
        !match?.$match ||
        typeof id !== 'string' ||
        !id.startsWith('$') ||
        JSON.stringify(spec.count) !== JSON.stringify({ $sum: 1 })
      ) {
        throw new Error('fake: unexpected pipeline');
      }
      const field = id.slice(1);
      const counted = new Map<unknown, number>();
      for (const row of rows) {
        if (!matches(row, match.$match as Row)) continue;
        const key = row[field] ?? null;
        counted.set(key, (counted.get(key) ?? 0) + 1);
      }
      return [...counted].map(([_id, count]) => ({ _id, count }));
    };
    return query;
  });
  return {
    model: { aggregate },
    aggregate,
    chains,
    setOpen: (value: boolean) => {
      open = value;
    },
  };
}

const PATH = ADMIN_V2_SUMMARY_PATHS.markets;
const LIST = '/admin/market-availability';
const DAY = 24 * 60 * 60 * 1000;
const ZERO: Counts = { members: 0, signups_7d: 0, withdrawals_in_review: 0 };
const ANSWER = {
  summary: {
    counts: {},
    totals: {},
    items: {
      TH: { counts: { members: 7, signups_7d: 4, withdrawals_in_review: 3 } },
    },
    asOf: '2026-10-15T05:00:00.000Z',
  },
};
const VIEW = { availability: {}, recorded: [], readiness: [] };
const HQ_ADMIN = { sub: 'hq-admin', role: 'viewer', scope: { kind: 'hq' } };
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

const standIn = (who: () => Record<string, unknown>) => ({
  canActivate: (context: {
    switchToHttp(): { getRequest(): Record<string, unknown> };
  }) => {
    context.switchToHttp().getRequest().user = { ...who() };
    return true;
  },
});

describe('GET /admin/market-availability/summary over HTTP (#4361)', () => {
  let app: INestApplication;
  let errorLog: jest.SpyInstance;
  const availability = {
    getView: jest.fn(async () => VIEW),
    getAvailability: jest.fn(),
  };
  const service = { summary: jest.fn(async (..._args: unknown[]) => ANSWER) };
  // Answers by the request it is given, like the real service: this admin's
  // token resolves to head office; any other request resolves to Thailand.
  const scope = {
    resolveFromRequest: jest.fn(async (req: { user?: { sub?: string } }) =>
      req?.user?.sub === HQ_ADMIN.sub ? HQ_ACCESS : TH_ONLY,
    ),
  };

  beforeAll(async () => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const allow = standIn(() => HQ_ADMIN);
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminMarketAvailabilityController],
      providers: [
        Reflector,
        { provide: MarketAvailabilityService, useValue: availability },
        { provide: MarketsSummaryService, useValue: service },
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

  it('routes /summary to the counts, never to the list, in the scope of its own request', async () => {
    const res = await request(app.getHttpServer()).get(PATH).expect(200);
    expect(res.body).toEqual(ANSWER);
    expect(service.summary.mock.calls).toEqual([[HQ_ACCESS, expect.any(Date)]]);
    expect(availability.getView).not.toHaveBeenCalled();
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({ user: HQ_ADMIN }),
    );
  });

  it('still routes the list to the list, which reads no scope (PIN)', async () => {
    const res = await request(app.getHttpServer()).get(LIST).expect(200);
    expect(res.body).toEqual(VIEW);
    expect(availability.getView).toHaveBeenCalledTimes(1);
    expect(service.summary).not.toHaveBeenCalled();
    expect(scope.resolveFromRequest).not.toHaveBeenCalled();
  });

  it('answers 404 for any other GET path under the list, and counts nothing (PIN)', async () => {
    await request(app.getHttpServer()).get(`${LIST}/TH`).expect(404);
    expect(service.summary).not.toHaveBeenCalled();
    expect(availability.getView).not.toHaveBeenCalled();
  });

  it('reads no query: any key is ignored, with no 400', async () => {
    await request(app.getHttpServer())
      .get(PATH)
      .query({ market: 'VN', page: '2', limit: '5', search: 'x' })
      .expect(200);
    expect(service.summary.mock.calls).toEqual([[HQ_ACCESS, expect.any(Date)]]);
  });

  it('a read that times out answers 500 and no counts, never zeros', async () => {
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

describe('GET /admin/market-availability/summary with no scope service over HTTP (#4361)', () => {
  let app: INestApplication;
  let user: Record<string, unknown> = HQ_ADMIN;
  const availability = {
    getView: jest.fn(async () => VIEW),
    getAvailability: jest.fn(),
  };
  const service = { summary: jest.fn(async (..._args: unknown[]) => ANSWER) };

  beforeAll(async () => {
    const asUser = standIn(() => user);
    // No AdminScopeService provider: the controller's scope is optional.
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminMarketAvailabilityController],
      providers: [
        Reflector,
        { provide: MarketAvailabilityService, useValue: availability },
        { provide: MarketsSummaryService, useValue: service },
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

  it('answers 401, not 403, to a session with no admin identity while the scope service is missing (check order)', async () => {
    user = { role: 'viewer' };
    await request(app.getHttpServer()).get(PATH).expect(401);
    expect(service.summary).not.toHaveBeenCalled();
  });

  it('answers 403 with the exact market counts message when the scope service is missing', async () => {
    const res = await request(app.getHttpServer()).get(PATH).expect(403);
    expect(res.body.message).toBe(
      'The market counts are unavailable right now.',
    );
    expect(service.summary).not.toHaveBeenCalled();
  });
});

describe('The market counts for every kind of admin, through the real scope service and the real summary service (#4361)', () => {
  let app: INestApplication;
  let user: Record<string, unknown> = HQ_ADMIN;
  // While false, the list read and every count throw: a refused admin must
  // never reach the store.
  let storeOpen = true;
  const T0 = Date.now();
  const daysAgo = (days: number) => new Date(T0 - days * DAY);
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
  const availability = {
    getView: jest.fn(),
    getAvailability: jest.fn(async () => {
      if (!storeOpen) throw new Error('a refused admin read the market list');
      return resolveMarketAvailability([], ['LA', 'PH', 'SG', 'TH', 'VN']);
    }),
  };
  const users = countModel([
    { market: 'TH', createdAt: daysAgo(1) },
    { createdAt: daysAgo(30) },
    { market: 'VN', createdAt: daysAgo(2) },
    { market: 'LA', createdAt: daysAgo(40) },
    { market: 'SG', createdAt: daysAgo(3) },
  ]);
  const withdraws = countModel([
    { market: 'TH', status: 'pending' },
    { status: 'pending' },
    { market: 'VN', status: 'pending' },
  ]);
  const ITEMS: Record<string, { counts: Counts }> = {
    LA: { counts: { members: 1, signups_7d: 0, withdrawals_in_review: 0 } },
    PH: { counts: ZERO },
    SG: { counts: { members: 1, signups_7d: 1, withdrawals_in_review: 0 } },
    TH: { counts: { members: 2, signups_7d: 1, withdrawals_in_review: 2 } },
    VN: { counts: { members: 1, signups_7d: 1, withdrawals_in_review: 1 } },
  };
  const pick = (codes: string[]) =>
    Object.fromEntries(codes.map((code) => [code, ITEMS[code]]));
  const SEES: Array<[string, Record<string, unknown>, string[]]> = [
    ['head office', HQ_ADMIN, ['LA', 'PH', 'SG', 'TH', 'VN']],
    [
      'a country admin with Thailand',
      {
        sub: 'th-admin',
        role: 'viewer',
        scope: { kind: 'country', countryCodes: ['TH'] },
      },
      ['TH'],
    ],
    [
      'a country admin with Vietnam only',
      {
        sub: 'vn-admin',
        role: 'viewer',
        scope: { kind: 'country', countryCodes: ['VN'] },
      },
      ['VN'],
    ],
    [
      'a region admin whose region has Thailand',
      {
        sub: 'sea-admin',
        role: 'viewer',
        scope: { kind: 'region', regionIds: ['sea'] },
      },
      ['LA', 'PH', 'TH', 'VN'],
    ],
    [
      'a region admin whose region lacks Thailand',
      {
        sub: 'mekong-admin',
        role: 'viewer',
        scope: { kind: 'region', regionIds: ['mekong'] },
      },
      ['LA', 'VN'],
    ],
  ];
  const REFUSED: Array<[string, Record<string, unknown>]> = [
    [
      'an admin with an empty country assignment',
      {
        sub: 'none-admin',
        role: 'viewer',
        scope: { kind: 'country', countryCodes: [] },
      },
    ],
    [
      'a region admin whose region record is gone',
      {
        sub: 'gone-admin',
        role: 'viewer',
        scope: { kind: 'region', regionIds: ['gone'] },
      },
    ],
  ];

  beforeAll(async () => {
    const asUser = standIn(() => user);
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminMarketAvailabilityController],
      providers: [
        Reflector,
        AdminScopeService,
        ADMIN_SCOPE_PORT_PROVIDER,
        { provide: getModelToken(AdminRegion.name), useValue: regionModel },
        { provide: getModelToken(UserAdmin.name), useValue: userAdminModel },
        { provide: MarketAvailabilityService, useValue: availability },
        {
          provide: MarketsSummaryService,
          useValue: new MarketsSummaryService(
            availability as never,
            new MongoMarketsSummaryAdapter(
              users.model as never,
              withdraws.model as never,
            ),
          ),
        },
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
    storeOpen = true;
    users.setOpen(true);
    withdraws.setOpen(true);
  });

  it.each(SEES)(
    'gives %s the counts of its own countries only',
    async (_label, token, codes) => {
      user = token;
      const res = await request(app.getHttpServer()).get(PATH).expect(200);
      expect(res.body.summary.items).toEqual(pick(codes));
      // The real scope service resolved this request from its token.
      expect(regionModel.find).toHaveBeenCalledTimes(1);
      expect(userAdminModel.findById).not.toHaveBeenCalled();
    },
  );

  it.each(REFUSED)(
    'refuses %s with 403, before any read',
    async (_label, token) => {
      user = token;
      storeOpen = false;
      users.setOpen(false);
      withdraws.setOpen(false);
      const res = await request(app.getHttpServer()).get(PATH).expect(403);
      expect(res.body.message).toBe(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
      expect(availability.getAvailability).not.toHaveBeenCalled();
      expect(users.aggregate).not.toHaveBeenCalled();
      expect(withdraws.aggregate).not.toHaveBeenCalled();
      expect(regionModel.find).toHaveBeenCalledTimes(1);
    },
  );
});

describe('AdminMarketAvailabilityController.summary (#4361)', () => {
  const LOST = new Error('admin_regions read failed');
  const build = (scope?: unknown) => {
    const availability = { getView: jest.fn(), getAvailability: jest.fn() };
    const service = {
      summary: jest.fn(async (..._args: unknown[]) => ANSWER),
    };
    const controller =
      scope === undefined
        ? new AdminMarketAvailabilityController(
            availability as never,
            service as never,
          )
        : new AdminMarketAvailabilityController(
            availability as never,
            service as never,
            scope as never,
          );
    return { controller, availability, service };
  };

  it('resolves the scope from this very request and hands the counts that scope, counted now', async () => {
    const req = { user: { sub: 'vn-admin', role: 'viewer' } };
    // Vietnam for this very object; any other object (an empty one, a copy)
    // resolves to head office, as the real service does.
    const scope = {
      resolveFromRequest: jest.fn(async (asked: unknown) =>
        asked === req ? VN_ONLY : HQ_ACCESS,
      ),
    };
    const { controller, availability, service } = build(scope);
    const before = Date.now();
    await expect(controller.summary(req as never)).resolves.toBe(ANSWER);
    const after = Date.now();
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest.mock.calls[0][0]).toBe(req);
    expect(service.summary).toHaveBeenCalledTimes(1);
    const [access, asOf] = service.summary.mock.calls[0];
    expect(access).toBe(VN_ONLY);
    expect((asOf as Date).getTime()).toBeGreaterThanOrEqual(before);
    expect((asOf as Date).getTime()).toBeLessThanOrEqual(after);
    expect(availability.getView).not.toHaveBeenCalled();
  });

  it('refuses a session with no admin identity (401) before the scope or a read', async () => {
    const scope = { resolveFromRequest: jest.fn(async () => HQ_ACCESS) };
    const { controller, service } = build(scope);
    await expect(
      controller.summary({ user: { role: 'viewer' } } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(scope.resolveFromRequest).not.toHaveBeenCalled();
    expect(service.summary).not.toHaveBeenCalled();
  });

  it('fails closed with no scope service: nothing is counted as head office', async () => {
    const { controller, service } = build();
    await expect(
      controller.summary({ user: { ...HQ_ADMIN } } as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.summary).not.toHaveBeenCalled();
  });

  it('fails when the scope cannot be read: never head office, nothing counted', async () => {
    const scope = {
      resolveFromRequest: jest.fn(async () => {
        throw LOST;
      }),
    };
    const { controller, service } = build(scope);
    await expect(
      controller.summary({ user: { ...HQ_ADMIN } } as never),
    ).rejects.toBe(LOST);
    expect(service.summary).not.toHaveBeenCalled();
  });
});
