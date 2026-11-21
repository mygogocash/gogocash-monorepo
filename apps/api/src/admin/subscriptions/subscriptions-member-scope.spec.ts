import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { SubscriptionsController } from './subscriptions.controller';
import { SubscriptionsService } from './subscriptions.service';
import { MongoSubscriptionPlansAdapter } from './subscription-plans.mongo.adapter';
import { MongoSubscriptionsAdapter } from './subscriptions.mongo.adapter';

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

/**
 * Equality as MongoDB sees it on a Mixed path: an ObjectId never equals its
 * own hex text, so a filter must name the form a row stores.
 */
const same = (a: unknown, b: unknown) =>
  a instanceof Types.ObjectId || b instanceof Types.ObjectId
    ? a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    : a === b;

/** A group key that keeps an ObjectId and its hex text apart. */
const groupKey = (value: unknown) =>
  value instanceof Types.ObjectId
    ? `oid:${String(value)}`
    : `raw:${String(value)}`;

/**
 * The users `_id` path is a real ObjectId path, so mongoose casts a filter's
 * `$in` there: 24-hex text becomes an ObjectId and anything else throws a
 * CastError (a 500 for the admin).
 */
function castUserIds(filter: Doc): Doc {
  const clause = filter._id as { $in?: unknown[] } | undefined;
  if (!clause?.$in) return filter;
  return {
    ...filter,
    _id: {
      $in: clause.$in.map((value) => {
        if (value instanceof Types.ObjectId) return value;
        if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
          return new Types.ObjectId(value);
        }
        throw new Error(
          `CastError: Cast to ObjectId failed for value "${String(value)}"`,
        );
      }),
    },
  };
}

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

