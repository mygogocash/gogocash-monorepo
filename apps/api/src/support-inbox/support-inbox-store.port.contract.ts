import { Types } from 'mongoose';

import type {
  SupportInboxStorePort,
  SupportInboxStoredChat,
} from './support-inbox-store.port';

/**
 * The store-neutral contract of `SupportInboxStorePort` (#6468 Part 9b).
 * Every adapter runs it: the MongoDB one on a real replica set
 * (`support-inbox-store.port.contract.mongo.spec.ts`) and over the in-memory
 * stand-in in CI (`support-inbox-store.port.contract.fake.spec.ts`).
 *
 * Rows are stored as they are given (a field a row lacks is not stored), in
 * the order given, and a decoy for each condition of a filter is stored
 * BEFORE the row the call wants, so a store that dropped the condition
 * would answer or write the decoy. Stored rows are compared whole, without
 * `createdAt`, `updatedAt` and `__v`, which only some stores write. Every
 * answer that crosses the port is compared whole, with its types.
 */

type Row = Record<string, unknown>;

export interface SupportInboxStoreContractHarness {
  store(): SupportInboxStorePort;
  /** A store whose every read and write fails. */
  failing(): SupportInboxStorePort;
  reset(): Promise<void>;
  seed(rows: { threads?: Row[]; messages?: Row[] }): Promise<void>;
  /** The stored chats, in `_id` order. */
  threads(): Promise<Row[]>;
  /** The stored messages, in `_id` order. */
  messages(): Promise<Row[]>;
  /** Deletes one chat, as a write from elsewhere would. */
  removeThread(id: string): Promise<void>;
}

