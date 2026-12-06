import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';

import { SupportChatContextService } from './support-chat-context.service';
import { MongoSupportChatAdapter } from './support-chat.mongo.adapter';
import { SupportChatService } from './support-chat.service';
import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import { SupportInboxService } from './support-inbox.service';
import { MongoSupportInboxListAdapter } from './support-inbox-list.mongo.adapter';
import { MongoSupportInboxSendAdapter } from './support-inbox-send.mongo.adapter';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { MongoSupportInboxThreadAdapter } from './support-inbox-thread.mongo.adapter';
import { MongoSupportLineAutoAckAdapter } from './support-line-auto-ack.mongo.adapter';
import { encodeSupportCursor } from './support-paging';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * S10 (plan 2026-09-27 §5.3, §5.5, §7, §13): in-app support chat core.
 *
 * In-memory fakes stand in for Mongo so every rule is exercised through the
 * real services: member routes keyed only on the signed-in subject, the
 * in_app provider case (DB-first, no external call), the wake push trigger,
 * idempotency, auto-replies and the admin close/read routes.
 */

type Row = Record<string, unknown>;

const ENV_KEYS = [
  'SUPPORT_CHAT_ENABLED',
  'SUPPORT_HOURS_JSON',
  'LINE_MESSAGING_CHANNEL_TOKEN',
  'FACEBOOK_PAGE_ACCESS_TOKEN',
] as const;

const oid = () => new Types.ObjectId();

describe('in_app staff reply (router + SupportInboxService.sendReply)', () => {
  beforeEach(() => {
    process.env.LINE_MESSAGING_CHANNEL_TOKEN = 'line-token';
    process.env.FACEBOOK_PAGE_ACCESS_TOKEN = 'page-token';
  });
  afterEach(() => {
    for (const key of ENV_KEYS) delete process.env[key];
  });

  it('with SUPPORT_CHAT_ENABLED=1 delivers in the database only, with no provider call, and wakes the member once', async () => {
    process.env.SUPPORT_CHAT_ENABLED = '1';
    const fake = makeFakes();
    const member = oid();
    const thread = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(member),
      gogocash_user_id: member,
      status: 'open',
    });
    const post = jest.fn(async () => ({ ok: true, status: 200 }));
    const pushLineText = jest.fn(async () => undefined);
    const sendMessengerText = jest.fn(async () => undefined);

    const result = await fake.inbox.sendReply(
      String(thread._id),
      'We found your order.',
      { id: 'admin-1' },
      { post, providers: { pushLineText, sendMessengerText } },
    );

    expect(result).toMatchObject({
      ok: true,
      duplicate: false,
      deliveryState: 'sent',
    });
    expect(post).not.toHaveBeenCalled();
    expect(pushLineText).not.toHaveBeenCalled();
    expect(sendMessengerText).not.toHaveBeenCalled();
    const outbound = fake.messages.filter(
      (row) => row.direction === 'outbound',
    );
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      channel: 'in_app',
      delivery_kind: 'in_app',
      delivery_state: 'sent',
      sent_by_admin_id: 'admin-1',
    });
    expect(fake.threads[0].status).toBe('waiting_customer');
    expect(fake.wakePush.notifyStaffReply).toHaveBeenCalledTimes(1);
    expect(fake.wakePush.notifyStaffReply.mock.calls[0][0]).toMatchObject({
      messageId: result.messageId,
    });
  });

  it('a duplicate staff send makes no second row and no second wake push', async () => {
    process.env.SUPPORT_CHAT_ENABLED = '1';
    const fake = makeFakes();
    const member = oid();
    const thread = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(member),
      gogocash_user_id: member,
    });
    const key = '0b8a4a8e-6f4e-4c1e-9d59-3f7f6c1f2a10';

    await fake.inbox.sendReply(
      String(thread._id),
      'hi',
      { id: 'a' },
      {
        clientRequestId: key,
      },
    );
    const again = await fake.inbox.sendReply(
      String(thread._id),
      'hi',
      { id: 'a' },
      { clientRequestId: key },
    );

    expect(again.duplicate).toBe(true);
    expect(fake.messages).toHaveLength(1);
    expect(fake.wakePush.notifyStaffReply).toHaveBeenCalledTimes(1);
  });

  it('with the flag off refuses with 409 IN_APP_DISABLED before writing anything', async () => {
    const fake = makeFakes();
    const member = oid();
    const thread = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(member),
      gogocash_user_id: member,
    });

    await expect(
      fake.inbox.sendReply(String(thread._id), 'hi', { id: 'a' }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'IN_APP_DISABLED' },
    });
    expect(fake.messages).toEqual([]);
    expect(fake.wakePush.notifyStaffReply).not.toHaveBeenCalled();
  });

  it('never wakes anyone for a LINE reply', async () => {
    process.env.SUPPORT_CHAT_ENABLED = '1';
    const fake = makeFakes();
    const thread = fake.seedThread({
      channel: 'line_oa',
      channel_user_id: 'U1',
    });
    const post = jest.fn(async () => ({ ok: true, status: 200 }));

    await fake.inbox.sendReply(String(thread._id), 'hi', { id: 'a' }, { post });

    expect(post).toHaveBeenCalledTimes(1);
    expect(fake.wakePush.notifyStaffReply).not.toHaveBeenCalled();
  });

  // #6468 Part 2: the wake push stays the last step of a send. It runs after
  // the delivery, after the row is marked sent, and after the thread moved.
  it('wakes the member only after the reply is stored as sent and the thread waits for the member', async () => {
    process.env.SUPPORT_CHAT_ENABLED = '1';
    const fake = makeFakes();
    const member = oid();
    const thread = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(member),
      gogocash_user_id: member,
      status: 'open',
    });
    const seen: Array<{ delivery_state: unknown; thread_status: unknown }> = [];
    fake.wakePush.notifyStaffReply.mockImplementationOnce(async () => {
      seen.push({
        delivery_state: fake.messages.find(
          (row) => row.direction === 'outbound',
        )?.delivery_state,
        thread_status: fake.threads[0].status,
      });
      return 'sent' as const;
    });

    await fake.inbox.sendReply(String(thread._id), 'We found your order.', {
      id: 'admin-1',
    });

    expect(seen).toEqual([
      { delivery_state: 'sent', thread_status: 'waiting_customer' },
    ]);
  });
});

const HOURS = JSON.stringify({
  days: ['mon', 'tue', 'wed', 'thu', 'fri'],
  open: '09:00',
  close: '18:00',
});

let keySeq = 0;
/** Deterministic UUIDv4-shaped keys. */
const key = () =>
  `00000000-0000-4000-8000-${String(++keySeq).padStart(12, '0')}`;

const textMsg = (body: string, id = key()) =>
  ({ client_message_id: id, kind: 'text', body }) as never;

