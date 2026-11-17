import { captureEveryLog } from 'src/test-support/capture-every-log';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  SupportRetentionDueThread,
  SupportRetentionPort,
} from './support-retention.port';

/**
 * The contract every `SupportRetentionPort` adapter keeps (#6468 Part 3).
 * The MongoDB adapter runs it now; a later adapter runs the same suite.
 * Data is synthetic. The harness writes threads and messages outside the
 * port, with chosen ids, so each case starts from stored rows it controls.
 *
 * What the suite pins, method by method: every predicate of a filter has a
 * decoy row that meets every other condition and differs in that one alone;
 * every branch of a disjunction has a row that matches only through it; a
 * time bound has a row one millisecond inside it and a row exactly on it; a
 * limit has more rows than the limit; and a write that deletes nothing leaves
 * every stored row as it was, which the suite reads whole.
 */
export interface SupportRetentionContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): SupportRetentionPort;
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
  brokenPort(): SupportRetentionPort;
}

export type StoredThreadFixture = {
  _id: string;
  channel: string;
  channel_user_id: string;
  status: string;
  /** A member id as hex, or null. `undefined` leaves the field out. */
  gogocash_user_id?: string | null;
  /** `undefined` leaves the field out, as a thread untouched since before S4 has it. */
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
  sender_display_name?: string | null;
  /** `undefined` leaves the field out, as a row with no creation time has it. */
  createdAt?: Date;
  /**
   * `undefined` stores the creation time as the update time, and no update
   * time for a row with no creation time. Give a value to store an update time
   * that differs from the creation time, which a delivery state change does.
   */
  updatedAt?: Date;
};

/**
 * The two time fields a harness writes for a stored message: the creation time
 * when there is one, and the update time the fixture gives, else the creation
 * time. Both harnesses write them through this, so they cannot differ.
 */
