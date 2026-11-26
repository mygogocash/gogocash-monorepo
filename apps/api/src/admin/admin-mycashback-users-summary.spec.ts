import { Types } from 'mongoose';

import { MongoAdminMyCashbackUsersAdapter } from './admin-mycashback-users.mongo.adapter';
import { AdminService } from './admin.service';
import { HQ_ACCESS, type AdminGeoAccess } from './scope/admin-geo-scope';

/*
 * #4361 (BE-02, page 24): the Linked, Not linked and Banned counts beside the
 * MyCashback users list. The fake collections evaluate the very filters the
 * service sends (and throw on any other operator), so each test runs the real
 * filter builder over stored accounts, for the rows and the counts alike.
 */

type Row = Record<string, unknown>;
type Frame = 'linked' | 'unlinked' | 'banned';
type ListQuery = {
  search?: string;
  status?: string;
  banned?: string;
  sort?: string;
  page?: number;
  limit?: number;
};

const NOW = new Date('2026-10-30T05:00:00.000Z');
const ASOF = '2026-10-30T05:00:00.000Z';
const FRAMES: Frame[] = ['linked', 'unlinked', 'banned'];
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const TH_AND_VN: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH', 'VN'] },
  countrySet: ['TH', 'VN'],
};
const EMPTY_ASSIGNMENT: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};
// A region admin: a region scope resolves to its countries, never 'all'.
const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN', 'MY', 'ID', 'PH', 'SG'],
};

const hex = (tail: string) => `66${'0'.repeat(20)}${tail}`;
const oid = (value: string) => new Types.ObjectId(value);
const [A1, A2, A3, A4, A5, A6] = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map(hex);
const account = (id: string, fields: Row): Row => ({ _id: oid(id), ...fields });

const ACCOUNTS: Row[] = [
  account(A1, {
    buyerId: 'B-1001',
    email: 'ann@example.com',
    phoneNumber: '0812345678',
    firstName: 'Ann',
    lastName: 'Lee',
    banned: false,
  }),
  account(A2, {
    buyerId: 'B-1002',
    email: 'anna@example.com',
    phoneNumber: '0822222222',
    firstName: 'Anna',
    lastName: 'Kim',
    banned: true,
  }),
  account(A3, {
    buyerId: 'B-1003',
    email: 'bob@example.com',
    phoneNumber: '0833333333',
    firstName: 'Bob',
    lastName: 'Ray',
    banned: false,
  }),
  account(A4, {
    buyerId: 'B-1004',
    email: 'annie@example.com',
    phoneNumber: '0844444444',
    firstName: 'Annie',
    lastName: 'Moe',
    banned: true,
  }),
  // No `banned` key: legacy accounts, which the list reads as active.
  account(A5, {
    buyerId: 'B-1005',
    email: 'zed@example.com',
    phoneNumber: '0855555555',
    firstName: 'Zed',
    lastName: 'Hanna',
  }),
  account(A6, {
    buyerId: 'B-1006',
    email: 'kit@example.com',
    phoneNumber: '0866666666',
    firstName: 'Kit',
    lastName: 'Po',
  }),
];

// The GoGoCash side links A1, A2 and A5. The last user holds legacy values
// that the linked-id read drops, as it does for the list.
const USERS: Row[] = [
  { mycashback_linked_ids: [oid(A1), oid(A2)] },
  { mycashback_linked_ids: [oid(A5)] },
  { mycashback_linked_ids: [] },
  { mycashback_linked_ids: ['not-an-object-id', null] },
];

// As MongoDB: ids compare by value; a missing field equals nothing.
const sameValue = (a: unknown, b: unknown): boolean =>
  a instanceof Types.ObjectId || b instanceof Types.ObjectId
    ? String(a) === String(b)
    : a === b;

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    const value = row[key];
    if (
      condition === null ||
      typeof condition !== 'object' ||
      condition instanceof Types.ObjectId
    ) {
      return sameValue(value, condition);
    }
    const operators = condition as Row;
    return Object.entries(operators).every(([op, arg]) => {
      switch (op) {
        case '$in':
          return (arg as unknown[]).some((item) => sameValue(value, item));
        case '$nin':
          return !(arg as unknown[]).some((item) => sameValue(value, item));
        case '$ne':
          return !sameValue(value, arg);
        case '$regex':
          return (
            typeof value === 'string' &&
            new RegExp(arg as string, String(operators.$options ?? '')).test(
              value,
            )
          );
        case '$options':
          return true;
        default:
          throw new Error(`fake: unsupported operator ${op}`);
      }
    });
  });
}