describe('member support chat (SupportChatService)', () => {
  beforeEach(() => {
    process.env.SUPPORT_CHAT_ENABLED = '1';
  });
  afterEach(() => {
    for (const name of ENV_KEYS) delete process.env[name];
  });

  describe('GET /support/chat', () => {
    it('returns no thread, the topics and no hours, and never creates a thread', async () => {
      const fake = makeFakes();
      const home = await fake.chat.home(String(oid()));
      expect(home).toEqual({
        thread: null,
        topics: [
          'missing_cashback',
          'withdrawal',
          'coupon',
          'account',
          'other',
        ],
        support_hours: null,
        attachments_enabled: false,
      });
      expect(fake.threads).toEqual([]);
    });

    it('shows hours only when SUPPORT_HOURS_JSON is configured', async () => {
      process.env.SUPPORT_HOURS_JSON = HOURS;
      const fake = makeFakes();
      const home = await fake.chat.home(String(oid()), {
        now: new Date('2026-09-28T03:00:00Z'), // Monday 10:00 Bangkok
      });
      expect(home.support_hours).toEqual({
        open_now: true,
        next_open_at: null,
        label: 'Mon–Fri, 09:00–18:00 (GMT+7)',
      });
    });
  });

  describe('POST /support/chat/messages', () => {
    it('creates the member thread on the first message, keyed only on the subject', async () => {
      const fake = makeFakes();
      const member = String(oid());

      const { created, result } = await fake.chat.send(
        member,
        textMsg('Where is my cashback?'),
      );

      expect(created).toBe(true);
      expect(fake.threads).toHaveLength(1);
      expect(fake.threads[0]).toMatchObject({
        channel: 'in_app',
        channel_user_id: member,
        linked_how: 'app_session',
        status: 'open',
      });
      expect(String(fake.threads[0].gogocash_user_id)).toBe(member);
      expect(result.message).toMatchObject({
        author: 'me',
        kind: 'text',
        body: 'Where is my cashback?',
        delivery: 'sent',
      });
      expect(result.thread.state).toBe('with_team');
      const inbound = fake.messages.find((row) => row.direction === 'inbound');
      expect(inbound).toMatchObject({
        channel: 'in_app',
        provider_message_id: expect.stringMatching(
          new RegExp(`^in_app:${member}:`),
        ),
        sent_by_admin_id: null,
      });
    });

    it('posts one free auto-ack per 12h, with no hours copy when hours are unset', async () => {
      const fake = makeFakes();
      const member = String(oid());
      const t0 = new Date('2026-09-28T03:00:00Z');

      await fake.chat.send(member, textMsg('one'), { now: t0 });
      await fake.chat.send(member, textMsg('two'), {
        now: new Date(t0.getTime() + 60_000),
      });
      let acks = fake.messages.filter((row) => row.system_code === 'ack');
      expect(acks).toHaveLength(1);
      expect(acks[0]).toMatchObject({
        direction: 'outbound',
        kind: 'auto_reply',
        delivery_kind: 'in_app',
        sent_by_admin_id: null,
        body: 'Thanks — your message is with our team.',
      });

      await fake.chat.send(member, textMsg('three'), {
        now: new Date(t0.getTime() + 13 * 60 * 60 * 1000),
      });
      acks = fake.messages.filter((row) => row.system_code === 'ack');
      expect(acks).toHaveLength(2);
    });

    it('adds the configured hours to the ack, never an ETA', async () => {
      process.env.SUPPORT_HOURS_JSON = HOURS;
      const fake = makeFakes();
      await fake.chat.send(String(oid()), textMsg('hello'), {
        now: new Date('2026-09-28T13:00:00Z'), // Monday 20:00 Bangkok
      });
      const ack = fake.messages.find((row) => row.system_code === 'ack');
      expect(ack?.body).toBe(
        "Thanks — your message is with our team. We're offline right now. Support hours: Mon–Fri, 09:00–18:00 (GMT+7).",
      );
    });

    it('replays an identical request with 200 semantics and the same message', async () => {
      const fake = makeFakes();
      const member = String(oid());
      const id = key();

      const first = await fake.chat.send(member, textMsg('hi', id));
      const count = fake.messages.length;
      const again = await fake.chat.send(member, textMsg('hi', id));

      expect(again.created).toBe(false);
      expect(again.result.message).toEqual(first.result.message);
      expect(fake.messages).toHaveLength(count);
    });

    it('refuses a reused key with a different payload (409 IDEMPOTENCY_KEY_REUSED)', async () => {
      const fake = makeFakes();
      const member = String(oid());
      const id = key();
      await fake.chat.send(member, textMsg('hi', id));

      await expect(
        fake.chat.send(member, textMsg('something else', id)),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'IDEMPOTENCY_KEY_REUSED' },
      });
    });

    it('namespaces the key per member, so one member cannot block another (T9)', async () => {
      const fake = makeFakes();
      const id = key();
      await fake.chat.send(String(oid()), textMsg('from A', id));
      const b = await fake.chat.send(String(oid()), textMsg('from B', id));
      expect(b.created).toBe(true);
      expect(fake.threads).toHaveLength(2);
    });

    it('accepts 2000 characters and refuses 2001 with 400 MESSAGE_TOO_LONG', async () => {
      const fake = makeFakes();
      const member = String(oid());
      await expect(
        fake.chat.send(member, textMsg('a'.repeat(2000))),
      ).resolves.toMatchObject({ created: true });
      await expect(
        fake.chat.send(member, textMsg('a'.repeat(2001))),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'MESSAGE_TOO_LONG' },
      });
    });

    it('strips control and bidi characters before storing and counting', async () => {
      const fake = makeFakes();
      const rlo = String.fromCharCode(0x202e);
      const nul = String.fromCharCode(0);
      const bell = String.fromCharCode(7);
      const raw = `${rlo}pay${nul}me${bell}\r\nnow`;

      const { result } = await fake.chat.send(String(oid()), textMsg(raw));

      expect(result.message.body).toBe('payme\nnow');
      const inbound = fake.messages.find((row) => row.direction === 'inbound');
      expect(inbound?.body).toBe('payme\nnow');
      // 2000 visible characters plus stripped controls still fit.
      await expect(
        fake.chat.send(
          String(oid()),
          textMsg(`${rlo.repeat(5)}${'b'.repeat(2000)}`),
        ),
      ).resolves.toMatchObject({ created: true });
    });

    it('refuses an empty message after normalisation (400 MESSAGE_EMPTY)', async () => {
      const fake = makeFakes();
      const zwsp = String.fromCharCode(0xfeff);
      await expect(
        fake.chat.send(String(oid()), textMsg(`  \n ${zwsp} `)),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'MESSAGE_EMPTY' },
      });
      expect(fake.threads).toEqual([]);
    });

    // Stress finding: zero-width and other default-ignorable characters are
    // neither trimmed nor stripped, so a message of only those reached the
    // staff queue as a blank bubble.
    it.each([
      ['zero-width spaces', '\u200b\u200b\u200b'],
      ['word joiner + zero-width non-joiner', '\u2060 \u200c'],
      ['Hangul fillers', '\u3164\u115f'],
      ['soft hyphen + variation selector', '\u00ad\ufe0f'],
    ])(
      'refuses a message of only invisible %s (400 MESSAGE_EMPTY)',
      async (_label, body) => {
        const fake = makeFakes();
        await expect(
          fake.chat.send(String(oid()), textMsg(body)),
        ).rejects.toMatchObject({
          status: 400,
          response: { code: 'MESSAGE_EMPTY' },
        });
        expect(fake.threads).toEqual([]);
      },
    );

    it('keeps zero-width characters inside real text (Thai word breaks, emoji ZWJ)', async () => {
      const fake = makeFakes();
      const body = 'ยอด\u200bเงินคืน 👨\u200d👩\u200d👧';
      const sent = await fake.chat.send(String(oid()), textMsg(body));
      expect(sent.result.message.body).toBe(body);
    });

    it.each([
      ['text with a topic', { kind: 'text', body: 'x', topic: 'coupon' }],
      ['topic without a topic', { kind: 'topic' }],
      ['topic with a body', { kind: 'topic', topic: 'coupon', body: 'x' }],
      ['context without a context', { kind: 'context' }],
      [
        'outcome with a topic',
        { kind: 'self_serve_outcome', outcome: 'helped', topic: 'coupon' },
      ],
    ])('refuses %s with 400 KIND_FIELDS_MISMATCH', async (_label, body) => {
      const fake = makeFakes();
      await expect(
        fake.chat.send(String(oid()), {
          client_message_id: key(),
          ...body,
        } as never),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'KIND_FIELDS_MISMATCH' },
      });
    });

    it('refuses attachments until images ship (404 ATTACHMENTS_DISABLED)', async () => {
      const fake = makeFakes();
      await expect(
        fake.chat.send(String(oid()), {
          client_message_id: key(),
          kind: 'text',
          body: 'see pic',
          attachment_ids: ['a1'],
        } as never),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'ATTACHMENTS_DISABLED' },
      });
    });

    it('refuses with 403 SUPPORT_CHAT_PAUSED while staff have muted the member', async () => {
      const fake = makeFakes();
      const member = oid();
      const until = new Date(Date.now() + 60 * 60 * 1000);
      fake.seedThread({
        channel: 'in_app',
        channel_user_id: String(member),
        gogocash_user_id: member,
        support_blocked_until: until,
      });
      await expect(
        fake.chat.send(String(member), textMsg('hi')),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'SUPPORT_CHAT_PAUSED', until: until.toISOString() },
      });
    });

    it('caps a thread at 200 member messages per rolling day (429)', async () => {
      const fake = makeFakes();
      const member = oid();
      const thread = fake.seedThread({
        channel: 'in_app',
        channel_user_id: String(member),
        gogocash_user_id: member,
      });
      for (let i = 0; i < 200; i += 1) {
        fake.seedMessage({
          thread_id: thread._id,
          channel: 'in_app',
          direction: 'inbound',
          provider_message_id: `seed-${i}`,
          body: 'x',
          createdAt: new Date(Date.now() - 60_000),
        });
      }
      await expect(
        fake.chat.send(String(member), textMsg('one more')),
      ).rejects.toMatchObject({
        status: 429,
        response: { code: 'RATE_LIMITED' },
      });
    });

    it('fails closed with 503 SUPPORT_STORAGE_NOT_READY when the indexes cannot be built', async () => {
      const fake = makeFakes({ failIndexes: true });
      await expect(
        fake.chat.send(String(oid()), textMsg('hi')),
      ).rejects.toMatchObject({
        status: 503,
        response: { code: 'SUPPORT_STORAGE_NOT_READY' },
      });
      expect(fake.messages).toEqual([]);
    });

    it('moves retain_until before writing the message, so a racing retention sweep keeps the thread and the message', async () => {
      const now = new Date('2026-09-28T03:00:00Z');
      const fake = makeFakes();
      const member = String(oid());
      const due = new Date('2024-01-01T00:00:00Z');
      const thread = fake.seedThread({
        channel: 'in_app',
        channel_user_id: member,
        gogocash_user_id: new Types.ObjectId(member),
        linked_how: 'app_session',
        status: 'closed',
        retain_until: due,
      });
      const create = fake.models.messageModel.create;
      fake.models.messageModel.create = async (doc: Row) => {
        // The sweep read the thread as due and deletes it only while
        // retain_until has not moved (support-retention.service.ts).
        const index = fake.threads.findIndex(
          (row) => row._id === thread._id && same(row.retain_until, due),
        );
        if (index >= 0) fake.threads.splice(index, 1);
        // Keep fake persistence timestamps on the injected service clock.
        return create({ ...doc, createdAt: now });
      };

      const { created } = await fake.chat.send(
        member,
        textMsg('still there?'),
        { now },
      );

      expect(created).toBe(true);
      expect(fake.threads.map((row) => String(row._id))).toEqual([
        String(thread._id),
      ]);
      expect((thread.retain_until as Date).getTime()).toBe(
        now.getTime() + 730 * 24 * 60 * 60 * 1000,
      );
      const live = new Set(fake.threads.map((row) => String(row._id)));
      expect(fake.messages.length).toBeGreaterThan(0);
      expect(
        fake.messages.every((row) => live.has(String(row.thread_id))),
      ).toBe(true);
    });

    it('removes its row and answers a coded 409 when the thread is erased under the send (no orphan, never a bare 404)', async () => {
      const fake = makeFakes();
      const member = String(oid());
      await fake.chat.send(member, textMsg('first'));
      const create = fake.models.messageModel.create;
      fake.models.messageModel.create = async (doc: Row) => {
        const row = await create(doc);
        // Account erasure deletes the thread between the insert and the
        // status write.
        if (doc.direction === 'inbound') {
          fake.threads.splice(0, fake.threads.length);
        }
        return row;
      };
      const id = key();

      await expect(
        fake.chat.send(member, textMsg('second', id)),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'SUPPORT_THREAD_GONE' },
      });
      expect(
        fake.messages.some(
          (row) => row.provider_message_id === `in_app:${member}:${id}`,
        ),
      ).toBe(false);
    });
  });

  describe('self-serve from real data', () => {
    it('404s a context the member does not own and writes nothing (never 403)', async () => {
      const fake = makeFakes();
      const owner = oid();
      const other = oid();
      const withdrawal = fake.seedWithdraw({ user_id: owner, status: 'paid' });

      await expect(
        fake.chat.send(String(other), {
          client_message_id: key(),
          kind: 'context',
          context: { type: 'withdrawal', ref_id: String(withdrawal._id) },
        } as never),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'CONTEXT_NOT_FOUND' },
      });
      expect(fake.threads).toEqual([]);
      expect(fake.messages).toEqual([]);
    });

    it('answers an owned claim with its source status only and keeps the thread self-serve', async () => {
      const fake = makeFakes();
      const member = oid();
      const claim = fake.seedMissingOrder({
        user_id: member,
        status: 'under_review',
        offer_snapshot: { name: 'Shopee' },
        purchase_date: new Date('2026-09-20T08:00:00Z'),
        order_amount: 1250.5,
        currency: 'THB',
      });

      const { result } = await fake.chat.send(String(member), {
        client_message_id: key(),
        kind: 'context',
        context: { type: 'missing_order', ref_id: String(claim._id) },
      } as never);

      expect(result.message).toMatchObject({
        author: 'me',
        kind: 'context',
        context: {
          type: 'missing_order',
          ref_id: String(claim._id),
          snapshot: {
            shop_name: 'Shopee',
            source_status: 'under_review',
            amount_minor: null,
            currency: 'THB',
          },
        },
      });
      expect(result.message.body).toBeUndefined();
      expect(result.thread.state).toBe('self_serve');
      const answer = fake.messages.find(
        (row) => row.system_code === 'status_answer',
      );
      expect(answer).toMatchObject({
        kind: 'auto_reply',
        direction: 'outbound',
        // #3115: a claim sent to the partner reads Reviewing.
        body: 'Claim for Shopee on 20 Sept 2026: Reviewing.',
        system_vars: { context_type: 'missing_order', status_key: 'reviewing' },
      });
      // No ack: nothing was put in the staff queue.
      expect(fake.messages.some((row) => row.system_code === 'ack')).toBe(
        false,
      );
    });

    it('"That answers it" closes the thread as self-serve; "I still need help" opens it', async () => {
      const fake = makeFakes();
      const member = String(oid());
      await fake.chat.send(member, {
        client_message_id: key(),
        kind: 'topic',
        topic: 'coupon',
      } as never);
      expect(
        fake.messages.some((row) => row.system_code === 'coupon_help'),
      ).toBe(true);

      const helped = await fake.chat.send(member, {
        client_message_id: key(),
        kind: 'self_serve_outcome',
        outcome: 'helped',
      } as never);
      expect(helped.result.thread.state).toBe('closed');
      expect(fake.threads[0]).toMatchObject({
        status: 'closed',
        resolved_via: 'self_serve',
      });

      const needHelp = await fake.chat.send(member, {
        client_message_id: key(),
        kind: 'self_serve_outcome',
        outcome: 'need_help',
      } as never);
      expect(needHelp.result.thread.state).toBe('with_team');
      expect(fake.threads[0]).toMatchObject({
        status: 'open',
        resolved_via: null,
        closed_at: null,
      });
    });

    it('a topic on a closed thread re-opens it as self-serve; account/other get no auto-reply', async () => {
      const fake = makeFakes();
      const member = oid();
      fake.seedThread({
        channel: 'in_app',
        channel_user_id: String(member),
        gogocash_user_id: member,
        status: 'closed',
        closed_at: new Date(),
        resolved_via: 'staff',
      });
      const { result } = await fake.chat.send(String(member), {
        client_message_id: key(),
        kind: 'topic',
        topic: 'account',
      } as never);
      expect(result.thread.state).toBe('self_serve');
      expect(
        fake.messages.filter((row) => row.direction === 'outbound'),
      ).toEqual([]);
    });
  });

  describe('T1 — member isolation', () => {
    it("member B sees nothing of member A's thread (home, messages, read)", async () => {
      const fake = makeFakes();
      const a = String(oid());
      const b = String(oid());
      await fake.chat.send(a, textMsg('private to A'));

      expect((await fake.chat.home(b)).thread).toBeNull();
      expect(await fake.chat.listMessages(b, {})).toEqual({
        items: [],
        next_before: null,
        latest: null,
      });
      const cursor = (await fake.chat.listMessages(a, {})).latest as string;
      const before = fake.threads[0].member_last_read_at;
      await fake.chat.markRead(b, cursor);
      expect(fake.threads[0].member_last_read_at).toEqual(before);
      expect(fake.threads).toHaveLength(1);
    });

    it('never returns a LINE thread linked to the member', async () => {
      const fake = makeFakes();
      const member = oid();
      const line = fake.seedThread({
        channel: 'line_oa',
        channel_user_id: 'U-line',
        gogocash_user_id: member,
      });
      fake.seedMessage({
        thread_id: line._id,
        channel: 'line_oa',
        direction: 'inbound',
        provider_message_id: 'line-1',
        body: 'LINE text',
      });

      expect((await fake.chat.home(String(member))).thread).toBeNull();
      expect((await fake.chat.listMessages(String(member), {})).items).toEqual(
        [],
      );
    });

    it('never serves an in-app thread whose owner does not match its key', async () => {
      const fake = makeFakes();
      const member = oid();
      fake.seedThread({
        channel: 'in_app',
        channel_user_id: String(member),
        gogocash_user_id: oid(),
      });
      expect((await fake.chat.home(String(member))).thread).toBeNull();
    });

    it('serializes an allowlist only: no provider ids, staff ids or channel user id', async () => {
      const fake = makeFakes();
      const member = oid();
      const thread = fake.seedThread({
        channel: 'in_app',
        channel_user_id: String(member),
        gogocash_user_id: member,
        status: 'waiting_customer',
      });
      fake.seedMessage({
        thread_id: thread._id,
        channel: 'in_app',
        direction: 'outbound',
        provider_message_id: 'out:secret-key',
        body: 'Staff reply',
        sent_by_admin_id: 'admin-42',
        sender_display_name: 'Somchai',
        kind: 'text',
        delivery_kind: 'in_app',
        delivery_state: 'sent',
      });

      const page = await fake.chat.listMessages(String(member), {});
      const json = JSON.stringify(page);
      expect(page.items[0]).toMatchObject({
        author: 'support',
        body: 'Staff reply',
      });
      for (const leaked of [
        'out:secret-key',
        'admin-42',
        'Somchai',
        String(member),
      ]) {
        expect(json).not.toContain(leaked);
      }
    });
  });

  describe('GET /support/chat/messages paging', () => {
    function seedThreadWithMessages(
      fake: ReturnType<typeof makeFakes>,
      n: number,
    ) {
      const member = oid();
      const thread = fake.seedThread({
        channel: 'in_app',
        channel_user_id: String(member),
        gogocash_user_id: member,
      });
      const base = Date.parse('2026-09-27T00:00:00Z');
      for (let i = 0; i < n; i += 1) {
        fake.seedMessage({
          thread_id: thread._id,
          channel: 'in_app',
          direction: i % 2 ? 'outbound' : 'inbound',
          provider_message_id: `m-${i}`,
          body: `m${i}`,
          kind: 'text',
          sent_by_admin_id: i % 2 ? 'admin' : null,
          createdAt: new Date(base + i * 1000),
        });
      }
      return { member: String(member), thread };
    }

    it('pages newest-first windows returned oldest-first, then polls with after', async () => {
      const fake = makeFakes();
      const { member, thread } = seedThreadWithMessages(fake, 5);

      const first = await fake.chat.listMessages(member, { limit: '2' });
      expect(first.items.map((m) => m.body)).toEqual(['m3', 'm4']);
      expect(first.next_before).toEqual(expect.any(String));
      expect(first.latest).toEqual(expect.any(String));

      const older = await fake.chat.listMessages(member, {
        limit: '2',
        before: first.next_before as string,
      });
      expect(older.items.map((m) => m.body)).toEqual(['m1', 'm2']);
      expect(older.latest).toBeNull();

      // Nothing newer: the poll repeats only the overlap (the 2s behind the
      // cursor, here m2 and m3) and keeps the cursor where it was.
      const idle = await fake.chat.listMessages(member, {
        after: first.latest as string,
      });
      expect(idle).toEqual({
        items: [
          expect.objectContaining({ body: 'm2' }),
          expect.objectContaining({ body: 'm3' }),
        ],
        next_before: null,
        latest: first.latest,
      });

      fake.seedMessage({
        thread_id: thread._id,
        channel: 'in_app',
        direction: 'outbound',
        provider_message_id: 'm-new',
        body: 'fresh',
        kind: 'text',
        sent_by_admin_id: 'admin',
        createdAt: new Date(Date.parse('2026-09-27T00:01:00Z')),
      });
      const polled = await fake.chat.listMessages(member, {
        after: first.latest as string,
      });
      expect(polled.items.map((m) => m.body)).toEqual(['m2', 'm3', 'fresh']);
      expect(polled.latest).not.toBe(first.latest);
      // Past the overlap, an idle poll is empty.
      const quiet = await fake.chat.listMessages(member, {
        after: polled.latest as string,
      });
      expect(quiet).toEqual({
        items: [],
        next_before: null,
        latest: polled.latest,
      });
    });

    it('an after-poll repeats the rows just behind its cursor, so a write that became visible late is not skipped', async () => {
      const fake = makeFakes();
      const { member, thread } = seedThreadWithMessages(fake, 3);
      const first = await fake.chat.listMessages(member, {});
      const cursorAt = Date.parse(first.items[2].created_at);
      // A write whose createdAt was taken before m2's but that became visible
      // only after the poll above read m2 (commit order ≠ createdAt order).
      const late = fake.seedMessage({
        thread_id: thread._id,
        channel: 'in_app',
        direction: 'outbound',
        provider_message_id: 'm-late',
        body: 'late reply',
        kind: 'text',
        sent_by_admin_id: 'admin',
        createdAt: new Date(cursorAt - 1_500),
      });
      // Far behind the cursor: outside the overlap, never re-sent.
      fake.seedMessage({
        thread_id: thread._id,
        channel: 'in_app',
        direction: 'outbound',
        provider_message_id: 'm-old',
        body: 'old',
        kind: 'text',
        sent_by_admin_id: 'admin',
        createdAt: new Date(cursorAt - 60_000),
      });

      const next = await fake.chat.listMessages(member, {
        after: first.latest as string,
      });
      expect(next.items.map((m) => m.id)).toContain(String(late._id));
      expect(next.items.map((m) => m.body)).not.toContain('old');
      // Oldest first, and the cursor never moves back to the late row.
      const times = next.items.map((m) => Date.parse(m.created_at));
      expect([...times].sort((a, b) => a - b)).toEqual(times);
      expect(next.latest).toBe(first.latest);
    });

    it('a burst of more than a page inside the overlap never stalls the poll', async () => {
      const fake = makeFakes();
      const { member, thread } = seedThreadWithMessages(fake, 0);
      const base = Date.parse('2026-09-27T00:00:00Z');
      for (let i = 0; i < 60; i += 1) {
        fake.seedMessage({
          thread_id: thread._id,
          channel: 'in_app',
          direction: 'outbound',
          provider_message_id: `burst-${i}`,
          body: `b${i}`,
          kind: 'text',
          sent_by_admin_id: 'admin',
          // 60 rows in 600ms: all inside one overlap window.
          createdAt: new Date(base + i * 10),
        });
      }
      const head = await fake.chat.listMessages(member, { limit: '5' });
      let latest = head.latest as string;
      const seen = new Set(head.items.map((m) => m.body));
      // Walk back to load everything, as the app would via "load older".
      let before = head.next_before;
      while (before) {
        const page = await fake.chat.listMessages(member, {
          before,
          limit: '5',
        });
        page.items.forEach((m) => seen.add(m.body));
        before = page.next_before;
      }
      expect(seen.size).toBe(60);
      for (let i = 0; i < 10; i += 1) {
        fake.seedMessage({
          thread_id: thread._id,
          channel: 'in_app',
          direction: 'outbound',
          provider_message_id: `after-${i}`,
          body: `a${i}`,
          kind: 'text',
          sent_by_admin_id: 'admin',
          createdAt: new Date(base + 600 + i * 10),
        });
      }
      // Each poll still advances through the newer rows 5 at a time (the
      // overlap repeats are merged by id, as the app does).
      const newer = new Set<string>();
      for (let poll = 0; poll < 2; poll += 1) {
        const page = await fake.chat.listMessages(member, {
          after: latest,
          limit: '5',
        });
        page.items
          .map((m) => m.body ?? '')
          .filter((body) => body.startsWith('a'))
          .forEach((body) => newer.add(body));
        latest = page.latest as string;
      }
      expect([...newer]).toEqual(Array.from({ length: 10 }, (_, i) => `a${i}`));
    });

    it('hides staff claims that are pending or failed', async () => {
      const fake = makeFakes();
      const { member, thread } = seedThreadWithMessages(fake, 1);
      for (const state of ['pending', 'failed']) {
        fake.seedMessage({
          thread_id: thread._id,
          channel: 'in_app',
          direction: 'outbound',
          provider_message_id: `claim-${state}`,
          body: state,
          sent_by_admin_id: 'admin',
          delivery_state: state,
        });
      }
      const page = await fake.chat.listMessages(member, {});
      expect(page.items.map((m) => m.body)).toEqual(['m0']);
    });

    it('rejects both cursors, a bad cursor and a bad limit with stable codes', async () => {
      const fake = makeFakes();
      const { member } = seedThreadWithMessages(fake, 1);
      const cursor = (await fake.chat.listMessages(member, {}))
        .latest as string;
      await expect(
        fake.chat.listMessages(member, { before: cursor, after: cursor }),
      ).rejects.toMatchObject({ response: { code: 'CURSOR_CONFLICT' } });
      await expect(
        fake.chat.listMessages(member, { after: 'not-a-cursor' }),
      ).rejects.toMatchObject({ response: { code: 'INVALID_CURSOR' } });
      await expect(
        fake.chat.listMessages(member, { limit: '51' }),
      ).rejects.toMatchObject({ response: { code: 'INVALID_LIMIT' } });
    });
  });

  describe('read state', () => {
    it('counts unread staff messages and marks read monotonically, clamped to now', async () => {
      const fake = makeFakes();
      const member = String(oid());
      await fake.chat.send(member, textMsg('hi'));
      // The ack arrived after the member's own message.
      let home = await fake.chat.home(member);
      expect(home.thread?.unread_count).toBe(1);

      const latest = (await fake.chat.listMessages(member, {}))
        .latest as string;
      await fake.chat.markRead(member, latest);
      home = await fake.chat.home(member);
      expect(home.thread?.unread_count).toBe(0);

      const readAt = fake.threads[0].member_last_read_at as Date;
      const inbound = fake.messages.find(
        (row) => row.direction === 'inbound',
      ) as Row;
      const olderCursor = Buffer.from(
        `${(inbound.createdAt as Date).getTime() - 1}:${String(inbound._id)}`,
      ).toString('base64url');
      await fake.chat.markRead(member, olderCursor);
      expect(fake.threads[0].member_last_read_at).toEqual(readAt);

      const future = Buffer.from(
        `${Date.now() + 10 * 24 * 60 * 60 * 1000}:${String(oid())}`,
      ).toString('base64url');
      const now = new Date();
      await fake.chat.markRead(member, future, { now });
      expect(fake.threads[0].member_last_read_at).toEqual(now);
    });

    it('breaks a same-millisecond tie on _id, so the unread count is exact (and still monotonic)', async () => {
      const fake = makeFakes();
      const member = oid();
      const thread = fake.seedThread({
        channel: 'in_app',
        channel_user_id: String(member),
        gogocash_user_id: member,
      });
      const at = new Date(Date.now() - 60_000);
      const [low, high] = [oid(), oid()].sort((a, b) =>
        String(a) < String(b) ? -1 : 1,
      );
      const outbound = (over: Row) =>
        fake.seedMessage({
          thread_id: thread._id,
          channel: 'in_app',
          direction: 'outbound',
          kind: 'text',
          body: 'reply',
          delivery_state: 'sent',
          ...over,
        });
      outbound({ _id: low, createdAt: at });
      outbound({ _id: high, createdAt: at });
      const later = outbound({ createdAt: new Date(at.getTime() + 1) });
      const cursor = (ms: number, id: unknown) =>
        Buffer.from(`${ms}:${String(id)}`).toString('base64url');
      const unread = async () =>
        (await fake.chat.home(String(member))).thread?.unread_count;

      expect(await unread()).toBe(3);
      // Read through the lower id of the tie: its twin is still unread.
      await fake.chat.markRead(String(member), cursor(at.getTime(), low));
      expect(await unread()).toBe(2);
      await fake.chat.markRead(String(member), cursor(at.getTime(), high));
      expect(await unread()).toBe(1);
      // An older position at the same millisecond never moves it back.
      await fake.chat.markRead(String(member), cursor(at.getTime(), low));
      expect(await unread()).toBe(1);
      expect(String(fake.threads[0].member_last_read_id)).toBe(String(high));
      await fake.chat.markRead(
        String(member),
        cursor((later.createdAt as Date).getTime(), later._id),
      );
      expect(await unread()).toBe(0);
    });

    it('shows "seen" on the member message once staff read past it', async () => {
      const fake = makeFakes();
      const member = String(oid());
      await fake.chat.send(member, textMsg('hi'));
      await fake.inbox.markThreadRead(String(fake.threads[0]._id), {
        now: new Date(Date.now() + 1000),
      });
      const page = await fake.chat.listMessages(member, {});
      expect(page.items.find((m) => m.author === 'me')?.delivery).toBe('seen');
    });
  });
});

