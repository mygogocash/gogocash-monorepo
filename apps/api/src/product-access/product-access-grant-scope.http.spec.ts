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
 * #5342 (founder decision, 3 Nov 2026): adding and removing a member's
 * GoGoSpend or GoGoCompare grant follow the admin's countries, with the rule
 * the list already uses (#5302): the member's `market`, where no market reads
 * as the home market (Thailand). A member outside the countries gets the same
 * answer as a member id nobody holds (404 USER_NOT_FOUND, an allowlisted
 * code), so the answer does not reveal the member. Head office is unchanged.
 *
 * Driven over HTTP through the real controller, the real scope service, the
 * real ProductAccessService and the real SanitisedExceptionFilter, on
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
        default:
          throw new Error(`fake: unsupported operator ${op}`);
      }
    });
  });
}

const id = (n: number) => new Types.ObjectId(n.toString(16).padStart(24, '0'));

const TH_MEMBER = { _id: id(1), email: 'th@example.com', market: 'TH' };
// Written before #1890: no market key, read as the home market (Thailand).
const LEGACY_MEMBER = { _id: id(2), email: 'legacy@example.com' };
const VN_MEMBER = { _id: id(3), email: 'vn@example.com', market: 'VN' };
const PH_MEMBER = { _id: id(4), email: 'ph@example.com', market: 'PH' };
// A grant whose member record is gone: head office alone may remove it.
const GONE = id(5);
// A member id nobody holds.
const NOBODY = id(6);

const USERS: Row[] = [TH_MEMBER, LEGACY_MEMBER, VN_MEMBER, PH_MEMBER];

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

/** The refusal's words, one per write. */
const NOT_ADDED =
  'This member is not in your countries, or their account is gone. Nothing was added.';
const NOT_REMOVED =
  'This member is not in your countries, or their account is gone. Nothing was removed.';
const UNAVAILABLE =
  'The product access list cannot be changed right now. Nothing was saved.';

/** The envelope keys the filter sends: nothing about the member rides along. */
const ENVELOPE = ['code', 'message', 'path', 'statusCode', 'timestamp'];

const standIn = (who: () => Row) => ({
  canActivate: (context: {
    switchToHttp(): { getRequest(): Record<string, unknown> };
  }) => {
    context.switchToHttp().getRequest().user = { ...who() };
    return true;
  },
});

