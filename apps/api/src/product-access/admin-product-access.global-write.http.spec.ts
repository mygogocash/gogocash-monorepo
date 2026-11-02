import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import { SanitisedExceptionFilter } from '../common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../common/validation-pipe.options';
import { AdminProductAccessController } from './admin-product-access.controller';
import { ProductAccessSummaryService } from './product-access-summary.service';
import { ProductAccessService } from './product-access.service';

/*
 * #5301: PATCH /admin/product-access/:product (page 29) sets GoGoSpend or
 * GoGoCompare to Everyone or Off for every country. A country-scoped Super
 * Admin is refused with 403 and an allowlisted code, and nothing is stored.
 * Head office and a region lead still switch it. The list read is
 * unchanged.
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

const LIST = {
  products: [
    { product: 'spend', mode: 'everyone' },
    { product: 'compare', mode: 'off' },
  ],
};

describe('PATCH /admin/product-access/:product refuses a country team (#5301)', () => {
  let app: INestApplication;
  const productAccess = {
    getAdminView: jest.fn(async (..._args: unknown[]) => LIST),
    setMode: jest.fn(async (product: string, mode: string) => ({
      product,
      mode,
    })),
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
      controllers: [AdminProductAccessController],
      providers: [
        Reflector,
        { provide: ProductAccessService, useValue: productAccess },
        { provide: ProductAccessSummaryService, useValue: {} },
        { provide: AdminActivityService, useValue: { appendRead: jest.fn() } },
        { provide: AdminScopeService, useValue: scope },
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

  beforeEach(() => jest.clearAllMocks());

  const patch = (admin: string, product: string, mode: string) =>
    request(app.getHttpServer())
      .patch(`/admin/product-access/${product}`)
      .set('x-test-admin', admin)
      .send({ mode });

  it.each<[string, string, string]>([
    ['hq-admin', 'spend', 'everyone'],
    ['hq-admin', 'compare', 'off'],
    ['sea-admin', 'spend', 'off'],
    ['sea-admin', 'compare', 'everyone'],
  ])(
    'given a worldwide Super Admin (%s) > then %s is set to %s',
    async (admin, product, mode) => {
      const response = await patch(admin, product, mode);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ product, mode });
      expect(productAccess.setMode).toHaveBeenCalledWith(
        product,
        mode,
        expect.objectContaining({ id: admin }),
      );
    },
  );

  it.each<[string, string]>([
    ['spend', 'everyone'],
    ['spend', 'off'],
    ['compare', 'everyone'],
    ['compare', 'off'],
  ])(
    'given a Thailand-scoped Super Admin > then %s to %s is 403 with the allowlisted code, and nothing is stored',
    async (product, mode) => {
      const response = await patch('th-admin', product, mode);

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({
        statusCode: 403,
        code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
        message:
          'This setting applies to every country, so a country team cannot change it. Nothing was saved.',
      });
      expect(productAccess.setMode).not.toHaveBeenCalled();
    },
  );

  it('given a Thailand-scoped Super Admin > then the product list still reads', async () => {
    const response = await request(app.getHttpServer())
      .get('/admin/product-access')
      .set('x-test-admin', 'th-admin');

    expect(response.status).toBe(200);
    expect(response.body).toEqual(LIST);
    // #5302: the list reads in the admin's own countries.
    expect(productAccess.getAdminView.mock.calls).toEqual([[TH_ONLY]]);
  });

  it('given a session with no admin identity > then 401 before any scope read', async () => {
    const response = await patch('', 'spend', 'off');

    expect(response.status).toBe(401);
    expect(scope.resolveFromRequest).not.toHaveBeenCalled();
    expect(productAccess.setMode).not.toHaveBeenCalled();
  });
});
