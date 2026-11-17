import { captureEveryLog } from 'src/test-support/capture-every-log';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  NewAutoReply,
  NewMemberMessage,
  SupportChatContextSnapshot,
  SupportChatMessage,
  SupportChatPort,
  SupportChatStatusRule,
} from './support-chat.port';

/**
 * The contract every `SupportChatPort` adapter keeps (#6468 Parts 4 and 5). The
 * MongoDB adapter runs it now; a later adapter runs the same suite. Data is
 * synthetic. The harness writes threads and messages outside the port, with
 * chosen ids, so each case starts from stored rows it controls.
 *
 * What the suite pins, method by method: every predicate of a filter has a
 * decoy row that meets every other condition and differs in that one alone (a
 * second write or second read inside one method has its own decoys, stored
 * before the wanted row, so a first-match write or read takes the decoy when a
 * predicate is gone); every branch of a disjunction (the two branches of a
 * keyset, the two states a member must not see, the absent state beside the
 * sent one, a never-stored ack beside an old one) has a row that matches only
 * through it; a time bound has a row exactly on it and a row one millisecond
 * outside; every limit has more rows than the limit; every sort key has ties
 * of three; a write that changes nothing leaves every stored row as it was,
 * which the suite reads whole; every write is refused on its own, and a
 * refusal that is not a duplicate key is never taken for one; and the calls
 * that two requests can make at once are made at once.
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
  /**
   * Runs `run` while the store refuses, with an error that is not a duplicate
   * key (MongoDB: code 121, from a collection validator), every write to
   * `collection` that would leave a document whose `field` equals `value`, or
   * every write of any document with `'everything'`. Reads are not refused, so
   * a write fails alone while the rest of a call works. The store takes writes
   * again when `run` ends, however it ends. Rows are stored before `run`, never
   * inside it.
   */
  refusing(
    collection: 'threads' | 'messages',
    rule: { field: string; value: unknown } | 'everything',
    run: () => Promise<void>,
  ): Promise<void>;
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
  /** Every field below is left out of the stored row when it is `undefined`. */
  staff_last_read_at?: Date | null;
  support_blocked_until?: Date | null;
  /** A staff block, with the reason and the staff member that must never cross the port. */
  support_block?: {
    reason: string;
    at: Date;
    by_admin_id: string;
    by_label: string;
  } | null;
  /** Stored as `createdAt` when left out: a thread always has one. */
  last_inbound_at?: Date;
  last_message_at?: Date | null;
  last_auto_ack_at?: Date | null;
  closed_at?: Date | null;
  closed_by_admin_id?: string | null;
  resolved_via?: string | null;
  retain_until?: Date | null;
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
/** The keys of a thread row with every optional field stored. */
const THREAD_FULL_KEYS = [
  '_id',
  'gogocash_user_id',
  'status',
  'last_message_at',
  'member_last_read_at',
  'member_last_read_id',
  'staff_last_read_at',
  'support_blocked_until',
  'support_blocked',
];
/** The keys of a thread row with no optional field stored. */
const THREAD_BARE_KEYS = ['_id', 'status', 'support_blocked'];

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
        // An in-app message with another key is stored first, and its key sorts
        // before the holder's, so a winner read that drops the provider id
        // answers it whether the store reads in the order rows were stored or
        // in the order of the (channel, provider id) index (#6765 L1).
        await h.storeMessage(
          message(3, 1, at(-4_000), {
            provider_message_id: '0-a-key-that-sorts-before-the-held-one',
          }),
        );
        // The line row is stored next, so a lookup that ignores the channel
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

      it('throws, and answers no duplicate, when the key is held and the insert is refused for a reason that is not a duplicate', async () => {
        await h.storeThread(thread(1));
        const heldKey = `in_app:${memberId(1)}:client-held`;
        await h.storeMessage(
          message(1, 1, at(-3_000), {
            provider_message_id: heldKey,
            body: 'the holder s words',
          }),
        );
        const before = await snapshot();

        await h.refusing('messages', 'everything', async () => {
          // The key is held and its holder can be read, so a port that took
          // every store error for a duplicate would answer `duplicate` here,
          // with the holder as the winner (#6765 L2).
          await expect(
            h
              .port()
              .insertMemberMessage(
                newMessage(2, { providerMessageId: heldKey }),
              ),
          ).rejects.toThrow();
          await expect(
            h.port().insertMemberMessage(newMessage(3)),
          ).rejects.toThrow();
        });

        expect(await snapshot()).toEqual(before);
        // Once the store takes writes again the held key is a duplicate and a
        // free key is stored: the refusal was the store's, not the key's.
        await expect(
          h
            .port()
            .insertMemberMessage(newMessage(2, { providerMessageId: heldKey })),
        ).resolves.toMatchObject({ outcome: 'duplicate' });
        await expect(
          h.port().insertMemberMessage(newMessage(3)),
        ).resolves.toMatchObject({ outcome: 'inserted' });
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

      it('leaves a thread alone when its second write has one owner field wrong, though the thread holds a position that write would move', async () => {
        // Every thread holds (P, 4), so the first write, which needs a later
        // time, matches none of them, and only the second write, which needs a
        // larger id in the same millisecond, could move one. Each call below
        // gets one owner field of that write wrong, alone (#6765 L1).
        await storeThreads({ at: P, id: messageId(4) });
        const before = await snapshot();
        const port = h.port();
        const to = { at: P, id: messageId(5) };

        // Member 1's thread under member 2's id: the member predicate.
        await expect(
          port.advanceReadPosition(
            { id: threadId(1), memberId: memberId(2) },
            to,
          ),
        ).resolves.toBe(false);
        // Member 2's thread id with member 1's id: the thread id predicate.
        await expect(
          port.advanceReadPosition(
            { id: threadId(2), memberId: memberId(1) },
            to,
          ),
        ).resolves.toBe(false);
        // The line thread under its own user id: the channel predicate.
        await expect(
          port.advanceReadPosition(
            { id: threadId(3), memberId: 'synthetic-line-user' },
            to,
          ),
        ).resolves.toBe(false);
        expect(await snapshot()).toEqual(before);

        // The right call moves its own thread and no other.
        await expect(port.advanceReadPosition(owner, to)).resolves.toBe(true);
        expect(await readOf(1)).toEqual({ at: P, id: messageId(5) });
        expect(await readOf(2)).toEqual({ at: P, id: messageId(4) });
        expect(await readOf(3)).toEqual({ at: P, id: messageId(4) });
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

    // ----------------------------------------------------------------------
    // #6468 Part 5: the member's thread, the counts, the status of a thread
    // after a send, and the auto-replies. In the write tests thread 2 is the
    // target and threads 1 and 3 are stored around it with its own fields, so
    // a write that reaches one of them is seen, whichever a first-match write
    // would take.
    // ----------------------------------------------------------------------
    const DAY = 86_400_000;
    const RETAIN = new Date(NOW.getTime() + 730 * DAY);
    /** What a staff close leaves on a thread. */
    const CLOSE = {
      closed_at: ms(-DAY),
      closed_by_admin_id: 'admin-7',
      resolved_via: 'admin',
    };
    const NOT_CLOSED = [
      'open',
      'self_serve',
      'awaiting_draft',
      'draft_ready',
      'waiting_customer',
    ];
    /** A staff block: the words and the staff member must never cross the port. */
    const BLOCK = {
      reason: 'synthetic block reason about a violet ledger',
      at: ms(-DAY),
      by_admin_id: 'admin-7',
      by_label: 'Synthetic Agent',
    };

    /** A thread with every field a write touches or must leave alone. */
    function fullThread(
      n: number,
      over: Partial<StoredThreadFixture> = {},
    ): StoredThreadFixture {
      return thread(n, {
        last_inbound_at: ms(-30_000),
        last_message_at: ms(-30_000),
        retain_until: ms(DAY),
        last_auto_ack_at: ms(-3_600_000),
        member_last_read_at: ms(-20_000),
        member_last_read_id: messageId(7),
        staff_last_read_at: ms(-15_000),
        support_blocked_until: ms(7_200_000),
        ...over,
      });
    }
    /** Thread 2 is the target; threads 1 and 3 carry the same fields, stored first and last. */
    async function storeAround(over: Partial<StoredThreadFixture>) {
      await h.storeThread(fullThread(1, over));
      await h.storeThread(fullThread(2, over));
      await h.storeThread(fullThread(3, over));
    }
    const targetOf = (rows: Array<Record<string, unknown>>) =>
      rows.find((row) => row._id === threadId(2))!;
    const aroundTarget = (rows: Array<Record<string, unknown>>) =>
      rows.filter((row) => row._id !== threadId(2));

    describe('findMemberThread', () => {
      // Thread 1 is another member's in-app thread and thread 2 the line
      // thread under member 9's user id, both stored before member 9's own
      // in-app thread, 3: a read that drops the member or the channel answers
      // a decoy.
      async function storeKeyed(over: Partial<StoredThreadFixture> = {}) {
        await h.storeThread(
          thread(1, {
            channel_user_id: memberId(8),
            gogocash_user_id: memberId(8),
          }),
        );
        await h.storeThread(
          thread(2, {
            channel: 'line_oa',
            channel_user_id: memberId(9),
            gogocash_user_id: memberId(9),
          }),
        );
        await h.storeThread(
          thread(3, {
            channel_user_id: memberId(9),
            gogocash_user_id: memberId(9),
            ...over,
          }),
        );
      }

      it('finds the in-app thread of the member, and not another member s thread or the line thread under the same user id, with exactly the fields the member routes read', async () => {
        await storeKeyed({
          status: 'waiting_customer',
          last_message_at: ms(-2_000),
          member_last_read_at: ms(-5_000),
          member_last_read_id: messageId(7),
          staff_last_read_at: ms(-4_000),
          support_blocked_until: ms(60_000),
          support_block: BLOCK,
          last_auto_ack_at: ms(-9_000),
          ...CLOSE,
          retain_until: RETAIN,
        });
        const before = await snapshot();

        const found = await h.port().findMemberThread(memberId(9));

        expect(found?._id).toBe(threadId(3));
        expectExactPortRow(found, THREAD_FULL_KEYS);
        expect(found).toEqual({
          _id: threadId(3),
          gogocash_user_id: memberId(9),
          status: 'waiting_customer',
          last_message_at: ms(-2_000),
          member_last_read_at: ms(-5_000),
          member_last_read_id: messageId(7),
          staff_last_read_at: ms(-4_000),
          support_blocked_until: ms(60_000),
          support_blocked: true,
        });
        // Why the chat is blocked, and by whom, never cross.
        expect(JSON.stringify(found)).not.toContain(BLOCK.reason);
        expect(JSON.stringify(found)).not.toContain(BLOCK.by_admin_id);
        expect(await snapshot()).toEqual(before);
      });

      it('answers a bare row for a thread with no optional field stored, and a null for each field stored as null, and not blocked without a block', async () => {
        await storeKeyed({ gogocash_user_id: undefined });
        const bare = await h.port().findMemberThread(memberId(9));
        expectExactPortRow(bare, THREAD_BARE_KEYS);
        expect(bare).toEqual({
          _id: threadId(3),
          status: 'open',
          support_blocked: false,
        });

        await h.reset();
        await storeKeyed({
          support_block: null,
          support_blocked_until: null,
          last_message_at: null,
          member_last_read_at: null,
          member_last_read_id: null,
          staff_last_read_at: null,
        });
        const nulls = await h.port().findMemberThread(memberId(9));
        expectExactPortRow(nulls, THREAD_FULL_KEYS);
        expect(nulls).toMatchObject({
          support_blocked: false,
          support_blocked_until: null,
          last_message_at: null,
          member_last_read_at: null,
          member_last_read_id: null,
          staff_last_read_at: null,
        });
      });

      it('answers null for a member with no in-app thread, though other threads exist', async () => {
        await h.storeThread(
          thread(1, {
            channel_user_id: memberId(8),
            gogocash_user_id: memberId(8),
          }),
        );
        await h.storeThread(
          thread(2, {
            channel: 'line_oa',
            channel_user_id: memberId(9),
            gogocash_user_id: memberId(9),
          }),
        );

        await expect(
          h.port().findMemberThread(memberId(9)),
        ).resolves.toBeNull();
        await expect(
          h.port().findMemberThread(memberId(7)),
        ).resolves.toBeNull();
      });

      it('answers the thread whoever its owner field names, and leaves the check to the caller', async () => {
        await storeKeyed({ gogocash_user_id: memberId(5) });
        await expect(
          h.port().findMemberThread(memberId(9)),
        ).resolves.toMatchObject({
          _id: threadId(3),
          gogocash_user_id: memberId(5),
        });

        await h.reset();
        await storeKeyed({ gogocash_user_id: null });
        await expect(
          h.port().findMemberThread(memberId(9)),
        ).resolves.toMatchObject({ _id: threadId(3), gogocash_user_id: null });
      });

      it('throws when the database fails, after the same call on a working port answered', async () => {
        await storeKeyed();
        await expect(
          h.port().findMemberThread(memberId(9)),
        ).resolves.not.toBeNull();

        await expect(
          h.brokenPort().findMemberThread(memberId(9)),
        ).rejects.toThrow();
      });
    });

    describe('countUnreadMessages', () => {
      // Thread 1 is the member's, and the read position is (T, message 50).
      //   5: T+1000   outbound, a later time with a smaller id
      //  51: T        outbound, the same time and a larger id
      //  49: T        outbound, the same time and a smaller id
      //  50: T        outbound, the message the position names
      //  70: T-1000   outbound, an earlier time with a larger id
      //   6: T+500    outbound, delivery state sent
      //   7: T+600    outbound, pending     8: T+700 outbound, failed
      //   9: T+800    inbound, the member's own
      //  10: thread 2, T+900 outbound
      const position = { at: T, id: messageId(50) };
      async function storeUnread() {
        await h.storeThread(thread(1));
        await h.storeThread(thread(2));
        const outbound = { direction: 'outbound' };
        const rows = [
          message(10, 2, at(900), outbound),
          message(9, 1, at(800)),
          message(8, 1, at(700), { ...outbound, delivery_state: 'failed' }),
          message(7, 1, at(600), { ...outbound, delivery_state: 'pending' }),
          message(6, 1, at(500), { ...outbound, delivery_state: 'sent' }),
          message(70, 1, at(-1_000), outbound),
          message(50, 1, at(0), outbound),
          message(49, 1, at(0), outbound),
          message(51, 1, at(0), outbound),
          message(5, 1, at(1_000), outbound),
        ];
        for (const row of rows) await h.storeMessage(row);
      }
      const count = (
        readPosition: { at: Date; id: string | null } | null,
        limit = 100,
      ) =>
        h
          .port()
          .countUnreadMessages({ threadId: threadId(1), readPosition, limit });

      it('counts the outbound messages the member may see that sort after the position: a later time, or the same time and a larger id', async () => {
        await storeUnread();
        const before = await snapshot();

        // 5 (a later time alone), 51 (the same time, a larger id alone) and 6.
        await expect(count(position)).resolves.toBe(3);
        expect(await snapshot()).toEqual(before);
      });

      it('counts only messages strictly after the time when the position has no id, since it covers every message at that millisecond', async () => {
        await storeUnread();

        // 5 and 6 only: 51, 49 and 50 are at T, and 70 is earlier.
        await expect(count({ at: T, id: null })).resolves.toBe(2);
      });

      it('counts every message the member may see when there is no position, and not the member s own, another thread s, or a pending or failed one', async () => {
        await storeUnread();

        // 5, 51, 49, 50, 70 and 6.
        await expect(count(null)).resolves.toBe(6);
      });

      it('stops at the limit, which is smaller than the rows that match, and counts exactly at it', async () => {
        await storeUnread();

        await expect(count(null, 5)).resolves.toBe(5);
        await expect(count(null, 6)).resolves.toBe(6);
        await expect(count(null, 7)).resolves.toBe(6);
        await expect(count(position, 2)).resolves.toBe(2);
        await expect(count(position, 3)).resolves.toBe(3);
        await expect(count(position, 4)).resolves.toBe(3);
      });

      it('answers zero for a thread with no messages, and for one that is not there', async () => {
        await storeUnread();
        await h.storeThread(thread(4));

        await expect(
          h.port().countUnreadMessages({
            threadId: threadId(4),
            readPosition: null,
            limit: 100,
          }),
        ).resolves.toBe(0);
        await expect(
          h.port().countUnreadMessages({
            threadId: ABSENT_THREAD,
            readPosition: null,
            limit: 100,
          }),
        ).resolves.toBe(0);
      });

      it('throws for an id that is not hex, after the same call with a real id answered', async () => {
        await storeUnread();
        await expect(count(null)).resolves.toBe(6);

        await expect(
          h.port().countUnreadMessages({
            threadId: 'not-an-id',
            readPosition: null,
            limit: 100,
          }),
        ).rejects.toThrow();
        await expect(
          h.port().countUnreadMessages({
            threadId: threadId(1),
            readPosition: { at: T, id: 'not-an-id' },
            limit: 100,
          }),
        ).rejects.toThrow();
      });

      it('throws when the database fails, after the same call on a working port answered', async () => {
        await storeUnread();
        await expect(count(null)).resolves.toBe(6);

        await expect(
          h.brokenPort().countUnreadMessages({
            threadId: threadId(1),
            readPosition: null,
            limit: 100,
          }),
        ).rejects.toThrow();
      });
    });

    describe('countMemberMessagesSince', () => {
      // Thread 1 is the member's. The window starts at `since`.
      //  80: since+1       inbound                 81: since       inbound
      //  82: since-1       inbound, outside        83: since+5000  outbound
      //  84: thread 2, since+1000 inbound
      //  85: since+10 inbound, a topic that failed delivery, counts
      //  86: since+20 inbound, a context, counts
      const since = at(0);
      async function storeDay() {
        await h.storeThread(thread(1));
        await h.storeThread(thread(2));
        const rows = [
          message(84, 2, at(1_000)),
          message(83, 1, at(5_000), { direction: 'outbound' }),
          message(82, 1, at(-1)),
          message(81, 1, at(0)),
          message(80, 1, at(1)),
          message(85, 1, at(10), { kind: 'topic', delivery_state: 'failed' }),
          message(86, 1, at(20), { kind: 'context' }),
        ];
        for (const row of rows) await h.storeMessage(row);
      }
      const count = (limit = 100) =>
        h
          .port()
          .countMemberMessagesSince({ threadId: threadId(1), since, limit });

      it('counts the member s own messages from the start of the window, the first millisecond included, whatever their kind or delivery state', async () => {
        await storeDay();
        const before = await snapshot();

        // 80, 81 (exactly on the start), 85 and 86. Not 82 (a millisecond
        // before), 83 (staff) or 84 (another thread).
        await expect(count()).resolves.toBe(4);
        expect(await snapshot()).toEqual(before);
      });

      it('stops at the limit, which is smaller than the rows that match, and counts exactly at it', async () => {
        await storeDay();

        await expect(count(3)).resolves.toBe(3);
        await expect(count(4)).resolves.toBe(4);
        await expect(count(5)).resolves.toBe(4);
      });

      it('answers zero for a thread with no messages, and for one that is not there', async () => {
        await storeDay();
        await h.storeThread(thread(4));

        for (const id of [threadId(4), ABSENT_THREAD]) {
          await expect(
            h
              .port()
              .countMemberMessagesSince({ threadId: id, since, limit: 100 }),
          ).resolves.toBe(0);
        }
      });

      it('throws for an id that is not hex, after the same call with a real id answered', async () => {
        await storeDay();
        await expect(count()).resolves.toBe(4);

        await expect(
          h.port().countMemberMessagesSince({
            threadId: 'not-an-id',
            since,
            limit: 100,
          }),
        ).rejects.toThrow();
      });

      it('throws when the database fails, after the same call on a working port answered', async () => {
        await storeDay();
        await expect(count()).resolves.toBe(4);

        await expect(
          h.brokenPort().countMemberMessagesSince({
            threadId: threadId(1),
            since,
            limit: 100,
          }),
        ).rejects.toThrow();
      });
    });

    describe('applyMemberMessage', () => {
      const stamp = { now: NOW, retainUntil: RETAIN };
      /** What every call writes besides the status. */
      const stamped = {
        last_inbound_at: NOW,
        last_message_at: NOW,
        retain_until: RETAIN,
        updatedAt: expect.any(Date),
      };

      /** Stores the three threads, applies `rule` to the target, and reads everything back. */
      async function apply(
        rule: SupportChatStatusRule,
        over: Partial<StoredThreadFixture>,
      ) {
        await storeAround(over);
        const before = await snapshot();
        const answer = await h
          .port()
          .applyMemberMessage(threadId(2), rule, stamp);
        return { before, answer, after: await snapshot() };
      }

      it.each([...NOT_CLOSED, 'closed'])(
        'open_for_staff opens a thread whose status is %s, wipes a staff close, and stamps the message',
        async (from) => {
          const { before, answer, after } = await apply('open_for_staff', {
            status: from,
            ...CLOSE,
          });

          expect(targetOf(after.threads)).toEqual({
            ...targetOf(before.threads),
            status: 'open',
            closed_at: null,
            closed_by_admin_id: null,
            resolved_via: null,
            ...stamped,
          });
          expectExactPortRow(answer, THREAD_FULL_KEYS);
          expect(answer).toMatchObject({
            _id: threadId(2),
            status: 'open',
            last_message_at: NOW,
          });
          // The threads either side hold the same status and the same close.
          expect(aroundTarget(after.threads)).toEqual(
            aroundTarget(before.threads),
          );
          expect(after.messages).toEqual(before.messages);
        },
      );

      it.each(NOT_CLOSED)(
        'close_as_self_served closes a thread whose status is %s as self-served, by no staff member, at the time of the message',
        async (from) => {
          const { before, answer, after } = await apply(
            'close_as_self_served',
            { status: from, ...CLOSE },
          );

          expect(targetOf(after.threads)).toEqual({
            ...targetOf(before.threads),
            status: 'closed',
            closed_at: NOW,
            closed_by_admin_id: null,
            resolved_via: 'self_serve',
            ...stamped,
          });
          expect(answer).toMatchObject({ _id: threadId(2), status: 'closed' });
          expect(aroundTarget(after.threads)).toEqual(
            aroundTarget(before.threads),
          );
          expect(after.messages).toEqual(before.messages);
        },
      );

      it('close_as_self_served leaves a closed thread exactly as it is, the close by staff included, and only stamps the message', async () => {
        const { before, answer, after } = await apply('close_as_self_served', {
          status: 'closed',
          ...CLOSE,
        });

        expect(targetOf(after.threads)).toEqual({
          ...targetOf(before.threads),
          ...stamped,
        });
        expect(targetOf(after.threads)).toMatchObject({
          status: 'closed',
          ...CLOSE,
        });
        expect(answer).toMatchObject({ _id: threadId(2), status: 'closed' });
        expect(aroundTarget(after.threads)).toEqual(
          aroundTarget(before.threads),
        );
      });

      it('keep_out_of_queue makes a closed thread self_serve and wipes its close, and stamps the message', async () => {
        const { before, answer, after } = await apply('keep_out_of_queue', {
          status: 'closed',
          ...CLOSE,
        });

        expect(targetOf(after.threads)).toEqual({
          ...targetOf(before.threads),
          status: 'self_serve',
          closed_at: null,
          closed_by_admin_id: null,
          resolved_via: null,
          ...stamped,
        });
        expect(answer).toMatchObject({
          _id: threadId(2),
          status: 'self_serve',
        });
        // The threads either side are closed too, and stay closed.
        expect(aroundTarget(after.threads)).toEqual(
          aroundTarget(before.threads),
        );
      });

      it.each(NOT_CLOSED)(
        'keep_out_of_queue leaves a thread whose status is %s with its status and its close fields, and stamps the message',
        async (from) => {
          const { before, answer, after } = await apply('keep_out_of_queue', {
            status: from,
            ...CLOSE,
          });

          expect(targetOf(after.threads)).toEqual({
            ...targetOf(before.threads),
            ...stamped,
          });
          expect(answer).toMatchObject({ _id: threadId(2), status: from });
          expect(aroundTarget(after.threads)).toEqual(
            aroundTarget(before.threads),
          );
        },
      );

      it('sets the time of the last message from the member to the time of this one, even when a later one is stored', async () => {
        await storeAround({ last_inbound_at: ms(60_000) });

        await h
          .port()
          .applyMemberMessage(threadId(2), 'keep_out_of_queue', stamp);

        expect(targetOf(await h.storedThreads()).last_inbound_at).toEqual(NOW);
      });

      it('moves the last message time and the retention date forward only, each on its own, and sets them where none is stored', async () => {
        const later = {
          last_message_at: ms(10_000),
          retain_until: ms(DAY * 800),
        };
        // 1: both stored later than the stamp. 2: only the retention date is
        // earlier. 3: only the message time is earlier. 4: both null. 5: both
        // never stored.
        await h.storeThread(fullThread(1, later));
        await h.storeThread(fullThread(2, { ...later, retain_until: ms(DAY) }));
        await h.storeThread(
          fullThread(3, { ...later, last_message_at: ms(-10_000) }),
        );
        await h.storeThread(
          fullThread(4, { last_message_at: null, retain_until: null }),
        );
        await h.storeThread(
          fullThread(5, {
            last_message_at: undefined,
            retain_until: undefined,
          }),
        );
        const port = h.port();
        for (const n of [1, 2, 3, 4, 5]) {
          await port.applyMemberMessage(
            threadId(n),
            'keep_out_of_queue',
            stamp,
          );
        }

        const rows = await h.storedThreads();
        const times = (n: number) => {
          const row = rows.find((item) => item._id === threadId(n))!;
          return [row.last_message_at, row.retain_until];
        };
        expect(times(1)).toEqual([later.last_message_at, later.retain_until]);
        expect(times(2)).toEqual([later.last_message_at, RETAIN]);
        expect(times(3)).toEqual([NOW, later.retain_until]);
        expect(times(4)).toEqual([NOW, RETAIN]);
        expect(times(5)).toEqual([NOW, RETAIN]);
      });

      it('answers null for a thread that is not there, and creates none', async () => {
        await storeAround({ status: 'closed', ...CLOSE });
        const before = await snapshot();

        for (const rule of [
          'open_for_staff',
          'close_as_self_served',
          'keep_out_of_queue',
        ] as const) {
          await expect(
            h.port().applyMemberMessage(ABSENT_THREAD, rule, stamp),
          ).resolves.toBeNull();
        }
        expect(await snapshot()).toEqual(before);
      });

      it('throws for an id that is not hex, after the same call with a real id answered', async () => {
        await storeAround({});
        await expect(
          h.port().applyMemberMessage(threadId(2), 'open_for_staff', stamp),
        ).resolves.not.toBeNull();
        const before = await snapshot();

        await expect(
          h.port().applyMemberMessage('not-an-id', 'open_for_staff', stamp),
        ).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
      });

      it('throws when the database fails, after the same call on a working port answered', async () => {
        await storeAround({});
        await expect(
          h.port().applyMemberMessage(threadId(2), 'open_for_staff', stamp),
        ).resolves.not.toBeNull();

        await expect(
          h
            .brokenPort()
            .applyMemberMessage(threadId(2), 'open_for_staff', stamp),
        ).rejects.toThrow();
      });

      // Each of the three status writes fails on its own: the store refuses the
      // status that write sets, from a thread that write would change.
      it.each<[SupportChatStatusRule, string, string]>([
        ['open_for_staff', 'closed', 'open'],
        ['close_as_self_served', 'open', 'closed'],
        ['keep_out_of_queue', 'closed', 'self_serve'],
      ])(
        'throws when the status write of %s is refused, and sends no stamp, so the thread is as it was',
        async (rule, from, refused) => {
          await storeAround({ status: from, ...CLOSE });
          const before = await snapshot();

          await h.refusing(
            'threads',
            { field: 'status', value: refused },
            async () => {
              await expect(
                h.port().applyMemberMessage(threadId(2), rule, stamp),
              ).rejects.toThrow();
            },
          );

          expect(await snapshot()).toEqual(before);
          // The store takes writes again: the same call now sets the status.
          await expect(
            h.port().applyMemberMessage(threadId(2), rule, stamp),
          ).resolves.toMatchObject({ _id: threadId(2), status: refused });
        },
      );

      it('throws when the stamp alone is refused, and the time of the last message from the member stays', async () => {
        await storeAround({ status: 'open' });
        const before = await snapshot();

        await h.refusing(
          'threads',
          { field: 'last_inbound_at', value: NOW },
          async () => {
            await expect(
              h
                .port()
                .applyMemberMessage(threadId(2), 'keep_out_of_queue', stamp),
            ).rejects.toThrow();
          },
        );

        const after = await snapshot();
        expect(targetOf(after.threads).last_inbound_at).toEqual(
          targetOf(before.threads).last_inbound_at,
        );
        expect(targetOf(after.threads).last_message_at).toEqual(
          targetOf(before.threads).last_message_at,
        );
        expect(aroundTarget(after.threads)).toEqual(
          aroundTarget(before.threads),
        );
        // The store takes writes again: the same call now stamps the thread.
        await expect(
          h.port().applyMemberMessage(threadId(2), 'keep_out_of_queue', stamp),
        ).resolves.toMatchObject({ _id: threadId(2), last_message_at: NOW });
      });

      it('leaves one thread, in the whole state of one order or the other, when two updates arrive at once, and keeps the later time', async () => {
        const early = ms(-5_000);
        const late = ms(5_000);
        const retainOf = (time: Date) => new Date(time.getTime() + 730 * DAY);
        const OPEN = {
          status: 'open',
          closed_at: null,
          closed_by_admin_id: null,
          resolved_via: null,
        };
        const CLOSED = {
          status: 'closed',
          closed_at: early,
          closed_by_admin_id: null,
          resolved_via: 'self_serve',
        };

        for (let round = 0; round < 12; round += 1) {
          await h.reset();
          await storeAround({ status: 'self_serve' });
          const before = await snapshot();
          const port = h.port();

          // The later message is sent first: a write that lets the earlier
          // time land last would lose the later one.
          const [first, second] = await Promise.all([
            port.applyMemberMessage(threadId(2), 'open_for_staff', {
              now: late,
              retainUntil: retainOf(late),
            }),
            port.applyMemberMessage(threadId(2), 'close_as_self_served', {
              now: early,
              retainUntil: retainOf(early),
            }),
          ]);

          const after = await snapshot();
          // One thread: none made, none lost, and both calls answered it.
          expect(after.threads).toHaveLength(before.threads.length);
          expect(first?._id).toBe(threadId(2));
          expect(second?._id).toBe(threadId(2));
          const row = targetOf(after.threads);
          expect(row.last_message_at).toEqual(late);
          expect(row.retain_until).toEqual(retainOf(late));
          expect([early, late]).toContainEqual(row.last_inbound_at);
          // Open, or closed as the earlier message closed it: never a mix.
          expect([OPEN, CLOSED]).toContainEqual({
            status: row.status,
            closed_at: row.closed_at,
            closed_by_admin_id: row.closed_by_admin_id,
            resolved_via: row.resolved_via,
          });
          expect(aroundTarget(after.threads)).toEqual(
            aroundTarget(before.threads),
          );
        }
      });
    });

    describe('claimAutoAck', () => {
      const cutoff = ms(-12 * 3_600_000);
      const claim = (threadN = 2, now = NOW) =>
        h.port().claimAutoAck({ threadId: threadId(threadN), cutoff, now });
      /**
       * Thread 2 is the target, with this last ack. Thread 1 (stored first)
       * has a null ack and thread 3 (stored last) none stored, so both are
       * claimable: a claim that reaches one is seen.
       */
      async function storeAck(lastAck: Date | null | undefined) {
        await h.storeThread(fullThread(1, { last_auto_ack_at: null }));
        await h.storeThread(fullThread(2, { last_auto_ack_at: lastAck }));
        await h.storeThread(fullThread(3, { last_auto_ack_at: undefined }));
      }

      it.each<[string, Date | null | undefined]>([
        ['never had an ack stored', undefined],
        ['an ack stored as null', null],
        ['an ack a millisecond before the cutoff', ms(-12 * 3_600_000 - 1)],
      ])(
        'claims the slot of a thread with %s, sets the time of the ack to now, and touches no other thread',
        async (_name, lastAck) => {
          await storeAck(lastAck);
          const before = await snapshot();

          await expect(claim()).resolves.toBe(true);

          const after = await snapshot();
          expect(targetOf(after.threads)).toEqual({
            ...targetOf(before.threads),
            last_auto_ack_at: NOW,
            updatedAt: expect.any(Date),
          });
          expect(aroundTarget(after.threads)).toEqual(
            aroundTarget(before.threads),
          );
          expect(after.messages).toEqual(before.messages);
        },
      );

      it.each<[string, Date]>([
        ['exactly at the cutoff', ms(-12 * 3_600_000)],
        ['after the cutoff', ms(-3_600_000)],
        ['at the time of the new ack', NOW],
      ])(
        'does not claim the slot of a thread whose last ack is %s, and writes nothing',
        async (_name, lastAck) => {
          await storeAck(lastAck);
          const before = await snapshot();

          await expect(claim()).resolves.toBe(false);

          expect(await snapshot()).toEqual(before);
        },
      );

      it('answers false for a thread that is not there, and creates none', async () => {
        await storeAck(null);
        const before = await snapshot();

        await expect(
          h.port().claimAutoAck({ threadId: ABSENT_THREAD, cutoff, now: NOW }),
        ).resolves.toBe(false);
        expect(await snapshot()).toEqual(before);
      });

      it('lets one of two claims at once win, and keeps the time of the one that won', async () => {
        for (let round = 0; round < 12; round += 1) {
          await h.reset();
          await storeAck(null);
          const port = h.port();

          const [a, b] = await Promise.all([
            port.claimAutoAck({ threadId: threadId(2), cutoff, now: ms(1) }),
            port.claimAutoAck({ threadId: threadId(2), cutoff, now: ms(2) }),
          ]);

          expect([a, b].sort()).toEqual([false, true]);
          expect(targetOf(await h.storedThreads()).last_auto_ack_at).toEqual(
            a ? ms(1) : ms(2),
          );
        }
      });

      it('throws for an id that is not hex, after the same call with a real id answered', async () => {
        await storeAck(null);
        await expect(claim()).resolves.toBe(true);
        const before = await snapshot();

        await expect(
          h.port().claimAutoAck({ threadId: 'not-an-id', cutoff, now: NOW }),
        ).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
      });

      it('throws when the database fails, and when the write is refused, and writes nothing', async () => {
        await storeAck(null);
        const before = await snapshot();

        await expect(
          h
            .brokenPort()
            .claimAutoAck({ threadId: threadId(2), cutoff, now: NOW }),
        ).rejects.toThrow();
        await h.refusing(
          'threads',
          { field: 'last_auto_ack_at', value: NOW },
          async () => {
            await expect(claim()).rejects.toThrow();
          },
        );

        expect(await snapshot()).toEqual(before);
        // The store takes writes again: the same claim now wins.
        await expect(claim()).resolves.toBe(true);
      });
    });

    describe('insertAutoReply', () => {
      const reply = (
        n: number,
        over: Partial<NewAutoReply> = {},
      ): NewAutoReply => ({
        threadId: threadId(1),
        providerMessageId: `auto:ack:${messageId(n)}`,
        body: 'Thanks, your message is with our team.',
        systemCode: 'ack',
        systemVars: { hours: 'open', hours_open: '09:00' },
        ...over,
      });

      it('stores an ack with exactly its own fields, as an outbound auto-reply from no staff member, and touches no thread', async () => {
        await h.storeThread(thread(1));
        await h.storeMessage(message(1, 1, at(-1_000)));
        const before = await snapshot();
        const earliest = new Date();

        const result = await h.port().insertAutoReply(reply(7));

        const latest = new Date();
        expect(result.outcome).toBe('inserted');
        if (result.outcome !== 'inserted') return;
        expectExactPortRow(result.message, FULL_KEYS);
        expect(result.message).toMatchObject({
          thread_id: threadId(1),
          direction: 'outbound',
          body: 'Thanks, your message is with our team.',
          kind: 'auto_reply',
          system_code: 'ack',
          system_vars: { hours: 'open', hours_open: '09:00' },
          topic: null,
          context: null,
          outcome: null,
        });
        expect(result.message.createdAt!.getTime()).toBeGreaterThanOrEqual(
          earliest.getTime(),
        );
        expect(result.message.createdAt!.getTime()).toBeLessThanOrEqual(
          latest.getTime(),
        );
        const stored = await h.storedMessages();
        expect(stored).toHaveLength(before.messages.length + 1);
        expect(stored.filter((row) => row._id !== result.message._id)).toEqual(
          before.messages,
        );
        const written = stored.find((row) => row._id === result.message._id)!;
        expect(written).toMatchObject({
          thread_id: threadId(1),
          channel: 'in_app',
          provider_message_id: `auto:ack:${messageId(7)}`,
          direction: 'outbound',
          sent_by_admin_id: null,
          kind: 'auto_reply',
          delivery_kind: 'in_app',
          topic: null,
          context: null,
          outcome: null,
        });
        // An auto-reply is shown to the member: it carries no delivery state.
        expect(written).not.toHaveProperty('delivery_state');
        expect((await snapshot()).threads).toEqual(before.threads);
      });

      it('stores a status answer with the claim it quotes, and a coupon card with its topic', async () => {
        await h.storeThread(thread(1));
        const port = h.port();

        const status = await port.insertAutoReply(
          reply(1, {
            providerMessageId: `auto:status:${messageId(1)}`,
            systemCode: 'status_answer',
            systemVars: {
              context_type: 'missing_order',
              status_key: 'pending',
            },
            context: {
              type: 'missing_order',
              refId: refId(9),
              snapshot: SNAPSHOT,
            },
          }),
        );
        const coupon = await port.insertAutoReply(
          reply(2, {
            providerMessageId: `auto:coupon:${messageId(2)}`,
            systemCode: 'coupon_help',
            // Never empty, as the card's own vars are never: a store may keep
            // an empty object or drop it (Mongoose minimizes it away).
            systemVars: { topic: 'coupon' },
            topic: 'coupon',
          }),
        );

        if (status.outcome !== 'inserted' || coupon.outcome !== 'inserted') {
          throw new Error('both were inserted');
        }
        expectExactPortRow(status.message, FULL_KEYS);
        expectExactPortRow(coupon.message, FULL_KEYS);
        expect(status.message).toMatchObject({
          topic: null,
          context: {
            type: 'missing_order',
            ref_id: refId(9),
            snapshot: SNAPSHOT,
          },
        });
        expect(coupon.message).toMatchObject({
          topic: 'coupon',
          context: null,
        });
        const stored = await h.storedMessages();
        const byId = (id: string) => stored.find((row) => row._id === id)!;
        expect(byId(status.message._id).context).toEqual({
          type: 'missing_order',
          ref_id: refId(9),
          snapshot: SNAPSHOT,
        });
        expect(byId(coupon.message._id).topic).toBe('coupon');
      });

      it('answers duplicate for a key an in-app message holds, in any thread and either direction, and writes nothing', async () => {
        await h.storeThread(thread(1));
        await h.storeThread(thread(2));
        const key = `auto:ack:${messageId(3)}`;
        // A line message under the same provider id holds no in-app key.
        await h.storeMessage(
          message(1, 2, at(-3_000), {
            channel: 'line_oa',
            provider_message_id: 'only-a-line-message-holds-this',
          }),
        );
        await h.storeMessage(
          message(2, 2, at(-2_000), {
            direction: 'outbound',
            provider_message_id: key,
            body: 'the first ack',
          }),
        );
        const before = await snapshot();

        await expect(h.port().insertAutoReply(reply(3))).resolves.toEqual({
          outcome: 'duplicate',
        });
        expect(await snapshot()).toEqual(before);

        await expect(
          h
            .port()
            .insertAutoReply(
              reply(4, { providerMessageId: 'only-a-line-message-holds-this' }),
            ),
        ).resolves.toMatchObject({ outcome: 'inserted' });
      });

      it('throws, and answers no duplicate, when the key is held and the insert is refused for a reason that is not a duplicate', async () => {
        await h.storeThread(thread(1));
        await h.storeMessage(
          message(1, 1, at(-3_000), {
            direction: 'outbound',
            provider_message_id: `auto:ack:${messageId(3)}`,
          }),
        );
        const before = await snapshot();

        await h.refusing('messages', 'everything', async () => {
          await expect(h.port().insertAutoReply(reply(3))).rejects.toThrow();
          await expect(h.port().insertAutoReply(reply(4))).rejects.toThrow();
        });

        expect(await snapshot()).toEqual(before);
        await expect(h.port().insertAutoReply(reply(3))).resolves.toEqual({
          outcome: 'duplicate',
        });
        await expect(h.port().insertAutoReply(reply(4))).resolves.toMatchObject(
          { outcome: 'inserted' },
        );
      });

      it('throws for an id that is not hex, after the same call with real ids answered', async () => {
        await h.storeThread(thread(1));
        await expect(h.port().insertAutoReply(reply(1))).resolves.toMatchObject(
          {
            outcome: 'inserted',
          },
        );
        const before = await snapshot();

        await expect(
          h.port().insertAutoReply(reply(2, { threadId: 'not-an-id' })),
        ).rejects.toThrow();
        await expect(
          h.port().insertAutoReply(
            reply(3, {
              context: {
                type: 'withdrawal',
                refId: 'not-an-id',
                snapshot: SNAPSHOT,
              },
            }),
          ),
        ).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
      });

      it('throws when the database fails, after the same call on a working port answered', async () => {
        await h.storeThread(thread(1));
        await expect(h.port().insertAutoReply(reply(1))).resolves.toMatchObject(
          {
            outcome: 'inserted',
          },
        );

        await expect(
          h.brokenPort().insertAutoReply(reply(2)),
        ).rejects.toThrow();
      });
    });

    describe('extendThreadActivity', () => {
      const later = { at: ms(5_000), retainUntil: ms(DAY * 2) };
      const extend = (n: number, over: Partial<typeof later> = {}) =>
        h
          .port()
          .extendThreadActivity({ threadId: threadId(n), ...later, ...over });

      it('moves the message time and the retention date forward only, each on its own, and sets them where none is stored', async () => {
        const stored = {
          last_message_at: ms(10_000),
          retain_until: ms(DAY * 3),
        };
        // 1: both stored later. 2: only the retention date earlier. 3: only the
        // message time earlier. 4: both null. 5: both never stored.
        await h.storeThread(fullThread(1, stored));
        await h.storeThread(
          fullThread(2, { ...stored, retain_until: ms(DAY) }),
        );
        await h.storeThread(
          fullThread(3, { ...stored, last_message_at: ms(-10_000) }),
        );
        await h.storeThread(
          fullThread(4, { last_message_at: null, retain_until: null }),
        );
        await h.storeThread(
          fullThread(5, {
            last_message_at: undefined,
            retain_until: undefined,
          }),
        );

        for (const n of [1, 2, 3, 4, 5])
          await expect(extend(n)).resolves.toBe(true);

        const rows = await h.storedThreads();
        const times = (n: number) => {
          const row = rows.find((item) => item._id === threadId(n))!;
          return [row.last_message_at, row.retain_until];
        };
        expect(times(1)).toEqual([stored.last_message_at, stored.retain_until]);
        expect(times(2)).toEqual([stored.last_message_at, later.retainUntil]);
        expect(times(3)).toEqual([later.at, stored.retain_until]);
        expect(times(4)).toEqual([later.at, later.retainUntil]);
        expect(times(5)).toEqual([later.at, later.retainUntil]);
      });

      it('changes only the named thread, and only the two times', async () => {
        await storeAround({
          last_message_at: ms(-30_000),
          retain_until: ms(DAY),
        });
        const before = await snapshot();

        await expect(extend(2)).resolves.toBe(true);

        const after = await snapshot();
        expect(targetOf(after.threads)).toEqual({
          ...targetOf(before.threads),
          last_message_at: later.at,
          retain_until: later.retainUntil,
          updatedAt: expect.any(Date),
        });
        expect(aroundTarget(after.threads)).toEqual(
          aroundTarget(before.threads),
        );
        expect(after.messages).toEqual(before.messages);
      });

      it('answers false for a thread that is not there, and creates none', async () => {
        await storeAround({});
        const before = await snapshot();

        await expect(
          h.port().extendThreadActivity({ threadId: ABSENT_THREAD, ...later }),
        ).resolves.toBe(false);
        expect(await snapshot()).toEqual(before);
      });

      it('keeps the later time when two calls arrive at once', async () => {
        const early = { at: ms(-5_000), retainUntil: ms(DAY * 1.5) };
        for (let round = 0; round < 12; round += 1) {
          await h.reset();
          await storeAround({
            last_message_at: ms(-30_000),
            retain_until: ms(DAY),
          });

          await Promise.all([extend(2), extend(2, early)]);

          const row = targetOf(await h.storedThreads());
          expect(row.last_message_at).toEqual(later.at);
          expect(row.retain_until).toEqual(later.retainUntil);
        }
      });

      it('throws for an id that is not hex, after the same call with a real id answered', async () => {
        await storeAround({});
        await expect(extend(2)).resolves.toBe(true);
        const before = await snapshot();

        await expect(
          h.port().extendThreadActivity({ threadId: 'not-an-id', ...later }),
        ).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
      });

      it('throws when the database fails, and when the write is refused, and writes nothing', async () => {
        await storeAround({});
        const before = await snapshot();

        await expect(
          h
            .brokenPort()
            .extendThreadActivity({ threadId: threadId(2), ...later }),
        ).rejects.toThrow();
        await h.refusing(
          'threads',
          { field: 'retain_until', value: later.retainUntil },
          async () => {
            await expect(extend(2)).rejects.toThrow();
          },
        );

        expect(await snapshot()).toEqual(before);
        // The store takes writes again: the same call now moves the thread.
        await expect(extend(2)).resolves.toBe(true);
      });
    });

    describe('what a method logs', () => {
      it('never logs a word the member wrote, a shop name, a staff block reason, or a member id, on any path', async () => {
        await h.storeThread(fullThread(1, { support_block: BLOCK }));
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
          // Part 5: the thread read, the counts, the status write, the ack
          // claim, the auto-replies (a duplicate and a failed one among them)
          // and the activity bump, on the thread that holds a block reason.
          const autoReply = (key: string, threadHex = threadId(1)) => ({
            threadId: threadHex,
            providerMessageId: key,
            body: MEMBER_TEXT,
            systemCode: 'status_answer',
            systemVars: {},
            context: {
              type: 'missing_order' as const,
              refId: refId(1),
              snapshot: SNAPSHOT,
            },
          });
          await port.findMemberThread(memberId(1));
          await port.findMemberThread(memberId(7));
          await port.countUnreadMessages({
            threadId: threadId(1),
            readPosition: { at: at(-4_000), id: messageId(0) },
            limit: 10,
          });
          await port.countUnreadMessages({
            threadId: threadId(1),
            readPosition: null,
            limit: 10,
          });
          await port.countMemberMessagesSince({
            threadId: threadId(1),
            since: at(-4_000),
            limit: 10,
          });
          for (const rule of [
            'open_for_staff',
            'close_as_self_served',
            'keep_out_of_queue',
          ] as const) {
            await port.applyMemberMessage(threadId(1), rule, {
              now: NOW,
              retainUntil: RETAIN,
            });
          }
          await port.applyMemberMessage(ABSENT_THREAD, 'open_for_staff', {
            now: NOW,
            retainUntil: RETAIN,
          });
          await port.claimAutoAck({
            threadId: threadId(1),
            cutoff: at(-9_000),
            now: NOW,
          });
          await port.insertAutoReply(autoReply('auto:status:one'));
          await port.insertAutoReply(autoReply('auto:status:one'));
          await port
            .insertAutoReply(autoReply('auto:status:two', 'not-an-id'))
            .catch(() => undefined);
          await port.extendThreadActivity({
            threadId: threadId(1),
            at: NOW,
            retainUntil: RETAIN,
          });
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
            () => broken.findMemberThread(memberId(1)),
            () =>
              broken.countUnreadMessages({
                threadId: threadId(1),
                readPosition: null,
                limit: 10,
              }),
            () =>
              broken.countMemberMessagesSince({
                threadId: threadId(1),
                since: at(-4_000),
                limit: 10,
              }),
            () =>
              broken.applyMemberMessage(threadId(1), 'open_for_staff', {
                now: NOW,
                retainUntil: RETAIN,
              }),
            () =>
              broken.claimAutoAck({
                threadId: threadId(1),
                cutoff: at(-9_000),
                now: NOW,
              }),
            () => broken.insertAutoReply(autoReply('auto:status:three')),
            () =>
              broken.extendThreadActivity({
                threadId: threadId(1),
                at: NOW,
                retainUntil: RETAIN,
              }),
          ];
          for (const call of down) await call().catch(() => undefined);

          expect(logs.calls).toEqual([]);
          expect(logs.writes).toEqual([]);
          const dump = logs.dump();
          for (const text of [
            MEMBER_TEXT,
            SHOP_TEXT,
            BLOCK.reason,
            BLOCK.by_admin_id,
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