type Bounded<T> = {
  bound?: number;
  maxTimeMS: jest.Mock;
  exec: () => Promise<T>;
};

// What a Mongoose query answers: maxTimeMS() records the bound and returns
// the same query; exec() resolves the result.
function bounded<T>(answer: () => Promise<T>): Bounded<T> {
  const query: Bounded<T> = {
    maxTimeMS: jest.fn((ms: number) => {
      query.bound = ms;
      return query;
    }),
    exec: answer,
  };
  return query;
}

function makeService(accounts: Row[] = ACCOUNTS, users: Row[] = USERS) {
  const chainOf = (rows: Row[]) => {
    const chain = {
      select: () => chain,
      sort: () => chain,
      skip: () => chain,
      limit: () => chain,
      lean: () => chain,
      exec: async () => rows,
    };
    return chain;
  };
  const linkedOf = (user: Row) =>
    (user.mycashback_linked_ids as unknown[] | undefined) ?? [];
  const userMyCashbackModel = {
    find: jest.fn((filter: Row) =>
      chainOf(accounts.filter((row) => matches(row, filter))),
    ),
    countDocuments: jest.fn((filter: Row) =>
      bounded(
        async () => accounts.filter((row) => matches(row, filter)).length,
      ),
    ),
    aggregate: jest.fn(() => {
      throw new Error('fake: unexpected aggregate');
    }),
  };
  const userModel = {
    // As MongoDB: every distinct value in the users' arrays, legacy nulls and
    // strings included (the service drops what is not an id).
    distinct: jest.fn((field: string) =>
      bounded(async () => {
        if (field !== 'mycashback_linked_ids') {
          throw new Error(`fake: unexpected distinct ${field}`);
        }
        const seen = new Map<string, unknown>();
        for (const user of users) {
          for (const value of linkedOf(user)) seen.set(String(value), value);
        }
        return [...seen.values()];
      }),
    ),
    // The list stamps each listed account with whether a user links to it.
    find: jest.fn((filter: { mycashback_linked_ids?: { $in?: unknown[] } }) => {
      const wanted = (filter.mycashback_linked_ids?.$in ?? []).map(String);
      return chainOf(
        users.filter((user) =>
          linkedOf(user).some((id) => wanted.includes(String(id))),
        ),
      );
    }),
  };
  const service = Object.create(AdminService.prototype) as AdminService;
  // #6402 Part 12: the real adapter over the same stand-ins.
  Object.assign(service as unknown as Row, {
    myCashbackUsers: new MongoAdminMyCashbackUsersAdapter(
      userMyCashbackModel as never,
      userModel as never,
    ),
    userModel,
  });
  return { service, userMyCashbackModel, userModel };
}

const countsOf = async (
  service: AdminService,
  query: ListQuery,
  access: AdminGeoAccess = HQ_ACCESS,
) => (await service.myCashbackUsersSummary(query, access, NOW)).summary.counts;

// One read through `find`, with every option the service chained on it.
type Read = {
  filter: Row;
  select?: unknown;
  sort?: Record<string, 1 | -1>;
  skip?: number;
  limit?: number;
  lean?: boolean;
  maxTimeMS?: number;
};

// As MongoDB orders: a missing value sorts below any value, a date by its
// time and an id by its hex.
const sortable = (value: unknown): string =>
  value instanceof Date
    ? value.toISOString()
    : value === undefined || value === null
      ? ''
      : String(value);

