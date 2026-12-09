import { captureEveryLog } from 'src/test-support/capture-every-log';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  SupportInboxCountKey,
  SupportInboxListPort,
  SupportInboxPageQuery,
  SupportInboxPageThread,
  SupportInboxSearchCounts,
  SupportInboxThreadFilter,
} from './support-inbox-list.port';

/**
 * The contract every `SupportInboxListPort` adapter keeps (#6468 Part 7a; the
 * side-menu counts, Part 7b).
 * The MongoDB adapter runs it now, on a fake store in CI and on a real replica
 * set; a later adapter runs the same suite. Data is synthetic.
 *
 * The harness writes chats, messages and members outside the port, with
 * chosen ids, so each case starts from stored rows it controls. Every id is
 * 24 hex characters in lower case.
 *
 * What it pins, clause by clause. Each decoy differs from a wanted row in that
 * one clause alone, and ids run against the order a read sorts by, so a read
 * that lost a sort key or a clause answers something else:
 * - `listNewestInbound`: the order (`last_inbound_at`, newest first, with no
 *   tie-break: tied chats come in either order), the limit, and for a country
 *   set the scope: the member's market (another market), the home-market fold
 *   of a missing or null market (with TH in the set, and not without it), a
 *   member who no longer exists, and an unlinked chat. The scope's first
 *   stage, `gogocash_user_id` not null, changes no answer (a member always
 *   has an id, so an unlinked chat's join is empty anyway): only the recorded
 *   command and the adapter spec pin it;
 * - `listPage`: each source of the sort time (`last_message_at`, and
 *   `last_inbound_at` for a chat with none, stored null or not stored), the
 *   order (`sort_at`, then the larger id, ties across the two sources
 *   included), the limit, the channel, each status of the list and an empty
 *   list, both arms of the cursor in each source (earlier; the same time and
 *   a smaller id) with a decoy for each bound, the scope and the search
 *   before each source's limit, and each of the search's four arms
 *   (username, member id, LINE or Messenger id, newest delivered message),
 *   matched as written and ignoring case, with the newest message read by
 *   `createdAt` then id, undelivered messages skipped, and another chat's
 *   messages not counted;
 * - `newestMessagePerThread`: each of the three kinds (delivered: not
 *   `pending` or `failed`, a message with no state included; topic tap:
 *   inbound, kind `topic`, a topic; member message: inbound), each with a
 *   decoy for each of its clauses, newest by `createdAt` then the larger id,
 *   and only the chats asked for;
 * - `usernamesByUserId`: only the members asked for, once each, `''` for no
 *   username or one that is not text;
 * - `countThreads` (#6468 Part 7b): every chat whatever its sort time, the
 *   channel, each status of the list and an empty list, the two together,
 *   and the scope (another market, the home-market fold, a member who no
 *   longer exists, an unlinked chat), 0 for none;
 * - `countSearchedThreads`: each of the five counts through its own item's
 *   filter, each arm of the search and its newest delivered message, the
 *   scope before the search, and the members: each once (the group key),
 *   the larger id first, at most the limit after the sort, whatever the
 *   filters, nobody for an unlinked chat, and a member who no longer exists
 *   named by the chat's link.
 * Every count is read with the paged list for the same filter, scope and
 * search, and must equal the chats the list answers (`countHolds`,
 * `searchedHolds`).
 *
 * What it cannot see: a read's `lean` flag and its projection on the store
 * (the answers are mapped field by field), each source's own `$limit` (the
 * merged list is cut again), the time limits of the search and the counts,
 * and the order the keys of a command are sent in. The adapter spec and the
 * recorded route pin them.
 */
export interface SupportInboxListContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): SupportInboxListPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /**
   * Writes one chat exactly as given, outside the port: `_id` and
   * `gogocash_user_id` as ids, every other field as given, and a field that
   * is `undefined` left out of the stored row.
   */
  storeThread(row: StoredThreadFixture): Promise<void>;
  /** Writes one message as `storeThread` writes a chat (`_id`, `thread_id` as ids). */
  storeMessage(row: StoredMessageFixture): Promise<void>;
  /** Writes one member as `storeThread` writes a chat (`_id` as an id). */
  storeMember(row: StoredMemberFixture): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): SupportInboxListPort;
  /**
   * True on PostgreSQL where `users.username` (`0005_core_users.sql`) is typed
   * `text` and cannot store non-text values (`4417`). MongoDB runs with this
   * unset so the non-text check still runs.
   */
  omitNonTextUserFields?: boolean;
}

export type StoredThreadFixture = {
  _id: string;
  channel: string;
  channel_user_id: string;
  /** Hex, or null for an unlinked chat. `undefined` leaves it out. */
  gogocash_user_id?: string | null;
  status: string;
  last_inbound_at: Date;
  /** `undefined` leaves it out, as on a chat from before S4. */
  last_message_at?: Date | null;
  linked_how?: string | null;
  messaging_window_ends_at?: Date | null;
  member_last_read_at?: Date | null;
  staff_last_read_at?: Date | null;
  closed_at?: Date | null;
  closed_by_admin_id?: string | null;
  resolved_via?: string | null;
  csat?: Record<string, unknown> | null;
  support_blocked_until?: Date | null;
  support_block?: Record<string, unknown> | null;
  staff_marked_unread?: boolean | null;
  staff_following?: boolean | null;
  staff_alerts_muted?: boolean | null;
  last_auto_ack_at?: Date | null;
  retain_until?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
};

export type StoredMessageFixture = {
  _id: string;
  /** The chat, as hex. */
  thread_id: string;
  channel: string;
  provider_message_id: string;
  direction: string;
  /** `undefined` leaves it out. */
  body?: unknown;
  kind?: string | null;
  topic?: string | null;
  attachment_ids?: string[] | null;
  /** `undefined` leaves it out, as on a member message. */
  delivery_state?: string | null;
  sent_by_admin_id?: string | null;
  createdAt: Date;
};

export type StoredMemberFixture = {
  _id: string;
  /** `undefined` leaves it out, as on a member from before markets. */
  market?: string | null;
  /** `undefined` leaves it out. Anything else is stored as given. */
  username?: unknown;
  /** Stored as given: a field the inbox never reads. */
  email?: string;
};

type Row = { _id: string };

const ID = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const THREAD = (n: number) => ID('64d5', n);
const MEMBER = (n: number) => ID('64d4', n);
const MESSAGE = (n: number) => ID('64d6', n);

const BASE = Date.parse('2026-11-15T05:00:00.000Z');
/** A time `minutes` after the base. */
const T = (minutes: number) => new Date(BASE + minutes * 60 * 1000);

/** The keys of every list chat, and of a paged one. */
const LIST_THREAD_KEYS = [
  '_id',
  'channel',
  'channel_user_id',
  'gogocash_user_id',
  'linked_how',
  'status',
  'last_inbound_at',
  'messaging_window_ends_at',
  'last_message_at',
  'member_last_read_at',
  'staff_last_read_at',
  'closed_at',
  'resolved_via',
  'csat',
  'support_blocked_until',
  'support_block',
  'staff_marked_unread',
  'staff_following',
  'staff_alerts_muted',
] as const;
const PAGE_THREAD_KEYS = [...LIST_THREAD_KEYS, 'sort_at'] as const;
const LATEST_MESSAGE_KEYS = [
  'direction',
  'kind',
  'body',
  'topic',
  'attachment_ids',
  'createdAt',
] as const;
/** The five side-menu items, as the counts answer them (#6468 Part 7b). */
const COUNT_KEYS: readonly SupportInboxCountKey[] = [
  'all',
  'waiting',
  'in_app',
  'line_oa',
  'messenger',
];

/** Words a member wrote, which must never reach a log. */
const MEMBER_WORDS = 'made up words about a late kilo parcel';
const LINE_ID = 'U-made-up-line-zulu';
const MESSENGER_ID = 'made-up-psid-quebec';
const USERNAME = 'made-up-name-alpha';

function thread(
  n: number,
  over: Partial<StoredThreadFixture> = {},
): StoredThreadFixture {
  return {
    _id: THREAD(n),
    channel: 'in_app',
    channel_user_id: `made-up-channel-user-${n}`,
    gogocash_user_id: null,
    status: 'open',
    last_inbound_at: T(0),
    last_message_at: T(0),
    ...over,
  };
}

function message(
  n: number,
  threadN: number,
  over: Partial<StoredMessageFixture> = {},
): StoredMessageFixture {
  return {
    _id: MESSAGE(n),
    thread_id: THREAD(threadN),
    channel: 'in_app',
    provider_message_id: `made-up-provider-message-${n}`,
    direction: 'inbound',
    body: `made up message ${n}`,
    kind: 'text',
    createdAt: T(0),
    ...over,
  };
}

const idsOf = (rows: readonly Row[]) => rows.map((row) => row._id);

const HQ = 'all' as const;

