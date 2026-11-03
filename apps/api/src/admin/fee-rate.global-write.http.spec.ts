import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminActivityService } from './activity/admin-activity.service';
import { AdminController } from './admin.controller';
import { AdminInviteService } from './admin-invite.service';
import { AdminService } from './admin.service';
import { ClosedBetaInviteService } from './closed-beta-invite.service';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';
import { RolesGuard } from './roles.guard';
import { HQ_ACCESS, type AdminGeoAccess } from './scope/admin-geo-scope';
import { AdminScopeService } from './scope/admin-scope.service';
import { AdminSessionService } from './session/admin-session.service';
import { UserAdminService } from './user-admin/user-admin-service';

/*
 * #5366 (founder decision, 3 Nov 2026): the Fee structure's referral bonus is
 * head office's, like the referral offer card, whose rate falls back to it.
 * PATCH /admin/update-fee-rate/:id refuses a region lead who changes it with
 * the global-setting 403, and writes and records nothing. A country team keeps
 * the Fee structure's own refusal. Every other fee keeps its rule, a save that
 * sends the stored number back still goes ahead, and both reads are unchanged.
 *
 * The real route table, the real global ValidationPipe, the real
 * SanitisedExceptionFilter and the real AdminService fee methods, over a
 * stand-in fee model and stand-in guards (who may reach the route is pinned in
 * admin.controller.spec.ts).
 */

const FEE_ID = '64b0000000000000000000fe';
const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN'],
};
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const ACCESS_BY_ADMIN: Record<string, AdminGeoAccess> = {
  'hq-admin': HQ_ACCESS,
  'sea-admin': SEA_REGION,
  'th-admin': TH_ONLY,
};
const STORED = {
  _id: FEE_ID,
  system: 30,
  global_withdraw_fee: 20,
  global_minimum_withdraw: 50,
  global_withdraw_currency: 'THB',
  referral_bonus_percent: 15,
};
const REFUSAL = {
  statusCode: 403,
  code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
  message:
    'This setting applies to every country, so only head office can change it. Nothing was saved.',
};

/** A Mongoose query stand-in: chainable, and awaitable with or without exec. */
function query<T>(value: T) {
  const chain = {
    session: () => chain,
    select: () => chain,
    lean: () => chain,
    exec: async () => value,
    then: <R>(resolve: (result: T) => R) =>
      Promise.resolve(value).then(resolve),
  };
  return chain;
}

