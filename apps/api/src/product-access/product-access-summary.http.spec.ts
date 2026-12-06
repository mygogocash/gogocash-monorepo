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
import { MongoAppChromeAdapter } from '../app-chrome/app-chrome.mongo.adapter';
import { AppChromeService } from '../app-chrome/app-chrome.service';
import { SanitisedExceptionFilter } from '../common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../common/validation-pipe.options';
import { User } from '../user/schemas/user.schema';
import { AdminProductAccessController } from './admin-product-access.controller';
import { ProductAccessSummaryService } from './product-access-summary.service';
import { PRODUCT_ACCESS_PORT_PROVIDER } from './product-access.mongo.adapter';
import { ProductAccessService } from './product-access.service';
import { ProductAccessGrant } from './schemas/product-access-grant.schema';
import { ProductAccess } from './schemas/product-access.schema';

/*
 * #4361 (BE-02, page 29): the HTTP boundary of the Product access reach. The
 * real route table, the real global ValidationPipe and the real
 * SanitisedExceptionFilter, behind stand-in guards (who may reach the route
 * is pinned in admin-rbac-guards.spec.ts).
 */

type Row = Record<string, unknown>;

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

const PATH = ADMIN_V2_SUMMARY_PATHS.productAccess;
const LIST = '/admin/product-access';
const UNAVAILABLE = 'The product access counts are unavailable right now.';
const ANSWER = {
  summary: {
    counts: {},
    totals: {},
    items: {
      spend: { counts: { everyone_reach: 5 } },
      compare: { counts: { everyone_reach: 7 } },
    },
    asOf: '2026-10-15T05:00:00.000Z',
  },
};
const VIEW = {
  spend: { product: 'spend', mode: 'off', grant_count: 0 },
  compare: {
    product: 'compare',
    mode: 'off',
    grant_count: 0,
    api_brake_on: false,
  },
};
const GRANTS = { grants: [] };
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