/**
 * #6468 Part 4: the member's list, send and read mark go through
 * `SupportChatPort`. The real service runs over the real adapter and the
 * stand-in models; each test watches the port, so a call that goes round it, a
 * wrong id, a wrong order or a swallowed error fails by name here in CI. The
 * contract proves what the adapter answers, and the recordings pin the
 * commands on a real replica set.
 */
describe('member chat on the chat port (#6468 Part 4)', () => {
  beforeEach(() => {
    process.env.SUPPORT_CHAT_ENABLED = '1';
  });
  afterEach(() => {
    for (const name of ENV_KEYS) delete process.env[name];
    jest.restoreAllMocks();
  });

  /** A member with an in-app thread. */
  function member(fake: ReturnType<typeof makeFakes>, over: Row = {}) {
    const id = oid();
    const thread = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(id),
      gogocash_user_id: id,
      status: 'open',
      ...over,
    });
    return { id: String(id), thread, threadHex: String(thread._id) };
  }

  const seedInbound = (
    fake: ReturnType<typeof makeFakes>,
    who: { id: string; thread: Row },
    clientId: string,
    body: string,
    over: Row = {},
  ) =>
    fake.seedMessage({
      thread_id: who.thread._id,
      channel: 'in_app',
      provider_message_id: `in_app:${who.id}:${clientId}`,
      direction: 'inbound',
      body,
      kind: 'text',
      ...over,
    });

  describe('send', () => {
    it('asks the port for the key first, then stores through it with the thread as hex and the fields of the message', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const order: string[] = [];
      const original = fake.chatPort.insertMemberMessage.bind(fake.chatPort);
      const find = jest.spyOn(fake.chatPort, 'findMessageByProviderId');
      const insert = jest.spyOn(fake.chatPort, 'insertMemberMessage');
      find.mockImplementationOnce(async () => {
        order.push('find');
        return null;
      });
      insert.mockImplementationOnce(async (message) => {
        order.push('insert');
        return original(message);
      });
      const id = key();

      const { created } = await fake.chat.send(
        who.id,
        textMsg('Where is my cashback?', id.toUpperCase()),
      );

      expect(created).toBe(true);
      expect(order).toEqual(['find', 'insert']);
      expect(find).toHaveBeenCalledWith(`in_app:${who.id}:${id}`);
      expect(insert).toHaveBeenCalledTimes(1);
      expect(insert.mock.calls[0][0]).toStrictEqual({
        threadId: who.threadHex,
        providerMessageId: `in_app:${who.id}:${id}`,
        body: 'Where is my cashback?',
        kind: 'text',
        topic: null,
        context: null,
        outcome: null,
      });
    });

    it('stores a topic with its topic, a context with its id as hex and its snapshot, and an outcome with its outcome', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const order = fake.seedMissingOrder({
        user_id: new Types.ObjectId(who.id),
        status: 'pending',
        currency: 'THB',
        offer_snapshot: { name: 'A shop' },
      });
      const insert = jest.spyOn(fake.chatPort, 'insertMemberMessage');

      await fake.chat.send(who.id, {
        client_message_id: key(),
        kind: 'topic',
        topic: 'coupon',
      } as never);
      await fake.chat.send(who.id, {
        client_message_id: key(),
        kind: 'context',
        context: { type: 'missing_order', ref_id: String(order._id) },
      } as never);
      await fake.chat.send(who.id, {
        client_message_id: key(),
        kind: 'self_serve_outcome',
        outcome: 'need_help',
      } as never);

      const [topic, context, outcome] = insert.mock.calls.map(
        (call) => call[0],
      );
      expect(topic).toMatchObject({
        kind: 'topic',
        topic: 'coupon',
        context: null,
        outcome: null,
        body: 'Topic: Coupon',
      });
      expect(context).toMatchObject({
        kind: 'context',
        topic: null,
        outcome: null,
        context: {
          type: 'missing_order',
          refId: String(order._id),
          snapshot: expect.objectContaining({
            shop_name: 'A shop',
            source_status: 'pending',
            currency: 'THB',
          }),
        },
      });
      expect(typeof context.context?.refId).toBe('string');
      expect(outcome).toMatchObject({
        kind: 'self_serve_outcome',
        topic: null,
        context: null,
        outcome: 'need_help',
      });
    });

    it('replays an earlier request from the first read, and never stores', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const id = key();
      seedInbound(fake, who, id, 'Replay me');
      const insert = jest.spyOn(fake.chatPort, 'insertMemberMessage');

      const { created, result } = await fake.chat.send(
        who.id,
        textMsg('Replay me', id),
      );

      expect(created).toBe(false);
      expect(result.message).toMatchObject({ author: 'me', body: 'Replay me' });
      expect(insert).not.toHaveBeenCalled();
    });

    describe('when another request won the insert', () => {
      /** The first read finds nothing and the insert is answered `duplicate`. */
      async function lostRace(
        fake: ReturnType<typeof makeFakes>,
        winnerOf: (key: string) => Row,
        id: string,
        who: { id: string },
      ) {
        const winner = winnerOf(`in_app:${who.id}:${id}`);
        jest
          .spyOn(fake.chatPort, 'findMessageByProviderId')
          .mockResolvedValueOnce(null);
        const insert = jest
          .spyOn(fake.chatPort, 'insertMemberMessage')
          .mockResolvedValue({
            outcome: 'duplicate',
            winner: {
              _id: String(winner._id),
              thread_id: String(winner.thread_id),
              direction: String(winner.direction),
              body: String(winner.body),
              kind: winner.kind as string,
              topic: null,
              context: null,
              outcome: null,
              createdAt: winner.createdAt as Date,
            },
          });
        return insert;
      }

      it('replays the winner as the answer, with the code of a replay, and moves nothing', async () => {
        const fake = makeFakes();
        const who = member(fake);
        const id = key();
        const before = fake.messages.length;
        const status = fake.threads[0].status;
        const insert = await lostRace(
          fake,
          (providerId) =>
            seedInbound(fake, who, id, 'Same words', {
              provider_message_id: providerId,
            }),
          id,
          who,
        );
        const stored = fake.messages.length;

        const { created, result } = await fake.chat.send(
          who.id,
          textMsg('Same words', id),
        );

        expect(created).toBe(false);
        expect(result.message).toMatchObject({
          author: 'me',
          body: 'Same words',
        });
        expect(insert).toHaveBeenCalledTimes(1);
        // No status change, no auto-reply, no second message.
        expect(fake.messages).toHaveLength(stored);
        expect(stored).toBe(before + 1);
        expect(fake.threads[0].status).toBe(status);
      });

      it('refuses with 409 when the winner holds other words, another kind, another thread, or a staff direction', async () => {
        const cases: Array<
          [
            string,
            (
              providerId: string,
              who: { id: string },
              fake: ReturnType<typeof makeFakes>,
            ) => Row,
          ]
        > = [
          [
            'other words',
            (providerId, who, fake) =>
              seedInbound(fake, who as never, 'x', 'The other words', {
                provider_message_id: providerId,
              }),
          ],
          [
            'another kind',
            (providerId, who, fake) =>
              seedInbound(fake, who as never, 'x', 'Same words', {
                provider_message_id: providerId,
                kind: 'topic',
                topic: 'coupon',
              }),
          ],
          [
            'another thread',
            (providerId, _who, fake) =>
              fake.seedMessage({
                thread_id: new Types.ObjectId(),
                channel: 'in_app',
                provider_message_id: providerId,
                direction: 'inbound',
                body: 'Same words',
                kind: 'text',
              }),
          ],
          [
            'a staff direction',
            (providerId, who, fake) =>
              seedInbound(fake, who as never, 'x', 'Same words', {
                provider_message_id: providerId,
                direction: 'outbound',
              }),
          ],
        ];
        for (const [, winnerFor] of cases) {
          const fake = makeFakes();
          const who = member(fake);
          const id = key();
          await lostRace(
            fake,
            (providerId) => winnerFor(providerId, who, fake),
            id,
            who,
          );

          await expect(
            fake.chat.send(who.id, textMsg('Same words', id)),
          ).rejects.toMatchObject({
            status: 409,
            response: { code: 'IDEMPOTENCY_KEY_REUSED' },
          });
        }
      });

      it('lets the store s refusal escape as it is when the port throws it, with nothing else written and no 4xx', async () => {
        const fake = makeFakes();
        const who = member(fake);
        const refusal = Object.assign(new Error('E11000 duplicate key'), {
          code: 11000,
        });
        jest
          .spyOn(fake.chatPort, 'insertMemberMessage')
          .mockRejectedValue(refusal);
        const messages = fake.messages.length;
        const status = fake.threads[0].status;

        const outcome = await fake.chat
          .send(who.id, textMsg('Lost'))
          .catch((e) => e);

        expect(outcome).toBe(refusal);
        expect(outcome).not.toHaveProperty('status');
        expect(fake.messages).toHaveLength(messages);
        expect(fake.threads[0].status).toBe(status);
      });

      it('lets any other failure of the store escape as the same error', async () => {
        const fake = makeFakes();
        const who = member(fake);
        const down = new Error('the message store is down');
        jest
          .spyOn(fake.chatPort, 'insertMemberMessage')
          .mockRejectedValue(down);

        await expect(fake.chat.send(who.id, textMsg('Lost'))).rejects.toBe(
          down,
        );
      });
    });

    it('writes nothing when the first read fails', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const down = new Error('the message store is down');
      jest
        .spyOn(fake.chatPort, 'findMessageByProviderId')
        .mockRejectedValue(down);
      const insert = jest.spyOn(fake.chatPort, 'insertMemberMessage');

      await expect(fake.chat.send(who.id, textMsg('Hi'))).rejects.toBe(down);

      expect(insert).not.toHaveBeenCalled();
      expect(fake.messages).toHaveLength(0);
    });

    it('deletes the stored message through the port by its id as hex, and answers 409 SUPPORT_THREAD_GONE, when the thread went under the insert', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const original = fake.chatPort.insertMemberMessage.bind(fake.chatPort);
      jest
        .spyOn(fake.chatPort, 'insertMemberMessage')
        .mockImplementationOnce(async (message) => {
          const result = await original(message);
          fake.threads.splice(0); // the account was erased just now
          return result;
        });
      const remove = jest.spyOn(fake.chatPort, 'deleteMessage');

      await expect(
        fake.chat.send(who.id, textMsg('Erased')),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'SUPPORT_THREAD_GONE' },
      });

      expect(remove).toHaveBeenCalledTimes(1);
      expect(remove.mock.calls[0][0]).toMatch(/^[0-9a-f]{24}$/);
      expect(fake.messages).toHaveLength(0);
    });

    it('lets a failed delete escape as the same error, not the 409, and leaves the message', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const original = fake.chatPort.insertMemberMessage.bind(fake.chatPort);
      jest
        .spyOn(fake.chatPort, 'insertMemberMessage')
        .mockImplementationOnce(async (message) => {
          const result = await original(message);
          fake.threads.splice(0);
          return result;
        });
      const down = new Error('the message store is down');
      jest.spyOn(fake.chatPort, 'deleteMessage').mockRejectedValue(down);

      await expect(fake.chat.send(who.id, textMsg('Stuck'))).rejects.toBe(down);

      expect(fake.messages).toHaveLength(1);
    });
  });

  describe('listMessages', () => {
    it('reads one more than the page from the port, with the thread as hex and no cursor, and a cursor as a time and a hex id', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const page = jest.spyOn(fake.chatPort, 'listMessagePage');
      const row = seedInbound(fake, who, key(), 'one');
      const at = row.createdAt as Date;
      const cursor = encodeSupportCursor(at, String(row._id));

      await fake.chat.listMessages(who.id, {});
      await fake.chat.listMessages(who.id, { limit: '5', before: cursor });

      expect(page.mock.calls[0][0]).toStrictEqual({
        threadId: who.threadHex,
        before: null,
        limit: 31,
      });
      expect(page.mock.calls[1][0]).toStrictEqual({
        threadId: who.threadHex,
        before: { at, id: String(row._id) },
        limit: 6,
      });
    });

    it('reads the newer rows and the overlap together, each with the page limit, the overlap from two seconds behind the cursor', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const newer = jest.spyOn(fake.chatPort, 'listNewerMessages');
      const overlap = jest.spyOn(fake.chatPort, 'listOverlapMessages');
      const at = new Date('2026-11-15T05:00:00.000Z');
      const id = '64b200000000000000000032';

      await fake.chat.listMessages(who.id, {
        after: encodeSupportCursor(at, id),
        limit: '7',
      });

      expect(newer).toHaveBeenCalledTimes(1);
      expect(newer.mock.calls[0][0]).toStrictEqual({
        threadId: who.threadHex,
        after: { at, id },
        limit: 7,
      });
      expect(overlap).toHaveBeenCalledTimes(1);
      expect(overlap.mock.calls[0][0]).toStrictEqual({
        threadId: who.threadHex,
        before: { at, id },
        notBefore: new Date(at.getTime() - 2_000),
        limit: 7,
      });
    });

    it('starts both reads before either answers, so a failed first read does not stop the second from being sent', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const down = new Error('the message store is down');
      jest.spyOn(fake.chatPort, 'listNewerMessages').mockRejectedValue(down);
      const overlap = jest.spyOn(fake.chatPort, 'listOverlapMessages');

      await expect(
        fake.chat.listMessages(who.id, {
          after: encodeSupportCursor(new Date(), '64b200000000000000000032'),
        }),
      ).rejects.toBe(down);

      expect(overlap).toHaveBeenCalledTimes(1);
    });

    it('lists the overlap oldest first before the newer rows, and echoes the cursor when nothing is newer', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const base = Date.parse('2026-11-15T05:00:00.000Z');
      const rows = [-1500, -900, -300].map((offset, index) =>
        seedInbound(fake, who, key(), `row ${index}`, {
          createdAt: new Date(base + offset),
        }),
      );
      const cursorRow = seedInbound(fake, who, key(), 'cursor', {
        createdAt: new Date(base),
      });
      const after = encodeSupportCursor(new Date(base), String(cursorRow._id));

      const page = await fake.chat.listMessages(who.id, { after });

      expect(page.items.map((item) => item.body)).toEqual([
        'row 0',
        'row 1',
        'row 2',
      ]);
      expect(page.latest).toBe(after);
      expect(rows).toHaveLength(3);
    });

    it('makes no read through the port for a member with no thread', async () => {
      const fake = makeFakes();
      const page = jest.spyOn(fake.chatPort, 'listMessagePage');

      await expect(fake.chat.listMessages(String(oid()), {})).resolves.toEqual({
        items: [],
        next_before: null,
        latest: null,
      });

      expect(page).not.toHaveBeenCalled();
    });

    it('lets a failed page read escape as the same error', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const down = new Error('the message store is down');
      jest.spyOn(fake.chatPort, 'listMessagePage').mockRejectedValue(down);

      await expect(fake.chat.listMessages(who.id, {})).rejects.toBe(down);
    });
  });

  describe('markRead', () => {
    const at = new Date('2026-11-15T05:00:00.000Z');
    const id = '64b200000000000000000032';

    it('moves the position through the port with the thread as hex, the member, and the cursor as a time and a hex id', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const advance = jest.spyOn(fake.chatPort, 'advanceReadPosition');

      await fake.chat.markRead(who.id, encodeSupportCursor(at, id), {
        now: new Date(at.getTime() + 60_000),
      });

      expect(advance).toHaveBeenCalledTimes(1);
      expect(advance.mock.calls[0]).toStrictEqual([
        { id: who.threadHex, memberId: who.id },
        { at, id },
      ]);
    });

    it('clamps a cursor in the future to now and to no id', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const advance = jest.spyOn(fake.chatPort, 'advanceReadPosition');
      const now = new Date(at.getTime() - 3_600_000);

      await fake.chat.markRead(who.id, encodeSupportCursor(at, id), { now });

      expect(advance.mock.calls[0][1]).toStrictEqual({ at: now, id: null });
    });

    it('makes no write for a member with no thread, or for a bad cursor', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const advance = jest.spyOn(fake.chatPort, 'advanceReadPosition');

      await fake.chat.markRead(String(oid()), encodeSupportCursor(at, id));
      await expect(fake.chat.markRead(who.id, 'nope')).rejects.toMatchObject({
        status: 400,
      });

      expect(advance).not.toHaveBeenCalled();
    });

    it('lets a failed write escape as the same error', async () => {
      const fake = makeFakes();
      const who = member(fake);
      const down = new Error('the thread store is down');
      jest.spyOn(fake.chatPort, 'advanceReadPosition').mockRejectedValue(down);

      await expect(
        fake.chat.markRead(who.id, encodeSupportCursor(at, id), {
          now: new Date(at.getTime() + 1_000),
        }),
      ).rejects.toBe(down);
    });
  });
});