describe('PATCH /admin/update-fee-rate/:id: the referral bonus is head office only (#5366)', () => {
  let app: INestApplication;
  let stored: Record<string, unknown> | null;
  const created = jest.fn();
  const findOneAndUpdate = jest.fn(
    (_filter: unknown, update: { $set: Record<string, unknown> }) =>
      query({ ...stored, ...update.$set }),
  );
  const feeRateModel = Object.assign(
    jest.fn(function (doc: Record<string, unknown>) {
      created(doc);
      return { _id: FEE_ID, save: async () => doc };
    }),
    {
      find: jest.fn(() => query(stored ? [stored] : [])),
      findOne: jest.fn(() => query(stored)),
      findOneAndUpdate,
    },
  );
  const session = {
    withTransaction: jest.fn(async (work: () => Promise<void>) => work()),
    endSession: jest.fn(async () => undefined),
  };
  const startSession = jest.fn(async () => session);
  type ActivityEntry = { metadata: { changes: Array<{ field: string }> } };
  const appendRequired = jest.fn(
    async (_entry: ActivityEntry, _session?: unknown) => undefined,
  );
  // The real fee methods, over the stand-ins they read.
  const adminService = Object.assign(
    Object.create(AdminService.prototype) as AdminService,
    {
      feeRateModel,
      connection: { startSession },
      adminActivity: { appendRequired },
    },
  );
  const scope = {
    resolveFromRequest: jest.fn(
      async (req: { user?: { sub?: string } }) =>
        ACCESS_BY_ADMIN[req.user?.sub ?? ''] ?? HQ_ACCESS,
    ),
  };

  beforeAll(async () => {
    // The admin named in the test header signs in as a Super Admin.
    const signedIn = {
      canActivate: (context: ExecutionContext) => {
        const req = context.switchToHttp().getRequest<{
          headers: Record<string, string | undefined>;
          user?: unknown;
        }>();
        req.user = {
          sub: req.headers['x-test-admin'],
          username: `${req.headers['x-test-admin']}@gogocash.co`,
          role: 'superadmin',
        };
        return true;
      },
    };
    const passThrough = { canActivate: () => true };
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminController],
      providers: [
        Reflector,
        { provide: AdminService, useValue: adminService },
        { provide: UserAdminService, useValue: {} },
        { provide: AdminInviteService, useValue: {} },
        { provide: ClosedBetaInviteService, useValue: {} },
        { provide: AdminSessionService, useValue: {} },
        { provide: AdminScopeService, useValue: scope },
        { provide: AdminMyCashbackClaimService, useValue: {} },
        { provide: AdminActivityService, useValue: {} },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(signedIn)
      .overrideGuard(RolesGuard)
      .useValue(passThrough)
      .overrideGuard(RateLimitGuard)
      .useValue(passThrough)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new SanitisedExceptionFilter());
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    stored = { ...STORED };
  });

  const patch = (admin: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .patch(`/admin/update-fee-rate/${FEE_ID}`)
      .set('x-test-admin', admin)
      .send(body);

  /** The fields the fee save recorded as changed, or null for no record. */
  const recordedFields = () =>
    appendRequired.mock.calls.length
      ? appendRequired.mock.calls[0][0].metadata.changes.map(
          (change) => change.field,
        )
      : null;

  it('given head office > then a new referral bonus is saved and recorded', async () => {
    const response = await patch('hq-admin', { referral_bonus_percent: 12 });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ referral_bonus_percent: 12 });
    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(findOneAndUpdate.mock.calls[0][1]).toEqual({
      $set: { referral_bonus_percent: 12 },
    });
    expect(recordedFields()).toEqual(['referral_bonus_percent']);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a new referral bonus', { referral_bonus_percent: 12 }],
    [
      'a new referral bonus with another fee',
      { system: 28, referral_bonus_percent: 12 },
    ],
  ])(
    'given a region lead who saves %s > then 403 with the allowlisted code, and nothing is written or recorded',
    async (_label, body) => {
      const response = await patch('sea-admin', body);

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject(REFUSAL);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(created).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
    },
  );

  it('given a region lead and no fee record yet > then a first referral bonus is refused and no record is created', async () => {
    stored = null;

    const response = await patch('sea-admin', { referral_bonus_percent: 15 });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject(REFUSAL);
    expect(created).not.toHaveBeenCalled();
    expect(appendRequired).not.toHaveBeenCalled();
  });

  it("given a country team > then the Fee structure's own refusal, before the record is read", async () => {
    const response = await patch('th-admin', { referral_bonus_percent: 12 });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      statusCode: 403,
      message: 'Country teams cannot change worldwide brand settings.',
    });
    expect(response.body.code).toBeUndefined();
    expect(startSession).not.toHaveBeenCalled();
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given a region lead > then another fee still saves', async () => {
    const response = await patch('sea-admin', { system: 28 });

    expect(response.status).toBe(200);
    expect(findOneAndUpdate.mock.calls[0][1]).toEqual({
      $set: { system: 28 },
    });
    expect(recordedFields()).toEqual(['system']);
  });

  it('given a region lead whose save sends the stored referral bonus back > then it goes ahead and records only the other fee', async () => {
    const response = await patch('sea-admin', {
      system: 28,
      referral_bonus_percent: 15,
    });

    expect(response.status).toBe(200);
    expect(findOneAndUpdate.mock.calls[0][1]).toEqual({
      $set: { system: 28, referral_bonus_percent: 15 },
    });
    expect(recordedFields()).toEqual(['system']);
  });

  it.each(['sea-admin', 'th-admin'])(
    'given an admin who is not head office (%s) > then both fee reads are unchanged',
    async (admin) => {
      const fees = await request(app.getHttpServer())
        .get('/admin/get-fee-rate')
        .set('x-test-admin', admin);
      const bonus = await request(app.getHttpServer())
        .get('/admin/referral-bonus-percent')
        .set('x-test-admin', admin);

      expect(fees.status).toBe(200);
      expect(fees.body).toEqual([STORED]);
      expect(bonus.status).toBe(200);
      expect(bonus.body).toEqual({ referral_bonus_percent: 15 });
    },
  );
});
