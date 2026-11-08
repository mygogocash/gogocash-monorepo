import 'reflect-metadata';
import { ForbiddenException, type Provider } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';

import { AdminActivityService } from '../activity/admin-activity.service';
import { isAdminReadAction } from '../activity/admin-activity-read';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { type AdminGeoAccess } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { CreditScoresController } from './credit-scores.controller';
import { CreditScoresService } from './credit-scores.service';

/*
 * #5862 R-L7: the three reads of one member's credit score (the detail with
 * the member's email and username, the score changes, and the score by
 * month) are personal data, like the member page's other reads. Each takes
 * the credit score list's rate limit (GET /user's budget) and writes one
 * admin access-log entry naming the member, with the count shown and never
 * the email, username or a score. A failed read writes nothing; a failed
 * entry fails the read. With no scope service, each refuses instead of
 * reading as head office.
 */

const GUARDS_METADATA = '__guards__';
const GET_USER_BUDGET = { windowMs: 60_000, max: 60 };
const MEMBER = '65f0000000000000000000a1';
const ADMIN_REQ = {
  user: { sub: 'admin-1', email: 'ops@gogocash.co', role: 'viewer' },
};
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const DETAIL = {
  user: {
    _id: MEMBER,
    email: 'ann@example.com',
    username: 'ann.member',
    credit_score: 420,
    credit_tier: 'Gold',
  },
  breakdown: { total: 420 },
};
const AUDIT = [
  { _id: '65f0000000000000000000c1', user_id: MEMBER, new_score: 420 },
  { _id: '65f0000000000000000000c2', user_id: MEMBER, new_score: 380 },
];
const HISTORY = {
  userId: MEMBER,
  from: '2026-09',
  to: '2026-11',
  accountOpenedMonth: '2026-02',
  points: [
    { month: '2026-09', score: 380 },
    { month: '2026-10', score: 400 },
    { month: '2026-11', score: 420 },
  ],
};

type Read = {
  method: 'getUserDetail' | 'getAudit' | 'getScoreHistory';
  action: string;
  summary: string;
  answer: unknown;
  count: number;
};

const READS: Read[] = [
  {
    method: 'getUserDetail',
    action: 'credit_score.detail_viewed',
    summary: "Viewed a member's credit score",
    answer: DETAIL,
    count: 1,
  },
  {
    method: 'getAudit',
    action: 'credit_score.audit_viewed',
    summary: "Viewed a member's credit score changes",
    answer: AUDIT,
    count: 2,
  },
  {
    method: 'getScoreHistory',
    action: 'credit_score.history_viewed',
    summary: "Viewed a member's credit score history",
    answer: HISTORY,
    count: 3,
  },
];

let appendRead: jest.Mock;
let resolveFromRequest: jest.Mock;

beforeEach(() => {
  appendRead = jest.fn().mockResolvedValue(undefined);
  resolveFromRequest = jest.fn().mockResolvedValue(TH_ONLY);
});

const allow = { canActivate: () => true };

