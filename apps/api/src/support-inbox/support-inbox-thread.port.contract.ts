import { captureEveryLog } from 'src/test-support/capture-every-log';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  SupportInboxTeamFlag,
  SupportInboxThreadPort,
} from './support-inbox-thread.port';

/**
 * The contract every `SupportInboxThreadPort` adapter keeps (#6468 Part 8). The
 * MongoDB adapter runs it now, on a fake store in CI and on a real replica
 * set; a later adapter runs the same suite. Data is synthetic.
 *
 * The harness writes chats, messages and members outside the port, with
 * chosen ids, and reads chats and messages back the same way. An id path
 * reads as hex in lower case, and text stored where an id belongs reads as
 * `{ text }` (the chat's member link is such a path on MongoDB: it never
 * cast, so a legacy row may hold text; #6814 review, L1).
 *
 * What it pins, clause by clause. A decoy differs from the wanted row in that
 * clause alone and is stored first with the smaller id, so a read or a
 * first-match write that lost the clause lands on it:
 * - `listDeliveredMessages`: the chat (another chat's delivered message), each
 *   undelivered state on its own (`pending`, `failed`), the oldest-first
 *   order against ids that rise the other way;
 * - `listMessagePage`: the chat, each arm of the cursor with a row only it
 *   matches (an earlier time with a larger id; the same time with a smaller
 *   id) and a decoy for each bound (the cursor's own row, the same time with
 *   a larger id, a later time with a smaller id), the order and its id
 *   tie-break, and the limit with more rows than it;
 * - `isMemberInMarkets`: the member (another member in the market) and the
 *   market (the member outside it), with each arm of the home-market fold (a
 *   member with no market, and one stored null);
 * - `findMemberId`: the member;
 * - `linkMember`: the chat, the channel (an unlinked in-app chat) and the
 *   missing link (a linked chat), with a link both never stored and null;
 * - `openMemberThread` and `findMemberThread`: each column of the key (another
 *   member's in-app chat; a LINE chat under this member's id);
 * - `findNewestLineChat`: the member (another member's LINE chat), the channel
 *   (the member's Messenger and in-app chats) and the link (an unlinked LINE
 *   chat and one linked as text), the newest-first order against ids that rise
 *   the other way, and its id tie-break;
 * - `closeThread`: the chat and the status (a chat closed already);
 * - `insertClosedLine`: each column of the key (the same id under another
 *   channel; another id under this channel);
 * - `markStaffRead`, `setMuteUntil`: the chat;
 * - `setBlock`: the chat and the channel;
 * - `clearBlock`: the chat and the block, with no block both never stored and
 *   null;
 * - `setTeamFlag`: the chat, the flag (another flag set) and each value it
 *   matches, never stored, null and `false` among them;
 * - `threadExists`: the chat.
 */
export interface SupportInboxThreadContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): SupportInboxThreadPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Writes one chat exactly as given, outside the port. */
  storeThread(row: StoredThreadFixture): Promise<void>;
  /** Writes one message exactly as given, outside the port. */
  storeMessage(row: StoredMessageFixture): Promise<void>;
  /** Writes one member exactly as given, outside the port. */
  storeMember(row: StoredMemberFixture): Promise<void>;
  /**
   * Every chat, read outside the port, in order of id: ids as hex, text
   * stored where an id belongs as `{ text }`, a field never stored absent,
   * and without the store's own fields (a version, the creation and update
   * times).
   */
  storedThreads(): Promise<Row[]>;
  /**
   * Every message, read as `storedThreads` reads chats, without the store's
   * own fields but with `createdAt`, which a message's order reads.
   */
  storedMessages(): Promise<Row[]>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): SupportInboxThreadPort;
  /**
   * Runs `run` while the store refuses, with its own code 121 and not a
   * duplicate key, every write of a message whose kind is `system`, before
   * the unique key is checked, as MongoDB does. The store takes writes again
   * afterwards.
   */
  refusingSystemLines<T>(run: () => Promise<T>): Promise<T>;
}

/** An id path's stored value: an id, as hex, or text stored where an id belongs. */
export type StoredId = string | { text: string };

/** A chat as stored; `undefined` leaves a field out of the stored row. */
export type StoredThreadFixture = {
  _id: string;
  channel: string;
  channel_user_id: string;
  gogocash_user_id?: StoredId | null;
  linked_how?: string | null;
  status?: string;
  last_inbound_at?: Date;
  last_message_at?: Date | null;
  staff_last_read_at?: Date | null;
  staff_marked_unread?: boolean | null;
  staff_following?: boolean | null;
  staff_alerts_muted?: boolean | null;
  support_block?: {
    reason: string;
    at: Date;
    by_admin_id: string;
    by_label: string;
  } | null;
  support_blocked_until?: Date | null;
  closed_at?: Date | null;
  closed_by_admin_id?: string | null;
  resolved_via?: string | null;
  retain_until?: Date | null;
  messaging_window_ends_at?: Date | null;
};

/** A message as stored; `undefined` leaves a field out of the stored row. */
export type StoredMessageFixture = {
  _id: string;
  /** The chat, as hex. */
  thread_id: string;
  channel: string;
  provider_message_id: string;
  direction?: string;
  body?: string;
  createdAt?: Date;
  sent_by_admin_id?: string | null;
  kind?: string | null;
  system_code?: string | null;
  system_vars?: Record<string, unknown> | null;
  topic?: string | null;
  context?: {
    type: string;
    /** As hex. */
    ref_id: string;
    snapshot?: Record<string, unknown> | null;
  } | null;
  outcome?: string | null;
  attachment_ids?: string[] | null;
  sender_display_name?: string | null;
  delivery_kind?: string | null;
  delivery_state?: string | null;
};

/** A member as stored; `undefined` leaves a field out. */
export type StoredMemberFixture = {
  _id: string;
  market?: string | null;
  username?: string;
};

type Row = Record<string, unknown>;

const ID = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const MEMBER = (n: number) => ID('64e0', n);
const THREAD = (n: number) => ID('64e1', n);
const MESSAGE = (n: number) => ID('64e2', n);

