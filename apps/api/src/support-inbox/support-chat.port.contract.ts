import { captureEveryLog } from 'src/test-support/capture-every-log';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  NewMemberMessage,
  SupportChatContextSnapshot,
  SupportChatMessage,
  SupportChatPort,
} from './support-chat.port';

/**
 * The contract every `SupportChatPort` adapter keeps (#6468 Part 4). The
 * MongoDB adapter runs it now; a later adapter runs the same suite. Data is
 * synthetic. The harness writes threads and messages outside the port, with
 * chosen ids, so each case starts from stored rows it controls.
 *
 * What the suite pins, method by method: every predicate of a filter has a
 * decoy row that meets every other condition and differs in that one alone;
 * every branch of a disjunction (the two branches of a keyset, the two states
 * a member must not see, the absent state beside the sent one) has a row that
 * matches only through it; a time bound has a row exactly on it and a row one
 * millisecond outside; every limit has more rows than the limit; every sort
 * key has ties of three; and a write that changes nothing leaves every
 * stored row as it was, which the suite reads whole.
 */
export interface SupportChatContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): SupportChatPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Writes one thread exactly as given, outside the port. */
  storeThread(row: StoredThreadFixture): Promise<void>;
  /** Writes one message exactly as given, outside the port. */
  storeMessage(row: StoredMessageFixture): Promise<void>;
  /**
   * Every thread, read outside the port, in order of id, with every id as
   * hex and without store-only fields. A field that was never stored is
   * absent from the row, not null.
   */
  storedThreads(): Promise<Array<Record<string, unknown>>>;
  /** Every message, read the same way. */
  storedMessages(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): SupportChatPort;
}

