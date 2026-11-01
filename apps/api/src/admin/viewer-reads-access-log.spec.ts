import 'reflect-metadata';
import type { Provider, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { NotificationCampaignAdminController } from 'src/notification-campaign/notification-campaign-admin.controller';

import { AdminActivityService } from './activity/admin-activity.service';
import { ADMIN_MCP_READ_KEY } from './admin-mcp-write';
import { CreditScoresController } from './credit-scores/credit-scores.controller';
import { CreditScoresService } from './credit-scores/credit-scores.service';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { MissingOrdersController } from './missing-orders/missing-orders.controller';
import { MissingOrdersService } from './missing-orders/missing-orders.service';
import { PERMISSIONS_KEY } from './permissions.decorator';
import { ROLES_KEY } from './roles.decorator';
import { RolesGuard } from './roles.guard';
import { HQ_ACCESS } from './scope/admin-geo-scope';

/*
 * #5041 (follow-up to #4703): three more admin reads open to the viewer tier.
 * - GET /admin/missing-orders shows each claimant's email and phone, up to
 *   100 claims a page, to the viewer tier and the admin MCP. It takes GET
 *   /user's rate limit (RateLimitGuard on the handler, after the unchanged
 *   class guards) and writes one access-log entry per read: counts, page,
 *   size, the kind and length of the search and the claimants' member ids,
 *   never the search, an email, a phone or a claim id.
 * - GET /admin/credit-scores/summary becomes an existence check when it is
 *   given a search. It writes one access-log entry per read: the kind and
 *   length of the search and the members counted. The counts name no
 *   member, so the entry names none.
 * - POST /admin/notification-campaigns/preview pages through deliverable
 *   member emails, 50 a call. It is rate limited to 10 a minute.
 * A failed write fails the read; a failed read writes nothing.
 */

const GUARDS_METADATA = '__guards__';
const GET_USER_BUDGET = { windowMs: 60_000, max: 60 };
const PREVIEW_BUDGET = { windowMs: 60_000, max: 10 };
const MEMBER_A = '65f0000000000000000000a1';
const MEMBER_B = '65f0000000000000000000b2';
const CLAIM_1 = '65f0000000000000000000d1';
const CLAIM_2 = '65f0000000000000000000d2';
const CLAIM_3 = '65f0000000000000000000d3';
const ADMIN_REQ = {
  user: { sub: 'admin-1', email: 'ops@gogocash.co', role: 'viewer' },
};

type Routed = { prototype: object };
const handlerOf = (controller: Routed, method: string) =>
  (controller.prototype as Record<string, object>)[method];

const claim = (id: string, userId: string, email: string, phone: string) => ({
  id,
  userId,
  userName: 'Member',
  email,
  phone,
  orderId: `order-${id.slice(-2)}`,
  status: 'pending',
});

// Member A has two claims on this page; the entry names each member once.
const CLAIM_PAGE = {
  data: [
    claim(CLAIM_1, MEMBER_A, 'ann@example.com', '+66812345678'),
    claim(CLAIM_2, MEMBER_B, 'bob@example.com', '+66898765432'),
    claim(CLAIM_3, MEMBER_A, 'ann@example.com', '+66812345678'),
  ],
  meta: { total: 41, page: 2, limit: 20, totalPages: 3 },
};
const EMPTY_CLAIM_PAGE = {
  data: [],
  meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
};
const TIER_COUNTS = {
  summary: {
    counts: { Gold: 2, Silver: 1, none: 1 },
    totals: {},
    items: {},
    asOf: '2026-11-01T05:00:00.000Z',
  },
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

/** A service mock that resolves `value`, or rejects with `fail` when given. */
function replyWith(value: unknown, fail?: Error) {
  return fail
    ? jest.fn().mockRejectedValue(fail)
    : jest.fn().mockResolvedValue(value);
}

type ReadOptions = {
  query?: Record<string, string>;
  answer?: unknown;
  fail?: Error;
};

async function readMissingOrders({
  query = { search: 'ann@example.com', page: '2' },
  answer = CLAIM_PAGE,
  fail,
}: ReadOptions = {}) {
  const service = { findAll: replyWith(answer, fail) };
  const controller = await controllerWith(MissingOrdersController, [
    { provide: MissingOrdersService, useValue: service },
  ]);
  const result = await controller.findAll(query as never, ADMIN_REQ as never);
  return { service, result };
}

async function readCreditSummary({
  query = { search: 'ann@example.com', tier: 'Gold' },
  answer = TIER_COUNTS,
  fail,
}: ReadOptions = {}) {
  const service = { summary: replyWith(answer, fail) };
  const controller = await controllerWith(CreditScoresController, [
    { provide: CreditScoresService, useValue: service },
  ]);
  const result = await controller.summary(query as never, ADMIN_REQ as never);
  return { service, result };
}

describe('#5041 viewer reads carry a rate limit', () => {
  it('GET /admin/missing-orders runs RateLimitGuard after the class guards, at the GET /user budget, and stays an admin MCP read', () => {
    const handler = handlerOf(MissingOrdersController, 'findAll');
    expect(handler).toBeDefined();
    expect(
      Reflect.getMetadata(GUARDS_METADATA, MissingOrdersController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      RateLimitGuard,
    ]);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual(
      GET_USER_BUDGET,
    );
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBe(true);
  });

  it('POST /admin/notification-campaigns/preview runs RateLimitGuard after the class guards, at 10 a minute', () => {
    const handler = handlerOf(NotificationCampaignAdminController, 'preview');
    expect(handler).toBeDefined();
    expect(
      Reflect.getMetadata(GUARDS_METADATA, NotificationCampaignAdminController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      RateLimitGuard,
    ]);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual(
      PREVIEW_BUDGET,
    );
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual([
      'notification:view',
    ]);
  });
});

describe('#5041 GET /admin/missing-orders writes one access-log entry per read', () => {
  it('writes missing_order.list_viewed: counts, page and the claimants, never the search, an email, a phone or a claim id', async () => {
    const { service, result } = await readMissingOrders();

    expect(result).toBe(CLAIM_PAGE);
    expect(service.findAll).toHaveBeenCalledWith(
      { search: 'ann@example.com', page: '2' },
      HQ_ACCESS,
    );
    expect(appendRead).toHaveBeenCalledTimes(1);
    expect(appendRead).toHaveBeenCalledWith({
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.co',
      action: 'missing_order.list_viewed',
      entity_type: 'missing_order',
      summary: 'Viewed missing order claims',
      metadata: {
        result_count: 41,
        page: 2,
        limit: 20,
        query_kind: 'email',
        query_len: 15,
        subject_ids: [MEMBER_A, MEMBER_B],
      },
    });
    const logged = JSON.stringify(appendRead.mock.calls);
    expect(logged).not.toContain('example.com');
    expect(logged).not.toContain('+668');
    for (const claimId of [CLAIM_1, CLAIM_2, CLAIM_3]) {
      expect(logged).not.toContain(claimId);
    }
  });

  it('logs the admin MCP call (no query) and an empty page, naming no member', async () => {
    const { service, result } = await readMissingOrders({
      query: {},
      answer: EMPTY_CLAIM_PAGE,
    });

    expect(result).toBe(EMPTY_CLAIM_PAGE);
    expect(service.findAll).toHaveBeenCalledWith({}, HQ_ACCESS);
    expect(appendRead).toHaveBeenCalledTimes(1);
    expect(appendRead.mock.calls[0][0].action).toBe(
      'missing_order.list_viewed',
    );
    expect(appendRead.mock.calls[0][0].metadata).toEqual({
      result_count: 0,
      page: 1,
      limit: 20,
      query_kind: 'empty',
      query_len: 0,
      subject_ids: [],
    });
  });

  // PIN: what today's screens and the admin MCP send reaches the service
  // unchanged, and the service's page comes back unchanged.
  it.each([
    [
      'the Missing conversions page',
      { page: '1', limit: '10', status: 'pending', search: 'ann' },
    ],
    [
      "a member's claims",
      { userId: MEMBER_A, status: 'approved,rejected', page: '1', limit: '50' },
    ],
    ['the no-answer frame', { page: '2', limit: '10', stage: 'no_answer' }],
    ['the admin MCP list_missing_orders', {}],
  ])('%s still gets its page (PIN)', async (_label, query) => {
    const { service, result } = await readMissingOrders({ query });

    expect(service.findAll).toHaveBeenCalledWith(query, HQ_ACCESS);
    expect(result).toBe(CLAIM_PAGE);
  });

  it('fails when its access-log entry cannot be written', async () => {
    appendRead.mockRejectedValueOnce(new Error('mongo down'));
    await expect(readMissingOrders()).rejects.toThrow('mongo down');
  });

  it('writes no access-log entry when its read fails (PIN)', async () => {
    await expect(
      readMissingOrders({ fail: new Error('db down') }),
    ).rejects.toThrow('db down');
    expect(appendRead).not.toHaveBeenCalled();
  });
});

describe('#5041 GET /admin/credit-scores/summary writes one access-log entry per read', () => {
  it('writes credit_score.summary_viewed: the kind and length of the search and the members counted, never the search', async () => {
    const { service, result } = await readCreditSummary();

    expect(result).toBe(TIER_COUNTS);
    expect(service.summary).toHaveBeenCalledWith(
      { search: 'ann@example.com', tier: 'Gold' },
      HQ_ACCESS,
    );
    expect(appendRead).toHaveBeenCalledTimes(1);
    expect(appendRead).toHaveBeenCalledWith({
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.co',
      action: 'credit_score.summary_viewed',
      entity_type: 'credit_score',
      summary: 'Viewed credit score counts',
      metadata: {
        result_count: 4,
        query_kind: 'email',
        query_len: 15,
        subject_ids: [],
      },
    });
    expect(JSON.stringify(appendRead.mock.calls)).not.toContain('example.com');
  });

  it('writes one entry for a read with no search too, naming no member', async () => {
    await readCreditSummary({ query: {} });

    expect(appendRead).toHaveBeenCalledTimes(1);
    expect(appendRead.mock.calls[0][0].metadata).toEqual({
      result_count: 4,
      query_kind: 'empty',
      query_len: 0,
      subject_ids: [],
    });
  });

  it('fails when its access-log entry cannot be written', async () => {
    appendRead.mockRejectedValueOnce(new Error('mongo down'));
    await expect(readCreditSummary()).rejects.toThrow('mongo down');
  });

  it('writes no access-log entry when its read fails (PIN)', async () => {
    await expect(
      readCreditSummary({ fail: new Error('db down') }),
    ).rejects.toThrow('db down');
    expect(appendRead).not.toHaveBeenCalled();
  });
});
