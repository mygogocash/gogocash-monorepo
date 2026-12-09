import { HttpException, Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import type {
  SupportChatMessage,
  SupportChatPort,
  SupportChatStatusRule,
  SupportChatThread,
} from './support-chat.port';
import { SupportChatService } from './support-chat.service';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * #6468 Part 5: `SupportChatService` against a stub `SupportChatPort`, which
 * sees every argument the service hands over. The contract proves what an
 * adapter answers; the recordings prove what a client sees. This pins the
 * service's half: which status rule a message gives, the windows and caps it
 * passes, the order of the calls, and what it does with a named `duplicate`, a
 * `null` thread and a store failure.
 */

const MEMBER = '64b000000000000000000001';
const THREAD = '64b100000000000000000001';
const INBOUND = '64b200000000000000000001';
const CLAIM = '64b300000000000000000001';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const thread = (over: Partial<SupportChatThread> = {}): SupportChatThread => ({
  _id: THREAD,
  gogocash_user_id: MEMBER,
  status: 'open',
  last_message_at: new Date(NOW.getTime() - 60_000),
  staff_last_read_at: null,
  support_blocked: false,
  ...over,
});

const message = (
  over: Partial<SupportChatMessage> = {},
): SupportChatMessage => ({
  _id: INBOUND,
  thread_id: THREAD,
  direction: 'inbound',
  body: 'Hello',
  kind: 'text',
  createdAt: NOW,
  ...over,
});

function setup() {
  const port = {
    findMemberThread: jest.fn(async () => thread() as SupportChatThread | null),
    countUnreadMessages: jest.fn(async (_query: unknown) => 0),
    countMemberMessagesSince: jest.fn(async (_query: unknown) => 0),
    findMessageByProviderId: jest.fn(async () => null),
    insertMemberMessage: jest.fn(async () => ({
      outcome: 'inserted' as const,
      message: message(),
    })),
    deleteMessage: jest.fn(async () => true),
    applyMemberMessage: jest.fn(
      async (
        _threadId: string,
        _rule: SupportChatStatusRule,
        _stamp: unknown,
      ) => thread() as SupportChatThread | null,
    ),
    claimAutoAck: jest.fn(async (_query: unknown) => true),
    insertAutoReply: jest.fn(async (_reply: unknown) => ({
      outcome: 'inserted' as const,
      message: message({ direction: 'outbound', kind: 'auto_reply' }),
    })),
    extendThreadActivity: jest.fn(async (_query: unknown) => true),
  };
  const inbox = {
    requireSupportStorageReady: jest.fn(async () => undefined),
    getOrCreateMemberThread: jest.fn(async () => ({
      _id: new Types.ObjectId(THREAD),
    })),
  };
  const contexts = {
    resolve: jest.fn(async () => ({
      refId: new Types.ObjectId(CLAIM),
      snapshot: {
        shop_name: 'Synthetic Shop',
        source_status: 'under_review',
        amount_minor: 100,
        currency: 'THB',
        occurred_at: null,
      },
    })),
  };
  const users = {
    findById: () => ({
      select: () => ({ lean: async () => ({ locale: 'en' }) }),
    }),
  };
  const chat = new SupportChatService(
    new MongoSupportInboxMemberAdapter(users as never),
    inbox as never,
    contexts as never,
    port as unknown as SupportChatPort,
  );
  return { chat, port, inbox, contexts };
}

const text = (body = 'Hello') => ({
  client_message_id: '00000000-0000-4000-8000-000000000001',
  kind: 'text',
  body,
});
const send = (
  chat: SupportChatService,
  dto: Record<string, unknown> = text(),
) => chat.send(MEMBER, dto as never, { now: NOW });

/** Every Nest level on the prototype, silenced and remembered. */
function spyLogs() {
  const calls: Array<[string, string]> = [];
  const spies = (['log', 'warn', 'error'] as const).map((level) =>
    jest
      .spyOn(Logger.prototype, level)
      .mockImplementation((message: unknown) => {
        calls.push([level, String(message)]);
      }),
  );
  return { calls, restore: () => spies.forEach((spy) => spy.mockRestore()) };
}

describe('SupportChatService on the chat port, call by call (#6468 Part 5)', () => {
  let logs: ReturnType<typeof spyLogs>;
  beforeEach(() => {
    logs = spyLogs();
  });
  afterEach(() => logs.restore());

  describe('the thread read', () => {
    it('reads the member s thread by the member id, and returns it when its owner is the member', async () => {
      const { chat, port } = setup();

      const home = await chat.home(MEMBER, { locale: 'en', now: NOW });

      expect(port.findMemberThread).toHaveBeenCalledTimes(1);
      expect(port.findMemberThread).toHaveBeenCalledWith(MEMBER);
      expect(home.thread).toMatchObject({ state: 'with_team' });
    });

    it.each([
      [
        'another member',
        thread({ gogocash_user_id: '64b000000000000000000002' }),
      ],
      ['no member', thread({ gogocash_user_id: null })],
      ['a thread with no owner field', thread({ gogocash_user_id: undefined })],
    ])(
      'serves no thread whose owner is %s, and warns once with no id in it',
      async (_name, row) => {
        const { chat, port } = setup();
        port.findMemberThread.mockResolvedValue(row);

        const home = await chat.home(MEMBER, { locale: 'en', now: NOW });

        expect(home.thread).toBeNull();
        expect(logs.calls).toEqual([
          ['warn', 'support.member_thread_owner_mismatch'],
        ]);
        expect(port.countUnreadMessages).not.toHaveBeenCalled();
      },
    );

    it('answers no thread when there is none, and reads nothing for an id that is not hex', async () => {
      const { chat, port } = setup();
      port.findMemberThread.mockResolvedValue(null);
      await expect(
        chat.home(MEMBER, { locale: 'en', now: NOW }),
      ).resolves.toMatchObject({ thread: null });

      const other = setup();
      await expect(
        other.chat.home('not-an-id', { locale: 'en', now: NOW }),
      ).resolves.toMatchObject({ thread: null });
      expect(other.port.findMemberThread).not.toHaveBeenCalled();
    });

    it('lets a failure of the thread read escape as the same error', async () => {
      const { chat, port } = setup();
      const down = new Error('the thread store is down');
      port.findMemberThread.mockRejectedValue(down);

      await expect(chat.home(MEMBER, { locale: 'en' })).rejects.toBe(down);
    });
  });

  describe('the unread count', () => {
    const unread = async (row: SupportChatThread, count = 3) => {
      const { chat, port } = setup();
      port.findMemberThread.mockResolvedValue(row);
      port.countUnreadMessages.mockResolvedValue(count);
      const home = await chat.home(MEMBER, { locale: 'en', now: NOW });
      return { home, port };
    };

    it('counts for the thread, up to 99, with no position when none is stored', async () => {
      const { home, port } = await unread(thread());

      expect(port.countUnreadMessages).toHaveBeenCalledWith({
        threadId: THREAD,
        readPosition: null,
        limit: 99,
      });
      expect(home.thread?.unread_count).toBe(3);
    });

    it('counts after a time alone when the stored position has no id, and after the time and id when it has one', async () => {
      const at = new Date(NOW.getTime() - 5_000);
      const timeOnly = await unread(
        thread({ member_last_read_at: at, member_last_read_id: null }),
      );
      expect(timeOnly.port.countUnreadMessages).toHaveBeenCalledWith({
        threadId: THREAD,
        readPosition: { at, id: null },
        limit: 99,
      });
      const absentId = await unread(thread({ member_last_read_at: at }));
      expect(absentId.port.countUnreadMessages).toHaveBeenCalledWith({
        threadId: THREAD,
        readPosition: { at, id: null },
        limit: 99,
      });
      const keyset = await unread(
        thread({ member_last_read_at: at, member_last_read_id: INBOUND }),
      );
      expect(keyset.port.countUnreadMessages).toHaveBeenCalledWith({
        threadId: THREAD,
        readPosition: { at, id: INBOUND },
        limit: 99,
      });
    });

    it('sends no position for an id with no time, and never shows more than 99', async () => {
      const idOnly = await unread(
        thread({ member_last_read_id: INBOUND }),
        250,
      );

      expect(idOnly.port.countUnreadMessages).toHaveBeenCalledWith({
        threadId: THREAD,
        readPosition: null,
        limit: 99,
      });
      expect(idOnly.home.thread?.unread_count).toBe(99);
    });

    it('lets a failure of the count escape as the same error', async () => {
      const { chat, port } = setup();
      const down = new Error('the message store is down');
      port.countUnreadMessages.mockRejectedValue(down);

      await expect(chat.home(MEMBER, { locale: 'en' })).rejects.toBe(down);
    });
  });

  describe('the daily cap and the pause', () => {
    it('counts the member s messages of the thread from a day back, up to 200, before anything is stored', async () => {
      const { chat, port } = setup();

      await send(chat);

      expect(port.countMemberMessagesSince).toHaveBeenCalledWith({
        threadId: THREAD,
        since: new Date(NOW.getTime() - DAY),
        limit: 200,
      });
      expect(
        port.countMemberMessagesSince.mock.invocationCallOrder[0],
      ).toBeLessThan(port.insertMemberMessage.mock.invocationCallOrder[0]);
    });

    it('refuses with 429 at 200 and stores nothing, and lets one under the cap through', async () => {
      const full = setup();
      full.port.countMemberMessagesSince.mockResolvedValue(200);
      await expect(send(full.chat)).rejects.toMatchObject({
        status: 429,
        response: { code: 'RATE_LIMITED' },
      });
      expect(full.port.insertMemberMessage).not.toHaveBeenCalled();

      const under = setup();
      under.port.countMemberMessagesSince.mockResolvedValue(199);
      await expect(send(under.chat)).resolves.toMatchObject({ created: true });
    });

    it('lets a failure of the cap count escape as the same error, with nothing stored', async () => {
      const { chat, port } = setup();
      const down = new Error('the message store is down');
      port.countMemberMessagesSince.mockRejectedValue(down);

      await expect(send(chat)).rejects.toBe(down);
      expect(port.insertMemberMessage).not.toHaveBeenCalled();
    });

    it('refuses a blocked chat with 403 and no end time, and a muted one with its end time, before the count and the insert', async () => {
      const blocked = setup();
      blocked.port.findMemberThread.mockResolvedValue(
        thread({ support_blocked: true }),
      );
      const refusal = (await send(blocked.chat).catch(
        (e) => e,
      )) as HttpException;
      expect(refusal.getStatus()).toBe(403);
      expect(refusal.getResponse()).toEqual({
        statusCode: 403,
        code: 'SUPPORT_CHAT_PAUSED',
        message: 'Support chat is paused for this account.',
      });
      expect(blocked.port.countMemberMessagesSince).not.toHaveBeenCalled();
      expect(blocked.port.insertMemberMessage).not.toHaveBeenCalled();

      const until = new Date(NOW.getTime() + HOUR);
      const muted = setup();
      muted.port.findMemberThread.mockResolvedValue(
        thread({ support_blocked_until: until }),
      );
      const mute = (await send(muted.chat).catch((e) => e)) as HttpException;
      expect(mute.getResponse()).toMatchObject({
        code: 'SUPPORT_CHAT_PAUSED',
        until: until.toISOString(),
      });

      const over = setup();
      over.port.findMemberThread.mockResolvedValue(
        thread({ support_blocked_until: new Date(NOW.getTime() - 1) }),
      );
      await expect(send(over.chat)).resolves.toMatchObject({ created: true });
    });
  });

  describe('the status a message gives', () => {
    const retainUntil = new Date(NOW.getTime() + 730 * DAY);
    it.each<[string, Record<string, unknown>, SupportChatStatusRule]>([
      ['a text', text(), 'open_for_staff'],
      [
        'I still need help',
        {
          client_message_id: '00000000-0000-4000-8000-000000000002',
          kind: 'self_serve_outcome',
          outcome: 'need_help',
        },
        'open_for_staff',
      ],
      [
        'that answers it',
        {
          client_message_id: '00000000-0000-4000-8000-000000000003',
          kind: 'self_serve_outcome',
          outcome: 'helped',
        },
        'close_as_self_served',
      ],
      [
        'a topic',
        {
          client_message_id: '00000000-0000-4000-8000-000000000004',
          kind: 'topic',
          topic: 'withdrawal',
        },
        'keep_out_of_queue',
      ],
      [
        'a claim the member picked',
        {
          client_message_id: '00000000-0000-4000-8000-000000000005',
          kind: 'context',
          context: { type: 'missing_order', ref_id: CLAIM },
        },
        'keep_out_of_queue',
      ],
    ])('%s gives %s', async (_name, dto, rule) => {
      const { chat, port } = setup();

      await send(chat, dto);

      expect(port.applyMemberMessage).toHaveBeenCalledTimes(1);
      expect(port.applyMemberMessage).toHaveBeenCalledWith(THREAD, rule, {
        now: NOW,
        retainUntil,
      });
      // After the message was stored, and before any auto-reply.
      expect(port.insertMemberMessage.mock.invocationCallOrder[0]).toBeLessThan(
        port.applyMemberMessage.mock.invocationCallOrder[0],
      );
    });

    it('answers the thread the stamp returned, and the message the insert returned', async () => {
      const { chat, port } = setup();
      port.applyMemberMessage.mockResolvedValue(
        thread({ status: 'closed', last_message_at: NOW }),
      );
      port.countUnreadMessages.mockResolvedValue(2);

      const sent = await send(chat);

      expect(sent.result.thread).toEqual({
        state: 'closed',
        unread_count: 2,
        last_message_at: NOW.toISOString(),
      });
      expect(sent.result.message).toMatchObject({ author: 'me', kind: 'text' });
      expect(port.countUnreadMessages).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: THREAD }),
      );
    });

    it('deletes the stored message and answers 409 SUPPORT_THREAD_GONE when the thread is gone, and sends no auto-reply', async () => {
      const { chat, port } = setup();
      port.applyMemberMessage.mockResolvedValue(null);

      const refusal = (await send(chat).catch((e) => e)) as HttpException;

      expect(refusal.getStatus()).toBe(409);
      expect(refusal.getResponse()).toMatchObject({
        code: 'SUPPORT_THREAD_GONE',
      });
      expect(port.deleteMessage).toHaveBeenCalledWith(INBOUND);
      expect(port.claimAutoAck).not.toHaveBeenCalled();
      expect(port.insertAutoReply).not.toHaveBeenCalled();
    });

    it('lets a failure of the delete escape as the same error', async () => {
      const { chat, port } = setup();
      const down = new Error('the message store is down');
      port.applyMemberMessage.mockResolvedValue(null);
      port.deleteMessage.mockRejectedValue(down);

      await expect(send(chat)).rejects.toBe(down);
    });

    it('lets a failure of the status write escape as the same error, with the message left stored and no auto-reply', async () => {
      const { chat, port } = setup();
      const down = new Error('the thread store is down');
      port.applyMemberMessage.mockRejectedValue(down);

      await expect(send(chat)).rejects.toBe(down);
      expect(port.deleteMessage).not.toHaveBeenCalled();
      expect(port.claimAutoAck).not.toHaveBeenCalled();
    });
  });

  describe('the auto-replies', () => {
    const cutoff = new Date(NOW.getTime() - 12 * HOUR);

    it('claims the ack slot for the thread with a cutoff 12 hours back, and stores the ack under the message it answers, once the claim is won', async () => {
      const { chat, port } = setup();

      await send(chat);

      expect(port.claimAutoAck).toHaveBeenCalledWith({
        threadId: THREAD,
        cutoff,
        now: NOW,
      });
      expect(port.insertAutoReply).toHaveBeenCalledTimes(1);
      expect(port.insertAutoReply).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId: THREAD,
          providerMessageId: `auto:ack:${INBOUND}`,
          systemCode: 'ack',
        }),
      );
      expect(port.claimAutoAck.mock.invocationCallOrder[0]).toBeLessThan(
        port.insertAutoReply.mock.invocationCallOrder[0],
      );
    });

    it('stores no ack when the claim is lost, and none for a topic or an answer that is not a request for help', async () => {
      const lost = setup();
      lost.port.claimAutoAck.mockResolvedValue(false);
      await send(lost.chat);
      expect(lost.port.insertAutoReply).not.toHaveBeenCalled();
      expect(lost.port.extendThreadActivity).not.toHaveBeenCalled();

      const topic = setup();
      await send(topic.chat, {
        client_message_id: '00000000-0000-4000-8000-000000000004',
        kind: 'topic',
        topic: 'withdrawal',
      });
      const helped = setup();
      await send(helped.chat, {
        client_message_id: '00000000-0000-4000-8000-000000000003',
        kind: 'self_serve_outcome',
        outcome: 'helped',
      });
      for (const { port } of [topic, helped]) {
        expect(port.claimAutoAck).not.toHaveBeenCalled();
        expect(port.insertAutoReply).not.toHaveBeenCalled();
      }
    });

    it('answers the coupon topic with the coupon card, and a claim with a status answer that names it, each without an ack claim', async () => {
      const coupon = setup();
      await send(coupon.chat, {
        client_message_id: '00000000-0000-4000-8000-000000000006',
        kind: 'topic',
        topic: 'coupon',
      });
      expect(coupon.port.claimAutoAck).not.toHaveBeenCalled();
      expect(coupon.port.insertAutoReply).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId: THREAD,
          providerMessageId: `auto:coupon:${INBOUND}`,
          systemCode: 'coupon_help',
          topic: 'coupon',
        }),
      );
      expect(coupon.port.insertAutoReply.mock.calls[0][0]).not.toHaveProperty(
        'context',
      );

      const status = setup();
      await send(status.chat, {
        client_message_id: '00000000-0000-4000-8000-000000000005',
        kind: 'context',
        context: { type: 'missing_order', ref_id: CLAIM },
      });
      expect(status.port.claimAutoAck).not.toHaveBeenCalled();
      expect(status.port.insertAutoReply).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId: THREAD,
          providerMessageId: `auto:status:${INBOUND}`,
          systemCode: 'status_answer',
          context: expect.objectContaining({
            type: 'missing_order',
            refId: CLAIM,
          }),
        }),
      );
      expect(status.port.insertAutoReply.mock.calls[0][0]).not.toHaveProperty(
        'topic',
      );
      // The claim id crosses as hex text, never as an ObjectId.
      expect(
        typeof (
          status.port.insertAutoReply.mock.calls[0][0] as {
            context: { refId: unknown };
          }
        ).context.refId,
      ).toBe('string');
    });

    it('moves the thread forward to the time the auto-reply was stored, with 730 days of retention, once it is stored', async () => {
      const { chat, port } = setup();
      const stored = new Date(NOW.getTime() + 1_234);
      port.insertAutoReply.mockResolvedValue({
        outcome: 'inserted',
        message: message({ direction: 'outbound', createdAt: stored }),
      });

      await send(chat);

      expect(port.extendThreadActivity).toHaveBeenCalledTimes(1);
      expect(port.extendThreadActivity).toHaveBeenCalledWith({
        threadId: THREAD,
        at: stored,
        retainUntil: new Date(stored.getTime() + 730 * DAY),
      });
      expect(port.insertAutoReply.mock.invocationCallOrder[0]).toBeLessThan(
        port.extendThreadActivity.mock.invocationCallOrder[0],
      );
    });

    it('moves the thread forward to now when the stored auto-reply has no creation time', async () => {
      const { chat, port } = setup();
      port.insertAutoReply.mockResolvedValue({
        outcome: 'inserted',
        message: message({ direction: 'outbound', createdAt: undefined }),
      });
      const before = Date.now();

      await send(chat);

      const { at, retainUntil } = port.extendThreadActivity.mock
        .calls[0][0] as {
        at: Date;
        retainUntil: Date;
      };
      expect(at).toBeInstanceOf(Date);
      expect(at.getTime()).toBeGreaterThanOrEqual(before);
      expect(retainUntil.getTime()).toBe(at.getTime() + 730 * DAY);
    });

    it('treats a duplicate auto-reply as already written: the send succeeds, the thread is not moved, and nothing is logged as a failure', async () => {
      const { chat, port } = setup();
      port.insertAutoReply.mockResolvedValue({ outcome: 'duplicate' } as never);

      await expect(send(chat)).resolves.toMatchObject({ created: true });

      expect(port.extendThreadActivity).not.toHaveBeenCalled();
      expect(logs.calls).toEqual([
        ['log', 'support.inbound channel=in_app kind=text'],
      ]);
    });

    it.each([
      ['the claim', 'claimAutoAck'],
      ['the auto-reply insert', 'insertAutoReply'],
      ['the thread move', 'extendThreadActivity'],
    ] as const)(
      'logs a failure of %s by its code, never fails the send, and logs nothing else of it',
      async (_name, method) => {
        const { chat, port } = setup();
        port[method].mockRejectedValue(
          Object.assign(new Error('a private message text'), {
            code: 121,
          }) as never,
        );

        await expect(send(chat)).resolves.toMatchObject({ created: true });

        expect(logs.calls).toEqual([
          ['error', 'support.auto_reply_failed code=121'],
          ['log', 'support.inbound channel=in_app kind=text'],
        ]);
      },
    );

    it('logs a failure with no code as unknown', async () => {
      const { chat, port } = setup();
      port.claimAutoAck.mockRejectedValue(
        new Error('the thread store is down'),
      );

      await send(chat);

      expect(logs.calls[0]).toEqual([
        'error',
        'support.auto_reply_failed code=unknown',
      ]);
    });
  });
});