describe('Product access grant writes follow the admin countries over HTTP (#5342)', () => {
  let app: INestApplication;
  let user: Row = HQ;
  let errorLog: jest.SpyInstance;
  const userModel = {
    exists: jest.fn(async (filter: Row) => {
      const found = USERS.find((row) => matches(row, filter));
      return found ? { _id: found._id } : null;
    }),
  };
  const grantModel = {
    updateOne: jest.fn(async (..._args: unknown[]) => ({ acknowledged: true })),
    deleteOne: jest.fn(async (..._args: unknown[]) => ({ deletedCount: 1 })),
    createIndexes: jest.fn(async () => undefined),
  };
  const accessModel = {
    findOne: jest.fn(({ product }: { product: string }) => ({
      lean: async () => ({ product, mode: 'allowlist' }),
    })),
    updateOne: jest.fn(async () => undefined),
    createIndexes: jest.fn(async () => undefined),
  };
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
    errorLog.mockRestore();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    user = HQ;
  });

  const add = (member: Types.ObjectId, product = 'spend') =>
    request(app.getHttpServer())
      .post(`/admin/product-access/${product}/grants`)
      .send({ user_id: String(member) });
  const remove = (member: Types.ObjectId, product = 'spend') =>
    request(app.getHttpServer()).delete(
      `/admin/product-access/${product}/grants/${String(member)}`,
    );

  /** The grant written for this member, by this admin, on this product. */
  const addedBy = (
    member: Types.ObjectId,
    admin: string,
    product = 'spend',
  ) => [
    { product, user_id: member },
    { $setOnInsert: { product, user_id: member, granted_by: admin } },
    { upsert: true },
  ];

  const answer = (body: Row) => ({
    statusCode: body.statusCode,
    code: body.code,
    message: body.message,
  });

  it('a Thailand admin cannot add a member in Vietnam: 404 USER_NOT_FOUND with the refusal words, and nothing is written', async () => {
    user = TH;
    const res = await add(VN_MEMBER._id).expect(404);
    expect(answer(res.body)).toEqual({
      statusCode: 404,
      code: 'USER_NOT_FOUND',
      message: NOT_ADDED,
    });
    expect(Object.keys(res.body).sort()).toEqual(ENVELOPE);
    expect(grantModel.updateOne).not.toHaveBeenCalled();
  });

  it("a Thailand admin cannot remove a Vietnam member's grant: 404 USER_NOT_FOUND with the refusal words, and nothing is deleted", async () => {
    user = TH;
    const res = await remove(VN_MEMBER._id).expect(404);
    expect(answer(res.body)).toEqual({
      statusCode: 404,
      code: 'USER_NOT_FOUND',
      message: NOT_REMOVED,
    });
    expect(Object.keys(res.body).sort()).toEqual(ENVELOPE);
    expect(grantModel.deleteOne).not.toHaveBeenCalled();
  });

  it('the answer for a member in another country is the answer for a member id nobody holds, on both writes', async () => {
    user = TH;
    const elsewhereAdd = await add(VN_MEMBER._id);
    const nobodyAdd = await add(NOBODY);
    expect(answer(elsewhereAdd.body)).toEqual(answer(nobodyAdd.body));
    expect(elsewhereAdd.status).toBe(nobodyAdd.status);

    const elsewhereRemove = await remove(VN_MEMBER._id);
    const nobodyRemove = await remove(NOBODY);
    expect(answer(elsewhereRemove.body)).toEqual(answer(nobodyRemove.body));
    expect(elsewhereRemove.status).toBe(nobodyRemove.status);

    expect(grantModel.updateOne).not.toHaveBeenCalled();
    expect(grantModel.deleteOne).not.toHaveBeenCalled();
  });

  it('a Thailand admin adds and removes a member in Thailand, and the grant names the member and the admin', async () => {
    user = TH;
    const added = await add(TH_MEMBER._id).expect(201);
    expect(added.body).toEqual({
      product: 'spend',
      user_id: String(TH_MEMBER._id),
    });
    expect(grantModel.updateOne.mock.calls).toEqual([
      addedBy(TH_MEMBER._id, 'th-admin'),
    ]);

    const removed = await remove(TH_MEMBER._id, 'compare').expect(200);
    expect(removed.body).toEqual({ ok: true });
    expect(grantModel.deleteOne.mock.calls).toEqual([
      [{ product: 'compare', user_id: TH_MEMBER._id }],
    ]);
  });

  it('a member with no market counts as Thailand: a Thailand admin adds and removes them, a Vietnam admin is refused', async () => {
    user = TH;
    await add(LEGACY_MEMBER._id).expect(201);
    await remove(LEGACY_MEMBER._id).expect(200);
    expect(grantModel.updateOne).toHaveBeenCalledTimes(1);
    expect(grantModel.deleteOne).toHaveBeenCalledTimes(1);

    jest.clearAllMocks();
    user = VN;
    expect((await add(LEGACY_MEMBER._id).expect(404)).body.message).toBe(
      NOT_ADDED,
    );
    expect((await remove(LEGACY_MEMBER._id).expect(404)).body.message).toBe(
      NOT_REMOVED,
    );
    expect(grantModel.updateOne).not.toHaveBeenCalled();
    expect(grantModel.deleteOne).not.toHaveBeenCalled();
  });

  it('an admin with Thailand and Vietnam writes in both countries, never the Philippines', async () => {
    user = TH_VN;
    await add(TH_MEMBER._id).expect(201);
    await add(VN_MEMBER._id).expect(201);
    await remove(VN_MEMBER._id).expect(200);
    await add(PH_MEMBER._id).expect(404);
    await remove(PH_MEMBER._id).expect(404);
    expect(grantModel.updateOne.mock.calls).toEqual([
      addedBy(TH_MEMBER._id, 'th-vn-admin'),
      addedBy(VN_MEMBER._id, 'th-vn-admin'),
    ]);
    expect(grantModel.deleteOne.mock.calls).toEqual([
      [{ product: 'spend', user_id: VN_MEMBER._id }],
    ]);
  });

  it("a region admin writes in its region's countries only", async () => {
    user = MEKONG;
    await add(VN_MEMBER._id).expect(201);
    await remove(VN_MEMBER._id).expect(200);
    await add(TH_MEMBER._id).expect(404);
    await remove(LEGACY_MEMBER._id).expect(404);
    expect(grantModel.updateOne.mock.calls).toEqual([
      addedBy(VN_MEMBER._id, 'mekong-admin'),
    ]);
    expect(grantModel.deleteOne.mock.calls).toEqual([
      [{ product: 'spend', user_id: VN_MEMBER._id }],
    ]);
  });

  it('head office adds and removes in every country, as today', async () => {
    for (const member of USERS) {
      await add(member._id as Types.ObjectId).expect(201);
      await remove(member._id as Types.ObjectId).expect(200);
    }
    expect(grantModel.updateOne.mock.calls).toEqual(
      USERS.map((member) => addedBy(member._id as Types.ObjectId, 'hq-admin')),
    );
    expect(grantModel.deleteOne).toHaveBeenCalledTimes(USERS.length);
    // As today: head office finds the member by id alone, with no market
    // clause, and a remove reads no member at all.
    expect(userModel.exists.mock.calls).toEqual(
      USERS.map((member) => [{ _id: member._id }]),
    );
  });

  it('head office removes a grant whose member record is gone, as today; a country admin cannot', async () => {
    await remove(GONE).expect(200);
    expect(grantModel.deleteOne.mock.calls).toEqual([
      [{ product: 'spend', user_id: GONE }],
    ]);

    jest.clearAllMocks();
    user = TH;
    expect((await remove(GONE).expect(404)).body).toMatchObject({
      code: 'USER_NOT_FOUND',
      message: NOT_REMOVED,
    });
    expect(grantModel.deleteOne).not.toHaveBeenCalled();
  });

  it('head office adding a member id nobody holds gets the same 404 USER_NOT_FOUND, and nothing is written', async () => {
    const res = await add(NOBODY).expect(404);
    expect(answer(res.body)).toEqual({
      statusCode: 404,
      code: 'USER_NOT_FOUND',
      message: NOT_ADDED,
    });
    expect(grantModel.updateOne).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty country assignment', EMPTY],
    ['a region whose record is gone', GONE_REGION],
  ])(
    'an admin with %s is refused on both writes: no member is read and nothing is written',
    async (_label, who) => {
      user = who;
      expect((await add(TH_MEMBER._id).expect(404)).body.message).toBe(
        NOT_ADDED,
      );
      expect((await remove(TH_MEMBER._id).expect(404)).body.message).toBe(
        NOT_REMOVED,
      );
      expect(userModel.exists).not.toHaveBeenCalled();
      expect(grantModel.updateOne).not.toHaveBeenCalled();
      expect(grantModel.deleteOne).not.toHaveBeenCalled();
    },
  );

  it('fails both writes when the scope cannot be read, reading no member and writing nothing', async () => {
    user = TH;
    regionModel.find.mockImplementationOnce(() => {
      throw new Error('admin_regions read failed');
    });
    await add(TH_MEMBER._id).expect(500);
    regionModel.find.mockImplementationOnce(() => {
      throw new Error('admin_regions read failed');
    });
    await remove(TH_MEMBER._id).expect(500);
    expect(userModel.exists).not.toHaveBeenCalled();
    expect(grantModel.updateOne).not.toHaveBeenCalled();
    expect(grantModel.deleteOne).not.toHaveBeenCalled();
  });

  it('answers 401 to a session with no admin identity before any scope or member read, on both writes', async () => {
    user = { role: 'superadmin', scope: { kind: 'hq' } };
    await add(TH_MEMBER._id).expect(401);
    await remove(TH_MEMBER._id).expect(401);
    expect(regionModel.find).not.toHaveBeenCalled();
    expect(userModel.exists).not.toHaveBeenCalled();
    expect(grantModel.updateOne).not.toHaveBeenCalled();
    expect(grantModel.deleteOne).not.toHaveBeenCalled();
  });
});

describe('Product access grant writes with no scope service over HTTP (#5342)', () => {
  let app: INestApplication;
  const productAccess = {
    addGrant: jest.fn(async (..._args: unknown[]) => ({})),
    removeGrant: jest.fn(async (..._args: unknown[]) => undefined),
  };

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
        { provide: AdminActivityService, useValue: { appendRead: jest.fn() } },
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

  it('a grant add answers 403 and writes nothing: no write runs as head office', async () => {
    const res = await request(app.getHttpServer())
      .post('/admin/product-access/spend/grants')
      .send({ user_id: String(TH_MEMBER._id) })
      .expect(403);
    expect(res.body.message).toBe(UNAVAILABLE);
    expect(productAccess.addGrant).not.toHaveBeenCalled();
  });

  it('a grant remove answers 403 and deletes nothing: no write runs as head office', async () => {
    const res = await request(app.getHttpServer())
      .delete(`/admin/product-access/spend/grants/${String(TH_MEMBER._id)}`)
      .expect(403);
    expect(res.body.message).toBe(UNAVAILABLE);
    expect(productAccess.removeGrant).not.toHaveBeenCalled();
  });
});
