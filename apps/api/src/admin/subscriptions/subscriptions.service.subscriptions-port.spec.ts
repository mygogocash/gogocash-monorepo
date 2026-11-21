import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import type { SubscriptionPlansPort } from './subscription-plans.port';
import type {
  SubscriptionChange,
  SubscriptionJoins,
  SubscriptionRow,
  SubscriptionsPort,
} from './subscriptions.port';
import { SubscriptionsService } from './subscriptions.service';

/**
 * #6402 Part 22b: the subscription reads and actions of `SubscriptionsService`
 * on a stub subscriptions port, with no Subscription model at all. Each test
 * pins what the service itself decides and hands the port: the criteria (each
 * member once, as lower-case text), the page, the joins, the order of the
 * reads, the market check, and what each action sets or refuses.
 */

const MEMBER = '64f2a1c9e3b07d5a1c2e9f40';
const OTHER = '64f2a1c9e3b07d5a1c2e9f41';
const PLAN = '65f0c0ffee1234567890abcd';
const SUB = '66a0c0ffee1234567890abce';
const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

function build(
  answers: Partial<Record<keyof SubscriptionsPort, jest.Mock>> = {},
) {
  const port = {
    countByStatus: answers.countByStatus ?? jest.fn().mockResolvedValue([]),
    planRevenue: answers.planRevenue ?? jest.fn().mockResolvedValue([]),
    countByPlan: answers.countByPlan ?? jest.fn().mockResolvedValue([]),
    holders: answers.holders ?? jest.fn().mockResolvedValue([]),
    listNewestFirst: answers.listNewestFirst ?? jest.fn().mockResolvedValue([]),
    count: answers.count ?? jest.fn().mockResolvedValue(0),
    findById: answers.findById ?? jest.fn().mockResolvedValue(null),
    change: answers.change ?? jest.fn().mockResolvedValue(null),
  };
  const users = {
    filterMemberIdsInScope: jest.fn(async (ids: string[]) => ids),
  };
  const plans = {
    listCheapestFirst: jest
      .fn()
      .mockResolvedValue([{ _id: new Types.ObjectId(PLAN), name: 'Pro' }]),
  };
  const service = new SubscriptionsService(
    users as never,
    plans as unknown as SubscriptionPlansPort,
    port as unknown as SubscriptionsPort,
    {} as never,
    {} as never,
  );
  return { service, port, users };
}

const joinsOf = (joins: unknown) => (joins as SubscriptionJoins).list;