// The accounts' `find` as MongoDB answers it: every option is recorded, and
// those that decide which rows come back (the order, the skip, the cap and
// an `_id` projection) are applied, so a read that loses its cap or its
// order fails here. With `fail`, the read times out.
function recordFinds(
  model: { find: jest.Mock },
  accounts: Row[],
  fail?: Error,
): Read[] {
  const reads: Read[] = [];
  model.find.mockImplementation((filter: Row) => {
    const read: Read = { filter };
    reads.push(read);
    const chain = {
      select: (fields: unknown) => {
        read.select = fields;
        return chain;
      },
      sort: (order: Record<string, 1 | -1>) => {
        read.sort = order;
        return chain;
      },
      skip: (count: number) => {
        read.skip = count;
        return chain;
      },
      limit: (count: number) => {
        read.limit = count;
        return chain;
      },
      lean: () => {
        read.lean = true;
        return chain;
      },
      maxTimeMS: (ms: number) => {
        read.maxTimeMS = ms;
        return chain;
      },
      exec: async () => {
        if (fail) throw fail;
        const order = Object.entries(read.sort ?? {});
        const rows = accounts
          .filter((row) => matches(row, filter))
          .sort((a, b) => {
            for (const [key, direction] of order) {
              const [x, y] = [sortable(a[key]), sortable(b[key])];
              if (x !== y) return x < y ? -direction : direction;
            }
            return 0;
          });
        const from = read.skip ?? 0;
        const shown = rows.slice(
          from,
          read.limit === undefined ? undefined : from + read.limit,
        );
        return read.select === '_id'
          ? shown.map(({ _id }) => ({ _id }))
          : shown;
      },
    };
    return chain;
  });
  return reads;
}

// 105 accounts a search for "member" matches, stored oldest first a minute
// apart, except that the two newest were made in the same minute.
const MANY_IDS = Array.from({ length: 105 }, (_, n) =>
  hex(n.toString(16).padStart(2, '0')),
);
const MANY: Row[] = MANY_IDS.map((id, n) =>
  account(id, {
    buyerId: `B-2${String(n).padStart(3, '0')}`,
    email: `member${n}@example.com`,
    firstName: 'Member',
    lastName: `No ${n}`,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, Math.min(n, 103))),
  }),
);

