import 'reflect-metadata';
import type { Provider, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AdminProductAccessController } from 'src/product-access/admin-product-access.controller';
import { ProductAccessModule } from 'src/product-access/product-access.module';
import { ProductAccessService } from 'src/product-access/product-access.service';
import { UserController } from 'src/user/user.controller';

import { AdminActivityModule } from './activity/admin-activity.module';
import { AdminActivityService } from './activity/admin-activity.service';
import { CreditScoresController } from './credit-scores/credit-scores.controller';
import { CreditScoresService } from './credit-scores/credit-scores.service';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { ReferralsController } from './referrals/referrals.controller';
import { ReferralsService } from './referrals/referrals.service';
import { ROLES_KEY } from './roles.decorator';
import { RolesGuard } from './roles.guard';
import { WalletsController } from './wallets/wallets.controller';
import { WalletsService } from './wallets/wallets.service';

/*
 * #4703: four more lists that show members' contact details to the viewer
 * tier take GET /user's protections: its rate limit (RateLimitGuard on the
 * handler, after the unchanged class guards) and one admin access-log entry
 * per read, holding counts and member ids, never the search, an email or a
 * phone. If the entry cannot be written, the read fails.
 */

const GUARDS_METADATA = '__guards__';
const GET_USER_BUDGET = { windowMs: 60_000, max: 60 };
const MEMBER_A = '65f0000000000000000000a1';
const MEMBER_B = '65f0000000000000000000b2';
const INVITER = '65f0000000000000000000c3';
const ADMIN_REQ = {
  user: { sub: 'admin-1', email: 'ops@gogocash.co', role: 'viewer' },
};

type Routed = { prototype: object };
const handlerOf = (controller: Routed, method: string) =>
  (controller.prototype as Record<string, object>)[method];

const LISTS: Array<[string, Routed, string]> = [
  ['GET /admin/credit-scores', CreditScoresController, 'findAll'],
  ['GET /admin/wallets', WalletsController, 'findAll'],
  ['GET /admin/referrals', ReferralsController, 'findAll'],
  [
    'GET /admin/product-access/:product/grants',
    AdminProductAccessController,
    'grants',
  ],
];

const CREDIT_PAGE = {
  data: [
    {
      _id: MEMBER_A,
      email: 'ann@example.com',
      username: 'ann',
      credit_score: 710,
      credit_tier: 'gold',
    },
    {
      _id: MEMBER_B,
      email: 'bob@example.com',
      username: 'bob',
      credit_score: 650,
      credit_tier: 'silver',
    },
  ],
  meta: { total: 41, page: 2, limit: 20, totalPages: 3 },
};
const WALLET_PAGE = {
  data: [
    {
      _id: MEMBER_A,
      email: 'ann@example.com',
      username: 'ann',
      country: 'TH',
      wallet_frozen: false,
    },
  ],
  meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
};
const REFERRAL_PAGE = {
  data: [
    {
      _id: MEMBER_A,
      email: 'ann@example.com',
      username: 'ann',
      referred_by: INVITER,
      referrer_email: 'ivy@example.com',
      referrer_username: 'ivy',
    },
    {
      _id: MEMBER_B,
      email: 'bob@example.com',
      username: 'bob',
      referred_by: INVITER,
      referrer_email: 'ivy@example.com',
      referrer_username: 'ivy',
    },
  ],
  meta: { total: 2, page: 1, limit: 20, totalPages: 1, max_conversions: 10 },
};
const GRANTS = {
  grants: [
    {
      user_id: MEMBER_A,
      email: 'ann@example.com',
      phone: '+66812345678',
      granted_by: 'admin-9',
      granted_at: null,
    },
  ],
};

let appendRead: jest.Mock;

beforeEach(() => {
  appendRead = jest.fn().mockResolvedValue(undefined);
});

const allow = { canActivate: () => true };

async function controllerWith<T>(
  controller: Type<T>,
  providers: Provider[],
): Promise<T> {
  const moduleRef = await Test.createTestingModule({
    controllers: [controller],
    providers: [
      ...providers,
      { provide: AdminActivityService, useValue: { appendRead } },
    ],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(allow)
    .overrideGuard(RolesGuard)
    .useValue(allow)
    .compile();
  return moduleRef.get(controller);
}

async function readCreditScores() {
  const service = { findAll: jest.fn().mockResolvedValue(CREDIT_PAGE) };
  const controller = await controllerWith(CreditScoresController, [
    { provide: CreditScoresService, useValue: service },
  ]);
  const result = await controller.findAll(
    { search: 'ann@example.com', page: '2' } as never,
    ADMIN_REQ as never,
  );
  return { service, result };
}

async function readWallets() {
  const service = { findAll: jest.fn().mockResolvedValue(WALLET_PAGE) };
  const controller = await controllerWith(WalletsController, [
    { provide: WalletsService, useValue: service },
  ]);
  const result = await controller.findAll(
    { search: 'ann' } as never,
    ADMIN_REQ as never,
  );
  return { service, result };
}

async function readReferrals() {
  const service = { findAll: jest.fn().mockResolvedValue(REFERRAL_PAGE) };
  const controller = await controllerWith(ReferralsController, [
    { provide: ReferralsService, useValue: service },
  ]);
  const result = await controller.findAll({} as never, ADMIN_REQ as never);
  return { service, result };
}

async function readGrants() {
  const service = { listGrants: jest.fn().mockResolvedValue(GRANTS) };
  const controller = await controllerWith(AdminProductAccessController, [
    { provide: ProductAccessService, useValue: service },
  ]);
  const result = await controller.grants(
    'spend',
    ADMIN_REQ as never,
    '0812345678',
  );
  return { service, result };
}

describe('#4703 viewer member lists carry the GET /user rate limit', () => {
  it('GET /user is the budget the lists copy (PIN)', () => {
    const handler = handlerOf(UserController, 'findAll');
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      AuthAdminGuard,
      RolesGuard,
      RateLimitGuard,
    ]);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual(
      GET_USER_BUDGET,
    );
  });

  it.each(LISTS)(
    '%s runs RateLimitGuard after the class guards, at the GET /user budget',
    (_label, controller, method) => {
      const handler = handlerOf(controller, method);
      expect(handler).toBeDefined();
      expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toEqual([
        AuthAdminGuard,
        RolesGuard,
      ]);
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
        RateLimitGuard,
      ]);
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual(
        GET_USER_BUDGET,
      );
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    },
  );
});