describe('late Messenger reply (#4273 slice 3, calls 1A 2B 3A 4A)', () => {
  const TH_ONLY: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  };
  const VN_ONLY: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['VN'] },
    countrySet: ['VN'],
  };
  const CLOSED_MESSAGE = 'Messenger 24-hour window has closed.';
  const TEXT = 'Your order was credited yesterday';

  beforeEach(() => {
    process.env.LINE_MESSAGING_CHANNEL_TOKEN = 'line-token';
    process.env.FACEBOOK_PAGE_ACCESS_TOKEN = 'page-token';
  });
  afterEach(() => {
    for (const key of ENV_KEYS) delete process.env[key];
    jest.restoreAllMocks();
  });

  function lateFixture(over: { member?: Row; thread?: Row } = {}) {
    const fake = makeFakes();
    const member = oid();
    fake.users.push({ _id: member, market: 'TH', ...over.member });
    const thread = fake.seedThread({
      channel: 'messenger',
      channel_user_id: 'PSID-late-1',
      gogocash_user_id: member,
      status: 'open',
      last_inbound_at: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      ...over.thread,
    });
    const providers = {
      pushLineText: jest.fn(async () => undefined),
      sendMessengerText: jest.fn(async () => undefined),
    };
    const send = (
      options: {
        access?: AdminGeoAccess | null;
        clientRequestId?: string;
        threadId?: string;
        now?: Date;
      } = {},
    ) =>
      fake.inbox.sendReply(
        options.threadId ?? String(thread._id),
        TEXT,
        { id: 'admin-1' },
        {
          providers,
          clientRequestId: options.clientRequestId,
          ...(options.now ? { now: options.now } : {}),
          ...(options.access === null
            ? {}
            : { access: options.access ?? HQ_ACCESS }),
        },
      );
    const outbound = (channel?: string) =>
      fake.messages.filter(
        (row) =>
          row.direction === 'outbound' && (!channel || row.channel === channel),
      );
    return { fake, member, thread, providers, send, outbound };
  }

  describe('with in-app chat on', () => {
    beforeEach(() => {
      process.env.SUPPORT_CHAT_ENABLED = '1';
    });

    it('creates the member in-app chat, delivers there, and records the reply on the Messenger chat', async () => {
      const { fake, member, thread, providers, send, outbound } = lateFixture();

      const result = await send();

      expect(result).toMatchObject({
        ok: true,
        duplicate: false,
        deliveryState: 'sent',
        deliveredVia: 'in_app',
      });
      const inApp = fake.threads.filter((row) => row.channel === 'in_app');
      expect(inApp).toHaveLength(1);
      expect(inApp[0]).toMatchObject({
        channel_user_id: String(member),
        gogocash_user_id: member,
      });
      expect(outbound('in_app')).toHaveLength(1);
      expect(outbound('in_app')[0]).toMatchObject({
        thread_id: inApp[0]._id,
        body: TEXT,
        delivery_kind: 'in_app',
        delivery_state: 'sent',
        sent_by_admin_id: 'admin-1',
      });
      expect(outbound('messenger')).toHaveLength(1);
      expect(outbound('messenger')[0]).toMatchObject({
        thread_id: thread._id,
        body: TEXT,
        delivery_kind: 'in_app',
        delivery_state: 'sent',
        sent_by_admin_id: 'admin-1',
      });
      expect(result.messageId).toBe(String(outbound('messenger')[0]._id));
      expect(fake.threads.find((row) => row === thread)?.status).toBe(
        'waiting_customer',
      );
      expect(providers.pushLineText).not.toHaveBeenCalled();
      expect(providers.sendMessengerText).not.toHaveBeenCalled();
      expect(fake.wakePush.notifyStaffReply).toHaveBeenCalledTimes(1);
      expect(fake.wakePush.notifyStaffReply.mock.calls[0][0]).toMatchObject({
        messageId: String(outbound('in_app')[0]._id),
      });
    });

    it('delivers to the member chat that already exists, without a second one', async () => {
      const { fake, member, send, outbound } = lateFixture();
      const existing = fake.seedThread({
        channel: 'in_app',
        channel_user_id: String(member),
        gogocash_user_id: member,
        status: 'open',
      });

      await send();

      expect(
        fake.threads.filter((row) => row.channel === 'in_app'),
      ).toHaveLength(1);
      expect(String(outbound('in_app')[0].thread_id)).toBe(
        String(existing._id),
      );
    });

    it('a retry with the same client_request_id answers duplicate and writes, sends and pushes nothing more', async () => {
      const { fake, send, outbound } = lateFixture();
      const key = '0b8a4a8e-6f4e-4c1e-9d59-3f7f6c1f2a10';

      const first = await send({ clientRequestId: key });
      const again = await send({ clientRequestId: key });

      expect(again).toMatchObject({
        duplicate: true,
        deliveredVia: 'in_app',
        messageId: first.messageId,
        providerMessageId: first.providerMessageId,
      });
      expect(outbound()).toHaveLength(2);
      expect(fake.wakePush.notifyStaffReply).toHaveBeenCalledTimes(1);
    });

    it('follows a merged account to the kept account (3A)', async () => {
      const kept = oid();
      const { fake, member, send, outbound } = lateFixture();
      fake.users.push({ _id: kept, market: 'TH' });
      fake.users.find((row) => row._id === member)!.merged_into_user_id = kept;

      const result = await send();

      expect(result.deliveredVia).toBe('in_app');
      const inApp = fake.threads.filter((row) => row.channel === 'in_app');
      expect(inApp).toHaveLength(1);
      expect(inApp[0]).toMatchObject({
        channel_user_id: String(kept),
        gogocash_user_id: kept,
      });
      expect(String(outbound('in_app')[0].thread_id)).toBe(
        String(inApp[0]._id),
      );
    });

    it('serves an admin whose market covers the member, never one that does not', async () => {
      const covered = lateFixture();
      await expect(covered.send({ access: TH_ONLY })).resolves.toMatchObject({
        deliveredVia: 'in_app',
      });

      const outside = lateFixture();
      await expect(outside.send({ access: VN_ONLY })).rejects.toMatchObject({
        status: 403,
        message: CLOSED_MESSAGE,
      });
      expect(outside.fake.messages).toEqual([]);
      expect(
        outside.fake.threads.filter((row) => row.channel === 'in_app'),
      ).toEqual([]);
    });

    it.each([
      ['an unlinked chat', { thread: { gogocash_user_id: null } }],
      ['an erased member', { member: { anonymized_at: new Date() } }],
      [
        'a merge pointer that cannot be followed',
        { member: { merged_into_user_id: 'not-an-id' } },
      ],
      ['a link stored as text', { thread: { gogocash_user_id: 'not-an-id' } }],
    ])(
      'refuses with the window 403 and writes nothing for %s',
      async (_name, over) => {
        const { fake, send } = lateFixture(over as never);

        await expect(send()).rejects.toMatchObject({
          status: 403,
          message: CLOSED_MESSAGE,
        });
        expect(fake.messages).toEqual([]);
        expect(fake.threads.filter((row) => row.channel === 'in_app')).toEqual(
          [],
        );
        expect(fake.wakePush.notifyStaffReply).not.toHaveBeenCalled();
      },
    );

    it('refuses with the window 403 when the caller passes no market scope', async () => {
      const { fake, send } = lateFixture();

      await expect(send({ access: null })).rejects.toMatchObject({
        status: 403,
        message: CLOSED_MESSAGE,
      });
      expect(fake.messages).toEqual([]);
    });

    it('marks nothing sent and leaves the Messenger chat waiting when the in-app write fails, and a retry delivers', async () => {
      const { fake, thread, send, outbound } = lateFixture();
      const key = '5f1d1c9e-8f0d-4f0e-8a54-0b3a3f6f1b22';
      const spy = jest
        .spyOn(fake.inbox, 'getOrCreateMemberThread')
        .mockRejectedValueOnce(new Error('boom'));

      await expect(send({ clientRequestId: key })).rejects.toThrow('boom');
      expect(outbound('in_app')).toHaveLength(0);
      expect(thread.status).toBe('open');

      spy.mockRestore();
      const retry = await send({ clientRequestId: key });

      expect(retry).toMatchObject({ duplicate: false, deliveredVia: 'in_app' });
      expect(outbound('in_app')).toHaveLength(1);
      expect(outbound('messenger')).toHaveLength(1);
      expect(outbound('messenger')[0].delivery_state).toBe('sent');
    });
  });

  describe('with in-app chat off', () => {
    it('pushes once to the newest linked LINE chat and records it on the Messenger chat only (4A)', async () => {
      const { fake, member, thread, providers, send, outbound } = lateFixture();
      const day = 24 * 60 * 60 * 1000;
      fake.seedThread({
        channel_user_id: 'U-line-oldest',
        gogocash_user_id: member,
        last_inbound_at: new Date(Date.now() - 9 * day),
      });
      const newest = fake.seedThread({
        channel_user_id: 'U-line-newest',
        gogocash_user_id: member,
        last_inbound_at: new Date(Date.now() - 1 * day),
      });
      fake.seedThread({
        channel_user_id: 'U-line-other-member',
        gogocash_user_id: oid(),
        last_inbound_at: new Date(),
      });

      const result = await send();

      expect(result).toMatchObject({
        ok: true,
        duplicate: false,
        deliveryState: 'sent',
        deliveredVia: 'line_oa',
      });
      expect(providers.pushLineText).toHaveBeenCalledTimes(1);
      expect(providers.pushLineText).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'U-line-newest', text: TEXT }),
      );
      expect(providers.sendMessengerText).not.toHaveBeenCalled();
      expect(outbound()).toHaveLength(1);
      expect(outbound()[0]).toMatchObject({
        channel: 'messenger',
        thread_id: thread._id,
        delivery_kind: 'line_push',
        delivery_state: 'sent',
      });
      expect(String(newest._id)).not.toBe(String(outbound()[0].thread_id));
      expect(fake.threads.find((row) => row === thread)?.status).toBe(
        'waiting_customer',
      );
      expect(fake.threads.filter((row) => row.channel === 'in_app')).toEqual(
        [],
      );
    });

    it('a retry answers duplicate through the same route and pushes nothing more', async () => {
      const { fake, member, providers, send, outbound } = lateFixture();
      fake.seedThread({
        channel_user_id: 'U-line-1',
        gogocash_user_id: member,
      });
      const key = '9c3f2c1e-7a0d-4e0e-b1a4-6d3f3f6f1c33';

      const first = await send({ clientRequestId: key });
      const again = await send({ clientRequestId: key });

      expect(again).toMatchObject({
        duplicate: true,
        deliveredVia: 'line_oa',
        messageId: first.messageId,
      });
      expect(providers.pushLineText).toHaveBeenCalledTimes(1);
      expect(outbound()).toHaveLength(1);
    });

    it('follows a merged account to the kept account LINE chat (3A)', async () => {
      const kept = oid();
      const { fake, member, providers, send } = lateFixture();
      fake.users.push({ _id: kept, market: 'TH' });
      fake.users.find((row) => row._id === member)!.merged_into_user_id = kept;
      fake.seedThread({
        channel_user_id: 'U-line-old-account',
        gogocash_user_id: member,
      });
      fake.seedThread({
        channel_user_id: 'U-line-kept-account',
        gogocash_user_id: kept,
      });

      await send();

      expect(providers.pushLineText).toHaveBeenCalledTimes(1);
      expect(providers.pushLineText).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'U-line-kept-account' }),
      );
    });

    it('keeps the window 403 when the member has no LINE chat, and writes nothing', async () => {
      const { fake, providers, send } = lateFixture();

      await expect(send()).rejects.toMatchObject({
        status: 403,
        message: CLOSED_MESSAGE,
      });
      expect(fake.messages).toEqual([]);
      expect(providers.pushLineText).not.toHaveBeenCalled();
    });

    it('marks the record failed and throws when the push fails, and a retry pushes again', async () => {
      const { fake, member, providers, send, outbound } = lateFixture();
      fake.seedThread({
        channel_user_id: 'U-line-1',
        gogocash_user_id: member,
      });
      const key = 'a1b2c3d4-7a0d-4e0e-b1a4-6d3f3f6f1c44';
      providers.pushLineText.mockRejectedValueOnce(new Error('line down'));

      await expect(send({ clientRequestId: key })).rejects.toThrow('line down');
      expect(outbound()[0].delivery_state).toBe('failed');

      const retry = await send({ clientRequestId: key });

      expect(retry).toMatchObject({
        duplicate: false,
        deliveredVia: 'line_oa',
      });
      expect(providers.pushLineText).toHaveBeenCalledTimes(2);
      expect(outbound()).toHaveLength(1);
      expect(outbound()[0].delivery_state).toBe('sent');
    });
  });

  describe('a retry of a failed reply goes out only the way it was claimed', () => {
    const KEY = 'd7e8f9a0-7a0d-4e0e-b1a4-6d3f3f6f1c55';
    const DAY = 24 * 60 * 60 * 1000;
    const LEFT_LINE =
      'Not sent again: the earlier try went by LINE and may have reached the member. A retry would now go another way and could reach them twice.';
    const LEFT_MESSENGER =
      'Not sent again: the earlier try went by Messenger and may have reached the member. A retry would now go another way and could reach them twice.';
    const LEFT_IN_APP =
      "Not sent again: the earlier try in the member's app chat failed, so they have not seen this reply. A retry would now go another way, so send it as a new reply.";
    // Both inbox pages show a refusal with no code by its words. With
    // IDEMPOTENCY_KEY_REUSED the old panel would say "submitted with
    // different text ... Edit the reply", and an edit sends it again.
    async function expectRouteChanged(
      attempt: Promise<unknown>,
      words: string,
    ) {
      await expect(attempt).rejects.toMatchObject({
        status: 409,
        message: words,
      });
      await expect(attempt).rejects.not.toHaveProperty('response.code');
    }
    const lineRetryKeys = (calls: unknown[][]) =>
      calls.map((call) => (call[0] as { retryKey?: string }).retryKey);

    it('refuses a failed LINE push retried after in-app chat was switched on, then pushes it again under its own retry key once it is off', async () => {
      const { fake, member, thread, providers, send, outbound } = lateFixture();
      fake.seedThread({
        channel_user_id: 'U-line-1',
        gogocash_user_id: member,
      });
      // A timeout after LINE accepted the push fails the same way.
      providers.pushLineText.mockRejectedValueOnce(new Error('line timeout'));
      await expect(send({ clientRequestId: KEY })).rejects.toThrow(
        'line timeout',
      );

      process.env.SUPPORT_CHAT_ENABLED = '1';
      await expectRouteChanged(send({ clientRequestId: KEY }), LEFT_LINE);

      expect(fake.threads.filter((row) => row.channel === 'in_app')).toEqual(
        [],
      );
      expect(outbound()).toHaveLength(1);
      expect(outbound()[0]).toMatchObject({
        channel: 'messenger',
        delivery_kind: 'line_push',
        delivery_state: 'failed',
      });
      expect(providers.pushLineText).toHaveBeenCalledTimes(1);
      expect(fake.wakePush.notifyStaffReply).not.toHaveBeenCalled();
      expect(thread.status).toBe('open');

      delete process.env.SUPPORT_CHAT_ENABLED;
      const retry = await send({ clientRequestId: KEY });
      const again = await send({ clientRequestId: KEY });

      expect(retry).toMatchObject({
        duplicate: false,
        deliveredVia: 'line_oa',
      });
      expect(again).toMatchObject({
        duplicate: true,
        deliveredVia: 'line_oa',
        messageId: retry.messageId,
      });
      expect(providers.pushLineText).toHaveBeenCalledTimes(2);
      const [first, second] = lineRetryKeys(providers.pushLineText.mock.calls);
      expect(first).toEqual(expect.any(String));
      expect(second).toBe(first);
      expect(outbound()).toHaveLength(1);
      expect(outbound()[0]).toMatchObject({
        delivery_kind: 'line_push',
        delivery_state: 'sent',
      });

      // A sent reply answers from its record, whatever route a send would
      // take now: in-app chat on again is no refusal and no second send.
      process.env.SUPPORT_CHAT_ENABLED = '1';
      await expect(send({ clientRequestId: KEY })).resolves.toMatchObject({
        duplicate: true,
        deliveredVia: 'line_oa',
        messageId: retry.messageId,
      });
      expect(fake.threads.filter((row) => row.channel === 'in_app')).toEqual(
        [],
      );
      expect(providers.pushLineText).toHaveBeenCalledTimes(2);
    });

    it('refuses the same way when another request claimed the reply first and its failed claim is read back', async () => {
      const { fake, member, providers, send, outbound } = lateFixture();
      fake.seedThread({
        channel_user_id: 'U-line-1',
        gogocash_user_id: member,
      });
      providers.pushLineText.mockRejectedValueOnce(new Error('line timeout'));
      await expect(send({ clientRequestId: KEY })).rejects.toThrow(
        'line timeout',
      );

      process.env.SUPPORT_CHAT_ENABLED = '1';
      // The first read misses the claim, as when another request's insert
      // lands just after it: the insert then collides, and the claim is read
      // back.
      jest
        .spyOn(MongoSupportInboxSendAdapter.prototype, 'findClaim')
        .mockResolvedValueOnce(null);
      await expectRouteChanged(send({ clientRequestId: KEY }), LEFT_LINE);

      expect(fake.threads.filter((row) => row.channel === 'in_app')).toEqual(
        [],
      );
      expect(outbound()).toHaveLength(1);
      expect(outbound()[0]).toMatchObject({
        delivery_kind: 'line_push',
        delivery_state: 'failed',
      });
      expect(providers.pushLineText).toHaveBeenCalledTimes(1);
    });

    it('refuses a failed LINE push retried after the member wrote on Messenger again, and sends nothing there', async () => {
      const { fake, member, thread, providers, send, outbound } = lateFixture();
      fake.seedThread({
        channel_user_id: 'U-line-1',
        gogocash_user_id: member,
      });
      providers.pushLineText.mockRejectedValueOnce(new Error('line timeout'));
      await expect(send({ clientRequestId: KEY })).rejects.toThrow(
        'line timeout',
      );

      // The member writes on Messenger: the 24-hour window is open again.
      thread.last_inbound_at = new Date();
      await expectRouteChanged(send({ clientRequestId: KEY }), LEFT_LINE);

      expect(providers.sendMessengerText).not.toHaveBeenCalled();
      expect(providers.pushLineText).toHaveBeenCalledTimes(1);
      expect(outbound()).toHaveLength(1);
      expect(outbound()[0]).toMatchObject({
        delivery_kind: 'line_push',
        delivery_state: 'failed',
      });
    });

    it('refuses a failed Messenger send retried after the window closed, instead of rerouting it in-app', async () => {
      process.env.SUPPORT_CHAT_ENABLED = '1';
      const { fake, providers, send, outbound } = lateFixture({
        thread: { last_inbound_at: new Date() },
      });
      providers.sendMessengerText.mockRejectedValueOnce(
        new Error('meta timeout'),
      );
      await expect(send({ clientRequestId: KEY })).rejects.toThrow(
        'meta timeout',
      );
      expect(outbound()[0]).toMatchObject({
        delivery_kind: 'messenger_send',
        delivery_state: 'failed',
      });

      // Two days on, the 24-hour window has closed.
      await expectRouteChanged(
        send({ clientRequestId: KEY, now: new Date(Date.now() + 2 * DAY) }),
        LEFT_MESSENGER,
      );

      expect(fake.threads.filter((row) => row.channel === 'in_app')).toEqual(
        [],
      );
      expect(outbound()).toHaveLength(1);
      expect(outbound()[0]).toMatchObject({
        delivery_kind: 'messenger_send',
        delivery_state: 'failed',
      });
      expect(providers.sendMessengerText).toHaveBeenCalledTimes(1);
      expect(fake.wakePush.notifyStaffReply).not.toHaveBeenCalled();
    });

    it('refuses a failed in-app try retried after in-app chat was switched off, in words that say the member has not seen it, and a new reply then goes out once by LINE', async () => {
      process.env.SUPPORT_CHAT_ENABLED = '1';
      const { fake, member, providers, send, outbound } = lateFixture();
      fake.seedThread({
        channel_user_id: 'U-line-1',
        gogocash_user_id: member,
      });
      jest
        .spyOn(fake.inbox, 'getOrCreateMemberThread')
        .mockRejectedValueOnce(new Error('boom'));
      await expect(send({ clientRequestId: KEY })).rejects.toThrow('boom');
      expect(outbound()).toHaveLength(1);
      expect(outbound()[0]).toMatchObject({
        channel: 'messenger',
        delivery_kind: 'in_app',
        delivery_state: 'failed',
      });

      delete process.env.SUPPORT_CHAT_ENABLED;
      await expectRouteChanged(send({ clientRequestId: KEY }), LEFT_IN_APP);

      expect(providers.pushLineText).not.toHaveBeenCalled();
      expect(outbound()).toHaveLength(1);
      expect(outbound()[0]).toMatchObject({
        delivery_kind: 'in_app',
        delivery_state: 'failed',
      });

      // As the words say: sent as a new reply, it goes out once, by LINE.
      const fresh = await send({
        clientRequestId: 'e1f2a3b4-7a0d-4e0e-b1a4-6d3f3f6f1c66',
      });
      expect(fresh).toMatchObject({
        duplicate: false,
        deliveredVia: 'line_oa',
      });
      expect(providers.pushLineText).toHaveBeenCalledTimes(1);
    });

    it('answers a reply still in flight as a duplicate by its own route, even when a send would now go another way', async () => {
      process.env.SUPPORT_CHAT_ENABLED = '1';
      const { fake, thread, providers, send, outbound } = lateFixture();
      fake.seedMessage({
        thread_id: thread._id,
        channel: 'messenger',
        provider_message_id: `out:${String(thread._id)}:${KEY}`,
        provider_retry_key: 'retry-key-1',
        direction: 'outbound',
        body: TEXT,
        kind: 'text',
        delivery_kind: 'line_push',
        delivery_state: 'pending',
      });

      await expect(send({ clientRequestId: KEY })).resolves.toMatchObject({
        duplicate: true,
        deliveryState: 'pending',
        deliveredVia: 'line_oa',
      });
      expect(fake.threads.filter((row) => row.channel === 'in_app')).toEqual(
        [],
      );
      expect(providers.pushLineText).not.toHaveBeenCalled();
      expect(outbound()).toHaveLength(1);
    });

    it.each([
      ['a kind the router no longer picks (line_reply)', 'line_reply'],
      ['a kind this module does not know', 'sms_send'],
      ['a kind that names an object property (constructor)', 'constructor'],
      ['no stored kind', undefined],
    ])(
      'still retries a failed claim on the chat own channel when it carries %s',
      async (_name, kind) => {
        const fake = makeFakes();
        const providers = {
          pushLineText: jest.fn(async () => undefined),
          sendMessengerText: jest.fn(async () => undefined),
        };
        const line = fake.seedThread({ channel_user_id: 'U-line-retry' });
        fake.seedMessage({
          thread_id: line._id,
          channel: 'line_oa',
          provider_message_id: `out:${String(line._id)}:${KEY}`,
          provider_retry_key: 'retry-key-1',
          direction: 'outbound',
          body: TEXT,
          kind: 'text',
          ...(kind ? { delivery_kind: kind } : {}),
          delivery_state: 'failed',
        });

        const result = await fake.inbox.sendReply(
          String(line._id),
          TEXT,
          { id: 'admin-1' },
          { providers, clientRequestId: KEY, access: HQ_ACCESS },
        );

        expect(result).toMatchObject({
          duplicate: false,
          deliveryState: 'sent',
        });
        expect(result.deliveredVia).toBeUndefined();
        expect(providers.pushLineText).toHaveBeenCalledTimes(1);
        expect(providers.pushLineText).toHaveBeenCalledWith(
          expect.objectContaining({
            to: 'U-line-retry',
            retryKey: 'retry-key-1',
          }),
        );
      },
    );
  });

  it('keeps the window 403 for a Messenger chat with a closed window when nothing can carry the reply, flag on or off', async () => {
    const { fake, send } = lateFixture({ thread: { gogocash_user_id: null } });

    await expect(send()).rejects.toMatchObject({
      status: 403,
      message: CLOSED_MESSAGE,
    });
    expect(fake.messages).toEqual([]);
  });

  describe('deliveredVia on ordinary sends', () => {
    it('is absent when the reply goes to the chat own channel, so today answer is unchanged', async () => {
      process.env.SUPPORT_CHAT_ENABLED = '1';
      const fake = makeFakes();
      const member = oid();
      const providers = {
        pushLineText: jest.fn(async () => undefined),
        sendMessengerText: jest.fn(async () => undefined),
      };
      const messenger = fake.seedThread({
        channel: 'messenger',
        channel_user_id: 'PSID-open',
        gogocash_user_id: member,
        last_inbound_at: new Date(),
      });
      const line = fake.seedThread({ channel_user_id: 'U-line-open' });
      const inApp = fake.seedThread({
        channel: 'in_app',
        channel_user_id: String(member),
        gogocash_user_id: member,
      });
      const via = async (thread: Row) =>
        (
          await fake.inbox.sendReply(
            String(thread._id),
            TEXT,
            { id: 'admin-1' },
            { providers, access: HQ_ACCESS },
          )
        ).deliveredVia;

      await expect(via(messenger)).resolves.toBeUndefined();
      await expect(via(line)).resolves.toBeUndefined();
      await expect(via(inApp)).resolves.toBeUndefined();
      expect(providers.sendMessengerText).toHaveBeenCalledTimes(1);
      expect(providers.pushLineText).toHaveBeenCalledTimes(1);
      expect(
        fake.threads.filter((row) => row.channel === 'in_app'),
      ).toHaveLength(1);
    });
  });

  it('logs no message words and no LINE or Messenger id', async () => {
    process.env.SUPPORT_CHAT_ENABLED = '1';
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((message: unknown) => {
          lines.push(String(message));
        });
    }
    const inApp = lateFixture();
    await inApp.send();
    delete process.env.SUPPORT_CHAT_ENABLED;
    const line = lateFixture();
    line.fake.seedThread({
      channel_user_id: 'U-line-logged',
      gogocash_user_id: line.member,
    });
    await line.send();

    const all = lines.join('\n');
    expect(all).toContain('support.late_messenger_reply');
    expect(all).not.toContain(TEXT);
    expect(all).not.toContain('credited');
    expect(all).not.toContain('PSID-late-1');
    expect(all).not.toContain('U-line-logged');
  });
});

