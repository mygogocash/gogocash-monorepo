import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import {
  ADMIN_V2_POINT_GRANT_SCHEDULE_OFF_CODE,
  ADMIN_V2_POINT_GRANT_SCHEDULE_OFF_MESSAGE,
} from '@gogocash/contracts';

import { MONEY_APPROVAL_KEY } from 'src/admin/money-approval';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  ADMIN_GEO_MINTING_HQ_ONLY,
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { AdminPointGrantController } from './admin-point-grant.controller';
import { AdminPointGrantScheduleGuard } from './admin-point-grant-schedule.guard';
import { PointController } from './point.controller';

/*
 * #4970 S2: Give later and approval routes exist behind the switch. While it
 * is off (unset, 0, true, any spelling but the literal 1) both answer 503
 * POINT_GRANT_SCHEDULE_DISABLED with the contract words, before the body is
 * read, and the handler never runs. Head office is still checked first, so a
 * region lead gets the same 403 as on every other minting route.
 * Give now (POST /point/admin-create-point) does not read the switch.
 */

const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const ACCESS_BY_ADMIN: Record<string, AdminGeoAccess> = {
  'hq-admin': HQ_ACCESS,
  'th-admin': TH_ONLY,
};

const SWITCH = 'ADMIN_POINT_GRANT_SCHEDULE_ENABLED';

describe('Give later and approve routes (#4970 S2)', () => {
  let app: INestApplication;
  const saved = process.env[SWITCH];
  const scope = {
    resolveFromRequest: jest.fn(
      async (req: { user?: { sub?: string } }) =>
        ACCESS_BY_ADMIN[req.user?.sub ?? ''] ?? HQ_ACCESS,
    ),
  };

  beforeAll(async () => {
    const signedIn = {
      canActivate: (context: ExecutionContext) => {
        const req = context.switchToHttp().getRequest<{
          headers: Record<string, string | undefined>;
          user?: unknown;
        }>();
        req.user = {
          sub: req.headers['x-test-admin'] ?? 'hq-admin',
          role: 'superadmin',
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminPointGrantController],
      providers: [{ provide: AdminScopeService, useValue: scope }],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(signedIn)
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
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
    delete process.env[SWITCH];
  });

  afterEach(() => {
    if (saved === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = saved;
    jest.restoreAllMocks();
  });

  const create = (admin = 'hq-admin', body: unknown = { nonsense: true }) =>
    request(app.getHttpServer())
      .post('/point/admin-point-grants')
      .set('x-test-admin', admin)
      .send(body as object);
  const approve = (admin = 'hq-admin') =>
    request(app.getHttpServer())
      .post('/point/admin-point-grants/65f000000000000000000001/approve')
      .set('x-test-admin', admin)
      .send({});

  const OFF_BODY = {
    statusCode: 503,
    code: ADMIN_V2_POINT_GRANT_SCHEDULE_OFF_CODE,
    message: ADMIN_V2_POINT_GRANT_SCHEDULE_OFF_MESSAGE,
  };

  describe.each([
    ['unset', undefined],
    ['0', '0'],
    ['true', 'true'],
    [' 1', ' 1'],
    ['1 ', '1 '],
  ])('switch %s', (_label, value) => {
    beforeEach(() => {
      if (value === undefined) delete process.env[SWITCH];
      else process.env[SWITCH] = value;
    });

    it('create answers 503 with the contract words, before the body is checked, and the handler never runs', async () => {
      const handler = jest.spyOn(AdminPointGrantController.prototype, 'create');

      const response = await create();

      expect(response.status).toBe(503);
      expect(response.body).toMatchObject(OFF_BODY);
      expect(handler).not.toHaveBeenCalled();
    });

    it('approve answers 503 with the contract words and the handler never runs', async () => {
      const handler = jest.spyOn(
        AdminPointGrantController.prototype,
        'approve',
      );

      const response = await approve();

      expect(response.status).toBe(503);
      expect(response.body).toMatchObject(OFF_BODY);
      expect(handler).not.toHaveBeenCalled();
    });
  });

  it('checks head office before the switch: a country-scoped admin gets 403, not 503', async () => {
    const created = await create('th-admin');
    const approved = await approve('th-admin');

    expect(created.status).toBe(403);
    expect(created.body.message).toBe(ADMIN_GEO_MINTING_HQ_ONLY);
    expect(approved.status).toBe(403);
    expect(approved.body.message).toBe(ADMIN_GEO_MINTING_HQ_ONLY);
  });

  it('refuses when the scope service is not wired, before the switch', async () => {
    const guard = new AdminPointGrantScheduleGuard(undefined);
    const context = {
      switchToHttp: () => ({ getRequest: () => ({}) }),
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('S2 has no grant path: with the literal 1 the routes still do not give anything (501)', async () => {
    process.env[SWITCH] = '1';

    const created = await create('hq-admin', {});
    const approved = await approve();

    expect(created.status).toBe(501);
    expect(approved.status).toBe(501);
    expect(created.body.code).not.toBe(ADMIN_V2_POINT_GRANT_SCHEDULE_OFF_CODE);
  });

  describe('route pins', () => {
    it('create and approve run the admin guards, then HQ and the switch, at superadmin with money approval', () => {
      for (const method of [
        AdminPointGrantController.prototype.create,
        AdminPointGrantController.prototype.approve,
      ]) {
        expect(Reflect.getMetadata(GUARDS_METADATA, method)).toEqual([
          AuthAdminGuard,
          RolesGuard,
          AdminPointGrantScheduleGuard,
        ]);
        expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual(['superadmin']);
        expect(Reflect.getMetadata(MONEY_APPROVAL_KEY, method)).toBe('route');
      }
    });

    it('Give now does not read the switch', () => {
      const guards = (Reflect.getMetadata(
        GUARDS_METADATA,
        PointController.prototype.adminCreatePoint,
      ) ?? []) as unknown[];

      expect(guards).not.toContain(AdminPointGrantScheduleGuard);
    });
  });
});
