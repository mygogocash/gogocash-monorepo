import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  ADMIN_V2_ADMIN_ROLE_CHANGED_CODE,
  ADMIN_V2_ADMIN_ROLE_CHANGED_MESSAGE,
  ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE,
  ADMIN_V2_ADMIN_SCOPE_CHANGED_MESSAGE,
} from '@gogocash/contracts';
import request from 'supertest';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminActivityService } from './activity/admin-activity.service';
import { AdminController } from './admin.controller';
import { AdminInviteService } from './admin-invite.service';
import { ROLE_GRANT_FORBIDDEN_MESSAGE } from './admin-role-grant';
import { AdminService } from './admin.service';
import { ClosedBetaInviteService } from './closed-beta-invite.service';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';
import { RolesGuard } from './roles.guard';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from './scope/admin-geo-scope';
import { AdminScopeService } from './scope/admin-scope.service';
import { AdminSessionService } from './session/admin-session.service';
import { MongoAdminAccountsAdapter } from './user-admin/admin-accounts.mongo.adapter';
import { UserAdminService } from './user-admin/user-admin-service';

/*
 * #5705 (founder decision, 7 Nov 2026): PATCH /admin/:id takes the role and
 * the countries the page read, as `expectedRole` and `expectedScope`. When
 * one is sent and the stored value differs (another admin changed it between
 * the page's read and this save), the save writes nothing and answers 409
 * with ADMIN_ROLE_CHANGED or ADMIN_SCOPE_CHANGED. Left out, the route
 * behaves as before, so the classic page and older tabs keep working. The
 * Super Admin floor, the grant ceiling, the country gate and the
 * last-Super-Admin rule are unchanged and run first.
 *
 * The real route table, the real global ValidationPipe, the real
 * SanitisedExceptionFilter and the real AdminService.update, over a stand-in
 * admin model whose stored row a test sets (the row the save's transaction
 * reads) and stand-in guards (who may reach the route is pinned in
 * admin-rbac-guards.spec.ts).
 */

const TARGET_ID = '64b0000000000000000000a1';
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const ACCESS_BY_ADMIN: Record<string, AdminGeoAccess> = {
  'hq-admin': HQ_ACCESS,
  'th-admin': TH_ONLY,
};
const ROLE_CHANGED = {
  statusCode: 409,
  code: 'ADMIN_ROLE_CHANGED',
  message: ADMIN_V2_ADMIN_ROLE_CHANGED_MESSAGE,
};
const SCOPE_CHANGED = {
  statusCode: 409,
  code: 'ADMIN_SCOPE_CHANGED',
  message: ADMIN_V2_ADMIN_SCOPE_CHANGED_MESSAGE,
};

/** A Mongoose query stand-in: chainable, and awaitable with or without exec. */
function query<T>(value: () => T) {
  const chain = {
    session: () => chain,
    select: () => chain,
    lean: () => chain,
    exec: async () => value(),
    then: <R>(resolve: (result: T) => R) =>
      Promise.resolve(value()).then(resolve),
  };
  return chain;
}

