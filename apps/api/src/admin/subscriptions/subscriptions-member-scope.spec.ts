import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { SubscriptionsService } from './subscriptions.service';

/*
 * #5514 item 1: an admin held to some markets is scoped from the
 * subscriptions, not from the whole users collection. Users have no `market`
 * index, so a users read keyed on the market alone scans the collection (and
 * its `$in` answer grows with the market). The service first takes the
 * subscription holders' `user_id`s, then keeps those in the admin's markets,
 * a read on the `_id` index. These fakes record every users read and answer
 * the filters the service sends, so each test checks both the reads and the
 * rows they let through.
 */

type Doc = Record<string, unknown>;

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const VN_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

const id = (kind: string, n: number) =>
  new Types.ObjectId(`${kind}${String(n).padStart(22, '0')}`);

const PLAN = id('b0', 1);

const TH_SUBSCRIBER = id('a0', 1);
const TH_LEGACY = id('a0', 2); // no market stored: the home market, TH
const VN_SUBSCRIBER = id('a0', 3);
// Members with no subscription: a market-wide users read would list them.
const TH_BYSTANDER = id('a0', 4);
const VN_BYSTANDER = id('a0', 5);

const USERS: Doc[] = [
  { _id: TH_SUBSCRIBER, market: 'TH', email: 'somchai@example.com' },
  { _id: TH_LEGACY, market: null, email: 'nok@example.com' },
  { _id: VN_SUBSCRIBER, market: 'VN', email: 'somchai.vn@example.com' },
  { _id: TH_BYSTANDER, market: 'TH', email: 'somchai.b@example.com' },
  { _id: VN_BYSTANDER, market: 'VN', email: 'linh@example.com' },
];

const SUBSCRIPTIONS: Doc[] = [
  { _id: id('c0', 1), user_id: TH_SUBSCRIBER, plan_id: PLAN, status: 'active' },
  { _id: id('c0', 2), user_id: TH_LEGACY, plan_id: PLAN, status: 'paused' },
  { _id: id('c0', 3), user_id: VN_SUBSCRIBER, plan_id: PLAN, status: 'active' },
  {
    _id: id('c0', 4),
    user_id: TH_SUBSCRIBER,
    plan_id: PLAN,
    status: 'cancelled',
  },
];

const HOLDERS = new Set(
  SUBSCRIPTIONS.map((row) => String(row.user_id as Types.ObjectId)),
);

const same = (a: unknown, b: unknown) => String(a) === String(b);

function fieldMatches(value: unknown, clause: unknown): boolean {
  if (
    clause &&
    typeof clause === 'object' &&
    !(clause instanceof Types.ObjectId)
  ) {
    const entries = Object.entries(clause);
    if (entries.length === 1 && entries[0][0] === '$in') {
      return (entries[0][1] as unknown[]).some((option) =>
        option === null ? value == null : same(option, value),
      );
    }
    if ('$regex' in clause) {
      const { $regex, $options } = clause as {
        $regex: string;
        $options?: string;
      };
      return (
        typeof value === 'string' && new RegExp($regex, $options).test(value)
      );
    }
    throw new Error(`unmodelled clause ${JSON.stringify(clause)}`);
  }
  return same(clause, value);
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, clause]) => {
    if (key === '$or') {
      return (clause as Doc[]).some((branch) => matches(doc, branch));
    }
    if (key === '$and') {
      return (clause as Doc[]).every((branch) => matches(doc, branch));
    }
    if (key.startsWith('$')) throw new Error(`unmodelled operator ${key}`);
    return fieldMatches(doc[key], clause);
  });
}

function runPipeline(pipeline: Doc[]): Doc[] {
  let rows = SUBSCRIPTIONS.map((row) => ({ ...row }));
  for (const stage of pipeline) {
    const [name] = Object.keys(stage);
    const spec = stage[name] as Doc;
    if (name === '$match') {
      rows = rows.filter((row) => matches(row, spec));
    } else if (name === '$group') {
      // Only the keys matter to these tests: one row per distinct key.
      const key = String(spec._id).slice(1);
      const seen = new Map<string, Doc>();
      for (const row of rows) {
        const value = row[key];
        if (!seen.has(String(value))) seen.set(String(value), { _id: value });
      }
      rows = [...seen.values()];
    } else if (name === '$lookup' || name === '$unwind') {
      // The value frame's plan join: no row is dropped or added here.
    } else {
      throw new Error(`unmodelled stage ${name}`);
    }
  }
  return rows;
}

function query<T>(result: () => T) {
  const chain = {
    exec: jest.fn(async () => result()),
    lean: jest.fn(() => chain),
    select: jest.fn(() => chain),
    sort: jest.fn(() => chain),
    skip: jest.fn(() => chain),
    limit: jest.fn(() => chain),
    populate: jest.fn(() => chain),
  };
  return chain;
}

