import 'reflect-metadata';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { COUNTRY_ALREADY_EXISTS_MESSAGE } from '@gogocash/contracts';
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
import { AdminCountriesController } from './admin-countries.controller';
import { COUNTRIES_PORT_PROVIDER } from './countries.mongo.adapter';
import { CountriesService } from './countries.service';
import { CountryEntry } from './schemas/country.schema';

/*
 * #5650: POST /admin/countries adds a country to the registry. A country is
 * not one market's record: it shows up in every market's cockpit at once, and
 * the create also adds it to the Southeast Asia region, so every region lead
 * assigned to that region gains it. It is a change that applies to every
 * country, so head office adds one and nobody else does (rule 25, R130 and
 * R138; the ticket: "country creation is head office only, unless the
 * founder decides otherwise"). A Super Admin limited to some countries and a
 * region lead are both refused with 403 GLOBAL_SETTING_COUNTRY_SCOPED, before
 * anything is read, saved or logged.
 *
 * The real route table, the real global ValidationPipe, the real
 * SanitisedExceptionFilter, the real AdminScopeService (reading each admin's
 * scope from the token, and its regions from a stand-in store) and the real
 * CountriesService over stand-in models, behind stand-in guards (who may reach
 * the route is pinned in admin-rbac-guards.spec.ts and
 * api-route-inventory.spec.ts).
 */

type Token = Record<string, unknown>;

const superAdmin = (sub: string, scope?: Record<string, unknown>): Token => ({
  sub,
  username: `${sub}@gogocash.co`,
  role: 'superadmin',
  ...(scope ? { scope } : {}),
});

const HQ = superAdmin('hq-admin', { kind: 'hq' });
const VN_ONLY = superAdmin('vn-admin', {
  kind: 'country',
  countryCodes: ['VN'],
});
const TH_ONLY = superAdmin('th-admin', {
  kind: 'country',
  countryCodes: ['TH'],
});
const SEA_LEAD = superAdmin('sea-admin', {
  kind: 'region',
  regionIds: ['sea'],
});
const MEKONG_LEAD = superAdmin('mekong-admin', {
  kind: 'region',
  regionIds: ['mekong'],
});
const NO_COUNTRY = superAdmin('none-admin', {
  kind: 'country',
  countryCodes: [],
});
const REGION_GONE = superAdmin('gone-admin', {
  kind: 'region',
  regionIds: ['gone'],
});
// No scope on the token: the scope service reads the stored admin record.
const STORED_SCOPE = superAdmin('stored-admin');

const HEAD_OFFICE_ONLY = {
  statusCode: 403,
  code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
  message:
    'This setting applies to every country, so only head office can change it. Nothing was saved.',
};

const leanExec = (result: unknown) => ({
  lean: () => ({ exec: async () => result }),
});

const standIn = (who: () => Token) => ({
  canActivate: (context: {
    switchToHttp(): { getRequest(): Record<string, unknown> };
  }) => {
    context.switchToHttp().getRequest().user = { ...who() };
    return true;
  },
});

function stores() {
  const entries = {
    find: jest.fn(() => ({ sort: () => leanExec([]) })),
    findOne: jest.fn(() => leanExec(null)),
    create: jest.fn(async () => ({})),
    bulkWrite: jest.fn(async () => ({})),
  };
  const activity = { append: jest.fn(async () => undefined) };
  // One stand-in serves both users of the admin_regions model: the scope
  // service lists the regions, and the create adds the country to one.
  const regions = {
    updateOne: jest.fn(() => ({ exec: jest.fn(async () => undefined) })),
    find: jest.fn(() => ({
      sort: () =>
        leanExec([
          { slug: 'mekong', label: 'Mekong', countryCodes: ['VN', 'LA'] },
          {
            slug: 'sea',
            label: 'Southeast Asia',
            countryCodes: ['TH', 'VN', 'PH', 'LA'],
          },
        ]),
    })),
  };
  const userAdmins = { findById: jest.fn() };
  return { entries, activity, regions, userAdmins };
}

type Stores = ReturnType<typeof stores>;

