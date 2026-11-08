import 'reflect-metadata';
import type { Provider, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { AdminProductAccessController } from 'src/product-access/admin-product-access.controller';
import { ProductAccessModule } from 'src/product-access/product-access.module';
import { ProductAccessSummaryService } from 'src/product-access/product-access-summary.service';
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
import { HQ_ACCESS } from './scope/admin-geo-scope';
import { AdminScopeService } from './scope/admin-scope.service';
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

/** 24-hex member ids, distinct per index, so a cap shows as a short list. */
const memberId = (i: number) => String(i + 1).padStart(24, '0');
const inviterId = (i: number) => String(i + 1).padStart(24, 'c');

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

type ReadOptions = { page?: unknown; fail?: Error; product?: string };

/** A service mock that resolves `value`, or rejects with `fail` when given. */
function replyWith(value: unknown, fail?: Error) {
  return fail
    ? jest.fn().mockRejectedValue(fail)
    : jest.fn().mockResolvedValue(value);
}

async function readCreditScores({
  page = CREDIT_PAGE,
  fail,
}: ReadOptions = {}) {
  const service = { findAll: replyWith(page, fail) };
  const controller = await controllerWith(CreditScoresController, [
    { provide: CreditScoresService, useValue: service },
    // #5862 L-a: without the scope service the list is refused; this admin is head office.
    {
      provide: AdminScopeService,
      useValue: { resolveFromRequest: jest.fn(async () => HQ_ACCESS) },
    },
  ]);
  const result = await controller.findAll(
    { search: 'ann@example.com', page: '2' } as never,
    ADMIN_REQ as never,
  );
  return { service, result };
}

async function readWallets({ page = WALLET_PAGE, fail }: ReadOptions = {}) {
  const service = { findAll: replyWith(page, fail) };
  const controller = await controllerWith(WalletsController, [
    { provide: WalletsService, useValue: service },
    // #5862 R-L7: without the scope service the list is refused; this admin
    // is head office.
    {
      provide: AdminScopeService,
      useValue: { resolveFromRequest: jest.fn(async () => HQ_ACCESS) },
    },
  ]);
  const result = await controller.findAll(
    { search: 'ann' } as never,
    ADMIN_REQ as never,
  );
  return { service, result };
}

async function readReferrals({ page = REFERRAL_PAGE, fail }: ReadOptions = {}) {
  const service = { findAll: replyWith(page, fail) };
  const controller = await controllerWith(ReferralsController, [
    { provide: ReferralsService, useValue: service },
    // #5291: without the scope service the list is refused; this admin is head office.
    {
      provide: AdminScopeService,
      useValue: { resolveFromRequest: jest.fn(async () => HQ_ACCESS) },
    },
  ]);
  const result = await controller.findAll({} as never, ADMIN_REQ as never);
  return { service, result };
}

async function readGrants({
  page = GRANTS,
  product = 'spend',
  fail,
}: ReadOptions = {}) {
  const service = { listGrants: replyWith(page, fail) };
  const controller = await controllerWith(AdminProductAccessController, [
    { provide: ProductAccessService, useValue: service },
    // #4361: the controller also serves the reach (GET summary).
    { provide: ProductAccessSummaryService, useValue: { summary: jest.fn() } },
    // #5302: the list follows the admin's countries; this admin is head office.
    {
      provide: AdminScopeService,
      useValue: { resolveFromRequest: jest.fn(async () => HQ_ACCESS) },
    },
  ]);
  const result = await controller.grants(
    product,
    ADMIN_REQ as never,
    '0812345678',
  );
  return { service, result };
}

describe('#4703 viewer member lists carry the GET /user rate limit', () => {
  // GET /user is also a WebMCP tool, so it spends the browser agent's budget
  // before the limit (#5706 L1); the lists below copy only the limit.
  it('GET /user is the budget the lists copy (PIN)', () => {
    const handler = handlerOf(UserController, 'findAll');
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      AuthAdminGuard,
      RolesGuard,
      WebMcpBudgetGuard,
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
    expect(service.listGrants).toHaveBeenCalledWith(
      'spend',
      HQ_ACCESS,
      '0812345678',
    );
    expect(appendRead).toHaveBeenCalledWith({
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.co',
      action: 'product_access.grant_list_viewed',
      entity_type: 'product_access',
      entity_id: 'spend',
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

  it('GET /admin/product-access/:product/grants logs all 150 members of a 150-row page, not the first 100 (#4703 review 1)', async () => {
    const grants = Array.from({ length: 150 }, (_, i) => ({
      user_id: memberId(i),
      email: 'member@example.com',
      phone: '+66800000000',
      granted_by: 'admin-9',
      granted_at: null,
    }));

    await readGrants({ page: { grants } });

    expect(appendRead).toHaveBeenCalledTimes(1);
    expect(appendRead.mock.calls[0][0].metadata.subject_ids).toEqual(
      grants.map((grant) => grant.user_id),
    );
  });

  it('GET /admin/referrals logs a full page of 100 members and their 100 inviters, members first (#4703 review 1)', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({
      _id: memberId(i),
      email: 'member@example.com',
      username: `member-${i}`,
      referred_by: inviterId(i),
      referrer_email: 'inviter@example.com',
      referrer_username: `inviter-${i}`,
    }));

    await readReferrals({
      page: {
        data: rows,
        meta: { total: 100, page: 1, limit: 100, totalPages: 1 },
      },
    });

    expect(appendRead).toHaveBeenCalledTimes(1);
    expect(appendRead.mock.calls[0][0].metadata.subject_ids).toEqual([
      ...rows.map((row) => row._id),
      ...rows.map((row) => row.referred_by),
    ]);
  });

  it('GET /admin/product-access/:product/grants names the product in its entry (#4703 review 5)', async () => {
    await readGrants({ product: 'compare' });

    expect(appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_type: 'product_access',
        entity_id: 'compare',
      }),
    );
  });

  // #5041 (#4703 delta review): the entry names the product the service
  // read, trimmed and lowercased, so /SPEND/grants logs `spend`.
  it('GET /admin/product-access/:product/grants logs the product trimmed and lowercased (#5041)', async () => {
    await readGrants({ product: ' SPEND ' });

    expect(appendRead).toHaveBeenCalledTimes(1);
    expect(appendRead.mock.calls[0][0].entity_id).toBe('spend');
  });

  it.each([
    ['GET /admin/credit-scores', readCreditScores],
    ['GET /admin/wallets', readWallets],
    ['GET /admin/referrals', readReferrals],
    ['GET /admin/product-access/:product/grants', readGrants],
  ] as Array<[string, (opts: ReadOptions) => Promise<unknown>]>)(
    '%s writes no access-log entry when its service call fails (#4703 review 4)',
    async (_label, read) => {
      await expect(read({ fail: new Error('db down') })).rejects.toThrow(
        'db down',
      );
      expect(appendRead).not.toHaveBeenCalled();
    },
  );

  it('ProductAccessModule imports AdminActivityModule, so the grants list can write its entry', () => {
    expect(Reflect.getMetadata('imports', ProductAccessModule)).toContain(
      AdminActivityModule,
    );
  });
});
