import { Types } from 'mongoose';

import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';

import {
  HQ_ACCESS,
  SEA_ADMIN_REGION,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { MongoAdminScopeAdapter } from '../scope/admin-scope.mongo.adapter';
import { SubscriptionsController } from './subscriptions.controller';
import { SubscriptionsService } from './subscriptions.service';
import { MongoSubscriptionPlansAdapter } from './subscription-plans.mongo.adapter';
import { MongoSubscriptionsAdapter } from './subscriptions.mongo.adapter';

/*
 * #5286: the plan list's `subscriber_count` and the stats frames follow the
 * admin's markets, as the subscriptions list already does. The fake
 * collections run the very filters and pipeline stages the service sends
 * against stored members, plans and subscriptions, and throw on any operator
 * they do not know, so each test counts stored rows rather than echoing a
 * pipeline back.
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

/** A country admin whose assignment resolved to no market. */
const NO_MARKETS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

// 24 hex digits: a kind (a0 member, b0 plan, c0 subscription), then n.
const id = (kind: string, n: number) =>
  new Types.ObjectId(`${kind}${String(n).padStart(22, '0')}`);

const PRO = id('b0', 1);
const PLUS = id('b0', 2);
const SPARE = id('b0', 3);

const PLANS: Doc[] = [
  {
    _id: PLUS,
    name: 'Plus',
    description: 'Every year',
    price: 790,
    currency: 'THB',
    billing_cycle: 'yearly',
    features: ['cashback'],
    trial_days: 7,
    is_active: true,
  },
  {
    _id: PRO,
    name: 'Pro',
    description: 'Every month',
    price: 79,
    currency: 'THB',
    billing_cycle: 'monthly',
    features: [],
    trial_days: 7,
    is_active: true,
  },
  {
    _id: SPARE,
    name: 'Spare',
    description: 'Nobody on it',
    price: 199,
    currency: 'THB',
    billing_cycle: 'quarterly',
    features: [],
    trial_days: 0,
    is_active: false,
  },
];

const TH_MEMBER = id('a0', 1);
const TH_LEGACY = id('a0', 2); // no market stored: read as the home market, TH
const VN_MEMBER = id('a0', 3);
const VN_OTHER = id('a0', 4);

const USERS: Doc[] = [
  { _id: TH_MEMBER, market: 'TH' },
  { _id: TH_LEGACY, market: null },
  { _id: VN_MEMBER, market: 'VN' },
  { _id: VN_OTHER, market: 'VN' },
];

const sub = (
  n: number,
  user: Types.ObjectId,
  plan: Types.ObjectId,
  status: string,
): Doc => ({
  _id: id('c0', n),
  user_id: user,
  plan_id: plan,
  status,
});

const SUBSCRIPTIONS: Doc[] = [
  sub(1, TH_MEMBER, PRO, 'active'),
  sub(2, TH_LEGACY, PLUS, 'active'),
  sub(3, TH_MEMBER, PLUS, 'cancelled'),
  sub(4, VN_MEMBER, PRO, 'active'),
  sub(5, VN_OTHER, PRO, 'active'),
  sub(6, VN_OTHER, PLUS, 'paused'),
  sub(7, VN_MEMBER, PLUS, 'expired'),
];

const same = (a: unknown, b: unknown) => String(a) === String(b);

function readPath(doc: Doc, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value && typeof value === 'object' ? (value as Doc)[key] : undefined,
      doc,
    );
}

/** One field clause: an equality, or `$in`. Anything else is not modelled. */
function fieldMatches(value: unknown, clause: unknown): boolean {
  if (
    clause &&
    typeof clause === 'object' &&
    !(clause instanceof Types.ObjectId)
  ) {
    const keys = Object.keys(clause);
    if (keys.length !== 1 || keys[0] !== '$in') {
      throw new Error(`unmodelled clause ${JSON.stringify(clause)}`);
    }
    const options = (clause as { $in: unknown[] }).$in;
    return options.some((option) =>
      option === null ? value == null : same(option, value),
    );
  }
  return same(clause, value);
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, clause]) => {
    if (key.startsWith('$')) throw new Error(`unmodelled operator ${key}`);
    return fieldMatches(readPath(doc, key), clause);
  });
}