export type StoredThreadFixture = {
  _id: string;
  channel: string;
  channel_user_id: string;
  /** A member id as hex, or null. `undefined` leaves the field out. */
  gogocash_user_id?: string | null;
  status: string;
  /** `undefined` leaves the field out, as a thread no member has read has it. */
  member_last_read_at?: Date | null;
  /** A message id as hex, or null. `undefined` leaves the field out. */
  member_last_read_id?: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type StoredMessageFixture = {
  _id: string;
  thread_id: string;
  channel: string;
  provider_message_id: string;
  direction: string;
  body: string;
  /** Every optional field is left out of the stored row when it is `undefined`. */
  sent_by_admin_id?: string | null;
  sender_display_name?: string | null;
  kind?: string | null;
  system_code?: string | null;
  system_vars?: Record<string, unknown> | null;
  topic?: string | null;
  context?: {
    type: string;
    /** A claim or withdrawal id, as hex. */
    ref_id: string;
    snapshot?: SupportChatContextSnapshot | null;
  } | null;
  outcome?: string | null;
  delivery_kind?: string | null;
  delivery_state?: string;
  attachment_ids?: string[];
  createdAt?: Date;
  updatedAt?: Date;
};

const NOW = new Date('2026-11-15T05:00:00.000Z');
const ms = (offset: number) => new Date(NOW.getTime() + offset);
const CREATED = new Date('2026-01-01T00:00:00.000Z');

const hexId = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => hexId('64b0', n);
const threadId = (n: number) => hexId('64b1', n);
const messageId = (n: number) => hexId('64b2', n);
const refId = (n: number) => hexId('64b3', n);
const ABSENT_MESSAGE = messageId(0xfff);
const ABSENT_THREAD = threadId(0xfff);

/** What a member wrote, for the never-logged test. One line, no quote. */
const MEMBER_TEXT = 'violet ledger pigeon asks about order 7731';
const SHOP_TEXT = 'Synthetic Marmot Emporium';

const SNAPSHOT: SupportChatContextSnapshot = {
  shop_name: SHOP_TEXT,
  source_status: 'under_review',
  amount_minor: 12345,
  currency: 'THB',
  occurred_at: ms(-86_400_000),
};

function thread(
  n: number,
  over: Partial<StoredThreadFixture> = {},
): StoredThreadFixture {
  return {
    _id: threadId(n),
    channel: 'in_app',
    channel_user_id: memberId(n),
    gogocash_user_id: memberId(n),
    status: 'open',
    createdAt: CREATED,
    updatedAt: CREATED,
    ...over,
  };
}

function message(
  n: number,
  threadN: number,
  createdAt: Date | undefined,
  over: Partial<StoredMessageFixture> = {},
): StoredMessageFixture {
  return {
    _id: messageId(n),
    thread_id: threadId(threadN),
    channel: 'in_app',
    provider_message_id: `synthetic-provider-message-${n}`,
    direction: 'inbound',
    body: `synthetic member text ${n}`,
    createdAt,
    ...over,
  };
}

const idsOf = (rows: SupportChatMessage[]) => rows.map((row) => row._id);
const ids = (...ns: number[]) => ns.map(messageId);

/** The keys of a message row with every optional field stored. */
const FULL_KEYS = [
  '_id',
  'thread_id',
  'direction',
  'body',
  'kind',
  'system_code',
  'system_vars',
  'topic',
  'context',
  'outcome',
  'createdAt',
];
/** The keys of a message row with no optional field stored. */
const BARE_KEYS = ['_id', 'thread_id', 'direction', 'body', 'createdAt'];

export function describeSupportChatPortContract(
  name: string,
  harness: () => SupportChatContractHarness,
): void {
  describe(`SupportChatPort contract: ${name}`, () => {
    let h: SupportChatContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /** Every stored row, whole, as both collections hold it now. */
    async function snapshot() {
      return {
        threads: await h.storedThreads(),
        messages: await h.storedMessages(),
      };
    }

    // The cursor row is message 50, at T. Thread 1 is the member's; thread 2
    // is another member's, with rows around the same times.
    //
    //   earlier than the cursor
    //      1: T-5000       older than the 2 s window, a small id
    //      2: T-2001       one millisecond outside the window
    //      3: T-2000       exactly on the window start
    //      4, 5, 6: T-1500 a tie of three, stored 5, 4, 6
    //     70: T-1000       an earlier time with an id larger than the cursor's
    //     20: T-1000       pending (a claim in flight), never shown
    //     23: T-500        failed, never shown
    //   at the cursor's time
    //     49, 50, 51: T    a smaller id, the cursor, a larger id
    //   later than the cursor
    //     80: T+500        a later time with an id larger than the cursor's
    //     22: T+700        delivery state `sent`, shown
    //     24: T+800        pending, never shown
    //     21: T+1000       failed, never shown
    //      7, 8, 9: T+1500 a tie of three, stored 9, 7, 8
    //     11: T+3000       a later time with a small id
    //   thread 2: 30 at T-1000, 31 at T+1000, 32 at T, all visible
    const T = ms(-10_000);
    const at = (offset: number) => new Date(T.getTime() + offset);
    const CURSOR = { at: T, id: messageId(50) };
    async function storeWorld() {
      await h.storeThread(thread(1));
      await h.storeThread(thread(2));
      const rows = [
        message(11, 1, at(3_000)),
        message(9, 1, at(1_500), { direction: 'outbound' }),
        message(7, 1, at(1_500)),
        message(8, 1, at(1_500), { direction: 'outbound' }),
        message(21, 1, at(1_000), {
          direction: 'outbound',
          delivery_state: 'failed',
        }),
        message(24, 1, at(800), {
          direction: 'outbound',
          delivery_state: 'pending',
        }),
        message(22, 1, at(700), {
          direction: 'outbound',
          delivery_state: 'sent',
        }),
        message(80, 1, at(500)),
        message(51, 1, at(0)),
        message(49, 1, at(0), { direction: 'outbound' }),
        message(50, 1, at(0)),
        message(23, 1, at(-500), {
          direction: 'outbound',
          delivery_state: 'failed',
        }),
        message(20, 1, at(-1_000), {
          direction: 'outbound',
          delivery_state: 'pending',
        }),
        message(70, 1, at(-1_000)),
        message(5, 1, at(-1_500)),
        message(4, 1, at(-1_500)),
        message(6, 1, at(-1_500), { direction: 'outbound' }),
        message(3, 1, at(-2_000)),
        message(2, 1, at(-2_001)),
        message(1, 1, at(-5_000)),
        message(30, 2, at(-1_000)),
        message(31, 2, at(1_000)),
        message(32, 2, at(0)),
      ];
      for (const row of rows) await h.storeMessage(row);
    }
    // Every visible message of thread 1, newest first: the order of a page.
    const WORLD_NEWEST_FIRST = ids(
      11,
      9,
      8,
      7,
      22,
      80,
      51,
      50,
      49,
      70,
      6,
      5,
      4,
      3,
      2,
      1,
    );

    /** A bare-bones valid message to store, in thread `threadN`. */
    function newMessage(
      n: number,
      over: Partial<NewMemberMessage> = {},
    ): NewMemberMessage {
      return {
        threadId: threadId(1),
        providerMessageId: `in_app:${memberId(1)}:client-${n}`,
        body: `member words ${n}`,
        kind: 'text',
        topic: null,
        context: null,
        outcome: null,
        ...over,
      };
    }

    describe('listMessagePage', () => {
      it('lists the member-visible messages newest first, with the time as the first key and the larger id first among equal times', async () => {
        await storeWorld();
        const before = await snapshot();

        const page = await h
          .port()
          .listMessagePage({ threadId: threadId(1), before: null, limit: 100 });

        expect(idsOf(page)).toEqual(WORLD_NEWEST_FIRST);
        expect(await snapshot()).toEqual(before);
      });

      it('stops at the limit, which is smaller than the rows that match, and keeps the newest', async () => {
        await storeWorld();

        const page = await h
          .port()
          .listMessagePage({ threadId: threadId(1), before: null, limit: 7 });

        expect(idsOf(page)).toEqual(WORLD_NEWEST_FIRST.slice(0, 7));
        const exact = await h
          .port()
          .listMessagePage({ threadId: threadId(1), before: null, limit: 16 });
        expect(idsOf(exact)).toEqual(WORLD_NEWEST_FIRST);
      });

      it('lists only the messages strictly before the cursor, through the earlier time or through the same time and a smaller id', async () => {
        await storeWorld();

        const page = await h.port().listMessagePage({
          threadId: threadId(1),
          before: CURSOR,
          limit: 100,
        });

        // 49 only through the same-time branch; 70 (a larger id) and the rest
        // only through the earlier-time branch. Not 50 itself, not 51, not
        // any later time, not the hidden or another thread's.
        expect(idsOf(page)).toEqual(ids(49, 70, 6, 5, 4, 3, 2, 1));
        const limited = await h.port().listMessagePage({
          threadId: threadId(1),
          before: CURSOR,
          limit: 5,
        });
        expect(idsOf(limited)).toEqual(ids(49, 70, 6, 5, 4));
      });

      it('pages after a cursor whose message is not stored, and walks every message once across the ties', async () => {
        await storeWorld();
        const port = h.port();
        // The cursor row is deleted before the next page, as a sweep does.
        await expect(port.deleteMessage(messageId(50))).resolves.toBe(true);
        const afterGone = await port.listMessagePage({
          threadId: threadId(1),
          before: CURSOR,
          limit: 100,
        });
        expect(idsOf(afterGone)).toEqual(ids(49, 70, 6, 5, 4, 3, 2, 1));

        const walked: string[] = [];
        let before: { at: Date; id: string } | null = null;
        for (let guard = 0; guard < 20; guard += 1) {
          const page: SupportChatMessage[] = await port.listMessagePage({
            threadId: threadId(1),
            before,
            limit: 3,
          });
          if (page.length === 0) break;
          walked.push(...idsOf(page));
          const last = page[page.length - 1];
          before = { at: last.createdAt as Date, id: last._id };
        }
        expect(walked).toEqual(
          WORLD_NEWEST_FIRST.filter((id) => id !== messageId(50)),
        );
      });

      it('lists nothing of another thread, and nothing for a thread with no messages', async () => {
        await storeWorld();
        await h.storeThread(thread(3));

        const other = await h
          .port()
          .listMessagePage({ threadId: threadId(2), before: null, limit: 100 });
        expect(idsOf(other)).toEqual(ids(31, 32, 30));
        await expect(
          h.port().listMessagePage({
            threadId: threadId(3),
            before: null,
            limit: 100,
          }),
        ).resolves.toEqual([]);
        await expect(
          h.port().listMessagePage({
            threadId: ABSENT_THREAD,
            before: null,
            limit: 100,
          }),
        ).resolves.toEqual([]);
      });

      it('hides a message whose delivery state is pending, and one whose state is failed, and shows one with no state or a sent one', async () => {
        await h.storeThread(thread(1));
        await h.storeMessage(message(1, 1, at(-4_000)));
        await h.storeMessage(
          message(2, 1, at(-3_000), { delivery_state: 'pending' }),
        );
        await h.storeMessage(
          message(3, 1, at(-2_000), { delivery_state: 'failed' }),
        );
        await h.storeMessage(
          message(4, 1, at(-1_000), { delivery_state: 'sent' }),
        );
        await h.storeMessage(message(5, 1, at(0)));

        const page = await h
          .port()
          .listMessagePage({ threadId: threadId(1), before: null, limit: 100 });

        expect(idsOf(page)).toEqual(ids(5, 4, 1));
      });

      it('returns a message with every optional field, one with none, and one with null fields, as plain rows with ids as hex', async () => {
        await h.storeThread(thread(1));
        await h.storeMessage(
          message(1, 1, at(-3_000), {
            kind: 'context',
            system_code: null,
            system_vars: null,
            topic: null,
            context: {
              type: 'missing_order',
              ref_id: refId(1),
              snapshot: SNAPSHOT,
            },
            outcome: null,
          }),
        );
        await h.storeMessage(
          message(2, 1, at(-2_000), {
            direction: 'outbound',
            kind: 'auto_reply',
            system_code: 'ack',
            system_vars: { hours: 'Mon-Fri' },
            topic: 'coupon',
            context: { type: 'withdrawal', ref_id: refId(2), snapshot: null },
            outcome: 'helped',
            // Never returned: staff, provider and delivery fields.
            sent_by_admin_id: 'admin-7',
            sender_display_name: 'Synthetic Agent',
            delivery_kind: 'in_app',
            delivery_state: 'sent',
            attachment_ids: ['attachment-1'],
            updatedAt: at(-1_999),
          }),
        );
        await h.storeMessage(message(3, 1, at(-1_000)));
        await h.storeMessage(
          message(4, 1, at(0), {
            context: { type: 'missing_order', ref_id: refId(4) },
          }),
        );

        const page = await h
          .port()
          .listMessagePage({ threadId: threadId(1), before: null, limit: 100 });

        const [withContextOnly, bare, full, withSnapshot] = [
          page[0],
          page[1],
          page[2],
          page[3],
        ];
        // newest first: 4, 3, 2, 1
        expect(idsOf(page)).toEqual(ids(4, 3, 2, 1));
        expectExactPortRow(withContextOnly, [
          '_id',
          'thread_id',
          'direction',
          'body',
          'context',
          'createdAt',
        ]);
        expect(withContextOnly.context).toEqual({
          type: 'missing_order',
          ref_id: refId(4),
        });
        expectExactPortRow(bare, BARE_KEYS);
        expectExactPortRow(full, FULL_KEYS);
        expect(full).toEqual({
          _id: messageId(2),
          thread_id: threadId(1),
          direction: 'outbound',
          body: 'synthetic member text 2',
          kind: 'auto_reply',
          system_code: 'ack',
          system_vars: { hours: 'Mon-Fri' },
          topic: 'coupon',
          context: { type: 'withdrawal', ref_id: refId(2), snapshot: null },
          outcome: 'helped',
          createdAt: at(-2_000),
        });
        expectExactPortRow(withSnapshot, FULL_KEYS);
        expect(withSnapshot).toEqual({
          _id: messageId(1),
          thread_id: threadId(1),
          direction: 'inbound',
          body: 'synthetic member text 1',
          kind: 'context',
          system_code: null,
          system_vars: null,
          topic: null,
          context: {
            type: 'missing_order',
            ref_id: refId(1),
            snapshot: SNAPSHOT,
          },
          outcome: null,
          createdAt: at(-3_000),
        });
        expect(withSnapshot.context?.snapshot?.occurred_at).toBeInstanceOf(
          Date,
        );
      });

      it('throws for an id that is not hex, after the same call with real ids answered', async () => {
        await storeWorld();
        const before = await snapshot();
        const good = { threadId: threadId(1), before: CURSOR, limit: 3 };
        await expect(h.port().listMessagePage(good)).resolves.toHaveLength(3);

        await expect(
          h.port().listMessagePage({ ...good, threadId: 'not-an-id' }),
        ).rejects.toThrow();
        await expect(
          h
            .port()
            .listMessagePage({ ...good, before: { at: T, id: 'not-an-id' } }),
        ).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
      });

      it('throws when the database fails, after the same call on a working port answered', async () => {
        await storeWorld();
        const call = { threadId: threadId(1), before: null, limit: 3 };
        await expect(h.port().listMessagePage(call)).resolves.toHaveLength(3);

        await expect(h.brokenPort().listMessagePage(call)).rejects.toThrow();
      });
    });

    describe('listNewerMessages', () => {
      it('lists the visible messages after the cursor oldest first, through a later time or through the same time and a larger id, with the smaller id first among equal times', async () => {
        await storeWorld();
        const before = await snapshot();

        const page = await h.port().listNewerMessages({
          threadId: threadId(1),
          after: CURSOR,
          limit: 100,
        });

        // 51 only through the same-time branch; 80 (a larger id) and 11 (a
        // smaller id) through the later-time branch. Not 50, not 49, not 70
        // (an earlier time with a larger id), not the hidden ones, not another
        // thread's.
        expect(idsOf(page)).toEqual(ids(51, 80, 22, 7, 8, 9, 11));
        expect(await snapshot()).toEqual(before);
      });

      it('stops at the limit, which is smaller than the rows that match, and keeps the oldest', async () => {
        await storeWorld();

        const page = await h.port().listNewerMessages({
          threadId: threadId(1),
          after: CURSOR,
          limit: 5,
        });

        expect(idsOf(page)).toEqual(ids(51, 80, 22, 7, 8));
        const exact = await h.port().listNewerMessages({
          threadId: threadId(1),
          after: CURSOR,
          limit: 7,
        });
        expect(idsOf(exact)).toEqual(ids(51, 80, 22, 7, 8, 9, 11));
      });

      it('lists after a cursor whose message is not stored, and nothing past the newest message', async () => {
        await storeWorld();
        const port = h.port();

        const absent = await port.listNewerMessages({
          threadId: threadId(1),
          after: { at: at(0), id: messageId(0xabc) },
          limit: 100,
        });
        // 0xabc is larger than every id at the same time, so only later times.
        expect(idsOf(absent)).toEqual(ids(80, 22, 7, 8, 9, 11));
        await expect(
          port.listNewerMessages({
            threadId: threadId(1),
            after: { at: at(3_000), id: messageId(11) },
            limit: 100,
          }),
        ).resolves.toEqual([]);
      });

      it('lists nothing of another thread, and the other thread lists its own', async () => {
        await storeWorld();

        const other = await h.port().listNewerMessages({
          threadId: threadId(2),
          after: { at: at(-5_000), id: messageId(0) },
          limit: 100,
        });

        expect(idsOf(other)).toEqual(ids(30, 32, 31));
      });

      it('hides a pending and a failed message after the cursor, and shows the sent one', async () => {
        await storeWorld();

        const page = await h.port().listNewerMessages({
          threadId: threadId(1),
          after: { at: at(600), id: messageId(0) },
          limit: 100,
        });

        // 24 (pending, T+800) and 21 (failed, T+1000) are between 22 and 7.
        expect(idsOf(page)).toEqual(ids(22, 7, 8, 9, 11));
      });

      it('throws for an id that is not hex, after the same call with real ids answered', async () => {
        await storeWorld();
        const good = { threadId: threadId(1), after: CURSOR, limit: 3 };
        await expect(h.port().listNewerMessages(good)).resolves.toHaveLength(3);

        await expect(
          h.port().listNewerMessages({ ...good, threadId: 'not-an-id' }),
        ).rejects.toThrow();
        await expect(
          h
            .port()
            .listNewerMessages({ ...good, after: { at: T, id: 'not-an-id' } }),
        ).rejects.toThrow();
      });

      it('throws when the database fails, after the same call on a working port answered', async () => {
        await storeWorld();
        const call = { threadId: threadId(1), after: CURSOR, limit: 3 };
        await expect(h.port().listNewerMessages(call)).resolves.toHaveLength(3);

        await expect(h.brokenPort().listNewerMessages(call)).rejects.toThrow();
      });
    });

    describe('listOverlapMessages', () => {
      const notBefore = at(-2_000);

      it('lists the visible messages just behind the cursor, newest first, no earlier than the bound, with the larger id first among equal times', async () => {
        await storeWorld();
        const before = await snapshot();

        const page = await h.port().listOverlapMessages({
          threadId: threadId(1),
          before: CURSOR,
          notBefore,
          limit: 100,
        });

        // 3 is exactly on the bound and stays; 2 is one millisecond outside
        // and 1 far outside. 49 only through the same-time branch, 70 (a larger
        // id) and the rest only through the earlier-time branch.
        expect(idsOf(page)).toEqual(ids(49, 70, 6, 5, 4, 3));
        expect(await snapshot()).toEqual(before);
      });

      it('stops at the limit, which is smaller than the rows that match, and keeps the ones nearest the cursor', async () => {
        await storeWorld();

        const page = await h.port().listOverlapMessages({
          threadId: threadId(1),
          before: CURSOR,
          notBefore,
          limit: 4,
        });

        expect(idsOf(page)).toEqual(ids(49, 70, 6, 5));
      });

      it('moves with the bound: a bound one millisecond later drops the row on it, and one earlier takes the row outside', async () => {
        await storeWorld();
        const port = h.port();

        const later = await port.listOverlapMessages({
          threadId: threadId(1),
          before: CURSOR,
          notBefore: at(-1_999),
          limit: 100,
        });
        const earlier = await port.listOverlapMessages({
          threadId: threadId(1),
          before: CURSOR,
          notBefore: at(-2_001),
          limit: 100,
        });

        expect(idsOf(later)).toEqual(ids(49, 70, 6, 5, 4));
        expect(idsOf(earlier)).toEqual(ids(49, 70, 6, 5, 4, 3, 2));
      });

      it('lists nothing of another thread, and hides a pending and a failed message', async () => {
        await storeWorld();

        const page = await h.port().listOverlapMessages({
          threadId: threadId(2),
          before: { at: at(2_000), id: messageId(0xfff) },
          notBefore: at(-2_000),
          limit: 100,
        });

        expect(idsOf(page)).toEqual(ids(31, 32, 30));
        const mine = await h.port().listOverlapMessages({
          threadId: threadId(1),
          before: { at: at(0), id: messageId(0) },
          notBefore: at(-1_100),
          limit: 100,
        });
        // 20 (pending, T-1000) and 23 (failed, T-500) are inside this window.
        expect(idsOf(mine)).toEqual(ids(70));
      });

      it('throws for an id that is not hex, after the same call with real ids answered', async () => {
        await storeWorld();
        const good = {
          threadId: threadId(1),
          before: CURSOR,
          notBefore,
          limit: 3,
        };
        await expect(h.port().listOverlapMessages(good)).resolves.toHaveLength(
          3,
        );

        await expect(
          h.port().listOverlapMessages({ ...good, threadId: 'not-an-id' }),
        ).rejects.toThrow();
        await expect(
          h.port().listOverlapMessages({
            ...good,
            before: { at: T, id: 'not-an-id' },
          }),
        ).rejects.toThrow();
      });

      it('throws when the database fails, after the same call on a working port answered', async () => {
        await storeWorld();
        const call = {
          threadId: threadId(1),
          before: CURSOR,
          notBefore,
          limit: 3,
        };
        await expect(h.port().listOverlapMessages(call)).resolves.toHaveLength(
          3,
        );

        await expect(
          h.brokenPort().listOverlapMessages(call),
        ).rejects.toThrow();
      });
    });

    describe('findMessageByProviderId', () => {
      async function storeKeys() {
        await h.storeThread(thread(1));
        await h.storeThread(thread(2));
        // The line row is stored first, so a lookup that ignores the channel
        // meets it before the in-app row with the same provider id.
        await h.storeMessage(
          message(1, 2, at(-3_000), {
            channel: 'line_oa',
            provider_message_id: 'shared-key',
            body: 'a line message',
          }),
        );
        await h.storeMessage(
          message(2, 1, at(-2_000), {
            provider_message_id: 'shared-key',
            body: 'the in-app message',
          }),
        );
        await h.storeMessage(
          message(3, 1, at(-1_000), { provider_message_id: 'other-key' }),
        );
        await h.storeMessage(
          message(4, 2, at(0), {
            provider_message_id: 'staff-key',
            direction: 'outbound',
            sent_by_admin_id: 'admin-7',
          }),
        );
      }

      it('finds the in-app message that holds the key, and not the other channel s message with the same provider id', async () => {
        await storeKeys();
        const before = await snapshot();

        const found = await h.port().findMessageByProviderId('shared-key');

        expect(found?._id).toBe(messageId(2));
        expect(found?.body).toBe('the in-app message');
        expectExactPortRow(found, BARE_KEYS);
        expect(await snapshot()).toEqual(before);
      });

      it('finds a message of any thread and either direction, and tells one key from another', async () => {
        await storeKeys();

        await expect(
          h.port().findMessageByProviderId('other-key'),
        ).resolves.toMatchObject({ _id: messageId(3), thread_id: threadId(1) });
        await expect(
          h.port().findMessageByProviderId('staff-key'),
        ).resolves.toMatchObject({
          _id: messageId(4),
          thread_id: threadId(2),
          direction: 'outbound',
        });
      });

      it('answers null for a key nothing holds, or only another channel holds', async () => {
        await h.storeThread(thread(1));
        await h.storeMessage(
          message(1, 1, at(-3_000), {
            channel: 'line_oa',
            provider_message_id: 'line-only-key',
          }),
        );

        await expect(
          h.port().findMessageByProviderId('line-only-key'),
        ).resolves.toBeNull();
        await expect(
          h.port().findMessageByProviderId('no-such-key'),
        ).resolves.toBeNull();
      });

      it('throws when the database fails, after the same call on a working port answered', async () => {
        await storeKeys();
        await expect(
          h.port().findMessageByProviderId('other-key'),
        ).resolves.not.toBeNull();

        await expect(
          h.brokenPort().findMessageByProviderId('other-key'),
        ).rejects.toThrow();
      });
    });

    describe('insertMemberMessage', () => {
      it('stores an in-app inbound text message and answers it, with the store minting the id and the time', async () => {
        await h.storeThread(thread(1));
        await h.storeMessage(message(1, 1, at(-1_000)));
        const before = await snapshot();
        const earliest = new Date();

        const result = await h.port().insertMemberMessage(newMessage(7));

        const latest = new Date();
        expect(result.outcome).toBe('inserted');
        if (result.outcome !== 'inserted') return;
        const row = result.message;
        expectExactPortRow(row, FULL_KEYS);
        expect(row).toMatchObject({
          thread_id: threadId(1),
          direction: 'inbound',
          body: 'member words 7',
          kind: 'text',
          system_code: null,
          system_vars: null,
          topic: null,
          context: null,
          outcome: null,
        });
        expect(row.createdAt!.getTime()).toBeGreaterThanOrEqual(
          earliest.getTime(),
        );
        expect(row.createdAt!.getTime()).toBeLessThanOrEqual(latest.getTime());

        const stored = await h.storedMessages();
        expect(stored).toHaveLength(before.messages.length + 1);
        expect(stored.filter((item) => item._id !== row._id)).toEqual(
          before.messages,
        );
        const written = stored.find((item) => item._id === row._id)!;
        expect(written).toMatchObject({
          thread_id: threadId(1),
          channel: 'in_app',
          provider_message_id: `in_app:${memberId(1)}:client-7`,
          direction: 'inbound',
          body: 'member words 7',
          sent_by_admin_id: null,
          kind: 'text',
          topic: null,
          context: null,
          outcome: null,
        });
        expect(written.createdAt).toEqual(row.createdAt);
        // A member message carries no delivery state: it is shown to the member.
        expect(written).not.toHaveProperty('delivery_state');
        expect((await snapshot()).threads).toEqual(before.threads);
      });

      it('stores each kind with exactly its own fields: a topic, a context with its snapshot, and an outcome', async () => {
        await h.storeThread(thread(1));
        const port = h.port();

        const topic = await port.insertMemberMessage(
          newMessage(1, {
            kind: 'topic',
            body: 'Topic: Coupon',
            topic: 'coupon',
          }),
        );
        const context = await port.insertMemberMessage(
          newMessage(2, {
            kind: 'context',
            body: 'Asked about a missing-cashback claim',
            context: {
              type: 'missing_order',
              refId: refId(9),
              snapshot: SNAPSHOT,
            },
          }),
        );
        const outcome = await port.insertMemberMessage(
          newMessage(3, {
            kind: 'self_serve_outcome',
            body: 'I still need help',
            outcome: 'need_help',
          }),
        );

        const rows = [topic, context, outcome].map((result) => {
          expect(result.outcome).toBe('inserted');
          return (result as { message: SupportChatMessage }).message;
        });
        expect(rows[0]).toMatchObject({
          kind: 'topic',
          topic: 'coupon',
          context: null,
          outcome: null,
        });
        expect(rows[1]).toMatchObject({
          kind: 'context',
          topic: null,
          outcome: null,
          context: {
            type: 'missing_order',
            ref_id: refId(9),
            snapshot: SNAPSHOT,
          },
        });
        expect(rows[2]).toMatchObject({
          kind: 'self_serve_outcome',
          topic: null,
          context: null,
          outcome: 'need_help',
        });
        for (const row of rows) expectExactPortRow(row, FULL_KEYS);
        const stored = await h.storedMessages();
        const byId = (id: string) => stored.find((item) => item._id === id)!;
        expect(byId(rows[1]._id).context).toEqual({
          type: 'missing_order',
          ref_id: refId(9),
          snapshot: SNAPSHOT,
        });
        expect(byId(rows[2]._id).outcome).toBe('need_help');
        expect(byId(rows[0]._id).topic).toBe('coupon');
      });

      it('answers duplicate with the message that holds the key, writes nothing, and takes another channel s message for no holder', async () => {
        await h.storeThread(thread(1));
        await h.storeThread(thread(2));
        const key = `in_app:${memberId(1)}:client-taken`;
        // The line row is stored first, so a lookup that ignores the channel
        // answers it as the winner.
        await h.storeMessage(
          message(1, 2, at(-3_000), {
            channel: 'line_oa',
            provider_message_id: key,
            body: 'a line message',
          }),
        );
        await h.storeMessage(
          message(2, 2, at(-2_000), {
            provider_message_id: key,
            body: 'the first request s words',
          }),
        );
        await h.storeMessage(message(3, 1, at(-1_000)));
        const before = await snapshot();

        const result = await h.port().insertMemberMessage(
          newMessage(1, {
            providerMessageId: key,
            body: 'the second request s words',
          }),
        );

        expect(result.outcome).toBe('duplicate');
        if (result.outcome !== 'duplicate') return;
        // The winner is in another thread: the key, not the thread, decides.
        expect(result.winner._id).toBe(messageId(2));
        expect(result.winner.thread_id).toBe(threadId(2));
        expect(result.winner.body).toBe('the first request s words');
        expectExactPortRow(result.winner, BARE_KEYS);
        expect(await snapshot()).toEqual(before);
      });

      it('treats the same provider id on another channel as a free key', async () => {
        await h.storeThread(thread(1));
        await h.storeMessage(
          message(1, 1, at(-3_000), {
            channel: 'line_oa',
            provider_message_id: 'only-a-line-message-holds-this',
          }),
        );

        const result = await h.port().insertMemberMessage(
          newMessage(1, {
            providerMessageId: 'only-a-line-message-holds-this',
          }),
        );

        expect(result.outcome).toBe('inserted');
        expect(await h.storedMessages()).toHaveLength(2);
      });

      it('lets one of two requests with the same key in, and answers the other duplicate with that same message', async () => {
        await h.storeThread(thread(1));
        const request = (words: string) =>
          newMessage(1, { providerMessageId: 'raced-key', body: words });

        const [first, second] = await Promise.all([
          h.port().insertMemberMessage(request('first words')),
          h.port().insertMemberMessage(request('second words')),
        ]);

        const outcomes = [first.outcome, second.outcome].sort();
        expect(outcomes).toEqual(['duplicate', 'inserted']);
        const inserted = [first, second].find(
          (result) => result.outcome === 'inserted',
        ) as { message: SupportChatMessage };
        const duplicate = [first, second].find(
          (result) => result.outcome === 'duplicate',
        ) as { winner: SupportChatMessage };
        expect(duplicate.winner._id).toBe(inserted.message._id);
        expect(duplicate.winner.body).toBe(inserted.message.body);
        expect(await h.storedMessages()).toHaveLength(1);
      });

      it('throws for an id that is not hex, after the same call with real ids answered', async () => {
        await h.storeThread(thread(1));
        const before = await snapshot();
        await expect(
          h.port().insertMemberMessage(newMessage(1)),
        ).resolves.toMatchObject({
          outcome: 'inserted',
        });
        const stored = await snapshot();
        expect(stored.messages).toHaveLength(before.messages.length + 1);

        await expect(
          h
            .port()
            .insertMemberMessage(newMessage(2, { threadId: 'not-an-id' })),
        ).rejects.toThrow();
        await expect(
          h.port().insertMemberMessage(
            newMessage(3, {
              kind: 'context',
              context: {
                type: 'withdrawal',
                refId: 'not-an-id',
                snapshot: SNAPSHOT,
              },
            }),
          ),
        ).rejects.toThrow();
        expect(await snapshot()).toEqual(stored);
      });

      it('throws when the database fails, and the failure is not a duplicate', async () => {
        await h.storeThread(thread(1));
        await expect(
          h.port().insertMemberMessage(newMessage(1)),
        ).resolves.toMatchObject({
          outcome: 'inserted',
        });
        await h.storeMessage(
          message(2, 1, at(-1_000), {
            provider_message_id: `in_app:${memberId(1)}:client-5`,
          }),
        );

        const down = h.brokenPort();
        // A new key and a taken key: neither is answered as a result.
        await expect(down.insertMemberMessage(newMessage(4))).rejects.toThrow();
        await expect(down.insertMemberMessage(newMessage(5))).rejects.toThrow();
      });
    });

    describe('deleteMessage', () => {
      it('deletes the one message and answers true, and leaves every other message and the thread', async () => {
        await storeWorld();
        const before = await snapshot();

        await expect(h.port().deleteMessage(messageId(49))).resolves.toBe(true);

        const after = await snapshot();
        expect(after.messages).toEqual(
          before.messages.filter((row) => row._id !== messageId(49)),
        );
        expect(after.threads).toEqual(before.threads);
      });

      it('answers false for a message that is not there, and changes nothing', async () => {
        await storeWorld();
        const before = await snapshot();

        await expect(h.port().deleteMessage(ABSENT_MESSAGE)).resolves.toBe(
          false,
        );
        await expect(h.port().deleteMessage(messageId(49))).resolves.toBe(true);
        await expect(h.port().deleteMessage(messageId(49))).resolves.toBe(
          false,
        );

        const after = await snapshot();
        expect(after.messages).toEqual(
          before.messages.filter((row) => row._id !== messageId(49)),
        );
      });

      it('throws for an id that is not hex, after a real id answered', async () => {
        await storeWorld();
        await expect(h.port().deleteMessage(ABSENT_MESSAGE)).resolves.toBe(
          false,
        );
        const before = await snapshot();

        await expect(h.port().deleteMessage('not-an-id')).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
      });

      it('throws when the database fails, after the same call on a working port answered', async () => {
        await storeWorld();
        await expect(h.port().deleteMessage(ABSENT_MESSAGE)).resolves.toBe(
          false,
        );

        await expect(
          h.brokenPort().deleteMessage(messageId(49)),
        ).rejects.toThrow();
      });
    });

    describe('advanceReadPosition', () => {
      const owner = { id: threadId(1), memberId: memberId(1) };
      const P = ms(-5_000);
      const later = (offset: number) => new Date(P.getTime() + offset);

      /** Member 1's thread with this read position, and decoy threads. */
      async function storeThreads(
        position: { at: Date | null; id: string | null } | undefined,
      ) {
        await h.storeThread(
          thread(
            1,
            position
              ? {
                  member_last_read_at: position.at,
                  member_last_read_id: position.id,
                }
              : {},
          ),
        );
        // Decoys that hold the same position: another member's in-app thread
        // and a thread of another channel.
        await h.storeThread(
          thread(2, {
            member_last_read_at: position?.at ?? null,
            member_last_read_id: position?.id ?? null,
          }),
        );
        await h.storeThread(
          thread(3, {
            channel: 'line_oa',
            channel_user_id: 'synthetic-line-user',
            member_last_read_at: position?.at ?? null,
            member_last_read_id: position?.id ?? null,
          }),
        );
      }

      const readOf = async (n: number) => {
        const row = (await h.storedThreads()).find(
          (item) => item._id === threadId(n),
        )!;
        return {
          at: row.member_last_read_at ?? null,
          id: row.member_last_read_id ?? null,
        };
      };

      /** Everything of thread 1 apart from the read position and the stamp. */
      const rest = (row: Record<string, unknown> | undefined) => {
        const copy = { ...row };
        delete copy.member_last_read_at;
        delete copy.member_last_read_id;
        delete copy.updatedAt;
        return copy;
      };

      async function moves(
        from: { at: Date | null; id: string | null } | undefined,
        to: { at: Date; id: string | null },
        expected: { at: Date; id: string | null } | 'stays',
      ) {
        await storeThreads(from);
        const before = await snapshot();

        const moved = await h.port().advanceReadPosition(owner, to);

        const after = await snapshot();
        if (expected === 'stays') {
          expect(moved).toBe(false);
          // Not a field changed, the stamp included: the row is not written.
          expect(after).toEqual(before);
          return;
        }
        expect(moved).toBe(true);
        expect(await readOf(1)).toEqual(expected);
        expect(
          rest(after.threads.find((row) => row._id === threadId(1))),
        ).toEqual(rest(before.threads.find((row) => row._id === threadId(1))));
        // The other threads, which hold the same position, did not move.
        expect(after.threads.filter((row) => row._id !== threadId(1))).toEqual(
          before.threads.filter((row) => row._id !== threadId(1)),
        );
        expect(after.messages).toEqual(before.messages);
      }

      it('sets the first position of a thread that has none stored as null', async () => {
        await moves(
          { at: null, id: null },
          { at: P, id: messageId(5) },
          {
            at: P,
            id: messageId(5),
          },
        );
      });

      it('sets the first position of a thread whose position fields were never stored', async () => {
        await moves(
          undefined,
          { at: P, id: messageId(5) },
          {
            at: P,
            id: messageId(5),
          },
        );
      });

      it('moves to a later millisecond whatever the stored id, and to none from a clamped time', async () => {
        await moves(
          { at: later(-1), id: messageId(9) },
          { at: P, id: messageId(1) },
          {
            at: P,
            id: messageId(1),
          },
        );
      });

      it('moves to a later millisecond with no id, and clears a stored id', async () => {
        await moves(
          { at: later(-1_000), id: messageId(9) },
          { at: P, id: null },
          {
            at: P,
            id: null,
          },
        );
      });

      it('moves to a larger id in the same millisecond', async () => {
        await moves(
          { at: P, id: messageId(4) },
          { at: P, id: messageId(5) },
          {
            at: P,
            id: messageId(5),
          },
        );
      });

      it('moves to no id in the same millisecond when the stored position has an id', async () => {
        await moves(
          { at: P, id: messageId(4) },
          { at: P, id: null },
          {
            at: P,
            id: null,
          },
        );
      });

      it('does not move to a smaller id in the same millisecond', async () => {
        await moves(
          { at: P, id: messageId(6) },
          { at: P, id: messageId(5) },
          'stays',
        );
      });

      it('does not move to the same position again, and does not write the row', async () => {
        await moves(
          { at: P, id: messageId(5) },
          { at: P, id: messageId(5) },
          'stays',
        );
      });

      it('does not move to an id from no id in the same millisecond, nor to no id again', async () => {
        await moves({ at: P, id: null }, { at: P, id: messageId(5) }, 'stays');
        await h.reset();
        await moves({ at: P, id: null }, { at: P, id: null }, 'stays');
      });

      it('does not move back to an earlier millisecond, whatever the ids', async () => {
        // The stored position is later and holds a smaller id: only the time
        // keeps the move from going back.
        await moves(
          { at: later(1_000), id: messageId(2) },
          { at: P, id: messageId(9) },
          'stays',
        );
        await h.reset();
        await moves(
          { at: later(1_000), id: null },
          { at: P, id: null },
          'stays',
        );
      });

      it('moves only the thread named, and only for its own member and channel', async () => {
        await storeThreads({ at: null, id: null });
        const before = await snapshot();
        const port = h.port();
        const to = { at: P, id: messageId(5) };

        // Another member s thread with this member s id, this member s thread
        // under another member s id, and a line thread under its own id.
        await expect(
          port.advanceReadPosition(
            { id: threadId(2), memberId: memberId(1) },
            to,
          ),
        ).resolves.toBe(false);
        await expect(
          port.advanceReadPosition(
            { id: threadId(1), memberId: memberId(2) },
            to,
          ),
        ).resolves.toBe(false);
        await expect(
          port.advanceReadPosition(
            { id: threadId(3), memberId: 'synthetic-line-user' },
            to,
          ),
        ).resolves.toBe(false);
        await expect(
          port.advanceReadPosition(
            { id: ABSENT_THREAD, memberId: memberId(1) },
            to,
          ),
        ).resolves.toBe(false);
        expect(await snapshot()).toEqual(before);

        await expect(port.advanceReadPosition(owner, to)).resolves.toBe(true);
        expect(await readOf(2)).toEqual({ at: null, id: null });
        expect(await readOf(3)).toEqual({ at: null, id: null });
      });

      it('throws for an id that is not hex, after the same call with real ids answered', async () => {
        await storeThreads({ at: null, id: null });
        await expect(
          h.port().advanceReadPosition(owner, { at: P, id: messageId(1) }),
        ).resolves.toBe(true);
        const before = await snapshot();

        await expect(
          h
            .port()
            .advanceReadPosition(
              { id: 'not-an-id', memberId: memberId(1) },
              { at: later(1_000), id: messageId(2) },
            ),
        ).rejects.toThrow();
        await expect(
          h
            .port()
            .advanceReadPosition(owner, { at: later(1_000), id: 'not-an-id' }),
        ).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
      });

      it('throws when the database fails, after the same call on a working port answered', async () => {
        await storeThreads({ at: null, id: null });
        await expect(
          h.port().advanceReadPosition(owner, { at: P, id: messageId(1) }),
        ).resolves.toBe(true);

        await expect(
          h
            .brokenPort()
            .advanceReadPosition(owner, { at: later(1_000), id: null }),
        ).rejects.toThrow();
      });
    });

    describe('what a method logs', () => {
      it('never logs a word the member wrote, a shop name, or a member id, on any path', async () => {
        await h.storeThread(thread(1));
        await h.storeMessage(
          message(1, 1, at(-3_000), {
            body: MEMBER_TEXT,
            provider_message_id: 'held-key',
            context: {
              type: 'missing_order',
              ref_id: refId(1),
              snapshot: SNAPSHOT,
            },
            kind: 'context',
          }),
        );
        await h.storeMessage(message(2, 1, at(-2_000), { body: MEMBER_TEXT }));
        await h.storeMessage(message(3, 1, at(-1_000), { body: MEMBER_TEXT }));
        const logs = captureEveryLog();
        try {
          const port = h.port();
          const broken = h.brokenPort();
          await port.listMessagePage({
            threadId: threadId(1),
            before: null,
            limit: 10,
          });
          await port.listMessagePage({
            threadId: threadId(1),
            before: { at: at(0), id: messageId(9) },
            limit: 10,
          });
          await port.listNewerMessages({
            threadId: threadId(1),
            after: { at: at(-4_000), id: messageId(0) },
            limit: 10,
          });
          await port.listOverlapMessages({
            threadId: threadId(1),
            before: { at: at(0), id: messageId(9) },
            notBefore: at(-4_000),
            limit: 10,
          });
          await port.findMessageByProviderId('held-key');
          await port.insertMemberMessage(newMessage(7, { body: MEMBER_TEXT }));
          // A duplicate, which reads the winner, and a failed insert.
          await port.insertMemberMessage(
            newMessage(8, { providerMessageId: 'held-key', body: MEMBER_TEXT }),
          );
          await port
            .insertMemberMessage(newMessage(9, { threadId: 'not-an-id' }))
            .catch(() => undefined);
          await port.advanceReadPosition(
            { id: threadId(1), memberId: memberId(1) },
            { at: at(-1_000), id: messageId(3) },
          );
          await port.deleteMessage(messageId(3));
          await port.deleteMessage(ABSENT_MESSAGE);
          const down = [
            () =>
              broken.listMessagePage({
                threadId: threadId(1),
                before: null,
                limit: 10,
              }),
            () =>
              broken.listNewerMessages({
                threadId: threadId(1),
                after: { at: at(-4_000), id: messageId(0) },
                limit: 10,
              }),
            () =>
              broken.listOverlapMessages({
                threadId: threadId(1),
                before: { at: at(0), id: messageId(9) },
                notBefore: at(-4_000),
                limit: 10,
              }),
            () => broken.findMessageByProviderId('held-key'),
            () =>
              broken.insertMemberMessage(newMessage(10, { body: MEMBER_TEXT })),
            () => broken.deleteMessage(messageId(2)),
            () =>
              broken.advanceReadPosition(
                { id: threadId(1), memberId: memberId(1) },
                { at: at(0), id: null },
              ),
          ];
          for (const call of down) await call().catch(() => undefined);

          expect(logs.calls).toEqual([]);
          expect(logs.writes).toEqual([]);
          const dump = logs.dump();
          for (const text of [
            MEMBER_TEXT,
            SHOP_TEXT,
            memberId(1),
            'held-key',
          ]) {
            expect(dump).not.toContain(text);
          }
        } finally {
          logs.restore();
        }
      });
    });
  });
}