export function describeSupportInboxListPortContract(
  name: string,
  harness: () => SupportInboxListContractHarness,
): void {
  describe(`SupportInboxListPort contract: ${name}`, () => {
    let h: SupportInboxListContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const page = (over: Partial<SupportInboxPageQuery> = {}) =>
      h.port().listPage({ countrySet: HQ, limit: 50, ...over });

    /** Members of every market shape, each with one in-app chat of its own. */
    async function storeMarketWorld(): Promise<void> {
      await h.storeMember({ _id: MEMBER(1), market: 'TH' });
      await h.storeMember({ _id: MEMBER(2), market: 'VN' });
      // From before markets were stored: the home market.
      await h.storeMember({ _id: MEMBER(3) });
      await h.storeMember({ _id: MEMBER(4), market: null });
      await h.storeMember({ _id: MEMBER(6), market: 'MY' });
      // Member 5 no longer exists.
      const linked = (n: number, member: number, minutes: number) =>
        thread(n, {
          gogocash_user_id: MEMBER(member),
          last_inbound_at: T(minutes),
          last_message_at: T(minutes),
        });
      await h.storeThread(linked(1, 1, -1));
      await h.storeThread(linked(2, 2, -2));
      await h.storeThread(linked(3, 3, -3));
      await h.storeThread(linked(4, 4, -4));
      await h.storeThread(linked(5, 5, -5));
      await h.storeThread(linked(6, 6, -6));
      await h.storeThread(
        thread(7, {
          channel: 'line_oa',
          channel_user_id: LINE_ID,
          last_inbound_at: T(-7),
          last_message_at: T(-7),
        }),
      );
    }

    describe('listNewestInbound, head office', () => {
      it('answers every chat, newest last inbound first, at most the limit, whatever the ids', async () => {
        // Neither the ids (either way), nor the stored order, nor the last
        // message times (which run the other way) give this order.
        const rows: Array<[number, number, number]> = [
          // [chat, last inbound, last message]
          [2, -40, -20],
          [4, -50, -10],
          [1, -20, -40],
          [5, -30, -30],
          [3, -10, -50],
        ];
        for (const [n, inbound, last] of rows) {
          await h.storeThread(
            thread(n, {
              last_inbound_at: T(inbound),
              last_message_at: T(last),
            }),
          );
        }

        const all = await h
          .port()
          .listNewestInbound({ countrySet: HQ, limit: 10 });
        expect(idsOf(all)).toEqual([
          THREAD(3),
          THREAD(1),
          THREAD(5),
          THREAD(2),
          THREAD(4),
        ]);
        const cut = await h
          .port()
          .listNewestInbound({ countrySet: HQ, limit: 2 });
        expect(idsOf(cut)).toEqual([THREAD(3), THREAD(1)]);
        expect(
          idsOf(await h.port().listNewestInbound({ countrySet: HQ, limit: 1 })),
        ).toEqual([THREAD(3)]);
      });

      it('answers chats with the same last inbound time both, in either order, between the chats around them, for head office and a country set', async () => {
        await h.storeMember({ _id: MEMBER(1), market: 'TH' });
        const linked = { gogocash_user_id: MEMBER(1) };
        await h.storeThread(thread(4, { ...linked, last_inbound_at: T(-10) }));
        await h.storeThread(thread(2, { ...linked, last_inbound_at: T(-20) }));
        await h.storeThread(thread(3, { ...linked, last_inbound_at: T(-20) }));
        await h.storeThread(thread(1, { ...linked, last_inbound_at: T(-30) }));

        for (const countrySet of [HQ, ['TH']] as Array<'all' | string[]>) {
          const all = idsOf(
            await h.port().listNewestInbound({ countrySet, limit: 10 }),
          );
          expect(all[0]).toBe(THREAD(4));
          expect(new Set(all.slice(1, 3))).toEqual(
            new Set([THREAD(2), THREAD(3)]),
          );
          expect(all[3]).toBe(THREAD(1));
          const cut = idsOf(
            await h.port().listNewestInbound({ countrySet, limit: 2 }),
          );
          expect(cut[0]).toBe(THREAD(4));
          expect([THREAD(2), THREAD(3)]).toContain(cut[1]);
        }
      });

      it('answers each chat with exactly the list fields, ids as hex, and a stored block or rating narrowed to what the list shows', async () => {
        await h.storeMember({ _id: MEMBER(1), market: 'TH' });
        await h.storeThread(
          thread(1, {
            channel: 'line_oa',
            channel_user_id: LINE_ID,
            gogocash_user_id: MEMBER(1),
            linked_how: 'id_line',
            status: 'closed',
            last_inbound_at: T(-30),
            last_message_at: T(-20),
            messaging_window_ends_at: T(600),
            member_last_read_at: T(-25),
            staff_last_read_at: T(-21),
            closed_at: T(-19),
            closed_by_admin_id: 'made-up-admin-id',
            resolved_via: 'staff',
            csat: { score: 'not_helpful', reason: 'too_slow', at: T(-18) },
            support_blocked_until: T(900),
            support_block: {
              reason: 'made up block reason',
              at: T(-17),
              by_admin_id: 'made-up-admin-id',
              by_label: 'made-up admin',
            },
            staff_marked_unread: true,
            staff_following: false,
            staff_alerts_muted: true,
            last_auto_ack_at: T(-16),
            retain_until: T(99_999),
            createdAt: T(-1000),
            updatedAt: T(-16),
          }),
        );

        for (const countrySet of [HQ, ['TH']] as Array<'all' | string[]>) {
          const [row] = await h
            .port()
            .listNewestInbound({ countrySet, limit: 5 });
          expectExactPortRow(row, LIST_THREAD_KEYS);
          expectExactPortRow(row.csat, ['score', 'reason', 'at']);
          expectExactPortRow(row.support_block, ['reason', 'at', 'by_label']);
          expect(row).toEqual({
            _id: THREAD(1),
            channel: 'line_oa',
            channel_user_id: LINE_ID,
            gogocash_user_id: MEMBER(1),
            linked_how: 'id_line',
            status: 'closed',
            last_inbound_at: T(-30),
            messaging_window_ends_at: T(600),
            last_message_at: T(-20),
            member_last_read_at: T(-25),
            staff_last_read_at: T(-21),
            closed_at: T(-19),
            resolved_via: 'staff',
            csat: { score: 'not_helpful', reason: 'too_slow', at: T(-18) },
            support_blocked_until: T(900),
            support_block: {
              reason: 'made up block reason',
              at: T(-17),
              by_label: 'made-up admin',
            },
            staff_marked_unread: true,
            staff_following: false,
            staff_alerts_muted: true,
          });
        }
      });

      it('answers null for every field a chat from before S4 never stored, and for a rating with no reason', async () => {
        await h.storeThread({
          _id: THREAD(1),
          channel: 'messenger',
          channel_user_id: MESSENGER_ID,
          status: 'open',
          last_inbound_at: T(-5),
        });
        await h.storeThread(
          thread(2, {
            last_inbound_at: T(-6),
            csat: { score: 'helpful', at: T(-1) },
          }),
        );
        const [legacy, rated] = await h
          .port()
          .listNewestInbound({ countrySet: HQ, limit: 5 });
        expectExactPortRow(legacy, LIST_THREAD_KEYS);
        expect(legacy).toEqual({
          _id: THREAD(1),
          channel: 'messenger',
          channel_user_id: MESSENGER_ID,
          gogocash_user_id: null,
          linked_how: null,
          status: 'open',
          last_inbound_at: T(-5),
          messaging_window_ends_at: null,
          last_message_at: null,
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
        });
        expect(rated.csat).toEqual({
          score: 'helpful',
          reason: null,
          at: T(-1),
        });
      });
    });

    describe('listNewestInbound, a country set', () => {
      it('answers only chats whose member is in the markets, folding a missing or null market into the home market', async () => {
        await storeMarketWorld();
        const listed = async (countrySet: string[]) =>
          idsOf(await h.port().listNewestInbound({ countrySet, limit: 50 }));

        // TH holds the home market: the member with no market and the one
        // with a null market are in it. VN, a member who no longer exists and
        // an unlinked chat are not.
        expect(await listed(['TH'])).toEqual([THREAD(1), THREAD(3), THREAD(4)]);
        // Without TH there is no fold.
        expect(await listed(['VN'])).toEqual([THREAD(2)]);
        expect(await listed(['MY'])).toEqual([THREAD(6)]);
        expect(await listed(['TH', 'VN'])).toEqual([
          THREAD(1),
          THREAD(2),
          THREAD(3),
          THREAD(4),
        ]);
        expect(await listed(['SG'])).toEqual([]);
      });

      it('cuts at the limit after the scope, newest last inbound first', async () => {
        await h.storeMember({ _id: MEMBER(1), market: 'TH' });
        await h.storeMember({ _id: MEMBER(2), market: 'VN' });
        // The two newest chats are outside TH: they must not take a place.
        // The TH chats' ids rise as their times fall.
        await h.storeThread(
          thread(1, { gogocash_user_id: MEMBER(2), last_inbound_at: T(-1) }),
        );
        await h.storeThread(
          thread(2, { gogocash_user_id: MEMBER(2), last_inbound_at: T(-2) }),
        );
        await h.storeThread(
          thread(5, { gogocash_user_id: MEMBER(1), last_inbound_at: T(-5) }),
        );
        await h.storeThread(
          thread(3, { gogocash_user_id: MEMBER(1), last_inbound_at: T(-3) }),
        );
        await h.storeThread(
          thread(4, { gogocash_user_id: MEMBER(1), last_inbound_at: T(-4) }),
        );
        expect(
          idsOf(
            await h.port().listNewestInbound({ countrySet: ['TH'], limit: 2 }),
          ),
        ).toEqual([THREAD(3), THREAD(4)]);
      });
    });

    describe('listPage, the order', () => {
      it('sorts a chat by its last message, or by its last inbound when it has none, stored null or not stored', async () => {
        // Chat 2's last inbound is the newest of all, but it has a last
        // message, which is the oldest: it sorts last. The ids follow no
        // order of their own.
        await h.storeThread(
          thread(2, { last_inbound_at: T(90), last_message_at: T(-40) }),
        );
        await h.storeThread(
          thread(1, { last_inbound_at: T(-20), last_message_at: null }),
        );
        await h.storeThread(
          thread(3, { last_inbound_at: T(-50), last_message_at: T(-10) }),
        );
        const fromBeforeS4 = thread(4, { last_inbound_at: T(-30) });
        delete fromBeforeS4.last_message_at;
        await h.storeThread(fromBeforeS4);

        const rows = await page();
        expect(idsOf(rows)).toEqual([
          THREAD(3),
          THREAD(1),
          THREAD(4),
          THREAD(2),
        ]);
        expect(rows.map((row) => row.sort_at)).toEqual([
          T(-10),
          T(-20),
          T(-30),
          T(-40),
        ]);
        for (const row of rows) expectExactPortRow(row, PAGE_THREAD_KEYS);
        expect(rows.map((row) => row.last_message_at)).toEqual([
          T(-10),
          null,
          null,
          T(-40),
        ]);
      });

      it('breaks a tie on the sort time by the larger id, across chats with and without a last message', async () => {
        // Stored in an order of their own; ids against the stored order.
        await h.storeThread(thread(3, { last_message_at: T(-10) }));
        await h.storeThread(
          thread(7, { last_inbound_at: T(-10), last_message_at: null }),
        );
        await h.storeThread(thread(5, { last_message_at: T(-10) }));
        await h.storeThread(thread(9, { last_message_at: T(-20) }));
        const noLastMessage = thread(8, { last_inbound_at: T(-10) });
        delete noLastMessage.last_message_at;
        await h.storeThread(noLastMessage);
        await h.storeThread(thread(1, { last_message_at: T(-5) }));

        expect(idsOf(await page())).toEqual([
          THREAD(1),
          THREAD(8),
          THREAD(7),
          THREAD(5),
          THREAD(3),
          THREAD(9),
        ]);
      });

      it('keeps the larger ids of a tie that a source cuts at the limit', async () => {
        // Each source holds three chats at one time, stored smallest id first,
        // and the limit cuts inside the tie: each source must keep its two
        // larger ids before the merge.
        for (const n of [0x31, 0x32, 0x33]) {
          await h.storeThread(thread(n, { last_message_at: T(-10) }));
        }
        for (const n of [0x41, 0x42, 0x43]) {
          await h.storeThread(
            thread(n, { last_inbound_at: T(-20), last_message_at: null }),
          );
        }
        expect(idsOf(await page({ limit: 2 }))).toEqual([
          THREAD(0x33),
          THREAD(0x32),
        ]);
        expect(
          idsOf(
            await page({ limit: 2, before: { at: T(-15), id: THREAD(0x99) } }),
          ),
        ).toEqual([THREAD(0x43), THREAD(0x42)]);
      });

      it('answers at most the limit, from both sources', async () => {
        for (const [n, minutes] of [
          [1, -1],
          [2, -3],
          [3, -5],
        ] as const) {
          await h.storeThread(thread(n, { last_message_at: T(minutes) }));
        }
        for (const [n, minutes] of [
          [4, -2],
          [5, -4],
          [6, -6],
        ] as const) {
          await h.storeThread(
            thread(n, { last_inbound_at: T(minutes), last_message_at: null }),
          );
        }
        expect(idsOf(await page({ limit: 4 }))).toEqual([
          THREAD(1),
          THREAD(4),
          THREAD(2),
          THREAD(5),
        ]);
        expect(idsOf(await page({ limit: 1 }))).toEqual([THREAD(1)]);
        // All from one source, the other's newest left out.
        for (const [n, minutes] of [
          [11, 10],
          [12, 9],
        ] as const) {
          await h.storeThread(thread(n, { last_message_at: T(minutes) }));
        }
        expect(idsOf(await page({ limit: 2 }))).toEqual([
          THREAD(11),
          THREAD(12),
        ]);
      });
    });

    describe('listPage, the filters', () => {
      it('answers only the channel asked for, in both sources, and every channel when none or an empty one is asked for', async () => {
        await h.storeThread(thread(1, { channel: 'line_oa' }));
        await h.storeThread(thread(2, { channel: 'in_app' }));
        await h.storeThread(
          thread(3, { channel: 'line_oa', last_message_at: null }),
        );
        await h.storeThread(
          thread(4, { channel: 'messenger', last_message_at: null }),
        );
        const listed = async (channel?: string) =>
          new Set(idsOf(await page({ channel })));

        expect(await listed('line_oa')).toEqual(
          new Set([THREAD(1), THREAD(3)]),
        );
        expect(await listed('messenger')).toEqual(new Set([THREAD(4)]));
        const every = new Set([THREAD(1), THREAD(2), THREAD(3), THREAD(4)]);
        expect(await listed()).toEqual(every);
        expect(await listed('')).toEqual(every);
      });

      it('answers each status of the list, in both sources, none for an empty list and every status for none', async () => {
        await h.storeThread(thread(1, { status: 'open' }));
        await h.storeThread(thread(2, { status: 'awaiting_draft' }));
        await h.storeThread(thread(3, { status: 'closed' }));
        await h.storeThread(
          thread(4, { status: 'open', last_message_at: null }),
        );
        await h.storeThread(
          thread(5, { status: 'awaiting_draft', last_message_at: null }),
        );
        await h.storeThread(
          thread(6, { status: 'closed', last_message_at: null }),
        );
        const listed = async (statuses?: string[]) =>
          new Set(idsOf(await page({ statuses })));

        expect(await listed(['open', 'awaiting_draft'])).toEqual(
          new Set([THREAD(1), THREAD(2), THREAD(4), THREAD(5)]),
        );
        expect(await listed(['open'])).toEqual(new Set([THREAD(1), THREAD(4)]));
        expect(await listed(['awaiting_draft'])).toEqual(
          new Set([THREAD(2), THREAD(5)]),
        );
        expect(await listed([])).toEqual(new Set());
        expect((await listed()).size).toBe(6);
      });

      it('applies the channel and the statuses together', async () => {
        await h.storeThread(thread(1, { channel: 'line_oa', status: 'open' }));
        await h.storeThread(thread(2, { channel: 'in_app', status: 'open' }));
        await h.storeThread(
          thread(3, { channel: 'line_oa', status: 'closed' }),
        );
        expect(
          idsOf(await page({ channel: 'line_oa', statuses: ['open'] })),
        ).toEqual([THREAD(1)]);
      });
    });

    describe('listPage, the cursor', () => {
      const AT = T(-10);
      const BEFORE = T(-11);
      const AFTER = T(-9);

      /**
       * Chats on each side of every bound of a cursor at `AT`, in both
       * sources: sorted earlier (in); at `AT` with an id below the cursor's
       * (in), the cursor's own (out) and above it (out); sorted later (out);
       * and, for the tie arm's time clause, sorted later with an id below
       * every other (out). The ids of the two sources interleave.
       */
      async function storeAroundCursor(): Promise<void> {
        // With a last message: the cursor reads `last_message_at`. The last
        // inbound times run against it, so a cursor on the wrong time fails.
        for (const [n, last, inbound] of [
          [0x10, BEFORE, T(30)],
          [0x11, AT, T(31)],
          [0x14, AT, T(-90)],
          [0x17, AT, T(-91)],
          [0x1a, AFTER, T(-92)],
          [0x0f, AFTER, T(-93)],
        ] as const) {
          await h.storeThread(
            thread(n, { last_message_at: last, last_inbound_at: inbound }),
          );
        }
        // Without one: the cursor reads `last_inbound_at`.
        for (const [n, inbound] of [
          [0x20, BEFORE],
          [0x12, AT],
          [0x15, AT],
          [0x2a, AFTER],
          [0x0e, AFTER],
        ] as const) {
          await h.storeThread(
            thread(n, { last_message_at: null, last_inbound_at: inbound }),
          );
        }
      }

      it('answers, in each source, the chats sorted earlier and those at the same time with a smaller id, and none other', async () => {
        await storeAroundCursor();
        // At a chat with a last message: its own id is out in that source.
        expect(
          idsOf(await page({ before: { at: AT, id: THREAD(0x14) } })),
        ).toEqual([THREAD(0x12), THREAD(0x11), THREAD(0x20), THREAD(0x10)]);
        // At a chat without one: its own id is out in that source.
        expect(
          idsOf(await page({ before: { at: AT, id: THREAD(0x15) } })),
        ).toEqual([
          THREAD(0x14),
          THREAD(0x12),
          THREAD(0x11),
          THREAD(0x20),
          THREAD(0x10),
        ]);
      });

      it('answers every chat at the cursor time for an id above them all, and only earlier chats for an earlier time', async () => {
        await storeAroundCursor();
        expect(
          idsOf(await page({ before: { at: AT, id: THREAD(0x30) } })),
        ).toEqual([
          THREAD(0x17),
          THREAD(0x15),
          THREAD(0x14),
          THREAD(0x12),
          THREAD(0x11),
          THREAD(0x20),
          THREAD(0x10),
        ]);
        expect(
          idsOf(await page({ before: { at: BEFORE, id: THREAD(0x30) } })),
        ).toEqual([THREAD(0x20), THREAD(0x10)]);
        expect(
          idsOf(await page({ before: { at: BEFORE, id: THREAD(0x01) } })),
        ).toEqual([]);
      });

      it('pages through every chat once, with the limit and the cursor of the last chat answered', async () => {
        await storeAroundCursor();
        const seen: string[] = [];
        let before: SupportInboxPageQuery['before'];
        for (let pages = 0; pages < 10; pages += 1) {
          const rows: SupportInboxPageThread[] = await page({
            limit: 3,
            before,
          });
          seen.push(...idsOf(rows));
          if (rows.length < 3) break;
          const last = rows[rows.length - 1];
          before = { at: last.sort_at!, id: last._id };
        }
        expect(seen).toEqual([
          THREAD(0x2a),
          THREAD(0x1a),
          THREAD(0x0f),
          THREAD(0x0e),
          THREAD(0x17),
          THREAD(0x15),
          THREAD(0x14),
          THREAD(0x12),
          THREAD(0x11),
          THREAD(0x20),
          THREAD(0x10),
        ]);
      });

      it('throws for a cursor id that is not 24 hex characters', async () => {
        await h.storeThread(thread(1));
        await expect(
          page({ before: { at: T(0), id: 'not-a-chat-id' } }),
        ).rejects.toThrow();
      });
    });

    describe('listPage, the market scope', () => {
      it('answers only chats whose member is in the markets, in both sources, folding a missing or null market into the home market', async () => {
        await storeMarketWorld();
        // The same members again, each with a chat that has no last message.
        for (const [n, member] of [
          [11, 1],
          [12, 2],
          [13, 3],
          [14, 4],
          [15, 5],
          [16, 6],
        ] as const) {
          await h.storeThread(
            thread(n, {
              gogocash_user_id: MEMBER(member),
              last_inbound_at: T(-20 - n),
              last_message_at: null,
            }),
          );
        }
        await h.storeThread(
          thread(17, { last_inbound_at: T(-40), last_message_at: null }),
        );
        const listed = async (countrySet: string[] | 'all') =>
          idsOf(await page({ countrySet }));

        expect(await listed(['TH'])).toEqual([
          THREAD(1),
          THREAD(3),
          THREAD(4),
          THREAD(11),
          THREAD(13),
          THREAD(14),
        ]);
        expect(await listed(['VN'])).toEqual([THREAD(2), THREAD(12)]);
        expect((await listed('all')).length).toBe(14);
      });

      it('applies the scope before each source cuts at the limit', async () => {
        await h.storeMember({ _id: MEMBER(1), market: 'TH' });
        await h.storeMember({ _id: MEMBER(2), market: 'VN' });
        // In each source the three newest chats are outside TH. A source cut
        // before its scope would answer none of the TH chats.
        for (const n of [1, 2, 3]) {
          await h.storeThread(
            thread(n, {
              gogocash_user_id: MEMBER(2),
              last_message_at: T(-n),
            }),
          );
          await h.storeThread(
            thread(10 + n, {
              gogocash_user_id: MEMBER(2),
              last_inbound_at: T(-n),
              last_message_at: null,
            }),
          );
        }
        await h.storeThread(
          thread(4, { gogocash_user_id: MEMBER(1), last_message_at: T(-10) }),
        );
        await h.storeThread(
          thread(14, {
            gogocash_user_id: MEMBER(1),
            last_inbound_at: T(-11),
            last_message_at: null,
          }),
        );
        expect(idsOf(await page({ countrySet: ['TH'], limit: 2 }))).toEqual([
          THREAD(4),
          THREAD(14),
        ]);
      });
    });

    describe('listPage, the search', () => {
      /**
       * One chat for each arm of the search, each matching through that arm
       * alone, and a chat that matches none.
       */
      async function storeSearchWorld(): Promise<void> {
        await h.storeMember({ _id: MEMBER(1), username: USERNAME });
        // The member id arm: a member whose id ends in d00d.
        await h.storeMember({ _id: MEMBER(0xd00d), username: 'made-up-plain' });
        await h.storeThread(
          thread(1, { gogocash_user_id: MEMBER(1), last_message_at: T(-1) }),
        );
        await h.storeThread(
          thread(2, {
            gogocash_user_id: MEMBER(0xd00d),
            last_message_at: T(-2),
          }),
        );
        await h.storeThread(
          thread(3, {
            channel: 'line_oa',
            channel_user_id: LINE_ID,
            last_message_at: T(-3),
          }),
        );
        await h.storeThread(
          thread(4, {
            channel: 'messenger',
            channel_user_id: MESSENGER_ID,
            last_message_at: null,
            last_inbound_at: T(-4),
          }),
        );
        await h.storeThread(thread(5, { last_message_at: T(-5) }));
        await h.storeMessage(
          message(51, 5, { body: MEMBER_WORDS, createdAt: T(-5) }),
        );
        await h.storeThread(thread(6, { last_message_at: T(-6) }));
        await h.storeMessage(
          message(61, 6, {
            body: 'made up words of no interest',
            createdAt: T(-6),
          }),
        );
      }
      const searched = async (
        search: string,
        over: Partial<SupportInboxPageQuery> = {},
      ) => idsOf(await page({ search, ...over }));

      it('matches the username, the member id, the LINE id, the Messenger id and the newest delivered message, each on its own', async () => {
        await storeSearchWorld();
        expect(await searched('name-alpha')).toEqual([THREAD(1)]);
        expect(await searched('d00d')).toEqual([THREAD(2)]);
        expect(await searched('line-zulu')).toEqual([THREAD(3)]);
        expect(await searched('psid-quebec')).toEqual([THREAD(4)]);
        expect(await searched('kilo parcel')).toEqual([THREAD(5)]);
        expect(await searched('made-up-nothing')).toEqual([]);
        // No search, or an empty one, reads every chat.
        expect((await searched('')).length).toBe(6);
        expect((await page()).length).toBe(6);
      });

      it('ignores case, and matches the words as written: no character is a pattern', async () => {
        await storeSearchWorld();
        await h.storeThread(thread(7, { last_message_at: T(-7) }));
        await h.storeMessage(
          message(71, 7, {
            body: 'made up words: (order #12)? where',
            createdAt: T(-7),
          }),
        );
        expect(await searched('KILO PARCEL')).toEqual([THREAD(5)]);
        expect(await searched('NAME-ALPHA')).toEqual([THREAD(1)]);
        expect(await searched('LINE-ZULU')).toEqual([THREAD(3)]);
        expect(await searched('D00D')).toEqual([THREAD(2)]);
        expect(await searched('(order #12)?')).toEqual([THREAD(7)]);
        expect(await searched('.*')).toEqual([]);
        expect(await searched('kilo.parcel')).toEqual([]);
        expect(await searched('^made')).toEqual([]);
      });

      it('reads only the newest delivered message: not an older one, not a newer undelivered one, and a tie by the larger id', async () => {
        // Chat 1: the words are in an older message only.
        await h.storeThread(thread(1, { last_message_at: T(-1) }));
        await h.storeMessage(
          message(0x13, 1, { body: MEMBER_WORDS, createdAt: T(-30) }),
        );
        await h.storeMessage(
          message(0x11, 1, { body: 'made up newer words', createdAt: T(-20) }),
        );
        // Chat 2: the newest row with the words was never delivered, once
        // pending and once failed.
        await h.storeThread(thread(2, { last_message_at: T(-2) }));
        await h.storeMessage(
          message(0x21, 2, { body: 'made up words', createdAt: T(-20) }),
        );
        await h.storeMessage(
          message(0x22, 2, {
            direction: 'outbound',
            body: MEMBER_WORDS,
            delivery_state: 'pending',
            createdAt: T(-10),
          }),
        );
        await h.storeMessage(
          message(0x23, 2, {
            direction: 'outbound',
            body: MEMBER_WORDS,
            delivery_state: 'failed',
            createdAt: T(-9),
          }),
        );
        // Chat 3: two messages at one time; the larger id is the newest.
        await h.storeThread(thread(3, { last_message_at: T(-3) }));
        await h.storeMessage(
          message(0x39, 3, { body: MEMBER_WORDS, createdAt: T(-20) }),
        );
        await h.storeMessage(
          message(0x31, 3, { body: 'made up words', createdAt: T(-20) }),
        );
        // Chat 4: the same, the other way round.
        await h.storeThread(thread(4, { last_message_at: T(-4) }));
        await h.storeMessage(
          message(0x41, 4, { body: MEMBER_WORDS, createdAt: T(-20) }),
        );
        await h.storeMessage(
          message(0x49, 4, { body: 'made up words', createdAt: T(-20) }),
        );
        // Chat 5: delivered, staff's, `sent`; chat 6: the member's, no state.
        await h.storeThread(thread(5, { last_message_at: T(-5) }));
        await h.storeMessage(
          message(0x51, 5, {
            direction: 'outbound',
            body: MEMBER_WORDS,
            delivery_state: 'sent',
            createdAt: T(-20),
          }),
        );
        await h.storeThread(thread(6, { last_message_at: T(-6) }));
        await h.storeMessage(
          message(0x61, 6, {
            body: MEMBER_WORDS,
            delivery_state: null,
            createdAt: T(-20),
          }),
        );

        expect(await searched('kilo parcel')).toEqual([
          THREAD(3),
          THREAD(5),
          THREAD(6),
        ]);
      });

      it("does not match a chat by another chat's message, and finds a chat with no delivered message through its other arms", async () => {
        await h.storeThread(thread(1, { last_message_at: T(-1) }));
        await h.storeThread(thread(2, { last_message_at: T(-2) }));
        await h.storeMessage(
          message(21, 2, { body: MEMBER_WORDS, createdAt: T(-2) }),
        );
        await h.storeThread(
          thread(3, {
            channel: 'line_oa',
            channel_user_id: LINE_ID,
            last_message_at: T(-3),
          }),
        );
        await h.storeMessage(
          message(31, 3, {
            direction: 'outbound',
            body: MEMBER_WORDS,
            delivery_state: 'pending',
            createdAt: T(-3),
          }),
        );
        expect(await searched('kilo parcel')).toEqual([THREAD(2)]);
        expect(await searched('line-zulu')).toEqual([THREAD(3)]);
      });

      it('matches the member id of a member who no longer exists, and an unlinked chat by its own id only', async () => {
        // Member d00d is gone; the chat keeps the link.
        await h.storeThread(
          thread(1, {
            gogocash_user_id: MEMBER(0xd00d),
            last_message_at: T(-1),
          }),
        );
        await h.storeThread(
          thread(2, {
            channel: 'messenger',
            channel_user_id: MESSENGER_ID,
            last_message_at: T(-2),
          }),
        );
        expect(await searched('d00d')).toEqual([THREAD(1)]);
        expect(await searched('null')).toEqual([]);
        expect(await searched('psid-quebec')).toEqual([THREAD(2)]);
      });

      it('applies the search before each source cuts at the limit, and with the filters, the scope and the cursor', async () => {
        await h.storeMember({
          _id: MEMBER(1),
          market: 'TH',
          username: USERNAME,
        });
        await h.storeMember({
          _id: MEMBER(2),
          market: 'VN',
          username: USERNAME,
        });
        // In each source the three newest chats do not match.
        for (const n of [1, 2, 3]) {
          await h.storeThread(thread(n, { last_message_at: T(-n) }));
          await h.storeThread(
            thread(10 + n, { last_inbound_at: T(-n), last_message_at: null }),
          );
        }
        await h.storeThread(
          thread(4, { gogocash_user_id: MEMBER(1), last_message_at: T(-10) }),
        );
        await h.storeThread(
          thread(14, {
            gogocash_user_id: MEMBER(1),
            last_inbound_at: T(-11),
            last_message_at: null,
          }),
        );
        await h.storeThread(
          thread(5, {
            gogocash_user_id: MEMBER(2),
            channel: 'line_oa',
            last_message_at: T(-12),
          }),
        );
        expect(await searched('name-alpha', { limit: 2 })).toEqual([
          THREAD(4),
          THREAD(14),
        ]);
        expect(await searched('name-alpha', { countrySet: ['TH'] })).toEqual([
          THREAD(4),
          THREAD(14),
        ]);
        expect(await searched('name-alpha', { countrySet: ['VN'] })).toEqual([
          THREAD(5),
        ]);
        expect(await searched('name-alpha', { channel: 'line_oa' })).toEqual([
          THREAD(5),
        ]);
        expect(
          await searched('name-alpha', {
            before: { at: T(-10), id: THREAD(4) },
          }),
        ).toEqual([THREAD(14), THREAD(5)]);
      });
    });

    describe('newestMessagePerThread', () => {
      const newest = async (
        threadIds: string[],
        kind: 'delivered' | 'topic_tap' | 'member_message',
      ) =>
        new Map(
          (await h.port().newestMessagePerThread(threadIds, kind)).map(
            (row) => [row.threadId, row.message.body],
          ),
        );

      it('delivered: the newest message that is not pending or failed, in any direction, of any kind, a message with no state included', async () => {
        // Chat 1: a newer pending and a newer failed reply are skipped.
        await h.storeThread(thread(1));
        await h.storeMessage(
          message(0x11, 1, { body: 'chat 1 delivered', createdAt: T(-30) }),
        );
        await h.storeMessage(
          message(0x12, 1, {
            direction: 'outbound',
            body: 'chat 1 pending',
            delivery_state: 'pending',
            createdAt: T(-20),
          }),
        );
        await h.storeMessage(
          message(0x13, 1, {
            direction: 'outbound',
            body: 'chat 1 failed',
            delivery_state: 'failed',
            createdAt: T(-10),
          }),
        );
        // Chat 2: a staff reply that was sent, newer than the member's.
        await h.storeThread(thread(2));
        await h.storeMessage(
          message(0x21, 2, { body: 'chat 2 member', createdAt: T(-30) }),
        );
        await h.storeMessage(
          message(0x22, 2, {
            direction: 'outbound',
            kind: 'system',
            body: 'chat 2 sent',
            delivery_state: 'sent',
            createdAt: T(-20),
          }),
        );
        // Chat 3: a member message stored with a null state.
        await h.storeThread(thread(3));
        await h.storeMessage(
          message(0x31, 3, {
            body: 'chat 3 null state',
            delivery_state: null,
            createdAt: T(-30),
          }),
        );
        // Chat 4: only a pending reply.
        await h.storeThread(thread(4));
        await h.storeMessage(
          message(0x41, 4, {
            direction: 'outbound',
            body: 'chat 4 pending',
            delivery_state: 'pending',
            createdAt: T(-30),
          }),
        );

        expect(
          await newest(
            [THREAD(1), THREAD(2), THREAD(3), THREAD(4)],
            'delivered',
          ),
        ).toEqual(
          new Map([
            [THREAD(1), 'chat 1 delivered'],
            [THREAD(2), 'chat 2 sent'],
            [THREAD(3), 'chat 3 null state'],
          ]),
        );
      });

      it('topic tap: the newest inbound message of kind topic with a topic, each clause with its own newer decoy', async () => {
        await h.storeThread(thread(1));
        await h.storeMessage(
          message(0x11, 1, {
            kind: 'topic',
            topic: 'missing_cashback',
            body: 'the tap',
            createdAt: T(-50),
          }),
        );
        // Newer, each failing one clause: outbound; not a topic tap; a null
        // topic; no topic stored.
        await h.storeMessage(
          message(0x12, 1, {
            direction: 'outbound',
            kind: 'topic',
            topic: 'withdrawal',
            body: 'outbound topic',
            createdAt: T(-40),
          }),
        );
        await h.storeMessage(
          message(0x13, 1, {
            kind: 'text',
            topic: 'coupon',
            body: 'a text with a topic',
            createdAt: T(-30),
          }),
        );
        await h.storeMessage(
          message(0x14, 1, {
            kind: 'topic',
            topic: null,
            body: 'a tap with a null topic',
            createdAt: T(-20),
          }),
        );
        await h.storeMessage(
          message(0x15, 1, {
            kind: 'topic',
            body: 'a tap with no topic',
            createdAt: T(-10),
          }),
        );
        // Chat 2: no tap at all.
        await h.storeThread(thread(2));
        await h.storeMessage(message(0x21, 2, { createdAt: T(-10) }));

        const rows = await h
          .port()
          .newestMessagePerThread([THREAD(1), THREAD(2)], 'topic_tap');
        expect(rows).toEqual([
          {
            threadId: THREAD(1),
            message: {
              direction: 'inbound',
              kind: 'topic',
              body: 'the tap',
              topic: 'missing_cashback',
              attachment_ids: null,
              createdAt: T(-50),
            },
          },
        ]);
      });

      it('member message: the newest inbound message of any kind, a newer outbound one skipped', async () => {
        await h.storeThread(thread(1));
        await h.storeMessage(
          message(0x11, 1, {
            kind: 'context',
            body: 'member context',
            createdAt: T(-30),
          }),
        );
        await h.storeMessage(
          message(0x12, 1, {
            direction: 'outbound',
            body: 'staff reply',
            delivery_state: 'sent',
            createdAt: T(-10),
          }),
        );
        await h.storeThread(thread(2));
        await h.storeMessage(
          message(0x21, 2, {
            direction: 'outbound',
            body: 'staff only',
            delivery_state: 'sent',
            createdAt: T(-10),
          }),
        );
        expect(await newest([THREAD(1), THREAD(2)], 'member_message')).toEqual(
          new Map([[THREAD(1), 'member context']]),
        );
      });

      it('takes the newest by creation time, whatever the ids, and a tie by the larger id', async () => {
        // Chat 1: the older message has the larger id.
        await h.storeThread(thread(1));
        await h.storeMessage(
          message(0x19, 1, { body: 'older, larger id', createdAt: T(-20) }),
        );
        await h.storeMessage(
          message(0x11, 1, { body: 'newer, smaller id', createdAt: T(-10) }),
        );
        // Chats 2 and 3: two messages at one time, stored in both orders.
        await h.storeThread(thread(2));
        await h.storeMessage(
          message(0x21, 2, { body: 'tie, smaller id', createdAt: T(-10) }),
        );
        await h.storeMessage(
          message(0x29, 2, { body: 'tie, larger id', createdAt: T(-10) }),
        );
        await h.storeThread(thread(3));
        await h.storeMessage(
          message(0x39, 3, { body: 'tie, larger id', createdAt: T(-10) }),
        );
        await h.storeMessage(
          message(0x31, 3, { body: 'tie, smaller id', createdAt: T(-10) }),
        );
        for (const kind of ['delivered', 'member_message'] as const) {
          expect(await newest([THREAD(1), THREAD(2), THREAD(3)], kind)).toEqual(
            new Map([
              [THREAD(1), 'newer, smaller id'],
              [THREAD(2), 'tie, larger id'],
              [THREAD(3), 'tie, larger id'],
            ]),
          );
        }
      });

      it("answers only the chats asked for, each once, and never another chat's message", async () => {
        await h.storeThread(thread(1));
        await h.storeThread(thread(2));
        await h.storeThread(thread(3));
        await h.storeMessage(message(0x21, 2, { body: 'chat 2' }));
        await h.storeMessage(message(0x31, 3, { body: 'chat 3' }));
        const rows = await h
          .port()
          .newestMessagePerThread(
            [THREAD(1), THREAD(2), THREAD(2)],
            'delivered',
          );
        expect(rows).toEqual([
          expect.objectContaining({ threadId: THREAD(2) }),
        ]);
        expect(rows[0].message.body).toBe('chat 2');
        expect(await h.port().newestMessagePerThread([], 'delivered')).toEqual(
          [],
        );
      });

      it('answers exactly the six fields of a message, null for those it never stored', async () => {
        await h.storeThread(thread(1));
        await h.storeThread(thread(2));
        await h.storeMessage(
          message(0x11, 1, {
            body: 'with a photo',
            attachment_ids: ['made-up-photo-key'],
            delivery_state: 'sent',
            sent_by_admin_id: 'made-up-admin-id',
            createdAt: T(-5),
          }),
        );
        const bare = message(0x21, 2, { createdAt: T(-6) });
        delete bare.body;
        delete bare.kind;
        await h.storeMessage(bare);

        const rows = await h
          .port()
          .newestMessagePerThread([THREAD(1), THREAD(2)], 'delivered');
        const byThread = new Map(rows.map((row) => [row.threadId, row]));
        for (const row of rows) {
          expectExactPortRow(row, ['threadId', 'message']);
          expectExactPortRow(row.message, LATEST_MESSAGE_KEYS);
        }
        expect(byThread.get(THREAD(1))?.message).toEqual({
          direction: 'inbound',
          kind: 'text',
          body: 'with a photo',
          topic: null,
          attachment_ids: ['made-up-photo-key'],
          createdAt: T(-5),
        });
        expect(byThread.get(THREAD(2))?.message).toEqual({
          direction: 'inbound',
          kind: null,
          body: null,
          topic: null,
          attachment_ids: null,
          createdAt: T(-6),
        });
      });

      it('throws for a chat id that is not 24 hex characters', async () => {
        await h.storeThread(thread(1));
        await expect(
          h.port().newestMessagePerThread(['not-a-chat-id'], 'delivered'),
        ).rejects.toThrow();
      });
    });

    describe('usernamesByUserId', () => {
      it('answers the username of each member asked for that exists, once each, and an empty text for none or one that is not text', async () => {
        await h.storeMember({
          _id: MEMBER(1),
          username: USERNAME,
          email: 'made-up@example.invalid',
        });
        await h.storeMember({ _id: MEMBER(2) });
        if (!h.omitNonTextUserFields) {
          await h.storeMember({ _id: MEMBER(3), username: 4417 });
        }
        await h.storeMember({ _id: MEMBER(4), username: 'not asked for' });
        // Member 5 does not exist.

        const rows = await h
          .port()
          .usernamesByUserId([
            MEMBER(1),
            MEMBER(2),
            ...(h.omitNonTextUserFields ? [] : [MEMBER(3)]),
            MEMBER(5),
            MEMBER(1),
            '',
          ]);
        for (const row of rows) expectExactPortRow(row, ['userId', 'username']);
        const expected = new Map([
          [MEMBER(1), USERNAME],
          [MEMBER(2), ''],
        ]);
        if (!h.omitNonTextUserFields) expected.set(MEMBER(3), '');
        expect(new Map(rows.map((row) => [row.userId, row.username]))).toEqual(
          expected,
        );
        expect(rows).toHaveLength(h.omitNonTextUserFields ? 2 : 3);
      });

      it('answers nothing for no member, or only empty ids', async () => {
        await h.storeMember({ _id: MEMBER(1), username: USERNAME });
        expect(await h.port().usernamesByUserId([])).toEqual([]);
        expect(await h.port().usernamesByUserId(['', ''])).toEqual([]);
      });
    });

    describe('logging', () => {
      it("logs nothing on any read, a failed one included, though the rows hold a member's words, names and ids", async () => {
        await h.storeMember({
          _id: MEMBER(1),
          market: 'TH',
          username: USERNAME,
        });
        await h.storeThread(
          thread(1, {
            channel: 'line_oa',
            channel_user_id: LINE_ID,
            gogocash_user_id: MEMBER(1),
            last_message_at: T(-1),
          }),
        );
        await h.storeThread(
          thread(2, {
            channel: 'messenger',
            channel_user_id: MESSENGER_ID,
            last_message_at: null,
            last_inbound_at: T(-2),
          }),
        );
        await h.storeMessage(
          message(11, 1, { body: MEMBER_WORDS, topic: null, createdAt: T(-1) }),
        );
        const logs = captureEveryLog();
        try {
          const port = h.port();
          await port.listNewestInbound({ countrySet: HQ, limit: 5 });
          await port.listNewestInbound({ countrySet: ['TH'], limit: 5 });
          await port.listPage({ countrySet: HQ, limit: 5, search: 'kilo' });
          await port.listPage({
            countrySet: ['TH'],
            limit: 5,
            search: USERNAME,
            before: { at: T(5), id: THREAD(9) },
          });
          await port.newestMessagePerThread(
            [THREAD(1), THREAD(2)],
            'delivered',
          );
          await port.newestMessagePerThread([THREAD(1)], 'topic_tap');
          await port.newestMessagePerThread([THREAD(1)], 'member_message');
          await port.usernamesByUserId([MEMBER(1)]);
          const broken = h.brokenPort();
          // Settled together, so no rejection waits without a handler.
          const failed = await Promise.allSettled([
            broken.listNewestInbound({ countrySet: HQ, limit: 5 }),
            broken.listPage({ countrySet: HQ, limit: 5, search: 'kilo' }),
            broken.newestMessagePerThread([THREAD(1)], 'delivered'),
            broken.usernamesByUserId([MEMBER(1)]),
            port.newestMessagePerThread(['not-a-chat-id'], 'delivered'),
          ]);
          expect(failed.map((result) => result.status)).toEqual(
            Array(5).fill('rejected'),
          );

          expect(logs.calls).toEqual([]);
          expect(logs.writes).toEqual([]);
          const dump = logs.dump();
          for (const secret of [
            MEMBER_WORDS,
            USERNAME,
            LINE_ID,
            MESSENGER_ID,
            MEMBER(1),
            'kilo',
          ]) {
            expect(dump).not.toContain(secret);
          }
        } finally {
          logs.restore();
        }
      });
    });

    describe('a database failure', () => {
      it('makes every read throw, never answer an empty list', async () => {
        const broken = h.brokenPort();
        await expect(
          broken.listNewestInbound({ countrySet: HQ, limit: 5 }),
        ).rejects.toThrow();
        await expect(
          broken.listNewestInbound({ countrySet: ['TH'], limit: 5 }),
        ).rejects.toThrow();
        await expect(
          broken.listPage({ countrySet: HQ, limit: 5 }),
        ).rejects.toThrow();
        await expect(
          broken.listPage({ countrySet: ['TH'], limit: 5, search: 'kilo' }),
        ).rejects.toThrow();
        await expect(
          broken.newestMessagePerThread([THREAD(1)], 'delivered'),
        ).rejects.toThrow();
        await expect(broken.usernamesByUserId([MEMBER(1)])).rejects.toThrow();
      });
    });

    // ---- #6468 Part 7b: the side-menu counts --------------------------------

    type CountFilters = Record<SupportInboxCountKey, SupportInboxThreadFilter>;

    /** No filter in any item, unless `over` gives one. */
    const everyItem = (over: Partial<CountFilters> = {}): CountFilters => ({
      all: {},
      waiting: {},
      in_app: {},
      line_oa: {},
      messenger: {},
      ...over,
    });

    /** The filters of the side menu with nothing picked, as the service sends them. */
    const MENU = everyItem({
      waiting: { statuses: ['open', 'awaiting_draft', 'draft_ready'] },
      in_app: { channel: 'in_app' },
      line_oa: { channel: 'line_oa' },
      messenger: { channel: 'messenger' },
    });

    /**
     * One count without a search, read with the paged list for the same
     * filter and scope: the count must be the number of chats the list
     * answers. Answers the count.
     */
    async function countHolds(
      filter: SupportInboxThreadFilter,
      countrySet: SupportInboxPageQuery['countrySet'] = HQ,
    ): Promise<number> {
      const count = await h.port().countThreads({ filter, countrySet });
      const rows = await page({ ...filter, countrySet, limit: 200 });
      expect({ filter, countrySet, count }).toEqual({
        filter,
        countrySet,
        count: rows.length,
      });
      expect(Number.isInteger(count)).toBe(true);
      return count;
    }

    /**
     * The searched counts, read with the paged list for the same filter,
     * scope and search: each count must be the number of chats the list
     * answers, and the members named must be those of every chat the list
     * answers for the search with no filter, each once, the larger id first,
     * at most `memberLimit`. Answers the searched counts.
     */
    async function searchedHolds(
      search: string,
      over: {
        filters?: CountFilters;
        countrySet?: SupportInboxPageQuery['countrySet'];
        memberLimit?: number;
      } = {},
    ): Promise<SupportInboxSearchCounts> {
      const countrySet = over.countrySet ?? HQ;
      const filters = over.filters ?? MENU;
      const memberLimit = over.memberLimit ?? 50;
      const answer = await h
        .port()
        .countSearchedThreads({ countrySet, search, filters, memberLimit });
      expectExactPortRow(answer, ['counts', 'memberIds']);
      expectExactPortRow(answer.counts, COUNT_KEYS);
      for (const key of COUNT_KEYS) {
        const rows = await page({
          ...filters[key],
          countrySet,
          search,
          limit: 200,
        });
        expect({ key, count: answer.counts[key] }).toEqual({
          key,
          count: rows.length,
        });
      }
      const matched = await page({ countrySet, search, limit: 200 });
      const members = [
        ...new Set(
          matched.flatMap((row) =>
            row.gogocash_user_id === null ? [] : [row.gogocash_user_id],
          ),
        ),
      ]
        .sort()
        .reverse()
        .slice(0, memberLimit);
      expect(answer.memberIds).toEqual(members);
      return answer;
    }

    describe('countThreads', () => {
      it('counts every chat whatever its sort time, and answers 0 for none or a filter that keeps none', async () => {
        expect(
          await h.port().countThreads({ filter: {}, countrySet: HQ }),
        ).toBe(0);
        expect(
          await h.port().countThreads({ filter: {}, countrySet: ['TH'] }),
        ).toBe(0);
        await h.storeThread(thread(1));
        await h.storeThread(thread(2, { last_message_at: null }));
        // From before S4: no last message stored at all.
        await h.storeThread(thread(3, { last_message_at: undefined }));
        expect(await countHolds({})).toBe(3);
        expect(await countHolds({ channel: 'messenger' })).toBe(0);
        expect(await countHolds({ statuses: ['closed'] })).toBe(0);
      });

      it('counts only the channel asked for, and every channel for none or an empty one', async () => {
        await h.storeThread(thread(1, { channel: 'line_oa' }));
        await h.storeThread(
          thread(2, { channel: 'line_oa', last_message_at: null }),
        );
        await h.storeThread(thread(3, { channel: 'in_app' }));
        await h.storeThread(
          thread(4, { channel: 'messenger', last_message_at: null }),
        );
        expect(await countHolds({ channel: 'line_oa' })).toBe(2);
        expect(await countHolds({ channel: 'in_app' })).toBe(1);
        expect(await countHolds({ channel: 'messenger' })).toBe(1);
        expect(await countHolds({})).toBe(4);
        expect(await countHolds({ channel: '' })).toBe(4);
      });

      it('counts each status of the list, none for an empty list and every status for none', async () => {
        await h.storeThread(thread(1, { status: 'open' }));
        await h.storeThread(thread(2, { status: 'awaiting_draft' }));
        await h.storeThread(thread(3, { status: 'closed' }));
        await h.storeThread(
          thread(4, { status: 'open', last_message_at: null }),
        );
        expect(await countHolds({ statuses: ['open', 'awaiting_draft'] })).toBe(
          3,
        );
        expect(await countHolds({ statuses: ['open'] })).toBe(2);
        expect(await countHolds({ statuses: ['awaiting_draft'] })).toBe(1);
        expect(await countHolds({ statuses: [] })).toBe(0);
        expect(await countHolds({})).toBe(4);
      });

      it('applies the channel and the statuses together', async () => {
        await h.storeThread(thread(1, { channel: 'line_oa', status: 'open' }));
        await h.storeThread(thread(2, { channel: 'in_app', status: 'open' }));
        await h.storeThread(
          thread(3, { channel: 'line_oa', status: 'closed' }),
        );
        expect(
          await countHolds({ channel: 'line_oa', statuses: ['open'] }),
        ).toBe(1);
      });

      it('counts only chats whose member is in the markets, folding a missing or null market into the home market, and every chat for head office', async () => {
        await storeMarketWorld();
        // Chats 1, 3 and 4: TH, no market, a null market.
        expect(await countHolds({}, ['TH'])).toBe(3);
        expect(await countHolds({}, ['VN'])).toBe(1);
        // Without TH in the set, nothing folds in.
        expect(await countHolds({}, ['VN', 'MY'])).toBe(2);
        // Head office: the gone member's chat and the unlinked one too.
        expect(await countHolds({}, HQ)).toBe(7);
      });

      it('applies the filter inside the scope', async () => {
        await storeMarketWorld();
        await h.storeThread(
          thread(8, { channel: 'line_oa', gogocash_user_id: MEMBER(1) }),
        );
        await h.storeThread(
          thread(9, {
            channel: 'line_oa',
            status: 'closed',
            gogocash_user_id: MEMBER(1),
          }),
        );
        await h.storeThread(
          thread(10, { channel: 'line_oa', gogocash_user_id: MEMBER(2) }),
        );
        expect(await countHolds({ channel: 'line_oa' }, ['TH'])).toBe(2);
        expect(
          await countHolds({ channel: 'line_oa', statuses: ['open'] }, ['TH']),
        ).toBe(1);
        expect(await countHolds({ channel: 'line_oa' }, ['VN'])).toBe(1);
        expect(await countHolds({ channel: 'line_oa' }, HQ)).toBe(4);
      });
    });

    describe('countSearchedThreads', () => {
      /**
       * One chat for each arm of the search, each matching through that arm
       * alone, in different items, and a chat that matches none.
       */
      async function storeCountSearchWorld(): Promise<void> {
        await h.storeMember({ _id: MEMBER(1), username: USERNAME });
        await h.storeMember({ _id: MEMBER(0xd00d), username: 'made-up-plain' });
        await h.storeThread(thread(1, { gogocash_user_id: MEMBER(1) }));
        await h.storeThread(
          thread(2, {
            gogocash_user_id: MEMBER(0xd00d),
            status: 'closed',
            last_message_at: null,
          }),
        );
        await h.storeThread(
          thread(3, {
            channel: 'line_oa',
            channel_user_id: LINE_ID,
            status: 'awaiting_draft',
          }),
        );
        await h.storeThread(
          thread(4, {
            channel: 'messenger',
            channel_user_id: MESSENGER_ID,
            last_message_at: null,
          }),
        );
        await h.storeThread(
          thread(5, { channel: 'line_oa', status: 'closed' }),
        );
        await h.storeMessage(message(51, 5, { body: MEMBER_WORDS }));
        await h.storeThread(thread(6, { channel: 'messenger' }));
        await h.storeMessage(
          message(61, 6, { body: 'made up words of no interest' }),
        );
      }

      const counts = (
        all: number,
        waiting: number,
        in_app: number,
        line_oa: number,
        messenger: number,
      ) => ({ all, waiting, in_app, line_oa, messenger });

      it('counts and names through each arm of the search on its own: the username, the member id, the LINE id, the Messenger id and the newest delivered message', async () => {
        await storeCountSearchWorld();
        const byName = await searchedHolds('name-alpha');
        expect(byName).toEqual({
          counts: counts(1, 1, 1, 0, 0),
          memberIds: [MEMBER(1)],
        });
        const byId = await searchedHolds('d00d');
        expect(byId).toEqual({
          counts: counts(1, 0, 1, 0, 0),
          memberIds: [MEMBER(0xd00d)],
        });
        // Unlinked chats: counted, and nobody named.
        expect(await searchedHolds('line-zulu')).toEqual({
          counts: counts(1, 1, 0, 1, 0),
          memberIds: [],
        });
        expect(await searchedHolds('psid-quebec')).toEqual({
          counts: counts(1, 1, 0, 0, 1),
          memberIds: [],
        });
        expect(await searchedHolds('kilo parcel')).toEqual({
          counts: counts(1, 0, 0, 1, 0),
          memberIds: [],
        });
        expect(await searchedHolds('made-up-nothing')).toEqual({
          counts: counts(0, 0, 0, 0, 0),
          memberIds: [],
        });
      });

      it('answers 0 for every count and names nobody in an empty store', async () => {
        expect(await searchedHolds('kilo')).toEqual({
          counts: counts(0, 0, 0, 0, 0),
          memberIds: [],
        });
        expect(await searchedHolds('kilo', { countrySet: ['TH'] })).toEqual({
          counts: counts(0, 0, 0, 0, 0),
          memberIds: [],
        });
      });

      it("counts each item through its own filter, on the chats the search keeps: each filter's channel and statuses, an empty list, and none", async () => {
        // Every chat but the last matches the search.
        for (const [n, channel, status, last] of [
          [1, 'in_app', 'open', T(-1)],
          [2, 'in_app', 'closed', T(-2)],
          [3, 'line_oa', 'open', T(-3)],
          [4, 'line_oa', 'awaiting_draft', null],
          [5, 'messenger', 'closed', null],
        ] as const) {
          await h.storeThread(
            thread(n, { channel, status, last_message_at: last }),
          );
          await h.storeMessage(
            message(10 * n, n, { body: `made up quiz words ${n}` }),
          );
        }
        // Would open several items, but the search does not match it.
        await h.storeThread(thread(6, { channel: 'line_oa', status: 'open' }));
        await h.storeMessage(message(60, 6, { body: 'made up other words' }));

        const answer = await searchedHolds('quiz', {
          filters: {
            all: {},
            waiting: { statuses: ['open', 'awaiting_draft'] },
            in_app: { channel: 'in_app' },
            line_oa: { channel: 'line_oa', statuses: ['open'] },
            messenger: { channel: 'messenger', statuses: [] },
          },
        });
        expect(answer.counts).toEqual(counts(5, 3, 2, 1, 0));
      });

      it('ignores case, and matches the words as written: no character is a pattern', async () => {
        await storeCountSearchWorld();
        await h.storeThread(thread(7, { channel: 'messenger' }));
        await h.storeMessage(
          message(71, 7, { body: 'made up words: (order #12)? where' }),
        );
        expect((await searchedHolds('KILO PARCEL')).counts).toEqual(
          counts(1, 0, 0, 1, 0),
        );
        expect((await searchedHolds('NAME-ALPHA')).memberIds).toEqual([
          MEMBER(1),
        ]);
        expect((await searchedHolds('D00D')).memberIds).toEqual([
          MEMBER(0xd00d),
        ]);
        expect((await searchedHolds('(order #12)?')).counts).toEqual(
          counts(1, 1, 0, 0, 1),
        );
        for (const pattern of ['.*', 'kilo.parcel', '^made']) {
          expect((await searchedHolds(pattern)).counts.all).toBe(0);
        }
      });

      it('reads only the newest delivered message: not an older one, not a newer undelivered one, and a tie by the larger id', async () => {
        // Chat 1: the words are in an older message only.
        await h.storeThread(thread(1));
        await h.storeMessage(
          message(0x13, 1, { body: MEMBER_WORDS, createdAt: T(-30) }),
        );
        await h.storeMessage(
          message(0x11, 1, { body: 'made up newer words', createdAt: T(-20) }),
        );
        // Chat 2: the newest row with the words was never delivered.
        await h.storeThread(thread(2));
        await h.storeMessage(
          message(0x21, 2, { body: 'made up words', createdAt: T(-20) }),
        );
        await h.storeMessage(
          message(0x22, 2, {
            direction: 'outbound',
            body: MEMBER_WORDS,
            delivery_state: 'pending',
            createdAt: T(-10),
          }),
        );
        await h.storeMessage(
          message(0x23, 2, {
            direction: 'outbound',
            body: MEMBER_WORDS,
            delivery_state: 'failed',
            createdAt: T(-9),
          }),
        );
        // Chat 3: two messages at one time; the larger id is the newest.
        await h.storeThread(thread(3, { channel: 'line_oa' }));
        await h.storeMessage(
          message(0x39, 3, { body: MEMBER_WORDS, createdAt: T(-20) }),
        );
        await h.storeMessage(
          message(0x31, 3, { body: 'made up words', createdAt: T(-20) }),
        );
        // Chat 4: the same, the other way round.
        await h.storeThread(thread(4, { channel: 'line_oa' }));
        await h.storeMessage(
          message(0x41, 4, { body: MEMBER_WORDS, createdAt: T(-20) }),
        );
        await h.storeMessage(
          message(0x49, 4, { body: 'made up words', createdAt: T(-20) }),
        );
        // Chat 5: delivered, staff's, `sent`; chat 6: the member's, no state.
        await h.storeThread(thread(5, { channel: 'messenger' }));
        await h.storeMessage(
          message(0x51, 5, {
            direction: 'outbound',
            body: MEMBER_WORDS,
            delivery_state: 'sent',
            createdAt: T(-20),
          }),
        );
        await h.storeThread(thread(6, { channel: 'messenger' }));
        await h.storeMessage(
          message(0x61, 6, {
            body: MEMBER_WORDS,
            delivery_state: null,
            createdAt: T(-20),
          }),
        );
        expect((await searchedHolds('kilo parcel')).counts).toEqual(
          counts(3, 3, 0, 1, 2),
        );
      });

      it('applies the scope before the search, folding a missing or null market into the home market, and names only members in the markets', async () => {
        await storeMarketWorld();
        // Every chat holds the words, so only the scope decides.
        for (const n of [1, 2, 3, 4, 5, 6, 7]) {
          await h.storeMessage(message(10 * n, n, { body: MEMBER_WORDS }));
        }
        expect(
          await searchedHolds('kilo parcel', { countrySet: ['TH'] }),
        ).toEqual({
          counts: counts(3, 3, 3, 0, 0),
          memberIds: [MEMBER(4), MEMBER(3), MEMBER(1)],
        });
        expect(
          await searchedHolds('kilo parcel', { countrySet: ['VN', 'MY'] }),
        ).toEqual({
          counts: counts(2, 2, 2, 0, 0),
          memberIds: [MEMBER(6), MEMBER(2)],
        });
        // Head office: the unlinked chat is counted and names nobody; the
        // member who no longer exists is named by the chat's link.
        expect(await searchedHolds('kilo parcel')).toEqual({
          counts: counts(7, 7, 6, 1, 0),
          memberIds: [
            MEMBER(6),
            MEMBER(5),
            MEMBER(4),
            MEMBER(3),
            MEMBER(2),
            MEMBER(1),
          ],
        });
      });

      it('names each member once, the larger id first, at most the limit after the order, whatever the filters, and nobody for an unlinked chat', async () => {
        // Stored smallest id first, so the order they are read in is not
        // the order they are named in.
        for (const n of [0x31, 0x32, 0x33, 0x34, 0x35]) {
          await h.storeMember({ _id: MEMBER(n), username: `made-up-m${n}` });
        }
        const chat = async (
          n: number,
          over: Partial<StoredThreadFixture>,
          words: string,
        ) => {
          await h.storeThread(thread(n, over));
          await h.storeMessage(message(n, n, { body: words }));
        };
        await chat(1, { gogocash_user_id: MEMBER(0x31) }, 'made up quiz one');
        // Member 32 has two chats, the second a LINE chat whose own id is
        // not the member's: named once, by the member's id.
        await chat(2, { gogocash_user_id: MEMBER(0x32) }, 'made up quiz two');
        await chat(
          3,
          {
            channel: 'line_oa',
            channel_user_id: 'U-made-up-line-thirty-two',
            gogocash_user_id: MEMBER(0x32),
          },
          'made up quiz three',
        );
        await chat(4, { gogocash_user_id: MEMBER(0x33) }, 'made up quiz four');
        await chat(
          5,
          { channel: 'messenger', gogocash_user_id: MEMBER(0x34) },
          'made up quiz five',
        );
        // Member 35's chat does not match the search.
        await chat(6, { gogocash_user_id: MEMBER(0x35) }, 'made up other');
        // An unlinked chat that matches.
        await chat(
          7,
          { channel: 'line_oa', channel_user_id: LINE_ID },
          'made up quiz seven',
        );

        // No item keeps any chat, and every member is still named.
        const none = everyItem({
          all: { statuses: [] },
          waiting: { statuses: [] },
          in_app: { statuses: [] },
          line_oa: { statuses: [] },
          messenger: { statuses: [] },
        });
        expect(await searchedHolds('quiz', { filters: none })).toEqual({
          counts: counts(0, 0, 0, 0, 0),
          memberIds: [MEMBER(0x34), MEMBER(0x33), MEMBER(0x32), MEMBER(0x31)],
        });
        expect(
          (await searchedHolds('quiz', { memberLimit: 3 })).memberIds,
        ).toEqual([MEMBER(0x34), MEMBER(0x33), MEMBER(0x32)]);
        expect(
          (await searchedHolds('quiz', { memberLimit: 1 })).memberIds,
        ).toEqual([MEMBER(0x34)]);
        expect((await searchedHolds('quiz')).counts).toEqual(
          counts(6, 6, 3, 2, 1),
        );
      });
    });

    describe('the counts: logging and a database failure', () => {
      it("logs nothing on a count, a failed one included, though the rows hold a member's words, names and ids", async () => {
        await h.storeMember({
          _id: MEMBER(1),
          market: 'TH',
          username: USERNAME,
        });
        await h.storeThread(
          thread(1, {
            channel: 'line_oa',
            channel_user_id: LINE_ID,
            gogocash_user_id: MEMBER(1),
          }),
        );
        await h.storeThread(
          thread(2, { channel: 'messenger', channel_user_id: MESSENGER_ID }),
        );
        await h.storeMessage(message(11, 1, { body: MEMBER_WORDS }));
        const logs = captureEveryLog();
        try {
          const port = h.port();
          await port.countThreads({ filter: {}, countrySet: HQ });
          await port.countThreads({
            filter: { channel: 'line_oa', statuses: ['open'] },
            countrySet: ['TH'],
          });
          await port.countSearchedThreads({
            countrySet: HQ,
            search: 'kilo',
            filters: MENU,
            memberLimit: 50,
          });
          await port.countSearchedThreads({
            countrySet: ['TH'],
            search: USERNAME,
            filters: MENU,
            memberLimit: 50,
          });
          const broken = h.brokenPort();
          // Settled together, so no rejection waits without a handler.
          const failed = await Promise.allSettled([
            broken.countThreads({ filter: {}, countrySet: HQ }),
            broken.countThreads({ filter: {}, countrySet: ['TH'] }),
            broken.countSearchedThreads({
              countrySet: HQ,
              search: 'kilo',
              filters: MENU,
              memberLimit: 50,
            }),
          ]);
          expect(failed.map((result) => result.status)).toEqual(
            Array(3).fill('rejected'),
          );

          expect(logs.calls).toEqual([]);
          expect(logs.writes).toEqual([]);
          const dump = logs.dump();
          for (const secret of [
            MEMBER_WORDS,
            USERNAME,
            LINE_ID,
            MESSENGER_ID,
            MEMBER(1),
            'kilo',
          ]) {
            expect(dump).not.toContain(secret);
          }
        } finally {
          logs.restore();
        }
      });

      it('makes every count throw, never answer 0', async () => {
        const broken = h.brokenPort();
        await expect(
          broken.countThreads({ filter: {}, countrySet: HQ }),
        ).rejects.toThrow();
        await expect(
          broken.countThreads({ filter: {}, countrySet: ['TH'] }),
        ).rejects.toThrow();
        await expect(
          broken.countSearchedThreads({
            countrySet: ['TH'],
            search: 'kilo',
            filters: MENU,
            memberLimit: 50,
          }),
        ).rejects.toThrow();
      });
    });
  });
}