function accumulate(rows: Doc[], spec: unknown): number {
  const sum = (spec as { $sum?: unknown }).$sum;
  if (sum === 1) return rows.length;
  if (typeof sum === 'string' && sum.startsWith('$')) {
    return rows.reduce((total, row) => {
      const value = readPath(row, sum.slice(1));
      return total + (typeof value === 'number' ? value : 0);
    }, 0);
  }
  throw new Error(`unmodelled accumulator ${JSON.stringify(spec)}`);
}

function runPipeline(source: Doc[], pipeline: Doc[]): Doc[] {
  let rows = source.map((row) => ({ ...row }));
  for (const stage of pipeline) {
    const [name] = Object.keys(stage);
    const spec = stage[name] as Doc;
    if (name === '$match') {
      rows = rows.filter((row) => matches(row, spec));
    } else if (name === '$lookup') {
      if (spec.from !== 'subscriptionplans') {
        throw new Error(`unmodelled lookup ${String(spec.from)}`);
      }
      rows = rows.map((row) => ({
        ...row,
        [spec.as as string]: PLANS.filter((plan) =>
          same(
            plan[spec.foreignField as string],
            row[spec.localField as string],
          ),
        ),
      }));
    } else if (name === '$unwind') {
      const path = String(spec.path).slice(1);
      rows = rows.flatMap((row) => {
        const list = row[path] as Doc[];
        if (list.length === 0) {
          return spec.preserveNullAndEmptyArrays
            ? [{ ...row, [path]: null }]
            : [];
        }
        return list.map((item) => ({ ...row, [path]: item }));
      });
    } else if (name === '$group') {
      const { _id: key, ...accumulators } = spec;
      const groups = new Map<string, { key: unknown; rows: Doc[] }>();
      for (const row of rows) {
        const value =
          typeof key === 'string' ? readPath(row, key.slice(1)) : null;
        const slot = groups.get(String(value)) ?? { key: value, rows: [] };
        slot.rows.push(row);
        groups.set(String(value), slot);
      }
      rows = [...groups.values()].map((group) => ({
        _id: group.key,
        ...Object.fromEntries(
          Object.entries(accumulators).map(([field, acc]) => [
            field,
            accumulate(group.rows, acc),
          ]),
        ),
      }));
    } else {
      throw new Error(`unmodelled stage ${name}`);
    }
  }
  return rows;
}

function chain(result: () => unknown) {
  const query = {
    exec: jest.fn(async () => result()),
    lean: jest.fn(),
    select: jest.fn(),
    sort: jest.fn(),
  };
  query.lean.mockReturnValue(query);
  query.select.mockReturnValue(query);
  query.sort.mockImplementation((order: Record<string, number>) => {
    const read = result;
    const [[field, direction]] = Object.entries(order);
    const sorted = () =>
      [...(read() as Doc[])].sort(
        (a, b) => direction * ((a[field] as number) - (b[field] as number)),
      );
    const next = chain(sorted);
    return next;
  });
  return query;
}

function build() {
  const userModel = {
    find: jest.fn((filter: Doc) =>
      chain(() => USERS.filter((user) => matches(user, filter))),
    ),
  };
  const subscriptionPlanModel = {
    find: jest.fn(() => chain(() => PLANS)),
  };
  const subscriptionModel = {
    aggregate: jest.fn((pipeline: Doc[]) =>
      chain(() => runPipeline(SUBSCRIPTIONS, pipeline)),
    ),
  };
  const service = new SubscriptionsService(
    new MongoUserReadAdapter(userModel as never),
    new MongoSubscriptionPlansAdapter(subscriptionPlanModel as never),
    new MongoSubscriptionsAdapter(subscriptionModel as never),
    { append: jest.fn() } as never,
    {} as never,
  );
  return { service, userModel, subscriptionModel };
}

