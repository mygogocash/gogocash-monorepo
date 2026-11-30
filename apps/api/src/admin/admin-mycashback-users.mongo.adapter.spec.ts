import { Types } from 'mongoose';

import { MongoAdminMyCashbackUsersAdapter } from './admin-mycashback-users.mongo.adapter';
import type { MyCashbackUsersCriteria } from './admin-mycashback-users.port';

/**
 * #6402 Part 12: each call `MongoAdminMyCashbackUsersAdapter` makes is the
 * call main's `AdminService` made, call for call: the same model, the same
 * filter (its text byte for byte, keys in main's order), projection, sort,
 * skip, limit, `maxTimeMS`, lean read and use of `.exec()` (main's methods
 * in `admin.service.ts`). The recorded routes
 * (`admin-mycashback-users.recorded.mongo.spec.ts`) pin the same commands
 * on the wire; this spec pins them in CI, where the real-MongoDB specs skip.
 *
 * The stand-in models log every call of a chain in order, `then` when the
 * query is awaited as it is, and answer what a test gives them.
 */
type Step = [string, ...unknown[]];

function standIn(answer: () => Promise<unknown> = async () => []) {
  const log: Step[] = [];
  const chain = (): Record<string, unknown> => {
    const query: Record<string, unknown> = {};
    for (const name of [
      'select',
      'sort',
      'skip',
      'limit',
      'lean',
      'maxTimeMS',
    ]) {
      query[name] = (...args: unknown[]) => {
        log.push([name, ...args]);
        return query;
      };
    }
    query.exec = () => {
      log.push(['exec']);
      return answer();
    };
    query.then = (
      onfulfilled: (value: unknown) => unknown,
      onrejected: (reason: unknown) => unknown,
    ) => {
      log.push(['then']);
      return answer().then(onfulfilled, onrejected);
    };
    return query;
  };
  const model: Record<string, unknown> = {};
  for (const name of [
    'findById',
    'findOne',
    'find',
    'countDocuments',
    'distinct',
    'aggregate',
  ]) {
    model[name] = (...args: unknown[]) => {
      log.push([name, ...args]);
      return chain();
    };
  }
  return { model, log };
}

function adapterOver(
  accounts = standIn(),
  members = standIn(),
): {
  adapter: MongoAdminMyCashbackUsersAdapter;
  accounts: ReturnType<typeof standIn>;
  members: ReturnType<typeof standIn>;
} {
  return {
    adapter: new MongoAdminMyCashbackUsersAdapter(
      accounts.model as never,
      members.model as never,
    ),
    accounts,
    members,
  };
}

/** A value with each ObjectId marked, so an id sent as text fails. */
function typed(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return { oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(typed);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, typed(item)]),
    );
  }
  return value;
}

const HEX = '6c12aa000000000000000005';
const OTHER = '6c12aa000000000000000006';
const MEMBER = '6c12bb000000000000000005';
const oid = (hex: string) => new Types.ObjectId(hex);
const NONE: MyCashbackUsersCriteria = {
  search: '',
  status: '',
  bannedFilter: '',
};
const regexOf = (text: string) =>
  ['email', 'phoneNumber', 'buyerId', 'firstName', 'lastName'].map((field) => ({
    [field]: { $regex: text, $options: 'i' },
  }));

/** The filter `find` received, after a list read. */
async function filterFor(criteria: MyCashbackUsersCriteria) {
  const { adapter, accounts } = adapterOver();
  await adapter.listMyCashbackUsers(criteria, 'newest', { skip: 0, limit: 1 });
  return accounts.log[0][1] as Record<string, unknown>;
}