function build() {
  const usersRead: Doc[] = [];
  const userModel = {
    find: jest.fn((filter: Doc) => {
      usersRead.push(filter);
      return query(() => USERS.filter((user) => matches(user, filter)));
    }),
  };
  const subscriptionModel = {
    aggregate: jest.fn((pipeline: Doc[]) => query(() => runPipeline(pipeline))),
    find: jest.fn((filter: Doc) =>
      query(() => SUBSCRIPTIONS.filter((row) => matches(row, filter))),
    ),
    countDocuments: jest.fn((filter: Doc) =>
      query(() => SUBSCRIPTIONS.filter((row) => matches(row, filter)).length),
    ),
  };
  const subscriptionPlanModel = {
    find: jest.fn(() => query(() => [{ _id: PLAN, name: 'Pro', price: 79 }])),
  };
  const service = new SubscriptionsService(
    userModel as never,
    subscriptionPlanModel as never,
    subscriptionModel as never,
    { append: jest.fn() } as never,
  );
  return { service, userModel, usersRead };
}

/** The `_id` clause of one users read, or undefined when it has none. */
function idClause(filter: Doc): string[] | undefined {
  const clause = filter._id as { $in?: unknown[] } | undefined;
  return clause?.$in?.map(String);
}

const userIds = (rows: Doc[]) =>
  rows.map((row) => String(row.user_id as Types.ObjectId)).sort();

describe('SubscriptionsService: the market scope starts from the subscriptions (#5514)', () => {
  it('no users read runs without an `_id` clause, and each one names only subscription holders', async () => {
    const { service, usersRead } = build();

    await service.getStats(TH_ACCESS);
    await service.getPlans(VN_ACCESS);
    await service.getSubscriptions({}, TH_ACCESS);
    await service.getSubscriptions({ search: 'somchai' }, HQ_ACCESS);
    await service.getSubscriptions({ search: 'somchai' }, VN_ACCESS);

    expect(usersRead.length).toBeGreaterThan(0);
    for (const filter of usersRead) {
      const ids = idClause(filter);
      expect(ids).toBeDefined();
      for (const userId of ids ?? []) expect(HOLDERS.has(userId)).toBe(true);
    }
  });

  it('head office with no search reads no user at all', async () => {
    const { service, userModel } = build();

    await service.getStats();
    await service.getPlans();
    await service.getSubscriptions({});

    expect(userModel.find).not.toHaveBeenCalled();
  });

  it('the list keeps the subscriptions of members in the admin’s markets', async () => {
    const { service } = build();

    const th = await service.getSubscriptions({}, TH_ACCESS);
    expect(userIds(th.data as Doc[])).toEqual(
      [TH_SUBSCRIBER, TH_SUBSCRIBER, TH_LEGACY].map(String).sort(),
    );
    expect(th.meta.total).toBe(3);

    const vn = await service.getSubscriptions({}, VN_ACCESS);
    expect(userIds(vn.data as Doc[])).toEqual([String(VN_SUBSCRIBER)]);
  });

  it('a search keeps matching members only, within the admin’s markets', async () => {
    const { service } = build();

    const everywhere = await service.getSubscriptions(
      { search: 'somchai' },
      HQ_ACCESS,
    );
    expect(userIds(everywhere.data as Doc[])).toEqual(
      [TH_SUBSCRIBER, TH_SUBSCRIBER, VN_SUBSCRIBER].map(String).sort(),
    );

    const vn = await service.getSubscriptions({ search: 'somchai' }, VN_ACCESS);
    expect(userIds(vn.data as Doc[])).toEqual([String(VN_SUBSCRIBER)]);
  });

  it('a filter no subscription matches reads no user', async () => {
    const { service, userModel } = build();

    const page = await service.getSubscriptions(
      { status: 'expired' },
      TH_ACCESS,
    );

    expect(page.data).toEqual([]);
    expect(page.meta.total).toBe(0);
    expect(userModel.find).not.toHaveBeenCalled();
  });
});

describe('SubscriptionsService: the list by one member (#5514 item 3)', () => {
  it('lists the member’s own subscriptions, by the member’s ID', async () => {
    const { service } = build();

    const page = await service.getSubscriptions({
      userId: String(TH_SUBSCRIBER),
    });

    expect(userIds(page.data as Doc[])).toEqual(
      [TH_SUBSCRIBER, TH_SUBSCRIBER].map(String),
    );
    expect(page.meta.total).toBe(2);
  });

  it('a member with no subscription lists none', async () => {
    const { service } = build();

    const page = await service.getSubscriptions({
      userId: String(TH_BYSTANDER),
    });

    expect(page.data).toEqual([]);
  });

  it('holds to the admin’s markets: a member elsewhere lists none', async () => {
    const { service, usersRead } = build();

    const outside = await service.getSubscriptions(
      { userId: String(VN_SUBSCRIBER) },
      TH_ACCESS,
    );
    expect(outside.data).toEqual([]);

    const inside = await service.getSubscriptions(
      { userId: String(TH_LEGACY), status: 'paused' },
      TH_ACCESS,
    );
    expect(userIds(inside.data as Doc[])).toEqual([String(TH_LEGACY)]);
    for (const filter of usersRead) expect(idClause(filter)).toBeDefined();
  });

  it.each([['abcdefghijkl'], ['u1'], ['']])(
    'refuses the userId %j, which is not a 24-hex ID',
    async (userId) => {
      const { service } = build();

      await expect(service.getSubscriptions({ userId })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    },
  );
});