describe('admin close / read (SupportInboxService)', () => {
  afterEach(() => {
    for (const name of ENV_KEYS) delete process.env[name];
  });

  it('closes an in-app thread once, with one system line the member sees', async () => {
    const fake = makeFakes();
    const member = oid();
    const thread = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(member),
      gogocash_user_id: member,
      status: 'waiting_customer',
    });

    const first = await fake.inbox.closeThread(String(thread._id), 'admin-7');
    const second = await fake.inbox.closeThread(String(thread._id), 'admin-8');

    expect(first).toMatchObject({ ok: true, alreadyClosed: false });
    expect(second).toMatchObject({ ok: true, alreadyClosed: true });
    expect(fake.threads[0]).toMatchObject({
      status: 'closed',
      closed_by_admin_id: 'admin-7',
      resolved_via: 'staff',
    });
    const lines = fake.messages.filter((row) => row.kind === 'system');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      direction: 'outbound',
      system_code: 'closed',
      sent_by_admin_id: null,
      delivery_kind: 'in_app',
    });

    const page = await fake.chat.listMessages(String(member), {});
    expect(page.items[0]).toMatchObject({
      author: 'system',
      kind: 'system',
      system_code: 'closed',
      body: 'Conversation closed',
    });
  });

  it('marks a LINE thread closed without writing a message (no paid-row lookalike)', async () => {
    const fake = makeFakes();
    const thread = fake.seedThread({
      channel: 'line_oa',
      channel_user_id: 'U9',
    });
    await fake.inbox.closeThread(String(thread._id), 'admin-1');
    expect(fake.threads[0].status).toBe('closed');
    expect(fake.messages).toEqual([]);
  });

  it('404s an unknown thread id', async () => {
    const fake = makeFakes();
    await expect(
      fake.inbox.closeThread(String(oid()), 'admin-1'),
    ).rejects.toMatchObject({ status: 404 });
    await expect(fake.inbox.markThreadRead('nope')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('marks staff read monotonically', async () => {
    const fake = makeFakes();
    const thread = fake.seedThread({ channel: 'in_app' });
    const later = new Date('2026-09-27T10:00:00Z');
    await fake.inbox.markThreadRead(String(thread._id), { now: later });
    await fake.inbox.markThreadRead(String(thread._id), {
      now: new Date('2026-09-27T09:00:00Z'),
    });
    expect(fake.threads[0].staff_last_read_at).toEqual(later);
  });
});

/* -------------------------------------------------------------------------- */
/* In-memory Mongo fakes                                                       */
/* -------------------------------------------------------------------------- */

function getPath(row: Row, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value && typeof value === 'object' ? (value as Row)[key] : undefined,
      row,
    );
}

