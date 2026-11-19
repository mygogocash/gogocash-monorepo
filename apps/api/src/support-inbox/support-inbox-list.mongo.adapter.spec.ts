import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../admin/summary/admin-v2-summary';

import { MongoSupportInboxListAdapter } from './support-inbox-list.mongo.adapter';
import {
  SUPPORT_INBOX_COUNT_KEYS,
  SUPPORT_SEARCH_MAX_TIME_MS,
  type SupportInboxSearchCountQuery,
} from './support-inbox-list.port';
import {
  fakeSupportInboxListStore,
  type FakeInboxCall,
} from './testing/fake-support-inbox-list-store';

/**
 * #6468 Part 7a: what `MongoSupportInboxListAdapter` sends, pinned in CI. The
 * port contract reads answers, and an answer cannot show a read's `lean`
 * flag, a projection the mapping hides, the `$limit` of each source of the
 * paged list (the merged list is cut again), the search's `maxTimeMS`, or the
 * order of a command's keys (a sort's keys among them). The fake store logs
 * each read as it is sent, and each test here compares it with the command
 * `SupportInboxService` sent before the move, written out by hand, key order
 * included. The replica-set recordings of the route pin the same commands on
 * the wire. Part 7b adds the side-menu counts: each count's `maxTimeMS`, the
 * order of its stages and of the `$facet`'s keys, the members' `$limit`, and
 * that a model throwing at once still makes a count reject (#6804, L1).
 */

type Row = Record<string, unknown>;

/** A command as a string that keeps key order and tells ids, dates and text apart. */
function wire(value: unknown): string {
  const typed = (inner: unknown): unknown => {
    if (inner === undefined) return { $undefined: true };
    if (inner instanceof Types.ObjectId) return { $oid: inner.toHexString() };
    if (inner instanceof Date) return { $date: inner.toISOString() };
    if (Array.isArray(inner)) return inner.map(typed);
    if (inner !== null && typeof inner === 'object') {
      return Object.fromEntries(
        Object.entries(inner).map(([key, item]) => [key, typed(item)]),
      );
    }
    return inner;
  };
  return JSON.stringify(typed(value));
}

const hex = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const THREAD = (n: number) => hex('64e5', n);
const MEMBER = (n: number) => hex('64e4', n);
const AT = new Date('2026-11-15T04:00:00.000Z');

/** The scope stages for a set holding the home market: null and missing fold in. */
const SCOPE_TH = [
  { $match: { gogocash_user_id: { $ne: null } } },
  {
    $lookup: {
      from: 'users',
      localField: 'gogocash_user_id',
      foreignField: '_id',
      pipeline: [{ $project: { _id: 0, market: 1 } }],
      as: '_scope_user',
    },
  },
  {
    $match: { _scope_user: { $elemMatch: { market: { $in: ['TH', null] } } } },
  },
  { $project: { _scope_user: 0 } },
];

const searchStages = (pattern: string) => {
  const words = { $regex: pattern, $options: 'i' };
  return [
    {
      $lookup: {
        from: 'users',
        localField: 'gogocash_user_id',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 0, username: 1 } }],
        as: '_search_user',
      },
    },
    {
      $lookup: {
        from: 'support_messages',
        localField: '_id',
        foreignField: 'thread_id',
        pipeline: [
          { $match: { delivery_state: { $nin: ['pending', 'failed'] } } },
          { $sort: { createdAt: -1, _id: -1 } },
          { $limit: 1 },
          { $project: { _id: 0, body: 1 } },
        ],
        as: '_search_last',
      },
    },
    { $addFields: { _search_user_id: { $toString: '$gogocash_user_id' } } },
    {
      $match: {
        $or: [
          { '_search_user.username': words },
          { _search_user_id: words },
          { channel_user_id: words },
          { '_search_last.body': words },
        ],
      },
    },
    {
      $project: { _search_user: 0, _search_last: 0, _search_user_id: 0 },
    },
  ];
};

