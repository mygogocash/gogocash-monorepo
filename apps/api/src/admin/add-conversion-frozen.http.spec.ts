import 'reflect-metadata';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AdminInviteService } from './admin-invite.service';
import { ClosedBetaInviteService } from './closed-beta-invite.service';
import { AdminActivityService } from './activity/admin-activity.service';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';
import { RolesGuard } from './roles.guard';
import { ROLES_KEY } from './roles.decorator';
import { AdminScopeService } from './scope/admin-scope.service';
import { AdminSessionService } from './session/admin-session.service';
import { UserAdminService } from './user-admin/user-admin-service';

/**
 * #3114 S1 (owner decision 2 Oct 2026, epic #3127): orders come only from
 * partner records, so admin "Add conversion" is frozen as a way to create one.
 *
 * The REAL route table, the REAL global ValidationPipe and the REAL
 * SanitisedExceptionFilter, behind stand-in admin guards. This pins the wire
 * contract a client sees: a stable 410 with a code the filter lets through,
 * whatever body is sent, no call into the write that used to create the row,
 * and one admin activity row per refused attempt.
 */
const VALID_BODY = {
  offer_id: 1001,
  user: '64b000000000000000000001',
  sale_amount: 500,
  payout: 25,
  currency: 'THB',
  order_id: 'ORDER-3114',
  remark: 'offline sale',
};

describe('POST /admin/add-conversion is frozen (#3114)', () => {
  let app: INestApplication;
  const addManualConversion = jest.fn();
  const resolveFromRequest = jest.fn();
  const appendActivity = jest.fn();
  let errorLog: jest.SpyInstance;

  beforeAll(async () => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const allow = {
      canActivate: (context: {
        switchToHttp: () => { getRequest: () => { user?: unknown } };
      }) => {
        context.switchToHttp().getRequest().user = {
          sub: 'admin-root',
          email: 'root@gogocash.co',
          role: 'superadmin',
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminController],
      providers: [
        Reflector,
        { provide: AdminService, useValue: { addManualConversion } },
        { provide: UserAdminService, useValue: {} },
        { provide: AdminInviteService, useValue: {} },
        { provide: ClosedBetaInviteService, useValue: {} },
        { provide: AdminSessionService, useValue: {} },
        { provide: AdminScopeService, useValue: { resolveFromRequest } },
        { provide: AdminMyCashbackClaimService, useValue: {} },
        { provide: AdminActivityService, useValue: { append: appendActivity } },
      ],
    })
      // Who may reach the route is pinned below from the decorator metadata;
      // the guards are stood in so the request reaches the handler and the
      // global pipe and filter under test.
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .overrideGuard(RateLimitGuard)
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

  beforeEach(() => {
    addManualConversion.mockReset();
    resolveFromRequest.mockReset();
    appendActivity.mockReset();
    addManualConversion.mockResolvedValue({
      provider_conversion_id: 'admin-order:abc',
      conversion_id: -1,
      conversion_status: 'pending',
      offer_name: 'Banana IT TH - CPS',
    });
    resolveFromRequest.mockResolvedValue({
      scope: { kind: 'hq' },
      countrySet: 'all',
    });
    appendActivity.mockResolvedValue(undefined);
  });

  it('refuses a complete, valid body with 410 ADD_CONVERSION_FROZEN and creates nothing', async () => {
    const response = await request(app.getHttpServer())
      .post('/admin/add-conversion')
      .send(VALID_BODY)
      .expect(410);

    expect(response.body).toEqual(
      expect.objectContaining({
        statusCode: 410,
        code: 'ADD_CONVERSION_FROZEN',
      }),
    );
    expect(addManualConversion).not.toHaveBeenCalled();
  });

  it('says why in words an operator can act on', async () => {
    const response = await request(app.getHttpServer())
      .post('/admin/add-conversion')
      .send(VALID_BODY)
      .expect(410);

    expect(response.body.message).toMatch(/partner records/i);
    expect(response.body.message).toMatch(/Create Reward/);
  });

  it('gives the same refusal for an empty or malformed body, not a validation error', async () => {
    // The refusal must not depend on the old form's shape: a stale client, a
    // script, or a body the DTO would have rejected all get the same answer.
    for (const body of [{}, { order_id: '   ' }, { payout: 'lots' }]) {
      const response = await request(app.getHttpServer())
        .post('/admin/add-conversion')
        .send(body)
        .expect(410);
      expect(response.body.code).toBe('ADD_CONVERSION_FROZEN');
    }
    expect(addManualConversion).not.toHaveBeenCalled();
  });

  it('writes one admin activity row per refused attempt, naming the admin and nothing from the body', async () => {
    await request(app.getHttpServer())
      .post('/admin/add-conversion')
      .send(VALID_BODY)
      .expect(410);

    expect(appendActivity).toHaveBeenCalledTimes(1);
    const [row] = appendActivity.mock.calls[0] as [Record<string, unknown>];
    expect(row).toEqual({
      actor_type: 'admin',
      actor_id: 'admin-root',
      actor_label: 'root@gogocash.co',
      action: 'conversion.create_refused',
      entity_type: 'conversion',
      summary: expect.stringMatching(/Nothing was created/),
      metadata: {
        refusal: 'ADD_CONVERSION_FROZEN',
        route: 'POST /admin/add-conversion',
      },
    });
    // The body is untrusted and may name a member; none of it is stored.
    const stored = JSON.stringify(row);
    expect(stored).not.toContain(VALID_BODY.user);
    expect(stored).not.toContain(VALID_BODY.order_id);
  });

  it('still creates nothing when the audit write fails, and does not answer success', async () => {
    appendActivity.mockRejectedValueOnce(new Error('activity store down'));

    const response = await request(app.getHttpServer())
      .post('/admin/add-conversion')
      .send(VALID_BODY);

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(addManualConversion).not.toHaveBeenCalled();
  });

  it('stays behind the superadmin gate, so the freeze opens nothing to other roles', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminController.prototype.addConversion),
    ).toEqual(['superadmin']);
  });
});

/**
 * The freeze holds only while nothing else reaches the write. The service
 * method is kept so unfreezing is a revert, which makes it one import away
 * from a new caller; this sweep makes adding one a visible decision.
 */
describe('addManualConversion has no caller outside its own tests (#3114)', () => {
  function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(full);
      return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')
        ? [full]
        : [];
    });
  }

  it('is called by no non-test source file', () => {
    const callers = sourceFiles(join(__dirname, '..')).filter((file) =>
      /\.addManualConversion\s*\(/.test(readFileSync(file, 'utf8')),
    );
    expect(callers).toEqual([]);
  });
});