function countsByName(plans: Doc[]) {
  return Object.fromEntries(
    plans.map((plan) => [plan.name, plan.subscriber_count]),
  );
}

describe('SubscriptionsService plans: subscriber_count (#5286)', () => {
  it('counts the active subscriptions on each plan, every market for head office', async () => {
    const { service } = build();

    const plans = (await service.getPlans()) as Doc[];

    // Cheapest first, as before; each plan keeps its stored fields.
    expect(plans.map((plan) => plan.name)).toEqual(['Pro', 'Spare', 'Plus']);
    expect(plans[0]).toEqual(
      expect.objectContaining({
        _id: PRO,
        description: 'Every month',
        billing_cycle: 'monthly',
        trial_days: 7,
        is_active: true,
      }),
    );
    // Pro: TH_MEMBER, VN_MEMBER, VN_OTHER. Plus: TH_LEGACY only (the others
    // are cancelled, paused or expired). Spare: none.
    expect(countsByName(plans)).toEqual({ Pro: 3, Spare: 0, Plus: 1 });
  });

  it('adds up a plan grouped twice (stored once as an id, once as text)', async () => {
    const { service, subscriptionModel } = build();
    subscriptionModel.aggregate.mockImplementationOnce(() =>
      chain(() => [
        { _id: PRO, count: 2 },
        { _id: String(PRO), count: 1 },
      ]),
    );

    const plans = (await service.getPlans()) as Doc[];

    expect(countsByName(plans)).toEqual({ Pro: 3, Spare: 0, Plus: 0 });
  });

  it('counts only members in the admin’s markets', async () => {
    const { service } = build();

    const thPlans = (await service.getPlans(TH_ACCESS)) as Doc[];
    // A member with no market stored reads as the home market (TH).
    expect(countsByName(thPlans)).toEqual({ Pro: 1, Spare: 0, Plus: 1 });

    const vnPlans = (await service.getPlans(VN_ACCESS)) as Doc[];
    expect(countsByName(vnPlans)).toEqual({ Pro: 2, Spare: 0, Plus: 0 });
  });

  it('an admin with no markets still sees every plan, each with 0 subscribers', async () => {
    const { service, subscriptionModel } = build();

    const plans = (await service.getPlans(NO_MARKETS)) as Doc[];

    expect(countsByName(plans)).toEqual({ Pro: 0, Spare: 0, Plus: 0 });
    expect(subscriptionModel.aggregate).not.toHaveBeenCalled();
  });
});

describe('SubscriptionsService stats: the admin’s markets (#5286)', () => {
  it('head office counts every market', async () => {
    const { service } = build();

    await expect(service.getStats()).resolves.toEqual({
      by_status: { active: 4, cancelled: 1, paused: 1, expired: 1 },
      // Active: Pro 79 x 3 + Plus 790.
      total_revenue: 1027,
    });
  });

  it('an admin held to some markets counts only members there', async () => {
    const { service } = build();

    await expect(service.getStats(TH_ACCESS)).resolves.toEqual({
      by_status: { active: 2, cancelled: 1 },
      total_revenue: 869,
    });
    await expect(service.getStats(VN_ACCESS)).resolves.toEqual({
      by_status: { active: 2, paused: 1, expired: 1 },
      total_revenue: 158,
    });
  });

  it('an admin with no markets sees zeros and reads no subscription', async () => {
    const { service, subscriptionModel, userModel } = build();

    await expect(service.getStats(NO_MARKETS)).resolves.toEqual({
      by_status: {},
      total_revenue: 0,
    });
    expect(subscriptionModel.aggregate).not.toHaveBeenCalled();
    expect(userModel.find).not.toHaveBeenCalled();
  });
});

