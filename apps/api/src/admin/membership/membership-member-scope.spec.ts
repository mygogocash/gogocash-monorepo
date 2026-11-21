import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { createRevenueCatOptions } from 'src/customer-billing/revenuecat.options';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../summary/admin-v2-summary';
import { MembershipController } from './membership.controller';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { MembershipService } from './membership.service';
import { MongoMembershipAdapter } from './membership.mongo.adapter';

/*
 * #5633: the GoGoPass member writes (change tier, cancel) and the membership
 * stats hold to the admin's markets, as the members list does. A crafted
 * request does not go through the list, so each write reads the member in
 * the admin's markets (`mergeMarketScope`: a member with no market stored is
 * read as the home market, Thailand) and refuses with the out-of-scope 403
 * before anything is written. These fakes answer the filters the service
 * sends, so each test checks the answer and what was (not) written.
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

const NO_MARKETS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

/** A malformed scope: a country admin whose set claims every market. */
const COUNTRY_CLAIMING_ALL: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: 'all',
};

const id = (kind: string, n: number) =>
  new Types.ObjectId(`${kind}${String(n).padStart(22, '0')}`);

const TIER = id('b0', 1);
const OTHER_TIER = id('b0', 2);

const TH_MEMBER = id('a0', 1);
const TH_LEGACY = id('a0', 2); // no market stored: the home market, TH
const VN_MEMBER = id('a0', 3);
const VN_STORE = id('a0', 4); // VN, GoGoPass bought in the store (RevenueCat)
const TH_STORE = id('a0', 5); // TH, GoGoPass bought in the store (RevenueCat)
const GONE = id('a0', 6); // a membership whose account no longer exists
const NOBODY = id('a0', 7); // no account and no membership

const USERS: Doc[] = [
  { _id: TH_MEMBER, market: 'TH' },
  { _id: TH_LEGACY },
  { _id: VN_MEMBER, market: 'VN' },
  { _id: VN_STORE, market: 'VN' },
  { _id: TH_STORE, market: 'TH' },
];

const THIS_MONTH = new Date();
const LAST_YEAR = new Date(THIS_MONTH.getFullYear() - 1, 0, 15);

const MEMBERSHIPS: Doc[] = [
  { user_id: TH_MEMBER, source: 'admin', createdAt: THIS_MONTH },
  { user_id: TH_LEGACY, source: null, createdAt: LAST_YEAR },
  { user_id: VN_MEMBER, source: 'admin', createdAt: THIS_MONTH },
  { user_id: VN_STORE, source: 'revenuecat', createdAt: LAST_YEAR },
  { user_id: TH_STORE, source: 'revenuecat', createdAt: LAST_YEAR },
  { user_id: GONE, source: 'admin', createdAt: LAST_YEAR },
].map((row, n) => ({
  _id: id('c0', n + 1),
  tier_id: TIER,
  status: 'active',
  ...row,
}));

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  return a === b;
}

function fieldMatches(value: unknown, clause: unknown): boolean {
  if (
    clause &&
    typeof clause === 'object' &&
    !(clause instanceof Types.ObjectId) &&
    !(clause instanceof Date)
  ) {
    return Object.entries(clause).every(([operator, operand]) => {
      switch (operator) {
        case '$in':
          // As MongoDB: null in an `$in` also matches a missing field.
          return (operand as unknown[]).some((option) =>
            option === null ? value == null : same(option, value),
          );
        case '$gte':
          return (
            value instanceof Date &&
            operand instanceof Date &&
            value.getTime() >= operand.getTime()
          );
        default:
          throw new Error(`unmodelled operator ${operator}`);
      }
    });
  }
  return same(value, clause);
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, clause]) => {
    if (key === '$and') {
      return (clause as Doc[]).every((branch) => matches(doc, branch));
    }
    if (key === '$or') {
      return (clause as Doc[]).some((branch) => matches(doc, branch));
    }
    if (key.startsWith('$')) throw new Error(`unmodelled operator ${key}`);
    return fieldMatches(doc[key], clause);
  });
}

function query<T>(result: () => T) {
  const chain = {
    exec: jest.fn(async () => result()),
    lean: jest.fn(() => chain),
    select: jest.fn(() => chain),
    populate: jest.fn(() => chain),
    session: jest.fn(() => chain),
    sort: jest.fn(() => chain),
    skip: jest.fn(() => chain),
    limit: jest.fn(() => chain),
    maxTimeMS: jest.fn(() => chain),
  };
  return chain;
}

