import 'reflect-metadata';
import {
  BadRequestException,
  INestApplication,
  Logger,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { ADMIN_GEO_OUT_OF_SCOPE } from '../admin/scope/admin-geo-scope';
import { AdminRegion } from '../admin/scope/admin-region.schema';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from '../admin/scope/admin-scope.mongo.adapter';
import { ADMIN_SCOPE_UNAVAILABLE_MESSAGE } from '../admin/scope/require-admin-access';
import { UserAdmin } from '../admin/user-admin/schemas/user-admin.schema';
import { SanitisedExceptionFilter } from '../common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../common/validation-pipe.options';
import { CountriesService } from '../countries/countries.service';
import { AdminAppChromeController } from './admin-app-chrome.controller';
import { APP_CHROME_PORT_PROVIDER } from './app-chrome.mongo.adapter';
import { AppChromeService } from './app-chrome.service';
import { AppChromeEntry } from './schemas/app-chrome.schema';

/*
 * #5650: PATCH /admin/app-chrome records one country's features, 4th tab and
 * phone-bar density. Each request names one country, so it is that country's
 * own record, and rank is not scope: a Super Admin assigned to some countries
 * changes only those; any other country is refused with the shared
 * out-of-scope 403 before anything is read, saved or logged. A region lead
 * changes the countries of the region; head office changes every country.
 *
 * The real route table, the real global ValidationPipe, the real
 * SanitisedExceptionFilter, the real AdminScopeService (reading each admin's
 * scope from the token, and its regions from a stand-in store) and the real
 * AppChromeService over stand-in models, behind stand-in guards (who may
 * reach the route is pinned in admin-rbac-guards.spec.ts and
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

const REGISTERED = ['TH', 'VN', 'PH', 'LA'];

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
    find: jest.fn(() => leanExec([])),
    updateOne: jest.fn(async () => ({ acknowledged: true })),
  };
  const activity = { append: jest.fn(async () => undefined) };
  const countries = {
    list: jest.fn(async () => ({
      countries: REGISTERED.map((iso2) => ({ iso2 })),
    })),
    assertRegistered: jest.fn(async (iso2: string) => {
      if (!REGISTERED.includes(iso2)) {
        throw new BadRequestException(
          `Unknown country ${iso2}. Create it in Markets first.`,
        );
      }
      return iso2;
    }),
  };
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
  return { entries, activity, countries, regions, userAdmins };
}

type Stores = ReturnType<typeof stores>;

async function buildApp(
  db: Stores,
  who: () => Token,
  withScopeService: boolean,
): Promise<INestApplication> {
  const asUser = standIn(who);
  const moduleRef = await Test.createTestingModule({
    controllers: [AdminAppChromeController],
    providers: [
      Reflector,
      AppChromeService,
      ...(withScopeService
        ? [
            AdminScopeService,
            ADMIN_SCOPE_PORT_PROVIDER,
            {
              provide: getModelToken(AdminRegion.name),
              useValue: db.regions,
            },
            {
              provide: getModelToken(UserAdmin.name),
              useValue: db.userAdmins,
            },
          ]
        : []),
      APP_CHROME_PORT_PROVIDER,
      { provide: getModelToken(AppChromeEntry.name), useValue: db.entries },
      { provide: AdminActivityService, useValue: db.activity },
      { provide: CountriesService, useValue: db.countries },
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
  // The service seeds its launch favourites on bootstrap without awaiting it.
  await new Promise((resolve) => setImmediate(resolve));
  return app;
}

/** Nothing about any market was read, saved or logged. */
function expectNothingTouched(db: Stores) {
  expect(db.countries.assertRegistered).not.toHaveBeenCalled();
  expect(db.countries.list).not.toHaveBeenCalled();
  expect(db.entries.find).not.toHaveBeenCalled();
  expect(db.entries.updateOne).not.toHaveBeenCalled();
  expect(db.activity.append).not.toHaveBeenCalled();
}

const TAB = { bottom_nav_4: 'favorites' };
const FEATURE = { features: { golink: 'live' } };
const BADGE = {
  features: { spend: 'live' },
  feature_badges: { spend: 'beta' },
};
const DENSITY = { mobile_density: 3 };

describe('PATCH /admin/app-chrome stays inside the admin’s own countries (#5650)', () => {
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

  const patch = (body: Record<string, unknown>) =>
    request(app.getHttpServer()).patch('/admin/app-chrome').send(body);

  it.each<[string, string, Record<string, unknown>, Token]>([
    ['a Vietnam-only Super Admin', 'TH', TAB, VN_ONLY],
    ['a Vietnam-only Super Admin', 'TH', FEATURE, VN_ONLY],
    ['a Vietnam-only Super Admin', 'TH', BADGE, VN_ONLY],
    ['a Vietnam-only Super Admin', 'TH', DENSITY, VN_ONLY],
    ['a Vietnam-only Super Admin', 'PH', TAB, VN_ONLY],
    ['a Thailand-only Super Admin', 'VN', TAB, TH_ONLY],
    ['a Thailand-only Super Admin', 'VN', FEATURE, TH_ONLY],
    ['a Thailand-only Super Admin', 'PH', DENSITY, TH_ONLY],
    ['a region lead whose region lacks Thailand', 'TH', TAB, MEKONG_LEAD],
    ['a region lead whose region lacks Thailand', 'TH', BADGE, MEKONG_LEAD],
    [
      'a region lead whose region lacks the Philippines',
      'PH',
      TAB,
      MEKONG_LEAD,
    ],
  ])(
    'refuses %s on %s (%j) with the out-of-scope 403, before anything is read, saved or logged',
    async (_label, market, change, token) => {
      user = token;

      const res = await patch({ market, ...change });

      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({
        statusCode: 403,
        message: ADMIN_GEO_OUT_OF_SCOPE,
      });
      // The shared refusal carries no code, as every out-of-scope 403 does.
      expect(res.body.code).toBeUndefined();
      expectNothingTouched(db);
    },
  );

  it('reads the country the DTO normalised: a lower-case, padded Thailand is still Thailand to a Vietnam-only Super Admin', async () => {
    user = VN_ONLY;

    const res = await patch({ market: ' th ', ...TAB });

    expect(res.status).toBe(403);
    expect(res.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
    expectNothingTouched(db);
  });

  it.each<[string, string, Record<string, unknown>, Token]>([
    ['a Vietnam-only Super Admin', 'VN', TAB, VN_ONLY],
    ['a Vietnam-only Super Admin', 'VN', FEATURE, VN_ONLY],
    ['a Vietnam-only Super Admin', 'VN', BADGE, VN_ONLY],
    ['a Vietnam-only Super Admin', 'VN', DENSITY, VN_ONLY],
    ['a Thailand-only Super Admin', 'TH', TAB, TH_ONLY],
    ['a Thailand-only Super Admin', 'TH', DENSITY, TH_ONLY],
    ['a region lead', 'PH', TAB, SEA_LEAD],
    ['a region lead', 'TH', FEATURE, SEA_LEAD],
    ['a region lead whose region lacks Thailand', 'LA', TAB, MEKONG_LEAD],
    ['head office', 'TH', TAB, HQ],
    ['head office', 'VN', FEATURE, HQ],
    ['head office', 'PH', BADGE, HQ],
    ['head office', 'LA', DENSITY, HQ],
  ])(
    'lets %s change %s (%j): one cell saved for that country and logged',
    async (_label, market, change, token) => {
      user = token;

      const res = await patch({ market, ...change });

      expect(res.status).toBe(200);
      expect(db.countries.assertRegistered).toHaveBeenCalledWith(market);
      expect(db.entries.updateOne).toHaveBeenCalledTimes(1);
      expect(db.entries.updateOne).toHaveBeenCalledWith(
        { market, slot: expect.any(String) },
        {
          $set: expect.objectContaining({ market, updated_by: token.sub }),
        },
        { upsert: true },
      );
      expect(db.activity.append).toHaveBeenCalledTimes(1);
      expect(db.activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_id: token.sub,
          entity_id: expect.stringMatching(new RegExp(`^${market}\\.`)),
        }),
      );
    },
  );

  it.each<[string, Token]>([
    ['an admin with an empty country assignment', NO_COUNTRY],
    ['a region lead whose region record is gone', REGION_GONE],
  ])(
    'refuses %s on every country, before anything is read',
    async (_label, token) => {
      user = token;
      for (const market of ['TH', 'VN', 'PH']) {
        const res = await patch({ market, ...TAB });

        expect(res.status).toBe(403);
        expect(res.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
      }
      expectNothingTouched(db);
    },
  );

  it('answers an unregistered country with 400 to head office, and with the scope refusal, not 400, to everyone else: the scope is checked first and no registry is read', async () => {
    user = HQ;
    const head = await patch({ market: 'ZZ', ...TAB });
    expect(head.status).toBe(400);
    expect(db.entries.updateOne).not.toHaveBeenCalled();
    expect(db.activity.append).not.toHaveBeenCalled();

    jest.clearAllMocks();
    user = VN_ONLY;
    const scoped = await patch({ market: 'ZZ', ...TAB });
    expect(scoped.status).toBe(403);
    expect(scoped.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
    expectNothingTouched(db);
  });

  it('refuses a session with no admin identity with 401, before the scope is read', async () => {
    user = { role: 'superadmin', scope: { kind: 'hq' } };

    const res = await patch({ market: 'VN', ...TAB });

    expect(res.status).toBe(401);
    expect(db.regions.find).not.toHaveBeenCalled();
    expect(db.userAdmins.findById).not.toHaveBeenCalled();
    expectNothingTouched(db);
  });

  it('refuses the change when the admin’s countries cannot be read: never head office, nothing saved', async () => {
    user = STORED_SCOPE;
    db.userAdmins.findById.mockReturnValueOnce({
      lean: () => ({
        exec: async () => {
          throw new Error('user_admins read failed');
        },
      }),
    });

    const res = await patch({ market: 'VN', ...TAB });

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

    const refused = await patch({ market: 'TH', ...TAB });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
    expectNothingTouched(db);

    const allowed = await patch({ market: 'VN', ...TAB });
    expect(allowed.status).toBe(200);
    expect(db.entries.updateOne).toHaveBeenCalledTimes(1);
  });

  it('keeps the existing refusals for an in-scope country: an empty edit is 400 and a Quest tab with GoGoQuest off is 409, nothing saved', async () => {
    user = TH_ONLY;
    const empty = await patch({ market: 'TH' });
    expect(empty.status).toBe(400);

    db.entries.find.mockReturnValueOnce(
      leanExec([
        { market: 'TH', slot: 'feature.quest', destination: 'hidden' },
      ]),
    );
    const quest = await patch({ market: 'TH', bottom_nav_4: 'quest' });
    expect(quest.status).toBe(409);

    expect(db.entries.updateOne).not.toHaveBeenCalled();
    expect(db.activity.append).not.toHaveBeenCalled();
  });
});

describe('PATCH /admin/app-chrome with no scope service (#5650)', () => {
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

  const patch = (body: Record<string, unknown>) =>
    request(app.getHttpServer()).patch('/admin/app-chrome').send(body);

  it('refuses even head office with 403: the change is never read as head office', async () => {
    const res = await patch({ market: 'VN', ...TAB });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      statusCode: 403,
      message: ADMIN_SCOPE_UNAVAILABLE_MESSAGE,
    });
    expectNothingTouched(db);
  });

  it('answers 401, not 403, to a session with no admin identity (check order)', async () => {
    user = { role: 'superadmin' };

    const res = await patch({ market: 'VN', ...TAB });

    expect(res.status).toBe(401);
    expectNothingTouched(db);
  });
});