describe('SubscriptionsController: stats and plans take the admin’s scope (#5286)', () => {
  it('resolves the access from the request and hands it to the service', async () => {
    const getStats = jest
      .fn()
      .mockResolvedValue({ by_status: {}, total_revenue: 0 });
    const getPlans = jest.fn().mockResolvedValue([]);
    const resolveFromRequest = jest.fn().mockResolvedValue(TH_ACCESS);
    const controller = new SubscriptionsController(
      { getStats, getPlans } as never,
      { resolveFromRequest } as never,
    );
    const request = {} as never;

    await controller.getStats(request);
    await controller.getPlans(request);

    expect(resolveFromRequest).toHaveBeenCalledWith(request);
    expect(getStats).toHaveBeenCalledWith(TH_ACCESS);
    expect(getPlans).toHaveBeenCalledWith(TH_ACCESS);
  });

  it('with no scope service, both read as head office', async () => {
    const getStats = jest
      .fn()
      .mockResolvedValue({ by_status: {}, total_revenue: 0 });
    const getPlans = jest.fn().mockResolvedValue([]);
    const controller = new SubscriptionsController({
      getStats,
      getPlans,
    } as never);

    await controller.getStats();
    await controller.getPlans();

    expect(getStats).toHaveBeenCalledWith(HQ_ACCESS);
    expect(getPlans).toHaveBeenCalledWith(HQ_ACCESS);
  });
});

/*
 * #5645: a region slug deleted or renamed while an admin's scope still names
 * it resolves to no countries. Read through the real scope service, that
 * admin's stats count nothing and read no subscription, not every market as
 * head office would; a region that resolves to countries counts its own.
 */
describe('SubscriptionsController reads by a region with no countries (#5645)', () => {
  const RETIRED = { slug: 'retired', label: 'Retired', countryCodes: [] };
  const MEKONG = { slug: 'mekong', label: 'Mekong', countryCodes: ['VN'] };

  function controllerFor() {
    const built = build();
    const regionModel = {
      find: jest.fn(() => ({
        sort: () => ({
          lean: () => ({
            exec: async () => [SEA_ADMIN_REGION, RETIRED, MEKONG],
          }),
        }),
      })),
    };
    const controller = new SubscriptionsController(
      built.service,
      new AdminScopeService(
        new MongoAdminScopeAdapter(regionModel as never, {} as never),
      ),
    );
    return { ...built, controller };
  }

  const regionLead = (regionIds: string[]) =>
    ({ user: { scope: { kind: 'region', regionIds } } }) as never;

  it.each([
    ['an empty region', ['retired']],
    ['an unknown region slug', ['gone']],
  ])(
    '%s sees zeros and every plan at 0, reading no subscription',
    async (_who, regionIds) => {
      const { controller, subscriptionModel, userModel } = controllerFor();

      await expect(controller.getStats(regionLead(regionIds))).resolves.toEqual(
        { by_status: {}, total_revenue: 0 },
      );
      const plans = (await controller.getPlans(regionLead(regionIds))) as Doc[];

      expect(countsByName(plans)).toEqual({ Pro: 0, Spare: 0, Plus: 0 });
      expect(subscriptionModel.aggregate).not.toHaveBeenCalled();
      expect(userModel.find).not.toHaveBeenCalled();
    },
  );

  it('a region that resolves to countries counts its own markets only', async () => {
    const { controller } = controllerFor();

    await expect(controller.getStats(regionLead(['mekong']))).resolves.toEqual({
      by_status: { active: 2, paused: 1, expired: 1 },
      total_revenue: 158,
    });
    const plans = (await controller.getPlans(regionLead(['mekong']))) as Doc[];
    expect(countsByName(plans)).toEqual({ Pro: 2, Spare: 0, Plus: 0 });
  });
});
