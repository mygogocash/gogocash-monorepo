import 'reflect-metadata';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminRegion } from '../admin/scope/admin-region.schema';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from '../admin/scope/admin-scope.mongo.adapter';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../admin/summary/admin-v2-summary';
import { UserAdmin } from '../admin/user-admin/schemas/user-admin.schema';
import { SanitisedExceptionFilter } from '../common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../common/validation-pipe.options';
import { User } from '../user/schemas/user.schema';
import { AdminProductAccessController } from './admin-product-access.controller';
import { PRODUCT_ACCESS_PORT_PROVIDER } from './product-access.mongo.adapter';
import { ProductAccessSummaryService } from './product-access-summary.service';
import { ProductAccessService } from './product-access.service';
import { ProductAccessGrant } from './schemas/product-access-grant.schema';
import { ProductAccess } from './schemas/product-access.schema';

/*
 * #5302 (founder decision, 2 Nov 2026): the product access member list and
 * its count follow the admin's countries, on the server, the way the member
 * lists already do (the member's `market`; no market reads as the home
 * market). Head office sees everyone. Driven over HTTP through the real
 * controller, the real scope service and the real ProductAccessService, on
 * in-memory stores that answer the filters the service sends.
 */

type Row = Record<string, unknown>;

const same = (a: unknown, b: unknown) =>
  a instanceof Types.ObjectId || b instanceof Types.ObjectId
    ? a != null && b != null && String(a) === String(b)
    : a === b;

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(row, branch));
    }
    const value = row[key];
    if (condition === null) return value == null;
    if (
      typeof condition !== 'object' ||
      condition instanceof Types.ObjectId ||
      condition instanceof Date
    ) {
      return same(value, condition);
    }
    return Object.entries(condition as Row).every(([op, arg]) => {
      switch (op) {
        case '$in':
          // As MongoDB: null in `$in` also matches a missing field.
          return (arg as unknown[]).some((item) =>
            item === null ? value == null : same(value, item),
          );
        case '$ne':
          return !same(value, arg);
        default:
          throw new Error(`fake: unsupported operator ${op}`);
      }
    });
  });
}

/**
 * A collection that answers find / countDocuments / findOne by filter.
 * `bounded` records each find's `maxTimeMS`.
 */
function store(rows: () => Row[]) {
  const bounded = jest.fn();
  const query = (filter: Row) => {
    let found = rows().filter((row) => matches(row, filter));
    let cap = Number.POSITIVE_INFINITY;
    const chain = {
      select: () => chain,
      maxTimeMS: (ms: number) => {
        bounded(ms);
        return chain;
      },
      sort: (spec: Record<string, 1 | -1>) => {
        const [[field, direction]] = Object.entries(spec);
        const at = (row: Row) => (row[field] as Date).getTime();
        found = [...found].sort((a, b) => direction * (at(a) - at(b)));
        return chain;
      },
      limit: (n: number) => {
        cap = n;
        return chain;
      },
      lean: () => chain,
      exec: async () => found.slice(0, cap),
      then: (
        resolve: (value: Row[]) => unknown,
        reject?: (error: unknown) => unknown,
      ) => Promise.resolve(found.slice(0, cap)).then(resolve, reject),
    };
    return chain;
  };
  return {
    find: jest.fn((filter: Row = {}) => query(filter)),
    findOne: jest.fn((filter: Row = {}) => ({
      lean: async () =>
        query(filter)
          .exec()
          .then((found) => found[0] ?? null),
    })),
    countDocuments: jest.fn(
      async (filter: Row = {}, _options?: Row) =>
        rows().filter((row) => matches(row, filter)).length,
    ),
    bounded,
    exists: jest.fn(),
    updateOne: jest.fn(),
    deleteOne: jest.fn(),
    deleteMany: jest.fn(),
    findOneAndUpdate: jest.fn(),
    create: jest.fn(),
    createIndexes: jest.fn(),
  };
}

const id = (n: number) => new Types.ObjectId(n.toString(16).padStart(24, '0'));
const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 0, minute));

const TH_MEMBER = { _id: id(1), email: 'th@example.com', market: 'TH' };
// Written before #1890: no market key, read as the home market (Thailand).
const LEGACY_MEMBER = { _id: id(2), email: 'legacy@example.com' };
const VN_MEMBER = { _id: id(3), email: 'vn@example.com', market: 'VN' };
const PH_MEMBER = {
  _id: id(4),
  email: 'ph@example.com',
  market: 'PH',
  verified_phone_e164: '+639170000000',
};
// A grant whose member record is gone: no market, so head office only.
const GONE = id(5);