/** The paged list's pipeline, as the service built it before the move. */
function pagePipeline(options: {
  match?: Row;
  cursor?: { at: Date; id: string };
  scope?: Row[];
  search?: Row[];
  limit: number;
}): Row[] {
  const branch = (field: string, source: Row): Row[] => [
    {
      $match: {
        ...(options.match ?? {}),
        ...source,
        ...(options.cursor
          ? {
              $or: [
                { [field]: { $lt: options.cursor.at } },
                {
                  [field]: options.cursor.at,
                  _id: { $lt: new Types.ObjectId(options.cursor.id) },
                },
              ],
            }
          : {}),
      },
    },
    { $sort: { [field]: -1, _id: -1 } },
    ...(options.scope ?? []),
    ...(options.search ?? []),
    { $limit: options.limit },
  ];
  return [
    ...branch('last_message_at', { last_message_at: { $ne: null } }),
    {
      $unionWith: {
        coll: 'support_threads',
        pipeline: branch('last_inbound_at', { last_message_at: null }),
      },
    },
    {
      $addFields: {
        sort_at: { $ifNull: ['$last_message_at', '$last_inbound_at'] },
      },
    },
    { $sort: { sort_at: -1, _id: -1 } },
    { $limit: options.limit },
  ];
}

/** The newest-message pipeline for one kind's match. */
function newestPipeline(ids: string[], match: Row): Row[] {
  return [
    { $match: { _id: { $in: ids.map((id) => new Types.ObjectId(id)) } } },
    {
      $lookup: {
        from: 'support_messages',
        localField: '_id',
        foreignField: 'thread_id',
        pipeline: [
          { $match: match },
          { $sort: { createdAt: -1, _id: -1 } },
          { $limit: 1 },
          {
            $project: {
              _id: 0,
              direction: 1,
              kind: 1,
              body: 1,
              topic: 1,
              attachment_ids: 1,
              createdAt: 1,
            },
          },
        ],
        as: '_latest',
      },
    },
    { $project: { _latest: 1 } },
  ];
}