describe('AdminService.myCashbackUsersSummary (#4361)', () => {
  it('answers one block: the Linked, Not linked and Banned counts of the whole list', async () => {
    const { service } = makeService();
    const answer = await service.myCashbackUsersSummary({}, HQ_ACCESS, NOW);
    expect(answer).toEqual({
      summary: {
        counts: { linked: 3, unlinked: 3, banned: 2 },
        totals: {},
        items: {},
        asOf: ASOF,
      },
    });
    expect(Object.keys(answer.summary.counts)).toEqual(FRAMES);
  });

  it.each(['linked', 'unlinked', 'banned', 'active', ''])(
    'drops only the status filter, so picking a frame (%p) never zeroes the others',
    async (status) => {
      const { service } = makeService();
      await expect(
        countsOf(service, { search: 'ann', status }),
      ).resolves.toEqual({ linked: 3, unlinked: 1, banned: 2 });
    },
  );

  it('ignores paging and sort, and reads no rows', async () => {
    const { service, userMyCashbackModel } = makeService();
    const query: ListQuery = {
      search: 'ann',
      sort: 'balance',
      page: 3,
      limit: 1,
    };
    await expect(countsOf(service, query)).resolves.toEqual({
      linked: 3,
      unlinked: 1,
      banned: 2,
    });
    expect(userMyCashbackModel.find).not.toHaveBeenCalled();
    expect(userMyCashbackModel.aggregate).not.toHaveBeenCalled();
  });

  const SCENARIOS: Array<
    [string, AdminGeoAccess, ListQuery, Record<Frame, number>]
  > = [
    ['no filter', HQ_ACCESS, {}, { linked: 3, unlinked: 3, banned: 2 }],
    [
      'a search over email and name',
      HQ_ACCESS,
      { search: 'ann' },
      { linked: 3, unlinked: 1, banned: 2 },
    ],
    [
      'a phone search',
      HQ_ACCESS,
      { search: '0812' },
      { linked: 1, unlinked: 0, banned: 0 },
    ],
    [
      'an account ID search',
      HQ_ACCESS,
      { search: A3 },
      { linked: 0, unlinked: 1, banned: 0 },
    ],
    [
      'banned accounts only',
      HQ_ACCESS,
      { banned: 'banned' },
      { linked: 1, unlinked: 1, banned: 2 },
    ],
    [
      'active accounts only (the ban filter wins on Banned)',
      HQ_ACCESS,
      { banned: 'active' },
      { linked: 2, unlinked: 2, banned: 4 },
    ],
    [
      'a search and active only',
      HQ_ACCESS,
      { search: 'ann', banned: 'active' },
      { linked: 2, unlinked: 0, banned: 2 },
    ],
    [
      'a country admin',
      TH_ONLY,
      { search: 'ann' },
      { linked: 0, unlinked: 0, banned: 0 },
    ],
    [
      'a region admin',
      SEA_REGION,
      { search: 'ann' },
      { linked: 0, unlinked: 0, banned: 0 },
    ],
    [
      'a padded search, trimmed as the list trims it',
      HQ_ACCESS,
      { search: '  ann  ' },
      { linked: 3, unlinked: 1, banned: 2 },
    ],
  ];

  it.each(SCENARIOS)(
    'every count equals the total of the list its frame opens (%s)',
    async (_label, access, query, expected) => {
      const { service } = makeService();
      const counts = await countsOf(service, query, access);
      expect(counts).toEqual(expected);
      for (const frame of FRAMES) {
        const rows = await service.listMyCashbackUsers(
          { ...query, status: frame },
          access,
        );
        expect([frame, rows.pagination.total]).toEqual([frame, counts[frame]]);
      }
      // Linked and Not linked split every account the list shows.
      const all = await service.listMyCashbackUsers(query, access);
      expect(counts.linked + counts.unlinked).toBe(all.pagination.total);
    },
  );

  it("the list's ban filter wins over the Banned frame, as it does on the list", async () => {
    const { service } = makeService();
    const counts = await countsOf(service, { banned: 'active' });
    const rows = await service.listMyCashbackUsers(
      { status: 'banned', banned: 'active' },
      HQ_ACCESS,
    );
    expect(counts.banned).toBe(4);
    expect(rows.pagination.total).toBe(4);
    expect(rows.data.every((row) => (row as Row).banned !== true)).toBe(true);
  });

  it('counts each frame with the very filter the list reads that frame with', async () => {
    const query: ListQuery = { search: '  ANN  ', banned: 'active' };
    const rows = makeService();
    for (const status of FRAMES) {
      await rows.service.listMyCashbackUsers({ ...query, status }, HQ_ACCESS);
    }
    const counts = makeService();
    await counts.service.myCashbackUsersSummary(query, HQ_ACCESS, NOW);
    const listed = rows.userMyCashbackModel.find.mock.calls.map(([f]) => f);
    const counted = counts.userMyCashbackModel.countDocuments.mock.calls.map(
      ([f]) => f,
    );
    expect(counted).toHaveLength(3);
    expect(counted).toEqual(listed);
  });

  it('reads the linked ids once and each frame once, every read bounded at 5 s', async () => {
    const { service, userMyCashbackModel, userModel } = makeService();
    await service.myCashbackUsersSummary(
      { search: 'ann', banned: 'active' },
      HQ_ACCESS,
      NOW,
    );
    const linked = [oid(A1), oid(A2), oid(A5)];
    const search = [
      'email',
      'phoneNumber',
      'buyerId',
      'firstName',
      'lastName',
    ].map((field) => ({ [field]: { $regex: 'ann', $options: 'i' } }));
    expect(userModel.distinct.mock.calls).toEqual([['mycashback_linked_ids']]);
    expect(userModel.distinct.mock.results[0].value.bound).toBe(5_000);
    expect(userMyCashbackModel.countDocuments.mock.calls).toEqual([
      [{ $or: search, _id: { $in: linked }, banned: { $ne: true } }],
      [{ $or: search, _id: { $nin: linked }, banned: { $ne: true } }],
      [{ $or: search, banned: { $ne: true } }],
    ]);
    expect(
      userMyCashbackModel.countDocuments.mock.results.map(
        ({ value }) => value.bound,
      ),
    ).toEqual([5_000, 5_000, 5_000]);
    expect(userMyCashbackModel.find).not.toHaveBeenCalled();
    expect(userModel.find).not.toHaveBeenCalled();
  });

  it.each([
    ['one country', TH_ONLY],
    ['several countries', TH_AND_VN],
    ['an empty assignment', EMPTY_ASSIGNMENT],
    ['a region', SEA_REGION],
  ])(
    'head office only, like the list: %s counts nothing and reads nothing',
    async (_label, access) => {
      const { service, userMyCashbackModel, userModel } = makeService();
      await expect(
        service.myCashbackUsersSummary({ search: 'ann' }, access, NOW),
      ).resolves.toEqual({
        summary: {
          counts: { linked: 0, unlinked: 0, banned: 0 },
          totals: {},
          items: {},
          asOf: ASOF,
        },
      });
      expect(userModel.distinct).not.toHaveBeenCalled();
      expect(userMyCashbackModel.countDocuments).not.toHaveBeenCalled();
    },
  );

  it.each(['a frame count', 'the linked ids'])(
    'a read that times out (%s) fails the summary instead of answering a zero',
    async (which) => {
      const { service, userMyCashbackModel, userModel } = makeService();
      const timedOut = new Error('operation exceeded time limit');
      const fail = () => bounded<never>(() => Promise.reject(timedOut));
      if (which === 'the linked ids') {
        userModel.distinct.mockImplementation(fail);
      } else {
        userMyCashbackModel.countDocuments.mockImplementation(fail);
      }
      await expect(
        service.myCashbackUsersSummary({}, HQ_ACCESS, NOW),
      ).rejects.toBe(timedOut);
    },
  );

  it('cuts the search at 100 characters before building the filter, as the list does', async () => {
    const { service, userMyCashbackModel } = makeService();
    await service.myCashbackUsersSummary(
      { search: 'a'.repeat(150) },
      HQ_ACCESS,
      NOW,
    );
    const filters = userMyCashbackModel.countDocuments.mock.calls.map(
      ([filter]) => filter,
    );
    expect(filters).toHaveLength(3);
    for (const filter of filters) {
      expect(filter.$or).toContainEqual({
        email: { $regex: 'a'.repeat(100), $options: 'i' },
      });
    }
  });
});

