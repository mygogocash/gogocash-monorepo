import 'reflect-metadata';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { HOME_MARKET_ALWAYS_LAUNCHED_MESSAGE } from '@gogocash/contracts';
import request from 'supertest';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { ADMIN_GEO_OUT_OF_SCOPE } from '../admin/scope/admin-geo-scope';
import { AdminRegion } from '../admin/scope/admin-region.schema';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { UserAdmin } from '../admin/user-admin/schemas/user-admin.schema';
import { SanitisedExceptionFilter } from '../common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../common/validation-pipe.options';
import { CountriesService } from '../countries/countries.service';
import { LegalDocument } from '../legal-documents/schemas/legal-document.schema';
import { FeeRate } from '../withdraw/schemas/feeRate.schema';
import { AdminMarketAvailabilityController } from './admin-market-availability.controller';
import { MongoMarketAvailabilityAdapter } from './market-availability.mongo.adapter';
import { MarketAvailabilityPort } from './market-availability.port';
import { MarketAvailabilityService } from './market-availability.service';
import { MarketsSummaryService } from './markets-summary.service';

/*
 * #4922: PATCH /admin/market-availability closes a country to new sign-ups
 * or pauses its withdrawals. Each request names one country, so it is a
 * country's own switch, not a setting that applies to every country (rule 25,
 * R130 and R138, does not cover it). A country-scoped Super Admin, like a
 * region lead, may change the countries assigned to them; any other country
 * is refused with the shared out-of-scope 403 before anything is read,
 * saved or logged. Head office changes every country.
 *
 * The real route table, the real global ValidationPipe, the real
 * SanitisedExceptionFilter, the real AdminScopeService (reading each admin's
 * scope from the token, and its regions from a stand-in store) and the real
 * MarketAvailabilityService over stand-in models, behind stand-in guards (who
 * may reach the route is pinned in admin-rbac-guards.spec.ts).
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
  const feeRates = { findOne: jest.fn(() => leanExec({})) };
  const legalDocuments = { find: jest.fn(() => leanExec([])) };
  const activity = { append: jest.fn(async () => undefined) };
  const countries = {
    list: jest.fn(async () => ({
      countries: [
        { iso2: 'TH', fee_lane: 'THB' },
        { iso2: 'VN', fee_lane: 'USD' },
        { iso2: 'PH', fee_lane: 'USD' },
        { iso2: 'LA', fee_lane: 'USD' },
      ],
    })),
    assertRegistered: jest.fn(async (iso2: string) => iso2),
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
  return {
    entries,
    feeRates,
    legalDocuments,
    activity,
    countries,
    regions,
    userAdmins,
  };
}

type Stores = ReturnType<typeof stores>;

async function buildApp(
  db: Stores,
  who: () => Token,
  withScopeService: boolean,
): Promise<INestApplication> {
  const asUser = standIn(who);
  const moduleRef = await Test.createTestingModule({
    controllers: [AdminMarketAvailabilityController],
    providers: [
      Reflector,
      MarketAvailabilityService,
      ...(withScopeService
        ? [
            AdminScopeService,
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
      {
        provide: MarketAvailabilityPort,
        useValue: new MongoMarketAvailabilityAdapter(db.entries as never),
      },
      { provide: getModelToken(FeeRate.name), useValue: db.feeRates },
      {
        provide: getModelToken(LegalDocument.name),
        useValue: db.legalDocuments,
      },
      { provide: AdminActivityService, useValue: db.activity },
      { provide: CountriesService, useValue: db.countries },
      { provide: MarketsSummaryService, useValue: { summary: jest.fn() } },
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
  return app;
}

/** Nothing about any market was read, saved or logged. */
function expectNothingTouched(db: Stores) {
  expect(db.countries.assertRegistered).not.toHaveBeenCalled();
  expect(db.countries.list).not.toHaveBeenCalled();
  expect(db.entries.find).not.toHaveBeenCalled();
  expect(db.entries.updateOne).not.toHaveBeenCalled();
  expect(db.feeRates.findOne).not.toHaveBeenCalled();
  expect(db.activity.append).not.toHaveBeenCalled();
}

const CLOSE = { launched: false };
const PAUSE = { withdrawalsEnabled: false };
const REASON = { holdReason: 'Partner outage' };