describe('MongoSupportInboxListAdapter: the commands it sends (#6468 Part 7a)', () => {
  const store = fakeSupportInboxListStore();
  const adapter = () =>
    new MongoSupportInboxListAdapter(
      store.threads as never,
      store.users as never,
    );

  beforeEach(() => {
    store.reset();
    store.collections.support_threads.push({
      _id: new Types.ObjectId(THREAD(1)),
      channel: 'line_oa',
      channel_user_id: 'U-made-up-line-a',
      gogocash_user_id: new Types.ObjectId(MEMBER(1)),
      status: 'open',
      last_inbound_at: AT,
      last_message_at: AT,
    });
    store.collections.users.push({
      _id: new Types.ObjectId(MEMBER(1)),
      market: 'TH',
      username: 'made-up-name-a',
      email: 'made-up@example.invalid',
    });
  });

  const only = (): FakeInboxCall => {
    expect(store.calls).toHaveLength(1);
    return store.calls[0];
  };

  it('reads the head-office list with one lean find: no filter, newest last inbound first with no tie-break, at most the limit', async () => {
    const rows = await adapter().listNewestInbound({
      countrySet: 'all',
      limit: 37,
    });
    const call = only();
    expect(wire(call)).toBe(
      wire({
        collection: 'support_threads',
        op: 'find',
        filter: {},
        lean: true,
        sort: { last_inbound_at: -1 },
        limit: 37,
      }),
    );
    // Plain rows with hex ids, though a lean read answers ObjectIds.
    expect(rows.map((row) => row._id)).toEqual([THREAD(1)]);
    expect(rows[0].gogocash_user_id).toBe(MEMBER(1));
  });

  it("reads a country admin's legacy list with one aggregate: the scope, then newest last inbound first with no tie-break, then the limit, and no options", async () => {
    await adapter().listNewestInbound({ countrySet: ['TH'], limit: 12 });
    const call = only();
    expect(call.op).toBe('aggregate');
    expect('options' in call).toBe(false);
    expect(wire(call.pipeline)).toBe(
      wire([...SCOPE_TH, { $sort: { last_inbound_at: -1 } }, { $limit: 12 }]),
    );
  });

  it('folds no market into a set without the home market', async () => {
    await adapter().listNewestInbound({ countrySet: ['VN', 'MY'], limit: 3 });
    expect(wire(only().pipeline?.[2])).toBe(
      wire({
        $match: {
          _scope_user: { $elemMatch: { market: { $in: ['VN', 'MY'] } } },
        },
      }),
    );
  });

  it('reads the paged list as two index-ordered sources, each cut at the limit, merged and cut again, with no options', async () => {
    await adapter().listPage({ countrySet: 'all', limit: 31 });
    const call = only();
    expect('options' in call).toBe(false);
    expect(wire(call.pipeline)).toBe(wire(pagePipeline({ limit: 31 })));
  });

  it('puts the channel, the statuses, the source and the cursor in each source, in that order, with the cursor id as an ObjectId', async () => {
    await adapter().listPage({
      countrySet: 'all',
      channel: 'line_oa',
      statuses: ['open', 'awaiting_draft'],
      before: { at: AT, id: THREAD(9) },
      limit: 3,
    });
    expect(wire(only().pipeline)).toBe(
      wire(
        pagePipeline({
          match: {
            channel: 'line_oa',
            status: { $in: ['open', 'awaiting_draft'] },
          },
          cursor: { at: AT, id: THREAD(9) },
          limit: 3,
        }),
      ),
    );
  });

  it('sends no channel for an empty one, and an empty status list as it is', async () => {
    await adapter().listPage({
      countrySet: 'all',
      channel: '',
      statuses: [],
      limit: 3,
    });
    expect(wire(only().pipeline)).toBe(
      wire(pagePipeline({ match: { status: { $in: [] } }, limit: 3 })),
    );
  });

  it("puts a country admin's scope after each source's sort and before its limit", async () => {
    await adapter().listPage({ countrySet: ['TH'], limit: 5 });
    expect(wire(only().pipeline)).toBe(
      wire(pagePipeline({ scope: SCOPE_TH, limit: 5 })),
    );
  });

  it('puts the search after the scope in each source, escapes its words, and caps only a searched read at 5 s', async () => {
    await adapter().listPage({
      countrySet: ['TH'],
      search: '(order #12)?',
      limit: 5,
    });
    const call = only();
    expect(wire(call.pipeline)).toBe(
      wire(
        pagePipeline({
          scope: SCOPE_TH,
          search: searchStages('\\(order #12\\)\\?'),
          limit: 5,
        }),
      ),
    );
    expect(call.options).toEqual({ maxTimeMS: 5_000 });
    expect(SUPPORT_SEARCH_MAX_TIME_MS).toBe(5_000);
    // An empty search is no search: no stages and no cap.
    store.calls.length = 0;
    await adapter().listPage({ countrySet: 'all', search: '', limit: 5 });
    expect('options' in only()).toBe(false);
    expect(wire(only().pipeline)).toBe(wire(pagePipeline({ limit: 5 })));
  });

  it.each([
    ['delivered', { delivery_state: { $nin: ['pending', 'failed'] } }],
    [
      'topic_tap',
      { direction: 'inbound', kind: 'topic', topic: { $ne: null } },
    ],
    ['member_message', { direction: 'inbound' }],
  ] as const)(
    'reads the newest %s message of each chat with one aggregate, the chat ids as ObjectIds, and no options',
    async (kind, match) => {
      await adapter().newestMessagePerThread([THREAD(1), THREAD(2)], kind);
      const call = only();
      expect('options' in call).toBe(false);
      expect(wire(call.pipeline)).toBe(
        wire(newestPipeline([THREAD(1), THREAD(2)], match)),
      );
    },
  );

  it('reads the usernames with one lean find of the ids asked for, as given, once each, with only the username', async () => {
    const rows = await adapter().usernamesByUserId([
      MEMBER(1),
      MEMBER(2),
      MEMBER(1),
      '',
    ]);
    const call = only();
    expect(wire(call)).toBe(
      wire({
        collection: 'users',
        op: 'find',
        filter: { _id: { $in: [MEMBER(1), MEMBER(2)] } },
        lean: true,
        select: { username: 1 },
      }),
    );
    expect(rows).toEqual([{ userId: MEMBER(1), username: 'made-up-name-a' }]);
    expectExactPortRow(rows[0], ['userId', 'username']);
  });

  it('sends nothing for no chat, no member, or only empty member ids', async () => {
    expect(await adapter().newestMessagePerThread([], 'delivered')).toEqual([]);
    expect(await adapter().usernamesByUserId([])).toEqual([]);
    expect(await adapter().usernamesByUserId(['', ''])).toEqual([]);
    expect(store.calls).toEqual([]);
  });

  // ---- #6468 Part 7b: the side-menu counts ----------------------------------

  /** One count's pipeline, as the service built it before the move. */
  const countPipeline = (match: Row, scope: Row[] = []): Row[] => [
    { $match: match },
    ...scope,
    { $count: 'threads' },
  ];

  /** The menu's filters with nothing picked, as the service sends them. */
  const MENU: SupportInboxSearchCountQuery['filters'] = {
    all: {},
    waiting: { statuses: ['open', 'awaiting_draft', 'draft_ready'] },
    in_app: { channel: 'in_app' },
    line_oa: { channel: 'line_oa' },
    messenger: { channel: 'messenger' },
  };

  /** The searched counts' pipeline, as the service built it before the move. */
  function searchedPipeline(options: {
    scope?: Row[];
    pattern: string;
    matches: Record<string, Row>;
    memberLimit: number;
  }): Row[] {
    const count = (match: Row) => [{ $match: match }, { $count: 'threads' }];
    return [
      ...(options.scope ?? []),
      ...searchStages(options.pattern),
      {
        $facet: {
          members: [
            { $match: { gogocash_user_id: { $ne: null } } },
            { $group: { _id: '$gogocash_user_id' } },
            { $sort: { _id: -1 } },
            { $limit: options.memberLimit },
          ],
          all: count(options.matches.all),
          waiting: count(options.matches.waiting),
          in_app: count(options.matches.in_app),
          line_oa: count(options.matches.line_oa),
          messenger: count(options.matches.messenger),
        },
      },
    ];
  }

  it('reads one count with one aggregate: the filter, then the scope, then one $count, capped at 5 s', async () => {
    const count = await adapter().countThreads({
      filter: { channel: 'line_oa', statuses: ['open', 'awaiting_draft'] },
      countrySet: ['TH'],
    });
    const call = only();
    expect(wire(call.pipeline)).toBe(
      wire(
        countPipeline(
          { channel: 'line_oa', status: { $in: ['open', 'awaiting_draft'] } },
          SCOPE_TH,
        ),
      ),
    );
    expect(wire(call.options)).toBe(wire({ maxTimeMS: 5_000 }));
    expect(ADMIN_V2_SUMMARY_MAX_TIME_MS).toBe(5_000);
    expect(count).toBe(1);
  });

  it('counts for head office with no scope stage, sends no channel for none or an empty one and an empty status list as it is, and answers 0 when no row comes back', async () => {
    expect(
      await adapter().countThreads({ filter: {}, countrySet: 'all' }),
    ).toBe(1);
    expect(wire(only().pipeline)).toBe(wire(countPipeline({})));
    store.calls.length = 0;
    expect(
      await adapter().countThreads({
        filter: { channel: '', statuses: [] },
        countrySet: 'all',
      }),
    ).toBe(0);
    expect(wire(only().pipeline)).toBe(
      wire(countPipeline({ status: { $in: [] } })),
    );
  });

  it("reads the searched counts with one aggregate: the scope, the search with its words escaped, then one $facet naming the members first and counting each item in the menu's order, capped at 5 s", async () => {
    await adapter().countSearchedThreads({
      countrySet: ['TH'],
      search: '(order #12)?',
      filters: {
        all: {},
        waiting: { statuses: ['open', 'awaiting_draft', 'draft_ready'] },
        in_app: { channel: 'in_app' },
        line_oa: { channel: 'line_oa', statuses: ['open'] },
        messenger: { channel: 'messenger', statuses: [] },
      },
      memberLimit: 7,
    });
    const call = only();
    expect(wire(call.pipeline)).toBe(
      wire(
        searchedPipeline({
          scope: SCOPE_TH,
          pattern: '\\(order #12\\)\\?',
          matches: {
            all: {},
            waiting: {
              status: { $in: ['open', 'awaiting_draft', 'draft_ready'] },
            },
            in_app: { channel: 'in_app' },
            line_oa: { channel: 'line_oa', status: { $in: ['open'] } },
            messenger: { channel: 'messenger', status: { $in: [] } },
          },
          memberLimit: 7,
        }),
      ),
    );
    expect(wire(call.options)).toBe(wire({ maxTimeMS: 5_000 }));
    expect(SUPPORT_INBOX_COUNT_KEYS).toEqual([
      'all',
      'waiting',
      'in_app',
      'line_oa',
      'messenger',
    ]);
  });

  it('sends no scope stage for head office, and answers the counts and the members as plain numbers and hex text only', async () => {
    const answer = await adapter().countSearchedThreads({
      countrySet: 'all',
      search: 'line-a',
      filters: MENU,
      memberLimit: 50,
    });
    expect(wire(only().pipeline)).toBe(
      wire(
        searchedPipeline({
          pattern: 'line-a',
          matches: {
            all: {},
            waiting: {
              status: { $in: ['open', 'awaiting_draft', 'draft_ready'] },
            },
            in_app: { channel: 'in_app' },
            line_oa: { channel: 'line_oa' },
            messenger: { channel: 'messenger' },
          },
          memberLimit: 50,
        }),
      ),
    );
    expect(answer).toEqual({
      counts: { all: 1, waiting: 1, in_app: 0, line_oa: 1, messenger: 0 },
      memberIds: [MEMBER(1)],
    });
    expectExactPortRow(answer, ['counts', 'memberIds']);
  });

  it('answers 0 for every count and names nobody when the store answers no row at all', async () => {
    const empty = new MongoSupportInboxListAdapter(
      { aggregate: () => Promise.resolve([]) } as never,
      store.users as never,
    );
    expect(
      await empty.countSearchedThreads({
        countrySet: ['TH'],
        search: 'made-up-search',
        filters: MENU,
        memberLimit: 50,
      }),
    ).toEqual({
      counts: { all: 0, waiting: 0, in_app: 0, line_oa: 0, messenger: 0 },
      memberIds: [],
    });
    expect(await empty.countThreads({ filter: {}, countrySet: 'all' })).toBe(0);
  });

  it('rejects, never throws at once, when the model throws as it is called, so the service sees every error of a count (#6804 review, L1)', async () => {
    const error = Object.assign(new Error('operation exceeded time limit'), {
      code: 50,
      codeName: 'MaxTimeMSExpired',
    });
    const throwing = new MongoSupportInboxListAdapter(
      {
        aggregate: () => {
          throw error;
        },
      } as never,
      store.users as never,
    );
    const reads: Array<() => Promise<unknown>> = [
      () => throwing.countThreads({ filter: {}, countrySet: ['TH'] }),
      () =>
        throwing.countSearchedThreads({
          countrySet: 'all',
          search: 'made-up-search',
          filters: MENU,
          memberLimit: 50,
        }),
    ];
    for (const read of reads) {
      let pending: Promise<unknown> | undefined;
      expect(() => {
        pending = read();
      }).not.toThrow();
      await expect(pending).rejects.toBe(error);
    }
  });
});