function runPipeline(stored: Doc[], pipeline: Doc[]): Doc[] {
  let rows = stored.map((row) => ({ ...row }));
  for (const stage of pipeline) {
    const [name] = Object.keys(stage);
    const spec = stage[name] as Doc;
    if (name === '$match') {
      rows = rows.filter((row) => matches(row, spec));
    } else if (name === '$group') {
      // One row per distinct key (null groups everything), with `$sum`
      // accumulators: 1 counts, a `$path` adds its numbers.
      const { _id: keySpec, ...accumulators } = spec;
      const groups = new Map<string, { key: unknown; rows: Doc[] }>();
      for (const row of rows) {
        const value =
          typeof keySpec === 'string' ? row[keySpec.slice(1)] : null;
        const slot = groups.get(groupKey(value)) ?? { key: value, rows: [] };
        slot.rows.push(row);
        groups.set(groupKey(value), slot);
      }
      rows = [...groups.values()].map((group) => ({
        _id: group.key,
        ...Object.fromEntries(
          Object.entries(accumulators).map(([field, acc]) => {
            const sum = (acc as { $sum?: unknown }).$sum;
            if (sum === 1) return [field, group.rows.length];
            if (typeof sum === 'string' && sum.startsWith('$')) {
              return [field, 0]; // The plan join is not modelled: no price.
            }
            throw new Error(`unmodelled accumulator ${JSON.stringify(acc)}`);
          }),
        ),
      }));
    } else if (name === '$lookup' || name === '$unwind') {
      // The value frame's plan join is not modelled: no row is dropped or
      // added here, and no price is read.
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

/**
 * A populated `user_id`, as mongoose fills it: the member whose id equals the
 * stored value as text (populate keys its matches by `String(id)`, so a
 * hex-text id finds its member too), with the selected fields it stores, or
 * null when no member has that id.
 */
function populateMember(users: Doc[], stored: unknown, fields: string) {
  const member = users.find((user) => String(user._id) === String(stored));
  if (!member) return null;
  return Object.fromEntries(
    ['_id', ...fields.split(' ')]
      .filter((field) => field in member)
      .map((field) => [field, member[field]]),
  );
}

function build(extra: { users?: Doc[]; subscriptions?: Doc[] } = {}) {
  const users = [...USERS, ...(extra.users ?? [])];
  // Copies, so an action saved in one test never changes another's rows.
  const subscriptions = [...SUBSCRIPTIONS, ...(extra.subscriptions ?? [])].map(
    (row) => ({ ...row }),
  );
  const usersRead: Doc[] = [];
  const saves: Doc[] = [];
  const userModel = {
    find: jest.fn((filter: Doc) => {
      usersRead.push(filter);
      return query(() => {
        const cast = castUserIds(filter);
        return users.filter((user) => matches(user, cast));
      });
    }),
  };
  const subscriptionModel = {
    aggregate: jest.fn((pipeline: Doc[]) =>
      query(() => runPipeline(subscriptions, pipeline)),
    ),
    find: jest.fn((filter: Doc) =>
      query(() => subscriptions.filter((row) => matches(row, filter))),
    ),
    countDocuments: jest.fn((filter: Doc) =>
      query(() => subscriptions.filter((row) => matches(row, filter)).length),
    ),
    // `.lean()` (the detail) answers a plain row, its `user_id` populated
    // when asked; otherwise (an action) a document whose `save` writes its
    // fields back to the stored row. `user_id` is Mixed: never cast.
    findById: jest.fn((subscriptionId: unknown) => {
      let lean = false;
      let memberFields: string | null = null;
      const chain = {
        populate: jest.fn((path: string, fields: string) => {
          if (path === 'user_id') memberFields = fields;
          return chain;
        }),
        lean: jest.fn(() => {
          lean = true;
          return chain;
        }),
        exec: jest.fn(async () => {
          const row = subscriptions.find((stored) =>
            same(stored._id, subscriptionId),
          );
          if (!row) return null;
          if (lean) {
            return memberFields === null
              ? { ...row }
              : {
                  ...row,
                  user_id: populateMember(users, row.user_id, memberFields),
                };
          }
          // The methods are not enumerable, so a spread copies fields only.
          const doc: Doc = { ...row };
          Object.defineProperties(doc, {
            save: {
              value: jest.fn(async () => {
                saves.push({ ...doc });
                Object.assign(row, doc);
              }),
            },
            toObject: { value: () => ({ ...doc }) },
          });
          return doc;
        }),
      };
      return chain;
    }),
  };
  const subscriptionPlanModel = {
    find: jest.fn(() => query(() => [{ _id: PLAN, name: 'Pro', price: 79 }])),
  };
  const activity = { append: jest.fn(), appendRequired: jest.fn() };
  const service = new SubscriptionsService(
    new MongoUserReadAdapter(userModel as never),
    new MongoSubscriptionPlansAdapter(subscriptionPlanModel as never),
    new MongoSubscriptionsAdapter(subscriptionModel as never),
    activity as never,
    {} as never,
  );
  return {
    service,
    userModel,
    usersRead,
    subscriptionModel,
    subscriptions,
    saves,
    activity,
  };
}

/** The `_id` clause of one users read, or undefined when it has none. */
function idClause(filter: Doc): string[] | undefined {
  const clause = filter._id as { $in?: unknown[] } | undefined;
  return clause?.$in?.map(String);
}

const userIds = (rows: readonly unknown[]) =>
  rows.map((row) => String((row as Doc).user_id)).sort();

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
    expect(userIds(th.data)).toEqual(
      [TH_SUBSCRIBER, TH_SUBSCRIBER, TH_LEGACY].map(String).sort(),
    );
    expect(th.meta.total).toBe(3);

    const vn = await service.getSubscriptions({}, VN_ACCESS);
    expect(userIds(vn.data)).toEqual([String(VN_SUBSCRIBER)]);
  });

  it('a search keeps matching members only, within the admin’s markets', async () => {
    const { service } = build();

    const everywhere = await service.getSubscriptions(
      { search: 'somchai' },
      HQ_ACCESS,
    );
    expect(userIds(everywhere.data)).toEqual(
      [TH_SUBSCRIBER, TH_SUBSCRIBER, VN_SUBSCRIBER].map(String).sort(),
    );

    const vn = await service.getSubscriptions({ search: 'somchai' }, VN_ACCESS);
    expect(userIds(vn.data)).toEqual([String(VN_SUBSCRIBER)]);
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

    expect(userIds(page.data)).toEqual(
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
    expect(userIds(inside.data)).toEqual([String(TH_LEGACY)]);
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

describe('SubscriptionsService: a `user_id` stored in another form (Mixed path, #5514)', () => {
  // `Subscription.user_id` is a Mixed path (audit/mixed-object-id-paths.ts):
  // mongoose never casts it, so a row may hold the id as 24-hex text, or a
  // value that is no id at all.
  const TH_TEXT = id('a0', 6);
  const textUser: Doc = {
    _id: TH_TEXT,
    market: 'TH',
    email: 'mali@example.com',
  };
  const textRow: Doc = {
    _id: id('c0', 5),
    user_id: TH_TEXT.toHexString(),
    plan_id: PLAN,
    status: 'active',
  };
  const brokenRow: Doc = {
    _id: id('c0', 6),
    user_id: 'legacy-7',
    plan_id: PLAN,
    status: 'active',
  };

  it('a stored id that is no ObjectId never reaches the users read: no 500, and its row is left out as before', async () => {
    const { service, usersRead } = build({ subscriptions: [brokenRow] });

    await expect(service.getStats(TH_ACCESS)).resolves.toEqual({
      by_status: { active: 1, paused: 1, cancelled: 1 },
      total_revenue: 0,
    });
    const th = await service.getSubscriptions({}, TH_ACCESS);
    expect(th.meta.total).toBe(3);
    expect(userIds(th.data)).not.toContain('legacy-7');
    const vnPlans = await service.getPlans(VN_ACCESS);
    expect(vnPlans[0].subscriber_count).toBe(1);
    for (const filter of usersRead) {
      expect(idClause(filter)).not.toContain('legacy-7');
    }
  });

  it('a stored hex-text id is found by userId, and counts in its member’s market', async () => {
    const { service } = build({ users: [textUser], subscriptions: [textRow] });
    const hex = TH_TEXT.toHexString();

    const byId = await service.getSubscriptions({ userId: hex });
    expect(userIds(byId.data)).toEqual([hex]);

    const inTh = await service.getSubscriptions({ userId: hex }, TH_ACCESS);
    expect(userIds(inTh.data)).toEqual([hex]);
    const inVn = await service.getSubscriptions({ userId: hex }, VN_ACCESS);
    expect(inVn.data).toEqual([]);

    const th = await service.getSubscriptions({}, TH_ACCESS);
    expect(th.meta.total).toBe(4);
    expect(userIds(th.data)).toContain(hex);
  });
});

/*
 * #5570: the detail and every action (cancel, pause, resume, extend) hold to
 * the admin's markets as the list does: the member is read by the stored
 * `user_id`, in either form, and a member with no market stored is read as
 * the home market (TH). Anything else is refused with the out-of-scope 403
 * the other scoped admin routes answer, before anything is written.
 */
describe('SubscriptionsService: the detail and actions hold to the admin’s markets (#5570)', () => {
  const TH_ROW = String(id('c0', 1)); // TH_SUBSCRIBER, active
  const LEGACY_ROW = String(id('c0', 2)); // TH_LEGACY (no market), paused
  const VN_ROW = String(id('c0', 3)); // VN_SUBSCRIBER, active

  const NO_MARKETS: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: [] },
    countrySet: [],
  };

  /** A malformed scope: a country admin whose set claims every market. */
  const COUNTRY_CLAIMING_ALL: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: 'all',
  };

  // A member whose id the row stores as 24-hex text (the Mixed path).
  const HEX_MEMBER = id('a0', 7);
  const hexUser: Doc = {
    _id: HEX_MEMBER,
    market: 'TH',
    email: 'ploy@example.com',
  };
  const hexRow: Doc = {
    _id: id('c0', 8),
    user_id: HEX_MEMBER.toHexString(),
    plan_id: PLAN,
    status: 'active',
  };
  // A member who no longer exists, and a stored value that is no id.
  const goneRow: Doc = {
    _id: id('c0', 9),
    user_id: id('a0', 9),
    plan_id: PLAN,
    status: 'active',
  };
  const junkRow: Doc = {
    _id: id('c0', 10),
    user_id: 'legacy-7',
    plan_id: PLAN,
    status: 'active',
  };
  const withExtras = () =>
    build({ users: [hexUser], subscriptions: [hexRow, goneRow, junkRow] });

  /** The refusal a call answers: the out-of-scope 403, or a failed test. */
  async function refusal(call: Promise<unknown>) {
    const error = await call.then(
      () => {
        throw new Error('expected a refusal, got an answer');
      },
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getStatus()).toBe(403);
    expect((error as ForbiddenException).message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
  }

  const ACTIONS = ['cancel', 'pause', 'resume', 'extend'] as const;

  describe('performAction', () => {
    it.each(ACTIONS)(
      '%s: a Thailand admin is refused a Vietnam member’s subscription, before its status is checked, and nothing is written',
      async (action) => {
        const { service, subscriptions, saves, activity } = build();
        const before = subscriptions.map((row) => ({ ...row }));

        await refusal(service.performAction(VN_ROW, action, TH_ACCESS, 30));

        expect(saves).toEqual([]);
        expect(subscriptions).toEqual(before);
        expect(activity.append).not.toHaveBeenCalled();
        expect(activity.appendRequired).not.toHaveBeenCalled();
      },
    );

    it.each(ACTIONS)(
      '%s: a Vietnam admin is refused a Thailand member’s subscription, and one whose member has no market stored (read as Thailand)',
      async (action) => {
        const { service, subscriptions, saves } = build();
        const before = subscriptions.map((row) => ({ ...row }));

        await refusal(service.performAction(TH_ROW, action, VN_ACCESS, 30));
        await refusal(service.performAction(LEGACY_ROW, action, VN_ACCESS, 30));

        expect(saves).toEqual([]);
        expect(subscriptions).toEqual(before);
      },
    );

    it('a Thailand admin acts on its own members, one with no market stored included', async () => {
      const { service, saves } = build();

      await expect(
        service.performAction(TH_ROW, 'cancel', TH_ACCESS),
      ).resolves.toEqual(expect.objectContaining({ status: 'cancelled' }));
      await expect(
        service.performAction(LEGACY_ROW, 'resume', TH_ACCESS),
      ).resolves.toEqual(expect.objectContaining({ status: 'active' }));
      expect(saves).toHaveLength(2);
    });

    it('a Vietnam admin acts on a Vietnam member', async () => {
      const { service, saves } = build();

      await expect(
        service.performAction(VN_ROW, 'pause', VN_ACCESS),
      ).resolves.toEqual(expect.objectContaining({ status: 'paused' }));
      expect(saves).toHaveLength(1);
    });

    it('head office acts in every market, a missing member included, and reads no member', async () => {
      const { service, userModel, saves } = withExtras();

      for (const row of [TH_ROW, VN_ROW, String(goneRow._id)]) {
        await expect(
          service.performAction(row, 'cancel', HQ_ACCESS),
        ).resolves.toEqual(expect.objectContaining({ status: 'cancelled' }));
      }
      expect(saves).toHaveLength(3);
      expect(userModel.find).not.toHaveBeenCalled();
    });

    it('a member who no longer exists, or a stored id that is no id, is refused to a country admin; no 500, and the users read never sees the bad value', async () => {
      const { service, saves, usersRead } = withExtras();

      await refusal(
        service.performAction(String(goneRow._id), 'cancel', TH_ACCESS),
      );
      await refusal(
        service.performAction(String(junkRow._id), 'cancel', TH_ACCESS),
      );
      expect(saves).toEqual([]);
      for (const filter of usersRead) {
        expect(idClause(filter)).not.toContain('legacy-7');
      }
    });

    it('a member id stored as hex text is acted on in its member’s market only', async () => {
      const { service, saves } = withExtras();
      const row = String(hexRow._id);

      await refusal(service.performAction(row, 'cancel', VN_ACCESS));
      expect(saves).toEqual([]);
      await expect(
        service.performAction(row, 'cancel', TH_ACCESS),
      ).resolves.toEqual(expect.objectContaining({ status: 'cancelled' }));
    });

    it('an admin with no markets is refused', async () => {
      const { service, saves } = build();

      await refusal(service.performAction(TH_ROW, 'cancel', NO_MARKETS));
      expect(saves).toEqual([]);
    });

    it('a call with no scope is refused before the subscription is read', async () => {
      const { service, subscriptionModel } = build();

      await refusal(
        service.performAction(TH_ROW, 'cancel', undefined as never),
      );
      expect(subscriptionModel.findById).not.toHaveBeenCalled();
    });

    it('a country scope that claims every market is refused before the subscription is read, not read as head office', async () => {
      const { service, subscriptionModel, saves } = build();

      await refusal(
        service.performAction(VN_ROW, 'cancel', COUNTRY_CLAIMING_ALL),
      );
      expect(subscriptionModel.findById).not.toHaveBeenCalled();
      expect(saves).toEqual([]);
    });

    it('an unknown subscription is still 404 for a country admin', async () => {
      const { service } = build();

      await expect(
        service.performAction(String(id('c0', 99)), 'cancel', TH_ACCESS),
      ).rejects.toThrow('not found');
    });
  });

  describe('getDetail', () => {
    it('a Thailand admin is refused a Vietnam member’s subscription, and a Vietnam admin a Thailand one', async () => {
      const { service } = build();

      await refusal(service.getDetail(VN_ROW, TH_ACCESS));
      await refusal(service.getDetail(TH_ROW, VN_ACCESS));
      await refusal(service.getDetail(LEGACY_ROW, VN_ACCESS));
    });

    it('a Thailand admin reads its member with no market stored (read as Thailand), as the list shows it', async () => {
      const { service } = build();

      const detail = await service.getDetail(LEGACY_ROW, TH_ACCESS);

      expect(String(detail._id)).toBe(LEGACY_ROW);
      expect(detail.user_id).toEqual(
        expect.objectContaining({ email: 'nok@example.com' }),
      );
    });

    it('a member who no longer exists: refused to a country admin, read by head office', async () => {
      const { service } = withExtras();
      const row = String(goneRow._id);

      await refusal(service.getDetail(row, TH_ACCESS));
      await refusal(service.getDetail(row, VN_ACCESS));
      const detail = await service.getDetail(row, HQ_ACCESS);
      expect(String(detail._id)).toBe(row);
    });

    it('a member id stored as hex text is read in its member’s market only', async () => {
      const { service } = withExtras();
      const row = String(hexRow._id);

      await refusal(service.getDetail(row, VN_ACCESS));
      const detail = await service.getDetail(row, TH_ACCESS);
      expect(detail.user_id).toEqual(
        expect.objectContaining({ email: 'ploy@example.com' }),
      );
    });

    it('head office reads every market and reads no member beyond the populate', async () => {
      const { service, userModel } = build();

      for (const row of [TH_ROW, LEGACY_ROW, VN_ROW]) {
        const detail = await service.getDetail(row, HQ_ACCESS);
        expect(String(detail._id)).toBe(row);
      }
      expect(userModel.find).not.toHaveBeenCalled();
    });

    it('an admin with no markets is refused', async () => {
      const { service } = build();

      await refusal(service.getDetail(TH_ROW, NO_MARKETS));
    });

    it('a call with no scope, or a country scope that claims every market, is refused before the subscription is read, not read as head office', async () => {
      const { service, subscriptionModel } = build();

      await refusal(service.getDetail(VN_ROW, undefined as never));
      await refusal(service.getDetail(VN_ROW, COUNTRY_CLAIMING_ALL));
      expect(subscriptionModel.findById).not.toHaveBeenCalled();
    });
  });

  describe('SubscriptionsController: the detail and actions need the admin’s scope', () => {
    /** A request as AuthAdminGuard leaves it (jwt-auth-admin.guard.ts). */
    const signedIn = {
      user: {
        sub: '65f0c0ffee1234567890abce',
        username: 'ops',
        role: 'superadmin',
      },
    } as never;

    function controllerOver(access?: AdminGeoAccess) {
      const service = {
        performAction: jest.fn().mockResolvedValue({ status: 'paused' }),
        getDetail: jest.fn().mockResolvedValue({ _id: TH_ROW }),
      };
      const adminScope = access
        ? { resolveFromRequest: jest.fn().mockResolvedValue(access) }
        : undefined;
      const controller = new SubscriptionsController(
        service as never,
        adminScope as never,
      );
      return { service, adminScope, controller };
    }

    it.each([
      ['a Thailand admin', TH_ACCESS],
      ['head office', HQ_ACCESS],
    ])(
      '%s: an action and the detail resolve the scope from the request and hand it to the service',
      async (_who, access) => {
        const { service, adminScope, controller } = controllerOver(access);

        await controller.performAction(TH_ROW, 'extend', { days: 7 }, signedIn);
        await controller.getDetail(TH_ROW, signedIn);

        expect(adminScope?.resolveFromRequest).toHaveBeenCalledWith(signedIn);
        expect(service.performAction).toHaveBeenCalledWith(
          TH_ROW,
          'extend',
          access,
          7,
        );
        expect(service.getDetail).toHaveBeenCalledWith(TH_ROW, access);
      },
    );

    it('with no scope service, an action and the detail are refused, not read as head office', async () => {
      const { service, controller } = controllerOver();

      await refusal(controller.performAction(TH_ROW, 'cancel', {}, signedIn));
      await refusal(controller.getDetail(TH_ROW, signedIn));
      expect(service.performAction).not.toHaveBeenCalled();
      expect(service.getDetail).not.toHaveBeenCalled();
    });

    it('a session with no admin identity is refused before its scope is read', async () => {
      const { service, adminScope, controller } = controllerOver(TH_ACCESS);
      const anonymous = { user: { username: 'ops' } } as never;

      await expect(
        controller.performAction(TH_ROW, 'cancel', {}, anonymous),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        controller.getDetail(TH_ROW, anonymous),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(adminScope?.resolveFromRequest).not.toHaveBeenCalled();
      expect(service.performAction).not.toHaveBeenCalled();
      expect(service.getDetail).not.toHaveBeenCalled();
    });
  });
});