describe('#4703 viewer member lists write one access-log entry per read', () => {
  it('GET /admin/credit-scores writes credit_score.list_viewed: counts, page and members, never the search', async () => {
    const { service, result } = await readCreditScores();

    expect(result).toBe(CREDIT_PAGE);
    expect(service.findAll).toHaveBeenCalledTimes(1);
    expect(appendRead).toHaveBeenCalledTimes(1);
    expect(appendRead).toHaveBeenCalledWith({
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.co',
      action: 'credit_score.list_viewed',
      entity_type: 'credit_score',
      summary: 'Viewed credit score list',
      metadata: {
        result_count: 41,
        page: 2,
        limit: 20,
        query_kind: 'email',
        query_len: 15,
        subject_ids: [MEMBER_A, MEMBER_B],
      },
    });
    expect(JSON.stringify(appendRead.mock.calls)).not.toContain('example.com');
  });

  it('GET /admin/wallets writes wallet.list_viewed: counts, page and members, never the search', async () => {
    const { service, result } = await readWallets();

    expect(result).toBe(WALLET_PAGE);
    expect(service.findAll).toHaveBeenCalledTimes(1);
    expect(appendRead).toHaveBeenCalledTimes(1);
    expect(appendRead).toHaveBeenCalledWith({
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.co',
      action: 'wallet.list_viewed',
      entity_type: 'wallet',
      summary: 'Viewed wallet list',
      metadata: {
        result_count: 1,
        page: 1,
        limit: 20,
        query_kind: 'text',
        query_len: 3,
        subject_ids: [MEMBER_A],
      },
    });
    expect(JSON.stringify(appendRead.mock.calls)).not.toContain('example.com');
  });

  it('GET /admin/referrals writes referral.list_viewed: the members on the page, then the inviters it shows', async () => {
    const { service, result } = await readReferrals();

    expect(result).toBe(REFERRAL_PAGE);
    expect(service.findAll).toHaveBeenCalledTimes(1);
    expect(appendRead).toHaveBeenCalledTimes(1);
    expect(appendRead).toHaveBeenCalledWith({
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.co',
      action: 'referral.list_viewed',
      entity_type: 'referral',
      summary: 'Viewed referral list',
      metadata: {
        result_count: 2,
        page: 1,
        limit: 20,
        query_kind: 'empty',
        query_len: 0,
        subject_ids: [MEMBER_A, MEMBER_B, INVITER],
      },
    });
    expect(JSON.stringify(appendRead.mock.calls)).not.toContain('example.com');
  });

  it('GET /admin/product-access/:product/grants writes product_access.grant_list_viewed: the count and members, never the search or a phone', async () => {
    const { service, result } = await readGrants();

    expect(result).toBe(GRANTS);
    expect(appendRead).toHaveBeenCalledTimes(1);
    expect(service.listGrants).toHaveBeenCalledWith('spend', '0812345678');
    expect(appendRead).toHaveBeenCalledWith({
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.co',
      action: 'product_access.grant_list_viewed',
      entity_type: 'product_access',
      summary: 'Viewed product access grants',
      metadata: {
        result_count: 1,
        query_kind: 'phone',
        query_len: 10,
        subject_ids: [MEMBER_A],
      },
    });
    const logged = JSON.stringify(appendRead.mock.calls);
    expect(logged).not.toContain('0812345678');
    expect(logged).not.toContain('+66812345678');
    expect(logged).not.toContain('example.com');
  });

  it.each([
    ['GET /admin/credit-scores', readCreditScores],
    ['GET /admin/wallets', readWallets],
    ['GET /admin/referrals', readReferrals],
    ['GET /admin/product-access/:product/grants', readGrants],
  ] as Array<[string, () => Promise<unknown>]>)(
    '%s fails when its access-log entry cannot be written',
    async (_label, read) => {
      appendRead.mockRejectedValueOnce(new Error('mongo down'));
      await expect(read()).rejects.toThrow('mongo down');
    },
  );

  it('ProductAccessModule imports AdminActivityModule, so the grants list can write its entry', () => {
    expect(Reflect.getMetadata('imports', ProductAccessModule)).toContain(
      AdminActivityModule,
    );
  });
});
