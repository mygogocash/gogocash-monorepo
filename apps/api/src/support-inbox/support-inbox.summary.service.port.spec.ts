import { ServiceUnavailableException } from '@nestjs/common';
import {
  ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
  SUPPORT_CHAT_PAGE_MAX,
} from '@gogocash/contracts';

import type { AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { captureEveryLog } from '../test-support/capture-every-log';

import { MongoSupportInboxListAdapter } from './support-inbox-list.mongo.adapter';
import type {
  SupportInboxSearchCountQuery,
  SupportInboxSearchCounts,
  SupportInboxThreadFilter,
} from './support-inbox-list.port';
import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import {
  SupportInboxService,
  type ThreadListFilters,
} from './support-inbox.service';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * #6468 Part 7b: `SupportInboxService`'s side-menu counts on a STUB port, so
 * CI (which skips the replica-set specs) runs every branch that reads a port
 * answer: the five counts read together in the menu's order, the filter each
 * item applies (All none, Waiting `unanswered`, a channel item its channel),
 * the refused search and the empty-assignment answers (nothing read), the
 * members' limit, the searched counts' 503 past the time limit (the store's
 * code and its name, each on its own), every other error passed unchanged,
 * and no 503 for a count without a search. The models are stand-ins that
 * refuse every call: a read that bypasses the port fails here.
 *
 * It carries #6804's review Low (L1): the searched counts' read moved into
 * the adapter and its catch stayed in the service's `searchCapped`, so a 503
 * is answered even for a model that throws as it is called, through the real
 * adapter. And #6780's review Low (L1) for the methods this Part moves: a
 * never-logged test of `summarizeThreads` and `summarizeThreadSearch`, and
 * through them `inboxSummaryFrames`, `threadFilter` and `searchCapped`, that
 * sees all six Nest levels on the instance and on the static `Logger`,
 * `console` and both streams, with a member's words in the search and
 * members' ids in the answers.
 */

type PortCall =
  | { method: 'countThreads'; query: Parameters<CountThreads>[0] }
  | { method: 'countSearchedThreads'; query: SupportInboxSearchCountQuery };

type CountThreads = (query: {
  filter: SupportInboxThreadFilter;
  countrySet: AdminGeoAccess['countrySet'];
}) => Promise<number>;

const hex = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const MEMBER = (n: number) => hex('64e8', n);

const NOW = new Date('2026-11-15T05:00:00.000Z');

/**
 * What a member wrote, searched for: none of it may reach a log. Capitals
 * included, so a search changed on its way to the port shows.
 */
const SEARCH = 'made up words about my late KILO refund';

const HQ: AdminGeoAccess = { scope: { kind: 'hq' }, countrySet: 'all' };
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const EMPTY_ASSIGNMENT: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const UNANSWERED = ['open', 'awaiting_draft', 'draft_ready'];

/** The filters of the menu with nothing picked. */
const MENU = {
  all: { channel: undefined, statuses: undefined },
  waiting: { channel: undefined, statuses: UNANSWERED },
  in_app: { channel: 'in_app', statuses: undefined },
  line_oa: { channel: 'line_oa', statuses: undefined },
  messenger: { channel: 'messenger', statuses: undefined },
};

/** Stand-in models: any call is a read that bypassed the list port. */
const refusingModel = (name: string) =>
  new Proxy(
    {},
    {
      get: (_target, property) => {
        throw new Error(`${name}.${String(property)} bypassed the list port`);
      },
    },
  );

type Answers = {
  /** The count each item answers, in the menu's order. */
  counts?: number[];
  searched?: SupportInboxSearchCounts;
  failing?: Partial<Record<PortCall['method'], unknown>>;
};

function world(answers: Answers = {}) {
  const calls: PortCall[] = [];
  const counts = answers.counts ?? [9, 5, 4, 3, 2];
  const port = {
    countThreads: (query: Parameters<CountThreads>[0]) => {
      const index = calls.filter((c) => c.method === 'countThreads').length;
      calls.push({ method: 'countThreads', query });
      const failure = answers.failing?.countThreads;
      return failure === undefined
        ? Promise.resolve(counts[index])
        : Promise.reject(failure);
    },
    countSearchedThreads: (query: SupportInboxSearchCountQuery) => {
      calls.push({ method: 'countSearchedThreads', query });
      const failure = answers.failing?.countSearchedThreads;
      return failure === undefined
        ? Promise.resolve(
            answers.searched ?? {
              counts: {
                all: 0,
                waiting: 0,
                in_app: 0,
                line_oa: 0,
                messenger: 0,
              },
              memberIds: [],
            },
          )
        : Promise.reject(failure);
    },
  };
  return { service: serviceOn(port), calls };
}

function serviceOn(list: unknown): SupportInboxService {
  return new SupportInboxService(
    new MongoSupportInboxMemberAdapter(refusingModel('users') as never),
    new MongoSupportInboxMemberRecordsAdapter(
      refusingModel('missingOrders') as never,
      undefined as never,
      refusingModel('conversions') as never,
    ),
    refusingModel('lineAck') as never,
    list as never,
    refusingModel('threadPort') as never,
    refusingModel('sendPort') as never,
    new MongoSupportInboxStoreAdapter(
      refusingModel('threads') as never,
      refusingModel('messages') as never,
    ),
  );
}

const counted = (calls: PortCall[]) =>
  calls.flatMap((call) => (call.method === 'countThreads' ? [call.query] : []));
const searchedWith = (calls: PortCall[]) =>
  calls.flatMap((call) =>
    call.method === 'countSearchedThreads' ? [call.query] : [],
  );

/** A time-limit error as the store raises it: a code, a name, or both. */
const timeLimit = (fields: { code?: number; codeName?: string }) =>
  Object.assign(
    new Error(`operation exceeded time limit for ${SEARCH}`),
    fields,
  );

const SWITCH = 'SUPPORT_CHAT_ENABLED';

describe('SupportInboxService side-menu counts on a stub port (#6468 Part 7b)', () => {
  const prior = process.env[SWITCH];
  beforeEach(() => {
    delete process.env[SWITCH];
  });
  afterAll(() => {
    if (prior === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = prior;
  });

  describe('summarizeThreads', () => {
    it("reads the five counts at once, in the menu's order, each with its item's filter and the admin's country set", async () => {
      // Each count waits until all five were asked for: one read at a time
      // would never finish.
      const asked: Array<() => void> = [];
      const calls: Array<Parameters<CountThreads>[0]> = [];
      const service = serviceOn({
        countThreads: (query: Parameters<CountThreads>[0]) => {
          calls.push(query);
          return new Promise<number>((resolve) => {
            asked.push(() => resolve(calls.indexOf(query) + 1));
            if (asked.length === 5) for (const answer of asked) answer();
          });
        },
      });
      const read = await service.summarizeThreads({}, TH_ONLY, NOW);
      expect(calls).toEqual([
        { filter: MENU.all, countrySet: ['TH'] },
        { filter: MENU.waiting, countrySet: ['TH'] },
        { filter: MENU.in_app, countrySet: ['TH'] },
        { filter: MENU.line_oa, countrySet: ['TH'] },
        { filter: MENU.messenger, countrySet: ['TH'] },
      ]);
      expect(read.summary.counts).toEqual({
        all: 1,
        waiting: 2,
        in_app: 3,
        line_oa: 4,
        messenger: 5,
      });
    });

    it.each<[string, ThreadListFilters, SupportInboxThreadFilter[]]>([
      [
        'a channel picked: every other item keeps its own channel',
        { channel: 'line_oa' },
        [
          MENU.all,
          { channel: 'line_oa', statuses: UNANSWERED },
          MENU.in_app,
          MENU.line_oa,
          MENU.messenger,
        ],
      ],
      [
        'a status picked: All ignores it, Waiting meets it with the queue',
        { status: 'closed' },
        [
          MENU.all,
          { channel: undefined, statuses: [] },
          { channel: 'in_app', statuses: ['closed'] },
          { channel: 'line_oa', statuses: ['closed'] },
          { channel: 'messenger', statuses: ['closed'] },
        ],
      ],
      [
        'Waiting picked',
        { unanswered: true },
        [
          MENU.all,
          MENU.waiting,
          { channel: 'in_app', statuses: UNANSWERED },
          { channel: 'line_oa', statuses: UNANSWERED },
          { channel: 'messenger', statuses: UNANSWERED },
        ],
      ],
      [
        'a waiting status and Waiting',
        { status: 'open', unanswered: true },
        [
          MENU.all,
          { channel: undefined, statuses: ['open'] },
          { channel: 'in_app', statuses: ['open'] },
          { channel: 'line_oa', statuses: ['open'] },
          { channel: 'messenger', statuses: ['open'] },
        ],
      ],
      [
        'In-app and Waiting, as the controller sends them',
        { channel: 'in_app', unanswered: true, status: undefined },
        [
          MENU.all,
          { channel: 'in_app', statuses: UNANSWERED },
          { channel: 'in_app', statuses: UNANSWERED },
          { channel: 'line_oa', statuses: UNANSWERED },
          { channel: 'messenger', statuses: UNANSWERED },
        ],
      ],
      [
        'nothing picked, as the controller sends it',
        { channel: undefined, status: undefined, unanswered: false },
        [MENU.all, MENU.waiting, MENU.in_app, MENU.line_oa, MENU.messenger],
      ],
    ])(
      'reads each item through its own filter: %s',
      async (_label, query, filters) => {
        const w = world();
        await w.service.summarizeThreads(query, HQ, NOW);
        expect(counted(w.calls)).toEqual(
          filters.map((filter) => ({ filter, countrySet: 'all' })),
        );
      },
    );

    it("answers the port's counts in the summary block, as of now, with the in-app switch", async () => {
      const off = await world({
        counts: [7, 5, 3, 2, 1],
      }).service.summarizeThreads({}, HQ, NOW);
      expect(off).toEqual({
        summary: {
          counts: { all: 7, waiting: 5, in_app: 3, line_oa: 2, messenger: 1 },
          totals: {},
          items: {},
          asOf: NOW.toISOString(),
        },
        in_app_enabled: false,
      });
      process.env[SWITCH] = '1';
      expect(
        (await world().service.summarizeThreads({}, HQ, NOW)).in_app_enabled,
      ).toBe(true);
    });

    it('refuses a search, an empty one included, and reads nothing', async () => {
      for (const search of [SEARCH, '']) {
        const w = world();
        await expect(
          w.service.summarizeThreads({ search } as never, HQ, NOW),
        ).rejects.toThrow('summarizeThreadSearch');
        expect(w.calls).toEqual([]);
      }
    });

    it('answers an empty country assignment with zero counts, and reads nothing', async () => {
      const w = world();
      expect(
        (await w.service.summarizeThreads({}, EMPTY_ASSIGNMENT, NOW)).summary
          .counts,
      ).toEqual({ all: 0, waiting: 0, in_app: 0, line_oa: 0, messenger: 0 });
      expect(w.calls).toEqual([]);
    });

    it('passes a failed count on unchanged, a time limit included: a count without a search has no 503', async () => {
      for (const error of [
        new Error('the thread store is down'),
        timeLimit({ code: 50 }),
        timeLimit({ codeName: 'MaxTimeMSExpired' }),
        timeLimit({ code: 50, codeName: 'MaxTimeMSExpired' }),
      ]) {
        const w = world({ failing: { countThreads: error } });
        await expect(w.service.summarizeThreads({}, HQ, NOW)).rejects.toBe(
          error,
        );
      }
    });
  });

  describe('summarizeThreadSearch', () => {
    it("reads the searched counts once, with the admin's country set, the search as given, each item's filter and the list's largest page of members", async () => {
      const w = world();
      await w.service.summarizeThreadSearch(
        { search: SEARCH, channel: 'in_app', status: 'open' },
        TH_ONLY,
        NOW,
      );
      await w.service.summarizeThreadSearch({ search: SEARCH }, HQ, NOW);
      expect(searchedWith(w.calls)).toEqual([
        {
          countrySet: ['TH'],
          search: SEARCH,
          filters: {
            all: MENU.all,
            waiting: { channel: 'in_app', statuses: ['open'] },
            in_app: { channel: 'in_app', statuses: ['open'] },
            line_oa: { channel: 'line_oa', statuses: ['open'] },
            messenger: { channel: 'messenger', statuses: ['open'] },
          },
          memberLimit: SUPPORT_CHAT_PAGE_MAX,
        },
        {
          countrySet: 'all',
          search: SEARCH,
          filters: MENU,
          memberLimit: SUPPORT_CHAT_PAGE_MAX,
        },
      ]);
      expect(SUPPORT_CHAT_PAGE_MAX).toBe(50);
      expect(counted(w.calls)).toEqual([]);
    });

    it("answers the port's counts in the summary block and its members for the read row", async () => {
      const w = world({
        searched: {
          counts: { all: 6, waiting: 4, in_app: 3, line_oa: 2, messenger: 1 },
          memberIds: [MEMBER(3), MEMBER(1)],
        },
      });
      expect(
        await w.service.summarizeThreadSearch({ search: SEARCH }, HQ, NOW),
      ).toEqual({
        response: {
          summary: {
            counts: { all: 6, waiting: 4, in_app: 3, line_oa: 2, messenger: 1 },
            totals: {},
            items: {},
            asOf: NOW.toISOString(),
          },
          in_app_enabled: false,
        },
        matchedMemberIds: [MEMBER(3), MEMBER(1)],
      });
    });

    it('answers an empty country assignment with zero counts, names nobody, and reads nothing', async () => {
      const w = world({
        searched: {
          counts: { all: 6, waiting: 4, in_app: 3, line_oa: 2, messenger: 1 },
          memberIds: [MEMBER(3)],
        },
      });
      expect(
        await w.service.summarizeThreadSearch(
          { search: SEARCH },
          EMPTY_ASSIGNMENT,
          NOW,
        ),
      ).toEqual({
        response: expect.objectContaining({
          summary: expect.objectContaining({
            counts: { all: 0, waiting: 0, in_app: 0, line_oa: 0, messenger: 0 },
          }),
        }),
        matchedMemberIds: [],
      });
      expect(w.calls).toEqual([]);
    });

    it.each([
      ['the code alone', { code: 50 }],
      ['the name alone', { codeName: 'MaxTimeMSExpired' }],
      ['both', { code: 50, codeName: 'MaxTimeMSExpired' }],
    ])(
      'answers a read past its time limit with 503 and the contract words, never the search: %s',
      async (_label, fields) => {
        const w = world({
          failing: { countSearchedThreads: timeLimit(fields) },
        });
        const caught = await w.service
          .summarizeThreadSearch({ search: SEARCH }, HQ, NOW)
          .catch((thrown: unknown) => thrown);
        expect(caught).toBeInstanceOf(ServiceUnavailableException);
        expect((caught as ServiceUnavailableException).getResponse()).toEqual({
          statusCode: 503,
          error: 'Service Unavailable',
          message: ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
        });
        expect(JSON.stringify(caught)).not.toContain(SEARCH);
        expect(String((caught as Error).stack)).not.toContain(SEARCH);
      },
    );

    it('passes every other error of the read on unchanged', async () => {
      for (const error of [
        new Error('the thread store is down'),
        timeLimit({ code: 51 }),
        timeLimit({ codeName: 'MaxTimeMSExpiredSoon' }),
      ]) {
        const w = world({ failing: { countSearchedThreads: error } });
        await expect(
          w.service.summarizeThreadSearch({ search: SEARCH }, HQ, NOW),
        ).rejects.toBe(error);
      }
    });

    it('answers 503 through the real adapter even when the model throws as it is called, and a count without a search still passes that error on (#6804 review, L1)', async () => {
      const error = Object.assign(new Error('operation exceeded time limit'), {
        code: 50,
        codeName: 'MaxTimeMSExpired',
      });
      const service = serviceOn(
        new MongoSupportInboxListAdapter(
          {
            aggregate: () => {
              throw error;
            },
          } as never,
          refusingModel('users') as never,
        ),
      );
      await expect(
        service.summarizeThreadSearch({ search: SEARCH }, HQ, NOW),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(service.summarizeThreads({}, HQ, NOW)).rejects.toBe(error);
    });
  });

  describe('logging', () => {
    it("logs nothing on any count path, a failed one included, though the search holds a member's words and the answers name members", async () => {
      const searched: SupportInboxSearchCounts = {
        counts: { all: 2, waiting: 1, in_app: 1, line_oa: 1, messenger: 0 },
        memberIds: [MEMBER(1), MEMBER(2)],
      };
      const logs = captureEveryLog();
      try {
        await world().service.summarizeThreads({}, HQ, NOW);
        await world().service.summarizeThreads(
          { channel: 'line_oa', status: 'open', unanswered: true },
          TH_ONLY,
          NOW,
        );
        await world().service.summarizeThreads({}, EMPTY_ASSIGNMENT, NOW);
        await world({ searched }).service.summarizeThreadSearch(
          { search: SEARCH },
          HQ,
          NOW,
        );
        await world({ searched }).service.summarizeThreadSearch(
          { search: SEARCH, channel: 'messenger' },
          TH_ONLY,
          NOW,
        );
        await world({ searched }).service.summarizeThreadSearch(
          { search: SEARCH },
          EMPTY_ASSIGNMENT,
          NOW,
        );
        // Settled together, so no rejection waits without a handler.
        const failures = await Promise.allSettled([
          world({
            failing: { countSearchedThreads: timeLimit({ code: 50 }) },
          }).service.summarizeThreadSearch({ search: SEARCH }, HQ, NOW),
          world({
            failing: {
              countSearchedThreads: new Error(`down for ${MEMBER(1)}`),
            },
          }).service.summarizeThreadSearch({ search: SEARCH }, HQ, NOW),
          world({
            failing: { countThreads: timeLimit({ code: 50 }) },
          }).service.summarizeThreads({}, TH_ONLY, NOW),
          world().service.summarizeThreads(
            { search: SEARCH } as never,
            HQ,
            NOW,
          ),
        ]);
        expect(failures.map((result) => result.status)).toEqual(
          Array(4).fill('rejected'),
        );

        expect(logs.calls).toEqual([]);
        expect(logs.writes).toEqual([]);
        const dump = logs.dump();
        for (const secret of [SEARCH, 'KILO refund', MEMBER(1), MEMBER(2)]) {
          expect(dump).not.toContain(secret);
        }
      } finally {
        logs.restore();
      }
    });
  });
});