function comparable(value: unknown): unknown {
  if (value instanceof Date) return value.getTime();
  if (value instanceof Types.ObjectId) return String(value);
  return value;
}

function same(a: unknown, b: unknown): boolean {
  if (b === null) return a === null || a === undefined;
  return comparable(a) === comparable(b);
}

function matchesCondition(value: unknown, condition: unknown): boolean {
  if (
    condition &&
    typeof condition === 'object' &&
    !(condition instanceof Date) &&
    !(condition instanceof Types.ObjectId) &&
    Object.keys(condition as Row).some((key) => key.startsWith('$'))
  ) {
    return Object.entries(condition as Row).every(([op, arg]) => {
      const left = comparable(value) as number;
      const right = comparable(arg) as number;
      switch (op) {
        case '$in':
          return (arg as unknown[]).some((item) => same(value, item));
        case '$nin':
          return !(arg as unknown[]).some((item) => same(value, item));
        case '$ne':
          return !same(value, arg);
        case '$gt':
          return value !== undefined && value !== null && left > right;
        case '$gte':
          return value !== undefined && value !== null && left >= right;
        case '$lt':
          return value !== undefined && value !== null && left < right;
        case '$lte':
          return value !== undefined && value !== null && left <= right;
        case '$exists':
          return (value !== undefined) === Boolean(arg);
        default:
          throw new Error(`fake: unsupported operator ${op}`);
      }
    });
  }
  return same(value, condition);
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    return matchesCondition(getPath(row, key), condition);
  });
}

