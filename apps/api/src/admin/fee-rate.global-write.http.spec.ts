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
 * Review round 2: a region lead cannot create the fee record either (a new
 * record carries the schema's referral bonus), a record with no bonus yet
 * gets words that say head office must set it first, and the check uses the
 * record the save's transaction read.
 *
 * The real route table, the real global ValidationPipe, the real
 * SanitisedExceptionFilter and the real AdminService fee methods, over a
 * stand-in fee model and stand-in guards (who may reach the route is pinned in
 * admin.controller.spec.ts). The stand-in reads like Mongo: the _id filter
 * must match, and only a read through the session inside the transaction
 * sees the transaction's snapshot.
 */

const FEE_ID = '64b0000000000000000000fe';
const OTHER_ID = '64b0000000000000000000ff';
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
const NOT_SET = {
  statusCode: 403,
  code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
  message:
    'The referral bonus has not been set yet, and only head office can set it. Ask head office to set it first. Nothing was saved.',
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
  /** The record as the save's transaction reads it. */
  let stored: Record<string, unknown> | null;
  /**
   * The record as a read outside that transaction sees it; undefined means
   * the same as `stored`. A test sets an older copy here to show the check
   * uses the transaction's own read.
   */
  let outside: Record<string, unknown> | null | undefined;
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
      findOne: jest.fn((filter?: { _id?: unknown }) => readFee(filter)),
      findOneAndUpdate,
    },
  );
  const session = {
    inTransaction: false,
    withTransaction: jest.fn(async (work: () => Promise<void>) => {
      session.inTransaction = true;
      try {
        await work();
      } finally {
        session.inTransaction = false;
      }
    }),
    endSession: jest.fn(async () => undefined),
  };

  /** `findOne` like Mongo, read when the query runs. */
  function readFee(filter?: { _id?: unknown }) {
    let throughSession = false;
    const pick = () => {
      const view =
        throughSession && session.inTransaction
          ? stored
          : outside === undefined
            ? stored
            : outside;
      return view && (!filter?._id || String(filter._id) === String(view._id))
        ? view
        : null;
    };
    const chain = {
      session: (used: unknown) => {
        throughSession = used === session;
        return chain;
      },
      select: () => chain,
      lean: () => chain,
      exec: async () => pick(),
      then: <R>(resolve: (result: Record<string, unknown> | null) => R) =>
        Promise.resolve(pick()).then(resolve),
    };
    return chain;
  }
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
      adminActivity: { appendRequiredInTx: appendRequired },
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
    outside = undefined;
  });

  const patch = (admin: string, body: Record<string, unknown>, id = FEE_ID) =>
    request(app.getHttpServer())
      .patch(`/admin/update-fee-rate/${id}`)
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

  // Review round 2, M1: a save to an id with no record would create one, and
  // a new record carries the schema's referral bonus, which no history records.
  it('given a region lead and no fee record yet > then a save that leaves the bonus out is refused too, and nothing is created or recorded', async () => {
    stored = null;

    const response = await patch('sea-admin', { system: 28 });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject(REFUSAL);
    expect(created).not.toHaveBeenCalled();
    expect(findOneAndUpdate).not.toHaveBeenCalled();
    expect(appendRequired).not.toHaveBeenCalled();
  });

  it('given a region lead who saves to an id that is not the fee record > then it is refused, and no second record is created', async () => {
    const response = await patch('sea-admin', { system: 28 }, OTHER_ID);

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject(REFUSAL);
    expect(created).not.toHaveBeenCalled();
    expect(findOneAndUpdate).not.toHaveBeenCalled();
    expect(appendRequired).not.toHaveBeenCalled();
  });

  it('given head office and no fee record yet > then the record is created and the save is recorded', async () => {
    stored = null;

    const response = await patch('hq-admin', { system: 28 });

    expect(response.status).toBe(200);
    expect(created).toHaveBeenCalledTimes(1);
    expect(created).toHaveBeenCalledWith({ system: 28 });
    expect(recordedFields()).toEqual(['system']);
  });

  // Review round 2, L1: the numbers that matter. The admin shows the schema's
  // 10 for a record with no bonus while the engine pays 15.
  it.each<[string, Record<string, unknown>, number]>([
    [
      '10, the number the admin shows, to a record that holds no referral bonus',
      { _id: FEE_ID, system: 30 },
      10,
    ],
    ['15.5 to a record that holds 15', { ...STORED }, 15.5],
  ])(
    'given a region lead who sends %s > then it is refused before anything is written',
    async (_label, record, value) => {
      stored = record;

      const response = await patch('sea-admin', {
        system: 28,
        referral_bonus_percent: value,
      });

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({
        statusCode: 403,
        code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
      });
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
    },
  );

  // Review round 2, L4: the classic page sends the shown 10 back with every
  // save, so on a record with no bonus the refusal says what to do.
  it('given a region lead who saves another fee and the shown 10 on a record that holds no referral bonus > then the words say head office must set it first', async () => {
    stored = { _id: FEE_ID, system: 30 };

    const response = await patch('sea-admin', {
      system: 28,
      referral_bonus_percent: 10,
    });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject(NOT_SET);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  // Review round 2, L2: head office moved the bonus to 20 after the region
  // lead's page loaded 15. Only the transaction's own read sees the 20.
  it('given head office moved the bonus to 20 after a region lead loaded 15 > then the check uses the transaction read and refuses', async () => {
    outside = { ...STORED };
    stored = { ...STORED, referral_bonus_percent: 20 };

    const response = await patch('sea-admin', {
      system: 28,
      referral_bonus_percent: 15,
    });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject(REFUSAL);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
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