const BASE_USERS: Row[] = [TH_MEMBER, LEGACY_MEMBER, VN_MEMBER, PH_MEMBER];
const grant = (product: string, user: Types.ObjectId, minute: number) => ({
  product,
  user_id: user,
  granted_by: 'admin-9',
  createdAt: at(minute),
});
const BASE_GRANTS: Row[] = [
  grant('spend', GONE, 5),
  grant('spend', PH_MEMBER._id, 4),
  grant('spend', VN_MEMBER._id, 3),
  grant('spend', LEGACY_MEMBER._id, 2),
  grant('spend', TH_MEMBER._id, 1),
  grant('compare', VN_MEMBER._id, 2),
  grant('compare', TH_MEMBER._id, 1),
];

const token = (sub: string, scope: Row) => ({ sub, role: 'superadmin', scope });
const HQ = token('hq-admin', { kind: 'hq' });
const TH = token('th-admin', { kind: 'country', countryCodes: ['TH'] });
const VN = token('vn-admin', { kind: 'country', countryCodes: ['VN'] });
const TH_VN = token('th-vn-admin', {
  kind: 'country',
  countryCodes: ['TH', 'VN'],
});
const MEKONG = token('mekong-admin', { kind: 'region', regionIds: ['mekong'] });
const EMPTY = token('none-admin', { kind: 'country', countryCodes: [] });
const GONE_REGION = token('gone-admin', {
  kind: 'region',
  regionIds: ['gone'],
});

const standIn = (who: () => Row) => ({
  canActivate: (context: {
    switchToHttp(): { getRequest(): Record<string, unknown> };
  }) => {
    context.switchToHttp().getRequest().user = { ...who() };
    return true;
  },
});