async function controllerWith(service: object, withScope = true) {
  const providers: Provider[] = [
    { provide: CreditScoresService, useValue: service },
    { provide: AdminActivityService, useValue: { appendRead } },
  ];
  if (withScope) {
    providers.push({
      provide: AdminScopeService,
      useValue: { resolveFromRequest },
    });
  }
  const moduleRef = await Test.createTestingModule({
    controllers: [CreditScoresController],
    providers,
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(allow)
    .overrideGuard(RolesGuard)
    .useValue(allow)
    .compile();
  return moduleRef.get(CreditScoresController);
}

function call(controller: CreditScoresController, method: Read['method']) {
  switch (method) {
    case 'getUserDetail':
      return controller.getUserDetail(MEMBER, ADMIN_REQ as never);
    case 'getAudit':
      return controller.getAudit(MEMBER, ADMIN_REQ as never);
    case 'getScoreHistory':
      return controller.getScoreHistory(
        MEMBER,
        { from: '2026-09' } as never,
        ADMIN_REQ as never,
      );
  }
}

describe('#5862 R-L7: the per-member credit score reads are rate limited and logged', () => {
  it.each(READS.map((read) => [read.method, read] as const))(
    '%s runs RateLimitGuard after the class guards, at the credit score list budget, for viewers',
    (_name, read) => {
      const handler = (
        CreditScoresController.prototype as unknown as Record<string, object>
      )[read.method];
      expect(handler).toBeDefined();
      expect(
        Reflect.getMetadata(GUARDS_METADATA, CreditScoresController),
      ).toEqual([AuthAdminGuard, RolesGuard]);
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
        RateLimitGuard,
      ]);
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual(
        GET_USER_BUDGET,
      );
      expect(
        Reflect.getMetadata(
          RATE_LIMIT_KEY,
          (
            CreditScoresController.prototype as unknown as Record<
              string,
              object
            >
          ).findAll,
        ),
      ).toEqual(GET_USER_BUDGET);
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    },
  );

  it.each(READS.map((read) => [read.action] as const))(
    'registers %s as an admin read action',
    (action) => {
      expect(isAdminReadAction(action)).toBe(true);
    },
  );

  it.each(READS.map((read) => [read.method, read] as const))(
    "%s writes one access-log entry naming the member and the count shown, never the member's data",
    async (_name, read) => {
      const service = {
        [read.method]: jest.fn().mockResolvedValue(read.answer),
      };
      const controller = await controllerWith(service);

      const result = await call(controller, read.method);

      expect(result).toBe(read.answer);
      // The admin's own countries reach the read.
      expect(service[read.method].mock.calls[0]).toContain(TH_ONLY);
      expect(appendRead).toHaveBeenCalledTimes(1);
      expect(appendRead).toHaveBeenCalledWith({
        actor_id: 'admin-1',
        actor_label: 'ops@gogocash.co',
        action: read.action,
        entity_type: 'user',
        entity_id: MEMBER,
        summary: read.summary,
        metadata: {
          result_count: read.count,
          query_kind: 'empty',
          query_len: 0,
          subject_ids: [],
        },
      });
      const logged = JSON.stringify(appendRead.mock.calls);
      expect(logged).not.toContain('ann@example.com');
      expect(logged).not.toContain('ann.member');
      expect(logged).not.toContain('420');
    },
  );

  it.each(READS.map((read) => [read.method, read] as const))(
    '%s fails when its access-log entry cannot be written',
    async (_name, read) => {
      appendRead.mockRejectedValueOnce(new Error('mongo down'));
      const controller = await controllerWith({
        [read.method]: jest.fn().mockResolvedValue(read.answer),
      });

      await expect(call(controller, read.method)).rejects.toThrow('mongo down');
    },
  );

  it.each(READS.map((read) => [read.method, read] as const))(
    '%s writes no access-log entry when its read fails',
    async (_name, read) => {
      const controller = await controllerWith({
        [read.method]: jest.fn().mockRejectedValue(new Error('db down')),
      });

      await expect(call(controller, read.method)).rejects.toThrow('db down');
      expect(appendRead).not.toHaveBeenCalled();
    },
  );

  it.each(READS.map((read) => [read.method, read] as const))(
    '%s refuses with 403 when there is no scope service, and reads and logs nothing',
    async (_name, read) => {
      const service = {
        [read.method]: jest.fn().mockResolvedValue(read.answer),
      };
      const controller = await controllerWith(service, false);

      await expect(call(controller, read.method)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(service[read.method]).not.toHaveBeenCalled();
      expect(appendRead).not.toHaveBeenCalled();
    },
  );
});

/*
 * #5862 review round 1 (L-a): the list shows members' emails and its tier
 * counts become an existence check with a search, so with no scope service
 * they refuse with 403 too, as the per-member reads above do, instead of
 * reading every country as head office.
 */
type ListRead = 'findAll' | 'summary';

const LIST_PAGE = {
  data: [],
  meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
};
const TIER_COUNTS = {
  summary: { counts: { Gold: 0 }, totals: {}, items: {}, asOf: null },
};

function listService() {
  return {
    findAll: jest.fn().mockResolvedValue(LIST_PAGE),
    summary: jest.fn().mockResolvedValue(TIER_COUNTS),
    summaryMatchedIds: jest.fn().mockResolvedValue([]),
  };
}

function callList(controller: CreditScoresController, method: ListRead) {
  const query = { search: 'ann@example.com' } as never;
  return method === 'findAll'
    ? controller.findAll(query, ADMIN_REQ as never)
    : controller.summary(query, ADMIN_REQ as never);
}

describe('#5862 review L-a: the credit score list and its counts refuse without a scope service', () => {
  it.each(['findAll', 'summary'] as const)(
    '%s refuses with 403 when there is no scope service, and reads and logs nothing',
    async (method) => {
      const service = listService();
      const controller = await controllerWith(service, false);

      const read = callList(controller, method);

      await expect(read).rejects.toBeInstanceOf(ForbiddenException);
      await expect(read).rejects.toThrow(
        'Credit scores are unavailable right now.',
      );
      expect(service.findAll).not.toHaveBeenCalled();
      expect(service.summary).not.toHaveBeenCalled();
      expect(service.summaryMatchedIds).not.toHaveBeenCalled();
      expect(appendRead).not.toHaveBeenCalled();
    },
  );

  it.each(['findAll', 'summary'] as const)(
    "%s reads with the admin's own countries when the scope service is there",
    async (method) => {
      const service = listService();
      const controller = await controllerWith(service);

      await callList(controller, method);

      expect(resolveFromRequest).toHaveBeenCalledWith(ADMIN_REQ);
      expect(service[method].mock.calls[0][1]).toBe(TH_ONLY);
      expect(appendRead).toHaveBeenCalledTimes(1);
    },
  );
});
