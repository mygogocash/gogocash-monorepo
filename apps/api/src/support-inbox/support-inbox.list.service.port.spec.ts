import { ServiceUnavailableException } from '@nestjs/common';
import {
  ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
  adminV2MemberName,
} from '@gogocash/contracts';

import type { AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { captureEveryLog } from '../test-support/capture-every-log';

import type {
  SupportInboxLatestKind,
  SupportInboxLatestRow,
  SupportInboxListThread,
  SupportInboxPageQuery,
  SupportInboxPageThread,
  SupportInboxUsername,
} from './support-inbox-list.port';
import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import { SupportInboxService } from './support-inbox.service';
import { encodeSupportCursor } from './support-paging';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * #6468 Part 7a: `SupportInboxService`'s inbox list on a STUB port, so CI
 * (which skips the replica-set specs) runs every branch that reads a port
 * answer: the legacy list's limit, the empty-assignment answers, the cursor
 * (a bad one is a 400 before any read, and the next one is made from the
 * page), the statuses a filter means, the 503 of a search past its time
 * limit (both ways the store can say so, each on its own), every other error
 * passed unchanged, and the member names and newest messages each row reads.
 * The models are stand-ins that refuse every call: a read that bypasses the
 * port fails here.
 *
 * It also carries #6780's review Low (L1) for the methods this Part moves: a
 * never-logged test of `listThreads` and `listThreadsPaged`, and through them
 * `serializeThreads`, `latestByThread`, `newestMessagePerThread`,
 * `usernamesByUserId` and `searchCapped`, that sees all six Nest levels on the
 * instance and on the static `Logger`, `console` and both streams, on rows
 * that hold a member's words, names and ids. The side-menu counts (Part 7b)
 * have their own: `support-inbox.summary.service.port.spec.ts`.
 */

type PortMethod =
  | 'listNewestInbound'
  | 'listPage'
  | 'newestMessagePerThread'
  | 'usernamesByUserId';

type PortCall = { method: PortMethod; args: unknown[] };

const hex = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const THREAD = (n: number) => hex('64e7', n);
const MEMBER = (n: number) => hex('64e6', n);

const NOW = new Date('2026-11-15T05:00:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

/** What a member wrote, and who they are: none of it may reach a log. */
const MEMBER_WORDS = 'made up words about my late kilo refund';
const USERNAME = 'made-up-name-alpha';
const LINE_ID = 'U-made-up-line-zulu';
const MESSENGER_ID = 'made-up-psid-romeo';
const SEARCH = 'made-up-search-quebec';

const HQ: AdminGeoAccess = { scope: { kind: 'hq' }, countrySet: 'all' };
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const EMPTY_ASSIGNMENT: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

function listThread(
  n: number,
  over: Partial<SupportInboxListThread> = {},
): SupportInboxListThread {
  return {
    _id: THREAD(n),
    channel: 'line_oa',
    channel_user_id: LINE_ID,
    gogocash_user_id: null,
    linked_how: null,
    status: 'open',
    last_inbound_at: ago(30),
    messaging_window_ends_at: null,
    last_message_at: ago(20),
    member_last_read_at: null,
    staff_last_read_at: null,
    closed_at: null,
    resolved_via: null,
    csat: null,
    support_blocked_until: null,
    support_block: null,
    staff_marked_unread: null,
    staff_following: null,
    staff_alerts_muted: null,
    ...over,
  };
}

const pageThread = (
  n: number,
  over: Partial<SupportInboxPageThread> = {},
): SupportInboxPageThread => ({
  ...listThread(n, over),
  sort_at: over.sort_at === undefined ? ago(20) : over.sort_at,
});

type Answers = {
  listed?: SupportInboxListThread[];
  page?: SupportInboxPageThread[];
  newest?: Partial<Record<SupportInboxLatestKind, SupportInboxLatestRow[]>>;
  usernames?: SupportInboxUsername[];
  failing?: Partial<Record<PortMethod, unknown>>;
};

/** Stand-in models: any call is a read that bypassed the port. */
const refusingModel = (name: string) =>
  new Proxy(
    {},
    {
      get: (_target, property) => {
        throw new Error(`${name}.${String(property)} bypassed the list port`);
      },
    },
  );

function world(answers: Answers = {}) {
  const calls: PortCall[] = [];
  const answer =
    (method: PortMethod, value: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      calls.push({ method, args });
      const failure = answers.failing?.[method];
      return failure === undefined
        ? Promise.resolve(value(...args))
        : Promise.reject(failure);
    };
  const port = {
    listNewestInbound: answer('listNewestInbound', () => answers.listed ?? []),
    listPage: answer('listPage', () => answers.page ?? []),
    newestMessagePerThread: answer(
      'newestMessagePerThread',
      (_ids, kind) => answers.newest?.[kind as SupportInboxLatestKind] ?? [],
    ),
    usernamesByUserId: answer(
      'usernamesByUserId',
      () => answers.usernames ?? [],
    ),
  };
  const service = new SupportInboxService(
    new MongoSupportInboxMemberAdapter(refusingModel('users') as never),
    new MongoSupportInboxMemberRecordsAdapter(
      refusingModel('missingOrders') as never,
      undefined as never,
      refusingModel('conversions') as never,
    ),
    refusingModel('lineAck') as never,
    port as never,
    refusingModel('threadPort') as never,
    refusingModel('sendPort') as never,
    new MongoSupportInboxStoreAdapter(
      refusingModel('threads') as never,
      refusingModel('messages') as never,
    ),
  );
  return { service, calls, port };
}

const of = (calls: PortCall[], method: PortMethod) =>
  calls.filter((call) => call.method === method).map((call) => call.args);

/** A time-limit error as the store raises it: a code, a name, or both. */
const timeLimit = (fields: { code?: number; codeName?: string }) =>
  Object.assign(
    new Error(`operation exceeded time limit for ${SEARCH}`),
    fields,
  );

describe('SupportInboxService inbox list on a stub port (#6468 Part 7a)', () => {
  describe('listThreads', () => {
    it.each([
      [undefined, 50],
      [0, 1],
      [-5, 1],
      [1, 1],
      [37, 37],
      [100, 100],
      [101, 100],
      [500, 100],
    ])('reads limit %s as %s', async (limit, read) => {
      const w = world();
      await w.service.listThreads(limit, HQ);
      expect(of(w.calls, 'listNewestInbound')).toEqual([
        [{ countrySet: 'all', limit: read }],
      ]);
    });

    it("passes the admin's country set as it is", async () => {
      const w = world();
      await w.service.listThreads(10, TH_ONLY);
      await w.service.listThreads(10);
      expect(of(w.calls, 'listNewestInbound')).toEqual([
        [{ countrySet: ['TH'], limit: 10 }],
        [{ countrySet: 'all', limit: 10 }],
      ]);
    });

    it('answers an empty country assignment with no chat, and reads nothing', async () => {
      const w = world({ listed: [listThread(1)] });
      expect(await w.service.listThreads(10, EMPTY_ASSIGNMENT)).toEqual([]);
      expect(w.calls).toEqual([]);
    });

    it('passes a failed read on unchanged', async () => {
      const down = new Error('the thread store is down');
      const w = world({ failing: { listNewestInbound: down } });
      await expect(w.service.listThreads(10, HQ)).rejects.toBe(down);
    });
  });

  describe('listThreadsPaged', () => {
    it('answers an empty country assignment with an empty page before anything else, a bad cursor included', async () => {
      const w = world({ page: [pageThread(1)] });
      expect(
        await w.service.listThreadsPaged(
          { cursor: 'not-a-cursor', search: SEARCH },
          EMPTY_ASSIGNMENT,
        ),
      ).toEqual({ items: [], next_cursor: null });
      expect(w.calls).toEqual([]);
    });

    it('refuses a bad cursor with a 400 before any read', async () => {
      const w = world({ page: [pageThread(1)] });
      await expect(
        w.service.listThreadsPaged({ cursor: 'not-a-cursor' }, HQ),
      ).rejects.toMatchObject({
        response: { statusCode: 400, code: 'INVALID_CURSOR' },
      });
      expect(w.calls).toEqual([]);
    });

    it.each([
      [{}, undefined],
      [{ status: 'closed' as const }, ['closed']],
      [{ unanswered: true }, ['open', 'awaiting_draft', 'draft_ready']],
      [{ status: 'open' as const, unanswered: true }, ['open']],
      [{ status: 'closed' as const, unanswered: true }, []],
      [{ unanswered: false }, undefined],
    ])('reads the filter %j as the statuses %j', async (filter, statuses) => {
      const w = world();
      await w.service.listThreadsPaged(filter, HQ);
      const [[query]] = of(w.calls, 'listPage') as [[SupportInboxPageQuery]];
      expect(query.statuses).toEqual(statuses);
    });

    it('reads one more than the page, with the channel, the decoded cursor as hex, the country set and the search as given', async () => {
      const w = world();
      const cursor = encodeSupportCursor(ago(45), THREAD(9));
      await w.service.listThreadsPaged(
        { channel: 'in_app', cursor, search: SEARCH, limit: 2 },
        TH_ONLY,
      );
      await w.service.listThreadsPaged({}, HQ);
      expect(of(w.calls, 'listPage')).toEqual([
        [
          {
            channel: 'in_app',
            statuses: undefined,
            before: { at: ago(45), id: THREAD(9) },
            countrySet: ['TH'],
            search: SEARCH,
            limit: 3,
          },
        ],
        [
          {
            channel: undefined,
            statuses: undefined,
            before: undefined,
            countrySet: 'all',
            search: undefined,
            limit: 31,
          },
        ],
      ]);
    });

    it('cuts the page at the limit and makes the next cursor from its last chat only when the store answered more', async () => {
      const three = [
        pageThread(3, { sort_at: ago(10) }),
        pageThread(2, { sort_at: ago(20) }),
        pageThread(1, { sort_at: ago(30) }),
      ];
      const more = await world({ page: three }).service.listThreadsPaged(
        { limit: 2 },
        HQ,
      );
      expect(more.items.map((item) => item.id)).toEqual([THREAD(3), THREAD(2)]);
      expect(more.next_cursor).toBe(encodeSupportCursor(ago(20), THREAD(2)));

      const exact = await world({
        page: three.slice(0, 2),
      }).service.listThreadsPaged({ limit: 2 }, HQ);
      expect(exact.items).toHaveLength(2);
      expect(exact.next_cursor).toBeNull();

      // A last chat with no sort time makes no cursor.
      const unsorted = await world({
        page: [three[0], pageThread(2, { sort_at: null }), three[2]],
      }).service.listThreadsPaged({ limit: 2 }, HQ);
      expect(unsorted.next_cursor).toBeNull();
    });

    it('answers a search past its time limit with 503 and the contract words, whether the store gives the code or the name', async () => {
      for (const error of [
        timeLimit({ code: 50 }),
        timeLimit({ codeName: 'MaxTimeMSExpired' }),
        timeLimit({ code: 50, codeName: 'MaxTimeMSExpired' }),
      ]) {
        const w = world({ failing: { listPage: error } });
        const caught = await w.service
          .listThreadsPaged({ search: SEARCH }, HQ)
          .catch((thrown: unknown) => thrown);
        expect(caught).toBeInstanceOf(ServiceUnavailableException);
        expect((caught as ServiceUnavailableException).getResponse()).toEqual({
          statusCode: 503,
          error: 'Service Unavailable',
          message: ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
        });
        expect(JSON.stringify(caught)).not.toContain(SEARCH);
        expect(String((caught as Error).stack)).not.toContain(SEARCH);
      }
    });

    it('passes every other error of a searched read on unchanged, and any error of a read without a search, a time limit included', async () => {
      for (const error of [
        new Error('the thread store is down'),
        timeLimit({ code: 51 }),
        timeLimit({ codeName: 'MaxTimeMSExpiredSoon' }),
      ]) {
        const w = world({ failing: { listPage: error } });
        await expect(
          w.service.listThreadsPaged({ search: SEARCH }, HQ),
        ).rejects.toBe(error);
      }
      const unsearched = timeLimit({ code: 50, codeName: 'MaxTimeMSExpired' });
      const w = world({ failing: { listPage: unsearched } });
      await expect(w.service.listThreadsPaged({}, HQ)).rejects.toBe(unsearched);
      // An empty search is no search.
      await expect(
        world({ failing: { listPage: unsearched } }).service.listThreadsPaged(
          { search: '' },
          HQ,
        ),
      ).rejects.toBe(unsearched);
    });
  });

  describe('the rows', () => {
    const linkedInApp = pageThread(1, {
      channel: 'in_app',
      channel_user_id: MEMBER(1),
      gogocash_user_id: MEMBER(1),
      linked_how: 'app_session',
      staff_last_read_at: ago(25),
      staff_following: true,
    });
    const markedUnread = pageThread(2, {
      channel: 'in_app',
      channel_user_id: MEMBER(2),
      gogocash_user_id: MEMBER(2),
      staff_last_read_at: ago(5),
      staff_marked_unread: true,
      support_block: {
        reason: 'made up reason',
        at: ago(4),
        by_label: 'made-up admin',
      },
    });
    const unlinkedLine = pageThread(3, {
      staff_last_read_at: ago(1),
      csat: { score: 'helpful', reason: null, at: ago(2) },
    });

    it('reads the usernames and the three newest messages together, in that order, each for the chats it needs', async () => {
      const w = world({ page: [linkedInApp, markedUnread, unlinkedLine] });
      // Each read answers only once all four have been asked for: a service
      // that waited for one before asking the next would never finish.
      let asked = 0;
      let release!: () => void;
      const all = new Promise<void>((resolve) => {
        release = resolve;
      });
      for (const method of [
        'newestMessagePerThread',
        'usernamesByUserId',
      ] as const) {
        const inner = w.port[method] as (
          ...args: unknown[]
        ) => Promise<unknown>;
        (w.port as Record<string, unknown>)[method] = async (
          ...args: unknown[]
        ) => {
          asked += 1;
          if (asked === 4) release();
          await all;
          return inner(...args);
        };
      }
      await w.service.listThreadsPaged({}, HQ);
      expect(
        w.calls
          .filter((call) => call.method !== 'listPage')
          .map((call) => [call.method, ...call.args]),
      ).toEqual([
        ['usernamesByUserId', [MEMBER(1), MEMBER(2)]],
        [
          'newestMessagePerThread',
          [THREAD(1), THREAD(2), THREAD(3)],
          'delivered',
        ],
        ['newestMessagePerThread', [THREAD(1), THREAD(2)], 'topic_tap'],
        ['newestMessagePerThread', [THREAD(1), THREAD(3)], 'member_message'],
      ]);
    });

    it('serializes each row with its member name, newest message, topic tap and unread mark', async () => {
      const w = world({
        page: [linkedInApp, markedUnread, unlinkedLine],
        usernames: [
          { userId: MEMBER(1), username: `  ${USERNAME} ` },
          { userId: MEMBER(2), username: '' },
        ],
        newest: {
          delivered: [
            {
              threadId: THREAD(1),
              message: {
                direction: 'inbound',
                kind: null,
                body: MEMBER_WORDS,
                topic: null,
                attachment_ids: ['made-up-photo-key'],
                createdAt: ago(21),
              },
            },
          ],
          topic_tap: [
            {
              threadId: THREAD(1),
              message: {
                direction: 'inbound',
                kind: 'topic',
                body: 'made up tap',
                topic: 'missing_cashback',
                attachment_ids: null,
                createdAt: ago(40),
              },
            },
          ],
          member_message: [
            {
              threadId: THREAD(1),
              message: {
                direction: 'inbound',
                kind: 'text',
                body: MEMBER_WORDS,
                topic: null,
                attachment_ids: null,
                createdAt: ago(21),
              },
            },
            {
              threadId: THREAD(3),
              message: {
                direction: 'inbound',
                kind: 'text',
                body: 'older',
                topic: null,
                attachment_ids: null,
                createdAt: ago(3),
              },
            },
          ],
        },
      });
      const { items } = await w.service.listThreadsPaged({}, HQ);
      expect(items).toEqual([
        expect.objectContaining({
          id: THREAD(1),
          gogocashUserId: MEMBER(1),
          linked: true,
          memberName: adminV2MemberName(USERNAME),
          lastMessage: {
            direction: 'inbound',
            kind: 'text',
            preview: MEMBER_WORDS,
            hasPhotos: true,
            at: ago(21),
          },
          topic: 'missing_cashback',
          // The member wrote after staff read (21 against 25 minutes ago).
          unread: true,
          following: true,
          alertsMuted: false,
          block: null,
          csat: null,
        }),
        expect.objectContaining({
          id: THREAD(2),
          memberName: adminV2MemberName(''),
          lastMessage: null,
          topic: null,
          unread: true,
          block: {
            reason: 'made up reason',
            at: ago(4),
            byLabel: 'made-up admin',
          },
        }),
        expect.objectContaining({
          id: THREAD(3),
          gogocashUserId: null,
          linked: false,
          memberName: adminV2MemberName(undefined),
          topic: null,
          // Read 1 minute ago, after the member's last message 3 minutes ago.
          unread: false,
          csat: { score: 'helpful', reason: null, at: ago(2) },
        }),
      ]);
    });

    it('passes a failed member-name or newest-message read on unchanged', async () => {
      for (const method of [
        'usernamesByUserId',
        'newestMessagePerThread',
      ] as const) {
        const down = new Error(`the ${method} read is down`);
        const w = world({ page: [linkedInApp], failing: { [method]: down } });
        await expect(w.service.listThreadsPaged({}, HQ)).rejects.toBe(down);
        await expect(
          world({
            listed: [linkedInApp],
            failing: { [method]: down },
          }).service.listThreads(10, HQ),
        ).rejects.toBe(down);
      }
    });
  });

  describe('logging', () => {
    it("logs nothing on any list path, a failed one included, though the rows hold a member's words, names and ids", async () => {
      const rows = [
        pageThread(1, {
          channel: 'in_app',
          channel_user_id: MEMBER(1),
          gogocash_user_id: MEMBER(1),
          staff_last_read_at: ago(25),
        }),
        pageThread(2, { channel_user_id: LINE_ID }),
        pageThread(3, {
          channel: 'messenger',
          channel_user_id: MESSENGER_ID,
        }),
      ];
      const answers: Answers = {
        listed: rows,
        page: rows,
        usernames: [{ userId: MEMBER(1), username: USERNAME }],
        newest: {
          delivered: [
            {
              threadId: THREAD(1),
              message: {
                direction: 'inbound',
                kind: 'text',
                body: MEMBER_WORDS,
                topic: null,
                attachment_ids: null,
                createdAt: ago(21),
              },
            },
          ],
        },
      };
      const logs = captureEveryLog();
      try {
        await world(answers).service.listThreads(10, HQ);
        await world(answers).service.listThreads(10, TH_ONLY);
        await world(answers).service.listThreads(10, EMPTY_ASSIGNMENT);
        await world(answers).service.listThreadsPaged(
          {
            search: SEARCH,
            channel: 'line_oa',
            cursor: encodeSupportCursor(ago(1), THREAD(9)),
          },
          TH_ONLY,
        );
        const failures = await Promise.allSettled([
          world({
            ...answers,
            failing: { listPage: timeLimit({ code: 50 }) },
          }).service.listThreadsPaged({ search: SEARCH }, HQ),
          world({
            ...answers,
            failing: { listPage: new Error(`down for ${MEMBER_WORDS}`) },
          }).service.listThreadsPaged({ search: SEARCH }, HQ),
          world({
            ...answers,
            failing: { usernamesByUserId: new Error(`down for ${USERNAME}`) },
          }).service.listThreads(10, HQ),
          world(answers).service.listThreadsPaged(
            { cursor: 'not-a-cursor', search: SEARCH },
            HQ,
          ),
        ]);
        expect(failures.map((result) => result.status)).toEqual(
          Array(4).fill('rejected'),
        );

        expect(logs.calls).toEqual([]);
        expect(logs.writes).toEqual([]);
        const dump = logs.dump();
        for (const secret of [
          MEMBER_WORDS,
          USERNAME,
          LINE_ID,
          MESSENGER_ID,
          SEARCH,
          MEMBER(1),
        ]) {
          expect(dump).not.toContain(secret);
        }
      } finally {
        logs.restore();
      }
    });
  });
});