describe('SubscriptionsService on the subscriptions port (#6402 Part 22b)', () => {
  describe('getStats', () => {
    it('head office: counts by status and sums the active revenue, with no member clause', async () => {
      const { service, port } = build({
        countByStatus: jest.fn().mockResolvedValue([
          { _id: 'paused', count: 1 },
          { _id: 'active', count: 3 },
        ]),
        planRevenue: jest
          .fn()
          .mockResolvedValue([{ _id: null, total_revenue: 129 }]),
      });

      await expect(service.getStats(HQ_ACCESS)).resolves.toEqual({
        by_status: { paused: 1, active: 3 },
        total_revenue: 129,
      });
      expect(port.countByStatus).toHaveBeenCalledWith({});
      expect(port.planRevenue).toHaveBeenCalledWith({ status: 'active' });
      expect(port.holders).not.toHaveBeenCalled();
    });

    it('a country team: reads the holders first, then counts only its members, each once as text', async () => {
      const { service, port, users } = build({
        holders: jest
          .fn()
          .mockResolvedValue([
            { _id: new Types.ObjectId(MEMBER) },
            { _id: MEMBER.toUpperCase() },
            { _id: 'not-an-id' },
            { _id: OTHER },
          ]),
      });

      await expect(service.getStats(TH)).resolves.toEqual({
        by_status: {},
        total_revenue: 0,
      });
      expect(port.holders).toHaveBeenCalledWith({});
      expect(users.filterMemberIdsInScope).toHaveBeenCalledWith(
        [MEMBER, OTHER],
        { kind: 'none' },
        ['TH'],
      );
      const members = { memberIds: [MEMBER, OTHER] };
      expect(port.countByStatus).toHaveBeenCalledWith(members);
      expect(port.planRevenue).toHaveBeenCalledWith({
        status: 'active',
        ...members,
      });
    });

    it('a status count whose read throws while it is built rejects with it, before the revenue is read', async () => {
      const built = new Error('the status count could not be built');
      const { service, port } = build({
        countByStatus: jest.fn(() => {
          throw built;
        }),
      });

      await expect(service.getStats(HQ_ACCESS)).rejects.toBe(built);
      expect(port.planRevenue).not.toHaveBeenCalled();
    });
  });

  it('getPlans: counts the active subscriptions per plan, adding a plan grouped as an id and as text', async () => {
    const { service, port } = build({
      countByPlan: jest.fn().mockResolvedValue([
        { _id: new Types.ObjectId(PLAN), count: 2 },
        { _id: PLAN, count: 3 },
      ]),
    });

    const [plan] = await service.getPlans(HQ_ACCESS);

    expect(plan.subscriber_count).toBe(5);
    expect(port.countByPlan).toHaveBeenCalledWith({ status: 'active' });
  });

  describe('getSubscriptions', () => {
    it('hands the port the criteria, the page and the joins, and reads the list before its count', async () => {
      const order: string[] = [];
      const { service, port } = build({
        listNewestFirst: jest.fn(async () => {
          order.push('list');
          return [{ _id: 's1' }];
        }),
        count: jest.fn(async () => {
          order.push('count');
          return 41;
        }),
      });

      await expect(
        service.getSubscriptions({
          page: '3',
          limit: '20',
          status: 'paused',
          planId: PLAN,
          userId: MEMBER.toUpperCase(),
        }),
      ).resolves.toEqual({
        data: [{ _id: 's1' }],
        meta: { total: 41, page: 3, limit: 20, totalPages: 3 },
      });
      const criteria = { status: 'paused', planId: PLAN, memberIds: [MEMBER] };
      const [given, page, joins] = port.listNewestFirst.mock.calls[0];
      expect(given).toEqual(criteria);
      expect(Object.keys(given as object)).toEqual([
        'status',
        'planId',
        'memberIds',
      ]);
      expect(page).toEqual({ skip: 40, limit: 20 });
      expect(joinsOf(joins)).toEqual([
        { path: 'user_id', fields: 'email username' },
        { path: 'plan_id', fields: 'name price currency billing_cycle' },
      ]);
      expect(port.count).toHaveBeenCalledWith(criteria);
      expect(order).toEqual(['list', 'count']);
      expect(port.holders).not.toHaveBeenCalled();
    });

    it('a search reads the holders of the other clauses, then lists only the members it finds', async () => {
      // A copy of the criteria as each call got them: the service goes on to
      // narrow its own object once the holders are read.
      const asGiven: unknown[] = [];
      const { service, port, users } = build({
        holders: jest.fn(async (criteria: unknown) => {
          asGiven.push(structuredClone(criteria));
          return [{ _id: OTHER }];
        }),
      });

      await service.getSubscriptions({ search: 'somchai', userId: MEMBER });

      expect(asGiven).toEqual([{ memberIds: [MEMBER] }]);
      expect(users.filterMemberIdsInScope).toHaveBeenCalledWith(
        [OTHER],
        { kind: 'emailOrUsername', text: 'somchai' },
        'all',
      );
      expect(port.listNewestFirst.mock.calls[0][0]).toEqual({
        memberIds: [OTHER],
      });
    });

    it('refuses a user id that is not an id before any read', async () => {
      const { service, port } = build();
      await expect(
        service.getSubscriptions({ userId: `0x${'a'.repeat(22)}` }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(port.listNewestFirst).not.toHaveBeenCalled();
      expect(port.holders).not.toHaveBeenCalled();
    });

    it('a list whose read throws while it is built rejects with it, before the count is read', async () => {
      const built = new Error('the list could not be built');
      const { service, port } = build({
        listNewestFirst: jest.fn(() => {
          throw built;
        }),
      });

      await expect(service.getSubscriptions({})).rejects.toBe(built);
      expect(port.count).not.toHaveBeenCalled();
    });
  });

  it('getDetail: reads the subscription by its id with the member and the plan joined', async () => {
    const row = { _id: SUB, user_id: { _id: MEMBER } };
    const { service, port } = build({
      findById: jest.fn().mockResolvedValue(row),
    });

    await expect(service.getDetail(SUB, HQ_ACCESS)).resolves.toBe(row);
    const [id, joins] = port.findById.mock.calls[0];
    expect(id).toBe(SUB);
    expect(joinsOf(joins)).toEqual([
      { path: 'user_id', fields: 'email username market' },
      {
        path: 'plan_id',
        fields: 'name description price currency billing_cycle features',
      },
    ]);
  });

  describe('performAction', () => {
    const NOW = new Date('2026-11-21T05:00:00.000Z');
    beforeEach(() => {
      jest.useFakeTimers({
        now: NOW,
        doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
      });
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    /** A port whose `change` reads `row` and answers what decide sets. */
    function acting(row: SubscriptionRow) {
      const decided: SubscriptionChange[] = [];
      const change = jest.fn(
        async (
          _id: string,
          decide: (read: SubscriptionRow) => Promise<SubscriptionChange>,
        ) => {
          const fields = await decide(row);
          decided.push(fields);
          return { ...row, ...fields };
        },
      );
      return { ...build({ change }), decided };
    }
    const active = {
      _id: SUB,
      user_id: new Types.ObjectId(MEMBER),
      status: 'active',
    };

    it.each([
      ['cancel', active, undefined, { status: 'cancelled', cancelled_at: NOW }],
      ['pause', active, undefined, { status: 'paused', paused_at: NOW }],
      [
        'resume',
        { ...active, status: 'paused' },
        undefined,
        { status: 'active', paused_at: null },
      ],
      [
        'extend',
        { ...active, current_period_end: new Date('2026-12-01T05:00:00.000Z') },
        undefined,
        { current_period_end: new Date('2026-12-31T05:00:00.000Z') },
      ],
      [
        'extend',
        { ...active, current_period_end: new Date('2026-12-01T05:00:00.000Z') },
        7,
        { current_period_end: new Date('2026-12-08T05:00:00.000Z') },
      ],
    ] as const)(
      '%s sets exactly these fields, in this order',
      async (action, row, days, fields) => {
        const { service, port, decided } = acting(row as SubscriptionRow);

        await expect(
          service.performAction(SUB, action, HQ_ACCESS, days),
        ).resolves.toEqual({ ...row, ...fields });

        expect(port.change.mock.calls[0][0]).toBe(SUB);
        expect(decided).toEqual([fields]);
        expect(Object.keys(decided[0])).toEqual(Object.keys(fields));
      },
    );

    it.each([
      ['cancel', 'cancelled', 'Subscription is already cancelled'],
      ['pause', 'paused', 'Only active subscriptions can be paused'],
      ['resume', 'active', 'Only paused subscriptions can be resumed'],
    ])(
      '%s on a %s subscription is refused, and nothing is set',
      async (action, status, message) => {
        const { service, decided } = acting({ ...active, status });

        await expect(
          service.performAction(SUB, action, HQ_ACCESS),
        ).rejects.toThrow(new BadRequestException(message));
        expect(decided).toEqual([]);
      },
    );

    it('a country team checks the member before the status, and is refused one outside its markets', async () => {
      const { service, users, decided } = acting({
        ...active,
        status: 'cancelled',
      });
      users.filterMemberIdsInScope.mockResolvedValue([]);

      await expect(
        service.performAction(SUB, 'cancel', TH),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(users.filterMemberIdsInScope).toHaveBeenCalledWith(
        [MEMBER],
        { kind: 'none' },
        ['TH'],
      );
      expect(decided).toEqual([]);
    });

    it('answers 404 when the port finds no subscription, and refuses a bad id or action before it', async () => {
      const { service, port } = build();
      await expect(
        service.performAction(SUB, 'pause', HQ_ACCESS),
      ).rejects.toThrow(new NotFoundException(`Subscription ${SUB} not found`));

      await expect(
        service.performAction('not-an-id', 'pause', HQ_ACCESS),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.performAction(SUB, 'refund', HQ_ACCESS),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(port.change).toHaveBeenCalledTimes(1);
    });
  });
});