async function buildApp(
  db: Stores,
  who: () => Token,
  withScopeService: boolean,
): Promise<INestApplication> {
  const asUser = standIn(who);
  const moduleRef = await Test.createTestingModule({
    controllers: [AdminCountriesController],
    providers: [
      Reflector,
      CountriesService,
      // The countries service and the scope service both read this model.
      { provide: getModelToken(AdminRegion.name), useValue: db.regions },
      ...(withScopeService
        ? [
            AdminScopeService,
            ADMIN_SCOPE_PORT_PROVIDER,
            {
              provide: getModelToken(UserAdmin.name),
              useValue: db.userAdmins,
            },
          ]
        : []),
      COUNTRIES_PORT_PROVIDER,
      { provide: getModelToken(CountryEntry.name), useValue: db.entries },
      { provide: AdminActivityService, useValue: db.activity },
    ],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(asUser)
    .overrideGuard(RolesGuard)
    .useValue(asUser)
    .compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  // The service seeds the ISO-3166 identity rows on bootstrap without
  // awaiting it.
  await new Promise((resolve) => setImmediate(resolve));
  return app;
}

/** No country was read, created, added to a region or logged. */
function expectNothingTouched(db: Stores) {
  expect(db.entries.find).not.toHaveBeenCalled();
  expect(db.entries.findOne).not.toHaveBeenCalled();
  expect(db.entries.create).not.toHaveBeenCalled();
  expect(db.regions.updateOne).not.toHaveBeenCalled();
  expect(db.activity.append).not.toHaveBeenCalled();
}

const INDONESIA = {
  iso2: 'ID',
  name: 'Indonesia',
  timezone: 'Asia/Jakarta',
  locale_ids: ['en'],
  payout_rails: ['crypto'],
  fee_lane: 'USD',
};

describe('POST /admin/countries is head office only (#5650)', () => {
  let app: INestApplication;
  let errorLog: jest.SpyInstance;
  let user: Token = HQ;
  let db: Stores = stores();

  beforeAll(async () => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    db = stores();
    app = await buildApp(db, () => user, true);
  });

  afterAll(async () => {
    if (app) await app.close();
    errorLog.mockRestore();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    // clearAllMocks keeps a persistent return value, so drop the stored-scope
    // lookup one test set up before the next test runs.
    db.userAdmins.findById.mockReset();
    user = HQ;
  });

  const create = (body: Record<string, unknown> = INDONESIA) =>
    request(app.getHttpServer()).post('/admin/countries').send(body);

  it.each<[string, Token]>([
    ['a Thailand-only Super Admin', TH_ONLY],
    ['a Vietnam-only Super Admin', VN_ONLY],
    ['a region lead', SEA_LEAD],
    ['a region lead of a smaller region', MEKONG_LEAD],
    ['an admin with an empty country assignment', NO_COUNTRY],
    ['a region lead whose region record is gone', REGION_GONE],
  ])(
    'refuses %s with 403 GLOBAL_SETTING_COUNTRY_SCOPED, before anything is read, saved or logged',
    async (_label, token) => {
      user = token;

      const res = await create();

      expect(res.status).toBe(403);
      expect(res.body).toMatchObject(HEAD_OFFICE_ONLY);
      expectNothingTouched(db);
    },
  );

  it('lets head office add a country: one row created, added to the Southeast Asia region and logged', async () => {
    user = HQ;

    const res = await create();

    expect(res.status).toBe(201);
    expect(db.entries.create).toHaveBeenCalledTimes(1);
    expect(db.entries.create).toHaveBeenCalledWith(
      expect.objectContaining({
        iso2: 'ID',
        name: 'Indonesia',
        updated_by: 'hq-admin',
      }),
    );
    expect(db.regions.updateOne).toHaveBeenCalledWith(
      { slug: 'sea' },
      { $addToSet: { countryCodes: 'ID' } },
    );
    expect(db.activity.append).toHaveBeenCalledTimes(1);
    expect(db.activity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_id: 'hq-admin',
        action: 'country.created',
        entity_id: 'ID',
      }),
    );
  });

  it('keeps the existing refusal for head office: a country that already exists is 409 and nothing is created', async () => {
    db.entries.findOne.mockReturnValueOnce(leanExec({ iso2: 'ID' }));

    const res = await create();

    expect(res.status).toBe(409);
    expect(res.body.message).toBe(COUNTRY_ALREADY_EXISTS_MESSAGE);
    expect(db.entries.create).not.toHaveBeenCalled();
    expect(db.regions.updateOne).not.toHaveBeenCalled();
    expect(db.activity.append).not.toHaveBeenCalled();
  });

  it('refuses a session with no admin identity with 401, before the scope is read', async () => {
    user = { role: 'superadmin', scope: { kind: 'hq' } };

    const res = await create();

    expect(res.status).toBe(401);
    expect(db.regions.find).not.toHaveBeenCalled();
    expect(db.userAdmins.findById).not.toHaveBeenCalled();
    expectNothingTouched(db);
  });

  it('refuses the change when the admin’s countries cannot be read: never head office, nothing created', async () => {
    user = STORED_SCOPE;
    db.userAdmins.findById.mockReturnValueOnce({
      lean: () => ({
        exec: async () => {
          throw new Error('user_admins read failed');
        },
      }),
    });

    const res = await create();

    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('user_admins read failed');
    expect(db.userAdmins.findById).toHaveBeenCalledWith('stored-admin');
    expectNothingTouched(db);
  });

  it('reads a scope stored on the admin record when the token carries none', async () => {
    user = STORED_SCOPE;
    db.userAdmins.findById.mockReturnValue(
      leanExec({ scope: { kind: 'country', countryCodes: ['VN'] } }),
    );

    const refused = await create();
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject(HEAD_OFFICE_ONLY);
    expectNothingTouched(db);

    db.userAdmins.findById.mockReturnValue(leanExec({ scope: { kind: 'hq' } }));
    const allowed = await create();
    expect(allowed.status).toBe(201);
    expect(db.entries.create).toHaveBeenCalledTimes(1);
  });
});

describe('POST /admin/countries with no scope service (#5650)', () => {
  let app: INestApplication;
  let user: Token = HQ;
  let db: Stores = stores();

  beforeAll(async () => {
    db = stores();
    app = await buildApp(db, () => user, false);
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    user = HQ;
  });

  const create = () =>
    request(app.getHttpServer()).post('/admin/countries').send(INDONESIA);

  it('refuses even head office with 403: the change is never read as head office', async () => {
    const res = await create();

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      statusCode: 403,
      message: 'This setting cannot be changed right now. Nothing was saved.',
    });
    expectNothingTouched(db);
  });

  it('answers 401, not 403, to a session with no admin identity (check order)', async () => {
    user = { role: 'superadmin' };

    const res = await create();

    expect(res.status).toBe(401);
    expectNothingTouched(db);
  });
});
