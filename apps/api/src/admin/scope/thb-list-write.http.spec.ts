import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { SanitisedExceptionFilter } from '../../common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../common/validation-pipe.options';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { MembershipSummaryService } from '../membership/membership-summary.service';
import { MembershipController } from '../membership/membership.controller';
import { MembershipService } from '../membership/membership.service';
import { RolesGuard } from '../roles.guard';
import { SubscriptionsController } from '../subscriptions/subscriptions.controller';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { HQ_ACCESS, type AdminGeoAccess } from './admin-geo-scope';
import { AdminScopeService } from './admin-scope.service';

/*
 * #5287 (founder, 6 Nov 2026): the membership tiers and the subscription
 * plans store no market. Each is one THB list for every market, so it is
 * Thailand's: an admin whose markets include Thailand creates, edits and
 * deletes it (head office, a region that includes TH, a country team that
 * includes TH). Any other Super Admin gets 403 in the list's own words and
 * nothing is written. The tier list read stays open to every Super Admin.
 *
 * The real route table, the real global ValidationPipe and the real
 * SanitisedExceptionFilter, behind stand-in guards (who may reach the routes
 * is pinned in admin-rbac-guards.spec.ts and api-route-inventory.spec.ts).
 */

const ACCESS_BY_ADMIN: Record<string, AdminGeoAccess> = {
  'hq-admin': HQ_ACCESS,
  'sea-admin': {
    scope: { kind: 'region', regionIds: ['sea'] },
    countrySet: ['TH', 'VN'],
  },
  'th-admin': {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  },
  'vn-admin': {
    scope: { kind: 'country', countryCodes: ['VN'] },
    countrySet: ['VN'],
  },
  'mekong-admin': {
    scope: { kind: 'region', regionIds: ['mekong'] },
    countrySet: ['VN', 'LA'],
  },
};

const TIER_WORDS =
  'Only admins whose markets include Thailand can change the membership tiers.';
const PLAN_WORDS =
  'Only admins whose markets include Thailand can change the subscription plans.';
const ID = '65f0c0ffee1234567890abcd';

type Write = {
  label: string;
  method: 'post' | 'put' | 'delete';
  path: string;
  body?: Record<string, unknown>;
  words: string;
  call: () => jest.Mock;
};

describe('the THB lists: tier and plan writes follow the Thailand rule (#5287)', () => {
  let app: INestApplication;
  const membership = {
    createTier: jest.fn(async () => ({ name: 'Gold' })),
    updateTier: jest.fn(async () => ({ name: 'Gold' })),
    deleteTier: jest.fn(async () => ({ deleted: true })),
    getTiers: jest.fn(async () => [{ name: 'Gold' }]),
  };
  const subscriptions = {
    createPlan: jest.fn(async () => ({ name: 'Plus' })),
    updatePlan: jest.fn(async () => ({ name: 'Plus' })),
    deletePlan: jest.fn(async () => ({ deleted: true })),
  };
  const scope = {
    resolveFromRequest: jest.fn(
      async (req: { user?: { sub?: string } }) =>
        ACCESS_BY_ADMIN[req.user?.sub ?? ''],
    ),
  };

  const writes: Write[] = [
    {
      label: 'POST /admin/membership/tiers',
      method: 'post',
      path: '/admin/membership/tiers',
      body: { name: 'Gold', price: 99 },
      words: TIER_WORDS,
      call: () => membership.createTier,
    },
    {
      label: 'PUT /admin/membership/tiers/:id',
      method: 'put',
      path: `/admin/membership/tiers/${ID}`,
      body: { is_active: false },
      words: TIER_WORDS,
      call: () => membership.updateTier,
    },
    {
      label: 'DELETE /admin/membership/tiers/:id',
      method: 'delete',
      path: `/admin/membership/tiers/${ID}`,
      words: TIER_WORDS,
      call: () => membership.deleteTier,
    },
    {
      label: 'POST /admin/subscription/plans',
      method: 'post',
      path: '/admin/subscription/plans',
      body: {
        name: 'Plus',
        description: 'Every month',
        price: 99,
        billing_cycle: 'monthly',
      },
      words: PLAN_WORDS,
      call: () => subscriptions.createPlan,
    },
    {
      label: 'PUT /admin/subscription/plans/:id',
      method: 'put',
      path: `/admin/subscription/plans/${ID}`,
      body: { price: 129 },
      words: PLAN_WORDS,
      call: () => subscriptions.updatePlan,
    },
    {
      label: 'DELETE /admin/subscription/plans/:id',
      method: 'delete',
      path: `/admin/subscription/plans/${ID}`,
      words: PLAN_WORDS,
      call: () => subscriptions.deletePlan,
    },
  ];

  beforeAll(async () => {
    // The admin named in the test header signs in as a Super Admin.
    const signedIn = {
      canActivate: (context: ExecutionContext) => {
        const req = context.switchToHttp().getRequest<{
          headers: Record<string, string | undefined>;
          user?: unknown;
        }>();
        const admin = req.headers['x-test-admin'];
        req.user = {
          ...(admin ? { sub: admin } : {}),
          username: `${admin ?? 'nobody'}@gogocash.co`,
          role: 'superadmin',
        };
        return true;
      },
    };
    const passThrough = { canActivate: () => true };
    const moduleRef = await Test.createTestingModule({
      controllers: [MembershipController, SubscriptionsController],
      providers: [
        Reflector,
        { provide: MembershipService, useValue: membership },
        { provide: MembershipSummaryService, useValue: {} },
        { provide: SubscriptionsService, useValue: subscriptions },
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

  const send = (write: Write, admin?: string) => {
    let req = request(app.getHttpServer())[write.method](write.path);
    if (admin) req = req.set('x-test-admin', admin);
    return write.body ? req.send(write.body) : req;
  };

  describe.each(writes.map((write) => [write.label, write] as const))(
    '%s',
    (_label, write) => {
      it.each(['vn-admin', 'mekong-admin'])(
        'given a Super Admin whose markets leave out Thailand (%s) > then 403 in the list words, and nothing is written',
        async (admin) => {
          const response = await send(write, admin);

          expect(response.status).toBe(403);
          expect(response.body).toMatchObject({
            statusCode: 403,
            message: write.words,
          });
          expect(write.call()).not.toHaveBeenCalled();
        },
      );

      it.each(['hq-admin', 'sea-admin', 'th-admin'])(
        'given a Super Admin whose markets include Thailand (%s) > then the write goes through',
        async (admin) => {
          const response = await send(write, admin);

          expect(response.status).toBeLessThan(300);
          expect(write.call()).toHaveBeenCalledTimes(1);
        },
      );

      it('given a session with no admin identity > then 401 before any scope read', async () => {
        const response = await send(write);

        expect(response.status).toBe(401);
        expect(scope.resolveFromRequest).not.toHaveBeenCalled();
        expect(write.call()).not.toHaveBeenCalled();
      });
    },
  );

  it('given a Vietnam team > then the tier list still reads, with no scope read', async () => {
    const response = await request(app.getHttpServer())
      .get('/admin/membership/tiers')
      .set('x-test-admin', 'vn-admin');

    expect(response.status).toBe(200);
    expect(response.body).toEqual([{ name: 'Gold' }]);
    expect(scope.resolveFromRequest).not.toHaveBeenCalled();
  });
});