describe('GET /admin/product-access/summary over HTTP (#4361)', () => {
  let app: INestApplication;
  let errorLog: jest.SpyInstance;
  const productAccess = {
    getAdminView: jest.fn(async (..._args: unknown[]) => VIEW),
    listGrants: jest.fn(async (..._args: unknown[]) => GRANTS),
  };
  const service = { summary: jest.fn(async (..._args: unknown[]) => ANSWER) };
  // The access log the grants list writes to (#4703); the reach writes none.
  const activity = { appendRead: jest.fn(async () => undefined) };
  // Answers by the request it is given, like the real service: this admin's
  // session resolves to head office; any other request resolves to Thailand.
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
      controllers: [AdminProductAccessController],
      providers: [
        Reflector,
        { provide: ProductAccessService, useValue: productAccess },
        { provide: ProductAccessSummaryService, useValue: service },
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
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
    errorLog.mockRestore();
  });

  beforeEach(() => jest.clearAllMocks());

  it('routes /summary to the reach, never to the list, in the scope of its own request', async () => {
    const res = await request(app.getHttpServer()).get(PATH).expect(200);
    expect(res.body).toEqual(ANSWER);
    expect(service.summary.mock.calls).toEqual([[HQ_ACCESS, expect.any(Date)]]);
    expect(productAccess.getAdminView).not.toHaveBeenCalled();
    expect(productAccess.listGrants).not.toHaveBeenCalled();
    expect(activity.appendRead).not.toHaveBeenCalled();
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({ user: HQ_ADMIN }),
    );
  });

  // #5302: the list's counts follow the admin's countries, so it now reads
  // the scope of its own request too.
  it('still routes the list to the list, in the scope of its own request (PIN)', async () => {
    const res = await request(app.getHttpServer()).get(LIST).expect(200);
    expect(res.body).toEqual(VIEW);
    expect(productAccess.getAdminView.mock.calls).toEqual([[HQ_ACCESS]]);
    expect(service.summary).not.toHaveBeenCalled();
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(scope.resolveFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({ user: HQ_ADMIN }),
    );
  });

  it("still routes a product's grants to the grants list, in the scope of its own request (PIN)", async () => {
    const res = await request(app.getHttpServer())
      .get(`${LIST}/spend/grants`)
      .expect(200);
    expect(res.body).toEqual(GRANTS);
    expect(productAccess.listGrants.mock.calls).toEqual([
      ['spend', HQ_ACCESS, ''],
    ]);
    // #4703: the grants list writes its read row, so the log stub is live.
    expect(activity.appendRead).toHaveBeenCalledTimes(1);
    expect(service.summary).not.toHaveBeenCalled();
  });

  it('answers 404 for any other one-segment GET under the list, and counts nothing (PIN)', async () => {
    await request(app.getHttpServer()).get(`${LIST}/spend`).expect(404);
    expect(service.summary).not.toHaveBeenCalled();
    expect(productAccess.getAdminView).not.toHaveBeenCalled();
  });

  it('reads no query: any key is ignored, with no 400', async () => {
    await request(app.getHttpServer())
      .get(PATH)
      .query({ product: 'spend', market: 'VN', q: 'x', page: '2' })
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

describe('GET /admin/product-access/summary with no scope service over HTTP (#4361)', () => {
  let app: INestApplication;
  let user: Record<string, unknown> = HQ_ADMIN;
  const productAccess = {
    getAdminView: jest.fn(async () => VIEW),
    listGrants: jest.fn(),
  };
  const service = { summary: jest.fn(async (..._args: unknown[]) => ANSWER) };

  beforeAll(async () => {
    const asUser = standIn(() => user);
    // No AdminScopeService provider: the controller's scope is optional.
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminProductAccessController],
      providers: [
        Reflector,
        { provide: ProductAccessService, useValue: productAccess },
        { provide: ProductAccessSummaryService, useValue: service },
        { provide: AdminActivityService, useValue: { appendRead: jest.fn() } },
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

  it('answers 403 in the exact product access words when the scope service is missing', async () => {
    const res = await request(app.getHttpServer()).get(PATH).expect(403);
    expect(res.body.message).toBe(UNAVAILABLE);
    expect(service.summary).not.toHaveBeenCalled();
  });
});

describe('The product reach for every kind of admin, through the real scope service and the real summary service (#4361)', () => {
  let app: INestApplication;
  let user: Record<string, unknown> = HQ_ADMIN;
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
  // The market_app_chrome store behind the real AppChromeService: both
  // products on in Thailand only. `updateOne` serves its boot seed.
  const chromeModel = {
    find: jest.fn(() => ({
      lean: () => ({
        exec: async () => [
          { market: 'TH', slot: 'feature.spend', destination: 'live' },
          { market: 'TH', slot: 'feature.compare', destination: 'live' },
        ],
      }),
    })),
    updateOne: jest.fn(async () => ({})),
  };
  // GoGoSpend also on in the Philippines, for one read (mockImplementationOnce).
  const SPEND_IN_PH = [
    { market: 'TH', slot: 'feature.spend', destination: 'live' },
    { market: 'TH', slot: 'feature.compare', destination: 'live' },
    { market: 'PH', slot: 'feature.spend', destination: 'live' },
  ];
  const countries = {
    list: jest.fn(async () => ({
      countries: ['LA', 'PH', 'SG', 'TH', 'VN'].map((iso2) => ({ iso2 })),
    })),
  };
  const users = countModel([
    { market: 'TH' },
    {},
    { market: 'TH', disabled: true },
    { market: 'VN' },
    // Counted only while GoGoSpend is on in the Philippines.
    { market: 'PH' },
  ]);
  const ITEMS = {
    spend: { counts: { everyone_reach: 2 } },
    compare: { counts: { everyone_reach: 2 } },
  };
  const SEES: Array<[string, Record<string, unknown>]> = [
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
      'a country admin with Thailand and Vietnam',
      {
        sub: 'th-vn-admin',
        role: 'viewer',
        scope: { kind: 'country', countryCodes: ['TH', 'VN'] },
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
  ];
  const REFUSED_ON_SWITCHES: Array<[string, Record<string, unknown>]> = [
    [
      'a country admin with Vietnam only',
      {
        sub: 'vn-admin',
        role: 'viewer',
        scope: { kind: 'country', countryCodes: ['VN'] },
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
  const REFUSED_AT_ONCE: Array<[string, Record<string, unknown>]> = [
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
      controllers: [AdminProductAccessController],
      providers: [
        Reflector,
        AdminScopeService,
        ADMIN_SCOPE_PORT_PROVIDER,
        { provide: getModelToken(AdminRegion.name), useValue: regionModel },
        { provide: getModelToken(UserAdmin.name), useValue: userAdminModel },
        {
          provide: ProductAccessService,
          useValue: { getAdminView: jest.fn(), listGrants: jest.fn() },
        },
        { provide: AdminActivityService, useValue: { appendRead: jest.fn() } },
        // Built by Nest from its own constructor metadata, so both of its
        // injections (the switches service and the port, whose adapter
        // reads the users model) are proven.
        ProductAccessSummaryService,
        PRODUCT_ACCESS_PORT_PROVIDER,
        { provide: getModelToken(ProductAccess.name), useValue: {} },
        { provide: getModelToken(ProductAccessGrant.name), useValue: {} },
        {
          provide: AppChromeService,
          useValue: new AppChromeService(
            new MongoAppChromeAdapter(chromeModel as never),
            {} as never,
            countries as never,
          ),
        },
        { provide: getModelToken(User.name), useValue: users.model },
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
    users.setOpen(true);
  });

  it.each(SEES)(
    'gives %s the reach of both products',
    async (_label, token) => {
      user = token;
      const res = await request(app.getHttpServer()).get(PATH).expect(200);
      expect(res.body.summary.items).toEqual(ITEMS);
      // The real scope service resolved this request from its session.
      expect(regionModel.find).toHaveBeenCalledTimes(1);
      expect(userAdminModel.findById).not.toHaveBeenCalled();
      expect(users.aggregate).toHaveBeenCalledTimes(1);
    },
  );

  it.each(REFUSED_ON_SWITCHES)(
    'refuses %s with 403 after reading the switches, before any member is counted',
    async (_label, token) => {
      user = token;
      users.setOpen(false);
      const res = await request(app.getHttpServer()).get(PATH).expect(403);
      expect(res.body.message).toBe(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
      expect(chromeModel.find).toHaveBeenCalledTimes(1);
      expect(users.aggregate).not.toHaveBeenCalled();
      expect(regionModel.find).toHaveBeenCalledTimes(1);
    },
  );

  it.each(REFUSED_AT_ONCE)(
    'refuses %s with 403 before any read',
    async (_label, token) => {
      user = token;
      users.setOpen(false);
      const res = await request(app.getHttpServer()).get(PATH).expect(403);
      expect(res.body.message).toBe(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
      expect(chromeModel.find).not.toHaveBeenCalled();
      expect(countries.list).not.toHaveBeenCalled();
      expect(users.aggregate).not.toHaveBeenCalled();
    },
  );

  it('refuses a Thailand country admin while GoGoSpend is also on in the Philippines, after the switch read and before any member is counted', async () => {
    chromeModel.find.mockImplementationOnce(() => ({
      lean: () => ({ exec: async () => SPEND_IN_PH }),
    }));
    user = {
      sub: 'th-only-admin',
      role: 'viewer',
      scope: { kind: 'country', countryCodes: ['TH'] },
    };
    users.setOpen(false);
    const res = await request(app.getHttpServer()).get(PATH).expect(403);
    expect(res.body.message).toBe(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
    expect(chromeModel.find).toHaveBeenCalledTimes(1);
    expect(regionModel.find).toHaveBeenCalledTimes(1);
    expect(users.aggregate).not.toHaveBeenCalled();
  });

  it('gives a Thailand and Philippines country admin both figures, GoGoSpend over both countries', async () => {
    chromeModel.find.mockImplementationOnce(() => ({
      lean: () => ({ exec: async () => SPEND_IN_PH }),
    }));
    user = {
      sub: 'th-ph-admin',
      role: 'viewer',
      scope: { kind: 'country', countryCodes: ['TH', 'PH'] },
    };
    const res = await request(app.getHttpServer()).get(PATH).expect(200);
    expect(res.body.summary.items).toEqual({
      spend: { counts: { everyone_reach: 3 } },
      compare: { counts: { everyone_reach: 2 } },
    });
    expect(chromeModel.find).toHaveBeenCalledTimes(1);
    expect(users.aggregate).toHaveBeenCalledTimes(1);
  });
});

describe('AdminProductAccessController.summary (#4361)', () => {
  const LOST = new Error('admin_regions read failed');
  const build = (scope?: unknown) => {
    const productAccess = { getAdminView: jest.fn(), listGrants: jest.fn() };
    const activity = { appendRead: jest.fn(async () => undefined) };
    const service = {
      summary: jest.fn(async (..._args: unknown[]) => ANSWER),
    };
    const controller =
      scope === undefined
        ? new AdminProductAccessController(
            productAccess as never,
            activity as never,
            service as never,
          )
        : new AdminProductAccessController(
            productAccess as never,
            activity as never,
            service as never,
            scope as never,
          );
    return { controller, productAccess, activity, service };
  };

  it('resolves the scope from this very request and hands the reach that scope, counted now', async () => {
    const req = { user: { sub: 'vn-admin', role: 'viewer' } };
    // Vietnam for this very object; any other object (an empty one, a copy)
    // resolves to head office, as the real service does.
    const scope = {
      resolveFromRequest: jest.fn(async (asked: unknown) =>
        asked === req ? VN_ONLY : HQ_ACCESS,
      ),
    };
    const { controller, productAccess, activity, service } = build(scope);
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
    expect(productAccess.getAdminView).not.toHaveBeenCalled();
    expect(activity.appendRead).not.toHaveBeenCalled();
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

  it('fails closed with no scope service, in the exact words: nothing is counted as head office', async () => {
    const { controller, service } = build();
    const refused = controller.summary({ user: { ...HQ_ADMIN } } as never);
    await expect(refused).rejects.toBeInstanceOf(ForbiddenException);
    await expect(refused).rejects.toThrow(UNAVAILABLE);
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