const NOW = new Date('2026-11-15T05:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const at = (offset: number) => new Date(NOW.getTime() + offset);
const RETAIN = new Date('2028-11-14T05:00:00.000Z');
const LATER = new Date('2030-01-01T00:00:00.000Z');

const MEMBER = '64a1000000000000000000a1';
const OTHER = '64a1000000000000000000b2';
const hex = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const chat = (n: number) => hex('64c0', n);
const msg = (n: number) => hex('64d0', n);
const oid = (value: string) => new Types.ObjectId(value);

function without(row: Row, ...keys: string[]): Row {
  const out = { ...row };
  for (const key of keys) delete out[key];
  return out;
}

function thread(n: number, fields: Row = {}): Row {
  return {
    _id: oid(chat(n)),
    channel: 'messenger',
    channel_user_id: `PSID-made-up-${n}`,
    gogocash_user_id: null,
    linked_how: null,
    status: 'open',
    last_inbound_at: at(-2 * HOUR),
    messaging_window_ends_at: at(22 * HOUR),
    last_message_at: at(-2 * HOUR),
    retain_until: RETAIN,
    ...fields,
  };
}

function message(n: number, threadN: number, fields: Row = {}): Row {
  return {
    _id: oid(msg(n)),
    thread_id: oid(chat(threadN)),
    channel: 'messenger',
    provider_message_id: `made-up-mid-${n}`,
    direction: 'inbound',
    body: `made up message ${n}`,
    sent_by_admin_id: null,
    kind: 'text',
    createdAt: at(-2 * HOUR),
    ...fields,
  };
}

/** A stored row without the fields only some stores write. */
function unstamped(row: Row): Row {
  return without(row, 'createdAt', 'updatedAt', '__v');
}

/** The schema's defaults for the fields a stored chat may lack. */
const CHAT_DEFAULTS = {
  gogocash_user_id: null,
  linked_how: null,
  status: 'open',
  messaging_window_ends_at: null,
  last_message_at: null,
  member_last_read_at: null,
  member_last_read_id: null,
  staff_last_read_at: null,
  last_member_push_at: null,
  last_auto_ack_at: null,
  closed_at: null,
  closed_by_admin_id: null,
  resolved_via: null,
  csat: null,
  support_blocked_until: null,
  support_block: null,
  staff_marked_unread: null,
  staff_following: null,
  staff_alerts_muted: null,
  retain_until: null,
  assigned_admin_id: null,
};

/** The message defaults a new message stores. */
const MESSAGE_DEFAULTS = {
  system_code: null,
  system_vars: null,
  topic: null,
  context: null,
  outcome: null,
  sender_display_name: null,
  delivery_kind: null,
};

function readChat(
  n: number,
  fields: Partial<SupportInboxStoredChat>,
): SupportInboxStoredChat {
  return {
    _id: chat(n),
    channel: 'messenger',
    channel_user_id: `PSID-made-up-${n}`,
    link: null,
    linked_how: null,
    status: 'open',
    last_inbound_at: at(-2 * HOUR),
    messaging_window_ends_at: at(22 * HOUR),
    last_message_at: at(-2 * HOUR),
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
    ...fields,
  };
}

/** The member's chats and their decoys, decoys first (export and erasure). */
function memberWorld(): { threads: Row[]; messages: Row[] } {
  return {
    threads: [
      thread(1, { channel: 'line_oa', gogocash_user_id: oid(OTHER) }),
      thread(2, {
        channel: 'in_app',
        channel_user_id: OTHER,
        gogocash_user_id: oid(OTHER),
      }),
      thread(3, { channel: 'line_oa', channel_user_id: MEMBER }),
      without(thread(8, { channel_user_id: MEMBER }), 'channel'),
      thread(4, { gogocash_user_id: MEMBER }),
      {
        _id: oid(chat(7)),
        channel: 'messenger',
        channel_user_id: 'PSID-made-up-7',
        gogocash_user_id: oid(MEMBER),
        last_inbound_at: at(-6 * HOUR),
      },
      thread(6, {
        channel: 'line_oa',
        gogocash_user_id: oid(MEMBER),
        status: 'closed',
        createdAt: at(-72 * HOUR),
        closed_at: at(-HOUR),
        resolved_via: 'staff',
        csat: { score: 'helpful', reason: null, at: at(-HOUR) },
        support_blocked_until: at(HOUR),
        support_block: {
          reason: 'made up block',
          at: at(-HOUR),
          by_admin_id: 'admin-made-up',
          by_label: 'made-up label',
        },
      }),
      thread(5, { channel: 'in_app', channel_user_id: MEMBER }),
    ],
    messages: [
      message(1, 1),
      message(2, 2, {
        channel: 'in_app',
        provider_message_id: `in_app:${OTHER}:2`,
      }),
      message(3, 3, {
        channel: 'line_oa',
        provider_message_id: `in_app:${MEMBER}:3`,
      }),
      message(4, 4),
      message(5, 99, {
        channel: 'in_app',
        provider_message_id: `x-in_app:${MEMBER}:5`,
      }),
      without(
        message(7, 99, { provider_message_id: `in_app:${MEMBER}:7` }),
        'channel',
      ),
      message(6, 99, {
        channel: 'in_app',
        provider_message_id: `in_app:${MEMBER}:6`,
      }),
      without(message(20, 6, { channel: 'line_oa' }), 'kind'),
      message(12, 5, {
        channel: 'in_app',
        direction: 'outbound',
        delivery_state: 'pending',
        createdAt: at(-5 * HOUR),
      }),
      message(11, 5, {
        channel: 'in_app',
        direction: 'outbound',
        createdAt: at(-5 * HOUR),
      }),
      message(14, 7, {
        direction: 'outbound',
        attachment_ids: ['made-up-a', 'made-up-b'],
        context: { type: 'missing_order', ref_id: oid(msg(90)) },
        outcome: 'helped',
        topic: 'missing_cashback',
        createdAt: at(-HOUR),
      }),
      without(message(15, 6, { channel: 'line_oa' }), 'createdAt'),
    ],
  };
}

const MEMBER_MESSAGE_IDS = [11, 12, 14, 15, 20].map(msg);
const DECOY_MESSAGE_IDS = [1, 2, 3, 4, 5, 7].map(msg);

export function describeSupportInboxStorePortContract(
  storeName: string,
  harness: () => SupportInboxStoreContractHarness,
): void {
  describe(`SupportInboxStorePort contract (${storeName})`, () => {
    let h: SupportInboxStoreContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('findChat', () => {
      it('answers null for a chat that is not there, with another chat stored', async () => {
        await h.seed({ threads: [thread(1)] });
        await expect(h.store().findChat(chat(2))).resolves.toBeNull();
      });

      it('answers the chat with its stored values, not the chat stored before it', async () => {
        await h.seed({
          threads: [
            thread(1, { status: 'waiting_customer' }),
            thread(2, {
              channel: 'line_oa',
              gogocash_user_id: oid(MEMBER),
              linked_how: 'admin',
              status: 'closed',
              closed_at: at(-HOUR),
              resolved_via: 'staff',
              member_last_read_at: at(-3 * HOUR),
              staff_last_read_at: at(-4 * HOUR),
              csat: { score: 'helpful', reason: 'made_up', at: at(-HOUR) },
              support_blocked_until: at(HOUR),
              support_block: {
                reason: 'made up block',
                at: at(-HOUR),
                by_admin_id: 'admin-made-up',
                by_label: 'made-up label',
              },
              staff_marked_unread: true,
              staff_following: false,
              staff_alerts_muted: true,
            }),
          ],
        });
        await expect(h.store().findChat(chat(2))).resolves.toStrictEqual(
          readChat(2, {
            channel: 'line_oa',
            link: { id: MEMBER },
            linked_how: 'admin',
            status: 'closed',
            closed_at: at(-HOUR),
            resolved_via: 'staff',
            member_last_read_at: at(-3 * HOUR),
            staff_last_read_at: at(-4 * HOUR),
            csat: { score: 'helpful', reason: 'made_up', at: at(-HOUR) },
            support_blocked_until: at(HOUR),
            support_block: {
              reason: 'made up block',
              at: at(-HOUR),
              by_admin_id: 'admin-made-up',
              by_label: 'made-up label',
            },
            staff_marked_unread: true,
            staff_following: false,
            staff_alerts_muted: true,
          }),
        );
      });

      it('fills in the schema defaults for a legacy chat that stores only its key and inbound time', async () => {
        await h.seed({
          threads: [
            {
              _id: oid(chat(3)),
              channel: 'messenger',
              channel_user_id: 'PSID-made-up-3',
              last_inbound_at: at(-HOUR),
            },
          ],
        });
        await expect(h.store().findChat(chat(3))).resolves.toStrictEqual(
          readChat(3, {
            last_inbound_at: at(-HOUR),
            messaging_window_ends_at: null,
            last_message_at: null,
          }),
        );
      });

      it('reads a time stored as text as a time, and a csat without a reason as a null reason', async () => {
        await h.seed({
          threads: [
            thread(4, {
              last_inbound_at: '2026-11-15T02:00:00.000Z',
              csat: { score: 'not_helpful', at: at(-HOUR) },
            }),
          ],
        });
        const read = await h.store().findChat(chat(4));
        expect(read?.last_inbound_at).toStrictEqual(
          new Date('2026-11-15T02:00:00.000Z'),
        );
        expect(read?.csat).toStrictEqual({
          score: 'not_helpful',
          reason: null,
          at: at(-HOUR),
        });
      });

      it('answers a link stored as an id as an id, as text as text, and empty text or none as no link', async () => {
        await h.seed({
          threads: [
            thread(5, { gogocash_user_id: oid(MEMBER) }),
            thread(6, { gogocash_user_id: MEMBER.toUpperCase() }),
            thread(7, { gogocash_user_id: '' }),
            without(thread(9), 'gogocash_user_id'),
          ],
        });
        const store = h.store();
        expect((await store.findChat(chat(5)))?.link).toStrictEqual({
          id: MEMBER,
        });
        expect((await store.findChat(chat(6)))?.link).toStrictEqual({
          text: MEMBER.toUpperCase(),
        });
        expect((await store.findChat(chat(7)))?.link).toBeNull();
        expect((await store.findChat(chat(9)))?.link).toBeNull();
      });
    });

    describe('findChatByKey', () => {
      it('finds the chat of that channel and channel user id, not one of another channel, with no channel, or of another user', async () => {
        await h.seed({
          threads: [
            thread(1, { channel: 'line_oa', channel_user_id: 'PSID-key' }),
            without(thread(2, { channel_user_id: 'PSID-key' }), 'channel'),
            thread(3, { channel_user_id: 'PSID-other' }),
            thread(4, { channel_user_id: 'PSID-key' }),
          ],
        });
        await expect(
          h.store().findChatByKey('messenger', 'PSID-key'),
        ).resolves.toStrictEqual({ id: chat(4), channel: 'messenger' });
      });

      it('answers null when only decoys are stored', async () => {
        await h.seed({
          threads: [
            thread(1, { channel: 'line_oa', channel_user_id: 'PSID-key' }),
            without(thread(2, { channel_user_id: 'PSID-key' }), 'channel'),
          ],
        });
        await expect(
          h.store().findChatByKey('messenger', 'PSID-key'),
        ).resolves.toBeNull();
      });
    });

    describe('gatherMemberChats', () => {
      it('answers the member chats of each branch alone, none of the decoys, as stored with no id', async () => {
        await h.seed(memberWorld());
        const { chats } = await h.store().gatherMemberChats(MEMBER);
        const byStatus = [...chats].sort((a, b) =>
          String(a.channel).localeCompare(String(b.channel)),
        );
        expect(byStatus).toStrictEqual([
          {
            channel: 'in_app',
            status: 'open',
            createdAt: undefined,
            last_inbound_at: at(-2 * HOUR),
            last_message_at: at(-2 * HOUR),
            closed_at: undefined,
            resolved_via: undefined,
            csat: undefined,
            support_blocked_until: undefined,
            support_block: undefined,
          },
          {
            channel: 'line_oa',
            status: 'closed',
            createdAt: at(-72 * HOUR),
            last_inbound_at: at(-2 * HOUR),
            last_message_at: at(-2 * HOUR),
            closed_at: at(-HOUR),
            resolved_via: 'staff',
            csat: { score: 'helpful', reason: null, at: at(-HOUR) },
            support_blocked_until: at(HOUR),
            support_block: { reason: 'made up block', at: at(-HOUR) },
          },
          {
            channel: 'messenger',
            status: undefined,
            createdAt: undefined,
            last_inbound_at: at(-6 * HOUR),
            last_message_at: undefined,
            closed_at: undefined,
            resolved_via: undefined,
            csat: undefined,
            support_blocked_until: undefined,
            support_block: undefined,
          },
        ]);
      });

      it('answers the messages of those chats oldest first, then by id, one with no time first', async () => {
        await h.seed(memberWorld());
        const { messages } = await h.store().gatherMemberChats(MEMBER);
        expect(messages).toStrictEqual([
          {
            channel: 'line_oa',
            direction: 'inbound',
            kind: 'text',
            body: 'made up message 15',
            topic: undefined,
            context_type: null,
            outcome: undefined,
            attachment_count: undefined,
            delivery_state: undefined,
            createdAt: undefined,
          },
          {
            channel: 'in_app',
            direction: 'outbound',
            kind: 'text',
            body: 'made up message 11',
            topic: undefined,
            context_type: null,
            outcome: undefined,
            attachment_count: undefined,
            delivery_state: undefined,
            createdAt: at(-5 * HOUR),
          },
          {
            channel: 'in_app',
            direction: 'outbound',
            kind: 'text',
            body: 'made up message 12',
            topic: undefined,
            context_type: null,
            outcome: undefined,
            attachment_count: undefined,
            delivery_state: 'pending',
            createdAt: at(-5 * HOUR),
          },
          {
            channel: 'line_oa',
            direction: 'inbound',
            kind: undefined,
            body: 'made up message 20',
            topic: undefined,
            context_type: null,
            outcome: undefined,
            attachment_count: undefined,
            delivery_state: undefined,
            createdAt: at(-2 * HOUR),
          },
          {
            channel: 'messenger',
            direction: 'outbound',
            kind: 'text',
            body: 'made up message 14',
            topic: 'missing_cashback',
            context_type: 'missing_order',
            outcome: 'helped',
            attachment_count: 2,
            delivery_state: undefined,
            createdAt: at(-HOUR),
          },
        ]);
      });

      it('answers no chat and no message for a member with no chat', async () => {
        await h.seed(memberWorld());
        await expect(
          h.store().gatherMemberChats('64a1000000000000000000c3'),
        ).resolves.toStrictEqual({ chats: [], messages: [] });
      });
    });

    describe('eraseMemberChats', () => {
      it('deletes the member chats, their messages and the in-app messages keyed for the member, and nothing else', async () => {
        const world = memberWorld();
        await h.seed(world);
        await expect(h.store().eraseMemberChats(MEMBER)).resolves.toStrictEqual(
          { chatsDeleted: 3, messagesDeleted: 6 },
        );
        const chats = (await h.threads()).map((row) => String(row._id));
        expect(chats).toStrictEqual([1, 2, 3, 4, 8].map(chat).sort());
        const left = (await h.messages()).map((row) => String(row._id));
        expect(left).toStrictEqual([...DECOY_MESSAGE_IDS].sort());
        for (const id of [...MEMBER_MESSAGE_IDS, msg(6)]) {
          expect(left).not.toContain(id);
        }
      });

      it('deletes only the keyed in-app messages when the member has no chat', async () => {
        await h.seed({
          threads: [thread(1, { gogocash_user_id: oid(OTHER) })],
          messages: [
            message(2, 99, {
              channel: 'line_oa',
              provider_message_id: `in_app:${MEMBER}:2`,
            }),
            message(1, 99, {
              channel: 'in_app',
              provider_message_id: `in_app:${MEMBER}:1`,
            }),
          ],
        });
        await expect(h.store().eraseMemberChats(MEMBER)).resolves.toStrictEqual(
          { chatsDeleted: 0, messagesDeleted: 1 },
        );
        expect((await h.messages()).map((row) => String(row._id))).toEqual([
          msg(2),
        ]);
        expect(await h.threads()).toHaveLength(1);
      });

      it('deletes nothing and answers zero for a member with nothing stored', async () => {
        await h.seed(memberWorld());
        await expect(
          h.store().eraseMemberChats('64a1000000000000000000c3'),
        ).resolves.toStrictEqual({ chatsDeleted: 0, messagesDeleted: 0 });
        expect(await h.threads()).toHaveLength(8);
        expect(await h.messages()).toHaveLength(12);
      });
    });

    describe('storeInbound', () => {
      const inbound = (fields: Partial<Row> = {}) => ({
        channel: 'messenger' as const,
        channelUserId: 'PSID-made-up-41',
        providerMessageId: 'made-up-mid-new',
        body: 'made up inbound',
        inboundAt: at(-60 * 1000),
        messagingWindowEndsAt: at(23 * HOUR),
        retainUntil: LATER,
        ...fields,
      });

      it('makes the chat of a new sender, stores the message, and answers the chat unlinked', async () => {
        await h.seed({
          threads: [
            without(
              thread(39, { channel_user_id: 'PSID-made-up-41' }),
              'channel',
            ),
            thread(40, {
              channel: 'line_oa',
              channel_user_id: 'PSID-made-up-41',
            }),
            thread(42),
          ],
          messages: [
            without(
              message(39, 39, { provider_message_id: 'made-up-mid-new' }),
              'channel',
            ),
            message(40, 40, {
              channel: 'line_oa',
              provider_message_id: 'made-up-mid-new',
            }),
          ],
        });
        const stored = await h.store().storeInbound(inbound());
        expect(stored?.chat).toStrictEqual({
          channel: 'messenger',
          channelUserId: 'PSID-made-up-41',
          linked: false,
        });
        const made = (await h.threads()).filter(
          (row) => !String(row._id).startsWith('64c0'),
        );
        expect(made).toHaveLength(1);
        const { _id: madeId, ...madeRow } = unstamped(made[0]);
        expect(madeRow).toStrictEqual({
          ...CHAT_DEFAULTS,
          channel: 'messenger',
          channel_user_id: 'PSID-made-up-41',
          status: 'open',
          last_inbound_at: at(-60 * 1000),
          messaging_window_ends_at: at(23 * HOUR),
          last_message_at: at(-60 * 1000),
          retain_until: LATER,
        });
        const added = (await h.messages()).filter(
          (row) => !String(row._id).startsWith('64d0'),
        );
        expect(added).toHaveLength(1);
        const { _id: addedId, ...addedRow } = unstamped(added[0]);
        expect((addedId as { _bsontype?: string })._bsontype).toBe('ObjectId');
        expect(addedRow).toStrictEqual({
          ...MESSAGE_DEFAULTS,
          thread_id: madeId,
          channel: 'messenger',
          provider_message_id: 'made-up-mid-new',
          direction: 'inbound',
          body: 'made up inbound',
          sent_by_admin_id: null,
          kind: 'text',
        });
        expect(
          (await h.threads()).filter((row) =>
            String(row._id).startsWith('64c0'),
          ),
        ).toHaveLength(3);
      });

      it('answers null and writes nothing when a message of that channel and id is stored', async () => {
        await h.seed({
          threads: [thread(41, { channel_user_id: 'PSID-made-up-41' })],
          messages: [
            message(41, 41, { provider_message_id: 'made-up-mid-new' }),
          ],
        });
        const before = {
          threads: await h.threads(),
          messages: await h.messages(),
        };
        await expect(h.store().storeInbound(inbound())).resolves.toBeNull();
        expect(await h.threads()).toStrictEqual(before.threads);
        expect(await h.messages()).toStrictEqual(before.messages);
      });

      it('opens a chat that is there with this inbound, keeps later times and its link, and answers it linked', async () => {
        await h.seed({
          threads: [
            thread(43, {
              channel: 'line_oa',
              channel_user_id: 'PSID-made-up-41',
            }),
            thread(41, {
              channel_user_id: 'PSID-made-up-41',
              gogocash_user_id: oid(MEMBER),
              linked_how: 'admin',
              status: 'waiting_customer',
              last_inbound_at: at(-48 * HOUR),
              messaging_window_ends_at: at(-24 * HOUR),
              last_message_at: at(-30 * 1000),
              retain_until: new Date('2031-01-01T00:00:00.000Z'),
            }),
          ],
        });
        const stored = await h.store().storeInbound(inbound());
        expect(stored?.chat).toStrictEqual({
          channel: 'messenger',
          channelUserId: 'PSID-made-up-41',
          linked: true,
        });
        const rows = await h.threads();
        expect(
          unstamped(rows.find((row) => String(row._id) === chat(41))!),
        ).toStrictEqual(
          thread(41, {
            channel_user_id: 'PSID-made-up-41',
            gogocash_user_id: oid(MEMBER),
            linked_how: 'admin',
            status: 'open',
            last_inbound_at: at(-60 * 1000),
            messaging_window_ends_at: at(23 * HOUR),
            last_message_at: at(-30 * 1000),
            retain_until: new Date('2031-01-01T00:00:00.000Z'),
          }),
        );
        expect(
          unstamped(rows.find((row) => String(row._id) === chat(43))!),
        ).toStrictEqual(
          thread(43, {
            channel: 'line_oa',
            channel_user_id: 'PSID-made-up-41',
          }),
        );
        const added = (await h.messages()).map(unstamped);
        expect(added).toHaveLength(1);
        expect(added[0].thread_id).toStrictEqual(oid(chat(41)));
      });

      it('leaves a legacy chat missing its link fields and adds its retention and last message time', async () => {
        await h.seed({
          threads: [
            {
              _id: oid(chat(44)),
              channel: 'messenger',
              channel_user_id: 'PSID-made-up-41',
              status: 'waiting_customer',
              last_inbound_at: at(-48 * HOUR),
            },
          ],
        });
        const stored = await h.store().storeInbound(inbound());
        expect(stored?.chat.linked).toBe(false);
        expect(unstamped((await h.threads())[0])).toStrictEqual({
          _id: oid(chat(44)),
          channel: 'messenger',
          channel_user_id: 'PSID-made-up-41',
          status: 'open',
          last_inbound_at: at(-60 * 1000),
          messaging_window_ends_at: at(23 * HOUR),
          last_message_at: at(-60 * 1000),
          retain_until: LATER,
        });
      });

      it('answers a chat linked by text as linked', async () => {
        await h.seed({
          threads: [
            thread(45, {
              channel_user_id: 'PSID-made-up-41',
              gogocash_user_id: MEMBER,
            }),
          ],
        });
        const stored = await h.store().storeInbound(inbound());
        expect(stored?.chat.linked).toBe(true);
      });

      it('stores one message when the same message arrives twice at once', async () => {
        await h.seed({
          threads: [thread(41, { channel_user_id: 'PSID-made-up-41' })],
        });
        const store = h.store();
        const answers = await Promise.all([
          store.storeInbound(inbound()),
          store.storeInbound(inbound()),
        ]);
        expect(answers.filter((answer) => answer !== null)).toHaveLength(1);
        expect(await h.messages()).toHaveLength(1);
      });

      it('links the stored chat by its LINE id: the member as an id and how, and nothing else', async () => {
        await h.seed({
          threads: [
            thread(46, { channel: 'line_oa', channel_user_id: 'U-made-up-46' }),
            thread(47, { channel: 'line_oa', channel_user_id: 'U-made-up-47' }),
          ],
        });
        const stored = await h.store().storeInbound(
          inbound({
            channel: 'line_oa',
            channelUserId: 'U-made-up-47',
            messagingWindowEndsAt: null,
          }),
        );
        await stored!.linkByLineId(MEMBER);
        const rows = await h.threads();
        expect(
          unstamped(rows.find((row) => String(row._id) === chat(47))!),
        ).toStrictEqual(
          thread(47, {
            channel: 'line_oa',
            channel_user_id: 'U-made-up-47',
            gogocash_user_id: oid(MEMBER),
            linked_how: 'id_line',
            last_inbound_at: at(-60 * 1000),
            messaging_window_ends_at: null,
            last_message_at: at(-60 * 1000),
            retain_until: LATER,
          }),
        );
        expect(
          unstamped(rows.find((row) => String(row._id) === chat(46))!),
        ).toStrictEqual(
          thread(46, { channel: 'line_oa', channel_user_id: 'U-made-up-46' }),
        );
      });

      it('refuses the link of a chat that is gone since, and makes no chat', async () => {
        await h.seed({
          threads: [
            thread(48, { channel: 'line_oa', channel_user_id: 'U-made-up-48' }),
          ],
        });
        const stored = await h
          .store()
          .storeInbound(
            inbound({ channel: 'line_oa', channelUserId: 'U-made-up-48' }),
          );
        await h.removeThread(chat(48));
        await expect(stored!.linkByLineId(MEMBER)).rejects.toBeDefined();
        expect(await h.threads()).toHaveLength(0);
      });

      it('refuses the link of a chat storing a value its schema refuses, and writes no link', async () => {
        await h.seed({
          threads: [
            thread(49, {
              channel: 'line_oa',
              channel_user_id: 'U-made-up-49',
              resolved_via: 'made-up-way',
            }),
          ],
        });
        const stored = await h
          .store()
          .storeInbound(
            inbound({ channel: 'line_oa', channelUserId: 'U-made-up-49' }),
          );
        await expect(stored!.linkByLineId(MEMBER)).rejects.toBeDefined();
        const row = (await h.threads())[0];
        expect(row.gogocash_user_id).toBeNull();
        expect(row.linked_how).toBeNull();
      });
    });

    describe('insertEcho', () => {
      const echo = {
        chatId: chat(41),
        channel: 'messenger' as const,
        providerMessageId: 'made-up-echo',
        body: 'made up echo',
      };

      it('stores an outbound text message with no staff sender in the chat', async () => {
        await h.seed({
          threads: [thread(41)],
          messages: [
            message(40, 41, {
              channel: 'line_oa',
              provider_message_id: 'made-up-echo',
            }),
          ],
        });
        await expect(h.store().insertEcho(echo)).resolves.toBe('inserted');
        const added = (await h.messages()).filter(
          (row) => !String(row._id).startsWith('64d0'),
        );
        expect(added).toHaveLength(1);
        const { _id: addedId, ...row } = unstamped(added[0]);
        expect((addedId as { _bsontype?: string })._bsontype).toBe('ObjectId');
        expect(row).toStrictEqual({
          ...MESSAGE_DEFAULTS,
          thread_id: oid(chat(41)),
          channel: 'messenger',
          provider_message_id: 'made-up-echo',
          direction: 'outbound',
          body: 'made up echo',
          sent_by_admin_id: null,
          kind: 'text',
        });
      });

      it('answers duplicate and writes nothing when that channel and id are stored', async () => {
        await h.seed({
          threads: [thread(41)],
          messages: [message(41, 41, { provider_message_id: 'made-up-echo' })],
        });
        const before = await h.messages();
        await expect(h.store().insertEcho(echo)).resolves.toBe('duplicate');
        expect(await h.messages()).toStrictEqual(before);
      });
    });

    describe('noteEchoOnChat', () => {
      it('moves an earlier last message and retention to the echo, and keeps later ones, in that chat only', async () => {
        await h.seed({
          threads: [
            thread(40),
            thread(41, { last_message_at: at(-HOUR), retain_until: RETAIN }),
            thread(42, { last_message_at: at(HOUR), retain_until: LATER }),
          ],
        });
        const store = h.store();
        await store.noteEchoOnChat({
          chatId: chat(41),
          at: NOW,
          retainUntil: LATER,
        });
        await store.noteEchoOnChat({
          chatId: chat(42),
          at: NOW,
          retainUntil: RETAIN,
        });
        const rows = (await h.threads()).map(unstamped);
        expect(rows).toStrictEqual([
          thread(40),
          thread(41, { last_message_at: NOW, retain_until: LATER }),
          thread(42, { last_message_at: at(HOUR), retain_until: LATER }),
        ]);
      });

      it('adds both times to a legacy chat that lacks them', async () => {
        await h.seed({
          threads: [without(thread(43), 'last_message_at', 'retain_until')],
        });
        await h
          .store()
          .noteEchoOnChat({ chatId: chat(43), at: NOW, retainUntil: LATER });
        expect(unstamped((await h.threads())[0])).toStrictEqual(
          thread(43, { last_message_at: NOW, retain_until: LATER }),
        );
      });

      it('writes nothing for a chat that is not there', async () => {
        await h.seed({ threads: [thread(40)] });
        await h
          .store()
          .noteEchoOnChat({ chatId: chat(44), at: NOW, retainUntil: LATER });
        expect((await h.threads()).map(unstamped)).toStrictEqual([thread(40)]);
      });
    });

    describe('a store failure', () => {
      it('throws from every method, never an empty or duplicate answer', async () => {
        const store = h.failing();
        await expect(store.findChat(chat(1))).rejects.toBeDefined();
        await expect(
          store.findChatByKey('messenger', 'PSID-x'),
        ).rejects.toBeDefined();
        await expect(store.gatherMemberChats(MEMBER)).rejects.toBeDefined();
        await expect(store.eraseMemberChats(MEMBER)).rejects.toBeDefined();
        await expect(
          store.storeInbound({
            channel: 'messenger',
            channelUserId: 'PSID-x',
            providerMessageId: 'made-up-x',
            body: 'made up',
            inboundAt: NOW,
            messagingWindowEndsAt: null,
            retainUntil: LATER,
          }),
        ).rejects.toBeDefined();
        await expect(
          store.insertEcho({
            chatId: chat(1),
            channel: 'messenger',
            providerMessageId: 'made-up-x',
            body: 'made up',
          }),
        ).rejects.toBeDefined();
        await expect(
          store.noteEchoOnChat({
            chatId: chat(1),
            at: NOW,
            retainUntil: LATER,
          }),
        ).rejects.toBeDefined();
      });
    });
  });
}