describe('Product access members follow the admin countries over HTTP (#5302)', () => {
  let app: INestApplication;
  let user: Row = HQ;
  let users: Row[] = BASE_USERS;
  let grants: Row[] = BASE_GRANTS;
  let errorLog: jest.SpyInstance;
  const userModel = store(() => users);
  const grantModel = store(() => grants);
  const accessModel = store(() => [
    { product: 'spend', mode: 'allowlist' },
    { product: 'compare', mode: 'allowlist' },
  ]);
  const regionModel = {
    updateOne: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(undefined),
    })),
    find: jest.fn(() => ({
      sort: () => ({
        lean: () => ({
          exec: async () => [
            { slug: 'mekong', label: 'Mekong', countryCodes: ['VN', 'LA'] },
          ],
        }),
      }),
    })),
  };
  const userAdminModel = { findById: jest.fn() };
  const appendRead = jest.fn(async (..._args: unknown[]) => undefined);

  beforeAll(async () => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const asUser = standIn(() => user);
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminProductAccessController],
      providers: [
        Reflector,
        AdminScopeService,
        ADMIN_SCOPE_PORT_PROVIDER,
        PRODUCT_ACCESS_PORT_PROVIDER,
        ProductAccessService,
        { provide: getModelToken(AdminRegion.name), useValue: regionModel },
        { provide: getModelToken(UserAdmin.name), useValue: userAdminModel },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(ProductAccess.name), useValue: accessModel },
        {
          provide: getModelToken(ProductAccessGrant.name),
          useValue: grantModel,
        },
        {
          provide: ProductAccessSummaryService,
          useValue: { summary: jest.fn() },
        },
        { provide: AdminActivityService, useValue: { appendRead } },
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
    errorLog.mockRestore();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    user = HQ;
    users = BASE_USERS;
    grants = BASE_GRANTS;
  });

  const listed = async (product: string, q?: string) => {
    const res = await request(app.getHttpServer())
      .get(`/admin/product-access/${product}/grants`)
      .query(q === undefined ? {} : { q })
      .expect(200);
    return (res.body.grants as Array<{ user_id: string }>).map(
      (row) => row.user_id,
    );
  };
  const counted = async () => {
    const res = await request(app.getHttpServer())
      .get('/admin/product-access')
      .expect(200);
    return {
      spend: res.body.spend.grant_count as number,
      compare: res.body.compare.grant_count as number,
    };
  };

  it('head office sees every listed member, newest first, and every one is counted', async () => {
    expect(await listed('spend')).toEqual(
      [
        GONE,
        PH_MEMBER._id,
        VN_MEMBER._id,
        LEGACY_MEMBER._id,
        TH_MEMBER._id,
      ].map(String),
    );
    expect(await listed('compare')).toEqual(
      [VN_MEMBER._id, TH_MEMBER._id].map(String),
    );
    expect(await counted()).toEqual({ spend: 5, compare: 2 });
  });

  it('a Thailand admin sees only members in Thailand, a member with no market among them, and the count matches', async () => {
    user = TH;
    expect(await listed('spend')).toEqual(
      [LEGACY_MEMBER._id, TH_MEMBER._id].map(String),
    );
    expect(await listed('compare')).toEqual([String(TH_MEMBER._id)]);
    expect(await counted()).toEqual({ spend: 2, compare: 1 });
  });

  it('a Vietnam admin sees only the member in Vietnam, and the count matches', async () => {
    user = VN;
    expect(await listed('spend')).toEqual([String(VN_MEMBER._id)]);
    expect(await listed('compare')).toEqual([String(VN_MEMBER._id)]);
    expect(await counted()).toEqual({ spend: 1, compare: 1 });
  });

  it('an admin with Thailand and Vietnam sees both countries, never the Philippines or a member record that is gone', async () => {
    user = TH_VN;
    expect(await listed('spend')).toEqual(
      [VN_MEMBER._id, LEGACY_MEMBER._id, TH_MEMBER._id].map(String),
    );
    expect(await counted()).toEqual({ spend: 3, compare: 2 });
  });

  it("a region admin sees the members in its region's countries", async () => {
    user = MEKONG;
    expect(await listed('spend')).toEqual([String(VN_MEMBER._id)]);
    expect(await counted()).toEqual({ spend: 1, compare: 1 });
  });

  it.each([
    ['an empty country assignment', EMPTY],
    ['a region whose record is gone', GONE_REGION],
  ])(
    'an admin with %s sees no member and counts none, and no member is read',
    async (_label, who) => {
      user = who;
      expect(await listed('spend')).toEqual([]);
      expect(await counted()).toEqual({ spend: 0, compare: 0 });
      expect(userModel.find).not.toHaveBeenCalled();
      expect(userModel.countDocuments).not.toHaveBeenCalled();
    },
  );

  it('keeps the newest 200 inside the countries: older Thailand members are not cut by newer members elsewhere', async () => {
    const vietnam = Array.from({ length: 205 }, (_, i) => ({
      _id: id(1000 + i),
      email: `vn${i}@example.com`,
      market: 'VN',
    }));
    users = [...BASE_USERS, ...vietnam];
    grants = [
      ...BASE_GRANTS.filter((row) => row.product === 'spend'),
      ...vietnam.map((member, i) => grant('spend', member._id, 100 + i)),
    ];

    user = TH;
    expect(await listed('spend')).toEqual(
      [LEGACY_MEMBER._id, TH_MEMBER._id].map(String),
    );
    expect((await counted()).spend).toBe(2);

    user = HQ;
    const all = await listed('spend');
    expect(all).toHaveLength(200);
    expect(all[0]).toBe(String(vietnam[204]._id));
    expect((await counted()).spend).toBe(210);
  });

  // Review r1 M1: a country admin with more than 200 members in scope. The
  // list stops at the newest 200 (#4703: no admin gets every email and phone
  // in one call), and the count still covers all of them.
  it('a Thailand admin with 205 members in Thailand gets the newest 200, and the count is 207', async () => {
    const thailand = Array.from({ length: 205 }, (_, i) => ({
      _id: id(3000 + i),
      email: `th${i}@example.com`,
      market: 'TH',
    }));
    users = [...BASE_USERS, ...thailand];
    grants = [
      ...BASE_GRANTS.filter((row) => row.product === 'spend'),
      ...thailand.map((member, i) => grant('spend', member._id, 100 + i)),
    ];
    user = TH;
    const rows = await listed('spend');
    expect(rows).toHaveLength(200);
    expect(rows[0]).toBe(String(thailand[204]._id));
    expect(rows[199]).toBe(String(thailand[5]._id));
    expect((await counted()).spend).toBe(207);
  });

  // Review r1 L2: the counts reuse the grant ids the modes already read, and
  // every read on a country admin's path is bounded in time, so a slow read
  // fails instead of hanging.
  const BOUND = ADMIN_V2_SUMMARY_MAX_TIME_MS;

  it("a country admin's counts read each product's grants once, and each member count is bounded", async () => {
    user = TH;
    expect(await counted()).toEqual({ spend: 2, compare: 1 });
    expect(grantModel.find).toHaveBeenCalledTimes(2);
    expect(
      userModel.countDocuments.mock.calls.map(([, options]) => options),
    ).toEqual([{ maxTimeMS: BOUND }, { maxTimeMS: BOUND }]);
  });

  it("every read of a country admin's member list is bounded in time", async () => {
    user = TH;
    expect(await listed('spend')).toEqual(
      [LEGACY_MEMBER._id, TH_MEMBER._id].map(String),
    );
    expect(grantModel.find).toHaveBeenCalledTimes(2);
    expect(grantModel.bounded.mock.calls).toEqual([[BOUND], [BOUND]]);
    expect(userModel.find).toHaveBeenCalledTimes(2);
    expect(userModel.bounded.mock.calls).toEqual([[BOUND], [BOUND]]);
  });

  it('a country admin with no member listed reads no member and counts none', async () => {
    user = TH;
    grants = [];
    expect(await listed('spend')).toEqual([]);
    expect(await counted()).toEqual({ spend: 0, compare: 0 });
    expect(userModel.find).not.toHaveBeenCalled();
    expect(userModel.countDocuments).not.toHaveBeenCalled();
  });

  it('a search narrows inside the countries: a Thailand admin cannot find a member in Vietnam', async () => {
    user = TH;
    expect(await listed('spend', 'vn@example.com')).toEqual([]);
    expect(await listed('spend', 'legacy@')).toEqual([
      String(LEGACY_MEMBER._id),
    ]);
  });

  it('the access-log entry of a scoped read names only the members it showed', async () => {
    user = TH;
    await listed('spend');
    expect(appendRead).toHaveBeenCalledTimes(1);
    const entry = appendRead.mock.calls[0][0] as {
      actor_id: string;
      metadata: { result_count: number; subject_ids: string[] };
    };
    expect(entry.actor_id).toBe('th-admin');
    expect(entry.metadata.result_count).toBe(2);
    expect(entry.metadata.subject_ids).toEqual(
      [LEGACY_MEMBER._id, TH_MEMBER._id].map(String),
    );
  });

  it('answers 401 to a session with no admin identity before any scope or member read, on the list and on the members', async () => {
    user = { role: 'superadmin', scope: { kind: 'hq' } };
    await request(app.getHttpServer()).get('/admin/product-access').expect(401);
    await request(app.getHttpServer())
      .get('/admin/product-access/spend/grants')
      .expect(401);
    expect(regionModel.find).not.toHaveBeenCalled();
    expect(grantModel.find).not.toHaveBeenCalled();
    expect(grantModel.countDocuments).not.toHaveBeenCalled();
    expect(userModel.find).not.toHaveBeenCalled();
    expect(userModel.countDocuments).not.toHaveBeenCalled();
  });

  it('fails the read when the scope cannot be read, never reading it as head office', async () => {
    user = TH;
    regionModel.find.mockImplementationOnce(() => {
      throw new Error('admin_regions read failed');
    });
    await request(app.getHttpServer()).get('/admin/product-access').expect(500);
    regionModel.find.mockImplementationOnce(() => {
      throw new Error('admin_regions read failed');
    });
    await request(app.getHttpServer())
      .get('/admin/product-access/spend/grants')
      .expect(500);
    // Review r1 L3: no read at all, as head office or otherwise.
    expect(grantModel.find).not.toHaveBeenCalled();
    expect(grantModel.countDocuments).not.toHaveBeenCalled();
    expect(userModel.find).not.toHaveBeenCalled();
    expect(userModel.countDocuments).not.toHaveBeenCalled();
    expect(accessModel.findOne).not.toHaveBeenCalled();
    expect(appendRead).not.toHaveBeenCalled();
  });
});