function build() {
  const memberships = MEMBERSHIPS.map((row) => ({ ...row }));
  const usersRead: Doc[] = [];
  const writes: Doc[] = [];
  const firstMatch = (filter: Doc) => {
    usersRead.push(filter);
    return query(() => {
      const user = USERS.find((row) => matches(row, filter));
      return user ? { _id: user._id } : null;
    });
  };
  const userModel = {
    exists: jest.fn(firstMatch),
    findOne: jest.fn(firstMatch),
    find: jest.fn((filter: Doc) => {
      usersRead.push(filter);
      return query(() =>
        USERS.filter((row) => matches(row, filter)).map((row) => ({
          _id: row._id,
        })),
      );
    }),
  };
  const session = {
    withTransaction: jest.fn(async (work: () => Promise<unknown>) => work()),
    endSession: jest.fn(async () => undefined),
  };
  const membershipTierModel = {
    db: { startSession: jest.fn(async () => session) },
    updateOne: jest.fn((filter: Doc) => {
      writes.push({ fence: filter });
      return {
        exec: jest.fn(async () => ({
          acknowledged: true,
          matchedCount: [TIER, OTHER_TIER].some((tier) =>
            same(tier, filter._id),
          )
            ? 1
            : 0,
        })),
      };
    }),
  };
  const membershipModel = {
    findOneAndUpdate: jest.fn((filter: Doc, update: unknown) => {
      return query(() => {
        const row = memberships.find((stored) => matches(stored, filter));
        if (!row) return null;
        writes.push({ membership: row.user_id, update });
        const set = Array.isArray(update)
          ? (update[0] as { $set: Doc }).$set
          : (update as { $set: Doc }).$set;
        if ('tier_id' in set) row.tier_id = set.tier_id;
        if ('status' in set) row.status = set.status;
        return { ...row };
      });
    }),
    exists: jest.fn((filter: Doc) =>
      query(() => {
        const row = memberships.find((stored) => matches(stored, filter));
        return row ? { _id: row._id } : null;
      }),
    ),
    countDocuments: jest.fn((filter: Doc) =>
      query(() => memberships.filter((row) => matches(row, filter)).length),
    ),
    find: jest.fn((filter: Doc) =>
      query(() => memberships.filter((row) => matches(row, filter))),
    ),
  };
  const activity = { append: jest.fn(), appendRequired: jest.fn() };
  const service = new MembershipService(
    new MongoMembershipAdapter(
      userModel as never,
      membershipTierModel as never,
      membershipModel as never,
    ),
    activity as never,
    createRevenueCatOptions({}),
    new MongoTransactionAdapter(membershipTierModel.db as never),
  );
  return {
    service,
    userModel,
    usersRead,
    membershipModel,
    membershipTierModel,
    memberships,
    writes,
    activity,
  };
}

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

const hex = (value: Types.ObjectId) => value.toHexString();

/** Each member write, as the controller calls it. */
const WRITES = {
  changeTier: (
    service: MembershipService,
    member: Types.ObjectId,
    access: AdminGeoAccess,
  ) => service.changeTier(hex(member), hex(OTHER_TIER), access),
  cancelMembership: (
    service: MembershipService,
    member: Types.ObjectId,
    access: AdminGeoAccess,
  ) => service.cancelMembership(hex(member), 'customer request', access),
};
const WRITE_NAMES = Object.keys(WRITES) as (keyof typeof WRITES)[];

