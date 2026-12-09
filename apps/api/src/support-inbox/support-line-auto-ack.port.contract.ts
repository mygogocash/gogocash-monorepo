import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import { captureEveryLog } from 'src/test-support/capture-every-log';

import type { SupportLineAutoAckPort } from './support-line-auto-ack.port';

/**
 * The contract every `SupportLineAutoAckPort` adapter keeps (#6468 Part 6).
 * The MongoDB adapter runs it now, on a fake store in CI and on a real replica
 * set; a later adapter runs the same suite. Data is synthetic.
 *
 * The harness writes threads, messages and members outside the port, with
 * chosen ids, so each case starts from stored rows it controls, and reads them
 * back the same way. Every id reads as 24 hex characters in lower case.
 *
 * What it pins, clause by clause. Each decoy row differs from the wanted row
 * in that one clause alone, is stored before it, and has the smaller id, so a
 * first-match write or read that lost the clause lands on the decoy:
 * - `findLineThread`: the channel (a messenger thread under the same user id)
 *   and the sender (another sender's LINE thread);
 * - `claimAckSlot`: the thread id (a thread with the same last ack) and the
 *   last ack (the same thread, holding another value; a date for `null` and
 *   `null` for a date), with a null last ack both missing and stored null;
 * - `releaseAckSlot`: the thread id (another thread holding the claimed time)
 *   and the claimed time (the same thread, claimed again since);
 * - `findMemberLocale`: the member id (another member with another language);
 * - `insertAck`: the key's channel (a message of another channel under the
 *   same provider id) and the key (another LINE message under another);
 * - `extendThreadActivity`: the thread id (another thread with older times) and
 *   each of the two times on its own (one later than stored, one earlier).
 */
export interface SupportLineAutoAckContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): SupportLineAutoAckPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Writes one thread exactly as given, outside the port. */
  storeThread(row: StoredThreadFixture): Promise<void>;
  /** Writes one message exactly as given, outside the port. */
  storeMessage(row: StoredMessageFixture): Promise<void>;
  /** Writes one member exactly as given, outside the port. */
  storeMember(row: StoredMemberFixture): Promise<void>;
  /**
   * Every thread, read outside the port, in order of id, with its ids as hex
   * and without store-only fields. A field that was never stored is absent
   * from the row, not null.
   */
  storedThreads(): Promise<Array<Record<string, unknown>>>;
  /** Every message, read outside the port, as `storedThreads` reads threads. */
  storedMessages(): Promise<Array<Record<string, unknown>>>;
  /** Every member, read outside the port, as `storedThreads` reads threads. */
  storedMembers(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): SupportLineAutoAckPort;
  /**
   * True on PostgreSQL where `users.locale` (`0005_core_users.sql`) is typed
   * `text` and cannot store non-text values (`7`, `{ text }`, `['en']`,
   * `true`). MongoDB runs with this unset so every non-text check still runs.
   */
  omitNonTextUserFields?: boolean;
  /**
   * Runs `run` while the store refuses, with its own error code (default
   * `121` on MongoDB; configurable via `refusalErrorCode` for PostgreSQL
   * SQLSTATE `'23514'`) and not a duplicate key, every write of a message
   * whose kind is `auto_reply`. The refusal comes before the unique key is
   * checked, as on MongoDB, so it is what the caller sees even while the key
   * is held. The store takes writes again afterwards.
   */
  refusingAcks<T>(run: () => Promise<T>): Promise<T>;
  /** Expected error `.code` raised by `refusingAcks` (defaults to `121`). */
  refusalErrorCode?: unknown;
}