describe('Product access members with no scope service over HTTP (#5302)', () => {
  let app: INestApplication;
  const productAccess = {
    getAdminView: jest.fn(async (..._args: unknown[]) => ({})),
    listGrants: jest.fn(async (..._args: unknown[]) => ({ grants: [] })),
  };
  const appendRead = jest.fn(async () => undefined);

  beforeAll(async () => {
    const asHq = standIn(() => HQ);
    // No AdminScopeService provider: the controller's scope is optional.
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminProductAccessController],
      providers: [
        Reflector,
        { provide: ProductAccessService, useValue: productAccess },
        {
          provide: ProductAccessSummaryService,
          useValue: { summary: jest.fn() },
        },
        { provide: AdminActivityService, useValue: { appendRead } },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(asHq)
      .overrideGuard(RolesGuard)
      .useValue(asHq)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it.each([['/admin/product-access'], ['/admin/product-access/spend/grants']])(
    '%s answers 403 and reads nothing: no member is shown as head office',
    async (path) => {
      const res = await request(app.getHttpServer()).get(path).expect(403);
      expect(res.body.message).toBe('Product access is unavailable right now.');
      expect(productAccess.getAdminView).not.toHaveBeenCalled();
      expect(productAccess.listGrants).not.toHaveBeenCalled();
      expect(appendRead).not.toHaveBeenCalled();
    },
  );
});