describe('MembershipService: change tier and cancel hold to the admin’s markets (#5633)', () => {
  it.each(WRITE_NAMES)(
    '%s: a Thailand admin is refused a Vietnam member, before anything is written',
    async (name) => {
      const { service, memberships, writes, activity } = build();
      const before = memberships.map((row) => ({ ...row }));

      await refusal(WRITES[name](service, VN_MEMBER, TH_ACCESS));

      expect(writes).toEqual([]);
      expect(memberships).toEqual(before);
      expect(activity.append).not.toHaveBeenCalled();
      expect(activity.appendRequired).not.toHaveBeenCalled();
    },
  );

  it.each(WRITE_NAMES)(
    '%s: a Vietnam admin is refused a Thailand member, and one with no market stored (read as Thailand)',
    async (name) => {
      const { service, memberships, writes } = build();
      const before = memberships.map((row) => ({ ...row }));

      await refusal(WRITES[name](service, TH_MEMBER, VN_ACCESS));
      await refusal(WRITES[name](service, TH_LEGACY, VN_ACCESS));

      expect(writes).toEqual([]);
      expect(memberships).toEqual(before);
    },
  );

  it.each(WRITE_NAMES)(
    '%s: a Thailand admin changes its own members, one with no market stored included',
    async (name) => {
      const { service, writes } = build();

      await expect(
        WRITES[name](service, TH_MEMBER, TH_ACCESS),
      ).resolves.toEqual(expect.objectContaining({ user_id: TH_MEMBER }));
      await expect(
        WRITES[name](service, TH_LEGACY, TH_ACCESS),
      ).resolves.toEqual(expect.objectContaining({ user_id: TH_LEGACY }));
      expect(writes.filter((write) => 'membership' in write)).toHaveLength(2);
    },
  );

  it.each(WRITE_NAMES)(
    '%s: a Vietnam admin changes a Vietnam member',
    async (name) => {
      const { service } = build();

      await expect(
        WRITES[name](service, VN_MEMBER, VN_ACCESS),
      ).resolves.toEqual(expect.objectContaining({ user_id: VN_MEMBER }));
    },
  );

  it.each(WRITE_NAMES)(
    '%s: head office changes every market, a member whose account is gone included, and reads no member',
    async (name) => {
      const { service, userModel } = build();

      for (const member of [TH_MEMBER, VN_MEMBER, TH_LEGACY, GONE]) {
        await expect(WRITES[name](service, member, HQ_ACCESS)).resolves.toEqual(
          expect.objectContaining({ user_id: member }),
        );
      }
      expect(userModel.exists).not.toHaveBeenCalled();
      expect(userModel.findOne).not.toHaveBeenCalled();
      expect(userModel.find).not.toHaveBeenCalled();
    },
  );

  it.each(WRITE_NAMES)(
    '%s: a member whose account no longer exists, or who has none at all, is refused to a country admin (not 404)',
    async (name) => {
      const { service, writes } = build();

      await refusal(WRITES[name](service, GONE, TH_ACCESS));
      await refusal(WRITES[name](service, NOBODY, TH_ACCESS));
      expect(writes).toEqual([]);
    },
  );

  it.each(WRITE_NAMES)(
    '%s: head office still gets 404 for a member with no membership',
    async (name) => {
      const { service } = build();

      await expect(
        WRITES[name](service, NOBODY, HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
    },
  );

  it.each(WRITE_NAMES)(
    '%s: a store-bought membership is still 409 in the admin’s markets, and the out-of-scope 403 elsewhere',
    async (name) => {
      const { service, writes } = build();

      await expect(
        WRITES[name](service, TH_STORE, TH_ACCESS),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        WRITES[name](service, VN_STORE, HQ_ACCESS),
      ).rejects.toBeInstanceOf(ConflictException);
      await refusal(WRITES[name](service, VN_STORE, TH_ACCESS));
      expect(writes.filter((write) => 'membership' in write)).toEqual([]);
    },
  );

  it.each(WRITE_NAMES)(
    '%s: an admin with no markets is refused',
    async (name) => {
      const { service, writes } = build();

      await refusal(WRITES[name](service, TH_MEMBER, NO_MARKETS));
      expect(writes).toEqual([]);
    },
  );

  it.each(WRITE_NAMES)(
    '%s: a call with no scope, or a country scope that claims every market, is refused before anything is read, not read as head office',
    async (name) => {
      const { service, userModel, membershipModel, writes } = build();

      await refusal(WRITES[name](service, VN_MEMBER, undefined as never));
      await refusal(WRITES[name](service, VN_MEMBER, COUNTRY_CLAIMING_ALL));

      expect(userModel.exists).not.toHaveBeenCalled();
      expect(userModel.findOne).not.toHaveBeenCalled();
      expect(membershipModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
    },
  );
});

describe('MembershipService: the stats count the admin’s markets, as the list lists them (#5633)', () => {
  // Active: TH_MEMBER, VN_MEMBER (new this month), TH_LEGACY, VN_STORE,
  // TH_STORE and GONE (earlier).
  it('head office counts every market', async () => {
    const { service, userModel } = build();

    await expect(service.getStats(HQ_ACCESS)).resolves.toEqual({
      active_memberships: 6,
      new_this_month: 2,
    });
    expect(userModel.find).not.toHaveBeenCalled();
  });

  it('a Thailand admin counts Thailand members, one with no market stored included', async () => {
    const { service } = build();

    await expect(service.getStats(TH_ACCESS)).resolves.toEqual({
      active_memberships: 3,
      new_this_month: 1,
    });
  });

  it('a Vietnam admin counts Vietnam members only', async () => {
    const { service } = build();

    await expect(service.getStats(VN_ACCESS)).resolves.toEqual({
      active_memberships: 2,
      new_this_month: 1,
    });
  });

  it('counts the members the list lists, for the same admin', async () => {
    const { service } = build();

    for (const access of [TH_ACCESS, VN_ACCESS]) {
      const stats = await service.getStats(access);
      const list = await service.getMembers({ status: 'active' }, access);
      expect(stats.active_memberships).toBe(list.meta.total);
    }
  });

  it.each([
    ['head office', HQ_ACCESS],
    ['a Thailand admin', TH_ACCESS],
  ])(
    '%s: the member read and both counts are bounded as the membership counts are',
    async (_who, access) => {
      const { service, userModel, membershipModel } = build();

      await service.getStats(access);

      const reads = [
        ...userModel.find.mock.results,
        ...membershipModel.countDocuments.mock.results,
      ].map((result) => result.value as ReturnType<typeof query>);
      expect(membershipModel.countDocuments).toHaveBeenCalledTimes(2);
      expect(userModel.find).toHaveBeenCalledTimes(
        access === HQ_ACCESS ? 0 : 1,
      );
      for (const read of reads) {
        expect(read.maxTimeMS).toHaveBeenCalledWith(
          ADMIN_V2_SUMMARY_MAX_TIME_MS,
        );
      }
    },
  );

  it('an admin with no markets counts nothing, and reads nothing', async () => {
    const { service, userModel, membershipModel } = build();

    await expect(service.getStats(NO_MARKETS)).resolves.toEqual({
      active_memberships: 0,
      new_this_month: 0,
    });
    expect(userModel.find).not.toHaveBeenCalled();
    expect(membershipModel.countDocuments).not.toHaveBeenCalled();
  });

  it('a call with no scope, or a country scope that claims every market, is refused, not counted as head office', async () => {
    const { service, membershipModel } = build();

    await refusal(service.getStats(undefined as never));
    await refusal(service.getStats(COUNTRY_CLAIMING_ALL));
    expect(membershipModel.countDocuments).not.toHaveBeenCalled();
  });
});

describe('MembershipController: the member writes and the stats need the admin’s scope (#5633)', () => {
  /** A request as AuthAdminGuard leaves it (jwt-auth-admin.guard.ts). */
  const signedIn = {
    user: {
      sub: '65f0c0ffee1234567890abce',
      username: 'ops',
      role: 'superadmin',
    },
  } as never;
  const anonymous = { user: { username: 'ops' } } as never;
  const member = hex(VN_MEMBER);
  const tierId = hex(OTHER_TIER);

  function controllerOver(access?: AdminGeoAccess) {
    const service = {
      changeTier: jest.fn().mockResolvedValue({ user_id: VN_MEMBER }),
      cancelMembership: jest.fn().mockResolvedValue({ user_id: VN_MEMBER }),
      getStats: jest
        .fn()
        .mockResolvedValue({ active_memberships: 1, new_this_month: 0 }),
    };
    const adminScope = access
      ? { resolveFromRequest: jest.fn().mockResolvedValue(access) }
      : undefined;
    const controller = new MembershipController(
      service as never,
      {} as never,
      adminScope as never,
    );
    return { service, adminScope, controller };
  }

  it.each([
    ['a Thailand admin', TH_ACCESS],
    ['head office', HQ_ACCESS],
  ])(
    '%s: change tier, cancel and the stats resolve the scope from the request and hand it to the service',
    async (_who, access) => {
      const { service, adminScope, controller } = controllerOver(access);

      await controller.changeTier(member, { tierId }, signedIn);
      await controller.cancelMembership(member, { reason: 'asked' }, signedIn);
      await controller.getStats(signedIn);

      expect(adminScope?.resolveFromRequest).toHaveBeenCalledWith(signedIn);
      expect(service.changeTier).toHaveBeenCalledWith(member, tierId, access);
      expect(service.cancelMembership).toHaveBeenCalledWith(
        member,
        'asked',
        access,
      );
      expect(service.getStats).toHaveBeenCalledWith(access);
    },
  );

  it('with no scope service, change tier, cancel and the stats are refused, not run as head office', async () => {
    const { service, controller } = controllerOver();

    await expect(
      controller.changeTier(member, { tierId }, signedIn),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.cancelMembership(member, { reason: 'asked' }, signedIn),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.getStats(signedIn)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(service.changeTier).not.toHaveBeenCalled();
    expect(service.cancelMembership).not.toHaveBeenCalled();
    expect(service.getStats).not.toHaveBeenCalled();
  });

  it('a session with no admin identity is refused before its scope is read', async () => {
    const { service, adminScope, controller } = controllerOver(TH_ACCESS);

    await expect(
      controller.changeTier(member, { tierId }, anonymous),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      controller.cancelMembership(member, { reason: 'asked' }, anonymous),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.getStats(anonymous)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(adminScope?.resolveFromRequest).not.toHaveBeenCalled();
    expect(service.changeTier).not.toHaveBeenCalled();
    expect(service.cancelMembership).not.toHaveBeenCalled();
    expect(service.getStats).not.toHaveBeenCalled();
  });
});