describe('PATCH /admin/market-availability stays inside the admin’s own countries (#4922)', () => {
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
    user = HQ;
  });

  const patch = (body: Record<string, unknown>) =>
    request(app.getHttpServer()).patch('/admin/market-availability').send(body);

  it.each<[string, string, Record<string, unknown>, Token]>([
    ['a Vietnam-only Super Admin', 'TH', CLOSE, VN_ONLY],
    ['a Vietnam-only Super Admin', 'TH', PAUSE, VN_ONLY],
    ['a Vietnam-only Super Admin', 'TH', REASON, VN_ONLY],
    ['a Vietnam-only Super Admin', 'PH', PAUSE, VN_ONLY],
    ['a Thailand-only Super Admin', 'VN', CLOSE, TH_ONLY],
    ['a Thailand-only Super Admin', 'VN', PAUSE, TH_ONLY],
    ['a region lead whose region lacks Thailand', 'TH', PAUSE, MEKONG_LEAD],
    ['a region lead whose region lacks Thailand', 'TH', CLOSE, MEKONG_LEAD],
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

    const res = await patch({ market: ' th ', ...PAUSE });

    expect(res.status).toBe(403);
    expect(res.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
    expectNothingTouched(db);
  });

  it.each<[string, string, Record<string, unknown>, Token]>([
    ['a Vietnam-only Super Admin', 'VN', CLOSE, VN_ONLY],
    ['a Vietnam-only Super Admin', 'VN', PAUSE, VN_ONLY],
    ['a Vietnam-only Super Admin', 'VN', REASON, VN_ONLY],
    ['a Thailand-only Super Admin', 'TH', PAUSE, TH_ONLY],
    ['a region lead', 'PH', CLOSE, SEA_LEAD],
    ['a region lead', 'TH', PAUSE, SEA_LEAD],
    ['a region lead whose region lacks Thailand', 'LA', PAUSE, MEKONG_LEAD],
    ['head office', 'TH', PAUSE, HQ],
    ['head office', 'VN', CLOSE, HQ],
    ['head office', 'PH', REASON, HQ],
  ])(
    'lets %s change %s (%j): one row saved for that country and logged',
    async (_label, market, change, token) => {
      user = token;

      const res = await patch({ market, ...change });

      expect(res.status).toBe(200);
      expect(db.countries.assertRegistered).toHaveBeenCalledWith(market);
      expect(db.entries.updateOne).toHaveBeenCalledTimes(1);
      expect(db.entries.updateOne).toHaveBeenCalledWith(
        { market },
        { $set: expect.objectContaining({ market, updated_by: token.sub }) },
        { upsert: true },
      );
      expect(db.activity.append).toHaveBeenCalledTimes(1);
      expect(db.activity.append).toHaveBeenCalledWith(
        expect.objectContaining({ actor_id: token.sub, entity_id: market }),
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
        const res = await patch({ market, ...PAUSE });

        expect(res.status).toBe(403);
        expect(res.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
      }
      expectNothingTouched(db);
    },
  );

  it.each<[string, Token]>([
    ['head office', HQ],
    ['a Thailand-only Super Admin', TH_ONLY],
    ['a region lead with Thailand', SEA_LEAD],
  ])(
    'keeps the home market rule for %s: closing Thailand is 409 and nothing is saved',
    async (_label, token) => {
      user = token;

      const res = await patch({ market: 'TH', ...CLOSE });

      expect(res.status).toBe(409);
      expect(res.body.message).toBe(HOME_MARKET_ALWAYS_LAUNCHED_MESSAGE);
      expect(db.entries.updateOne).not.toHaveBeenCalled();
      expect(db.activity.append).not.toHaveBeenCalled();
    },
  );

  it('answers a Vietnam-only Super Admin closing Thailand with the scope refusal, not the home market rule: the scope is checked first', async () => {
    user = VN_ONLY;

    const res = await patch({ market: 'TH', ...CLOSE });

    expect(res.status).toBe(403);
    expect(res.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
    expectNothingTouched(db);
  });

  it('refuses a session with no admin identity with 401, before the scope is read', async () => {
    user = { role: 'superadmin', scope: { kind: 'hq' } };

    const res = await patch({ market: 'VN', ...PAUSE });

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

    const res = await patch({ market: 'VN', ...PAUSE });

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

    const refused = await patch({ market: 'TH', ...PAUSE });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
    expectNothingTouched(db);

    const allowed = await patch({ market: 'VN', ...PAUSE });
    expect(allowed.status).toBe(200);
    expect(db.entries.updateOne).toHaveBeenCalledTimes(1);
  });
});

describe('PATCH /admin/market-availability with no scope service (#4922)', () => {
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
    request(app.getHttpServer()).patch('/admin/market-availability').send(body);

  it('refuses even head office with 403: the change is never read as head office', async () => {
    const res = await patch({ market: 'VN', ...PAUSE });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      statusCode: 403,
      message: 'This setting cannot be changed right now. Nothing was saved.',
    });
    expectNothingTouched(db);
  });

  it('answers 401, not 403, to a session with no admin identity (check order)', async () => {
    user = { role: 'superadmin' };

    const res = await patch({ market: 'VN', ...PAUSE });

    expect(res.status).toBe(401);
    expectNothingTouched(db);
  });
});