export function storedMessageTimes(row: StoredMessageFixture): {
  createdAt?: Date;
  updatedAt?: Date;
} {
  const updatedAt = row.updatedAt ?? row.createdAt;
  return {
    ...(row.createdAt !== undefined ? { createdAt: row.createdAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}

const NOW = new Date('2026-11-15T05:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const ms = (offset: number) => new Date(NOW.getTime() + offset);
const CREATED = new Date('2024-01-01T00:00:00.000Z');
const FAR_FUTURE = new Date('2031-01-01T00:00:00.000Z');

const hexId = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const threadId = (n: number) => hexId('64b1', n);
const messageId = (n: number) => hexId('64b2', n);
const memberId = (n: number) => hexId('64b3', n);
const ABSENT_THREAD = threadId(0xfff);

/** What a member wrote, for the never-logged test. One line, no quote. */
const MEMBER_TEXT = 'violet ledger pigeon asks about order 7731';
const MEMBER_NAME = 'Synthetic Somchai Contactable';
const MEMBER_CONTACT = 'synthetic.member@example.invalid';

function thread(
  n: number,
  over: Partial<StoredThreadFixture> = {},
): StoredThreadFixture {
  return {
    _id: threadId(n),
    channel: 'line_oa',
    channel_user_id: `synthetic-line-user-${n}`,
    status: 'closed',
    gogocash_user_id: null,
    retain_until: NOW,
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
    channel: 'line_oa',
    provider_message_id: `synthetic-provider-message-${n}`,
    direction: 'inbound',
    body: `synthetic member text ${n}`,
    createdAt,
    ...over,
  };
}

/** The stored rows with these ids, in the order given. */
function rowsWithIds(
  rows: Array<Record<string, unknown>>,
  ids: string[],
): Array<Record<string, unknown>> {
  return ids.map((id) => {
    const row = rows.find((item) => item._id === id);
    expect(row).toBeDefined();
    return row!;
  });
}

const idsOf = (rows: Array<{ _id?: unknown; id?: string }>) =>
  rows.map((row) => String(row._id ?? row.id));

export function describeSupportRetentionPortContract(
  name: string,
  harness: () => SupportRetentionContractHarness,
): void {
  describe(`SupportRetentionPort contract: ${name}`, () => {
    let h: SupportRetentionContractHarness;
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

    /**
     * The due-thread world: a thread of every kind the page must tell apart.
     * Stored out of order, so a page that leans on insertion order fails.
     *   6: retain ms(-3000), an id above the cursor (5) and a time before it
     *   1: retain ms(-2000), an id below the cursor
     *   2: retain T, the same time as the cursor and an id below it
     *   5: retain T, the cursor
     *   7: retain T, an id above the cursor
     *   3: retain ms(-500), an id below the cursor and a later time
     *   9: retain ms(0), exactly now
     *   8: retain ms(1), one millisecond past now
     *   10: no time, 11: null time, 12: a time far ahead
     */
    const T = ms(-1000);
    async function storeDueWorld(options: { withCursor?: boolean } = {}) {
      const withCursor = options.withCursor ?? true;
      await h.storeThread(thread(12, { retain_until: FAR_FUTURE }));
      await h.storeThread(thread(9, { retain_until: ms(0), status: 'open' }));
      await h.storeThread(thread(8, { retain_until: ms(1) }));
      await h.storeThread(thread(10, { retain_until: undefined }));
      await h.storeThread(thread(11, { retain_until: null }));
      await h.storeThread(
        thread(7, {
          retain_until: T,
          status: 'open',
          channel: 'in_app',
          channel_user_id: memberId(2),
          gogocash_user_id: memberId(2),
        }),
      );
      await h.storeThread(thread(3, { retain_until: ms(-500) }));
      if (withCursor) await h.storeThread(thread(5, { retain_until: T }));
      await h.storeThread(
        thread(2, {
          retain_until: T,
          channel: 'in_app',
          channel_user_id: memberId(1),
          gogocash_user_id: memberId(1),
        }),
      );
      await h.storeThread(thread(1, { retain_until: ms(-2000) }));
      await h.storeThread(thread(6, { retain_until: ms(-3000) }));
      // A thread with no messages is listed all the same, and a thread with
      // messages needs none of them to be: the page reads threads only.
      await h.storeMessage(message(1, 6, ms(-4000)));
    }
    const FRONT_ORDER = [6, 1, 2, 5, 7, 3, 9].map(threadId);
    const cursor = { id: threadId(5), retainUntil: T };

    describe('countUnscheduledThreads', () => {
      it('counts the threads with no retain-until time, absent or null, and none with a time', async () => {
        await h.storeThread(thread(1, { retain_until: undefined }));
        await h.storeThread(
          thread(2, {
            retain_until: null,
            channel: 'in_app',
            status: 'open',
            gogocash_user_id: memberId(1),
          }),
        );
        await h.storeThread(thread(3, { retain_until: ms(-DAY_MS * 800) }));
        await h.storeThread(thread(4, { retain_until: FAR_FUTURE }));
        await h.storeThread(thread(5, { retain_until: ms(0) }));
        await h.storeMessage(message(1, 1, CREATED));
        const before = await snapshot();

        await expect(h.port().countUnscheduledThreads()).resolves.toBe(2);
        expect(await snapshot()).toEqual(before);
      });

      it('answers 0 for an empty store and for threads that all have a time', async () => {
        await expect(h.port().countUnscheduledThreads()).resolves.toBe(0);
        await h.storeThread(thread(1, { retain_until: ms(5) }));
        await expect(h.port().countUnscheduledThreads()).resolves.toBe(0);
      });
    });

    describe('listDueThreads', () => {
      it('lists the threads due by now, oldest first, with the time as the first key and the id as the second', async () => {
        await storeDueWorld();
        const before = await snapshot();

        const page = await h
          .port()
          .listDueThreads({ now: NOW, after: null, limit: 100 });

        // Threads 8 (one millisecond past now), 10, 11 and 12 are not there;
        // thread 9, due exactly now, is. Thread 6 has the earliest time and
        // the largest id of the threads before the cursor, so an order by id
        // first puts it last of those. Threads 2, 5 and 7 share a time and are
        // in id order.
        expect(page.map((item) => item.id)).toEqual(FRONT_ORDER);
        expect(await snapshot()).toEqual(before);
      });

      it('answers each thread with exactly its id, its member and its time', async () => {
        await storeDueWorld();

        const page = await h
          .port()
          .listDueThreads({ now: NOW, after: null, limit: 100 });

        for (const row of page) {
          expectExactPortRow(row, ['id', 'memberId', 'retainUntil']);
          expect(row.retainUntil).toBeInstanceOf(Date);
        }
        const byId = new Map<string, SupportRetentionDueThread>(
          page.map((item) => [item.id, item]),
        );
        // A linked thread names its own member, not another thread's.
        expect(byId.get(threadId(2))!.memberId).toBe(memberId(1));
        expect(byId.get(threadId(7))!.memberId).toBe(memberId(2));
        // Null, and a field that was never stored, both read as no member.
        expect(byId.get(threadId(3))!.memberId).toBeNull();
        expect(byId.get(threadId(9))!.memberId).toBeNull();
        expect(byId.get(threadId(6))!.retainUntil).toEqual(ms(-3000));
        expect(byId.get(threadId(9))!.retainUntil).toEqual(ms(0));
        expect(byId.get(threadId(5))!.retainUntil).toEqual(T);
      });

      it('starts strictly after a thread: the same time with a smaller id, the thread itself and every earlier thread are left out, and a later time and a larger id at the same time are in', async () => {
        await storeDueWorld();
        const before = await snapshot();

        const page = await h
          .port()
          .listDueThreads({ now: NOW, after: cursor, limit: 100 });

        // 7 matches only through "the same time and a larger id", 3 and 9 only
        // through "a later time". 2 (same time, smaller id), 5 (the cursor), 1
        // and 6 (earlier) are out, and 8, 10, 11 and 12 are not due.
        expect(page.map((item) => item.id)).toEqual([7, 3, 9].map(threadId));
        expect(await snapshot()).toEqual(before);
      });

      it('continues after a thread that is no longer stored, as the sweep does after it deleted the last thread of a page', async () => {
        await storeDueWorld({ withCursor: false });

        const page = await h
          .port()
          .listDueThreads({ now: NOW, after: cursor, limit: 100 });

        expect(page.map((item) => item.id)).toEqual([7, 3, 9].map(threadId));
      });

      it('holds at most the limit, from the front of the order, and every thread when the limit is larger', async () => {
        await storeDueWorld();

        const three = await h
          .port()
          .listDueThreads({ now: NOW, after: null, limit: 3 });
        const seven = await h
          .port()
          .listDueThreads({ now: NOW, after: null, limit: 7 });
        const many = await h
          .port()
          .listDueThreads({ now: NOW, after: null, limit: 8 });
        const afterTwo = await h
          .port()
          .listDueThreads({ now: NOW, after: cursor, limit: 2 });

        // Seven threads are due: more than 3, and exactly 7.
        expect(three.map((item) => item.id)).toEqual([6, 1, 2].map(threadId));
        expect(seven.map((item) => item.id)).toEqual(FRONT_ORDER);
        expect(many.map((item) => item.id)).toEqual(FRONT_ORDER);
        // The limit holds after a cursor too: three threads follow it.
        expect(afterTwo.map((item) => item.id)).toEqual([7, 3].map(threadId));
      });

      it('walks every due thread once, in order, page by page, across the ties', async () => {
        await storeDueWorld();
        const seen: string[] = [];
        let after: { id: string; retainUntil: Date } | null = null;
        for (let pages = 0; pages < 10; pages += 1) {
          const page: SupportRetentionDueThread[] = await h
            .port()
            .listDueThreads({ now: NOW, after, limit: 3 });
          if (page.length === 0) break;
          seen.push(...page.map((item) => item.id));
          const last = page[page.length - 1];
          after = { id: last.id, retainUntil: last.retainUntil };
        }

        expect(seen).toEqual(FRONT_ORDER);
      });

      it('answers an empty list for an empty store and when nothing is due', async () => {
        await expect(
          h.port().listDueThreads({ now: NOW, after: null, limit: 10 }),
        ).resolves.toEqual([]);
        await h.storeThread(thread(1, { retain_until: ms(1) }));
        await h.storeThread(thread(2, { retain_until: undefined }));
        await h.storeThread(thread(3, { retain_until: null }));
        await expect(
          h.port().listDueThreads({ now: NOW, after: null, limit: 10 }),
        ).resolves.toEqual([]);
      });

      it('throws for a cursor that is not a thread id, and writes nothing', async () => {
        await storeDueWorld();
        // The same page with a real cursor answers, so the throw below is the
        // cursor's and not a port that throws for everything.
        await expect(
          h.port().listDueThreads({ now: NOW, after: cursor, limit: 10 }),
        ).resolves.toHaveLength(3);
        const before = await snapshot();
        await expect(
          h.port().listDueThreads({
            now: NOW,
            after: { id: 'not-a-thread-id', retainUntil: T },
            limit: 10,
          }),
        ).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
      });
    });

    describe('countMessagesOf', () => {
      it("counts every message of the thread whatever its age, with or without a creation time, and no other thread's", async () => {
        await h.storeThread(thread(1));
        await h.storeThread(thread(2));
        await h.storeMessage(message(1, 1, ms(-DAY_MS * 800)));
        await h.storeMessage(message(2, 1, ms(0)));
        await h.storeMessage(message(3, 1, FAR_FUTURE));
        await h.storeMessage(message(4, 1, undefined));
        // Another thread's messages, at the same ages.
        await h.storeMessage(message(5, 2, ms(-DAY_MS * 800)));
        await h.storeMessage(message(6, 2, ms(0)));
        await h.storeMessage(message(7, 2, undefined));
        const before = await snapshot();

        await expect(h.port().countMessagesOf(threadId(1))).resolves.toBe(4);
        await expect(h.port().countMessagesOf(threadId(2))).resolves.toBe(3);
        expect(await snapshot()).toEqual(before);
      });

      it('answers 0 for a thread with no messages and for a thread that is not stored', async () => {
        await h.storeThread(thread(1));
        await h.storeThread(thread(2));
        await h.storeMessage(message(1, 2, ms(0)));
        await expect(h.port().countMessagesOf(threadId(1))).resolves.toBe(0);
        await expect(h.port().countMessagesOf(ABSENT_THREAD)).resolves.toBe(0);
      });

      it('throws for an id that is not a thread id, never answers 0', async () => {
        await h.storeMessage(message(1, 1, ms(0)));
        // A real id answers, so the throw below is the id's.
        await expect(h.port().countMessagesOf(threadId(1))).resolves.toBe(1);
        await expect(
          h.port().countMessagesOf('not-a-thread-id'),
        ).rejects.toThrow();
      });
    });

    describe('deleteMessagesUpTo', () => {
      const RETAIN = ms(-DAY_MS);

      async function storeMessageWorld() {
        await h.storeThread(thread(1, { retain_until: RETAIN }));
        await h.storeThread(thread(2, { retain_until: RETAIN }));
        // Another thread's messages first, so a delete that lost its thread id
        // hits them on every store. One for each way a message can be due.
        await h.storeMessage(message(11, 2, new Date(RETAIN.getTime() - 1)));
        await h.storeMessage(message(12, 2, undefined));
        await h.storeMessage(message(13, 2, RETAIN));
        // The thread's own: one millisecond before, exactly on, and one
        // millisecond after its time, none at all, and far ahead.
        await h.storeMessage(message(1, 1, new Date(RETAIN.getTime() - 1)));
        await h.storeMessage(message(2, 1, RETAIN));
        await h.storeMessage(message(3, 1, new Date(RETAIN.getTime() + 1)));
        await h.storeMessage(message(4, 1, undefined));
        await h.storeMessage(message(5, 1, FAR_FUTURE));
        // The age is the creation time, never the update time (a delivery
        // state change moves the update time of an old message). Each of these
        // is one of the rows above with only its update time changed: message
        // 6 is created before the bound and updated after it, message 7 the
        // reverse, and message 8 has no creation time but has an update time.
        await h.storeMessage(
          message(6, 1, new Date(RETAIN.getTime() - 1), {
            updatedAt: new Date(RETAIN.getTime() + 1),
          }),
        );
        await h.storeMessage(
          message(7, 1, new Date(RETAIN.getTime() + 1), {
            updatedAt: new Date(RETAIN.getTime() - 1),
          }),
        );
        await h.storeMessage(
          message(8, 1, undefined, {
            updatedAt: new Date(RETAIN.getTime() + 1),
          }),
        );
      }

      it('deletes the thread messages created up to and including its time and those with no creation time, and keeps the rest', async () => {
        await storeMessageWorld();
        const before = await snapshot();

        await expect(
          h.port().deleteMessagesUpTo(threadId(1), RETAIN),
        ).resolves.toBe(5);

        const after = await snapshot();
        // Messages 1 and 2 are due through "created at or before", messages 4
        // and 8 only through "has no creation time". Message 3 is one
        // millisecond inside the bound, 5 is far past it, and 11 to 13 belong
        // to thread 2. The update time decides nothing: message 6 (updated
        // after the bound) goes, message 7 (updated before it) stays, and
        // message 8 goes although it has an update time.
        expect(idsOf(after.messages)).toEqual(
          [3, 5, 7, 11, 12, 13].map(messageId),
        );
        expect(after.messages).toEqual(
          rowsWithIds(before.messages, [3, 5, 7, 11, 12, 13].map(messageId)),
        );
        expect(after.threads).toEqual(before.threads);
      });

      it('deletes nothing the second time', async () => {
        await storeMessageWorld();
        await h.port().deleteMessagesUpTo(threadId(1), RETAIN);
        const settled = await snapshot();

        await expect(
          h.port().deleteMessagesUpTo(threadId(1), RETAIN),
        ).resolves.toBe(0);
        expect(await snapshot()).toEqual(settled);
      });

      it('answers 0 and leaves every row for a thread with no messages and for a thread that is not stored', async () => {
        await storeMessageWorld();
        await h.storeThread(thread(3, { retain_until: RETAIN }));
        const before = await snapshot();

        await expect(
          h.port().deleteMessagesUpTo(threadId(3), RETAIN),
        ).resolves.toBe(0);
        await expect(
          h.port().deleteMessagesUpTo(ABSENT_THREAD, RETAIN),
        ).resolves.toBe(0);
        expect(await snapshot()).toEqual(before);
      });

      it('throws for an id that is not a thread id, and deletes nothing', async () => {
        await storeMessageWorld();
        const before = await snapshot();
        // A real id that is not stored answers, so the throw below is the id's.
        await expect(
          h.port().deleteMessagesUpTo(ABSENT_THREAD, RETAIN),
        ).resolves.toBe(0);
        await expect(
          h.port().deleteMessagesUpTo('not-a-thread-id', RETAIN),
        ).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
      });
    });

    describe('deleteThreadIfUnmoved', () => {
      const RETAIN = ms(-DAY_MS);

      async function storeThreadWorld() {
        // The thread under test sits between two threads with the same time
        // and the lowest and highest ids, stored first and last, so a delete
        // that lost its id deletes a decoy whichever the store reads first.
        await h.storeThread(thread(1, { retain_until: RETAIN }));
        await h.storeThread(thread(5, { retain_until: RETAIN }));
        await h.storeThread(thread(9, { retain_until: RETAIN }));
        await h.storeThread(thread(7, { retain_until: ms(-DAY_MS * 2) }));
        await h.storeThread(thread(11, { retain_until: undefined }));
        await h.storeThread(thread(12, { retain_until: null }));
        await h.storeMessage(message(1, 5, ms(-DAY_MS * 3)));
        await h.storeMessage(message(2, 5, undefined));
        await h.storeMessage(message(3, 1, ms(-DAY_MS * 3)));
      }

      it('deletes the thread whose time is unchanged, only that thread row, and answers true', async () => {
        await storeThreadWorld();
        const before = await snapshot();

        await expect(
          h.port().deleteThreadIfUnmoved(threadId(5), RETAIN),
        ).resolves.toBe(true);

        const after = await snapshot();
        expect(idsOf(after.threads)).toEqual([1, 7, 9, 11, 12].map(threadId));
        expect(after.threads).toEqual(
          rowsWithIds(before.threads, [1, 7, 9, 11, 12].map(threadId)),
        );
        // The thread's messages are not this method's to delete.
        expect(after.messages).toEqual(before.messages);
      });

      it('keeps a thread whose time moved later, and one whose time moved earlier, and answers false', async () => {
        await storeThreadWorld();
        const before = await snapshot();

        await expect(
          h
            .port()
            .deleteThreadIfUnmoved(threadId(5), new Date(RETAIN.getTime() + 1)),
        ).resolves.toBe(false);
        await expect(
          h
            .port()
            .deleteThreadIfUnmoved(threadId(5), new Date(RETAIN.getTime() - 1)),
        ).resolves.toBe(false);
        expect(await snapshot()).toEqual(before);
      });

      it('keeps a thread with no retain-until time, absent or null, and answers false', async () => {
        await storeThreadWorld();
        const before = await snapshot();
        await expect(
          h.port().deleteThreadIfUnmoved(threadId(11), RETAIN),
        ).resolves.toBe(false);
        await expect(
          h.port().deleteThreadIfUnmoved(threadId(12), RETAIN),
        ).resolves.toBe(false);
        expect(await snapshot()).toEqual(before);
      });

      it('answers false the second time and for a thread that is not stored', async () => {
        await storeThreadWorld();
        await h.port().deleteThreadIfUnmoved(threadId(5), RETAIN);
        const settled = await snapshot();

        await expect(
          h.port().deleteThreadIfUnmoved(threadId(5), RETAIN),
        ).resolves.toBe(false);
        await expect(
          h.port().deleteThreadIfUnmoved(ABSENT_THREAD, RETAIN),
        ).resolves.toBe(false);
        expect(await snapshot()).toEqual(settled);
      });

      it('throws for an id that is not a thread id, and deletes nothing', async () => {
        await storeThreadWorld();
        const before = await snapshot();
        // A real id that is not stored answers, so the throw below is the id's.
        await expect(
          h.port().deleteThreadIfUnmoved(ABSENT_THREAD, RETAIN),
        ).resolves.toBe(false);
        await expect(
          h.port().deleteThreadIfUnmoved('not-a-thread-id', RETAIN),
        ).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
      });
    });

    describe('deleteMessagesOf', () => {
      async function storeMessageWorld() {
        await h.storeThread(thread(1));
        await h.storeThread(thread(2));
        // Another thread's messages first, at every age the thread's have.
        await h.storeMessage(message(11, 2, ms(-DAY_MS * 800)));
        await h.storeMessage(message(12, 2, ms(0)));
        await h.storeMessage(message(13, 2, undefined));
        await h.storeMessage(message(14, 2, FAR_FUTURE));
        await h.storeMessage(message(1, 1, ms(-DAY_MS * 800)));
        await h.storeMessage(message(2, 1, ms(0)));
        await h.storeMessage(message(3, 1, FAR_FUTURE));
        await h.storeMessage(message(4, 1, undefined));
      }

      it('deletes every message of the thread, whatever its age, and no other message and no thread', async () => {
        await storeMessageWorld();
        const before = await snapshot();

        await expect(h.port().deleteMessagesOf(threadId(1))).resolves.toBe(4);

        const after = await snapshot();
        expect(idsOf(after.messages)).toEqual([11, 12, 13, 14].map(messageId));
        expect(after.messages).toEqual(
          rowsWithIds(before.messages, [11, 12, 13, 14].map(messageId)),
        );
        expect(after.threads).toEqual(before.threads);
      });

      it('deletes nothing the second time', async () => {
        await storeMessageWorld();
        await h.port().deleteMessagesOf(threadId(1));
        const settled = await snapshot();

        await expect(h.port().deleteMessagesOf(threadId(1))).resolves.toBe(0);
        expect(await snapshot()).toEqual(settled);
      });

      it('answers 0 and leaves every row for a thread with no messages and for a thread that is not stored', async () => {
        await storeMessageWorld();
        await h.storeThread(thread(3));
        const before = await snapshot();

        await expect(h.port().deleteMessagesOf(threadId(3))).resolves.toBe(0);
        await expect(h.port().deleteMessagesOf(ABSENT_THREAD)).resolves.toBe(0);
        expect(await snapshot()).toEqual(before);
      });

      it('throws for an id that is not a thread id, and deletes nothing', async () => {
        await storeMessageWorld();
        const before = await snapshot();
        // A real id that is not stored answers, so the throw below is the id's.
        await expect(h.port().deleteMessagesOf(ABSENT_THREAD)).resolves.toBe(0);
        await expect(
          h.port().deleteMessagesOf('not-a-thread-id'),
        ).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
      });
    });

    describe('logging', () => {
      it('logs nothing at any level and writes nothing to a stream, with text a member wrote in the store, whether the call finds rows, finds none, or the database fails', async () => {
        await h.storeThread(
          thread(1, {
            retain_until: ms(-DAY_MS),
            channel_user_id: MEMBER_CONTACT,
            gogocash_user_id: memberId(1),
          }),
        );
        await h.storeThread(thread(2, { retain_until: ms(DAY_MS) }));
        await h.storeMessage(
          message(1, 1, ms(-DAY_MS * 3), {
            body: MEMBER_TEXT,
            sender_display_name: MEMBER_NAME,
          }),
        );
        await h.storeMessage(message(2, 1, undefined, { body: MEMBER_TEXT }));
        await h.storeMessage(message(3, 2, ms(0), { body: MEMBER_TEXT }));
        const logs = captureEveryLog();
        try {
          const port = h.port();
          const broken = h.brokenPort();
          const page = await port.listDueThreads({
            now: NOW,
            after: null,
            limit: 10,
          });
          await port.listDueThreads({
            now: NOW,
            after: { id: page[0].id, retainUntil: page[0].retainUntil },
            limit: 10,
          });
          await port.countUnscheduledThreads();
          await port.countMessagesOf(threadId(1));
          await port.deleteMessagesUpTo(threadId(1), ms(-DAY_MS));
          await port.deleteThreadIfUnmoved(threadId(1), ms(-DAY_MS));
          await port.deleteThreadIfUnmoved(threadId(1), ms(-DAY_MS));
          await port.deleteMessagesOf(threadId(1));
          await port.deleteMessagesOf(ABSENT_THREAD);
          // Thread 1's messages are gone by now, so the two calls above never
          // had a message to read. Thread 2 still holds message 3, with the
          // member's text: the straggler delete is held to the rule on it.
          await port.deleteMessagesOf(threadId(2));
          await port.countMessagesOf('not-a-thread-id').catch(() => undefined);
          const down = [
            () => broken.countUnscheduledThreads(),
            () => broken.listDueThreads({ now: NOW, after: null, limit: 10 }),
            () => broken.countMessagesOf(threadId(1)),
            () => broken.deleteMessagesUpTo(threadId(1), ms(-DAY_MS)),
            () => broken.deleteThreadIfUnmoved(threadId(1), ms(-DAY_MS)),
            () => broken.deleteMessagesOf(threadId(1)),
          ];
          for (const call of down) await call().catch(() => undefined);

          expect(logs.calls).toEqual([]);
          expect(logs.writes).toEqual([]);
          const dump = logs.dump();
          for (const text of [
            MEMBER_TEXT,
            MEMBER_NAME,
            MEMBER_CONTACT,
            memberId(1),
            threadId(1),
          ]) {
            expect(dump).not.toContain(text);
          }
        } finally {
          logs.restore();
        }
      });
    });

    describe('a database failure', () => {
      const failing: Array<
        [string, (port: SupportRetentionPort) => Promise<unknown>]
      > = [
        ['countUnscheduledThreads', (port) => port.countUnscheduledThreads()],
        [
          'listDueThreads',
          (port) => port.listDueThreads({ now: NOW, after: null, limit: 10 }),
        ],
        ['countMessagesOf', (port) => port.countMessagesOf(threadId(1))],
        [
          'deleteMessagesUpTo',
          (port) => port.deleteMessagesUpTo(threadId(1), ms(-DAY_MS)),
        ],
        [
          'deleteThreadIfUnmoved',
          (port) => port.deleteThreadIfUnmoved(threadId(1), ms(-DAY_MS)),
        ],
        ['deleteMessagesOf', (port) => port.deleteMessagesOf(threadId(1))],
      ];

      it.each(failing)(
        '%s throws, never answers empty, zero or false, and the stored rows stay',
        async (_method, run) => {
          await h.storeThread(thread(1, { retain_until: ms(-DAY_MS) }));
          await h.storeMessage(message(1, 1, ms(-DAY_MS * 3)));
          // The same call on the healthy port answers, so the throw below is
          // the database's and not a port that throws for everything. A delete
          // may change the rows, so the snapshot comes after it.
          await expect(run(h.port())).resolves.not.toBeUndefined();
          const before = await snapshot();

          await expect(run(h.brokenPort())).rejects.toThrow();
          expect(await snapshot()).toEqual(before);
        },
      );
    });
  });
}