/*
 * #4361, owner call of 31 Oct 2026: a searched view of the counts names the
 * accounts it matched in its read row, as the list's row names the accounts
 * it showed.
 */
describe('AdminService.myCashbackUsersMatchedIds (#4361)', () => {
  it.each(['linked', 'unlinked', 'banned', 'active', ''])(
    "names every frame's accounts whatever the status (%p): the list's rows for that search and ban filter",
    async (status) => {
      const { service, userMyCashbackModel } = makeService();
      recordFinds(userMyCashbackModel, ACCOUNTS);
      const query: ListQuery = { search: '  ANN  ', banned: 'active' };
      const ids = await service.myCashbackUsersMatchedIds(
        { ...query, status },
        HQ_ACCESS,
      );
      const listed = await service.listMyCashbackUsers(
        { ...query, limit: 100 },
        HQ_ACCESS,
      );
      const listedIds = listed.data.map((row) => String((row as Row)._id));
      expect([...ids].sort()).toEqual([A1, A5]);
      expect(listedIds.sort()).toEqual([A1, A5]);
    },
  );

  it.each(['banned', 'active'])(
    'drops the legacy status spelling (%p) when no ban filter is set: every frame, banned or not',
    async (status) => {
      const { service, userMyCashbackModel } = makeService();
      recordFinds(userMyCashbackModel, ACCOUNTS);
      const ids = await service.myCashbackUsersMatchedIds(
        { search: 'ann', status },
        HQ_ACCESS,
      );
      // Linked A1, A2 and A5 and Not linked A4; A2 and A4 are banned.
      expect([...ids].sort()).toEqual([A1, A2, A4, A5]);
    },
  );

  it('names at most the 100 newest, the largest list page and the most a read row keeps, the id breaking a tie, whatever page and sort the request asks for', async () => {
    const { service, userMyCashbackModel } = makeService(MANY);
    recordFinds(userMyCashbackModel, MANY);
    // The controller hands over the list's whole query, its paging and sort
    // included: a cut to the request's page size, a skip to its page, or the
    // list's name order (first name, last name, email) fails here.
    const query: ListQuery = {
      search: 'member',
      page: 2,
      limit: 12,
      sort: 'name',
    };
    await expect(
      service.myCashbackUsersMatchedIds(query, HQ_ACCESS),
    ).resolves.toEqual(MANY_IDS.slice(5).reverse());
  });

  it('names the 100 newest by createdAt, not the 100 highest ids', async () => {
    // The id order and the date order disagree throughout: a higher id was
    // made earlier and the highest id first, so it is the 101st newest and
    // must not be named, and newest first is rising ids.
    const ids = Array.from({ length: 101 }, (_, n) =>
      hex(n.toString(16).padStart(2, '0')),
    );
    const rows = ids.map((id, n) =>
      account(id, {
        email: `member${n}@example.com`,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, n === 100 ? 0 : 101 - n)),
      }),
    );
    const { service, userMyCashbackModel } = makeService(rows);
    recordFinds(userMyCashbackModel, rows);
    await expect(
      service.myCashbackUsersMatchedIds({ search: 'member' }, HQ_ACCESS),
    ).resolves.toEqual(ids.slice(0, 100));
  });

  it('reads ids only, lean, newest first, at most 100 and bounded at 5 s, and nothing else', async () => {
    const { service, userMyCashbackModel, userModel } = makeService();
    const reads = recordFinds(userMyCashbackModel, ACCOUNTS);
    await service.myCashbackUsersMatchedIds(
      { search: 'ann', banned: 'active' },
      HQ_ACCESS,
    );
    const search = [
      'email',
      'phoneNumber',
      'buyerId',
      'firstName',
      'lastName',
    ].map((field) => ({ [field]: { $regex: 'ann', $options: 'i' } }));
    // No `skip`: always the first matches, never a later page.
    expect(reads).toEqual([
      {
        filter: { $or: search, banned: { $ne: true } },
        select: '_id',
        sort: { createdAt: -1, _id: -1 },
        limit: 100,
        lean: true,
        maxTimeMS: 5_000,
      },
    ]);
    // `toEqual` ignores key order; MongoDB sorts by the first key first.
    expect(Object.keys(reads[0].sort ?? {})).toEqual(['createdAt', '_id']);
    expect(userMyCashbackModel.countDocuments).not.toHaveBeenCalled();
    expect(userModel.distinct).not.toHaveBeenCalled();
    expect(userModel.find).not.toHaveBeenCalled();
  });

  it.each<[string, ListQuery]>([
    ['no search', {}],
    ['a blank search, trimmed as the list trims it', { search: '   ' }],
    ['a ban filter alone', { banned: 'banned' }],
  ])('%s names nobody and reads nothing', async (_label, query) => {
    const { service, userMyCashbackModel } = makeService();
    recordFinds(userMyCashbackModel, ACCOUNTS);
    await expect(
      service.myCashbackUsersMatchedIds(query, HQ_ACCESS),
    ).resolves.toEqual([]);
    expect(userMyCashbackModel.find).not.toHaveBeenCalled();
  });

  it.each([
    ['one country', TH_ONLY],
    ['several countries', TH_AND_VN],
    ['an empty assignment', EMPTY_ASSIGNMENT],
    ['a region', SEA_REGION],
  ])(
    'head office only, like the list: %s names nobody and reads nothing',
    async (_label, access) => {
      const { service, userMyCashbackModel } = makeService();
      recordFinds(userMyCashbackModel, ACCOUNTS);
      await expect(
        service.myCashbackUsersMatchedIds({ search: 'ann' }, access),
      ).resolves.toEqual([]);
      expect(userMyCashbackModel.find).not.toHaveBeenCalled();
    },
  );

  it('a read that times out fails the view instead of naming nobody', async () => {
    const { service, userMyCashbackModel } = makeService();
    const timedOut = new Error('operation exceeded time limit');
    recordFinds(userMyCashbackModel, ACCOUNTS, timedOut);
    await expect(
      service.myCashbackUsersMatchedIds({ search: 'ann' }, HQ_ACCESS),
    ).rejects.toBe(timedOut);
  });
});