function applyUpdate(row: Row, update: Row) {
  const hasOperators = Object.keys(update).some((key) => key.startsWith('$'));
  if (!hasOperators) {
    Object.assign(row, update);
    return;
  }
  Object.assign(row, (update.$set as Row) ?? {});
  for (const key of Object.keys((update.$unset as Row) ?? {})) delete row[key];
  for (const [key, value] of Object.entries((update.$max as Row) ?? {})) {
    const current = row[key];
    if (
      current === undefined ||
      current === null ||
      (comparable(value) as number) > (comparable(current) as number)
    ) {
      row[key] = value;
    }
  }
}

function sortRows(rows: Row[], sort: Record<string, 1 | -1>): Row[] {
  return [...rows].sort((a, b) => {
    for (const [key, dir] of Object.entries(sort)) {
      const left = comparable(a[key]) as number | string;
      const right = comparable(b[key]) as number | string;
      if (left < right) return -dir;
      if (left > right) return dir;
    }
    return 0;
  });
}

function hydrate(store: Row[], row: Row) {
  const doc: Row = { ...row };
  Object.defineProperty(doc, 'save', {
    enumerable: false,
    value: async () => {
      Object.assign(row, doc);
      return doc;
    },
  });
  return doc as Row & { save: () => Promise<Row> };
}

