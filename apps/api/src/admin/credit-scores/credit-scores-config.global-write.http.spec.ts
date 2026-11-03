import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminActivityService } from '../activity/admin-activity.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { CreditScoresController } from './credit-scores.controller';
import { CreditScoresService } from './credit-scores.service';

/*
 * #5301 / #5326: PUT /admin/credit-scores/config (page 25, the weights and
 * tiers) changes the scoring for every country, so it is head office's
 * (founder decision, 2 Nov 2026). A region lead and a country-scoped Super
 * Admin are refused with 403 and an allowlisted code, and nothing is stored.
 * Head office still saves. The read is unchanged.
 *
 * The real route table, the real global ValidationPipe and the real
 * SanitisedExceptionFilter, behind stand-in guards (who may reach the route
 * is pinned in admin-rbac-guards.spec.ts).
 */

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

const CONFIG = {
  max_score: 1000,
  weights: { conversion_count: 30 },
};

describe('PUT /admin/credit-scores/config is head office only (#5301, #5326)', () => {
  let app: INestApplication;
  const service = {
    getConfig: jest.fn(async () => ({ max_score: 1000 })),
    updateConfig: jest.fn(async () => ({ saved: true })),
  };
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
      controllers: [CreditScoresController],
      providers: [
        Reflector,
        { provide: CreditScoresService, useValue: service },
        { provide: AdminActivityService, useValue: { appendRead: jest.fn() } },
        { provide: AdminScopeService, useValue: scope },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(signedIn)
      .overrideGuard(RolesGuard)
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

  beforeEach(() => jest.clearAllMocks());

  const put = (admin: string, body: Record<string, unknown> = CONFIG) =>
    request(app.getHttpServer())
      .put('/admin/credit-scores/config')
      .set('x-test-admin', admin)
      .send(body);

  it('given a head-office Super Admin > then the set-up is saved', async () => {
    const response = await put('hq-admin');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ saved: true });
    expect(service.updateConfig).toHaveBeenCalledTimes(1);
    expect(service.updateConfig).toHaveBeenCalledWith(
      expect.objectContaining(CONFIG),
      expect.objectContaining({ id: 'hq-admin' }),
    );
  });

  it.each<[string, string, Record<string, unknown>]>([
    ['a region lead (sea-admin)', 'sea-admin', CONFIG],
    [
      'a Thailand-scoped Super Admin (th-admin)',
      'th-admin',
      {
        tiers: [
          { name: 'Gold', min_score: 0, max_score: 1000, color: '#F5B400' },
        ],
      },
    ],
  ])(
    'given %s > then 403 with the allowlisted code, and nothing is stored',
    async (_label, admin, body) => {
      const response = await put(admin, body);

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({
        statusCode: 403,
        code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
        message:
          'This setting applies to every country, so only head office can change it. Nothing was saved.',
      });
      expect(service.updateConfig).not.toHaveBeenCalled();
    },
  );

  it.each(['sea-admin', 'th-admin'])(
    'given a Super Admin who is not head office (%s) > then the set-up still reads',
    async (admin) => {
      const response = await request(app.getHttpServer())
        .get('/admin/credit-scores/config')
        .set('x-test-admin', admin);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ max_score: 1000 });
      expect(service.getConfig).toHaveBeenCalledTimes(1);
    },
  );

  it('given a session with no admin identity > then 401 before any scope read', async () => {
    const response = await put('');

    expect(response.status).toBe(401);
    expect(scope.resolveFromRequest).not.toHaveBeenCalled();
    expect(service.updateConfig).not.toHaveBeenCalled();
  });
});