const MINUTE_MS = 60 * 1000;
const NOW = new Date('2026-11-15T05:00:00.000Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE_MS);
const RETAIN = at(60 * 24 * 730);

/** Words a member wrote: they must never reach a log. */
const MEMBER_WORDS = 'contract words about order 4417 and a late cashback';
const BLOCK_REASON = 'contract reason: the member sent abuse twice';

/** The fields of a message a stored row holds in full. */
const FULL_MESSAGE_KEYS = [
  '_id',
  'direction',
  'body',
  'createdAt',
  'sent_by_admin_id',
  'kind',
  'system_code',
  'system_vars',
  'topic',
  'context',
  'outcome',
  'attachment_ids',
  'sender_display_name',
  'delivery_kind',
  'delivery_state',
];

function thread(
  id: string,
  over: Partial<StoredThreadFixture> = {},
): StoredThreadFixture {
  return {
    _id: id,
    channel: 'line_oa',
    channel_user_id: `U-contract-${id.slice(-4)}`,
    status: 'open',
    last_inbound_at: at(-60),
    ...over,
  };
}

function inApp(
  id: string,
  member: string,
  over: Partial<StoredThreadFixture> = {},
): StoredThreadFixture {
  return thread(id, {
    channel: 'in_app',
    channel_user_id: member,
    gogocash_user_id: member,
    linked_how: 'app_session',
    ...over,
  });
}

function message(
  id: string,
  threadId: string,
  over: Partial<StoredMessageFixture> = {},
): StoredMessageFixture {
  return {
    _id: id,
    thread_id: threadId,
    channel: 'in_app',
    provider_message_id: `contract-${id}`,
    direction: 'inbound',
    body: MEMBER_WORDS,
    ...over,
  };
}

/** A message with every field the staff view reads. */
function fullMessage(
  id: string,
  threadId: string,
  over: Partial<StoredMessageFixture> = {},
): StoredMessageFixture {
  return message(id, threadId, {
    direction: 'outbound',
    body: 'contract staff answer',
    createdAt: at(-10),
    sent_by_admin_id: 'contract-admin',
    kind: 'text',
    system_code: null,
    system_vars: null,
    topic: null,
    context: null,
    outcome: null,
    attachment_ids: ['contract-attachment-1'],
    sender_display_name: 'Contract Desk',
    delivery_kind: 'in_app',
    delivery_state: 'sent',
    ...over,
  });
}

/** The stored row with this id, which must be there. */
function rowOf(rows: Row[], id: string): Row {
  const row = rows.find((item) => item._id === id);
  expect(row).toBeDefined();
  return row!;
}

/** A row without the keys named: what a write must not have changed. */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

const ids = (rows: ReadonlyArray<{ _id: string }>) =>
  rows.map((row) => row._id);

/** Two at once, in this many fresh rounds: a write that loses a race must lose it every way. */
const ROUNDS = 12;

export function describeSupportInboxThreadPortContract(
  name: string,
  harness: () => SupportInboxThreadContractHarness,
): void {
  describe(`SupportInboxThreadPort contract: ${name}`, () => {
    let h: SupportInboxThreadContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('listDeliveredMessages', () => {
      it('answers only the delivered messages of the chat, oldest first, against ids that rise the other way', async () => {
        await h.storeMessage(
          message(MESSAGE(1), THREAD(1), { createdAt: at(-90) }),
        );
        await h.storeMessage(
          fullMessage(MESSAGE(10), THREAD(2), { createdAt: at(-10) }),
        );
        await h.storeMessage(
          message(MESSAGE(11), THREAD(2), { createdAt: at(-20) }),
        );
        await h.storeMessage(
          message(MESSAGE(12), THREAD(2), {
            createdAt: at(-30),
            delivery_state: 'pending',
          }),
        );
        await h.storeMessage(
          message(MESSAGE(13), THREAD(2), {
            createdAt: at(-40),
            delivery_state: 'failed',
          }),
        );
        await h.storeMessage(
          message(MESSAGE(14), THREAD(2), {
            createdAt: at(-50),
            delivery_state: 'sent',
          }),
        );

        const found = await h.port().listDeliveredMessages(THREAD(2));

        expect(ids(found)).toEqual([MESSAGE(14), MESSAGE(11), MESSAGE(10)]);
      });

      it('answers each message with exactly the fields it stores: one stored in full, one with only its own fields, nulls kept null, and a context with no snapshot', async () => {
        await h.storeMessage(
          fullMessage(MESSAGE(20), THREAD(2), {
            createdAt: at(-30),
            kind: 'context',
            system_code: 'contract-code',
            system_vars: { resolved_via: 'staff', count: 2 },
            context: {
              type: 'missing_order',
              ref_id: MESSAGE(99),
              snapshot: { shop_name: 'Contract Shop', amount_minor: 1250 },
            },
            outcome: 'helped',
            topic: 'coupon',
          }),
        );
        await h.storeMessage(
          message(MESSAGE(21), THREAD(2), { createdAt: at(-20) }),
        );
        await h.storeMessage(
          message(MESSAGE(22), THREAD(2), {
            createdAt: at(-10),
            sent_by_admin_id: null,
            kind: null,
            context: null,
            attachment_ids: null,
            delivery_state: null,
          }),
        );
        await h.storeMessage(
          message(MESSAGE(23), THREAD(2), {
            createdAt: at(-5),
            kind: 'context',
            context: { type: 'withdrawal', ref_id: MESSAGE(97) },
          }),
        );

        const [full, plain, nulls, noSnapshot] = await h
          .port()
          .listDeliveredMessages(THREAD(2));

        expectExactPortRow(full, FULL_MESSAGE_KEYS);
        expect(full).toStrictEqual({
          _id: MESSAGE(20),
          direction: 'outbound',
          body: 'contract staff answer',
          createdAt: at(-30),
          sent_by_admin_id: 'contract-admin',
          kind: 'context',
          system_code: 'contract-code',
          system_vars: { resolved_via: 'staff', count: 2 },
          topic: 'coupon',
          context: {
            type: 'missing_order',
            ref_id: MESSAGE(99),
            snapshot: { shop_name: 'Contract Shop', amount_minor: 1250 },
          },
          outcome: 'helped',
          attachment_ids: ['contract-attachment-1'],
          sender_display_name: 'Contract Desk',
          delivery_kind: 'in_app',
          delivery_state: 'sent',
        });
        expectExactPortRow(plain, ['_id', 'direction', 'body', 'createdAt']);
        expect(plain).toStrictEqual({
          _id: MESSAGE(21),
          direction: 'inbound',
          body: MEMBER_WORDS,
          createdAt: at(-20),
        });
        expect(nulls).toStrictEqual({
          _id: MESSAGE(22),
          direction: 'inbound',
          body: MEMBER_WORDS,
          createdAt: at(-10),
          sent_by_admin_id: null,
          kind: null,
          context: null,
          attachment_ids: null,
          delivery_state: null,
        });
        // A context stored with no snapshot keeps none, not an undefined one.
        expect(noSnapshot).toStrictEqual({
          _id: MESSAGE(23),
          direction: 'inbound',
          body: MEMBER_WORDS,
          createdAt: at(-5),
          kind: 'context',
          context: { type: 'withdrawal', ref_id: MESSAGE(97) },
        });
      });

      it('answers a message with no time before every other', async () => {
        await h.storeMessage(
          message(MESSAGE(30), THREAD(2), { createdAt: at(-40) }),
        );
        await h.storeMessage(message(MESSAGE(31), THREAD(2)));

        const found = await h.port().listDeliveredMessages(THREAD(2));

        expect(ids(found)).toEqual([MESSAGE(31), MESSAGE(30)]);
        expect(found[0]).not.toHaveProperty('createdAt');
      });

      it('answers nothing for a chat with no message, and for a chat that is not there', async () => {
        await h.storeThread(thread(THREAD(2)));
        await h.storeMessage(
          message(MESSAGE(1), THREAD(1), { createdAt: at(-5) }),
        );

        await expect(
          h.port().listDeliveredMessages(THREAD(2)),
        ).resolves.toEqual([]);
        await expect(
          h.port().listDeliveredMessages(THREAD(3)),
        ).resolves.toEqual([]);
      });

      it('writes nothing', async () => {
        await h.storeMessage(
          message(MESSAGE(1), THREAD(1), { createdAt: at(-5) }),
        );
        const before = await h.storedMessages();

        await h.port().listDeliveredMessages(THREAD(1));

        expect(await h.storedMessages()).toEqual(before);
      });
    });

    describe('listMessagePage', () => {
      it('answers the newest messages of the chat, newest first, whatever their delivery state, at most the limit', async () => {
        await h.storeMessage(
          message(MESSAGE(1), THREAD(1), { createdAt: at(-5) }),
        );
        await h.storeMessage(
          message(MESSAGE(30), THREAD(2), { createdAt: at(-40) }),
        );
        await h.storeMessage(
          message(MESSAGE(31), THREAD(2), {
            createdAt: at(-30),
            delivery_state: 'failed',
          }),
        );
        await h.storeMessage(
          message(MESSAGE(32), THREAD(2), {
            createdAt: at(-20),
            delivery_state: 'pending',
          }),
        );
        await h.storeMessage(
          fullMessage(MESSAGE(33), THREAD(2), { createdAt: at(-10) }),
        );

        const page = await h
          .port()
          .listMessagePage({ threadId: THREAD(2), limit: 3 });

        expect(ids(page)).toEqual([MESSAGE(33), MESSAGE(32), MESSAGE(31)]);
        expectExactPortRow(page[0], FULL_MESSAGE_KEYS);
      });

      it('breaks a tie on time with the larger id first, and answers a message with only its own fields', async () => {
        await h.storeMessage(
          message(MESSAGE(40), THREAD(2), { createdAt: at(-10) }),
        );
        await h.storeMessage(
          message(MESSAGE(42), THREAD(2), { createdAt: at(-10) }),
        );
        await h.storeMessage(
          message(MESSAGE(41), THREAD(2), { createdAt: at(-10) }),
        );

        const page = await h
          .port()
          .listMessagePage({ threadId: THREAD(2), limit: 10 });

        expect(ids(page)).toEqual([MESSAGE(42), MESSAGE(41), MESSAGE(40)]);
        // A read that is not lean would add the schema's defaults here.
        expectExactPortRow(page[0], ['_id', 'direction', 'body', 'createdAt']);
      });

      it('after a cursor, answers only messages sorted after it: an earlier time, or the same time with a smaller id', async () => {
        // The cursor names message 52 at -20. Each arm has a row only it
        // matches (55: earlier with a larger id; 51: the same time with a
        // smaller id), and each bound has a decoy (52 itself, 54 at the same
        // time with a larger id, 48 later with a smaller id).
        await h.storeMessage(
          message(MESSAGE(48), THREAD(2), { createdAt: at(-10) }),
        );
        await h.storeMessage(
          message(MESSAGE(50), THREAD(2), { createdAt: at(-30) }),
        );
        await h.storeMessage(
          message(MESSAGE(51), THREAD(2), { createdAt: at(-20) }),
        );
        await h.storeMessage(
          message(MESSAGE(52), THREAD(2), { createdAt: at(-20) }),
        );
        await h.storeMessage(
          message(MESSAGE(54), THREAD(2), { createdAt: at(-20) }),
        );
        await h.storeMessage(
          message(MESSAGE(55), THREAD(2), { createdAt: at(-30) }),
        );
        await h.storeMessage(
          message(MESSAGE(49), THREAD(1), { createdAt: at(-25) }),
        );

        const page = await h.port().listMessagePage({
          threadId: THREAD(2),
          before: { at: at(-20), id: MESSAGE(52) },
          limit: 10,
        });

        expect(ids(page)).toEqual([MESSAGE(51), MESSAGE(55), MESSAGE(50)]);
      });

      it('sorts a message with no time after every other, and never answers it after a cursor', async () => {
        await h.storeMessage(message(MESSAGE(60), THREAD(2)));
        await h.storeMessage(
          message(MESSAGE(61), THREAD(2), { createdAt: at(-10) }),
        );

        const first = await h
          .port()
          .listMessagePage({ threadId: THREAD(2), limit: 10 });
        const after = await h.port().listMessagePage({
          threadId: THREAD(2),
          before: { at: at(-10), id: MESSAGE(61) },
          limit: 10,
        });

        expect(ids(first)).toEqual([MESSAGE(61), MESSAGE(60)]);
        expect(after).toEqual([]);
      });

      it('answers nothing for a chat that is not there', async () => {
        await h.storeMessage(
          message(MESSAGE(1), THREAD(1), { createdAt: at(-5) }),
        );

        await expect(
          h.port().listMessagePage({ threadId: THREAD(2), limit: 5 }),
        ).resolves.toEqual([]);
      });
    });

    describe('isMemberInMarkets', () => {
      beforeEach(async () => {
        await h.storeMember({ _id: MEMBER(1), market: 'TH' });
        await h.storeMember({ _id: MEMBER(2), market: 'VN' });
        await h.storeMember({ _id: MEMBER(3) });
        await h.storeMember({ _id: MEMBER(4), market: null });
        await h.storeMember({ _id: MEMBER(5), market: 'MY' });
      });

      it('answers whether the member is in the markets, and never takes another member in them for it', async () => {
        const port = h.port();

        await expect(
          port.isMemberInMarkets({ memberId: MEMBER(1), countrySet: ['TH'] }),
        ).resolves.toBe(true);
        await expect(
          port.isMemberInMarkets({ memberId: MEMBER(5), countrySet: ['TH'] }),
        ).resolves.toBe(false);
        await expect(
          port.isMemberInMarkets({ memberId: MEMBER(1), countrySet: ['VN'] }),
        ).resolves.toBe(false);
        await expect(
          port.isMemberInMarkets({
            memberId: MEMBER(2),
            countrySet: ['VN', 'MY'],
          }),
        ).resolves.toBe(true);
      });

      it('takes a member with no market, and one stored null, for the home market', async () => {
        const port = h.port();

        for (const memberId of [MEMBER(3), MEMBER(4)]) {
          await expect(
            port.isMemberInMarkets({ memberId, countrySet: ['TH'] }),
          ).resolves.toBe(true);
          await expect(
            port.isMemberInMarkets({ memberId, countrySet: ['VN', 'TH'] }),
          ).resolves.toBe(true);
          await expect(
            port.isMemberInMarkets({ memberId, countrySet: ['VN'] }),
          ).resolves.toBe(false);
        }
      });

      it('answers false for an empty set of markets, and for a member who is not there', async () => {
        const port = h.port();

        await expect(
          port.isMemberInMarkets({ memberId: MEMBER(1), countrySet: [] }),
        ).resolves.toBe(false);
        await expect(
          port.isMemberInMarkets({ memberId: MEMBER(9), countrySet: ['TH'] }),
        ).resolves.toBe(false);
      });

      it('asks only that the member exists for every market', async () => {
        const port = h.port();

        await expect(
          port.isMemberInMarkets({ memberId: MEMBER(5), countrySet: 'all' }),
        ).resolves.toBe(true);
        await expect(
          port.isMemberInMarkets({ memberId: MEMBER(9), countrySet: 'all' }),
        ).resolves.toBe(false);
      });

      it('reads a link stored as the id in text, in capitals too, as the id, and refuses text that is no id', async () => {
        const port = h.port();

        await expect(
          port.isMemberInMarkets({
            memberId: MEMBER(1).toUpperCase(),
            countrySet: ['TH'],
          }),
        ).resolves.toBe(true);
        await expect(
          port.isMemberInMarkets({
            memberId: 'contract-legacy-link',
            countrySet: ['TH'],
          }),
        ).rejects.toThrow();
      });
    });

    describe('findMemberId', () => {
      it('answers the member id as hex in lower case, and nobody else for a member who is not there', async () => {
        await h.storeMember({ _id: MEMBER(1), market: 'TH' });
        await h.storeMember({ _id: MEMBER(3), market: 'TH' });

        await expect(h.port().findMemberId(MEMBER(3))).resolves.toBe(MEMBER(3));
        await expect(
          h.port().findMemberId(MEMBER(3).toUpperCase()),
        ).resolves.toBe(MEMBER(3));
        await expect(h.port().findMemberId(MEMBER(2))).resolves.toBeNull();
      });
    });

    describe('linkMember', () => {
      it('links an unlinked chat to the member, stored as an id, and changes nothing else', async () => {
        await h.storeThread(thread(THREAD(1)));
        await h.storeThread(thread(THREAD(2), { gogocash_user_id: null }));
        const before = await h.storedThreads();

        await expect(
          h.port().linkMember({ threadId: THREAD(2), memberId: MEMBER(7) }),
        ).resolves.toBe(true);

        const after = await h.storedThreads();
        expect(rowOf(after, THREAD(2))).toEqual({
          ...rowOf(before, THREAD(2)),
          gogocash_user_id: MEMBER(7),
          linked_how: 'admin',
        });
        expect(rowOf(after, THREAD(1))).toEqual(rowOf(before, THREAD(1)));
      });

      it('links a chat whose link was never stored', async () => {
        await h.storeThread(thread(THREAD(2)));

        await expect(
          h.port().linkMember({ threadId: THREAD(2), memberId: MEMBER(7) }),
        ).resolves.toBe(true);

        expect(rowOf(await h.storedThreads(), THREAD(2))).toMatchObject({
          gogocash_user_id: MEMBER(7),
          linked_how: 'admin',
        });
      });

      it('refuses an in-app chat, a chat linked already (by id or by text) and a chat that is not there, and writes nothing', async () => {
        await h.storeThread(
          thread(THREAD(1), {
            channel: 'in_app',
            channel_user_id: MEMBER(1),
            gogocash_user_id: null,
          }),
        );
        await h.storeThread(thread(THREAD(2), { gogocash_user_id: MEMBER(2) }));
        await h.storeThread(
          thread(THREAD(3), { gogocash_user_id: { text: MEMBER(3) } }),
        );
        const before = await h.storedThreads();
        const port = h.port();

        for (const threadId of [THREAD(1), THREAD(2), THREAD(3), THREAD(4)]) {
          await expect(
            port.linkMember({ threadId, memberId: MEMBER(7) }),
          ).resolves.toBe(false);
        }
        expect(await h.storedThreads()).toEqual(before);
      });

      it('lets one of two links at once win, and stores the winner', async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          await h.reset();
          await h.storeThread(thread(THREAD(1)));
          await h.storeThread(thread(THREAD(2)));
          const port = h.port();

          const answers = await Promise.all([
            port.linkMember({ threadId: THREAD(2), memberId: MEMBER(7) }),
            port.linkMember({ threadId: THREAD(2), memberId: MEMBER(8) }),
          ]);

          expect(answers.filter(Boolean)).toHaveLength(1);
          const winner = answers[0] ? MEMBER(7) : MEMBER(8);
          const rows = await h.storedThreads();
          expect(rowOf(rows, THREAD(2)).gogocash_user_id).toBe(winner);
          expect(rowOf(rows, THREAD(1))).not.toHaveProperty('gogocash_user_id');
        }
      });
    });

    describe('openMemberThread', () => {
      const open = (memberId: string) =>
        h.port().openMemberThread({ memberId, now: NOW, retainUntil: RETAIN });

      it('makes the member chat when there is none, and leaves another member chat and a LINE chat under the same id alone', async () => {
        await h.storeThread(inApp(THREAD(1), MEMBER(1)));
        await h.storeThread(thread(THREAD(2), { channel_user_id: MEMBER(5) }));
        const before = await h.storedThreads();

        const opened = await open(MEMBER(5));

        expect(opened).not.toBe('duplicate');
        expect(opened).not.toBeNull();
        const made = opened as { _id: string; gogocash_user_id: unknown };
        expectExactPortRow(made, ['_id', 'gogocash_user_id']);
        expect(made.gogocash_user_id).toBe(MEMBER(5));
        const after = await h.storedThreads();
        expect(after).toHaveLength(3);
        // A store may give the new row its schema's other defaults too (on
        // MongoDB, Mongoose's defaults on insert); the recordings pin those.
        expect(rowOf(after, made._id)).toMatchObject({
          _id: made._id,
          channel: 'in_app',
          channel_user_id: MEMBER(5),
          gogocash_user_id: MEMBER(5),
          linked_how: 'app_session',
          status: 'self_serve',
          last_inbound_at: NOW,
          messaging_window_ends_at: null,
          last_message_at: NOW,
          retain_until: RETAIN,
        });
        expect(rowOf(after, THREAD(1))).toEqual(rowOf(before, THREAD(1)));
        expect(rowOf(after, THREAD(2))).toEqual(rowOf(before, THREAD(2)));
      });

      it('answers the member chat that is there, moving only its retention when later', async () => {
        await h.storeThread(inApp(THREAD(1), MEMBER(1)));
        await h.storeThread(
          inApp(THREAD(2), MEMBER(5), {
            status: 'waiting_customer',
            last_message_at: at(-30),
            retain_until: at(60),
          }),
        );
        const before = await h.storedThreads();

        await expect(open(MEMBER(5))).resolves.toStrictEqual({
          _id: THREAD(2),
          gogocash_user_id: MEMBER(5),
        });

        const after = await h.storedThreads();
        expect(rowOf(after, THREAD(2))).toEqual({
          ...rowOf(before, THREAD(2)),
          retain_until: RETAIN,
        });
        expect(rowOf(after, THREAD(1))).toEqual(rowOf(before, THREAD(1)));
      });

      it('keeps a later retention, and gives one to a chat with none, stored null or never stored', async () => {
        await h.storeThread(
          inApp(THREAD(1), MEMBER(1), { retain_until: at(60 * 24 * 900) }),
        );
        await h.storeThread(
          inApp(THREAD(2), MEMBER(2), { retain_until: null }),
        );
        await h.storeThread(inApp(THREAD(3), MEMBER(3)));

        await open(MEMBER(1));
        await open(MEMBER(2));
        await open(MEMBER(3));

        const rows = await h.storedThreads();
        expect(rowOf(rows, THREAD(1)).retain_until).toEqual(at(60 * 24 * 900));
        expect(rowOf(rows, THREAD(2)).retain_until).toEqual(RETAIN);
        expect(rowOf(rows, THREAD(3)).retain_until).toEqual(RETAIN);
      });

      it('answers the link the chat stores: another member as hex, text as the text, none as null', async () => {
        await h.storeThread(
          inApp(THREAD(1), MEMBER(1), { gogocash_user_id: MEMBER(9) }),
        );
        await h.storeThread(
          inApp(THREAD(2), MEMBER(2), {
            gogocash_user_id: { text: MEMBER(2) },
          }),
        );
        await h.storeThread(
          inApp(THREAD(3), MEMBER(3), { gogocash_user_id: null }),
        );

        await expect(open(MEMBER(1))).resolves.toStrictEqual({
          _id: THREAD(1),
          gogocash_user_id: MEMBER(9),
        });
        await expect(open(MEMBER(2))).resolves.toStrictEqual({
          _id: THREAD(2),
          gogocash_user_id: MEMBER(2),
        });
        await expect(open(MEMBER(3))).resolves.toStrictEqual({
          _id: THREAD(3),
          gogocash_user_id: null,
        });
        // The text stays text: the write moved only the retention.
        expect(
          rowOf(await h.storedThreads(), THREAD(2)).gogocash_user_id,
        ).toEqual({ text: MEMBER(2) });
      });

      it('keeps the member id as given in the key, capitals included, and links the id', async () => {
        const opened = (await open(MEMBER(5).toUpperCase())) as {
          _id: string;
          gogocash_user_id: string | null;
        };

        expect(opened.gogocash_user_id).toBe(MEMBER(5));
        expect(rowOf(await h.storedThreads(), opened._id)).toMatchObject({
          channel_user_id: MEMBER(5).toUpperCase(),
          gogocash_user_id: MEMBER(5),
        });
      });

      it('makes one chat for two opens at once, and answers it, or a duplicate, to both', async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          await h.reset();
          await h.storeThread(inApp(THREAD(1), MEMBER(1)));

          const answers = await Promise.all([open(MEMBER(5)), open(MEMBER(5))]);

          const rows = (await h.storedThreads()).filter(
            (row) => row.channel_user_id === MEMBER(5),
          );
          expect(rows).toHaveLength(1);
          for (const answer of answers) {
            if (answer !== 'duplicate') {
              expect(answer).toStrictEqual({
                _id: rows[0]!._id,
                gogocash_user_id: MEMBER(5),
              });
            }
          }
          expect(
            answers.filter((answer) => answer !== 'duplicate').length,
          ).toBeGreaterThan(0);
        }
      });
    });

    describe('findMemberThread', () => {
      it('answers the member in-app chat, never a LINE chat under the same id or another member chat', async () => {
        await h.storeThread(thread(THREAD(1), { channel_user_id: MEMBER(5) }));
        await h.storeThread(inApp(THREAD(2), MEMBER(1)));
        await h.storeThread(inApp(THREAD(3), MEMBER(5)));

        const found = await h.port().findMemberThread(MEMBER(5));

        expectExactPortRow(found, ['_id', 'gogocash_user_id']);
        expect(found).toStrictEqual({
          _id: THREAD(3),
          gogocash_user_id: MEMBER(5),
        });
      });

      it('answers null when the member has no in-app chat, and writes nothing', async () => {
        await h.storeThread(thread(THREAD(1), { channel_user_id: MEMBER(5) }));
        const before = await h.storedThreads();

        await expect(h.port().findMemberThread(MEMBER(5))).resolves.toBeNull();
        expect(await h.storedThreads()).toEqual(before);
      });

      it('answers a link stored as text as the text, and a null link as null', async () => {
        await h.storeThread(
          inApp(THREAD(1), MEMBER(1), {
            gogocash_user_id: { text: MEMBER(1) },
          }),
        );
        await h.storeThread(
          inApp(THREAD(2), MEMBER(2), { gogocash_user_id: null }),
        );

        await expect(
          h.port().findMemberThread(MEMBER(1)),
        ).resolves.toStrictEqual({
          _id: THREAD(1),
          gogocash_user_id: MEMBER(1),
        });
        await expect(
          h.port().findMemberThread(MEMBER(2)),
        ).resolves.toStrictEqual({ _id: THREAD(2), gogocash_user_id: null });
      });
    });

    describe('findNewestLineChat', () => {
      it('answers the member newest LINE chat, never another member chat, another channel or an unlinked chat', async () => {
        await h.storeThread(
          thread(THREAD(1), {
            gogocash_user_id: MEMBER(1),
            channel_user_id: 'U-other-member',
            last_inbound_at: at(-1),
          }),
        );
        await h.storeThread(
          thread(THREAD(2), {
            channel: 'messenger',
            gogocash_user_id: MEMBER(5),
            channel_user_id: 'PSID-contract-5',
            last_inbound_at: at(-1),
          }),
        );
        await h.storeThread(inApp(THREAD(3), MEMBER(5)));
        await h.storeThread(
          thread(THREAD(4), {
            gogocash_user_id: null,
            channel_user_id: 'U-unlinked',
            last_inbound_at: at(-1),
          }),
        );
        await h.storeThread(
          thread(THREAD(5), {
            gogocash_user_id: { text: MEMBER(5) },
            channel_user_id: 'U-text-link',
            last_inbound_at: at(-1),
          }),
        );
        await h.storeThread(
          thread(THREAD(6), {
            gogocash_user_id: MEMBER(5),
            channel_user_id: 'U-wanted',
            last_inbound_at: at(-30),
          }),
        );
        const before = await h.storedThreads();

        const found = await h.port().findNewestLineChat(MEMBER(5));

        expectExactPortRow(found, ['_id', 'channel_user_id']);
        expect(found).toStrictEqual({
          _id: THREAD(6),
          channel_user_id: 'U-wanted',
        });
        expect(await h.storedThreads()).toEqual(before);
      });

      it('answers the chat with the latest inbound time, whatever the order of ids, and the larger id on a tie', async () => {
        await h.storeThread(
          thread(THREAD(1), {
            gogocash_user_id: MEMBER(5),
            channel_user_id: 'U-newest',
            last_inbound_at: at(-10),
          }),
        );
        await h.storeThread(
          thread(THREAD(2), {
            gogocash_user_id: MEMBER(5),
            channel_user_id: 'U-older',
            last_inbound_at: at(-90),
          }),
        );
        await h.storeThread(
          thread(THREAD(3), {
            gogocash_user_id: MEMBER(5),
            channel_user_id: 'U-oldest',
            last_inbound_at: at(-600),
          }),
        );
        await expect(
          h.port().findNewestLineChat(MEMBER(5)),
        ).resolves.toStrictEqual({
          _id: THREAD(1),
          channel_user_id: 'U-newest',
        });

        await h.storeThread(
          thread(THREAD(4), {
            gogocash_user_id: MEMBER(5),
            channel_user_id: 'U-tie',
            last_inbound_at: at(-10),
          }),
        );
        await expect(
          h.port().findNewestLineChat(MEMBER(5)),
        ).resolves.toStrictEqual({ _id: THREAD(4), channel_user_id: 'U-tie' });
      });

      it('answers null when the member has no LINE chat', async () => {
        await h.storeThread(inApp(THREAD(1), MEMBER(5)));
        await expect(
          h.port().findNewestLineChat(MEMBER(5)),
        ).resolves.toBeNull();
      });
    });

    describe('closeThread', () => {
      const close = (threadId: string, stampLastMessage: boolean) =>
        h.port().closeThread({
          threadId,
          actorId: 'contract-closing-admin',
          now: NOW,
          retainUntil: RETAIN,
          stampLastMessage,
        });

      it('closes an open chat, moves its retention and its last message time, and leaves another open chat alone', async () => {
        await h.storeThread(thread(THREAD(1), { status: 'open' }));
        await h.storeThread(
          thread(THREAD(2), {
            status: 'waiting_customer',
            last_message_at: at(-30),
            retain_until: at(60),
          }),
        );
        const before = await h.storedThreads();

        await expect(close(THREAD(2), true)).resolves.toBe(true);

        const after = await h.storedThreads();
        expect(rowOf(after, THREAD(2))).toEqual({
          ...rowOf(before, THREAD(2)),
          status: 'closed',
          closed_at: NOW,
          closed_by_admin_id: 'contract-closing-admin',
          resolved_via: 'staff',
          last_message_at: NOW,
          retain_until: RETAIN,
        });
        expect(rowOf(after, THREAD(1))).toEqual(rowOf(before, THREAD(1)));
      });

      it('leaves the last message time alone unless asked, and keeps later times', async () => {
        await h.storeThread(
          thread(THREAD(1), {
            last_message_at: at(-30),
            retain_until: at(60 * 24 * 900),
          }),
        );
        await h.storeThread(
          thread(THREAD(2), { last_message_at: at(30), retain_until: null }),
        );

        await close(THREAD(1), false);
        await close(THREAD(2), true);

        const rows = await h.storedThreads();
        expect(rowOf(rows, THREAD(1))).toMatchObject({
          status: 'closed',
          last_message_at: at(-30),
          retain_until: at(60 * 24 * 900),
        });
        expect(rowOf(rows, THREAD(2))).toMatchObject({
          status: 'closed',
          last_message_at: at(30),
          retain_until: RETAIN,
        });
      });

      it('gives a chat with no last message time and no retention both', async () => {
        await h.storeThread(thread(THREAD(1)));

        await close(THREAD(1), true);

        expect(rowOf(await h.storedThreads(), THREAD(1))).toMatchObject({
          last_message_at: NOW,
          retain_until: RETAIN,
        });
      });

      it('answers false and writes nothing for a chat closed already, or one that is not there', async () => {
        await h.storeThread(
          thread(THREAD(1), {
            status: 'closed',
            closed_at: at(-100),
            closed_by_admin_id: 'contract-first-admin',
            resolved_via: 'self_serve',
          }),
        );
        const before = await h.storedThreads();

        await expect(close(THREAD(1), true)).resolves.toBe(false);
        await expect(close(THREAD(2), true)).resolves.toBe(false);
        expect(await h.storedThreads()).toEqual(before);
      });

      it('closes once for two closes at once', async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          await h.reset();
          await h.storeThread(thread(THREAD(1)));
          await h.storeThread(thread(THREAD(2)));

          const answers = await Promise.all([
            close(THREAD(2), false),
            close(THREAD(2), false),
          ]);

          expect(answers.filter(Boolean)).toHaveLength(1);
          const rows = await h.storedThreads();
          expect(rowOf(rows, THREAD(2)).status).toBe('closed');
          expect(rowOf(rows, THREAD(1)).status).toBe('open');
        }
      });
    });

    describe('insertClosedLine', () => {
      const line = (threadId: string, providerMessageId: string) => ({
        threadId,
        providerMessageId,
        body: 'This conversation was closed.',
        systemCode: 'closed',
        systemVars: { resolved_via: 'staff' },
      });

      it('stores the line in the chat with exactly its fields, the chat stored as an id', async () => {
        await expect(
          h.port().insertClosedLine(line(THREAD(2), 'sys:closed:contract:1')),
        ).resolves.toBe('inserted');

        const [stored] = await h.storedMessages();
        expect(stored!.createdAt).toBeInstanceOf(Date);
        // A store may give the line its schema's other defaults too (on
        // MongoDB, the message schema's nulls); the recordings pin those.
        expect(without(stored!, '_id', 'createdAt')).toMatchObject({
          thread_id: THREAD(2),
          channel: 'in_app',
          provider_message_id: 'sys:closed:contract:1',
          direction: 'outbound',
          body: 'This conversation was closed.',
          sent_by_admin_id: null,
          kind: 'system',
          system_code: 'closed',
          system_vars: { resolved_via: 'staff' },
          delivery_kind: 'in_app',
        });
      });

      it('answers duplicate and writes nothing when the in-app key is held', async () => {
        await h.storeMessage(
          message(MESSAGE(1), THREAD(2), {
            provider_message_id: 'sys:closed:contract:1',
            createdAt: at(-5),
          }),
        );
        const before = await h.storedMessages();

        await expect(
          h.port().insertClosedLine(line(THREAD(2), 'sys:closed:contract:1')),
        ).resolves.toBe('duplicate');
        expect(await h.storedMessages()).toEqual(before);
      });

      it('stores the line when only the same id under another channel, or another id, is held', async () => {
        await h.storeMessage(
          message(MESSAGE(1), THREAD(2), {
            channel: 'line_oa',
            provider_message_id: 'sys:closed:contract:1',
            createdAt: at(-5),
          }),
        );
        await h.storeMessage(
          message(MESSAGE(2), THREAD(2), {
            provider_message_id: 'sys:closed:contract:2',
            createdAt: at(-5),
          }),
        );

        await expect(
          h.port().insertClosedLine(line(THREAD(2), 'sys:closed:contract:1')),
        ).resolves.toBe('inserted');
        expect(await h.storedMessages()).toHaveLength(3);
      });

      it('throws a refusal that is no duplicate, even while the key is held, and stores nothing', async () => {
        await h.storeMessage(
          message(MESSAGE(1), THREAD(2), {
            provider_message_id: 'sys:closed:contract:1',
            createdAt: at(-5),
          }),
        );
        const before = await h.storedMessages();

        await h.refusingSystemLines(async () => {
          await expect(
            h.port().insertClosedLine(line(THREAD(2), 'sys:closed:contract:1')),
          ).rejects.toBeDefined();
          await expect(
            h.port().insertClosedLine(line(THREAD(2), 'sys:closed:contract:2')),
          ).rejects.toBeDefined();
        });
        expect(await h.storedMessages()).toEqual(before);
      });
    });

    describe('markStaffRead', () => {
      it('moves the read time, clears mark as unread, and leaves another chat alone', async () => {
        await h.storeThread(
          thread(THREAD(1), {
            staff_last_read_at: at(-60),
            staff_marked_unread: true,
          }),
        );
        await h.storeThread(
          thread(THREAD(2), {
            staff_last_read_at: at(-60),
            staff_marked_unread: true,
          }),
        );
        const before = await h.storedThreads();

        await h.port().markStaffRead({ threadId: THREAD(2), at: NOW });

        const after = await h.storedThreads();
        expect(rowOf(after, THREAD(2))).toEqual({
          ...rowOf(before, THREAD(2)),
          staff_last_read_at: NOW,
          staff_marked_unread: false,
        });
        expect(rowOf(after, THREAD(1))).toEqual(rowOf(before, THREAD(1)));
      });

      it('keeps a later read time but still clears mark as unread, and gives a time to a chat with none', async () => {
        await h.storeThread(
          thread(THREAD(1), {
            staff_last_read_at: at(30),
            staff_marked_unread: true,
          }),
        );
        await h.storeThread(thread(THREAD(2), { staff_last_read_at: null }));
        await h.storeThread(thread(THREAD(3)));

        for (const threadId of [THREAD(1), THREAD(2), THREAD(3)]) {
          await h.port().markStaffRead({ threadId, at: NOW });
        }

        const rows = await h.storedThreads();
        expect(rowOf(rows, THREAD(1))).toMatchObject({
          staff_last_read_at: at(30),
          staff_marked_unread: false,
        });
        expect(rowOf(rows, THREAD(2))).toMatchObject({
          staff_last_read_at: NOW,
          staff_marked_unread: false,
        });
        expect(rowOf(rows, THREAD(3))).toMatchObject({
          staff_last_read_at: NOW,
          staff_marked_unread: false,
        });
      });

      it('writes nothing for a chat that is not there', async () => {
        await h.storeThread(thread(THREAD(1)));
        const before = await h.storedThreads();

        await expect(
          h.port().markStaffRead({ threadId: THREAD(2), at: NOW }),
        ).resolves.toBeUndefined();
        expect(await h.storedThreads()).toEqual(before);
      });
    });

    describe('setBlock', () => {
      const block = {
        reason: BLOCK_REASON,
        at: NOW,
        byAdminId: 'contract-blocking-admin',
        byLabel: 'contract-blocker@example.invalid',
      };

      it('blocks an in-app chat, in place of a block it had, and leaves another in-app chat alone', async () => {
        await h.storeThread(inApp(THREAD(1), MEMBER(1)));
        await h.storeThread(
          inApp(THREAD(2), MEMBER(2), {
            support_block: {
              reason: 'contract earlier reason',
              at: at(-60),
              by_admin_id: 'contract-earlier-admin',
              by_label: 'contract-earlier@example.invalid',
            },
          }),
        );
        const before = await h.storedThreads();

        await expect(
          h.port().setBlock({ threadId: THREAD(2), block }),
        ).resolves.toBe(true);

        const after = await h.storedThreads();
        expect(rowOf(after, THREAD(2))).toEqual({
          ...rowOf(before, THREAD(2)),
          support_block: {
            reason: BLOCK_REASON,
            at: NOW,
            by_admin_id: 'contract-blocking-admin',
            by_label: 'contract-blocker@example.invalid',
          },
        });
        expect(rowOf(after, THREAD(1))).toEqual(rowOf(before, THREAD(1)));
      });

      it('answers false and writes nothing for a LINE chat, or a chat that is not there', async () => {
        await h.storeThread(thread(THREAD(1)));
        const before = await h.storedThreads();

        await expect(
          h.port().setBlock({ threadId: THREAD(1), block }),
        ).resolves.toBe(false);
        await expect(
          h.port().setBlock({ threadId: THREAD(2), block }),
        ).resolves.toBe(false);
        expect(await h.storedThreads()).toEqual(before);
      });
    });

    describe('clearBlock', () => {
      const blocked = {
        reason: 'contract reason',
        at: at(-60),
        by_admin_id: 'contract-admin',
        by_label: 'contract@example.invalid',
      };

      it('lifts a block and leaves another blocked chat alone', async () => {
        await h.storeThread(
          inApp(THREAD(1), MEMBER(1), { support_block: blocked }),
        );
        await h.storeThread(
          inApp(THREAD(2), MEMBER(2), { support_block: blocked }),
        );
        const before = await h.storedThreads();

        await expect(h.port().clearBlock(THREAD(2))).resolves.toBe(true);

        const after = await h.storedThreads();
        expect(rowOf(after, THREAD(2))).toEqual({
          ...rowOf(before, THREAD(2)),
          support_block: null,
        });
        expect(rowOf(after, THREAD(1))).toEqual(rowOf(before, THREAD(1)));
      });

      it('answers false and writes nothing for a chat with no block, stored null or never stored, or one that is not there', async () => {
        await h.storeThread(
          inApp(THREAD(1), MEMBER(1), { support_block: null }),
        );
        await h.storeThread(inApp(THREAD(2), MEMBER(2)));
        const before = await h.storedThreads();

        for (const threadId of [THREAD(1), THREAD(2), THREAD(3)]) {
          await expect(h.port().clearBlock(threadId)).resolves.toBe(false);
        }
        expect(await h.storedThreads()).toEqual(before);
      });

      it('lifts once for two lifts at once', async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          await h.reset();
          await h.storeThread(
            inApp(THREAD(2), MEMBER(2), { support_block: blocked }),
          );

          const answers = await Promise.all([
            h.port().clearBlock(THREAD(2)),
            h.port().clearBlock(THREAD(2)),
          ]);

          expect(answers.filter(Boolean)).toHaveLength(1);
          expect(
            rowOf(await h.storedThreads(), THREAD(2)).support_block,
          ).toBeNull();
        }
      });
    });

    describe('setTeamFlag', () => {
      const FLAGS: SupportInboxTeamFlag[] = [
        'staff_marked_unread',
        'staff_following',
        'staff_alerts_muted',
      ];
      const OTHER: Record<SupportInboxTeamFlag, SupportInboxTeamFlag> = {
        staff_marked_unread: 'staff_following',
        staff_following: 'staff_alerts_muted',
        staff_alerts_muted: 'staff_marked_unread',
      };

      it.each(FLAGS)(
        'sets %s on a chat where it is never stored, null or false, and leaves another chat and the other flags alone',
        async (flag) => {
          await h.storeThread(thread(THREAD(1)));
          await h.storeThread(thread(THREAD(2)));
          await h.storeThread(thread(THREAD(3), { [flag]: null }));
          await h.storeThread(
            thread(THREAD(4), { [flag]: false, [OTHER[flag]]: true }),
          );
          const before = await h.storedThreads();
          const port = h.port();

          for (const threadId of [THREAD(2), THREAD(3), THREAD(4)]) {
            await expect(
              port.setTeamFlag({ threadId, flag, value: true }),
            ).resolves.toBe(true);
          }

          const after = await h.storedThreads();
          for (const threadId of [THREAD(2), THREAD(3), THREAD(4)]) {
            expect(rowOf(after, threadId)).toEqual({
              ...rowOf(before, threadId),
              [flag]: true,
            });
          }
          expect(rowOf(after, THREAD(1))).toEqual(rowOf(before, THREAD(1)));
        },
      );

      it.each(FLAGS)(
        'answers false and writes nothing when %s is set already, or the chat is not there',
        async (flag) => {
          await h.storeThread(thread(THREAD(1), { [flag]: true }));
          const before = await h.storedThreads();
          const port = h.port();

          await expect(
            port.setTeamFlag({ threadId: THREAD(1), flag, value: true }),
          ).resolves.toBe(false);
          await expect(
            port.setTeamFlag({ threadId: THREAD(2), flag, value: true }),
          ).resolves.toBe(false);
          expect(await h.storedThreads()).toEqual(before);
        },
      );

      it.each(FLAGS)(
        'clears %s only where it is set, and answers false where it is never stored, null or false',
        async (flag) => {
          await h.storeThread(thread(THREAD(1), { [flag]: true }));
          await h.storeThread(thread(THREAD(2), { [flag]: true }));
          await h.storeThread(thread(THREAD(3)));
          await h.storeThread(thread(THREAD(4), { [flag]: null }));
          await h.storeThread(
            thread(THREAD(5), { [flag]: false, [OTHER[flag]]: true }),
          );
          const before = await h.storedThreads();
          const port = h.port();

          await expect(
            port.setTeamFlag({ threadId: THREAD(2), flag, value: false }),
          ).resolves.toBe(true);
          for (const threadId of [THREAD(3), THREAD(4), THREAD(5)]) {
            await expect(
              port.setTeamFlag({ threadId, flag, value: false }),
            ).resolves.toBe(false);
          }

          const after = await h.storedThreads();
          expect(rowOf(after, THREAD(2))).toEqual({
            ...rowOf(before, THREAD(2)),
            [flag]: false,
          });
          for (const threadId of [THREAD(1), THREAD(3), THREAD(4), THREAD(5)]) {
            expect(rowOf(after, threadId)).toEqual(rowOf(before, threadId));
          }
        },
      );

      it('changes a flag once for two equal writes at once', async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          await h.reset();
          await h.storeThread(thread(THREAD(2)));

          const answers = await Promise.all([
            h.port().setTeamFlag({
              threadId: THREAD(2),
              flag: 'staff_following',
              value: true,
            }),
            h.port().setTeamFlag({
              threadId: THREAD(2),
              flag: 'staff_following',
              value: true,
            }),
          ]);

          expect(answers.filter(Boolean)).toHaveLength(1);
          expect(
            rowOf(await h.storedThreads(), THREAD(2)).staff_following,
          ).toBe(true);
        }
      });
    });

    describe('threadExists', () => {
      it('answers whether the chat is there, and never takes another chat for it', async () => {
        await h.storeThread(thread(THREAD(1)));
        await h.storeThread(thread(THREAD(3)));

        await expect(h.port().threadExists(THREAD(3))).resolves.toBe(true);
        await expect(h.port().threadExists(THREAD(2))).resolves.toBe(false);
      });
    });

    describe('setMuteUntil', () => {
      it('stores the mute end, or null, whatever it held, and leaves another chat alone', async () => {
        await h.storeThread(
          inApp(THREAD(1), MEMBER(1), { support_blocked_until: at(60) }),
        );
        await h.storeThread(
          inApp(THREAD(2), MEMBER(2), { support_blocked_until: at(60 * 48) }),
        );
        await h.storeThread(inApp(THREAD(3), MEMBER(3)));
        const before = await h.storedThreads();
        const port = h.port();

        await port.setMuteUntil({ threadId: THREAD(2), until: at(60) });
        await port.setMuteUntil({ threadId: THREAD(3), until: at(120) });

        let after = await h.storedThreads();
        expect(rowOf(after, THREAD(2))).toEqual({
          ...rowOf(before, THREAD(2)),
          support_blocked_until: at(60),
        });
        expect(rowOf(after, THREAD(3))).toEqual({
          ...rowOf(before, THREAD(3)),
          support_blocked_until: at(120),
        });
        expect(rowOf(after, THREAD(1))).toEqual(rowOf(before, THREAD(1)));

        await port.setMuteUntil({ threadId: THREAD(2), until: null });
        after = await h.storedThreads();
        expect(rowOf(after, THREAD(2)).support_blocked_until).toBeNull();
      });

      it('writes nothing for a chat that is not there', async () => {
        await h.storeThread(inApp(THREAD(1), MEMBER(1)));
        const before = await h.storedThreads();

        await expect(
          h.port().setMuteUntil({ threadId: THREAD(2), until: at(60) }),
        ).resolves.toBeUndefined();
        expect(await h.storedThreads()).toEqual(before);
      });
    });

    describe('a store failure', () => {
      it('rejects every method, and none answers false, null, nothing or a duplicate in its place', async () => {
        const port = h.brokenPort();
        const calls: Array<[string, () => Promise<unknown>]> = [
          [
            'listDeliveredMessages',
            () => port.listDeliveredMessages(THREAD(1)),
          ],
          [
            'listMessagePage',
            () => port.listMessagePage({ threadId: THREAD(1), limit: 3 }),
          ],
          [
            'isMemberInMarkets',
            () =>
              port.isMemberInMarkets({
                memberId: MEMBER(1),
                countrySet: ['TH'],
              }),
          ],
          ['findMemberId', () => port.findMemberId(MEMBER(1))],
          [
            'linkMember',
            () => port.linkMember({ threadId: THREAD(1), memberId: MEMBER(1) }),
          ],
          [
            'openMemberThread',
            () =>
              port.openMemberThread({
                memberId: MEMBER(1),
                now: NOW,
                retainUntil: RETAIN,
              }),
          ],
          ['findMemberThread', () => port.findMemberThread(MEMBER(1))],
          ['findNewestLineChat', () => port.findNewestLineChat(MEMBER(1))],
          [
            'closeThread',
            () =>
              port.closeThread({
                threadId: THREAD(1),
                actorId: 'contract-admin',
                now: NOW,
                retainUntil: RETAIN,
                stampLastMessage: true,
              }),
          ],
          [
            'insertClosedLine',
            () =>
              port.insertClosedLine({
                threadId: THREAD(1),
                providerMessageId: 'sys:closed:contract:9',
                body: 'closed',
                systemCode: 'closed',
                systemVars: {},
              }),
          ],
          [
            'markStaffRead',
            () => port.markStaffRead({ threadId: THREAD(1), at: NOW }),
          ],
          [
            'setBlock',
            () =>
              port.setBlock({
                threadId: THREAD(1),
                block: {
                  reason: 'r',
                  at: NOW,
                  byAdminId: 'a',
                  byLabel: 'l',
                },
              }),
          ],
          ['clearBlock', () => port.clearBlock(THREAD(1))],
          [
            'setTeamFlag',
            () =>
              port.setTeamFlag({
                threadId: THREAD(1),
                flag: 'staff_following',
                value: true,
              }),
          ],
          ['threadExists', () => port.threadExists(THREAD(1))],
          [
            'setMuteUntil',
            () => port.setMuteUntil({ threadId: THREAD(1), until: NOW }),
          ],
        ];

        for (const [method, call] of calls) {
          await expect(
            call().then(
              (answer) => ({ method, answered: answer }),
              () => ({ method, rejected: true }),
            ),
          ).resolves.toEqual({ method, rejected: true });
        }
      });
    });

    describe('logs', () => {
      it('logs nothing, on any level or stream, while reading and writing rows that hold member words', async () => {
        await h.storeMember({
          _id: MEMBER(1),
          market: 'TH',
          username: 'contract-member-name',
        });
        await h.storeThread(inApp(THREAD(1), MEMBER(1)));
        await h.storeMessage(
          fullMessage(MESSAGE(1), THREAD(1), { body: MEMBER_WORDS }),
        );
        const port = h.port();
        const capture = captureEveryLog();
        try {
          await port.listDeliveredMessages(THREAD(1));
          await port.listMessagePage({ threadId: THREAD(1), limit: 5 });
          await port.isMemberInMarkets({
            memberId: MEMBER(1),
            countrySet: ['TH'],
          });
          await port.findMemberId(MEMBER(1));
          await port.linkMember({ threadId: THREAD(1), memberId: MEMBER(1) });
          await port.openMemberThread({
            memberId: MEMBER(1),
            now: NOW,
            retainUntil: RETAIN,
          });
          await port.findMemberThread(MEMBER(1));
          await port.findNewestLineChat(MEMBER(1));
          await port.setBlock({
            threadId: THREAD(1),
            block: {
              reason: BLOCK_REASON,
              at: NOW,
              byAdminId: 'contract-admin',
              byLabel: 'contract@example.invalid',
            },
          });
          await port.clearBlock(THREAD(1));
          await port.setTeamFlag({
            threadId: THREAD(1),
            flag: 'staff_following',
            value: true,
          });
          await port.markStaffRead({ threadId: THREAD(1), at: NOW });
          await port.setMuteUntil({ threadId: THREAD(1), until: at(60) });
          await port.threadExists(THREAD(1));
          await port.closeThread({
            threadId: THREAD(1),
            actorId: 'contract-admin',
            now: NOW,
            retainUntil: RETAIN,
            stampLastMessage: true,
          });
          await port.insertClosedLine({
            threadId: THREAD(1),
            providerMessageId: 'sys:closed:contract:1',
            body: MEMBER_WORDS,
            systemCode: 'closed',
            systemVars: { resolved_via: 'staff' },
          });
          await port.insertClosedLine({
            threadId: THREAD(1),
            providerMessageId: 'sys:closed:contract:1',
            body: MEMBER_WORDS,
            systemCode: 'closed',
            systemVars: { resolved_via: 'staff' },
          });
        } finally {
          capture.restore();
        }

        expect(capture.calls).toEqual([]);
        expect(capture.writes).toEqual([]);
        expect(capture.dump()).not.toContain(MEMBER_WORDS);
        expect(capture.dump()).not.toContain(BLOCK_REASON);
      });
    });
  });
}