class FakeQuery<T> implements PromiseLike<T> {
  private sortSpec?: Record<string, 1 | -1>;
  private limitN?: number;
  private asLean = false;

  constructor(
    private readonly store: Row[],
    private readonly pick: (lean: boolean) => Row[] | Row | null,
    private readonly many: boolean,
  ) {}

  sort(spec: Record<string, 1 | -1>) {
    this.sortSpec = spec;
    return this;
  }
  limit(n: number) {
    this.limitN = n;
    return this;
  }
  select() {
    return this;
  }
  lean() {
    this.asLean = true;
    return this;
  }

  private run(): T {
    const picked = this.pick(this.asLean);
    if (!this.many) return picked as T;
    let rows = picked as Row[];
    if (this.sortSpec) rows = sortRows(rows, this.sortSpec);
    if (this.limitN !== undefined) rows = rows.slice(0, this.limitN);
    return rows.map((row) =>
      this.asLean ? { ...row } : hydrate(this.store, row),
    ) as T;
  }

  then<R1 = T, R2 = never>(
    onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
    onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return Promise.resolve()
      .then(() => this.run())
      .then(onFulfilled, onRejected);
  }
}

function fakeModel(
  store: Row[],
  options: { unique?: string[][]; failIndexes?: boolean } = {},
) {
  const one = (row: Row | undefined, lean: boolean) =>
    row ? (lean ? { ...row } : hydrate(store, row)) : null;
  const violatesUnique = (doc: Row, except?: Row) =>
    (options.unique ?? []).some((fields) =>
      store.some(
        (row) =>
          row !== except &&
          fields.every((field) => same(row[field], doc[field])),
      ),
    );
  return {
    collection: {
      createIndex: async () => {
        if (options.failIndexes) {
          throw Object.assign(new Error('index build failed'), { code: 11000 });
        }
        return 'ok';
      },
    },
    find: (filter: Row = {}) =>
      new FakeQuery<Row[]>(
        store,
        () => store.filter((row) => matches(row, filter)),
        true,
      ),
    findOne: (filter: Row = {}) =>
      new FakeQuery<Row | null>(
        store,
        (lean) =>
          one(
            store.find((row) => matches(row, filter)),
            lean,
          ),
        false,
      ),
    findById: (id: unknown) =>
      new FakeQuery<Row | null>(
        store,
        (lean) =>
          one(
            store.find((row) => String(row._id) === String(id)),
            lean,
          ),
        false,
      ),
    findOneAndUpdate: (filter: Row, update: Row, opts?: { upsert?: boolean }) =>
      new FakeQuery<Row | null>(
        store,
        (lean) => {
          let row = store.find((item) => matches(item, filter));
          if (!row && opts?.upsert) {
            row = {
              _id: oid(),
              createdAt: new Date(),
              ...((update.$setOnInsert as Row) ?? {}),
            };
            if (violatesUnique(row)) {
              throw Object.assign(new Error('dup'), { code: 11000 });
            }
            store.push(row);
            applyUpdate(row, { ...update, $setOnInsert: undefined });
          } else if (row) {
            applyUpdate(row, update);
          }
          return one(row, lean);
        },
        false,
      ),
    updateOne: async (filter: Row, update: Row) => {
      const row = store.find((item) => matches(item, filter));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      applyUpdate(row, update);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    create: async (doc: Row) => {
      if (violatesUnique(doc)) {
        throw Object.assign(new Error('dup'), { code: 11000 });
      }
      const row: Row = { _id: oid(), createdAt: new Date(), ...doc };
      store.push(row);
      return hydrate(store, row);
    },
    deleteOne: async (filter: Row) => {
      const index = store.findIndex((row) => matches(row, filter));
      if (index < 0) return { deletedCount: 0 };
      store.splice(index, 1);
      return { deletedCount: 1 };
    },
    countDocuments: async (filter: Row = {}, opts?: { limit?: number }) => {
      const n = store.filter((row) => matches(row, filter)).length;
      return opts?.limit ? Math.min(n, opts.limit) : n;
    },
  };
}

function makeFakes(options: { failIndexes?: boolean } = {}) {
  const threads: Row[] = [];
  const messages: Row[] = [];
  const users: Row[] = [];
  const missingOrders: Row[] = [];
  const withdraws: Row[] = [];

  const threadModel = fakeModel(threads, {
    unique: [['channel', 'channel_user_id']],
    failIndexes: options.failIndexes,
  });
  const messageModel = fakeModel(messages, {
    unique: [['channel', 'provider_message_id']],
  });
  const userModel = fakeModel(users);
  const conversionModel = fakeModel([]);
  const missingOrderModel = fakeModel(missingOrders);
  const withdrawModel = fakeModel(withdraws);

  const wakePush = {
    notifyStaffReply: jest.fn(async (_input: Row) => 'sent' as const),
  };

  const inbox = new SupportInboxService(
    new MongoSupportInboxMemberAdapter(userModel as never),
    new MongoSupportInboxMemberRecordsAdapter(
      missingOrderModel as never,
      undefined as never,
      conversionModel as never,
    ),
    new MongoSupportLineAutoAckAdapter(
      threadModel as never,
      messageModel as never,
      userModel as never,
    ),
    new MongoSupportInboxListAdapter(threadModel as never, userModel as never),
    new MongoSupportInboxThreadAdapter(
      threadModel as never,
      messageModel as never,
      userModel as never,
    ),
    new MongoSupportInboxSendAdapter(
      threadModel as never,
      messageModel as never,
    ),
    new MongoSupportInboxStoreAdapter(
      threadModel as never,
      messageModel as never,
    ),
    wakePush as never,
  );

  const contexts = new SupportChatContextService(
    new MongoSupportInboxMemberRecordsAdapter(
      missingOrderModel as never,
      withdrawModel as never,
      undefined as never,
    ),
  );
  const chatPort = new MongoSupportChatAdapter(
    threadModel as never,
    messageModel as never,
  );
  const chat = new SupportChatService(
    new MongoSupportInboxMemberAdapter(userModel as never),
    inbox,
    contexts,
    chatPort,
  );

  const seedMissingOrder = (over: Row) => {
    const row: Row = { _id: oid(), createdAt: new Date(), ...over };
    missingOrders.push(row);
    return row;
  };
  const seedWithdraw = (over: Row) => {
    const row: Row = { _id: oid(), createdAt: new Date(), ...over };
    withdraws.push(row);
    return row;
  };

  const seedThread = (over: Row = {}) => {
    const row: Row = {
      _id: oid(),
      channel: 'line_oa',
      channel_user_id: `U-${String(oid())}`,
      gogocash_user_id: null,
      linked_how: null,
      status: 'open',
      last_inbound_at: new Date(),
      last_message_at: new Date(),
      createdAt: new Date(),
      ...over,
    };
    threads.push(row);
    return row;
  };

  const seedMessage = (over: Row) => {
    const row: Row = {
      _id: oid(),
      createdAt: new Date(),
      sent_by_admin_id: null,
      ...over,
    };
    messages.push(row);
    return row;
  };

  return {
    inbox,
    chat,
    chatPort,
    wakePush,
    seedMissingOrder,
    seedWithdraw,
    threads,
    messages,
    users,
    missingOrders,
    withdraws,
    models: {
      threadModel,
      messageModel,
      userModel,
      missingOrderModel,
      withdrawModel,
    },
    seedThread,
    seedMessage,
  };
}