export type StoredThreadFixture = {
  _id: string;
  channel: string;
  channel_user_id: string;
  /** The linked member as hex. `undefined` leaves the field out of the stored row. */
  gogocash_user_id?: string | null;
  status: string;
  /** `undefined` leaves the field out of the stored row, as a thread nothing was acked on. */
  last_auto_ack_at?: Date | null;
  /** `undefined` leaves the field out. */
  last_message_at?: Date | null;
  /** `undefined` leaves the field out. */
  retain_until?: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type StoredMessageFixture = {
  _id: string;
  /** The thread, as hex. */
  thread_id: string;
  channel: string;
  provider_message_id: string;
  direction: string;
  body: string;
  kind: string;
  createdAt: Date;
  updatedAt: Date;
};

export type StoredMemberFixture = {
  _id: string;
  /** `undefined` leaves the field out. Anything else is stored as given, text or not. */
  locale?: unknown;
};

type Row = Record<string, unknown>;

const ID = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const THREAD = (n: number) => ID('64d1', n);
const MEMBER = (n: number) => ID('64d0', n);
const MESSAGE = (n: number) => ID('64d2', n);

const SENDER = 'U-contract-sender-a';
const OTHER_SENDER = 'U-contract-sender-b';
const MEMBER_TEXT = 'My order is missing, please help me with order 4417';

const HOUR_MS = 60 * 60 * 1000;
const NOW = new Date('2026-11-15T05:00:00.000Z');
const EARLIER = new Date(NOW.getTime() - 13 * HOUR_MS);
const EARLIEST = new Date(NOW.getTime() - 40 * HOUR_MS);
const LATER = new Date(NOW.getTime() + HOUR_MS);
const CREATED = new Date('2026-11-13T05:00:00.000Z');
const RETAIN = new Date('2028-11-14T05:00:00.000Z');

function thread(
  id: string,
  sender: string,
  over: Partial<StoredThreadFixture> = {},
): StoredThreadFixture {
  return {
    _id: id,
    channel: 'line_oa',
    channel_user_id: sender,
    status: 'open',
    createdAt: CREATED,
    updatedAt: CREATED,
    ...over,
  };
}

function message(
  id: string,
  threadId: string,
  providerMessageId: string,
  over: Partial<StoredMessageFixture> = {},
): StoredMessageFixture {
  return {
    _id: id,
    thread_id: threadId,
    channel: 'line_oa',
    provider_message_id: providerMessageId,
    direction: 'inbound',
    body: MEMBER_TEXT,
    kind: 'text',
    createdAt: CREATED,
    updatedAt: CREATED,
    ...over,
  };
}

/** The stored row with this id, which must be there. */
function rowOf(rows: Row[], id: string): Row {
  const row = rows.find((item) => item._id === id);
  expect(row).toBeDefined();
  return row!;
}

/** A row without the keys named: to compare what a write must not have changed. */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

function ack(
  threadId: string,
  over: Partial<{
    providerMessageId: string;
    body: string;
    locale: string;
    hours: string;
  }> = {},
) {
  return {
    threadId,
    providerMessageId: 'ack:contract-message-1',
    body: 'Thanks, your message is with our team.',
    locale: 'en',
    hours: 'open',
    ...over,
  };
}

export function describeSupportLineAutoAckPortContract(
  name: string,
  harness: () => SupportLineAutoAckContractHarness,
): void {
  describe(`SupportLineAutoAckPort contract: ${name}`, () => {
    let h: SupportLineAutoAckContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('findLineThread', () => {
      it('answers the sender line thread with only its id, last ack and linked member, and takes no other channel or sender for it', async () => {
        // Both decoys are stored first and have the smaller ids: a read that
        // lost the channel finds the messenger thread, and one that lost the
        // sender finds the other sender's.
        await h.storeThread(
          thread(THREAD(1), SENDER, { channel: 'messenger' }),
        );
        await h.storeThread(thread(THREAD(2), OTHER_SENDER));
        await h.storeThread(
          thread(THREAD(3), SENDER, {
            gogocash_user_id: MEMBER(7),
            last_auto_ack_at: EARLIER,
            last_message_at: NOW,
            retain_until: RETAIN,
          }),
        );

        const found = await h.port().findLineThread(SENDER);

        expectExactPortRow(found, [
          '_id',
          'last_auto_ack_at',
          'gogocash_user_id',
        ]);
        expect(found).toStrictEqual({
          _id: THREAD(3),
          last_auto_ack_at: EARLIER,
          gogocash_user_id: MEMBER(7),
        });
      });

      it('answers null for the last ack of a thread whose field was never stored, and for one stored as null', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        await h.storeThread(
          thread(THREAD(2), OTHER_SENDER, { last_auto_ack_at: null }),
        );

        await expect(h.port().findLineThread(SENDER)).resolves.toStrictEqual({
          _id: THREAD(1),
          last_auto_ack_at: null,
          gogocash_user_id: null,
        });
        await expect(
          h.port().findLineThread(OTHER_SENDER),
        ).resolves.toStrictEqual({
          _id: THREAD(2),
          last_auto_ack_at: null,
          gogocash_user_id: null,
        });
      });

      it('answers null for the linked member of a thread stored with a null member, and the member as hex for a linked one', async () => {
        await h.storeThread(
          thread(THREAD(1), SENDER, { gogocash_user_id: null }),
        );
        await h.storeThread(
          thread(THREAD(2), OTHER_SENDER, { gogocash_user_id: MEMBER(9) }),
        );

        const unlinked = await h.port().findLineThread(SENDER);
        const linked = await h.port().findLineThread(OTHER_SENDER);

        expect(unlinked?.gogocash_user_id).toBeNull();
        expect(linked?.gogocash_user_id).toBe(MEMBER(9));
        expect(typeof linked?.gogocash_user_id).toBe('string');
      });

      it('answers null when the sender has no line thread, even when the same user id has a thread of another channel', async () => {
        await h.storeThread(
          thread(THREAD(1), SENDER, { channel: 'messenger' }),
        );
        await h.storeThread(thread(THREAD(2), OTHER_SENDER));

        await expect(h.port().findLineThread(SENDER)).resolves.toBeNull();
        await expect(
          h.port().findLineThread('U-contract-nobody'),
        ).resolves.toBeNull();
      });

      it('writes nothing', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        const before = await h.storedThreads();

        await h.port().findLineThread(SENDER);

        expect(await h.storedThreads()).toEqual(before);
      });
    });

    describe('claimAckSlot', () => {
      it('claims a thread with no last ack field, stores the time asked for, and leaves another thread with no last ack alone', async () => {
        // The decoy is stored first, has the smaller id and also has no ack,
        // so a write that lost the thread id lands on it.
        await h.storeThread(thread(THREAD(1), OTHER_SENDER));
        await h.storeThread(thread(THREAD(2), SENDER));
        const before = await h.storedThreads();

        await expect(
          h
            .port()
            .claimAckSlot({ threadId: THREAD(2), previous: null, now: NOW }),
        ).resolves.toBe(true);

        const after = await h.storedThreads();
        expect(rowOf(after, THREAD(2)).last_auto_ack_at).toEqual(NOW);
        expect(rowOf(after, THREAD(1))).toEqual(rowOf(before, THREAD(1)));
      });

      it('claims a thread whose last ack is stored as null', async () => {
        await h.storeThread(
          thread(THREAD(1), OTHER_SENDER, { last_auto_ack_at: null }),
        );
        await h.storeThread(
          thread(THREAD(2), SENDER, { last_auto_ack_at: null }),
        );

        await expect(
          h
            .port()
            .claimAckSlot({ threadId: THREAD(2), previous: null, now: NOW }),
        ).resolves.toBe(true);

        const after = await h.storedThreads();
        expect(rowOf(after, THREAD(2)).last_auto_ack_at).toEqual(NOW);
        expect(rowOf(after, THREAD(1)).last_auto_ack_at).toBeNull();
      });

      it('claims a thread whose last ack is the time the caller read', async () => {
        await h.storeThread(
          thread(THREAD(1), OTHER_SENDER, { last_auto_ack_at: EARLIER }),
        );
        await h.storeThread(
          thread(THREAD(2), SENDER, { last_auto_ack_at: EARLIER }),
        );

        await expect(
          h
            .port()
            .claimAckSlot({ threadId: THREAD(2), previous: EARLIER, now: NOW }),
        ).resolves.toBe(true);

        const after = await h.storedThreads();
        expect(rowOf(after, THREAD(2)).last_auto_ack_at).toEqual(NOW);
        expect(rowOf(after, THREAD(1)).last_auto_ack_at).toEqual(EARLIER);
      });

      it('changes nothing on the claimed thread but its last ack and its update time', async () => {
        await h.storeThread(
          thread(THREAD(1), SENDER, {
            gogocash_user_id: MEMBER(3),
            last_message_at: EARLIER,
            retain_until: RETAIN,
          }),
        );
        const before = rowOf(await h.storedThreads(), THREAD(1));

        await h
          .port()
          .claimAckSlot({ threadId: THREAD(1), previous: null, now: NOW });

        const after = rowOf(await h.storedThreads(), THREAD(1));
        expect(without(after, 'last_auto_ack_at', 'updatedAt')).toEqual(
          without(before, 'last_auto_ack_at', 'updatedAt'),
        );
        expect(after.last_auto_ack_at).toEqual(NOW);
      });

      it('does not claim a thread whose last ack is not the time the caller read: another webhook claimed first', async () => {
        // The thread was acked at EARLIER while the caller read none: a claim
        // that lost the last-ack clause would win.
        await h.storeThread(
          thread(THREAD(1), SENDER, { last_auto_ack_at: EARLIER }),
        );
        const before = await h.storedThreads();

        await expect(
          h
            .port()
            .claimAckSlot({ threadId: THREAD(1), previous: null, now: NOW }),
        ).resolves.toBe(false);

        expect(await h.storedThreads()).toEqual(before);
      });

      it('does not claim a thread that has a last ack when the caller read another time, a millisecond away', async () => {
        await h.storeThread(
          thread(THREAD(1), SENDER, { last_auto_ack_at: EARLIER }),
        );
        const before = await h.storedThreads();

        await expect(
          h.port().claimAckSlot({
            threadId: THREAD(1),
            previous: new Date(EARLIER.getTime() + 1),
            now: NOW,
          }),
        ).resolves.toBe(false);
        await expect(
          h.port().claimAckSlot({
            threadId: THREAD(1),
            previous: EARLIEST,
            now: NOW,
          }),
        ).resolves.toBe(false);

        expect(await h.storedThreads()).toEqual(before);
      });

      it('does not claim a thread with no last ack, nor one stored as null, when the caller read a time', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        await h.storeThread(
          thread(THREAD(2), OTHER_SENDER, { last_auto_ack_at: null }),
        );
        const before = await h.storedThreads();

        await expect(
          h
            .port()
            .claimAckSlot({ threadId: THREAD(1), previous: EARLIER, now: NOW }),
        ).resolves.toBe(false);
        await expect(
          h
            .port()
            .claimAckSlot({ threadId: THREAD(2), previous: EARLIER, now: NOW }),
        ).resolves.toBe(false);

        expect(await h.storedThreads()).toEqual(before);
      });

      it('answers false for a thread that is not there, and stores nothing', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        const before = await h.storedThreads();

        await expect(
          h
            .port()
            .claimAckSlot({ threadId: THREAD(9), previous: null, now: NOW }),
        ).resolves.toBe(false);

        expect(await h.storedThreads()).toEqual(before);
      });

      it('lets exactly one of several claims at once win, and keeps the time of the winning claim', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        const times = Array.from(
          { length: 20 },
          (_, index) => new Date(NOW.getTime() + index),
        );

        const answers = await Promise.all(
          times.map((now) =>
            h.port().claimAckSlot({ threadId: THREAD(1), previous: null, now }),
          ),
        );

        expect(answers.filter((won) => won)).toHaveLength(1);
        expect(
          rowOf(await h.storedThreads(), THREAD(1)).last_auto_ack_at,
        ).toEqual(times[answers.indexOf(true)]);
      });

      it('throws for an id that is not a thread id, never answers false, and stores nothing', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        const before = await h.storedThreads();

        await expect(
          h.port().claimAckSlot({
            threadId: 'not-a-thread-id',
            previous: null,
            now: NOW,
          }),
        ).rejects.toThrow();

        expect(await h.storedThreads()).toEqual(before);
      });
    });

    describe('releaseAckSlot', () => {
      it('puts a claim back to no last ack, stored as null, and leaves another thread holding the same time alone', async () => {
        // The decoy holds the claimed time too, is stored first and has the
        // smaller id: a write that lost the thread id lands on it.
        await h.storeThread(
          thread(THREAD(1), OTHER_SENDER, { last_auto_ack_at: NOW }),
        );
        await h.storeThread(
          thread(THREAD(2), SENDER, { last_auto_ack_at: NOW }),
        );
        const before = await h.storedThreads();

        await expect(
          h.port().releaseAckSlot({
            threadId: THREAD(2),
            claimedAt: NOW,
            previous: null,
          }),
        ).resolves.toBeUndefined();

        const after = await h.storedThreads();
        expect(rowOf(after, THREAD(2))).toHaveProperty(
          'last_auto_ack_at',
          null,
        );
        expect(rowOf(after, THREAD(1))).toEqual(rowOf(before, THREAD(1)));
      });

      it('puts a claim back to the earlier ack the caller read', async () => {
        await h.storeThread(
          thread(THREAD(1), SENDER, { last_auto_ack_at: NOW }),
        );

        await h.port().releaseAckSlot({
          threadId: THREAD(1),
          claimedAt: NOW,
          previous: EARLIER,
        });

        expect(
          rowOf(await h.storedThreads(), THREAD(1)).last_auto_ack_at,
        ).toEqual(EARLIER);
      });

      it('leaves a thread alone whose last ack is not the claimed time, because another webhook claimed since', async () => {
        await h.storeThread(
          thread(THREAD(1), SENDER, { last_auto_ack_at: LATER }),
        );
        const before = await h.storedThreads();

        await h.port().releaseAckSlot({
          threadId: THREAD(1),
          claimedAt: NOW,
          previous: null,
        });
        await h.port().releaseAckSlot({
          threadId: THREAD(1),
          claimedAt: new Date(LATER.getTime() - 1),
          previous: null,
        });

        expect(await h.storedThreads()).toEqual(before);
      });

      it('leaves a thread alone that has no last ack or a null one', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        await h.storeThread(
          thread(THREAD(2), OTHER_SENDER, { last_auto_ack_at: null }),
        );
        const before = await h.storedThreads();

        await h.port().releaseAckSlot({
          threadId: THREAD(1),
          claimedAt: NOW,
          previous: EARLIER,
        });
        await h.port().releaseAckSlot({
          threadId: THREAD(2),
          claimedAt: NOW,
          previous: EARLIER,
        });

        expect(await h.storedThreads()).toEqual(before);
      });

      it('changes nothing on the released thread but its last ack and its update time', async () => {
        await h.storeThread(
          thread(THREAD(1), SENDER, {
            gogocash_user_id: MEMBER(3),
            last_auto_ack_at: NOW,
            last_message_at: EARLIER,
            retain_until: RETAIN,
          }),
        );
        const before = rowOf(await h.storedThreads(), THREAD(1));

        await h.port().releaseAckSlot({
          threadId: THREAD(1),
          claimedAt: NOW,
          previous: EARLIER,
        });

        const after = rowOf(await h.storedThreads(), THREAD(1));
        expect(without(after, 'last_auto_ack_at', 'updatedAt')).toEqual(
          without(before, 'last_auto_ack_at', 'updatedAt'),
        );
        expect(after.last_auto_ack_at).toEqual(EARLIER);
      });

      it('does nothing, and does not throw, for a thread that is not there', async () => {
        await h.storeThread(
          thread(THREAD(1), SENDER, { last_auto_ack_at: NOW }),
        );
        const before = await h.storedThreads();

        await expect(
          h.port().releaseAckSlot({
            threadId: THREAD(9),
            claimedAt: NOW,
            previous: null,
          }),
        ).resolves.toBeUndefined();

        expect(await h.storedThreads()).toEqual(before);
      });

      it('puts a slot back after a claim, so a later claim of the same read wins again', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        await expect(
          h
            .port()
            .claimAckSlot({ threadId: THREAD(1), previous: null, now: NOW }),
        ).resolves.toBe(true);
        await h.port().releaseAckSlot({
          threadId: THREAD(1),
          claimedAt: NOW,
          previous: null,
        });

        await expect(
          h.port().claimAckSlot({
            threadId: THREAD(1),
            previous: null,
            now: LATER,
          }),
        ).resolves.toBe(true);
        expect(
          rowOf(await h.storedThreads(), THREAD(1)).last_auto_ack_at,
        ).toEqual(LATER);
      });

      it('throws for an id that is not a thread id, and stores nothing', async () => {
        await h.storeThread(
          thread(THREAD(1), SENDER, { last_auto_ack_at: NOW }),
        );
        const before = await h.storedThreads();

        await expect(
          h.port().releaseAckSlot({
            threadId: 'not-a-thread-id',
            claimedAt: NOW,
            previous: null,
          }),
        ).rejects.toThrow();

        expect(await h.storedThreads()).toEqual(before);
      });
    });

    describe('findMemberLocale', () => {
      it('answers the language text of the member asked for, and not another member', async () => {
        // The decoy is stored first, has the smaller id and another language:
        // a read that lost the member id finds it.
        await h.storeMember({ _id: MEMBER(1), locale: 'th' });
        await h.storeMember({ _id: MEMBER(2), locale: 'en' });

        await expect(h.port().findMemberLocale(MEMBER(2))).resolves.toBe('en');
        await expect(h.port().findMemberLocale(MEMBER(1))).resolves.toBe('th');
      });

      it('answers a language support does not write as stored, whatever it is', async () => {
        await h.storeMember({ _id: MEMBER(1), locale: 'vi' });
        await h.storeMember({ _id: MEMBER(2), locale: 'xx' });
        await h.storeMember({ _id: MEMBER(3), locale: '' });

        await expect(h.port().findMemberLocale(MEMBER(1))).resolves.toBe('vi');
        await expect(h.port().findMemberLocale(MEMBER(2))).resolves.toBe('xx');
        await expect(h.port().findMemberLocale(MEMBER(3))).resolves.toBe('');
      });

      it('answers null for a member that is not there, even when others are', async () => {
        await h.storeMember({ _id: MEMBER(1), locale: 'th' });

        await expect(h.port().findMemberLocale(MEMBER(9))).resolves.toBeNull();
      });

      it('answers null for a member with no language, and for one stored as null', async () => {
        await h.storeMember({ _id: MEMBER(1) });
        await h.storeMember({ _id: MEMBER(2), locale: null });

        await expect(h.port().findMemberLocale(MEMBER(1))).resolves.toBeNull();
        await expect(h.port().findMemberLocale(MEMBER(2))).resolves.toBeNull();
      });

      it('answers null for a language that is stored as something other than text', async () => {
        if (h.omitNonTextUserFields) return;
        await h.storeMember({ _id: MEMBER(1), locale: 7 });
        await h.storeMember({ _id: MEMBER(2), locale: { text: 'en' } });
        await h.storeMember({ _id: MEMBER(3), locale: ['en'] });
        await h.storeMember({ _id: MEMBER(4), locale: true });

        for (const n of [1, 2, 3, 4]) {
          await expect(
            h.port().findMemberLocale(MEMBER(n)),
          ).resolves.toBeNull();
        }
      });

      it('writes nothing', async () => {
        await h.storeMember({ _id: MEMBER(1), locale: 'th' });
        const before = await h.storedMembers();

        await h.port().findMemberLocale(MEMBER(1));
        await h.port().findMemberLocale(MEMBER(9));

        expect(await h.storedMembers()).toEqual(before);
      });

      it('throws for an id that is not a member id, never answers null', async () => {
        await expect(
          h.port().findMemberLocale('not-a-member-id'),
        ).rejects.toThrow();
      });
    });

    describe('insertAck', () => {
      it('stores one outbound auto-reply in the thread, with the fields of the ack and nothing else, and answers inserted', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));

        await expect(
          h
            .port()
            .insertAck(ack(THREAD(1), { locale: 'th', hours: 'offline' })),
        ).resolves.toBe('inserted');

        const rows = await h.storedMessages();
        expect(rows).toHaveLength(1);
        const stored = rows[0];
        expect(stored.createdAt).toBeInstanceOf(Date);
        expect(stored.updatedAt).toBeInstanceOf(Date);
        expect(without(stored, '_id', 'createdAt', 'updatedAt')).toStrictEqual({
          thread_id: THREAD(1),
          channel: 'line_oa',
          provider_message_id: 'ack:contract-message-1',
          direction: 'outbound',
          body: 'Thanks, your message is with our team.',
          sent_by_admin_id: null,
          kind: 'auto_reply',
          system_code: 'ack',
          system_vars: { locale: 'th', hours: 'offline' },
          topic: null,
          context: null,
          outcome: null,
          sender_display_name: null,
          delivery_kind: 'line_reply',
          delivery_state: 'sent',
        });
      });

      it('does not touch the thread', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        const before = await h.storedThreads();

        await h.port().insertAck(ack(THREAD(1)));

        expect(await h.storedThreads()).toEqual(before);
      });

      it('answers duplicate and writes nothing when a message already holds the key', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        await h.storeMessage(
          message(MESSAGE(1), THREAD(1), 'ack:contract-message-1', {
            direction: 'outbound',
            body: 'An ack stored before',
            kind: 'auto_reply',
          }),
        );
        const before = await h.storedMessages();

        await expect(h.port().insertAck(ack(THREAD(1)))).resolves.toBe(
          'duplicate',
        );

        expect(await h.storedMessages()).toEqual(before);
      });

      it('answers duplicate when the holder is in another thread: the key is the channel and the provider id', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        await h.storeThread(thread(THREAD(2), OTHER_SENDER));
        await h.storeMessage(
          message(MESSAGE(1), THREAD(2), 'ack:contract-message-1'),
        );

        await expect(h.port().insertAck(ack(THREAD(1)))).resolves.toBe(
          'duplicate',
        );

        expect(await h.storedMessages()).toHaveLength(1);
      });

      it('does not take a message of another channel under the same provider id for the holder of the key', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        await h.storeMessage(
          message(MESSAGE(1), THREAD(1), 'ack:contract-message-1', {
            channel: 'messenger',
          }),
        );

        await expect(h.port().insertAck(ack(THREAD(1)))).resolves.toBe(
          'inserted',
        );

        const rows = await h.storedMessages();
        expect(rows).toHaveLength(2);
        expect(rows.map((row) => row.channel).sort()).toEqual([
          'line_oa',
          'messenger',
        ]);
      });

      it('does not take another line message under another provider id for the holder of the key', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        await h.storeMessage(
          message(MESSAGE(1), THREAD(1), 'ack:another-message'),
        );
        await h.storeMessage(
          message(MESSAGE(2), THREAD(1), 'contract-message-1'),
        );

        await expect(h.port().insertAck(ack(THREAD(1)))).resolves.toBe(
          'inserted',
        );

        expect(await h.storedMessages()).toHaveLength(3);
      });

      it('rethrows a store refusal that is not a duplicate key, unchanged, while the key is held, and never answers duplicate', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        await h.storeMessage(
          message(MESSAGE(1), THREAD(1), 'ack:contract-message-1'),
        );
        const before = await h.storedMessages();

        const failure = await h
          .refusingAcks(() => h.port().insertAck(ack(THREAD(1))))
          .then(
            () => undefined,
            (error: unknown) => error,
          );

        expect(failure).toBeInstanceOf(Error);
        expect((failure as { code?: unknown }).code).toBe(
          h.refusalErrorCode ?? 121,
        );
        expect(await h.storedMessages()).toEqual(before);
      });

      it('rethrows a store refusal that is not a duplicate key when the key is free, and stores nothing', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));

        const failure = await h
          .refusingAcks(() => h.port().insertAck(ack(THREAD(1))))
          .then(
            () => undefined,
            (error: unknown) => error,
          );

        expect((failure as { code?: unknown } | undefined)?.code).toBe(
          h.refusalErrorCode ?? 121,
        );
        expect(await h.storedMessages()).toEqual([]);
      });

      it('throws for an id that is not a thread id, and stores nothing', async () => {
        await expect(
          h.port().insertAck(ack('not-a-thread-id')),
        ).rejects.toThrow();

        expect(await h.storedMessages()).toEqual([]);
      });
    });

    describe('extendThreadActivity', () => {
      const MOVED = new Date(NOW.getTime() + 2 * HOUR_MS);
      const RETAIN_MOVED = new Date(RETAIN.getTime() + 2 * HOUR_MS);

      it('moves the last message time and the retention date forward, and leaves another thread alone', async () => {
        await h.storeThread(
          thread(THREAD(1), OTHER_SENDER, {
            last_message_at: EARLIER,
            retain_until: EARLIER,
          }),
        );
        await h.storeThread(
          thread(THREAD(2), SENDER, {
            last_message_at: EARLIER,
            retain_until: EARLIER,
          }),
        );
        const before = await h.storedThreads();

        await expect(
          h.port().extendThreadActivity({
            threadId: THREAD(2),
            at: NOW,
            retainUntil: RETAIN,
          }),
        ).resolves.toBe(true);

        const after = await h.storedThreads();
        expect(rowOf(after, THREAD(2)).last_message_at).toEqual(NOW);
        expect(rowOf(after, THREAD(2)).retain_until).toEqual(RETAIN);
        expect(rowOf(after, THREAD(1))).toEqual(rowOf(before, THREAD(1)));
      });

      it('moves a thread that has neither time, stored missing or as null', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        await h.storeThread(
          thread(THREAD(2), OTHER_SENDER, {
            last_message_at: null,
            retain_until: null,
          }),
        );

        for (const id of [THREAD(1), THREAD(2)]) {
          await expect(
            h.port().extendThreadActivity({
              threadId: id,
              at: NOW,
              retainUntil: RETAIN,
            }),
          ).resolves.toBe(true);
        }

        const after = await h.storedThreads();
        for (const id of [THREAD(1), THREAD(2)]) {
          expect(rowOf(after, id).last_message_at).toEqual(NOW);
          expect(rowOf(after, id).retain_until).toEqual(RETAIN);
        }
      });

      it('keeps a later stored time, each of the two times on its own', async () => {
        // One thread holds a later last message and an earlier retention, the
        // other the reverse, so a write that took either as it is, or swapped
        // the two, changes one of them.
        await h.storeThread(
          thread(THREAD(1), SENDER, {
            last_message_at: MOVED,
            retain_until: EARLIER,
          }),
        );
        await h.storeThread(
          thread(THREAD(2), OTHER_SENDER, {
            last_message_at: EARLIER,
            retain_until: RETAIN_MOVED,
          }),
        );

        for (const id of [THREAD(1), THREAD(2)]) {
          await h.port().extendThreadActivity({
            threadId: id,
            at: NOW,
            retainUntil: RETAIN,
          });
        }

        const after = await h.storedThreads();
        expect(rowOf(after, THREAD(1)).last_message_at).toEqual(MOVED);
        expect(rowOf(after, THREAD(1)).retain_until).toEqual(RETAIN);
        expect(rowOf(after, THREAD(2)).last_message_at).toEqual(NOW);
        expect(rowOf(after, THREAD(2)).retain_until).toEqual(RETAIN_MOVED);
      });

      it('keeps a stored time that equals the new one, and changes nothing else on the thread', async () => {
        await h.storeThread(
          thread(THREAD(1), SENDER, {
            gogocash_user_id: MEMBER(3),
            last_auto_ack_at: EARLIER,
            last_message_at: NOW,
            retain_until: RETAIN,
          }),
        );
        const before = rowOf(await h.storedThreads(), THREAD(1));

        await h.port().extendThreadActivity({
          threadId: THREAD(1),
          at: NOW,
          retainUntil: RETAIN,
        });

        const after = rowOf(await h.storedThreads(), THREAD(1));
        expect(without(after, 'updatedAt')).toEqual(
          without(before, 'updatedAt'),
        );
      });

      it('changes nothing on the moved thread but the two times and its update time', async () => {
        await h.storeThread(
          thread(THREAD(1), SENDER, {
            gogocash_user_id: MEMBER(3),
            last_auto_ack_at: EARLIER,
            last_message_at: EARLIER,
            retain_until: EARLIER,
          }),
        );
        const before = rowOf(await h.storedThreads(), THREAD(1));

        await h.port().extendThreadActivity({
          threadId: THREAD(1),
          at: NOW,
          retainUntil: RETAIN,
        });

        const after = rowOf(await h.storedThreads(), THREAD(1));
        expect(
          without(after, 'last_message_at', 'retain_until', 'updatedAt'),
        ).toEqual(
          without(before, 'last_message_at', 'retain_until', 'updatedAt'),
        );
      });

      it('answers false for a thread that is not there, and creates nothing', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        const before = await h.storedThreads();

        await expect(
          h.port().extendThreadActivity({
            threadId: THREAD(9),
            at: NOW,
            retainUntil: RETAIN,
          }),
        ).resolves.toBe(false);

        expect(await h.storedThreads()).toEqual(before);
      });

      it('throws for an id that is not a thread id, and stores nothing', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        const before = await h.storedThreads();

        await expect(
          h.port().extendThreadActivity({
            threadId: 'not-a-thread-id',
            at: NOW,
            retainUntil: RETAIN,
          }),
        ).rejects.toThrow();

        expect(await h.storedThreads()).toEqual(before);
      });
    });

    describe('logging', () => {
      it('logs nothing at any level, in any method, on rows that hold the member text, and the text reaches no stream', async () => {
        await h.storeThread(thread(THREAD(1), SENDER));
        await h.storeThread(thread(THREAD(2), OTHER_SENDER));
        await h.storeMember({ _id: MEMBER(1), locale: 'th' });
        await h.storeMessage(
          message(MESSAGE(1), THREAD(1), 'contract-inbound-1'),
        );
        await h.storeMessage(
          message(MESSAGE(2), THREAD(1), 'ack:contract-message-held'),
        );
        const logs = captureEveryLog();
        try {
          const port = h.port();
          await port.findLineThread(SENDER);
          await port.findLineThread('U-contract-nobody');
          await port.claimAckSlot({
            threadId: THREAD(1),
            previous: null,
            now: NOW,
          });
          await port.claimAckSlot({
            threadId: THREAD(1),
            previous: null,
            now: LATER,
          });
          await port.releaseAckSlot({
            threadId: THREAD(1),
            claimedAt: NOW,
            previous: null,
          });
          await port.findMemberLocale(MEMBER(1));
          await port.findMemberLocale(MEMBER(9));
          await port.insertAck(
            ack(THREAD(1), { providerMessageId: 'ack:contract-message-2' }),
          );
          await port.insertAck(
            ack(THREAD(1), { providerMessageId: 'ack:contract-message-held' }),
          );
          await port.extendThreadActivity({
            threadId: THREAD(1),
            at: LATER,
            retainUntil: RETAIN,
          });
          await port.extendThreadActivity({
            threadId: THREAD(9),
            at: LATER,
            retainUntil: RETAIN,
          });
          const broken = h.brokenPort();
          const failing = [
            broken.findLineThread(SENDER),
            broken.claimAckSlot({
              threadId: THREAD(1),
              previous: null,
              now: NOW,
            }),
            broken.releaseAckSlot({
              threadId: THREAD(1),
              claimedAt: NOW,
              previous: null,
            }),
            broken.findMemberLocale(MEMBER(1)),
            broken.insertAck(ack(THREAD(1))),
            broken.extendThreadActivity({
              threadId: THREAD(1),
              at: LATER,
              retainUntil: RETAIN,
            }),
          ];
          for (const call of failing) await call.catch(() => undefined);
          await h
            .refusingAcks(() =>
              port.insertAck(
                ack(THREAD(1), { providerMessageId: 'ack:contract-message-3' }),
              ),
            )
            .catch(() => undefined);
          await port
            .claimAckSlot({
              threadId: 'not-a-thread-id',
              previous: null,
              now: NOW,
            })
            .catch(() => undefined);

          expect(logs.calls).toEqual([]);
          expect(logs.writes).toEqual([]);
          expect(logs.dump()).not.toContain(MEMBER_TEXT);
          expect(logs.dump()).not.toContain(SENDER);
        } finally {
          logs.restore();
        }
      });
    });

    describe('a database failure', () => {
      it('makes every method throw, never answer null, false, inserted or duplicate', async () => {
        const broken = h.brokenPort();

        await expect(broken.findLineThread(SENDER)).rejects.toThrow();
        await expect(
          broken.claimAckSlot({
            threadId: THREAD(1),
            previous: null,
            now: NOW,
          }),
        ).rejects.toThrow();
        await expect(
          broken.releaseAckSlot({
            threadId: THREAD(1),
            claimedAt: NOW,
            previous: null,
          }),
        ).rejects.toThrow();
        await expect(broken.findMemberLocale(MEMBER(1))).rejects.toThrow();
        await expect(broken.insertAck(ack(THREAD(1)))).rejects.toThrow();
        await expect(
          broken.extendThreadActivity({
            threadId: THREAD(1),
            at: NOW,
            retainUntil: RETAIN,
          }),
        ).rejects.toThrow();
      });
    });
  });
}