describe('PATCH /admin/:id: a save made from an older read is refused (#5705)', () => {
  let app: INestApplication;
  /** The admin row as the save's transaction reads it. */
  let stored: Record<string, unknown> | null;
  /** Super Admins on the roster, for the last-Super-Admin rule. */
  let superadmins: number;
  const findById = jest.fn(() => query(() => stored));
  const findOneAndUpdate = jest.fn(
    (_filter: unknown, update: { $set: Record<string, unknown> }) =>
      query(() => ({ ...stored, ...update.$set })),
  );
  const countDocuments = jest.fn(() => query(() => superadmins));
  const lockBump = jest.fn(async () => null);
  const session = {
    withTransaction: jest.fn(async (work: () => Promise<void>) => {
      await work();
    }),
    endSession: jest.fn(async () => undefined),
  };
  let recordedSessions: unknown[] = [];
  const appendRequired = jest.fn(
    async (_entry: unknown, tx: TransactionToken | null) => {
      recordedSessions.push(tx ? mongoSessionOf(tx) : null);
    },
  );
  const existsCustomRole = jest.fn(async () => false);
  // The real update method, over the stand-ins it reads.
  const connection = {
    startSession: jest.fn(async () => session),
    collection: jest.fn(() => ({ findOneAndUpdate: lockBump })),
  };
  const adminService = Object.assign(
    Object.create(AdminService.prototype) as AdminService,
    {
      // #6402 Part 19: the roster reads and writes go through the accounts
      // port and the transaction runner, over the same stand-ins.
      accounts: new MongoAdminAccountsAdapter(
        { findById, findOneAndUpdate, countDocuments } as never,
        connection as never,
      ),
      transactions: new MongoTransactionAdapter(connection as never),
      adminActivity: { appendRequiredInTx: appendRequired },
      adminRoles: { existsCustomRole },
    },
  );
  const scope = {
    resolveFromRequest: jest.fn(
      async (req: { user?: { sub?: string } }) =>
        ACCESS_BY_ADMIN[req.user?.sub ?? ''] ?? HQ_ACCESS,
    ),
  };

  beforeAll(async () => {
    // The admin named in the test header signs in with the role in the next header.
    const signedIn = {
      canActivate: (context: ExecutionContext) => {
        const req = context.switchToHttp().getRequest<{
          headers: Record<string, string | undefined>;
          user?: unknown;
        }>();
        req.user = {
          sub: req.headers['x-test-admin'],
          username: `${req.headers['x-test-admin']}@gogocash.co`,
          role: req.headers['x-test-role'] ?? 'superadmin',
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
    recordedSessions = [];
    superadmins = 2;
    stored = {
      _id: TARGET_ID,
      email: 'staff@gogocash.co',
      role: 'viewer',
      scope: { kind: 'country', countryCodes: ['TH'] },
    };
  });

  const patch = (
    body: Record<string, unknown>,
    admin = 'hq-admin',
    role = 'superadmin',
  ) =>
    request(app.getHttpServer())
      .patch(`/admin/${TARGET_ID}`)
      .set('x-test-admin', admin)
      .set('x-test-role', role)
      .send(body);

  const expectNothingWritten = () => {
    expect(findOneAndUpdate).not.toHaveBeenCalled();
    expect(appendRequired).not.toHaveBeenCalled();
  };

  it('given the contract > then the codes the API sends are the contract codes', () => {
    expect(ROLE_CHANGED.code).toBe(ADMIN_V2_ADMIN_ROLE_CHANGED_CODE);
    expect(SCOPE_CHANGED.code).toBe(ADMIN_V2_ADMIN_SCOPE_CHANGED_CODE);
  });

  describe('the role the page read', () => {
    // The race #5802's review found: the page read Support, another Super
    // Admin made them Viewer, and this save would grant Approver over it.
    it('given another admin changed the role after the page read it > then 409 ADMIN_ROLE_CHANGED, and nothing is written or recorded', async () => {
      const response = await patch({
        role: 'approver',
        expectedRole: 'support',
      });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject(ROLE_CHANGED);
      expectNothingWritten();
    });

    // Undo after another admin's change: Undo sends the role it set as the
    // one it expects, and puts the old role back only while that still holds.
    it('given an Undo whose role was changed again by another admin > then 409, and the old role is not put back', async () => {
      stored = { ...stored, role: 'superadmin' };

      const response = await patch({ role: 'viewer', expectedRole: 'support' });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject(ROLE_CHANGED);
      expectNothingWritten();
      expect(countDocuments).not.toHaveBeenCalled();
    });

    it('given the stored role is the one the page read > then the new role is saved and recorded', async () => {
      const response = await patch({
        role: 'approver',
        expectedRole: 'viewer',
      });

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ role: 'approver' });
      expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(findOneAndUpdate.mock.calls[0][1]).toEqual({
        $set: { role: 'approver' },
      });
      expect(appendRequired).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin_role.changed',
          metadata: expect.objectContaining({
            previous_role: 'viewer',
            role: 'approver',
          }),
        }),
        expect.anything(),
      );
      expect(recordedSessions).toEqual([session]);
    });

    it.each<[string, Record<string, unknown>]>([
      ['left out', {}],
      ['null', { expectedRole: null, expectedScope: null }],
    ])(
      'given the expected role and countries are %s > then the save behaves as before and writes the role',
      async (_label, extra) => {
        const response = await patch({ role: 'approver', ...extra });

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({ role: 'approver' });
        expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
        expect(appendRequired).toHaveBeenCalledTimes(1);
      },
    );

    it('given an admin with no stored role and an expected role of "" > then the role is saved', async () => {
      stored = { ...stored, role: undefined };

      const response = await patch({ role: 'support', expectedRole: '' });

      expect(response.status).toBe(200);
      expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('given an expected role of "" and a role stored since > then 409 ADMIN_ROLE_CHANGED', async () => {
      const response = await patch({ role: 'support', expectedRole: '' });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject(ROLE_CHANGED);
      expectNothingWritten();
    });

    // The role is compared as stored, with no aliasing: super_admin is not
    // superadmin. A false refusal only asks the admin to look again.
    it('given an expected role spelled as another alias of the stored one > then 409, never a silent match', async () => {
      stored = { ...stored, role: 'super_admin' };

      const response = await patch({
        role: 'support',
        expectedRole: 'superadmin',
      });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject(ROLE_CHANGED);
      expectNothingWritten();
    });

    it('given the role the save asks for is already stored, but not the one the page read > then 409, not a quiet success', async () => {
      stored = { ...stored, role: 'approver' };

      const response = await patch({
        role: 'approver',
        expectedRole: 'support',
      });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject(ROLE_CHANGED);
      expectNothingWritten();
    });
  });

  describe('the countries the page read', () => {
    it('given another admin changed the countries after the page read them > then 409 ADMIN_SCOPE_CHANGED, and nothing is written', async () => {
      const response = await patch({
        role: 'support',
        scope: { kind: 'country', countryCodes: ['TH', 'VN'] },
        expectedRole: 'viewer',
        expectedScope: { kind: 'country', countryCodes: ['TH', 'VN'] },
      });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject(SCOPE_CHANGED);
      expectNothingWritten();
    });

    // A role change resends the countries the page read. Without the check,
    // that resend would undo another admin's country change.
    it("given a role change that resends countries changed since > then 409, and the other admin's countries stay", async () => {
      stored = {
        ...stored,
        scope: { kind: 'country', countryCodes: ['TH', 'VN'] },
      };

      const response = await patch({
        role: 'support',
        scope: { kind: 'country', countryCodes: ['TH'] },
        expectedScope: { kind: 'country', countryCodes: ['TH'] },
      });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject(SCOPE_CHANGED);
      expectNothingWritten();
    });

    it('given the stored countries in another order and case > then they match, and the save goes ahead', async () => {
      stored = {
        ...stored,
        scope: { kind: 'country', countryCodes: ['TH', 'VN'] },
      };

      const response = await patch({
        role: 'support',
        expectedScope: { kind: 'country', countryCodes: ['vn', 'TH'] },
      });

      expect(response.status).toBe(200);
      expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('given an admin with no stored countries (head office) and an expected head office scope > then the save goes ahead', async () => {
      stored = { ...stored, scope: undefined };

      const response = await patch({
        role: 'support',
        expectedScope: { kind: 'hq' },
      });

      expect(response.status).toBe(200);
      expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    // Head office is compared by kind: a page that read "every country"
    // must not grant a role over countries assigned since.
    it('given the page read head office and the admin has countries now > then 409 ADMIN_SCOPE_CHANGED', async () => {
      const response = await patch({
        role: 'support',
        expectedScope: { kind: 'hq' },
      });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject(SCOPE_CHANGED);
      expectNothingWritten();
    });

    it('given a region scope read with other regions > then 409 ADMIN_SCOPE_CHANGED', async () => {
      stored = { ...stored, scope: { kind: 'region', regionIds: ['sea'] } };

      const response = await patch({
        role: 'support',
        expectedScope: { kind: 'region', regionIds: ['sea', 'eu'] },
      });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject(SCOPE_CHANGED);
      expectNothingWritten();
    });

    it('given both the role and the countries changed > then the role refusal answers first', async () => {
      const response = await patch({
        role: 'support',
        expectedRole: 'approver',
        expectedScope: { kind: 'hq' },
      });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject(ROLE_CHANGED);
      expectNothingWritten();
    });
  });

  describe('the rules that run first are unchanged', () => {
    // An admin outside the target's countries learns nothing about the role.
    it('given a Thailand Super Admin and an admin outside Thailand > then 403 out of scope, never the 409', async () => {
      stored = {
        ...stored,
        scope: { kind: 'country', countryCodes: ['VN'] },
      };

      const response = await patch(
        { role: 'support', expectedRole: 'approver' },
        'th-admin',
      );

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({
        statusCode: 403,
        message: ADMIN_GEO_OUT_OF_SCOPE,
      });
      expect(response.body.code).toBeUndefined();
      expectNothingWritten();
    });

    it('given an Admin-tier actor granting Super Admin with a matching expected role > then 403 before any read', async () => {
      const response = await patch(
        { role: 'superadmin', expectedRole: 'viewer' },
        'hq-admin',
        'approver',
      );

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({
        message: ROLE_GRANT_FORBIDDEN_MESSAGE,
      });
      expect(findById).not.toHaveBeenCalled();
      expectNothingWritten();
    });

    it('given the last Super Admin with a matching expected role > then the last-Super-Admin 409, which carries no code', async () => {
      stored = { ...stored, role: 'superadmin' };
      superadmins = 1;

      const response = await patch({
        role: 'support',
        expectedRole: 'superadmin',
      });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({
        message: 'At least one superadmin account must remain active.',
      });
      expect(response.body.code).toBeUndefined();
      expectNothingWritten();
    });

    it('given an admin id nobody holds > then 404, not the 409', async () => {
      stored = null;

      const response = await patch({ role: 'support', expectedRole: 'viewer' });

      expect(response.status).toBe(404);
      expect(response.body.code).toBeUndefined();
      expectNothingWritten();
    });
  });

  describe('the body checks', () => {
    it.each<[string, Record<string, unknown>]>([
      ['an expected role that is a number', { expectedRole: 7 }],
      ['an expected role that is a list', { expectedRole: ['viewer'] }],
      ['an expected role over 64 characters', { expectedRole: 'r'.repeat(65) }],
      [
        'expected countries of an unknown kind',
        { expectedScope: { kind: 'world' } },
      ],
      [
        'expected countries with an unknown key',
        { expectedScope: { kind: 'hq', note: 'x' } },
      ],
      [
        'expected countries whose codes are not text',
        { expectedScope: { kind: 'country', countryCodes: [7] } },
      ],
    ])(
      'given %s > then 400, and nothing is read or written',
      async (_label, extra) => {
        const response = await patch({ role: 'support', ...extra });

        expect(response.status).toBe(400);
        expect(findById).not.toHaveBeenCalled();
        expectNothingWritten();
      },
    );
  });
});