describe('MongoAdminMyCashbackUsersAdapter call shapes (#6402 Part 12)', () => {
  describe("the accounts' filter, as main's buildMyCashbackUsersQuery built it", () => {
    it.each<[string, MyCashbackUsersCriteria, unknown]>([
      ['no criteria', NONE, {}],
      [
        'a search, every pattern character escaped',
        { ...NONE, search: 'a.*(+)' },
        { $or: regexOf('a\\.\\*\\(\\+\\)') },
      ],
      [
        'a search of 24 hex characters adds the id and the publisher id, as ObjectIds',
        { ...NONE, search: HEX.toUpperCase() },
        {
          $or: [
            ...regexOf(HEX.toUpperCase()),
            { _id: oid(HEX) },
            { publisherId: oid(HEX) },
          ],
        },
      ],
      [
        'a search of 12 characters adds no id',
        { ...NONE, search: 'abcdefghijkl' },
        { $or: regexOf('abcdefghijkl') },
      ],
      [
        "status 'active'",
        { ...NONE, status: 'active' },
        { banned: { $ne: true } },
      ],
      ["status 'banned'", { ...NONE, status: 'banned' }, { banned: true }],
      [
        "status 'linked', the ids as ObjectIds in the order given",
        { ...NONE, status: 'linked', linkedIds: [OTHER, HEX] },
        { _id: { $in: [oid(OTHER), oid(HEX)] } },
      ],
      [
        "status 'linked' with no link set: an empty $in",
        { ...NONE, status: 'linked' },
        { _id: { $in: [] } },
      ],
      [
        "status 'unlinked'",
        { ...NONE, status: 'unlinked', linkedIds: [HEX] },
        { _id: { $nin: [oid(HEX)] } },
      ],
      [
        "status 'unlinked' with no link set: an empty $nin",
        { ...NONE, status: 'unlinked' },
        { _id: { $nin: [] } },
      ],
      [
        'an unknown status and ban filter',
        { ...NONE, status: 'archived', bannedFilter: 'everyone' },
        {},
      ],
    ])('%s', async (_label, criteria, expected) => {
      const filter = await filterFor(criteria);
      expect(typed(filter)).toEqual(typed(expected));
      // Key order too: the wire carries the filter as main wrote it.
      expect(JSON.stringify(filter)).toBe(JSON.stringify(expected));
    });

    it("sets the keys in main's order: the search, the status's clause, then the ban filter, which keeps the place of a ban the status set", async () => {
      const searchFirst = await filterFor({
        search: 'ann',
        status: 'linked',
        bannedFilter: 'banned',
        linkedIds: [HEX],
      });
      expect(Object.keys(searchFirst)).toEqual(['$or', '_id', 'banned']);
      const replaced = await filterFor({
        search: '',
        status: 'banned',
        bannedFilter: 'active',
      });
      expect(JSON.stringify(replaced)).toBe('{"banned":{"$ne":true}}');
      const kept = await filterFor({
        search: 'ann',
        status: 'active',
        bannedFilter: 'banned',
      });
      expect(Object.keys(kept)).toEqual(['$or', 'banned']);
      expect(kept.banned).toBe(true);
    });
  });

  describe("each method sends main's one call", () => {
    it('findMemberById: users.findById(ObjectId).lean(), awaited as the query it is', async () => {
      const { adapter, accounts, members } = adapterOver();
      await adapter.findMemberById(MEMBER);
      expect(typed(members.log)).toEqual(
        typed([['findById', oid(MEMBER)], ['lean'], ['then']]),
      );
      expect(accounts.log).toEqual([]);
    });

    it("findMyCashbackUserById: usermycashbacks.findById(the id as given).select('-withdrawalPassword').lean().exec()", async () => {
      const { adapter, accounts, members } = adapterOver();
      await adapter.findMyCashbackUserById(HEX.toUpperCase());
      expect(accounts.log).toEqual([
        ['findById', HEX.toUpperCase()],
        ['select', '-withdrawalPassword'],
        ['lean'],
        ['exec'],
      ]);
      expect(members.log).toEqual([]);
    });

    it("findLinkOwnerMarket: users.findOne({ mycashback_linked_ids: ObjectId }).select('market').lean(), awaited as the query it is", async () => {
      const { adapter, accounts, members } = adapterOver();
      await adapter.findLinkOwnerMarket(HEX);
      expect(typed(members.log)).toEqual(
        typed([
          ['findOne', { mycashback_linked_ids: oid(HEX) }],
          ['select', 'market'],
          ['lean'],
          ['then'],
        ]),
      );
      expect(accounts.log).toEqual([]);
    });

    it.each(['', 'not-an-id', 'undefined', 'null', 'abcdefghijkl'])(
      'findLinkOwnerMarket: no call at all, and null, for a text the owner filter refuses (%p)',
      async (text) => {
        const { adapter, accounts, members } = adapterOver();
        await expect(adapter.findLinkOwnerMarket(text)).resolves.toBeNull();
        expect(members.log).toEqual([]);
        expect(accounts.log).toEqual([]);
      },
    );

    it("listMyCashbackUsersByBalance: usermycashbacks.aggregate(main's pipeline).exec()", async () => {
      const { adapter, accounts, members } = adapterOver();
      await adapter.listMyCashbackUsersByBalance(
        { ...NONE, status: 'active' },
        { skip: 5, limit: 5 },
      );
      const pipeline = [
        { $match: { banned: { $ne: true } } },
        {
          $addFields: {
            _balanceTotal: {
              $sum: {
                $map: {
                  input: { $ifNull: ['$balance', []] },
                  as: 'b',
                  in: { $ifNull: ['$$b.amount', 0] },
                },
              },
            },
          },
        },
        { $sort: { _balanceTotal: -1, createdAt: -1 } },
        { $skip: 5 },
        { $limit: 5 },
        {
          $project: {
            withdrawalPassword: 0,
            buyerToken: 0,
            _balanceTotal: 0,
          },
        },
      ];
      expect(accounts.log).toEqual([['aggregate', pipeline], ['exec']]);
      expect(JSON.stringify(accounts.log[0][1])).toBe(JSON.stringify(pipeline));
      expect(members.log).toEqual([]);
    });

    it.each<['name' | 'newest', Record<string, 1 | -1>]>([
      ['name', { firstName: 1, lastName: 1, email: 1 }],
      ['newest', { createdAt: -1 }],
    ])(
      "listMyCashbackUsers (%s): usermycashbacks.find(filter).select('-withdrawalPassword -buyerToken').sort(map).skip(n).limit(n).lean().exec()",
      async (sort, map) => {
        const { adapter, accounts, members } = adapterOver();
        await adapter.listMyCashbackUsers({ ...NONE, status: 'banned' }, sort, {
          skip: 20,
          limit: 20,
        });
        expect(accounts.log).toEqual([
          ['find', { banned: true }],
          ['select', '-withdrawalPassword -buyerToken'],
          ['sort', map],
          ['skip', 20],
          ['limit', 20],
          ['lean'],
          ['exec'],
        ]);
        expect(Object.keys(accounts.log[2][1] as object)).toEqual(
          Object.keys(map),
        );
        expect(members.log).toEqual([]);
      },
    );

    it('countMyCashbackUsers: usermycashbacks.countDocuments(filter).exec(), with no time limit', async () => {
      const { adapter, accounts, members } = adapterOver(
        standIn(async () => 3),
      );
      await expect(
        adapter.countMyCashbackUsers({ ...NONE, bannedFilter: 'banned' }),
      ).resolves.toBe(3);
      expect(accounts.log).toEqual([
        ['countDocuments', { banned: true }],
        ['exec'],
      ]);
      expect(members.log).toEqual([]);
    });

    it('countMyCashbackUsersWithin: usermycashbacks.countDocuments(filter).maxTimeMS(ms).exec()', async () => {
      const { adapter, accounts, members } = adapterOver(
        standIn(async () => 2),
      );
      await expect(
        adapter.countMyCashbackUsersWithin(
          { ...NONE, status: 'unlinked', linkedIds: [HEX] },
          5_000,
        ),
      ).resolves.toBe(2);
      expect(typed(accounts.log)).toEqual(
        typed([
          ['countDocuments', { _id: { $nin: [oid(HEX)] } }],
          ['maxTimeMS', 5_000],
          ['exec'],
        ]),
      );
      expect(members.log).toEqual([]);
    });

    it.each<[string, number | undefined, Step[]]>([
      [
        'no limit: no maxTimeMS',
        undefined,
        [['distinct', 'mycashback_linked_ids'], ['exec']],
      ],
      [
        'a limit: maxTimeMS(ms)',
        5_000,
        [['distinct', 'mycashback_linked_ids'], ['maxTimeMS', 5_000], ['exec']],
      ],
    ])(
      "listLinkedMyCashbackIds, %s: users.distinct('mycashback_linked_ids').exec()",
      async (_label, maxTimeMS, expected) => {
        const { adapter, accounts, members } = adapterOver();
        await adapter.listLinkedMyCashbackIds(maxTimeMS);
        expect(members.log).toEqual(expected);
        expect(accounts.log).toEqual([]);
      },
    );

    it('listLinkedMyCashbackIds answers each value as its text, a null or missing value left out, nothing dropped or merged', async () => {
      const raw = [
        oid(HEX),
        HEX,
        'synthetic-not-an-id',
        null,
        undefined,
        { _id: oid(OTHER) },
      ];
      const { adapter } = adapterOver(
        standIn(),
        standIn(async () => raw),
      );
      await expect(adapter.listLinkedMyCashbackIds()).resolves.toEqual([
        HEX,
        HEX,
        'synthetic-not-an-id',
        '[object Object]',
      ]);
    });

    it("findMembersLinkingAny: users.find({ mycashback_linked_ids: { $in: ObjectIds } }).select('mycashback_linked_ids').lean().exec()", async () => {
      const { adapter, accounts, members } = adapterOver();
      await adapter.findMembersLinkingAny([OTHER, HEX]);
      expect(typed(members.log)).toEqual(
        typed([
          ['find', { mycashback_linked_ids: { $in: [oid(OTHER), oid(HEX)] } }],
          ['select', 'mycashback_linked_ids'],
          ['lean'],
          ['exec'],
        ]),
      );
      expect(accounts.log).toEqual([]);
    });

    it("listMatchedMyCashbackUserIds: usermycashbacks.find(filter).select('_id').sort({ createdAt: -1, _id: -1 }).limit(n).maxTimeMS(ms).lean().exec(), each id as text", async () => {
      const { adapter, accounts, members } = adapterOver(
        standIn(async () => [{ _id: oid(HEX) }, { _id: oid(OTHER) }]),
      );
      await expect(
        adapter.listMatchedMyCashbackUserIds(
          { search: 'ann', status: '', bannedFilter: 'active' },
          { limit: 100, maxTimeMS: 5_000 },
        ),
      ).resolves.toEqual([HEX, OTHER]);
      expect(accounts.log).toEqual([
        ['find', { $or: regexOf('ann'), banned: { $ne: true } }],
        ['select', '_id'],
        ['sort', { createdAt: -1, _id: -1 }],
        ['limit', 100],
        ['maxTimeMS', 5_000],
        ['lean'],
        ['exec'],
      ]);
      expect(Object.keys(accounts.log[2][1] as object)).toEqual([
        'createdAt',
        '_id',
      ]);
      expect(members.log).toEqual([]);
    });
  });

  describe('starting order and failures', () => {
    type Call = [
      string,
      (adapter: MongoAdminMyCashbackUsersAdapter) => Promise<unknown>,
      'accounts' | 'members',
      boolean,
    ];
    const calls: Call[] = [
      ['findMemberById', (a) => a.findMemberById(MEMBER), 'members', false],
      [
        'findMyCashbackUserById',
        (a) => a.findMyCashbackUserById(HEX),
        'accounts',
        true,
      ],
      [
        'findLinkOwnerMarket',
        (a) => a.findLinkOwnerMarket(HEX),
        'members',
        false,
      ],
      [
        'listMyCashbackUsersByBalance',
        (a) => a.listMyCashbackUsersByBalance(NONE, { skip: 0, limit: 1 }),
        'accounts',
        true,
      ],
      [
        'listMyCashbackUsers',
        (a) => a.listMyCashbackUsers(NONE, 'newest', { skip: 0, limit: 1 }),
        'accounts',
        true,
      ],
      [
        'countMyCashbackUsers',
        (a) => a.countMyCashbackUsers(NONE),
        'accounts',
        true,
      ],
      [
        'countMyCashbackUsersWithin',
        (a) => a.countMyCashbackUsersWithin(NONE, 5_000),
        'accounts',
        true,
      ],
      [
        'listLinkedMyCashbackIds',
        (a) => a.listLinkedMyCashbackIds(5_000),
        'members',
        true,
      ],
      [
        'findMembersLinkingAny',
        (a) => a.findMembersLinkingAny([HEX]),
        'members',
        true,
      ],
      [
        'listMatchedMyCashbackUserIds',
        (a) =>
          a.listMatchedMyCashbackUserIds(
            { search: 'ann', status: '', bannedFilter: '' },
            { limit: 100, maxTimeMS: 5_000 },
          ),
        'accounts',
        true,
      ],
    ];

    it.each(calls)(
      '%s calls its model before it awaits anything (an exec starts at once), so reads started together keep their order',
      async (_name, call, side, execs) => {
        const parts = adapterOver();
        const pending = call(parts.adapter);
        const log = parts[side].log;
        expect(log.length).toBeGreaterThan(0);
        expect(log.some(([name]) => name === 'exec')).toBe(execs);
        await pending;
      },
    );

    it.each(calls)(
      "%s rejects with the store's own error, as the model threw it",
      async (_name, call, side) => {
        const failure = new Error('synthetic store failure');
        const failing = standIn(() => Promise.reject(failure));
        const parts =
          side === 'accounts'
            ? adapterOver(failing)
            : adapterOver(standIn(), failing);
        await expect(call(parts.adapter)).rejects.toBe(failure);
      },
    );

    it.each(calls)(
      '%s rejects, and does not throw at once, when the model throws as it is called',
      async (_name, call, side) => {
        const failure = new Error('synthetic thrown at once');
        const throwing = standIn();
        for (const name of Object.keys(throwing.model)) {
          throwing.model[name] = () => {
            throw failure;
          };
        }
        const parts =
          side === 'accounts'
            ? adapterOver(throwing)
            : adapterOver(standIn(), throwing);
        let pending: Promise<unknown> | undefined;
        expect(() => {
          pending = call(parts.adapter);
        }).not.toThrow();
        await expect(pending).rejects.toBe(failure);
      },
    );
  });
});
